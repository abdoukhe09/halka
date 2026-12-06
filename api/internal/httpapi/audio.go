package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/livekit/protocol/auth"
	livekit "github.com/livekit/protocol/livekit"
)

const liveKitTokenTTL = 2 * time.Hour

var errNotModerator = errors.New("participant is not a room moderator")

func requireModerator(
	ctx context.Context,
	tx pgx.Tx,
	roomID, userID, gender string,
) (string, error) {
	var role string
	err := tx.QueryRow(ctx,
		`SELECT p.role
		 FROM participants p JOIN rooms r ON r.id = p.room_id
		 WHERE p.room_id = $1::uuid AND p.user_id = $2::uuid
		   AND p.left_at IS NULL AND r.gender = $3`,
		roomID, userID, gender,
	).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", errNotModerator
	}
	if err != nil {
		return "", err
	}
	if role != "host" && role != "cohost" {
		return "", errNotModerator
	}
	return role, nil
}

func requireHost(ctx context.Context, tx pgx.Tx, roomID, userID, gender string) error {
	role, err := requireModerator(ctx, tx, roomID, userID, gender)
	if err != nil {
		return err
	}
	if role != "host" {
		return errNotModerator
	}
	return nil
}

type audioRoomParticipant struct {
	UserID       string     `json:"user_id"`
	Username     string     `json:"username"`
	Role         string     `json:"role"`
	MicActive    bool       `json:"mic_active"`
	MutedAll     bool       `json:"muted_all"`
	HandRaisedAt *time.Time `json:"hand_raised_at"`
}

type audioRoomState struct {
	RoomID       string                 `json:"room_id"`
	Title        string                 `json:"title"`
	Type         string                 `json:"type"`
	Status       string                 `json:"status"`
	MutedAll     bool                   `json:"muted_all"`
	Self         audioRoomParticipant   `json:"self"`
	Participants []audioRoomParticipant `json:"participants"`
	HandQueue    []audioRoomParticipant `json:"hand_queue"`
}

type roomMetadata struct {
	Role         string     `json:"role"`
	MicActive    bool       `json:"mic_active"`
	MutedAll     bool       `json:"muted_all"`
	HandRaisedAt *time.Time `json:"hand_raised_at"`
}

func (s *Server) joinRoom(w http.ResponseWriter, r *http.Request) {
	if s.livekit == nil {
		writeError(w, http.StatusServiceUnavailable, "livekit_not_configured")
		return
	}
	var input struct {
		InviteCode string `json:"invite_code"`
	}
	if !decodeJSON(w, r, &input) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}

	ctx := r.Context()
	p := currentPrincipal(ctx)
	roomID := r.PathValue("roomID")
	tx, err := s.db.Begin(ctx)
	if err != nil {
		s.fail(w, "begin room join", err)
		return
	}
	defer tx.Rollback(ctx)

	var title, roomType, status string
	var maxParticipants int
	var mutedAll bool
	err = tx.QueryRow(ctx,
		`SELECT title, type, status, max_participants, muted_all
		 FROM rooms
		 WHERE id = $1::uuid AND gender = $2
		   AND (visibility = 'public' OR invite_code_hash = $3)
		 FOR UPDATE`,
		roomID, p.Gender, tokenHash(input.InviteCode),
	).Scan(&title, &roomType, &status, &maxParticipants, &mutedAll)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "room_not_found")
		return
	}
	if err != nil {
		s.fail(w, "find room to join", err)
		return
	}
	if status != "live" {
		writeError(w, http.StatusConflict, "room_not_live")
		return
	}

	var activeCount int
	var alreadyJoined bool
	if err := tx.QueryRow(ctx,
		`SELECT count(*)::int,
		        count(*) FILTER (WHERE user_id = $2::uuid) > 0
		 FROM participants
		 WHERE room_id = $1::uuid AND left_at IS NULL`,
		roomID, p.UserID,
	).Scan(&activeCount, &alreadyJoined); err != nil {
		s.fail(w, "count room participants", err)
		return
	}
	if !alreadyJoined && activeCount >= maxParticipants {
		writeError(w, http.StatusConflict, "room_full")
		return
	}

	var participant audioRoomParticipant
	err = tx.QueryRow(ctx,
		`INSERT INTO participants (room_id, user_id, role)
		 VALUES ($1::uuid, $2::uuid, 'listener')
		 ON CONFLICT (room_id, user_id) DO UPDATE SET
		   role = CASE
		     WHEN participants.left_at IS NOT NULL AND participants.role NOT IN ('host', 'cohost')
		     THEN 'listener' ELSE participants.role END,
		   mic_active = CASE WHEN participants.left_at IS NOT NULL THEN FALSE
		                     ELSE participants.mic_active END,
		   hand_raised_at = CASE WHEN participants.left_at IS NOT NULL THEN NULL
		                         ELSE participants.hand_raised_at END,
		   joined_at = CASE WHEN participants.left_at IS NOT NULL THEN now()
		                    ELSE participants.joined_at END,
		   left_at = NULL
		 RETURNING role, mic_active, hand_raised_at`,
		roomID, p.UserID,
	).Scan(&participant.Role, &participant.MicActive, &participant.HandRaisedAt)
	if err != nil {
		s.fail(w, "join room participant", err)
		return
	}
	participant.UserID = p.UserID
	participant.Username = p.Username
	participant.MutedAll = mutedAll

	if err := s.ensureLiveKitRoom(ctx, roomID, maxParticipants); err != nil {
		s.logger.Error("ensure LiveKit room", "room_id", roomID, "error", err)
		writeError(w, http.StatusBadGateway, "media_server_unavailable")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, "commit room join", err)
		return
	}

	token, err := s.issueRoomToken(participant, roomID, mutedAll)
	if err != nil {
		s.fail(w, "issue LiveKit token", err)
		return
	}
	state, err := s.loadAudioRoomState(ctx, roomID, p.UserID, title, roomType, status, mutedAll)
	if err != nil {
		s.fail(w, "load room state", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"livekit_url": s.livekitWSURL,
		"token":       token,
		"state":       state,
	})
}

