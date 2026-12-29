package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"crypto/sha256"
	"encoding/base64"
	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/v1v4l4v1d4/studiowire/internal/agent"
	"github.com/v1v4l4v1d4/studiowire/internal/console"
	"github.com/v1v4l4v1d4/studiowire/internal/hub"
	"github.com/v1v4l4v1d4/studiowire/internal/link"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type delivery struct{ to, id, from, body string }
type fake struct {
	mu          sync.Mutex
	sent        []delivery
	createdSeq  int
	extraCodex  []studio.Session
	extraAgy    []studio.Session
	extraDsh    []studio.Session
	project     string
	prefix      string
	sidecarOff  bool
	codexCreate bool
	onDeliver   func(to, id, from, body string)
}

func (d *fake) Ready() bool { return !d.sidecarOff }
func (d *fake) CreateSession(provider, projectID, path string) (studio.Session, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if provider == studio.Codex && !d.codexCreate {
		return studio.Session{}, fmt.Errorf("Codex 仅支持选择已有会话")
	}
	if provider == studio.Agy && d.sidecarOff {
		return studio.Session{}, fmt.Errorf("请打开 Antigravity 并启用 StudioWire Sidecar")
	}
	d.createdSeq++
	id := fmt.Sprintf("%snew-%s-%d", d.prefix, provider, d.createdSeq)
	proj := d.project
	if proj == "" {
		proj = "same"
	}
	if strings.HasSuffix(projectID, "-empty") {
		proj = "emptyproj"
	}
	s := studio.Session{ID: id, ProjectID: projectID, Project: proj, Path: path, Title: "新建会话 " + id}
	switch provider {
	case studio.Codex:
		d.extraCodex = append(d.extraCodex, s)
	case studio.Agy:
		d.extraAgy = append(d.extraAgy, s)
	case studio.Dsh:
		d.extraDsh = append(d.extraDsh, s)
	default:
		return studio.Session{}, fmt.Errorf("不支持的会话类型")
	}
	return s, nil
}
func (d *fake) Sessions() studio.Catalog {
	d.mu.Lock()
	extraC := append([]studio.Session(nil), d.extraCodex...)
	extraA := append([]studio.Session(nil), d.extraAgy...)
	extraD := append([]studio.Session(nil), d.extraDsh...)
	d.mu.Unlock()
	proj := d.project
	if proj == "" {
		proj = "same"
	}
	p := d.prefix
	cpID, apID, dpID := p+"proj-c", p+"proj-a", p+"proj-d"
	session := func(id, pid string) studio.Session {
		return studio.Session{ID: id, ProjectID: pid, Project: proj, Path: "/work/" + proj, Title: "会话 " + id}
	}
	var cList, aList, dList []studio.Session
	if p != "" {
		cList = []studio.Session{session(p+"c1", cpID), session(p+"c2", cpID)}
		aList = []studio.Session{session(p+"a1", apID), session(p+"a2", apID)}
		dList = []studio.Session{session(p+"d1", dpID), session(p+"d2", dpID)}
	} else {
		cList = []studio.Session{session("c1", cpID), session("c2", cpID)}
		aList = []studio.Session{session("a1", apID), session("a2", apID)}
		dList = []studio.Session{session("d1", dpID), session("d2", dpID)}
	}
	filterProj := func(base []studio.Session, extras []studio.Session, pid string) []studio.Session {
		out := make([]studio.Session, 0, len(base)+len(extras))
		for _, s := range extras {
			if s.ProjectID == pid {
				out = append(out, s)
			}
		}
		out = append(out, base...)
		return out
	}
	allC := append(append([]studio.Session(nil), extraC...), cList...)
	allA := append(append([]studio.Session(nil), extraA...), aList...)
	allD := append(append([]studio.Session(nil), extraD...), dList...)
	return studio.Catalog{Agents: []studio.AgentCatalog{
		{ID: studio.Codex, Label: "Codex", Available: true, CanCreate: d.codexCreate, Sessions: allC, Projects: []studio.Project{
			{ID: cpID, Name: proj, Path: "/work/" + proj, Sessions: filterProj(cList, extraC, cpID), ExistingOnly: d.codexCreate},
			{ID: p + "proj-c-empty", Name: "emptyproj", Path: "/work/emptyproj", Sessions: filterProj(nil, extraC, p+"proj-c-empty")},
		}},
		{ID: studio.Agy, Label: "Antigravity", CanCreate: true, Available: true, Sessions: allA, Projects: []studio.Project{
			{ID: apID, Name: proj, Path: "/work/" + proj, Sessions: filterProj(aList, extraA, apID)},
			{ID: p + "proj-a-empty", Name: "emptyproj", Path: "/work/emptyproj", Sessions: filterProj(nil, extraA, p+"proj-a-empty")},
		}},
		{ID: studio.Dsh, Label: "DSH", CanCreate: true, Available: true, Sessions: allD, Projects: []studio.Project{
			{ID: dpID, Name: proj, Path: "/work/" + proj, Sessions: filterProj(dList, extraD, dpID)},
			{ID: p + "proj-d-empty", Name: "emptyproj", Path: "/work/emptyproj", Sessions: filterProj(nil, extraD, p+"proj-d-empty")},
		}},
	}}
}
func (d *fake) Deliver(to, id, from, body string) studio.Receipt {
	d.mu.Lock()
	if to == studio.Agy && d.sidecarOff {
		d.mu.Unlock()
		return studio.Receipt{Status: "failed", Detail: "Sidecar 离线"}
	}
	if to != studio.Codex && to != studio.Agy && to != studio.Dsh {
		d.mu.Unlock()
		return studio.Receipt{Status: "failed", Detail: "无效的桌面消息路由"}
	}
	d.sent = append(d.sent, delivery{to, id, from, body})
	hook := d.onDeliver
	d.mu.Unlock()
	if hook != nil {
		hook(to, id, from, body)
	}
	if to == studio.Codex {
		return studio.Receipt{Status: "queued"}
	}
	return studio.Receipt{Status: "accepted"}
}
func fixture(t *testing.T) (*studio.Service, *fake) {
	t.Helper()
	d := new(fake)
	s, err := studio.Open(filepath.Join(t.TempDir(), "db"), d)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s, d
}

