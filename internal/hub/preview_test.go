package hub

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/v1v4l4v1d4/studiowire/internal/console"
	"github.com/v1v4l4v1d4/studiowire/internal/link"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type hubPreviewDesktop struct{ root string }

func (d hubPreviewDesktop) Sessions() studio.Catalog {
	c := studio.Session{ID: "c1", ProjectID: "p1", Project: "web", Path: d.root, Title: "Web"}
	return studio.Catalog{Agents: []studio.AgentCatalog{{ID: studio.Codex, Label: "Codex", Available: true, Sessions: []studio.Session{c}, Projects: []studio.Project{{ID: "p1", Name: "web", Path: d.root, Sessions: []studio.Session{c}}}}}}
}
func (d hubPreviewDesktop) Ready() bool { return true }
func (d hubPreviewDesktop) CreateSession(provider, projectID, path string) (studio.Session, error) {
	return studio.Session{}, nil
}
func (d hubPreviewDesktop) Deliver(to, id, from, body string) studio.Receipt {
	return studio.Receipt{Status: "accepted"}
}

func TestHubPreviewTunnelOpaqueOriginAndSandboxCSP(t *testing.T) {
	appLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer appLn.Close()
	appPort := appLn.Addr().(*net.TCPAddr).Port

	appMux := http.NewServeMux()
	appMux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, `<!doctype html><html><head><script type="module" src="/app.js"></script></head><body><h1>Live Localhost</h1></body></html>`)
	})
	appMux.HandleFunc("/app.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/javascript")
		fmt.Fprint(w, `export const ok = true;`)
	})
	appMux.HandleFunc("/api/ping", func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"method":%q,"echo":%s}`, r.Method, string(b))
	})
	appMux.HandleFunc("/files/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		fmt.Fprint(w, r.URL.EscapedPath()+"|"+r.URL.RawQuery)
	})
	appMux.HandleFunc("/orders", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		fmt.Fprint(w, r.URL.EscapedPath()+"?"+r.URL.RawQuery)
	})
	appMux.HandleFunc("/dir/rel", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Location", "next?tab=2")
		w.WriteHeader(http.StatusFound)
	})
	appSrv := &http.Server{Handler: appMux}
	go appSrv.Serve(appLn)
	defer appSrv.Close()

	nodeLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	nodeAddr := nodeLn.Addr().String()
	_ = nodeLn.Close()

	svc, err := studio.Open(filepath.Join(t.TempDir(), "studio.db"), hubPreviewDesktop{root: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	room, err := svc.CreateRoom("Live", map[string]studio.MemberSpec{studio.Codex: {SessionID: "c1"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	targetURL := fmt.Sprintf("http://localhost:%d/", appPort)
	if _, err := svc.FromAgent(studio.Codex, "c1", studio.User, "p1", "启动成功："+targetURL); err != nil {
		t.Fatal(err)
	}

	nodeHTTP := console.HTTP(nodeAddr, "node-secret", svc)
	go nodeHTTP.Spin()
	defer nodeHTTP.Shutdown(context.Background())
	for deadline := time.Now().Add(3 * time.Second); ; {
		conn, dErr := net.DialTimeout("tcp", nodeAddr, 100*time.Millisecond)
		if dErr == nil {
			conn.Close()
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("node console did not start")
		}
		time.Sleep(15 * time.Millisecond)
	}

	h := testHub(t)
	owner := login(t, h, "first@example.com")
	b, _ := call(t, owner, h.Origin+"/hub/enroll", "{}", 200)
	var enroll struct{ Token string }
	_ = json.Unmarshal([]byte(b), &enroll)

	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	cfg, err := link.Join(ctx, h.Origin, "preview-mac", enroll.Token)
	if err != nil {
		t.Fatal(err)
	}
	go link.Connect(ctx, cfg, "http://"+nodeAddr, "node-secret")
	for end := time.Now().Add(3 * time.Second); ; {
		me, _ := call(t, owner, h.Origin+"/hub/me", "", 200)
		if strings.Contains(me, `"online":true`) {
			break
		}
		if time.Now().After(end) {
			t.Fatal("node did not connect to hub")
		}
		time.Sleep(10 * time.Millisecond)
	}

	artBody, _ := call(t, owner, h.Origin+"/hub/nodes/"+cfg.ID+"/api/rooms/"+room.ID+"/artifact?path="+url.QueryEscape(targetURL), "", 200)
	var art studio.Artifact
	if err := json.Unmarshal([]byte(artBody), &art); err != nil || art.Kind != "url" {
		t.Fatalf("hub artifact: %v %s", err, artBody)
	}
	previewRest := strings.TrimPrefix(art.PreviewPath, "preview/")
	previewURL := h.Origin + "/hub/preview/" + cfg.ID + "/" + previewRest
	basePrefix := strings.TrimRight( "/hub/preview/"+cfg.ID+"/"+previewRest, "/")

	// Unauthenticated opaque-origin (Origin: null, no cookies, no X-StudioWire) requests succeed via capability token!
	anonClient := &http.Client{Timeout: 5 * time.Second}

	reqHTML, _ := http.NewRequest("GET", previewURL, nil)
	reqHTML.Header.Set("Origin", "null")
	resHTML, err := anonClient.Do(reqHTML)
	if err != nil {
		t.Fatal(err)
	}
	rawHTML, _ := io.ReadAll(resHTML.Body)
	resHTML.Body.Close()
	if resHTML.StatusCode != 200 {
		t.Fatalf("preview HTML status %d: %s", resHTML.StatusCode, rawHTML)
	}
	if csp := resHTML.Header.Get("Content-Security-Policy"); !strings.Contains(csp, "sandbox allow-scripts allow-forms;") || !strings.Contains(csp, "frame-ancestors 'self'") {
		t.Fatalf("unexpected preview CSP: %s", csp)
	}
	if resHTML.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("missing CORS header on preview")
	}
	if !strings.Contains(string(rawHTML), `src="`+basePrefix+`/app.js"`) {
		t.Fatalf("hub basePrefix not rewritten in HTML:\n%s", rawHTML)
	}

	// OPTIONS preflight from Origin: null succeeds.
	reqOpt, _ := http.NewRequest("OPTIONS", h.Origin+basePrefix+"/api/ping", nil)
	reqOpt.Header.Set("Origin", "null")
	resOpt, err := anonClient.Do(reqOpt)
	if err != nil {
		t.Fatal(err)
	}
	resOpt.Body.Close()
	if resOpt.StatusCode != http.StatusNoContent {
		t.Fatalf("OPTIONS status %d", resOpt.StatusCode)
	}

	// POST from Origin: null without X-StudioWire header succeeds through Hub -> Link -> Node -> localhost.
	reqPost, _ := http.NewRequest("POST", h.Origin+basePrefix+"/api/ping", strings.NewReader(`{"ok":1}`))
	reqPost.Header.Set("Origin", "null")
	reqPost.Header.Set("Content-Type", "application/json")
	resPost, err := anonClient.Do(reqPost)
	if err != nil {
		t.Fatal(err)
	}
	rawPost, _ := io.ReadAll(resPost.Body)
	resPost.Body.Close()
	if resPost.StatusCode != 200 || !strings.Contains(string(rawPost), `"echo":{"ok":1}`) {
		t.Fatalf("preview POST status %d: %s", resPost.StatusCode, rawPost)
	}

	// Percent-encoded path characters (%23, %3F, %25) and query %2F survive Hub -> Link -> Hertz -> Upstream verbatim!
	for _, tc := range []struct {
		suffix string
		want   string
	}{
		{"/files/note%23one?x=1", "/files/note%23one|x=1"},
		{"/files/what%3Fpart?x=2", "/files/what%3Fpart|x=2"},
		{"/files/10%25?x=3", "/files/10%25|x=3"},
		{"/orders?next=%2Fhome", "/orders?next=%2Fhome"},
	} {
		resEsc, escErr := anonClient.Get(h.Origin + basePrefix + tc.suffix)
		if escErr != nil {
			t.Fatal(escErr)
		}
		gotEsc, _ := io.ReadAll(resEsc.Body)
		resEsc.Body.Close()
		if resEsc.StatusCode != 200 || string(gotEsc) != tc.want {
			t.Fatalf("hub encoded %s: status=%d got=%q want=%q", tc.suffix, resEsc.StatusCode, gotEsc, tc.want)
		}
	}

	// Relative 302 redirect through Hub -> Link -> Hertz preserves rewritten Location without auto-following.
	noRedir := &http.Client{
		Timeout:       5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resRel, err := noRedir.Get(h.Origin + basePrefix + "/dir/rel")
	if err != nil {
		t.Fatal(err)
	}
	resRel.Body.Close()
	if resRel.StatusCode != http.StatusFound || resRel.Header.Get("Location") != basePrefix+"/dir/next?tab=2" {
		t.Fatalf("hub relative redirect: status=%d loc=%q", resRel.StatusCode, resRel.Header.Get("Location"))
	}
}