func (s *Server) roomState(w http.ResponseWriter, r *http.Request) {
	p := currentPrincipal(r.Context())
	var title, roomType, status string
	var mutedAll bool
	err := s.db.QueryRow(r.Context(),
		`SELECT r.title, r.type, r.status, r.muted_all
		 FROM rooms r
		 JOIN participants p ON p.room_id = r.id
		 WHERE r.id = $1::uuid AND r.gender = $2
		   AND p.user_id = $3::uuid AND p.left_at IS NULL`,
		r.PathValue("roomID"), p.Gender, p.UserID,
	).Scan(&title, &roomType, &status, &mutedAll)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "room_not_found")
		return
	}
	if err != nil {
		s.fail(w, "read room state", err)
		return
	}
	state, err := s.loadAudioRoomState(r.Context(), r.PathValue("roomID"), p.UserID, title, roomType, status, mutedAll)
	if err != nil {
		s.fail(w, "load room state", err)
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) toggleHand(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Raised bool `json:"raised"`
	}
	if !decodeJSON(w, r, &input) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	p := currentPrincipal(r.Context())
	roomID := r.PathValue("roomID")
	var participant audioRoomParticipant
	var mutedAll bool
	err := s.db.QueryRow(r.Context(),
		`UPDATE participants p
		 SET hand_raised_at = CASE WHEN $4 THEN COALESCE(p.hand_raised_at, now()) ELSE NULL END
		 FROM rooms r
		 WHERE p.room_id = r.id AND r.id = $1::uuid AND r.gender = $3
		   AND r.status = 'live' AND p.user_id = $2::uuid AND p.left_at IS NULL
		   AND (NOT $4 OR NOT p.mic_active)
		 RETURNING p.user_id::text, p.role, p.mic_active, p.hand_raised_at, r.muted_all`,
		roomID, p.UserID, p.Gender, input.Raised,
	).Scan(
		&participant.UserID, &participant.Role, &participant.MicActive,
		&participant.HandRaisedAt, &mutedAll,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusConflict, "cannot_raise_hand")
		return
	}
	if err != nil {
		s.fail(w, "update raised hand", err)
		return
	}
	participant.Username = p.Username
	participant.MutedAll = mutedAll
	if err := s.syncParticipantState(r.Context(), roomID, participant, mutedAll); err != nil {
		s.fail(w, "publish hand update", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"raised": input.Raised})
}

