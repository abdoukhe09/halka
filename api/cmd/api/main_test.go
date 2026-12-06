package main

import "testing"

func TestHTTPAddressUsesPlatformPort(t *testing.T) {
	t.Setenv("PORT", "10000")
	t.Setenv("HTTP_ADDR", ":8080")

	if got := httpAddress(); got != ":10000" {
		t.Fatalf("httpAddress() = %q, want :10000", got)
	}
}

func TestHTTPAddressFallsBackToLocalSetting(t *testing.T) {
	t.Setenv("PORT", "")
	t.Setenv("HTTP_ADDR", ":9090")

	if got := httpAddress(); got != ":9090" {
		t.Fatalf("httpAddress() = %q, want :9090", got)
	}
}
