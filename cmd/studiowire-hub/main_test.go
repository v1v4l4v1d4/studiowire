package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestVisitorScheme(t *testing.T) {
	h := tunnelHandler("https://console.example.com", http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	for _, tc := range []struct {
		method, proto string
		status        int
	}{
		{"GET", "http", 308}, {"POST", "http", 403}, {"GET", "https", 204}, {"POST", "https", 204}, {"GET", "", 204},
	} {
		r := httptest.NewRequest(tc.method, "http://untrusted.example/settings?tab=1", nil)
		r.Header.Set("X-Forwarded-Proto", tc.proto)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.status || tc.status == 308 && w.Header().Get("Location") != "https://console.example.com/settings?tab=1" {
			t.Fatal(tc, w.Code, w.Header())
		}
	}
}

func TestTunnelOrigin(t *testing.T) {
	for _, addr := range []string{"127.0.0.1:12345", "[::1]:12345"} {
		if !tunnelOrigin(addr, "https://console.example.com") || tunnelOrigin(addr, "http://127.0.0.1") {
			t.Fatal(addr)
		}
	}
	for _, addr := range []string{":80", "0.0.0.0:12345", "[::]:12345", "192.168.0.4:443", "unknown"} {
		if tunnelOrigin(addr, "https://console.example.com") {
			t.Fatal(addr)
		}
	}
}
