package main

import "testing"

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
