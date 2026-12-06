package httpapi

import "testing"

func TestValidUsername(t *testing.T) {
	tests := []struct {
		name     string
		username string
		want     bool
	}{
		{name: "Arabic username", username: "قارئ نور", want: true},
		{name: "trimmed username", username: "  reader  ", want: true},
		{name: "too short", username: "x", want: false},
		{name: "too long", username: "123456789012345678901234567890123", want: false},
		{name: "control character", username: "reader\nname", want: false},
		{name: "empty", username: "  ", want: false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := validUsername(test.username); got != test.want {
				t.Fatalf("validUsername(%q) = %t; want %t", test.username, got, test.want)
			}
		})
	}
}

func TestValidDeviceID(t *testing.T) {
	if !validDeviceID("b9e8eaa1-1dc4-4d7b-bbbc-6fd5c256bb83") {
		t.Fatal("expected UUID-shaped device identifier to be valid")
	}
	if validDeviceID("short") {
		t.Fatal("expected short device identifier to be invalid")
	}
}

func TestValidRoomType(t *testing.T) {
	for _, valid := range []string{"tajweed", "hifz", "murajaa", "book", "open"} {
		if !validRoomType(valid) {
			t.Errorf("validRoomType(%q) = false", valid)
		}
	}
	if validRoomType("video") {
		t.Fatal("video must not be a valid room type")
	}
}
