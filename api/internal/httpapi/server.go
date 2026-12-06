package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

const (
	accessTokenTTL  = 15 * time.Minute
	refreshTokenTTL = 30 * 24 * time.Hour
	maxRequestBytes = 16 * 1024
)

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$`)

type Server struct {
	db               *pgxpool.Pool
	jwtSecret        []byte
	logger           *slog.Logger
	livekit          *lksdk.LiveKitAPI
	livekitWSURL     string
	livekitAPIKey    string
	livekitAPISecret string
}

type contextKey uint8

const principalKey contextKey = 1

type principal struct {
	UserID   string
	Username string
	Gender   string
}

type claims struct {
	Gender   string `json:"gender"`
	Username string `json:"username"`
	jwt.RegisteredClaims
}

type userResponse struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Gender   string `json:"gender"`
}

type sessionResponse struct {
	User         userResponse `json:"user"`
	AccessToken  string       `json:"access_token"`
	RefreshToken string       `json:"refresh_token"`
	DeviceID     string       `json:"device_id"`
}

type roomResponse struct {
	ID               string     `json:"id"`
	Title            string     `json:"title"`
	Description      string     `json:"description"`
	Type             string     `json:"type"`
	Status           string     `json:"status"`
	StartsAt         *time.Time `json:"starts_at"`
	MaxParticipants  int        `json:"max_participants"`
	ParticipantCount int        `json:"participant_count"`
}

type LiveKitConfig struct {
	APIURL    string
	WSURL     string
	APIKey    string
	APISecret string
}

func New(db *pgxpool.Pool, secret []byte, logger *slog.Logger, media LiveKitConfig) (http.Handler, error) {
	s := &Server{db: db, jwtSecret: secret, logger: logger}
	configured := media.APIURL != "" || media.WSURL != "" || media.APIKey != "" || media.APISecret != ""
	if configured {
		if media.APIURL == "" || media.WSURL == "" || media.APIKey == "" || media.APISecret == "" {
			return nil, errors.New("all LiveKit settings must be provided together")
		}
		api, err := lksdk.NewLiveKitAPI(
			lksdk.WithURL(media.APIURL),
			lksdk.WithAPIKey(media.APIKey, media.APISecret),
		)
		if err != nil {
			return nil, errors.New("invalid LiveKit API configuration")
		}
		s.livekit = api
		s.livekitWSURL = media.WSURL
		s.livekitAPIKey = media.APIKey
		s.livekitAPISecret = media.APISecret
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("POST /api/v1/auth/register", s.register)
	mux.HandleFunc("POST /api/v1/auth/refresh", s.refresh)
	mux.Handle("POST /api/v1/auth/logout", s.auth(s.logout))
	mux.Handle("GET /api/v1/rooms", s.auth(s.listRooms))
	mux.Handle("POST /api/v1/rooms", s.auth(s.createRoom))
	mux.Handle("POST /api/v1/rooms/{roomID}/join", s.auth(requireUUIDPath("roomID")(s.joinRoom)))
	mux.Handle("POST /api/v1/rooms/{roomID}/leave", s.auth(requireUUIDPath("roomID")(s.leaveRoom)))
	mux.Handle("GET /api/v1/rooms/{roomID}/state", s.auth(requireUUIDPath("roomID")(s.roomState)))
	mux.Handle("POST /api/v1/rooms/{roomID}/hand", s.auth(requireUUIDPath("roomID")(s.toggleHand)))
	mux.Handle("POST /api/v1/rooms/{roomID}/pass-mic", s.auth(requireUUIDPath("roomID")(s.passMic)))
	mux.Handle("POST /api/v1/rooms/{roomID}/mute-all", s.auth(requireUUIDPath("roomID")(s.muteAll)))
	mux.Handle("POST /api/v1/rooms/{roomID}/participants/{userID}/cohost", s.auth(requireUUIDPath("roomID", "userID")(s.setCohost)))
	mux.Handle("POST /api/v1/rooms/{roomID}/participants/{userID}/kick", s.auth(requireUUIDPath("roomID", "userID")(s.kickParticipant)))
	mux.Handle("POST /api/v1/rooms/{roomID}/end", s.auth(requireUUIDPath("roomID")(s.endRoom)))
	return requestLogger(logger, mux), nil
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	if err := s.db.Ping(r.Context()); err != nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) register(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Username string `json:"username"`
		Gender   string `json:"gender"`
		DeviceID string `json:"device_id"`
	}
	if !decodeJSON(w, r, &input) || !validUsername(input.Username) ||
		(input.Gender != "male" && input.Gender != "female") ||
		!validDeviceID(input.DeviceID) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	input.Username = strings.TrimSpace(input.Username)

	tx, err := s.db.Begin(r.Context())
	if err != nil {
		s.fail(w, "begin registration", err)
		return
	}
	defer tx.Rollback(r.Context())

	var user userResponse
	err = tx.QueryRow(r.Context(),
		`INSERT INTO users (username, gender) VALUES ($1, $2)
		 RETURNING id::text, username, gender`,
		input.Username, input.Gender,
	).Scan(&user.ID, &user.Username, &user.Gender)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			writeError(w, http.StatusConflict, "username_taken")
			return
		}
		s.fail(w, "create account", err)
		return
	}

	pair, err := s.issueSession(r.Context(), tx, user, input.DeviceID)
	if err != nil {
		s.fail(w, "create refresh session", err)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		s.fail(w, "commit registration", err)
		return
	}
	writeJSON(w, http.StatusCreated, pair)
}

func (s *Server) refresh(w http.ResponseWriter, r *http.Request) {
	var input struct {
		RefreshToken string `json:"refresh_token"`
		DeviceID     string `json:"device_id"`
	}
	if !decodeJSON(w, r, &input) || input.RefreshToken == "" || !validDeviceID(input.DeviceID) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		s.fail(w, "begin refresh", err)
		return
	}
	defer tx.Rollback(r.Context())

	hash := tokenHash(input.RefreshToken)
	var user userResponse
	var deviceID string
	err = tx.QueryRow(r.Context(),
		`SELECT u.id::text, u.username, u.gender, rs.device_id
		 FROM refresh_sessions rs
		 JOIN users u ON u.id = rs.user_id
		 WHERE rs.token_hash = $1 AND rs.revoked_at IS NULL AND rs.expires_at > now()
		   AND u.deleted_at IS NULL
		 FOR UPDATE OF rs`,
		hash,
	).Scan(&user.ID, &user.Username, &user.Gender, &deviceID)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && deviceID != input.DeviceID) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if err != nil {
		s.fail(w, "find refresh session", err)
		return
	}
	if _, err := tx.Exec(r.Context(),
		`UPDATE refresh_sessions SET revoked_at = now() WHERE token_hash = $1`, hash,
	); err != nil {
		s.fail(w, "rotate refresh session", err)
		return
	}
	pair, err := s.issueSession(r.Context(), tx, user, input.DeviceID)
	if err != nil {
		s.fail(w, "issue refreshed session", err)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		s.fail(w, "commit refreshed session", err)
		return
	}
	writeJSON(w, http.StatusOK, pair)
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	var input struct {
		RefreshToken string `json:"refresh_token"`
	}
	if !decodeJSON(w, r, &input) || input.RefreshToken == "" {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	p := currentPrincipal(r.Context())
	_, err := s.db.Exec(r.Context(),
		`UPDATE refresh_sessions SET revoked_at = now()
		 WHERE token_hash = $1 AND user_id = $2::uuid AND revoked_at IS NULL`,
		tokenHash(input.RefreshToken), p.UserID,
	)
	if err != nil {
		s.fail(w, "revoke refresh session", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) listRooms(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	if status == "" {
		status = "upcoming"
	}
	if status != "live" && status != "upcoming" {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	roomType := r.URL.Query().Get("type")
	if roomType != "" && !validRoomType(roomType) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	p := currentPrincipal(r.Context())
	rows, err := s.db.Query(r.Context(),
		`SELECT r.id::text, r.title, r.description, r.type, r.status, r.starts_at,
		        r.max_participants,
		        (SELECT count(*)::int FROM participants p
		         WHERE p.room_id = r.id AND p.left_at IS NULL)
		 FROM rooms r
		 WHERE r.gender = $1 AND r.visibility = 'public' AND r.status = $2
		   AND ($3 = '' OR r.type = $3)
		 ORDER BY COALESCE(r.starts_at, r.created_at) ASC
		 LIMIT 100`,
		p.Gender, map[bool]string{true: "live", false: "scheduled"}[status == "live"], roomType,
	)
	if err != nil {
		s.fail(w, "list rooms", err)
		return
	}
	defer rows.Close()
	rooms := make([]roomResponse, 0)
	for rows.Next() {
		var room roomResponse
		if err := rows.Scan(
			&room.ID, &room.Title, &room.Description, &room.Type, &room.Status,
			&room.StartsAt, &room.MaxParticipants, &room.ParticipantCount,
		); err != nil {
			s.fail(w, "read room", err)
			return
		}
		rooms = append(rooms, room)
	}
	if err := rows.Err(); err != nil {
		s.fail(w, "iterate rooms", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rooms": rooms})
}

func (s *Server) createRoom(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Title           string     `json:"title"`
		Description     string     `json:"description"`
		Type            string     `json:"type"`
		StartsAt        *time.Time `json:"starts_at"`
		MaxParticipants int        `json:"max_participants"`
		Visibility      string     `json:"visibility"`
		InviteCode      string     `json:"invite_code"`
	}
	if !decodeJSON(w, r, &input) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	input.Title = strings.TrimSpace(input.Title)
	input.Description = strings.TrimSpace(input.Description)
	if utf8.RuneCountInString(input.Title) < 3 || utf8.RuneCountInString(input.Title) > 100 ||
		utf8.RuneCountInString(input.Description) > 500 || !validRoomType(input.Type) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	if input.MaxParticipants == 0 {
		input.MaxParticipants = 12
	}
	if input.MaxParticipants < 2 || input.MaxParticipants > 50 {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	if input.Visibility == "" {
		input.Visibility = "public"
	}
	if input.Visibility != "public" && input.Visibility != "private" {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	if input.Visibility == "private" && len(strings.TrimSpace(input.InviteCode)) < 6 {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}
	if input.StartsAt != nil && !input.StartsAt.After(time.Now()) {
		writeError(w, http.StatusBadRequest, "invalid_input")
		return
	}

	p := currentPrincipal(r.Context())
	status := "live"
	if input.StartsAt != nil {
		status = "scheduled"
	}
	var startsAt any
	if input.StartsAt != nil {
		startsAt = *input.StartsAt
	}
	var inviteHash any
	if input.Visibility == "private" {
		inviteHash = tokenHash(strings.TrimSpace(input.InviteCode))
	}
	tx, err := s.db.Begin(r.Context())
	if err != nil {
		s.fail(w, "begin room creation", err)
		return
	}
	defer tx.Rollback(r.Context())

	var room roomResponse
	err = tx.QueryRow(r.Context(),
		`INSERT INTO rooms
		   (title, description, type, creator_id, gender, starts_at, status,
		    max_participants, visibility, invite_code_hash)
		 VALUES ($1, $2, $3, $4::uuid, $5, $6, $7, $8, $9, $10)
		 RETURNING id::text, title, description, type, status, starts_at, max_participants`,
		input.Title, input.Description, input.Type, p.UserID, p.Gender,
		startsAt, status, input.MaxParticipants, input.Visibility, inviteHash,
	).Scan(
		&room.ID, &room.Title, &room.Description, &room.Type, &room.Status,
		&room.StartsAt, &room.MaxParticipants,
	)
	if err != nil {
		s.fail(w, "create room", err)
		return
	}
	if _, err := tx.Exec(r.Context(),
		`INSERT INTO participants (room_id, user_id, role) VALUES ($1::uuid, $2::uuid, 'host')`,
		room.ID, p.UserID,
	); err != nil {
		s.fail(w, "add room host", err)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		s.fail(w, "commit room creation", err)
		return
	}
	room.ParticipantCount = 1
	writeJSON(w, http.StatusCreated, room)
}

func (s *Server) issueSession(ctx context.Context, tx pgx.Tx, user userResponse, deviceID string) (sessionResponse, error) {
	refresh, err := randomToken(32)
	if err != nil {
		return sessionResponse{}, err
	}
	now := time.Now()
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims{
		Gender: user.Gender, Username: user.Username,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    "halka-api",
			Subject:   user.ID,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(accessTokenTTL)),
		},
	}).SignedString(s.jwtSecret)
	if err != nil {
		return sessionResponse{}, err
	}
	_, err = tx.Exec(ctx,
		`INSERT INTO refresh_sessions (user_id, device_id, token_hash, expires_at)
		 VALUES ($1::uuid, $2, $3, $4)`,
		user.ID, deviceID, tokenHash(refresh), now.Add(refreshTokenTTL),
	)
	if err != nil {
		return sessionResponse{}, err
	}
	return sessionResponse{
		User: user, AccessToken: token, RefreshToken: refresh, DeviceID: deviceID,
	}, nil
}

func (s *Server) auth(next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := strings.TrimSpace(r.Header.Get("Authorization"))
		if !strings.HasPrefix(header, "Bearer ") {
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		parsed, err := jwt.ParseWithClaims(strings.TrimPrefix(header, "Bearer "), &claims{},
			func(token *jwt.Token) (any, error) {
				if token.Method != jwt.SigningMethodHS256 {
					return nil, errors.New("unexpected signing method")
				}
				return s.jwtSecret, nil
			},
			jwt.WithValidMethods([]string{"HS256"}),
			jwt.WithIssuer("halka-api"),
			jwt.WithExpirationRequired(),
		)
		if err != nil || !parsed.Valid {
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		c, ok := parsed.Claims.(*claims)
		if !ok || c.Subject == "" || (c.Gender != "male" && c.Gender != "female") {
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		ctx := context.WithValue(r.Context(), principalKey, principal{
			UserID: c.Subject, Username: c.Username, Gender: c.Gender,
		})
		next(w, r.WithContext(ctx))
	})
}

func currentPrincipal(ctx context.Context) principal {
	p, _ := ctx.Value(principalKey).(principal)
	return p
}

func requireUUIDPath(params ...string) func(http.HandlerFunc) http.HandlerFunc {
	return func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			for _, name := range params {
				if !uuidPattern.MatchString(r.PathValue(name)) {
					writeError(w, http.StatusBadRequest, "invalid_input")
					return
				}
			}
			next(w, r)
		}
	}
}

func validUsername(username string) bool {
	name := strings.TrimSpace(username)
	length := utf8.RuneCountInString(name)
	if length < 2 || length > 32 {
		return false
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

func validDeviceID(deviceID string) bool {
	return len(deviceID) >= 16 && len(deviceID) <= 128 &&
		strings.TrimSpace(deviceID) == deviceID
}

func validRoomType(roomType string) bool {
	switch roomType {
	case "tajweed", "hifz", "murajaa", "book", "open":
		return true
	default:
		return false
	}
}

func randomToken(size int) (string, error) {
	bytes := make([]byte, size)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(bytes), nil
}

func tokenHash(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func decodeJSON(w http.ResponseWriter, r *http.Request, destination any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(destination); err != nil {
		return false
	}
	var extra any
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		slog.Error("write JSON response", "error", err)
	}
}

func writeError(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}

func (s *Server) fail(w http.ResponseWriter, action string, err error) {
	s.logger.Error(action, "error", err)
	writeError(w, http.StatusInternalServerError, "internal_error")
}

func (s *Server) failMediaStateSync(w http.ResponseWriter, action string, err error) {
	s.logger.Error(action, "error", err)
	writeError(w, http.StatusServiceUnavailable, "media_state_sync_failed")
}

func requestLogger(logger *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		next.ServeHTTP(w, r)
		logger.Info("http request",
			"method", r.Method,
			"path", r.URL.Path,
			"duration_ms", time.Since(started).Milliseconds(),
		)
	})
}