func TestCodexProjectMembership(t *testing.T) {
	s, d := fixture(t)
	d.codexCreate = true
	h := console.HTTP("0.0.0.0:0", "secret", s)
	post := func(path, payload string, want int) studio.Room {
		t.Helper()
		r := ut.PerformRequest(h.Engine, "POST", "/api/rooms"+path, &ut.Body{Body: strings.NewReader(payload), Len: len(payload)},
			ut.Header{Key: "X-StudioWire", Value: "1"}, ut.Header{Key: "Authorization", Value: "Bearer secret"})
		if r.Code != want {
			t.Fatalf("response %d: %s", r.Code, r.Body.String())
		}
		var room studio.Room
		if want == 200 && json.Unmarshal(r.Body.Bytes(), &room) != nil {
			t.Fatal(r.Body.String())
		}
		return room
	}
	post("", `{"members":{"codex":{"project_id":"proj-c"}}}`, 400)
	room := post("", `{"members":{"antigravity":{"session_id":"a1"}}}`, 200)
	d.onDeliver = func(to, id, from, body string) {
		peer, err := s.Peer(to, id)
		if err != nil || peer.ID != room.ID || to != "codex" || from != "user" || !strings.HasSuffix(body, "initial-codex") || peer.Members[studio.Agy].ID != "a1" {
			t.Errorf("onboarding before binding: %#v %s %s %v", peer, to, body, err)
		}
	}
	change := `{"changes":{"codex":{"project_id":"proj-c-empty"}},"initial_prompt":"initial-codex"}`
	saved := post("/"+room.ID+"/members", change, 200)
	if saved.Members[studio.Codex].ProjectID != "proj-c-empty" || len(d.sent) != 1 || d.createdSeq != 1 {
		t.Fatalf("saved %+v deliveries %+v", saved, d.sent)
	}
	replacement := post("/"+room.ID+"/members", change, 200)
	if len(d.sent) != 2 || d.sent[0].id == d.sent[1].id || replacement.Members[studio.Codex].ID != d.sent[1].id {
		t.Fatalf("onboarding delivered to old session %+v", d.sent)
	}
	d.codexCreate = false
	post("/"+room.ID+"/members", change, 400)
	if d.createdSeq != 2 || len(d.sent) != 2 {
		t.Fatal("stale capability created or sent a message")
	}
}

