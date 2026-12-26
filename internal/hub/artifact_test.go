package hub

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/v1v4l4v1d4/studiowire/internal/link"
)

func TestArtifactLinkAllowedAndBinaryMimeForwarding(t *testing.T) {
	for _, tc := range []struct {
		method, path string
		ok           bool
	}{
		{"GET", "/api/rooms/r1/artifact", true},
		{"GET", "/api/rooms/room-with-dashes/artifact", true},
		{"POST", "/api/rooms/r1/artifact", false},
		{"GET", "/api/rooms/r1/artifact/extra", false},
		{"GET", "/api/rooms/r1/artifacts", false},
		{"GET", "/api/media/2026-12-26/id.png", true},
	} {
		if got := link.Allowed(tc.method, tc.path); got != tc.ok {
			t.Fatalf("Allowed(%s,%s)=%v want %v", tc.method, tc.path, got, tc.ok)
		}
	}
	h := testHub(t)
	owner := login(t, h, "first@example.com")
	b, _ := call(t, owner, h.Origin+"/hub/enroll", "{}", 200)
	var enroll struct{ Token string }
	if json.Unmarshal([]byte(b), &enroll) != nil {
		t.Fatal("bad enrollment")
	}
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	cfg, err := link.Join(ctx, h.Origin, "artifact-node", enroll.Token)
	if err != nil {
		t.Fatal(err)
	}
	mimes := map[string]string{
		"svg": "image/svg+xml", "mp4": "video/mp4", "webm": "video/webm", "mov": "video/quicktime", "webp": "image/webp",
	}
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/rooms/r1/artifact" {
			http.NotFound(w, r)
			return
		}
		kind := mimes[r.URL.Query().Get("kind")]
		if kind == "" {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"path":"/tmp/demo.svg","kind":"image"}`)
			return
		}
		w.Header().Set("Content-Type", kind)
		w.Write([]byte{0, 1, 2, 255, 10})
	}))
	defer local.Close()
	ended := make(chan struct{})
	go func() { defer close(ended); link.Connect(ctx, cfg, local.URL, "local") }()
	root := h.Origin + "/hub/nodes/" + cfg.ID + "/api/"
	for end := time.Now().Add(3 * time.Second); ; {
		me, _ := call(t, owner, h.Origin+"/hub/me", "", 200)
		if strings.Contains(me, `"online":true`) {
			break
		}
		if time.Now().After(end) {
			t.Fatal("node did not connect")
		}
		time.Sleep(10 * time.Millisecond)
	}
	body, headers := call(t, owner, root+"rooms/r1/artifact", "", 200)
	if headers.Get("Content-Type") != "application/json" || !strings.Contains(body, `"kind":"image"`) {
		t.Fatalf("artifact JSON proxy: %s %s", headers.Get("Content-Type"), body)
	}
	for kind, mime := range mimes {
		body, headers := call(t, owner, root+"rooms/r1/artifact?kind="+kind+"&raw=1", "", 200)
		if headers.Get("Content-Type") != mime || string([]byte(body)) != string([]byte{0, 1, 2, 255, 10}) {
			t.Fatalf("proxy %s: got %s %v", mime, headers.Get("Content-Type"), []byte(body))
		}
	}
	// Unknown node routes stay rejected before reaching the peer.
	req, _ := http.NewRequest("GET", root+"rooms/r1/artifacts", nil)
	res, err := owner.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	io.Copy(io.Discard, res.Body)
	res.Body.Close()
	if res.StatusCode != 404 {
		t.Fatalf("unknown artifact route status %d", res.StatusCode)
	}

	// Hub static hosting and CSP for the sandboxed artifact frame.
	h.Assets = fstest.MapFS{
		"index.html":          &fstest.MapFile{Data: []byte("<html><head></head><body>StudioWire</body></html>")},
		"artifact-frame.html": &fstest.MapFile{Data: []byte("<!doctype html><script>window.swArtifact = 'sw-artifact'</script>")},
	}
	_, headers = call(t, browser(), h.Origin+"/", "", 200)
	if csp := headers.Get("Content-Security-Policy"); !strings.Contains(csp, "media-src 'self' data: blob:; frame-src 'self'") {
		t.Fatalf("Hub parent CSP missing media/frame: %s", csp)
	}
	frame, headers := call(t, browser(), h.Origin+"/artifact-frame.html", "", 200)
	if !strings.Contains(headers.Get("Content-Security-Policy"), "sandbox allow-scripts;") || !strings.Contains(frame, "sw-artifact") {
		t.Fatalf("Hub artifact frame: %s body=%s", headers.Get("Content-Security-Policy"), frame)
	}
	res, err = browser().Get(h.Origin + "/secret.txt")
	if err == nil {
		res.Body.Close()
		if res.StatusCode != 404 {
			t.Fatalf("Hub static exposed unexpected file: %d", res.StatusCode)
		}
	}
}
