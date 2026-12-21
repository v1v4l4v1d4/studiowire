package console

import "testing"

func TestAccess(t *testing.T) {
	for _, c := range []struct {
		host, peer, origin string
		ok                 bool
	}{
		{"localhost:12307", "127.0.0.1:4512", "", true},
		{"localhost", "127.0.0.1:4512", "http://localhost:5173", true},
		{"127.0.0.1:12307", "[::1]:4512", "http://127.0.0.1:22307", true},
		{"[::1]:12307", "[::1]:4512", "http://[::1]:12307", true},
		{"localhost:12307", "127.0.0.1:4512", "https://evil.example", false},
		{"localhost:12307", "127.0.0.1:4512", "http://100.65.0.1:12307", false},
		{"localhost:12307", "100.65.0.1:4512", "", false},
		{"other.example:12307", "127.0.0.1:4512", "", false},
	} {
		if localAccess(c.host, c.peer, c.origin) != c.ok {
			t.Errorf("%+v", c)
		}
	}
}