func TestWebAPI(t *testing.T) {
	s, d := fixture(t)
	h := console.HTTP("0.0.0.0:0", "secret", s)
	headers := []ut.Header{{Key: "X-StudioWire", Value: "1"}, {Key: "Authorization", Value: "Bearer secret"}, {Key: "Accept-Language", Value: "zh-CN"}}
	if r := ut.PerformRequest(h.Engine, "GET", "/api/rooms", nil); r.Code != 401 {
		t.Fatal(r.Code)
	}
	// Cross-origin requests with valid Bearer access key and CORS preflight must succeed.
	if r := ut.PerformRequest(h.Engine, "OPTIONS", "/api/rooms", nil, ut.Header{Key: "Origin", Value: "https://panel.example"}); r.Code != 204 || string(r.Header().Peek("Access-Control-Allow-Origin")) != "*" || string(r.Header().Peek("Access-Control-Allow-Private-Network")) != "true" {
		t.Fatalf("preflight: %d %s", r.Code, r.Header().Header())
	}
	if r := ut.PerformRequest(h.Engine, "GET", "/api/rooms", nil, append(headers, ut.Header{Key: "Origin", Value: "https://panel.example"})...); r.Code != 200 || string(r.Header().Peek("Access-Control-Allow-Origin")) != "*" {
		t.Fatalf("cors get: %d", r.Code)
	}
	call := func(method, url, payload string, status int) string {
		t.Helper()
		r := ut.PerformRequest(h.Engine, method, "/api/"+url, &ut.Body{Body: strings.NewReader(payload), Len: len(payload)}, headers...)
		if r.Code != status {
			t.Fatalf("%s %s: got %d %s, expected %d", method, url, r.Code, r.Body.String(), status)
		}
		return r.Body.String()
	}
	check := func(s, sub string) {
		t.Helper()
		if !strings.Contains(s, sub) {
			t.Fatalf("missing %s in %s", sub, s)
		}
	}
	check(call("GET", "sessions", "", 200), "a1")
	check(call("GET", "rooms", "", 200), `"rooms":[]`)
	call("POST", "rooms", `{"codex":"fake","antigravity":"a1"}`, 400)
	call("POST", "rooms", `{"codex_project":"proj-c-empty","antigravity":"a1"}`, 400)
	call("POST", "rooms", `{}`, 400)
	call("POST", "rooms", `{"codex":["c1","c2"],"antigravity":"a1"}`, 400)
	// Generic creation with optional providers: solo Codex, then add, modify and remove members.
	var solo studio.Room
	if err := json.Unmarshal([]byte(call("POST", "rooms", `{"name":"solo","members":{"codex":{"session_id":"c2"}}}`, 200)), &solo); err != nil || solo.Members["codex"].ID != "c2" || solo.Members["antigravity"].ID != "" || len(solo.Members) != 1 {
		t.Fatalf("solo create: %+v %v", solo, err)
	}
	// Legacy single-side payload still adds an absent Antigravity member.
	if err := json.Unmarshal([]byte(call("POST", "rooms/"+solo.ID+"/members", `{"side":"antigravity","session_id":"a2"}`, 200)), &solo); err != nil || solo.Members["antigravity"].ID != "a2" {
		t.Fatalf("solo add member: %+v %v", solo, err)
	}
	// Replace the bound Codex conversation and add DSH; initial prompt goes only to the new DSH conversation.
	if err := json.Unmarshal([]byte(call("POST", "rooms/"+solo.ID+"/members", `{"changes":{"codex":{"session_id":"c1"},"dsh":{"project_id":"proj-d-empty"}},"initial_prompt":"你好 DSH"}`, 200)), &solo); err != nil || solo.Members["codex"].ID != "c1" || solo.Members["antigravity"].ID != "a2" || !strings.HasPrefix(solo.Members["dsh"].ID, "new-dsh-") {
		t.Fatalf("solo change members: %+v %v", solo, err)
	}
	// Remove Agy, then add it back as an existing a1 session.
	var afterRemove studio.Room
	if err := json.Unmarshal([]byte(call("POST", "rooms/"+solo.ID+"/members", `{"changes":{"antigravity":{}}}`, 200)), &afterRemove); err != nil || afterRemove.Members["antigravity"].ID != "" || afterRemove.Members["dsh"].ID == "" {
		t.Fatalf("solo remove member: %+v %v", afterRemove, err)
	}
	solo = afterRemove
	if err := json.Unmarshal([]byte(call("POST", "rooms/"+solo.ID+"/members", `{"changes":{"antigravity":{"session_id":"a1"}}}`, 200)), &solo); err != nil || solo.Members["antigravity"].ID != "a1" {
		t.Fatalf("solo re-add member: %+v %v", solo, err)
	}
	// A session occupied by another active studio cannot be selected.
	var other studio.Room
	if err := json.Unmarshal([]byte(call("POST", "rooms", `{"members":{"codex":{"session_id":"c2"}}}`, 200)), &other); err != nil {
		t.Fatalf("other create: %+v %v", other, err)
	}
	check(call("POST", "rooms/"+solo.ID+"/members", `{"changes":{"codex":{"session_id":"c2"}}}`, 409), "占用")
	call("POST", "rooms/"+other.ID+"/archive", "{}", 200)
	// Removing the last remaining member is rejected.
	call("POST", "rooms/"+solo.ID+"/members", `{"changes":{"codex":{},"antigravity":{},"dsh":{}}}`, 400)
	call("POST", "rooms/"+solo.ID+"/archive", "{}", 200)
	d.mu.Lock()
	d.sent = nil
	d.mu.Unlock()
	var r studio.Room
	if err := json.Unmarshal([]byte(call("POST", "rooms", `{"codex":"c1","antigravity":"a1","name":"first"}`, 200)), &r); err != nil {
		t.Fatal(err)
	}
	check(call("GET", "rooms", "", 200), "first")
	call("POST", "rooms", `{"codex":"c1","antigravity":"a2"}`, 409)
	call("POST", "rooms", `{"codex":"c2","antigravity":"a1"}`, 409)
	path := "rooms/" + r.ID + "/messages"
	call("POST", path, `{"from":"codex","to":"antigravity","key":"k","body":"danger"}`, 400)
	call("POST", path, `{"to":"outside","key":"k","body":"danger"}`, 400)
	call("POST", path, `{"to":"codex","key":"k","body":" "}`, 400)
	var firstMsg studio.Message
	if err := json.Unmarshal([]byte(call("POST", path, `{"to":"codex","key":"k","body":"hello"}`, 200)), &firstMsg); err != nil || firstMsg.ID == 0 {
		t.Fatalf("first message: %+v %v", firstMsg, err)
	}
	call("POST", path, `{"to":"codex","key":"k","body":"hello"}`, 200)
	call("POST", path, `{"to":"codex","key":"k","body":"different"}`, 409)
	call("POST", path, `{"to":"antigravity","key":"k","body":"hello"}`, 409)
	check(call("POST", path, `{"to":"antigravity","key":"k2","body":"hi"}`, 200), "accepted")
	if len(d.sent) != 2 || d.sent[0] != (delivery{"codex", "c1", "user", "hello"}) || d.sent[1] != (delivery{"antigravity", "a1", "user", "hi"}) {
		t.Fatalf("%+v", d.sent)
	}
	// Default broadcast (omitted or "all") delivers one message to both agents.
	bcast := call("POST", path, `{"key":"kb","body":"broadcast"}`, 200)
	check(bcast, `"to":"all"`)
	check(bcast, `"deliveries":[`)
	if len(d.sent) != 4 {
		t.Fatalf("broadcast deliveries: %+v", d.sent)
	}
	call("GET", "rooms/not-found/messages", "", 404)
	call("GET", path+"?before=0", "", 400)
	check(call("GET", fmt.Sprintf("%s?before=%d", path, firstMsg.ID+1), "", 200), "hello")
	comments := "rooms/" + r.ID + "/comments"
	notePayload := fmt.Sprintf(`{"key":"comment","message_id":%d,"start":1,"end":4,"quote":"ell","text":"解释一下"}`, firstMsg.ID)
	call("POST", comments, strings.Replace(notePayload, "ell", "bad", 1), 400)
	var note studio.Comment
	if err := json.Unmarshal([]byte(call("POST", comments, notePayload, 200)), &note); err != nil || note.ID == 0 {
		t.Fatal(note, err)
	}
	check(call("GET", path, "", 200), `"comments":[`)
	bundle := fmt.Sprintf(`{"key":"batch","to":"codex","comment_ids":[%d]}`, note.ID)
	check(call("POST", path, bundle, 200), `"comment_batch":[`)
	call("POST", path, bundle, 200)
	if len(d.sent) != 5 {
		t.Fatal("comment retry delivered twice", d.sent)
	}
	check(d.sent[4].body, "h【ell】o")
	check(d.sent[4].body, "解释一下")
	call("POST", comments+"/delete", fmt.Sprintf(`{"id":%d}`, note.ID), 200)
	call("POST", path, strings.Replace(bundle, "batch", "deleted", 1), 400)
	check(call("GET", path, "", 200), `"comment_batch":[`)

	// Reject the entire oversized batch, then accept nine images with the same request key.
	images := make([]studio.ImageUpload, 10)
	for i := range images {
		images[i] = studio.ImageUpload{
			Name: fmt.Sprintf("image-%d.png", i+1),
			Data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
		}
	}
	sendImages := func(count, status int) string {
		t.Helper()
		data, err := json.Marshal(images[:count])
		if err != nil {
			t.Fatal(err)
		}
		return call("POST", path, fmt.Sprintf(`{"key":"photos","to":"codex","images":%s}`, data), status)
	}
	check(sendImages(10, 400), "最多附加 9 个附件")
	var album studio.Message
	if err := json.Unmarshal([]byte(sendImages(9, 200)), &album); err != nil || len(album.Images) != 9 || len(d.sent) != 6 {
		t.Fatalf("unexpected album: %+v, deliveries: %d, err: %v", album, len(d.sent), err)
	}
	for i, image := range album.Images {
		if image.Name != images[i].Name || image.Path == "" || !strings.Contains(d.sent[5].body, image.Path) {
			t.Fatalf("missing or out-of-order image %d: %+v", i+1, image)
		}
	}
	check(call("GET", path, "", 200), "image-9.png")

	call("POST", "rooms/"+r.ID+"/archive", "{}", 200)
	call("POST", path, `{"to":"codex","key":"k3","body":"new"}`, 404)
	check(call("GET", path, "", 200), "hi")
	if _, err := s.Peer("codex", "c1"); err == nil {
		t.Fatal("archived session still paired")
	}
	call("POST", "rooms", `{"codex":"c1","antigravity":"a1"}`, 200)
	call("POST", "send", `{}`, 404)
}

