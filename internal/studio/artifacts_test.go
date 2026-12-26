package studio

import (
	"bytes"
	"encoding/base64"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type artifactTestDesktop struct {
	root      string
	mu        sync.Mutex
	delivered []string
}

func (d *artifactTestDesktop) catalog() Catalog {
	c1 := Session{ID: "c1", ProjectID: "pc1", Project: "files", Path: d.root, Title: "Codex files"}
	a1 := Session{ID: "a1", ProjectID: "pa1", Project: "files", Path: d.root, Title: "Agy files"}
	return Catalog{Agents: []AgentCatalog{
		{ID: Codex, Label: "Codex", Available: true, Sessions: []Session{c1}, Projects: []Project{{ID: "pc1", Name: "files", Path: d.root, Sessions: []Session{c1}}}},
		{ID: Agy, Label: "Antigravity", CanCreate: true, Available: true, Sessions: []Session{a1}, Projects: []Project{{ID: "pa1", Name: "files", Path: d.root, Sessions: []Session{a1}}}},
		{ID: Dsh, Label: "DSH", CanCreate: true, Available: true, Sessions: []Session{}, Projects: []Project{}},
	}}
}
func (d *artifactTestDesktop) Sessions() Catalog { return d.catalog() }
func (d *artifactTestDesktop) Ready() bool       { return true }
func (d *artifactTestDesktop) CreateSession(provider, projectID, path string) (Session, error) {
	return Session{}, errors.New("not needed")
}
func (d *artifactTestDesktop) Deliver(to, id, from, body string) Receipt {
	d.mu.Lock()
	d.delivered = append(d.delivered, to+":"+body)
	d.mu.Unlock()
	return Receipt{Status: "accepted"}
}

func writeArtifactFixture(t *testing.T, dir, name, content string) string {
	t.Helper()
	full := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(full), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	return full
}

const onePixelPNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

func openArtifactTest(t *testing.T) (*Service, *artifactTestDesktop, Room, string, string) {
	t.Helper()
	home, project, data := t.TempDir(), t.TempDir(), t.TempDir()
	d := &artifactTestDesktop{root: project}
	s, err := Open(filepath.Join(data, "studio.db"), d)
	if err != nil {
		t.Fatal(err)
	}
	s.Home = home
	t.Cleanup(func() { s.Close() })
	room, err := s.CreateRoom("files", map[string]MemberSpec{Codex: {SessionID: "c1"}, Agy: {SessionID: "a1"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	return s, d, room, home, project
}

func TestArtifactKindsResolutionRawAndSecurity(t *testing.T) {
	s, _, room, home, project := openArtifactTest(t)
	writeArtifactFixture(t, project, "plan.md", "# Plan\n\nShip **artifact viewer**.\nSecond line.\n")
	writeArtifactFixture(t, project, "main.go", "package main\n\nfunc main() {\n\tprintln(\"hello\")\n}\n")
	writeArtifactFixture(t, project, "page.html", "<!doctype html><h1 id=\"title\">Artifact demo</h1><p>Hello <strong>HTML</strong></p><script>document.body.dataset.ran='yes'</script>")
	pngRaw, _ := base64.StdEncoding.DecodeString(onePixelPNG)
	if err := os.WriteFile(filepath.Join(project, "image.png"), pngRaw, 0600); err != nil {
		t.Fatal(err)
	}
	writeArtifactFixture(t, project, "clip.mp4", "fake-mp4-bytes")
	writeArtifactFixture(t, project, "unsupported.pdf", "%PDF-1.4\nplain ascii pdf body\n")
	writeArtifactFixture(t, project, "big.txt", strings.Repeat("a", MaxArtifactTextBytes+1))
	writeArtifactFixture(t, project, "Dockerfile", "FROM scratch\n")
	writeArtifactFixture(t, home, "notes.txt", "home note\n")

	real := func(path string) string {
		t.Helper()
		resolved, err := filepath.EvalSymlinks(path)
		if err != nil {
			t.Fatal(err)
		}
		return resolved
	}
	get := func(raw, sender string) Artifact {
		t.Helper()
		a, err := s.Artifact(room.ID, raw, sender)
		if err != nil {
			t.Fatalf("artifact %q: %v", raw, err)
		}
		return a
	}
	md := get("plan.md", Codex)
	if md.Kind != "markdown" || md.Name != "plan.md" || md.Path != real(filepath.Join(project, "plan.md")) || !strings.Contains(md.Content, "artifact viewer") || md.MIME != "text/markdown; charset=utf-8" || md.Comments == nil {
		t.Fatalf("markdown artifact: %+v", md)
	}
	// Relative links resolve with sender first, then other present members.
	for _, raw := range []string{"./main.go", "main.go#L3", "main.go:3:2"} {
		text := get(raw, Codex)
		if text.Kind != "text" || text.Name != "main.go" || !strings.Contains(text.Content, "func main()") {
			t.Fatalf("relative text %q: %+v", raw, text)
		}
	}
	if got := get("main.go", ""); got.Kind != "text" {
		t.Fatalf("sender fallback: %+v", got)
	}
	if got := get("~/notes.txt", Codex); got.Kind != "text" || got.Name != "notes.txt" {
		t.Fatalf("tilde path: %+v", got)
	}
	if got := get("Dockerfile", Codex); got.Kind != "text" || !strings.Contains(got.Content, "FROM scratch") {
		t.Fatalf("extensionless text: %+v", got)
	}
	fileURL := (&url.URL{Scheme: "file", Path: filepath.Join(project, "page.html")}).String() + "#L1"
	htmlArtifact := get(fileURL, Codex)
	if htmlArtifact.Kind != "html" || !strings.Contains(htmlArtifact.Content, "Artifact demo") || htmlArtifact.MIME != "text/html; charset=utf-8" {
		t.Fatalf("html artifact: %+v", htmlArtifact)
	}
	image := get("image.png", Codex)
	if image.Kind != "image" || image.MIME != "image/png" || image.Size != int64(len(pngRaw)) {
		t.Fatalf("image artifact: %+v", image)
	}
	video := get("clip.mp4", Codex)
	if video.Kind != "video" || video.MIME != "video/mp4" {
		t.Fatalf("video artifact: %+v", video)
	}
	pdf := get("unsupported.pdf", Codex)
	if pdf.Kind != "unsupported" || pdf.Reason == "" || pdf.Content != "" {
		t.Fatalf("unsupported artifact: %+v", pdf)
	}
	big := get("big.txt", Codex)
	if big.Kind != "unsupported" || !strings.Contains(big.Reason, "超过") {
		t.Fatalf("oversized artifact: %+v", big)
	}
	if _, _, err := s.resolveArtifactPath(room, "missing.md", Codex); !errors.Is(err, ErrMissing) || !errors.Is(err, ErrArtifactMissing) {
		t.Fatalf("missing artifact error: %v", err)
	}
	if _, _, err := s.resolveArtifactPath(room, project, Codex); err == nil || !strings.Contains(err.Error(), "目录") {
		t.Fatalf("directory artifact error: %v", err)
	}
	// Raw binary bytes and MIME types.
	rawPNG, mimeType, err := s.ArtifactRaw(room.ID, "image.png", Codex, false)
	if err != nil || mimeType != "image/png" || !bytes.Equal(rawPNG, pngRaw) {
		t.Fatalf("raw image: %s %v", mimeType, err)
	}
	if small, smallType, err := s.ArtifactRaw(room.ID, "image.png", Codex, true); err != nil || smallType != "image/png" || len(small) == 0 {
		t.Fatalf("thumb image: %s %v", smallType, err)
	}
	if rawVideo, kind, err := s.ArtifactRaw(room.ID, "clip.mp4", Codex, false); err != nil || kind != "video/mp4" || string(rawVideo) != "fake-mp4-bytes" {
		t.Fatalf("raw video: %s %v", kind, err)
	}
	if _, _, err := s.ArtifactRaw(room.ID, "unsupported.pdf", Codex, false); err == nil {
		t.Fatal("raw unsupported should fail")
	}
	// Security boundaries: sensitive dotfiles, key directories and StudioWire data.
	writeArtifactFixture(t, project, ".env", "SECRET=1\n")
	writeArtifactFixture(t, project, ".env.example", "PUBLIC=1\n")
	writeArtifactFixture(t, project, ".env.local", "LOCAL=1\n")
	writeArtifactFixture(t, project, "id_rsa", "PRIVATE KEY\n")
	writeArtifactFixture(t, project, "credentials.json", "{}\n")
	writeArtifactFixture(t, home, ".ssh/id_ed25519", "PRIVATE\n")
	writeArtifactFixture(t, home, ".gnupg/secring.gpg", "PRIVATE\n")
	writeArtifactFixture(t, home, ".aws/credentials", "PRIVATE\n")
	dataDir := filepath.Dir(s.mediaDir)
	writeArtifactFixture(t, dataDir, "access-key", "secret-key")
	writeArtifactFixture(t, dataDir, "dsh-plugin/index.js", "// allowed plugin\n")
	for _, blocked := range []string{
		".env", ".env.local", "id_rsa", "credentials.json",
		filepath.Join(home, ".ssh/id_ed25519"),
		filepath.Join(home, ".gnupg/secring.gpg"),
		filepath.Join(home, ".aws/credentials"),
		filepath.Join(dataDir, "access-key"),
		filepath.Join(dataDir, "studio.db"),
	} {
		if _, _, err := s.resolveArtifactPath(room, blocked, Codex); err == nil || !strings.Contains(err.Error(), "敏感路径") {
			t.Fatalf("blocked path %q: %v", blocked, err)
		}
	}
	if got := get(".env.example", Codex); got.Kind != "text" || !strings.Contains(got.Content, "PUBLIC") {
		t.Fatalf("safe env example: %+v", got)
	}
	if got := get(filepath.Join(dataDir, "dsh-plugin/index.js"), Codex); got.Kind != "text" {
		t.Fatalf("dsh-plugin should remain readable: %+v", got)
	}
}

func TestAgentSendingImagesAndMediaShorthand(t *testing.T) {
	s, d, room, _, project := openArtifactTest(t)
	pngRaw, _ := base64.StdEncoding.DecodeString(onePixelPNG)
	if err := os.WriteFile(filepath.Join(project, "shot.png"), pngRaw, 0600); err != nil {
		t.Fatal(err)
	}
	writeArtifactFixture(t, project, ".env", "SECRET=1\n")
	writeArtifactFixture(t, project, "not-image.txt", "hello\n")

	msg, err := s.FromAgentWithImages(Codex, "c1", User, "agent-image-only", "", []string{"shot.png"})
	if err != nil || msg.From != Codex || msg.To != User || msg.Body != "" || len(msg.Images) != 1 || msg.Images[0].Name != "shot.png" {
		t.Fatalf("agent image-only message: %+v %v", msg, err)
	}
	day, file, ok := strings.Cut(msg.Images[0].ID, "/")
	if !ok || day == "" || file == "" {
		t.Fatalf("image id: %q", msg.Images[0].ID)
	}
	full, mime, err := s.MediaPath(day, file)
	if err != nil || mime != "image/png" || full != msg.Images[0].Path {
		t.Fatalf("persisted media path: %s %s %v", full, mime, err)
	}
	saved, _ := os.ReadFile(full)
	if !bytes.Equal(saved, pngRaw) {
		t.Fatal("saved image bytes changed")
	}
	// media/<day>/<file> shorthand resolves directly to immutable saved media.
	short := Artifact{}
	if short, err = s.Artifact(room.ID, "media/"+msg.Images[0].ID, ""); err != nil || short.Kind != "image" || short.Name != file {
		t.Fatalf("media shorthand: %+v %v", short, err)
	}
	if raw, rawType, err := s.ArtifactRaw(room.ID, "media/"+msg.Images[0].ID, "", true); err != nil || rawType != "image/png" || len(raw) == 0 {
		t.Fatalf("media shorthand raw: %s %v", rawType, err)
	}

	// Agent can send an image and caption to another agent.
	caption, err := s.FromAgentWithImages(Codex, "c1", Agy, "agent-to-peer", "see attached", []string{"shot.png"})
	if err != nil || caption.To != Agy || len(caption.Images) != 1 || len(d.delivered) != 1 {
		t.Fatalf("agent to peer with image: %+v %v delivered=%v", caption, err, d.delivered)
	}
	peerBody := d.delivered[0]
	if !strings.HasPrefix(peerBody, "antigravity:") || !strings.Contains(peerBody, "附带图片已保存在本机") || !strings.Contains(peerBody, caption.Images[0].Path) || !strings.HasSuffix(peerBody, "see attached") {
		t.Fatalf("peer delivery body: %q", peerBody)
	}
	if _, err := s.FromAgentWithImages(Codex, "c1", User, "bad-count", "x", []string{"shot.png", "shot.png", "shot.png", "shot.png", "shot.png", "shot.png", "shot.png", "shot.png", "shot.png", "shot.png"}); err == nil || !strings.Contains(err.Error(), "最多附加 9 张") {
		t.Fatalf("image count limit: %v", err)
	}
	if _, err := s.FromAgentWithImages(Codex, "c1", User, "bad-type", "x", []string{"not-image.txt"}); err == nil || !strings.Contains(err.Error(), "仅支持") {
		t.Fatalf("invalid image type: %v", err)
	}
	if _, err := s.FromAgentWithImages(Codex, "c1", User, "secret", "x", []string{".env"}); err == nil || !strings.Contains(err.Error(), "敏感路径") {
		t.Fatalf("sensitive image path: %v", err)
	}
	if _, err := s.FromAgentWithImages(Codex, "c1", User, "missing", "x", []string{"missing.png"}); !errors.Is(err, ErrMissing) {
		t.Fatalf("missing image path: %v", err)
	}
}

func TestArtifactMacPermissionAndBlockedPromptGuard(t *testing.T) {
	s, _, room, home, project := openArtifactTest(t)
	docA := writeArtifactFixture(t, home, "Documents/Codex/2026-12-24/pi4b-juex/升级检查清单.md", "# 升级检查清单\n\n- 逐人切换\n")
	docB := writeArtifactFixture(t, home, "Documents/Codex/2026-12-24/pi4b-juex/拆分与升级方案.md", "# 拆分与升级方案\n")
	projFile := writeArtifactFixture(t, project, "plan.md", "# Project Plan\n")

	// 1. Permission denied inside ~/Documents surfaces ErrForbidden + macOS TCC hint, never ErrMissing.
	s.ArtifactReadFile = func(p string) ([]byte, error) {
		if strings.Contains(p, filepath.Join("Documents", "Codex")) {
			return nil, os.ErrPermission
		}
		return os.ReadFile(p)
	}
	_, err := s.Artifact(room.ID, docA, Codex)
	if !errors.Is(err, ErrForbidden) || errors.Is(err, ErrMissing) || !strings.Contains(err.Error(), "macOS 隐私权限不足") {
		t.Fatalf("expected macOS privacy ErrForbidden, got: %v", err)
	}

	// 2. General POSIX permission error outside ~/Documents/Desktop/Downloads.
	s.ArtifactReadFile = func(p string) ([]byte, error) {
		if p == projFile || strings.HasSuffix(p, "plan.md") {
			return nil, os.ErrPermission
		}
		return os.ReadFile(p)
	}
	_, err = s.Artifact(room.ID, projFile, Codex)
	if !errors.Is(err, ErrForbidden) || errors.Is(err, ErrMissing) || strings.Contains(err.Error(), "文稿/桌面/下载") {
		t.Fatalf("expected general ErrForbidden, got: %v", err)
	}

	// 3. Hung read inside ~/Documents (macOS TCC modal prompt waiting on desktop):
	//    - first call times out quickly and logs/returns TCC prompt hint;
	//    - second call to another file in ~/Documents fails fast without spawning a second hung reader;
	//    - project files outside ~/Documents remain unaffected;
	//    - once the desktop prompt unblocks, subsequent reads succeed immediately.
	s.ArtifactReadTimeout = 40 * time.Millisecond
	release := make(chan struct{})
	var docReads atomic.Int32
	s.ArtifactReadFile = func(p string) ([]byte, error) {
		if strings.Contains(p, filepath.Join("Documents", "Codex")) {
			n := docReads.Add(1)
			if n == 1 {
				<-release
			}
		}
		return os.ReadFile(p)
	}

	_, err = s.Artifact(room.ID, docA, Codex)
	if !errors.Is(err, ErrForbidden) || !strings.Contains(err.Error(), "隐私授权弹窗") {
		t.Fatalf("expected TCC prompt timeout error, got: %v", err)
	}
	if got := docReads.Load(); got != 1 {
		t.Fatalf("expected 1 blocked read, got %d", got)
	}

	start := time.Now()
	_, err = s.Artifact(room.ID, docB, Codex)
	if !errors.Is(err, ErrForbidden) || !strings.Contains(err.Error(), "隐私授权弹窗") {
		t.Fatalf("expected fast deduplicated TCC prompt error, got: %v", err)
	}
	if elapsed := time.Since(start); elapsed >= 30*time.Millisecond {
		t.Fatalf("deduplicated blocked scope took too long: %s", elapsed)
	}
	if got := docReads.Load(); got != 1 {
		t.Fatalf("expected second tap in blocked ~/Documents NOT to spawn another reader, got %d", got)
	}

	// Project files outside ~/Documents still load normally while ~/Documents is blocked.
	okProj, err := s.Artifact(room.ID, projFile, Codex)
	if err != nil || okProj.Kind != "markdown" {
		t.Fatalf("project artifact should still load while ~/Documents is blocked: %+v %v", okProj, err)
	}

	// User clicks Allow on the Mac -> blocked read finishes -> scope unblocks -> docA loads cleanly.
	close(release)
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		got, tryErr := s.Artifact(room.ID, docA, Codex)
		if tryErr == nil {
			if got.Kind != "markdown" || !strings.Contains(got.Content, "逐人切换") {
				t.Fatalf("recovered doc content mismatch: %+v", got)
			}
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("artifact scope did not recover after blocked read completed")
}
