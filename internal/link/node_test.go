package link

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRoomsForwarding(t *testing.T) {
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, r.Method+" "+r.RequestURI)
	}))
	defer local.Close()
	for _, tc := range []struct {
		method, path string
		code         int
	}{
		{"GET", "/api/rooms?digest=00abcdef", 200},
		{"POST", "/api/rooms/room-a/seen", 200},
		{"POST", "/api/rooms/room-a/seen/extra", 502},
		{"GET", "/api/rooms/room-a/seen", 502},
		{"POST", "/api/rooms/room-a/other?seen", 502},
	} {
		p := forward(t.Context(), local.URL, "key", Packet{Method: tc.method, Path: tc.path})
		if p.Status != tc.code || (tc.code == 200 && string(p.Body) != tc.method+" "+tc.path) {
			t.Fatalf("%+v got %d %s", tc, p.Status, p.Body)
		}
	}
}
