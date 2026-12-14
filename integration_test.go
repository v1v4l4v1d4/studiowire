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

	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/v1v4l4v1d4/studiowire/internal/agent"
	"github.com/v1v4l4v1d4/studiowire/internal/console"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type delivery struct{ to, id, from, body string }
type fake struct {
	mu   sync.Mutex
	sent []delivery
}

func (d *fake) Ready() bool { return true }
func (d *fake) Sessions() studio.Catalog {
	session := func(id string) studio.Session {
		return studio.Session{ID: id, Project: "same", Path: "/work/same", Title: "会话 " + id}
	}
	return studio.Catalog{Codex: []studio.Session{session("c1"), session("c2")}, Agy: []studio.Session{session("a1"), session("a2")}, Errors: map[string]string{}}
}
func (d *fake) Deliver(to, id, from, body string) studio.Receipt {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.sent = append(d.sent, delivery{to, id, from, body})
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

func TestWebAPI(t *testing.T) {
	s, d := fixture(t)
	h := console.HTTP("0.0.0.0:0", "secret", s)
	headers := []ut.Header{{Key: "X-StudioWire", Value: "1"}, {Key: "Authorization", Value: "Bearer secret"}}
	if r := ut.PerformRequest(h.Engine, "GET", "/api/rooms", nil); r.Code != 401 {
		t.Fatal(r.Code)
	}
	if r := ut.PerformRequest(h.Engine, "GET", "/api/rooms", nil, append(headers, ut.Header{Key: "Origin", Value: "https://bad.example"})...); r.Code != 401 {
		t.Fatal(r.Code)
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
	call("POST", "rooms", `{"codex":"c1"}`, 400)
	call("POST", "rooms", `{"codex":["c1","c2"],"antigravity":"a1"}`, 400)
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
	call("POST", path, `{"to":"codex","key":"k","body":"hello"}`, 200)
	call("POST", path, `{"to":"codex","key":"k","body":"hello"}`, 200)
	call("POST", path, `{"to":"codex","key":"k","body":"different"}`, 409)
	call("POST", path, `{"to":"antigravity","key":"k","body":"hello"}`, 409)
	check(call("POST", path, `{"to":"antigravity","key":"k2","body":"hi"}`, 200), "accepted")
	if len(d.sent) != 2 || d.sent[0] != (delivery{"codex", "c1", "user", "hello"}) || d.sent[1] != (delivery{"antigravity", "a1", "user", "hi"}) {
		t.Fatalf("%+v", d.sent)
	}
	call("GET", "rooms/not-found/messages", "", 404)
	call("GET", path+"?before=0", "", 400)
	check(call("GET", path+"?before=2", "", 200), "hello")
	call("POST", "rooms/"+r.ID+"/archive", "{}", 200)
	call("POST", path, `{"to":"codex","key":"k3","body":"new"}`, 404)
	check(call("GET", path, "", 200), "hi")
	if _, err := s.Peer("codex", "c1"); err == nil {
		t.Fatal("archived session still paired")
	}
	call("POST", "rooms", `{"codex":"c1","antigravity":"a1"}`, 200)
	call("POST", "send", `{}`, 404)
}

func TestBrowserSessions(t *testing.T) {
	s, _ := fixture(t)
	h := console.HTTP("0.0.0.0:0", "fixture-only", s)
	const host = "studio.example:12307"
	const base = "/api/studiowire/"
	do := func(method, path, payload, key, cookie, origin string, status int) *ut.ResponseRecorder {
		t.Helper()
		headers := []ut.Header{{Key: "X-StudioWire", Value: "1"}}
		if key != "" {
			headers = append(headers, ut.Header{Key: "Authorization", Value: "Bearer " + key})
		}
		if origin != "" {
			headers = append(headers, ut.Header{Key: "Origin", Value: origin})
		}
		if cookie != "" {
			headers = append(headers, ut.Header{Key: "Cookie", Value: cookie})
		}
		r := ut.PerformRequest(h.Engine, method, "http://"+host+path, &ut.Body{Body: strings.NewReader(payload), Len: len(payload)}, headers...)
		if r.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, r.Code, status, r.Body.String())
		}
		if status != 200 && len(r.Header().Peek("Set-Cookie")) != 0 {
			t.Fatal("failed request modified the session")
		}
		return r
	}
	login := func(remember, secure bool) string {
		t.Helper()
		origin := "http://" + host
		if secure {
			origin = "https://" + host
		}
		r := do("POST", base+"login", fmt.Sprintf(`{"remember":%t}`, remember), "fixture-only", "", origin, 200)
		c, err := http.ParseSetCookie(string(r.Header().Peek("Set-Cookie")))
		if err != nil || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Secure != secure ||
			c.Path != "/api/studiowire" || c.Domain != "" || c.Value == "" || c.Value == "fixture-only" ||
			(remember && c.MaxAge != 365*86400) || (!remember && c.MaxAge != 0) {
			t.Fatalf("unexpected session cookie: %v, %v", c, err)
		}
		return c.Name + "=" + c.Value
	}
	do("GET", base+"rooms", "", "", "", "", 401)
	do("GET", "/api/rooms", "", "wrong", "", "", 401)
	do("POST", base+"login", "{}", "wrong", "", "", 401)
	do("POST", base+"login", "{}", "fixture-only", "", "https://other.example", 401)
	do("POST", base+"login", `{"remember":"yes"}`, "fixture-only", "", "", 400)
	a, b := login(true, false), login(false, true)
	if a == b {
		t.Fatal("two browsers received the same credential")
	}
	do("GET", base+"rooms", "", "", a+"x", "", 401)
	do("GET", "/api/rooms", "", "", a, "", 401)
	do("POST", base+"login", "{}", "", a, "", 401)
	do("GET", base+"rooms", "", "", a, "https://other.example", 401)
	do("POST", base+"logout", "{}", "", a, "https://other.example", 401)
	r := do("GET", base+"rooms", "", "", a, "", 200)
	if !strings.Contains(r.Body.String(), `"session":"remembered"`) || len(r.Header().Peek("Set-Cookie")) != 0 {
		t.Fatal("remembered session was not reused")
	}
	if r := ut.PerformRequest(h.Engine, "GET", "http://"+host+base+"rooms", nil, ut.Header{Key: "Cookie", Value: a}); r.Code != 401 {
		t.Fatal("accepted cookie without StudioWire header")
	}
	r = do("POST", base+"logout", "{}", "", a, "http://"+host, 200)
	if c, err := http.ParseSetCookie(string(r.Header().Peek("Set-Cookie"))); err != nil || c.MaxAge >= 0 || c.Value != "" {
		t.Fatal("logout did not clear cookie")
	}
	do("GET", base+"rooms", "", "", a, "", 401)
	r = do("GET", base+"rooms", "", "", b, "", 200)
	if !strings.Contains(r.Body.String(), `"session":"temporary"`) {
		t.Fatal("logout affected another device")
	}
	h = console.HTTP("0.0.0.0:0", "changed", s)
	do("GET", base+"rooms", "", "", b, "", 401)
}

