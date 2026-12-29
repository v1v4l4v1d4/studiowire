package studio

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

type previewTestDesktop struct {
	mu        sync.Mutex
	root      string
	delivered []string
}

func (d *previewTestDesktop) Sessions() Catalog {
	c := Session{ID: "c1", ProjectID: "p1", Project: "demo", Path: d.root, Title: "Codex"}
	return Catalog{
		Agents: []AgentCatalog{
			{
				ID:        Codex,
				Label:     "Codex",
				Available: true,
				Sessions:  []Session{c},
				Projects:  []Project{{ID: "p1", Name: "demo", Path: d.root, Sessions: []Session{c}}},
			},
		},
	}
}
func (d *previewTestDesktop) Ready() bool { return true }
func (d *previewTestDesktop) CreateSession(provider, projectID, path string) (Session, error) {
	return Session{}, nil
}
func (d *previewTestDesktop) Deliver(to, id, from, body string) Receipt {
	d.mu.Lock()
	d.delivered = append(d.delivered, body)
	d.mu.Unlock()
	return Receipt{Status: "accepted"}
}

func TestLocalhostPreviewWhitelistProxyAndLifecycle(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port

	mux := http.NewServeMux()
	mux.HandleFunc("/app", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Errorf("leaked auth header to upstream: cookie=%q auth=%q", r.Header.Get("Cookie"), r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Set-Cookie", "upstream_secret=1")
		fmt.Fprintf(w, `<!doctype html><html><head><link rel="stylesheet" href="/style.css"><script type="module" src="/main.js"></script></head><body><a href="/sub">Sub</a><button id="save-btn" class="primary">保存设置</button></body></html>`)
	})
	mux.HandleFunc("/style.css", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, `.hero { background: url(/assets/bg.png); }`)
	})
	mux.HandleFunc("/main.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/javascript")
		fmt.Fprint(w, `import { helper } from "/src/lib.js"; import("/src/lazy.js");`)
	})
	mux.HandleFunc("/api/echo", func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		w.Write(raw)
	})
	mux.HandleFunc("/redirect-same", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, fmt.Sprintf("http://127.0.0.1:%d/landed?ok=1", port), http.StatusFound)
	})
	mux.HandleFunc("/dir/rel", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Location", "next?tab=2")
		w.WriteHeader(http.StatusFound)
	})
	mux.HandleFunc("/dir/query", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Location", "?ok=1")
		w.WriteHeader(http.StatusFound)
	})
	mux.HandleFunc("/redirect-cross", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://127.0.0.1:6379/secret", http.StatusFound)
	})
	mux.HandleFunc("/files/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		fmt.Fprint(w, r.URL.EscapedPath()+"|"+r.URL.RawQuery)
	})
	mux.HandleFunc("/orders", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		fmt.Fprint(w, r.URL.EscapedPath()+"?"+r.URL.RawQuery)
	})
	srv := &http.Server{Handler: mux}
	go srv.Serve(ln)
	defer srv.Close()

	desk := &previewTestDesktop{root: t.TempDir()}
	s, err := Open(filepath.Join(t.TempDir(), "studio.db"), desk)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.SetSelfPort(12307)

	roomA, err := s.CreateRoom("RoomA", map[string]MemberSpec{Codex: {SessionID: "c1"}}, "")
	if err != nil {
		t.Fatal(err)
	}

	appURL := fmt.Sprintf("http://127.0.0.1:%d/app?tab=overview#/orders/42", port)

	// 1) Port not yet mentioned in room -> 403 Forbidden.
	if _, err := s.Artifact(roomA.ID, appURL, "codex"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected unauthorized port ErrForbidden, got %v", err)
	}

	// User-only message mentioning the port MUST NOT self-authorize it (only Agent messages can authorize).
	if _, err := s.FromUserWithComments(roomA.ID, Codex, "user-only-port", "我自己发的链接 "+appURL, nil, nil); err != nil {
		t.Fatalf("FromUserWithComments: %v", err)
	}
	if _, err := s.Artifact(roomA.ID, appURL, "user"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("user message must not authorize localhost port, got %v", err)
	}

	// 2) Non-loopback, HTTPS, privileged port (<1024), and self-port (12307) -> 403 Forbidden.
	for _, blocked := range []string{
		"http://example.com:8080/app",
		fmt.Sprintf("https://localhost:%d/app", port),
		"http://localhost:80/",
		"http://user:pass@localhost:8080/",
		"http://localhost:12307/",
	} {
		if _, err := s.Artifact(roomA.ID, blocked, "codex"); !errors.Is(err, ErrForbidden) {
			t.Fatalf("expected %s to fail with ErrForbidden, got %v", blocked, err)
		}
	}

	// Even if a message mentions StudioWire's own console port 12307, self-port stays blocked.
	msgSelf, err := s.FromAgent(Codex, "c1", User, "self-1", "控制台 http://localhost:12307/ 已就绪")
	if err != nil || msgSelf.ID == 0 {
		t.Fatalf("FromAgent self-port msg: %v", err)
	}
	if _, err := s.Artifact(roomA.ID, "http://localhost:12307/", "codex"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("self-port must stay blocked even when mentioned, got %v", err)
	}

	// 3) Agent sends message explicitly mentioning the localhost port -> authorized in RoomA!
	msgPreview, err := s.FromAgent(Codex, "c1", User, "prev-1", fmt.Sprintf("本地预览已启动：[打开预览](%s)", appURL))
	if err != nil {
		t.Fatal(err)
	}

	art, err := s.Artifact(roomA.ID, appURL, "codex")
	if err != nil {
		t.Fatalf("authorized Artifact failed: %v", err)
	}
	wantCanonical := fmt.Sprintf("http://localhost:%d/app?tab=overview#/orders/42", port)
	if art.Kind != "url" || art.Path != wantCanonical || !strings.HasPrefix(art.PreviewPath, "preview/") || !strings.HasSuffix(art.PreviewPath, "/app?tab=overview#/orders/42") {
		t.Fatalf("unexpected url artifact: %+v", art)
	}
	rest := strings.TrimPrefix(art.PreviewPath, "preview/")
	tok, _, ok := strings.Cut(rest, "/")
	if !ok || len(tok) != 48 {
		t.Fatalf("invalid preview token in %q", art.PreviewPath)
	}

	// 4) Proxy HTML, CSS, JS, POST JSON, and redirects under a Hub basePrefix.
	base := "/hub/preview/node-1/" + tok
	htmlResp, err := s.ProxyPreview(context.Background(), tok, "/app", "tab=overview", http.MethodGet, "", "text/html", base, nil)
	if err != nil || htmlResp.Status != 200 {
		t.Fatalf("ProxyPreview HTML: status=%d err=%v", htmlResp.Status, err)
	}
	htmlBody := string(htmlResp.Body)
	for _, needle := range []string{
		`href="` + base + `/style.css"`,
		`src="` + base + `/main.js"`,
		`href="` + base + `/sub"`,
		`id="sw-preview-harness"`,
		fmt.Sprintf(`var BASE=%q, PORT=%d;`, base, port),
		`Array.isArray(data.activeIds)`,
		`bridge.onSelectTextAt`,
		`bridge.onOpenPin(hit.id)`,
		`textHint`,
		`OBSERVED_ATTRS`,
	} {
		if !strings.Contains(htmlBody, needle) {
			t.Fatalf("rewritten HTML missing %s:\n%s", needle, htmlBody)
		}
	}

	cssResp, err := s.ProxyPreview(context.Background(), tok, "/style.css", "", http.MethodGet, "", "text/css", base, nil)
	if err != nil || !strings.Contains(string(cssResp.Body), "url("+base+"/assets/bg.png)") {
		t.Fatalf("ProxyPreview CSS: %v %s", err, cssResp.Body)
	}

	jsResp, err := s.ProxyPreview(context.Background(), tok, "/main.js", "", http.MethodGet, "", "*/*", base, nil)
	if err != nil || !strings.Contains(string(jsResp.Body), `from "`+base+`/src/lib.js"`) || !strings.Contains(string(jsResp.Body), `import("`+base+`/src/lazy.js")`) {
		t.Fatalf("ProxyPreview JS: %v %s", err, jsResp.Body)
	}

	postPayload := `{"hello":"studiowire"}`
	postResp, err := s.ProxyPreview(context.Background(), tok, "/api/echo", "", http.MethodPost, "application/json", "application/json", base, []byte(postPayload))
	if err != nil || postResp.Status != 200 || string(postResp.Body) != postPayload {
		t.Fatalf("ProxyPreview POST: status=%d err=%v body=%s", postResp.Status, err, postResp.Body)
	}

	sameRedir, err := s.ProxyPreview(context.Background(), tok, "/redirect-same", "", http.MethodGet, "", "text/html", base, nil)
	if err != nil || sameRedir.Status != http.StatusFound || sameRedir.Location != base+"/landed?ok=1" {
		t.Fatalf("same-port redirect: status=%d loc=%q err=%v", sameRedir.Status, sameRedir.Location, err)
	}

	relRedir, err := s.ProxyPreview(context.Background(), tok, "/dir/rel", "", http.MethodGet, "", "text/html", base, nil)
	if err != nil || relRedir.Status != http.StatusFound || relRedir.Location != base+"/dir/next?tab=2" {
		t.Fatalf("relative path redirect: status=%d loc=%q err=%v", relRedir.Status, relRedir.Location, err)
	}

	queryRedir, err := s.ProxyPreview(context.Background(), tok, "/dir/query", "", http.MethodGet, "", "text/html", base, nil)
	if err != nil || queryRedir.Status != http.StatusFound || queryRedir.Location != base+"/dir/query?ok=1" {
		t.Fatalf("relative query redirect: status=%d loc=%q err=%v", queryRedir.Status, queryRedir.Location, err)
	}

	for _, escPath := range []string{"/files/note%23one", "/files/what%3Fpart", "/files/10%25"} {
		escResp, escErr := s.ProxyPreview(context.Background(), tok, escPath, "q=1", http.MethodGet, "", "text/plain", base, nil)
		if escErr != nil || escResp.Status != 200 || string(escResp.Body) != escPath+"|q=1" {
			t.Fatalf("escaped path %s: status=%d err=%v body=%q", escPath, escResp.Status, escErr, escResp.Body)
		}
	}

	querySlashResp, err := s.ProxyPreview(context.Background(), tok, "/orders", "next=%2Fhome", http.MethodGet, "", "text/plain", base, nil)
	if err != nil || querySlashResp.Status != 200 || string(querySlashResp.Body) != "/orders?next=%2Fhome" {
		t.Fatalf("encoded slash in query: status=%d err=%v body=%q", querySlashResp.Status, err, querySlashResp.Body)
	}

	crossRedir, err := s.ProxyPreview(context.Background(), tok, "/redirect-cross", "", http.MethodGet, "", "text/html", base, nil)
	if err != nil || crossRedir.Location != "" {
		t.Fatalf("cross-port redirect must be stripped, got loc=%q err=%v", crossRedir.Location, err)
	}

	// 5) Attach a DOM node comment on 127.0.0.1 URL -> canonicalizes to http://localhost:<port>... and formats prompt snapshot.
	metaBytes, _ := json.Marshal(map[string]any{
		"mode":     "region",
		"selector": "button#save-btn",
		"tag":      `<button class="primary" id="save-btn">`,
		"x":        0.12,
		"y":        0.34,
		"w":        0.25,
		"h":        0.08,
		"element":  true,
	})
	comment, err := s.AddComment(roomA.ID, "url-comment-1", Selection{
		MessageID:  msgPreview.ID,
		Quote:      "保存设置",
		Text:       "按钮圆角再大一点",
		TargetPath: appURL,
		TargetKind: "url",
		TargetMeta: string(metaBytes),
	})
	if err != nil {
		t.Fatalf("AddComment on url: %v", err)
	}
	if comment.TargetPath != wantCanonical || comment.TargetKind != "url" {
		t.Fatalf("comment canonicalization: %+v", comment)
	}

	// Unauthorized port comment is rejected.
	if _, err := s.AddComment(roomA.ID, "url-comment-bad", Selection{
		MessageID:  msgPreview.ID,
		Quote:      "bad",
		Text:       "bad",
		TargetPath: "http://localhost:59999/",
		TargetKind: "url",
	}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected unauthorized comment port ErrForbidden, got %v", err)
	}

	if _, err := s.FromUserWithComments(roomA.ID, Codex, "send-url-note", "请按批注调整", nil, []int64{comment.ID}); err != nil {
		t.Fatalf("FromUserWithComments: %v", err)
	}
	desk.mu.Lock()
	lastPrompt := desk.delivered[len(desk.delivered)-1]
	desk.mu.Unlock()
	for _, want := range []string{
		"网页 " + wantCanonical + " [url]",
		`节点：button#save-btn (<button class="primary" id="save-btn">) · 区域：x 12.0%, y 34.0%, w 25.0%, h 8.0%`,
		"按钮圆角再大一点",
	} {
		if !strings.Contains(lastPrompt, want) {
			t.Fatalf("delivered prompt missing %q:\n%s", want, lastPrompt)
		}
	}

	// 6) Archiving the room immediately revokes active tokens and blocks re-authorization.
	if err := s.Archive(roomA.ID); err != nil {
		t.Fatalf("Archive: %v", err)
	}
	if _, err := s.ProxyPreview(context.Background(), tok, "/app", "", http.MethodGet, "", "text/html", base, nil); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected archived room token revocation ErrForbidden, got %v", err)
	}
	if _, err := s.Artifact(roomA.ID, appURL, "codex"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected archived room Artifact ErrForbidden, got %v", err)
	}
}