func TestCrossOriginAndLocalAuth(t *testing.T) {
	s, _ := fixture(t)
	h := console.HTTP("0.0.0.0:0", "fixture-only", s)
	do := func(method, target, key, origin string, withHeader bool, status int) *ut.ResponseRecorder {
		t.Helper()
		var headers []ut.Header
		if withHeader {
			headers = append(headers, ut.Header{Key: "X-StudioWire", Value: "1"})
		}
		if key != "" {
			headers = append(headers, ut.Header{Key: "Authorization", Value: "Bearer " + key})
		}
		if origin != "" {
			headers = append(headers, ut.Header{Key: "Origin", Value: origin})
		}
		r := ut.PerformRequest(h.Engine, method, target, nil, headers...)
		if r.Code != status {
			t.Fatalf("%s %s (key=%q origin=%q): got %d, want %d: %s", method, target, key, origin, r.Code, status, r.Body.String())
		}
		return r
	}
	const remote = "http://studio.example:12307/api/rooms"
	const local = "http://localhost:12307/api/rooms"
	do("OPTIONS", remote, "", "https://yacd.example", false, 204)
	do("GET", remote, "", "", true, 401)
	do("GET", remote, "wrong", "https://yacd.example", true, 401)
	do("GET", remote, "fixture-only", "https://yacd.example", false, 401)
	r := do("GET", remote, "fixture-only", "https://yacd.example", true, 200)
	if !strings.Contains(r.Body.String(), `"rooms":[]`) || strings.Contains(r.Body.String(), `"session"`) {
		t.Fatalf("unexpected rooms response: %s", r.Body.String())
	}
	// Note: ut.PerformRequest uses an empty RemoteAddr, so real TCP loopback is covered below.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()
	srv := console.HTTP(addr, "fixture-only", s)
	go srv.Spin()
	t.Cleanup(func() { _ = srv.Shutdown(context.Background()) })
	client := &http.Client{Timeout: 3 * time.Second}
	req := func(host, key, origin string) int {
		t.Helper()
		for range 30 {
			q, _ := http.NewRequest("GET", "http://"+addr+"/api/rooms", nil)
			q.Host = host
			q.Header.Set("X-StudioWire", "1")
			if key != "" {
				q.Header.Set("Authorization", "Bearer "+key)
			}
			if origin != "" {
				q.Header.Set("Origin", origin)
			}
			res, err := client.Do(q)
			if err == nil {
				_ = res.Body.Close()
				return res.StatusCode
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Fatal("server did not start")
		return 0
	}
	if code := req("localhost:12307", "", ""); code != 200 {
		t.Fatalf("local keyless: %d", code)
	}
	if code := req("localhost:12307", "", "http://localhost:5173"); code != 200 {
		t.Fatalf("local cross-port keyless: %d", code)
	}
	if code := req("localhost:12307", "", "https://evil.example"); code != 401 {
		t.Fatalf("foreign origin bypassed local auth: %d", code)
	}
	if code := req("localhost:12307", "wrong", ""); code != 401 {
		t.Fatalf("explicit wrong key on localhost should fail: %d", code)
	}
	if code := req("localhost:12307", "fixture-only", "https://panel.example"); code != 200 {
		t.Fatalf("valid key from foreign origin: %d", code)
	}
	if code := req("studio.example:12307", "", ""); code != 401 {
		t.Fatalf("non-local host without key: %d", code)
	}
	_ = local
}

// Run the real Cobra binary inside the test executable, including stdio MCP.
func TestMain(m *testing.M) {
	if os.Getenv("SW_HELPER") == "cli" || (len(os.Args) == 3 && os.Args[1] == "codex-relay") {
		main()
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestTwoRoomsCLIAndMCP(t *testing.T) {
	s, d := fixture(t)
	r, err := s.Create("one", "c1", "a1")
	if err != nil {
		t.Fatal(err)
	}
	r2, err := s.Create("two", "c2", "a2")
	if err != nil {
		t.Fatal(err)
	}
	home, err := os.MkdirTemp("/tmp", "sw-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(home)
	ln, err := net.Listen("unix", filepath.Join(home, "agent.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go agent.Serve(ln, s)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	cmd := func(src string, args ...string) *exec.Cmd {
		p := exec.CommandContext(ctx, os.Args[0], args...)
		p.Env = []string{"HOME=" + home, "STUDIOWIRE_HOME=" + home, "CODEX_THREAD_ID=" + src, "SW_HELPER=cli"}
		return p
	}
	for _, id := range []string{"", "missing", "a1"} {
		if cmd(id, "peers").Run() == nil {
			t.Fatal("unexpected access", id)
		}
	}
	peers, err := cmd("c1", "peers").CombinedOutput()
	var got studio.Room
	if err != nil || json.Unmarshal(peers, &got) != nil || got.ID != r.ID || got.Members["antigravity"].ID != "a1" || !strings.Contains(string(peers), `"recipients":["user","antigravity"]`) {
		t.Fatal(err, string(peers))
	}
	for range 2 {
		if out, e := cmd("c1", "send", "--id", "same", "--", "-hello").CombinedOutput(); e != nil {
			t.Fatal(e, string(out))
		}
	}
	if cmd("c1", "send", "--to", "a2", "hello").Run() == nil {
		t.Fatal("CLI accepted explicit destination")
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1.0"}, nil)
	sess, err := client.Connect(ctx, &mcp.CommandTransport{Command: cmd("c1", "mcp")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer sess.Close()
	call := func(id, name string, args map[string]any, success bool) string {
		t.Helper()
		result, err := sess.CallTool(ctx, &mcp.CallToolParams{Name: name, Meta: mcp.Meta{"antigravity.google/conversation_id": id, "antigravity.google/root_conversation_id": "a1"}, Arguments: args})
		if err != nil {
			if success {
				t.Fatal(err)
			}
			return ""
		}
		if success == result.IsError {
			t.Fatalf("unexpected tool result %+v", result)
		}
		return result.Content[0].(*mcp.TextContent).Text
	}
	if p := call("a2", "studio_peers", map[string]any{}, true); json.Unmarshal([]byte(p), &got) != nil || got.ID != r2.ID || got.Members["codex"].ID != "c2" || !strings.Contains(p, `"recipients":["user","codex"]`) {
		t.Fatal(p)
	}
	args := map[string]any{"request_id": "same", "message": "world"}
	call("", "studio_send", args, false)
	call("unknown", "studio_send", args, false)
	call("a2", "studio_send", map[string]any{"message": "oops", "request_id": "fake", "to": "c1"}, false)
	call("a2", "studio_send", args, true)
	call("a2", "studio_send", args, true)
	// The same request key may be retried. Web replies should never
	// produce a second desktop delivery or show up in the other room.
	for range 2 {
		if out, err := cmd("c1", "send", "--to", "user", "--id", "web", "--", "CLI to Web").CombinedOutput(); err != nil || !strings.Contains(string(out), `"status":"posted"`) {
			t.Fatal(err, string(out))
		}
		out := call("a2", "studio_send", map[string]any{"to": "user", "request_id": "web", "message": "MCP to Web"}, true)
		if !strings.Contains(out, `"status":"posted"`) {
			t.Fatal(out)
		}
	}
	if cmd("c1", "send", "--id", "web", "--", "CLI to Web").Run() == nil {
		t.Fatal("same request key accepted for a different recipient")
	}
	if cmd("missing", "send", "--to", "user", "x").Run() == nil {
		t.Fatal("unpaired caller reached user")
	}
	call("a2", "studio_send", map[string]any{"to": "antigravity", "request_id": "self", "message": "self"}, false)
	call("unknown", "studio_send", map[string]any{"to": "user", "request_id": "unpaired", "message": "x"}, false)
	// Omitting request_id in MCP studio_send auto-generates a fresh UUID key.
	autoOut := call("a1", "studio_send", map[string]any{"to": "user", "message": "Auto ID reply"}, true)
	if !strings.Contains(autoOut, `"status":"posted"`) {
		t.Fatal(autoOut)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.sent) != 2 || d.sent[0].id != "a1" || d.sent[1].id != "c2" {
		t.Fatalf("misrouted: %+v", d.sent)
	}
	ms1, err := s.History(r.ID, 0)
	if err != nil || len(ms1) != 3 || ms1[0].Body != d.sent[0].body || ms1[1].To != "user" || ms1[1].Body != "CLI to Web" || ms1[2].From != "antigravity" || ms1[2].To != "user" || ms1[2].Body != "Auto ID reply" {
		t.Fatalf("history r1 %+v %v", ms1, err)
	}
	ms2, err := s.History(r2.ID, 0)
	if err != nil || len(ms2) != 2 || ms2[0].Body != d.sent[1].body || ms2[1].To != "user" || ms2[1].Body != "MCP to Web" {
		t.Fatalf("history r2 %+v %v", ms2, err)
	}
}

func TestUpAndStatusCLI(t *testing.T) {
	home := t.TempDir()
	dataDir := filepath.Join(home, ".local", "share", "studiowire")
	// Simulate an Antigravity installation so studiowire up exercises embedded setup.
	if err := os.MkdirAll(filepath.Join(home, ".gemini", "antigravity"), 0700); err != nil {
		t.Fatal(err)
	}

	center, err := hub.Open(filepath.Join(t.TempDir(), "hub.db"), "http://127.0.0.1:12345")
	if err != nil {
		t.Fatal(err)
	}
	defer center.DB.Close()
	if err := center.Allow("dev@example.com"); err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: center.Handler()}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	origin := "http://" + ln.Addr().String()
	center.Origin = origin
	go srv.Serve(ln)
	defer srv.Close()

	code, err := center.Issue("dev@example.com", "node")
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	runCLI := func(args ...string) (string, error) {
		p := exec.CommandContext(ctx, os.Args[0], args...)
		p.Env = []string{"HOME=" + home, "STUDIOWIRE_HOME=" + dataDir, "PATH=/usr/bin:/bin", "SW_HELPER=cli"}
		out, err := p.CombinedOutput()
		return string(out), err
	}

	out, err := runCLI("up", "--no-service", "--hub", origin, "--name", "Mini-M4", "--token", code)
	if err != nil {
		t.Fatalf("studiowire up --token failed: %v\n%s", err, out)
	}
	if _, err := os.Stat(filepath.Join(home, ".gemini", "config", "sidecars", "studiowire", "inbox.sh")); err != nil {
		t.Fatalf("embedded inbox.sh not installed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "dsh-plugin", "index.js")); err != nil {
		t.Fatalf("embedded dsh-plugin not staged: %v", err)
	}
	cfg, ok := link.LoadConfig(dataDir)
	if !ok || cfg.Hub != origin {
		t.Fatalf("node.json not written: %+v ok=%v", cfg, ok)
	}

	// Re-running studiowire up without --token keeps existing enrollment idempotently.
	out2, err := runCLI("up", "--no-service", "--hub", origin)
	if err != nil || !strings.Contains(out2, cfg.ID) {
		t.Fatalf("idempotent studiowire up failed: %v\n%s", err, out2)
	}

	statusOut, err := runCLI("status")
	if err != nil || !strings.Contains(statusOut, origin) || !strings.Contains(statusOut, "Antigravity:") {
		t.Fatalf("studiowire status failed: %v\n%s", err, statusOut)
	}
}

func TestConcurrentPairAndSend(t *testing.T) {
	s, d := fixture(t)
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			_, err := s.Create("room", "c1", "a1")
			if err != nil && err != studio.ErrConflict {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	rs, err := s.Rooms()
	if err != nil || len(rs) != 1 {
		t.Fatal(err, rs)
	}
	for range 20 {
		wg.Go(func() {
			_, err := s.FromAgent("codex", "c1", "", "same", "body")
			if err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if len(d.sent) != 1 {
		t.Fatal(len(d.sent))
	}
	for i := 1; i <= 70; i++ {
		if _, err = s.FromAgent("antigravity", "a1", "", fmt.Sprint(i), "test"); err != nil {
			t.Fatal(err)
		}
	}
	first, _ := s.History(rs[0].ID, 0)
	if len(first) != 50 || first[0].ID != 22 || first[49].ID != 71 {
		t.Fatal(len(first))
	}
	older, _ := s.History(rs[0].ID, first[0].ID)
	if len(older) != 21 || older[0].ID != 1 || older[20].ID != 21 {
		t.Fatal(len(older))
	}
}

// Only started by Playwright. No desktop clients, durable data or private indexes.
func TestBrowserFixture(t *testing.T) {
	if os.Getenv("SW_WEB_FIXTURE") != "yes" {
		t.Skip("Playwright only")
	}
	s1, d1 := fixture(t)
	d1.onDeliver = func(to, id, from, body string) {
		if from == studio.User && to == studio.Codex && strings.Contains(body, "[sim-reply]") {
			go func() {
				time.Sleep(30 * time.Millisecond)
				_, _ = s1.FromAgent(studio.Codex, id, studio.Agy, "a2a-"+uuid.NewString(), "Agent 内部讨论消息")
				if room, err := s1.Peer(studio.Codex, id); err == nil {
					_, _ = s1.FromAgent(studio.Agy, room.Members[studio.Agy].ID, studio.User, "a2u-"+uuid.NewString(), "Agent 回复给我的消息")
				}
			}()
		}
	}
	openNode := func(name, project, prefix string, sidecarOff bool) *studio.Service {
		f := &fake{
			project:     project,
			prefix:      prefix,
			codexCreate: name == "alpha",
			sidecarOff:  sidecarOff,
		}
		s, err := studio.Open(filepath.Join(t.TempDir(), name), f)
		if err != nil {
			t.Fatal(err)
		}
		f.onDeliver = func(to, id, from, body string) {
			if from == studio.User && strings.Contains(body, "[sim-preview:") {
				_, rest, _ := strings.Cut(body, "[sim-preview:")
				if linkURL, _, ok := strings.Cut(rest, "]"); ok && strings.TrimSpace(linkURL) != "" {
					go func() {
						time.Sleep(25 * time.Millisecond)
						_, _ = s.FromAgent(to, id, studio.User, "prev-"+uuid.NewString(), "本地预览已就绪：[打开本地应用]("+strings.TrimSpace(linkURL)+") 以及 https://sophist.dev/docs")
					}()
				}
			}
		}
		t.Cleanup(func() { s.Close() })
		return s
	}
	const origin = "http://127.0.0.1:22310"
	center, err := hub.Open(filepath.Join(t.TempDir(), "hub.db"), origin)
	if err != nil {
		t.Fatal(err)
	}
	defer center.DB.Close()
	center.Assets = console.Assets()
	const email = "demo@example.com"
	if err = center.Allow(email); err != nil {
		t.Fatal(err)
	}
	for _, login := range []string{"fixture-login", "fixture-mobile-login", "fixture-comments", "fixture-locale", "fixture-enroll-login", "fixture-artifacts", "fixture-localhost-preview", "fixture-scroll-preserve", "fixture-attachments-mixed", "fixture-pin-fullstack", "fixture-seen-a", "fixture-seen-b"} {
		sum := sha256.Sum256([]byte(login))
		if _, err = center.DB.Exec("INSERT INTO codes VALUES (?,?, 'login',unixepoch()+600)", base64.RawURLEncoding.EncodeToString(sum[:]), email); err != nil {
			t.Fatal(err)
		}
	}
	ln, err := net.Listen("tcp", "0.0.0.0:22310")
	if err != nil {
		t.Fatal(err)
	}
	go http.Serve(ln, center.Handler())
	for i, name := range []string{"mini", "air"} {
		node := openNode(name, name, name+"-", false)
		if _, err = node.Create(name+" studio", name+"-c1", ""); err != nil {
			t.Fatal(err)
		}
		port := 22311 + i
		go console.HTTP(fmt.Sprintf("0.0.0.0:%d", port), "fixture-key", node).Spin()
		code, err := center.Issue(email, "node")
		if err != nil {
			t.Fatal(err)
		}
		cfg, err := link.Join(t.Context(), origin, name, code)
		if err != nil {
			t.Fatal(err)
		}
		go link.Connect(t.Context(), cfg, fmt.Sprintf("http://127.0.0.1:%d", port), "fixture-key")
	}
	go console.HTTP("0.0.0.0:22308", "alpha-key", openNode("alpha", "alpha", "n1-", false)).Spin()
	go console.HTTP("0.0.0.0:22309", "beta-key", openNode("beta", "beta", "n2-", true)).Spin()
	console.HTTP("0.0.0.0:22307", "fixture-only", s1).Spin()
}
