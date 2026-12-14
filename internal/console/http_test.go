package console

import "testing"

func TestAccess(t *testing.T) {
	for _, c := range []struct {
		host, peer string
		ok         bool
	}{
		{"localhost:12307", "127.0.0.1:4512", true},
		{"127.0.0.1:12307", "[::1]:4512", true},
		{"localhost:12307", "100.65.0.1:4512", false},
		{"other.example:12307", "127.0.0.1:4512", false},
	} {
		if localAccess(c.host, c.peer) != c.ok {
			t.Errorf("%+v", c)
		}
	}
}