// Run the real Cobra binary inside the test executable, including stdio MCP.
func TestMain(m *testing.M) {
	if os.Getenv("SW_HELPER") == "cli" {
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
	if err != nil || json.Unmarshal(peers, &got) != nil || got.ID != r.ID || got.Agy.ID != "a1" || !strings.Contains(string(peers), `"recipients":["user","antigravity"]`) {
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
	if p := call("a2", "studio_peers", map[string]any{}, true); json.Unmarshal([]byte(p), &got) != nil || got.ID != r2.ID || got.Codex.ID != "c2" || !strings.Contains(p, `"recipients":["user","codex"]`) {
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
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.sent) != 2 || d.sent[0].id != "a1" || d.sent[1].id != "c2" {
		t.Fatalf("misrouted: %+v", d.sent)
	}
	for i, id := range []string{r.ID, r2.ID} {
		ms, err := s.History(id, 0)
		if err != nil || len(ms) != 2 || ms[0].Body != d.sent[i].body || ms[1].From != ms[0].From || ms[1].To != "user" || ms[1].Status != "posted" || ms[1].Body != []string{"CLI to Web", "MCP to Web"}[i] {
			t.Fatalf("history %s %+v %v", id, ms, err)
		}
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
	s, _ := fixture(t)
	console.HTTP("0.0.0.0:22307", "fixture-only", s).Spin()
}
