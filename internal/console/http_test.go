package console

import "testing"

func TestAccess(t *testing.T) {
	for _, c := range []struct {
		host, peer, origin, auth string
		ok                       bool
	}{
		{"localhost:12307", "127.0.0.1:4512", "http://localhost:12307", "", true},
		{"127.0.0.1:12307", "[::1]:4512", "", "", true},
		{"localhost:12307", "100.65.0.1:4512", "", "", false},
		{"other.example:12307", "127.0.0.1:4512", "", "", false},
		{"localhost:12307", "127.0.0.1:4512", "http://other.example", "", false},
		{"studio.nb.hi:12307", "100.65.0.1:4512", "http://studio.nb.hi:12307", "Bearer token", true},
		{"studio.nb.hi:12307", "100.65.0.1:4512", "", "Bearer invalid", false},
	} {
		if authorized(c.host, c.peer, c.origin, c.auth, "token") != c.ok {
			t.Errorf("%+v", c)
		}
	}
}
