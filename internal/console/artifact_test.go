package console

import (
	"encoding/base64"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type artifactConsoleDesktop struct{ root string }

func (d artifactConsoleDesktop) Sessions() studio.Catalog {
	c := studio.Session{ID: "c1", ProjectID: "p1", Project: "files", Path: d.root, Title: "Files"}
	return studio.Catalog{Agents: []studio.AgentCatalog{{ID: studio.Codex, Label: "Codex", Available: true, Sessions: []studio.Session{c}, Projects: []studio.Project{{ID: "p1", Name: "files", Path: d.root, Sessions: []studio.Session{c}}}}}}
}
func (d artifactConsoleDesktop) Ready() bool { return true }
func (d artifactConsoleDesktop) CreateSession(provider, projectID, path string) (studio.Session, error) {
	return studio.Session{}, nil
}
func (d artifactConsoleDesktop) Deliver(to, id, from, body string) studio.Receipt {
	return studio.Receipt{Status: "accepted"}
}

func consoleFile(t *testing.T, dir, name string, data []byte) {
	t.Helper()
	full := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(full), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, data, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestArtifactEndpointAndCSP(t *testing.T) {
	project, dataDir := t.TempDir(), t.TempDir()
	png, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	consoleFile(t, project, "plan.md", []byte("# Plan\n\nHello artifact.\n"))
	consoleFile(t, project, "main.go", []byte("package main\nfunc main() {}\n"))
	consoleFile(t, project, "page.html", []byte("<!doctype html><h1>Demo</h1>"))
	consoleFile(t, project, "image.png", png)
	consoleFile(t, project, "clip.mp4", []byte("fake-video"))
	consoleFile(t, project, "archive.zip", []byte("PK\x03\x04\x00binary"))
	consoleFile(t, project, ".env", []byte("SECRET=1\n"))
	consoleFile(t, dataDir, "access-key", []byte("secret"))
	s, err := studio.Open(filepath.Join(dataDir, "studio.db"), artifactConsoleDesktop{root: project})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Home = t.TempDir()
	room, err := s.CreateRoom("files", map[string]studio.MemberSpec{studio.Codex: {SessionID: "c1"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	h := HTTP("0.0.0.0:0", "secret", s)
	headers := []ut.Header{{Key: "X-StudioWire", Value: "1"}, {Key: "Authorization", Value: "Bearer secret"}, {Key: "Accept-Language", Value: "zh-CN"}}
	get := func(path string) (int, []byte, *ut.ResponseRecorder) {
		t.Helper()
		res := ut.PerformRequest(h.Engine, "GET", path, nil, headers...)
		return res.Code, append([]byte(nil), res.Body.Bytes()...), res
	}
	artifactPath := "/api/rooms/" + room.ID + "/artifact?path="
	for _, tc := range []struct {
		path string
		kind string
	}{
		{"plan.md", "markdown"}, {"main.go", "text"}, {"page.html", "html"}, {"image.png", "image"}, {"clip.mp4", "video"}, {"archive.zip", "unsupported"},
	} {
		code, body, _ := get(artifactPath + url.QueryEscape(tc.path) + "&sender=codex")
		if code != 200 {
			t.Fatalf("%s: status %d body %s", tc.path, code, body)
		}
		var got studio.Artifact
		if err := json.Unmarshal(body, &got); err != nil || got.Kind != tc.kind {
			t.Fatalf("%s artifact: %+v %v %s", tc.path, got, err, body)
		}
		if tc.kind == "unsupported" && (got.Reason == "" || len(got.Comments) != 0) {
			t.Fatalf("unsupported metadata: %+v", got)
		}
	}
	code, raw, res := get(artifactPath + "image.png&sender=codex&raw=1")
	if code != 200 || string(raw) != string(png) || !strings.HasPrefix(string(res.Header().Peek("Content-Type")), "image/png") {
		t.Fatalf("raw image: %d %q %s", code, res.Header().Peek("Content-Type"), raw)
	}
	code, raw, res = get(artifactPath + "clip.mp4&sender=codex&raw=1")
	if code != 200 || string(raw) != "fake-video" || string(res.Header().Peek("Content-Type")) != "video/mp4" {
		t.Fatalf("raw video: %d %s %s", code, res.Header().Peek("Content-Type"), raw)
	}
	if code, body, _ := get(artifactPath + "missing.md&sender=codex"); code != 404 || !strings.Contains(string(body), "文件不存在") {
		t.Fatalf("missing artifact: %d %s", code, body)
	}
	for _, blocked := range []string{".env", filepath.Join(dataDir, "access-key")} {
		if code, body, _ := get(artifactPath + url.QueryEscape(blocked) + "&sender=codex"); code != 403 || !strings.Contains(string(body), "敏感路径") {
			t.Fatalf("blocked artifact %s: %d %s", blocked, code, body)
		}
	}
	// macOS TCC permission denial under ~/Documents maps to HTTP 403 with localized guidance.
	docPath := filepath.Join(s.Home, "Documents", "checklist.md")
	consoleFile(t, filepath.Dir(docPath), "checklist.md", []byte("# Checklist\n"))
	s.ArtifactReadFile = func(p string) ([]byte, error) {
		if strings.Contains(p, filepath.Join("Documents", "checklist.md")) {
			return nil, os.ErrPermission
		}
		return os.ReadFile(p)
	}
	if code, body, _ := get(artifactPath + url.QueryEscape(docPath) + "&sender=codex"); code != 403 || !strings.Contains(string(body), "隐私与安全性") {
		t.Fatalf("zh TCC 403: %d %s", code, body)
	}
	enRes := ut.PerformRequest(h.Engine, "GET", artifactPath+url.QueryEscape(docPath)+"&sender=codex", nil,
		ut.Header{Key: "X-StudioWire", Value: "1"},
		ut.Header{Key: "Authorization", Value: "Bearer secret"},
		ut.Header{Key: "Accept-Language", Value: "en-US"},
	)
	var enErr struct {
		Error string `json:"error"`
	}
	if enRes.Code != 403 || json.Unmarshal(enRes.Body.Bytes(), &enErr) != nil || !strings.Contains(enErr.Error, "Privacy & Security") {
		t.Fatalf("en TCC 403: %d %s", enRes.Code, enRes.Body.String())
	}
	s.ArtifactReadFile = nil
	// CSP on the parent allows media/blob playback and same-origin frame; the
	// frame itself is served with a unique-origin script sandbox.
	if code, body, res := get("/"); code != 200 || !strings.Contains(string(res.Header().Peek("Content-Security-Policy")), "media-src 'self' data: blob:; frame-src 'self'") {
		t.Fatalf("parent CSP: %d %s bodylen=%d", code, res.Header().Peek("Content-Security-Policy"), len(body))
	}
	code, body, res := get("/artifact-frame.html")
	if code != 200 || !strings.Contains(string(res.Header().Peek("Content-Security-Policy")), "sandbox allow-scripts;") || !strings.Contains(string(body), "sw-artifact") {
		t.Fatalf("artifact frame: %d %s", code, res.Header().Peek("Content-Security-Policy"))
	}
}

func TestLocalizeRuntimeStateDetails(t *testing.T) {
	room := studio.Room{Members: studio.Members{
		studio.Codex: {State: studio.StateError, StateDetail: "最近回合执行失败"},
		studio.Agy:   {State: studio.StateError, StateDetail: "Antigravity 未就绪"},
		studio.Dsh:   {State: studio.StateWorking},
	}}
	localRoom(&room, i18n.English)
	if room.Members[studio.Codex].StateDetail != "The last turn failed." || room.Members[studio.Agy].StateDetail != "Antigravity offline" || room.Members[studio.Dsh].State != studio.StateWorking {
		t.Fatalf("localized room states: %+v", room.Members)
	}
	catalog := localCatalog(studio.Catalog{Agents: []studio.AgentCatalog{{ID: studio.Codex, Sessions: []studio.Session{{State: studio.StateError, StateDetail: "最近回合执行失败"}}}}}, i18n.English)
	if catalog.Agents[0].Sessions[0].StateDetail != "The last turn failed." {
		t.Fatalf("localized catalog state: %+v", catalog)
	}
}
