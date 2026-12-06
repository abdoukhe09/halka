package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/golang-jwt/jwt/v5"
)

func TestIssueRoomTokenOnlyAllowsMicrophone(t *testing.T) {
	const secret = "test-livekit-secret"
	server := &Server{
		livekitAPIKey:    "test-livekit-key",
		livekitAPISecret: secret,
	}

	tokenString, err := server.issueRoomToken(audioRoomParticipant{
		UserID:   "8d6b3ee8-f371-4eb6-84d0-e83dc428a63f",
		Username: "reader",
		Role:     "listener",
	}, "46862a8d-cd82-4c44-9f8c-bbce1bfeb5a6", false)
	if err != nil {
		t.Fatal(err)
	}

	token, err := jwt.Parse(tokenString, func(token *jwt.Token) (any, error) {
		return []byte(secret), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	claims, ok := token.Claims.(jwt.MapClaims)
	if !ok {
		t.Fatalf("unexpected claims type %T", token.Claims)
	}
	video, ok := claims["video"].(map[string]any)
	if !ok {
		t.Fatalf("missing video grant: %#v", claims["video"])
	}
	if canPublish, ok := video["canPublish"].(bool); !ok || canPublish {
		t.Fatalf("listener canPublish = %#v, want false", video["canPublish"])
	}
	sources, ok := video["canPublishSources"].([]any)
	if !ok || len(sources) != 1 || sources[0] != "microphone" {
		t.Fatalf("publish sources = %#v, want only microphone", video["canPublishSources"])
	}
	metadata, ok := claims["metadata"].(string)
	if !ok {
		t.Fatalf("missing participant metadata: %#v", claims["metadata"])
	}
	var decoded roomMetadata
	if err := json.Unmarshal([]byte(metadata), &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Role != "listener" || decoded.MicActive {
		t.Fatalf("unexpected participant metadata: %+v", decoded)
	}
}

func TestUUIDPathValidation(t *testing.T) {
	if !uuidPattern.MatchString("8d6b3ee8-f371-4eb6-84d0-e83dc428a63f") {
		t.Fatal("valid UUID rejected")
	}
	for _, invalid := range []string{"not-a-uuid", "8d6b3ee8-f371-4eb6-84d0-e83dc428a63", "8d6b3ee8-f371-0eb6-84d0-e83dc428a63f"} {
		if uuidPattern.MatchString(invalid) {
			t.Errorf("invalid UUID accepted: %q", invalid)
		}
	}
}