func (s *Server) passMic(w http.ResponseWriter, r *http.Request) {
	var input struct {
		TargetUserID string `json:"target_user_id"`
	}
	if !decodeJSON(w, r, &input) || input.TargetUserID == "" {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	ctx := r.Context()
	p := currentPrincipal(ctx)
	roomID := r.PathValue("roomID")
	tx, err := s.db.Begin(ctx)
	if err != nil {
		s.fail(w, "begin mic handoff", err)
		return
	}
	defer tx.Rollback(ctx)

	var title, roomType, status string
	var mutedAll bool
	err = tx.QueryRow(ctx,
		`SELECT title, type, status, muted_all FROM rooms
		 WHERE id = $1::uuid AND gender = $2 FOR UPDATE`,
		roomID, p.Gender,
	).Scan(&title, &roomType, &status, &mutedAll)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "room_not_found")
		return
	}
	if err != nil {
		s.fail(w, "find room for mic handoff", err)
		return
	}
	if status != "live" {
		writeError(w, http.StatusConflict, "room_not_live")
		return
	}
	if _, err := requireModerator(ctx, tx, roomID, p.UserID, p.Gender); err != nil {
		if errors.Is(err, errNotModerator) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		s.fail(w, "check mic handoff role", err)
		return
	}
	var target audioRoomParticipant
	err = tx.QueryRow(ctx,
		`SELECT p.user_id::text, u.username, p.role, p.hand_raised_at
		 FROM participants p JOIN users u ON u.id = p.user_id
		 WHERE p.room_id = $1::uuid AND p.user_id = $2::uuid AND p.left_at IS NULL`,
		roomID, input.TargetUserID,
	).Scan(&target.UserID, &target.Username, &target.Role, &target.HandRaisedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "participant_not_found")
		return
	}
	if err != nil {
		s.fail(w, "find mic recipient", err)
		return
	}
	if _, err := tx.Exec(ctx,
		`UPDATE participants
		 SET mic_active = FALSE,
		     role = CASE WHEN role = 'reader' THEN 'listener' ELSE role END
		 WHERE room_id = $1::uuid AND left_at IS NULL AND mic_active`,
		roomID,
	); err != nil {
		s.fail(w, "revoke previous reader", err)
		return
	}
	err = tx.QueryRow(ctx,
		`UPDATE participants
		 SET mic_active = TRUE,
		     role = CASE WHEN role IN ('host', 'cohost') THEN role ELSE 'reader' END,
		     hand_raised_at = NULL
		 WHERE room_id = $1::uuid AND user_id = $2::uuid AND left_at IS NULL
		 RETURNING user_id::text, role, mic_active, hand_raised_at`,
		roomID, input.TargetUserID,
	).Scan(&target.UserID, &target.Role, &target.MicActive, &target.HandRaisedAt)
	if err != nil {
		s.fail(w, "assign reader", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, "commit mic handoff", err)
		return
	}
	if err := s.syncRoomParticipants(ctx, roomID); err != nil {
		s.failMediaStateSync(w, "apply mic permissions", err)
		return
	}
	state, err := s.loadAudioRoomState(ctx, roomID, p.UserID, title, roomType, status, mutedAll)
	if err != nil {
		s.fail(w, "load room after mic handoff", err)
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) muteAll(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Muted bool `json:"muted"`
	}
	if !decodeJSON(w, r, &input) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	ctx := r.Context()
	p := currentPrincipal(ctx)
	roomID := r.PathValue("roomID")
	tx, err := s.db.Begin(ctx)
	if err != nil {
		s.fail(w, "begin mute all", err)
		return
	}
	defer tx.Rollback(ctx)
	if _, err := requireModerator(ctx, tx, roomID, p.UserID, p.Gender); err != nil {
		if errors.Is(err, errNotModerator) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		s.fail(w, "check mute all role", err)
		return
	}
	var title, roomType, status string
	var mutedAll bool
	err = tx.QueryRow(ctx,
		`UPDATE rooms SET muted_all = $3
		 WHERE id = $1::uuid AND gender = $2 AND status = 'live'
		 RETURNING title, type, status, muted_all`,
		roomID, p.Gender, input.Muted,
	).Scan(&title, &roomType, &status, &mutedAll)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "room_not_found")
		return
	}
	if err != nil {
		s.fail(w, "set room mute all", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, "commit mute all", err)
		return
	}
	if err := s.syncRoomParticipants(ctx, roomID); err != nil {
		s.failMediaStateSync(w, "apply mute all permissions", err)
		return
	}
	state, err := s.loadAudioRoomState(ctx, roomID, p.UserID, title, roomType, status, mutedAll)
	if err != nil {
		s.fail(w, "load room after mute all", err)
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) setCohost(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Cohost bool `json:"cohost"`
	}
	if !decodeJSON(w, r, &input) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	p := currentPrincipal(r.Context())
	roomID := r.PathValue("roomID")
	targetID := r.PathValue("userID")
	if targetID == p.UserID {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		s.fail(w, "begin cohost update", err)
		return
	}
	defer tx.Rollback(r.Context())
	if err := requireHost(r.Context(), tx, roomID, p.UserID, p.Gender); err != nil {
		if errors.Is(err, errNotModerator) {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		s.fail(w, "check cohost update role", err)
		return
	}
	tag, err := tx.Exec(r.Context(),
		`UPDATE participants
		 SET role = CASE WHEN $4 THEN 'cohost' ELSE 'listener' END,
		     mic_active = CASE WHEN $4 THEN mic_active ELSE FALSE END,
		     hand_raised_at = CASE WHEN $3 THEN hand_raised_at ELSE NULL END
		 WHERE room_id = $1::uuid AND user_id = $2::uuid AND left_at IS NULL
		   AND role <> 'host'`,
		roomID, targetID, input.Cohost,
	)
	if err != nil {
		s.fail(w, "update cohost role", err)
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "participant_not_found")
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		s.fail(w, "commit cohost role", err)
		return
	}
	if err := s.syncRoomParticipants(r.Context(), roomID); err != nil {
		s.failMediaStateSync(w, "publish cohost role", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) kickParticipant(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p := currentPrincipal(ctx)
	roomID := r.PathValue("roomID")
	targetID := r.PathValue("userID")
	if targetID == p.UserID {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		s.fail(w, "begin participant kick", err)
		return
	}
	defer tx.Rollback(ctx)
	role, err := requireModerator(ctx, tx, roomID, p.UserID, p.Gender)
	if errors.Is(err, errNotModerator) {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	if err != nil {
		s.fail(w, "check kick role", err)
		return
	}
	var targetRole string
	err = tx.QueryRow(ctx,
		`UPDATE participants
		 SET left_at = now(), mic_active = FALSE, hand_raised_at = NULL,
		     role = CASE WHEN role = 'reader' THEN 'listener' ELSE role END
		 WHERE room_id = $1::uuid AND user_id = $2::uuid AND left_at IS NULL
		   AND role <> 'host'
		 RETURNING role`,
		roomID, targetID,
	).Scan(&targetRole)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "participant_not_found")
		return
	}
	if err != nil {
		s.fail(w, "mark participant kicked", err)
		return
	}
	if role == "cohost" && targetRole == "cohost" {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, "commit participant kick", err)
		return
	}
	if err := s.syncRoomParticipants(ctx, roomID); err != nil {
		s.failMediaStateSync(w, "disconnect kicked participant", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) leaveRoom(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p := currentPrincipal(ctx)
	roomID := r.PathValue("roomID")
	var participant audioRoomParticipant
	err := s.db.QueryRow(ctx,
		`UPDATE participants
		 SET left_at = now(), mic_active = FALSE, hand_raised_at = NULL,
		     role = CASE WHEN role = 'reader' THEN 'listener' ELSE role END
		 WHERE room_id = $1::uuid AND user_id = $2::uuid AND left_at IS NULL
		   AND role <> 'host'
		 RETURNING user_id::text, role, mic_active`,
		roomID, p.UserID,
	).Scan(&participant.UserID, &participant.Role, &participant.MicActive)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusConflict, "host_must_end_or_not_in_room")
		return
	}
	if err != nil {
		s.fail(w, "leave room", err)
		return
	}
	participant.Username = p.Username
	if err := s.syncParticipantState(ctx, roomID, participant, false); err != nil {
		s.failMediaStateSync(w, "revoke leaving participant permission", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) endRoom(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p := currentPrincipal(ctx)
	roomID := r.PathValue("roomID")
	tx, err := s.db.Begin(ctx)
	if err != nil {
		s.fail(w, "begin end room", err)
		return
	}
	defer tx.Rollback(ctx)
	var creatorID string
	err = tx.QueryRow(ctx,
		`SELECT creator_id::text FROM rooms
		 WHERE id = $1::uuid AND gender = $2 FOR UPDATE`,
		roomID, p.Gender,
	).Scan(&creatorID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "room_not_found")
		return
	}
	if err != nil {
		s.fail(w, "find room to end", err)
		return
	}
	if creatorID != p.UserID {
		writeError(w, http.StatusForbidden, "forbidden")
		return
	}
	if _, err := tx.Exec(ctx,
		`UPDATE rooms SET status = 'ended'
		 WHERE id = $1::uuid AND status <> 'ended'`,
		roomID,
	); err != nil {
		s.fail(w, "mark room ended", err)
		return
	}
	if _, err := tx.Exec(ctx,
		`UPDATE participants SET left_at = COALESCE(left_at, now()),
		                         mic_active = FALSE, hand_raised_at = NULL
		 WHERE room_id = $1::uuid`,
		roomID,
	); err != nil {
		s.fail(w, "close room participants", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, "commit room end", err)
		return
	}
	if s.livekit != nil {
		syncErr := s.syncRoomParticipants(ctx, roomID)
		deleteErr := s.deleteLiveKitRoom(ctx, roomID)
		if syncErr != nil || deleteErr != nil {
			s.failMediaStateSync(w, "terminate room media", errors.Join(syncErr, deleteErr))
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) ensureLiveKitRoom(ctx context.Context, roomID string, maxParticipants int) error {
	list, err := s.livekit.Room().ListRooms(ctx, &livekit.ListRoomsRequest{Names: []string{roomID}})
	if err != nil {
		return err
	}
	if len(list.Rooms) > 0 {
		return nil
	}
	_, err = s.livekit.Room().CreateRoom(ctx, &livekit.CreateRoomRequest{
		Name:            roomID,
		MaxParticipants: uint32(maxParticipants),
		EmptyTimeout:    300,
	})
	return err
}

func (s *Server) deleteLiveKitRoom(ctx context.Context, roomID string) error {
	list, err := s.livekit.Room().ListRooms(ctx, &livekit.ListRoomsRequest{Names: []string{roomID}})
	if err != nil {
		return err
	}
	if len(list.Rooms) == 0 {
		return nil
	}
	_, err = s.livekit.Room().DeleteRoom(ctx, &livekit.DeleteRoomRequest{Room: roomID})
	return err
}

func (s *Server) issueRoomToken(participant audioRoomParticipant, roomID string, mutedAll bool) (string, error) {
	canPublish := participant.MicActive && !mutedAll
	grant := &auth.VideoGrant{
		RoomJoin: true,
		Room:     roomID,
	}
	grant.SetCanSubscribe(true)
	grant.SetCanPublish(canPublish)
	grant.SetCanPublishData(false)
	grant.SetCanPublishSources([]livekit.TrackSource{livekit.TrackSource_MICROPHONE})
	metadata, err := json.Marshal(roomMetadata{
		Role: participant.Role, MicActive: participant.MicActive,
		MutedAll: mutedAll, HandRaisedAt: participant.HandRaisedAt,
	})
	if err != nil {
		return "", err
	}
	token := auth.NewAccessToken(s.livekitAPIKey, s.livekitAPISecret).
		SetVideoGrant(grant).
		SetIdentity(participant.UserID).
		SetName(participant.Username).
		SetMetadata(string(metadata)).
		SetValidFor(liveKitTokenTTL)
	return token.ToJWT()
}

func (s *Server) loadAudioRoomState(
	ctx context.Context,
	roomID, userID, title, roomType, status string,
	mutedAll bool,
) (audioRoomState, error) {
	participants, err := s.loadRoomParticipants(ctx, roomID, mutedAll)
	if err != nil {
		return audioRoomState{}, err
	}
	state := audioRoomState{
		RoomID: roomID, Title: title, Type: roomType, Status: status,
		MutedAll: mutedAll, Participants: participants,
		HandQueue: make([]audioRoomParticipant, 0),
	}
	foundSelf := false
	for _, participant := range participants {
		if participant.UserID == userID {
			state.Self = participant
			foundSelf = true
		}
		if participant.HandRaisedAt != nil {
			state.HandQueue = append(state.HandQueue, participant)
		}
	}
	if !foundSelf {
		return audioRoomState{}, errors.New("current user is not an active room participant")
	}
	sort.Slice(state.HandQueue, func(i, j int) bool {
		return state.HandQueue[i].HandRaisedAt.Before(*state.HandQueue[j].HandRaisedAt)
	})
	return state, nil
}

func (s *Server) loadRoomParticipants(ctx context.Context, roomID string, mutedAll bool) ([]audioRoomParticipant, error) {
	rows, err := s.db.Query(ctx,
		`SELECT p.user_id::text, u.username, p.role, p.mic_active, p.hand_raised_at
		 FROM participants p
		 JOIN users u ON u.id = p.user_id
		 WHERE p.room_id = $1::uuid AND p.left_at IS NULL
		 ORDER BY p.joined_at, p.user_id`,
		roomID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	participants := make([]audioRoomParticipant, 0)
	for rows.Next() {
		var participant audioRoomParticipant
		if err := rows.Scan(
			&participant.UserID, &participant.Username, &participant.Role,
			&participant.MicActive, &participant.HandRaisedAt,
		); err != nil {
			return nil, err
		}
		participant.MutedAll = mutedAll
		participants = append(participants, participant)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return participants, nil
}

func (s *Server) syncParticipantState(
	ctx context.Context,
	roomID string,
	participant audioRoomParticipant,
	mutedAll bool,
) error {
	if s.livekit == nil {
		return nil
	}
	list, err := s.livekit.Room().ListParticipants(ctx, &livekit.ListParticipantsRequest{Room: roomID})
	if err != nil {
		return err
	}
	for _, connected := range list.Participants {
		if connected.Identity == participant.UserID {
			if err := s.updateLiveKitParticipant(ctx, roomID, participant, mutedAll); err != nil {
				if _, removeErr := s.livekit.Room().RemoveParticipant(ctx, &livekit.RoomParticipantIdentity{
					Room: roomID, Identity: participant.UserID,
				}); removeErr != nil {
					return errors.Join(err, removeErr)
				}
			}
			return nil
		}
	}
	return nil
}

func (s *Server) syncRoomParticipants(ctx context.Context, roomID string) error {
	if s.livekit == nil {
		return nil
	}
	var mutedAll bool
	if err := s.db.QueryRow(ctx,
		`SELECT muted_all FROM rooms WHERE id = $1::uuid`,
		roomID,
	).Scan(&mutedAll); err != nil {
		return err
	}
	list, err := s.livekit.Room().ListParticipants(ctx, &livekit.ListParticipantsRequest{Room: roomID})
	if err != nil {
		return err
	}
	participants, err := s.loadRoomParticipants(ctx, roomID, mutedAll)
	if err != nil {
		return err
	}
	active := make(map[string]audioRoomParticipant, len(participants))
	for _, participant := range participants {
		active[participant.UserID] = participant
	}
	for _, connected := range list.Participants {
		participant, isActive := active[connected.Identity]
		if !isActive {
			if _, err := s.livekit.Room().RemoveParticipant(ctx, &livekit.RoomParticipantIdentity{
				Room: roomID, Identity: connected.Identity,
			}); err != nil {
				return err
			}
			continue
		}
		if err := s.updateLiveKitParticipant(ctx, roomID, participant, mutedAll); err != nil {
			if _, removeErr := s.livekit.Room().RemoveParticipant(ctx, &livekit.RoomParticipantIdentity{
				Room: roomID, Identity: connected.Identity,
			}); removeErr != nil {
				return errors.Join(err, removeErr)
			}
		}
	}
	return nil
}

func (s *Server) updateLiveKitParticipant(
	ctx context.Context,
	roomID string,
	participant audioRoomParticipant,
	mutedAll bool,
) error {
	metadata, err := json.Marshal(roomMetadata{
		Role: participant.Role, MicActive: participant.MicActive,
		MutedAll: mutedAll, HandRaisedAt: participant.HandRaisedAt,
	})
	if err != nil {
		return err
	}
	_, err = s.livekit.Room().UpdateParticipant(ctx, &livekit.UpdateParticipantRequest{
		Room:       roomID,
		Identity:   participant.UserID,
		Metadata:   string(metadata),
		Permission: participantPermission(participant.MicActive && !mutedAll),
	})
	return err
}

func participantPermission(canPublish bool) *livekit.ParticipantPermission {
	return &livekit.ParticipantPermission{
		CanSubscribe:      true,
		CanPublish:        canPublish,
		CanPublishData:    false,
		CanPublishSources: []livekit.TrackSource{livekit.TrackSource_MICROPHONE},
	}
}
