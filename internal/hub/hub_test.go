package hub

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/v1v4l4v1d4/studiowire/internal/link"
	"golang.org/x/oauth2"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testHub(t *testing.T) *Hub {
	t.Helper()
	h, err := Open(filepath.Join(t.TempDir(), "hub.db"), "http://127.0.0.1:12345")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { h.DB.Close() })
	for _, user := range []string{"first@example.com", "second@example.com"} {
		if err = h.Allow(user); err != nil {
			t.Fatal(err)
		}
	}
	srv := httptest.NewServer(h.Handler())
	h.Origin = srv.URL
	t.Cleanup(srv.Close)
	return h
}
func browser() *http.Client {
	jar, _ := cookiejar.New(nil)
	return &http.Client{Jar: jar, Timeout: 4 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}
func call(t *testing.T, c *http.Client, endpoint, body string, status int) (string, http.Header) {
	t.Helper()
	method := "GET"
	if body != "" {
		method = "POST"
	}
	req, err := http.NewRequest(method, endpoint, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-StudioWire", "1")
	res, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	if err != nil || res.StatusCode != status {
		t.Fatalf("%s got %d, want %d: %v", req.URL.Path, res.StatusCode, status, err)
	}
	return string(b), res.Header
}
func login(t *testing.T, h *Hub, user string) *http.Client {
	c := browser()
	code, e := h.Issue(user, "login")
	if e != nil {
		t.Fatal(e)
	}
	body := fmt.Sprintf(`{"email":%q,"code":%q}`, user, code)
	call(t, browser(), h.Origin+"/hub/login", strings.Replace(body, user, "wrong@example.com", 1), 401)
	_, headers := call(t, c, h.Origin+"/hub/login", body, 200)
	if !strings.Contains(headers.Get("Set-Cookie"), "Path=/hub/") {
		t.Fatal("incorrect session scope")
	}
	root, _ := url.Parse(h.Origin)
	if len(c.Jar.Cookies(root)) != 0 {
		t.Fatal("sent cookie outside Hub")
	}
	call(t, browser(), h.Origin+"/hub/login", body, 401)
	return c
}
func TestRegistrationRoutingRevocation(t *testing.T) {
	h := testHub(t)
	owner := login(t, h, "first@example.com")
	other := login(t, h, "second@example.com")
	url := h.Origin
	call(t, browser(), url+"/hub/enroll", "{}", 401)
	b, _ := call(t, owner, url+"/hub/enroll", "{}", 200)
	var enroll struct{ Token string }
	if json.Unmarshal([]byte(b), &enroll) != nil {
		t.Fatal("bad enrollment")
	}
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	cfg, err := link.Join(ctx, url, "mini", enroll.Token)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = link.Join(ctx, url, "replay", enroll.Token); err == nil {
		t.Fatal("accepted reused enrollment")
	}
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer local" || r.Header.Get("Cookie") != "" || r.Header.Get("X-StudioWire") != "1" {
			t.Error("invalid local headers")
		}
		if strings.HasPrefix(r.URL.Path, "/api/media/") {
			w.Header().Set("Content-Type", "image/png")
			w.Write([]byte{0, 10, 255})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.Method == "POST" {
			w.WriteHeader(409)
			io.Copy(w, r.Body)
			return
		}
		fmt.Fprint(w, r.RequestURI)
	}))
	defer local.Close()
	root := url + "/hub/nodes/" + cfg.ID + "/api/"
	call(t, owner, root+"rooms", "", 503)
	ended := make(chan struct{})
	go func() { defer close(ended); link.Connect(ctx, cfg, local.URL, "local") }()
	for end := time.Now().Add(3 * time.Second); ; {
		b, _ = call(t, owner, url+"/hub/me", "", 200)
		if strings.Contains(b, `"online":true`) {
			break
		}
		if time.Now().After(end) {
			t.Fatal("node did not connect")
		}
		time.Sleep(10 * time.Millisecond)
	}
	b, _ = call(t, other, url+"/hub/me", "", 200)
	if strings.Contains(b, cfg.ID) {
		t.Fatal("other account sees node")
	}
	call(t, other, root+"rooms", "", 404)
	call(t, browser(), root+"rooms", "", 401)
	call(t, owner, root+"admin", "", 404)
	call(t, owner, root+"rooms/xx/messages", "{}", 409)
	const answers = `{"id":"opaque","answers":["A","B"]}`
	call(t, other, root+"rooms/xx/answers", answers, 404)
	call(t, browser(), root+"rooms/xx/answers", answers, 401)
	call(t, owner, root+"rooms/xx/answers", "", 404)
	if got, _ := call(t, owner, root+"rooms/xx/answers", answers, 409); got != answers {
		t.Fatal("answer body changed in transit")
	}
	update := root + "rooms/xx/comments/update"
	const edit = `{"id":8,"text":"改到下一行\n🍏"}`
	call(t, other, update, edit, 404)
	call(t, browser(), update, edit, 401)
	call(t, owner, update, "", 404)
	if got, _ := call(t, owner, update, edit, 409); got != edit {
		t.Fatal("comment changed in transit")
	}
	for action, body := range map[string]string{
		"seen":         `{"id":27}`,
		"pins":         `{"target_type":"message","message_id":17}`,
		"pins/reorder": `{"ids":[3,1]}`,
		"pins/delete":  `{"id":3}`,
	} {
		endpoint := root + "rooms/xx/" + action
		call(t, other, endpoint, body, 404)
		call(t, browser(), endpoint, body, 401)
		call(t, owner, endpoint, "", 404)
		if got, _ := call(t, owner, endpoint, body, 409); got != body {
			t.Fatalf("%s changed in transit", action)
		}
	}
	large := strings.Repeat("payload\x00", 180000)
	if got, _ := call(t, owner, root+"rooms/xx/messages", large, 409); got != large {
		t.Fatal("large binary body changed")
	}
	call(t, owner, root+"rooms/xx/name", large, 413)
	h.uploads <- struct{}{}
	h.uploads <- struct{}{}
	call(t, owner, root+"rooms/xx/messages", large, 503)
	call(t, owner, root+"rooms", "", 200)
	<-h.uploads
	<-h.uploads
	if got, _ := call(t, owner, root+"rooms?digest=deafbeef", "", 200); got != "/api/rooms?digest=deafbeef" {
		t.Fatal(got)
	}
	b, _ = call(t, owner, root+"rooms/xx/messages?after=45", "", 200)
	if b != "/api/rooms/xx/messages?after=45" {
		t.Fatal(b)
	}
	b, headers := call(t, owner, root+"media/2026-12-24/a.png", "", 200)
	if b != "\x00\x0a\xff" || headers.Get("Content-Type") != "image/png" {
		t.Fatal("binary image lost")
	}
	remove := url + "/hub/nodes/" + cfg.ID + "/remove"
	call(t, other, remove, "{}", 401)
	call(t, owner, remove, "{}", 204)
	select {
	case <-ended:
	case <-time.After(2 * time.Second):
		t.Fatal("revocation did not disconnect node")
	}
	if link.Connect(ctx, cfg, local.URL, "local") != 401 {
		t.Fatal("revoked node connected")
	}
	call(t, owner, root+"rooms", "", 404)
	call(t, owner, url+"/hub/logout", "{}", 204)
	call(t, owner, url+"/hub/enroll", "{}", 401)
}
func TestGoogleAndAndroid(t *testing.T) {
	h := testHub(t)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/token" {
			if r.FormValue("code_verifier") == "" {
				t.Error("no PKCE verifier")
			}
			fmt.Fprint(w, `{"access_token":"example","token_type":"Bearer"}`)
		} else if r.Header.Get("Authorization") == "Bearer example" {
			fmt.Fprint(w, `{"email":"first@example.com","email_verified":true,"sub":"001","name":"  Alice 李  "}`)
		} else {
			w.WriteHeader(403)
		}
	}))
	defer provider.Close()
	h.Google = &Google{Config: oauth2.Config{ClientID: "example", Endpoint: oauth2.Endpoint{AuthURL: provider.URL, TokenURL: provider.URL + "/token"}}, UserInfo: provider.URL + "/info"}
	for _, android := range []bool{false, true} {
		c := browser()
		start := h.Origin + "/hub/google"
		v := random()
		if android {
			start += "?android=" + digest(v)
		}
		_, header := call(t, c, start, "", 302)
		dest, _ := url.Parse(header.Get("Location"))
		if dest.Query().Get("code_challenge") == "" {
			t.Fatal("missing challenge")
		}
		cb := h.Origin + "/hub/google/callback?code=test&state="
		_, bad := call(t, browser(), cb+dest.Query().Get("state"), "", 303)
		if bad.Get("Location") != "/?login=failed" {
			t.Fatal("unbound state accepted")
		}
		_, header = call(t, c, cb+dest.Query().Get("state"), "", 303)
		if android {
			u, _ := url.Parse(header.Get("Location"))
			if u.Scheme != "studiowire" || u.Query().Get("challenge") != digest(v) {
				t.Fatal("invalid handoff")
			}
			body := fmt.Sprintf(`{"code":%q,"verifier":%q}`, u.Query().Get("code"), v)
			call(t, browser(), h.Origin+"/hub/login", strings.Replace(body, v, "invalid", 1), 401)
			call(t, c, h.Origin+"/hub/login", body, 200)
			call(t, browser(), h.Origin+"/hub/login", body, 401)
		}
		b, _ := call(t, c, h.Origin+"/hub/me", "", 200)
		if !strings.Contains(b, "first@example.com") || !strings.Contains(b, `"name":"Alice 李"`) {
			t.Fatal("oauth sign in failed")
		}
	}
}

func TestNodeCLI(t *testing.T) {
	h := testHub(t)
	dir := t.TempDir()
	const email = "first@example.com"
	code, err := h.Issue(email, "node")
	if err != nil {
		t.Fatal(err)
	}
	join := link.NodeCommand(dir)
	join.SetArgs([]string{"join", "--hub", h.Origin, "--name", "test", "--token", "-"})
	join.SetIn(strings.NewReader(code + "\n"))
	if err = join.Execute(); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "node.json")
	fi, err := os.Stat(file)
	if err != nil || fi.Mode().Perm() != 0600 {
		t.Fatal("config must be private")
	}
	owner := login(t, h, email)
	b, _ := call(t, owner, h.Origin+"/hub/me", "", 200)
	if !strings.Contains(b, `"name":"test"`) {
		t.Fatal("missing joined node")
	}
	leave := link.NodeCommand(dir)
	leave.SetArgs([]string{"leave"})
	if err = leave.Execute(); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("credential remains")
	}
	b, _ = call(t, owner, h.Origin+"/hub/me", "", 200)
	if !strings.Contains(b, `"nodes":[]`) {
		t.Fatal("node still in account")
	}
}
func TestAccessBoundaries(t *testing.T) {
	h := testHub(t)
	c := login(t, h, "first@example.com")
	for _, origin := range []string{"", "https://other.example.com"} {
		req, _ := http.NewRequest("POST", h.Origin+"/hub/enroll", strings.NewReader("{}"))
		if origin != "" {
			req.Header.Set("Origin", origin)
			req.Header.Set("X-StudioWire", "1")
		}
		res, err := c.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 403 {
			t.Fatal("accepted cross-origin or simple POST")
		}
	}
	if _, err := h.Issue("unknown@example.com", "login"); err == nil {
		t.Fatal("unexpected unregistered account")
	}
	if err := h.Allow("third@example.com"); err != nil {
		t.Fatal(err)
	}
	code, _ := h.Issue("third@example.com", "login")
	if _, err := h.DB.Exec("UPDATE codes SET expires=0"); err != nil {
		t.Fatal(err)
	}
	call(t, browser(), h.Origin+"/hub/login", fmt.Sprintf(`{"email":"third@example.com","code":%q}`, code), 401)
}

func TestGoogleRegistration(t *testing.T) {
	for _, signup := range []bool{false, true} {
		h := testHub(t)
		h.GoogleSignup = signup
		identities := map[string]string{
			"new":        `{"email":"New@example.com","email_verified":true,"sub":"id-new"}`,
			"reassigned": `{"email":"new@example.com","email_verified":true,"sub":"id-other"}`,
			"changed":    `{"email":"other@example.com","email_verified":true,"sub":"id-new"}`,
			"unverified": `{"email":"unsafe@example.com","email_verified":false,"sub":"unverified"}`,
			"invalid":    `{"email":"","email_verified":true,"sub":"empty"}`,
		}
		provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			if r.URL.Path == "/token" {
				fmt.Fprintf(w, `{"access_token":%q,"token_type":"Bearer"}`, r.FormValue("code"))
			} else {
				fmt.Fprint(w, identities[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")])
			}
		}))
		t.Cleanup(provider.Close)
		h.Google = &Google{Config: oauth2.Config{ClientID: "example", Endpoint: oauth2.Endpoint{AuthURL: provider.URL, TokenURL: provider.URL + "/token"}}, UserInfo: provider.URL + "/info"}
		check := func(code string, ok bool) {
			t.Helper()
			c := browser()
			_, headers := call(t, c, h.Origin+"/hub/google", "", 302)
			dest, _ := url.Parse(headers.Get("Location"))
			_, headers = call(t, c, h.Origin+"/hub/google/callback?state="+dest.Query().Get("state")+"&code="+code, "", 303)
			if (headers.Get("Location") == "/") != ok {
				t.Fatalf("signup=%v code=%s location=%s", signup, code, headers.Get("Location"))
			}
			me, _ := call(t, c, h.Origin+"/hub/me", "", 200)
			if ok != strings.Contains(me, "new@example.com") || !strings.Contains(me, `"nodes":[]`) {
				t.Fatal(me)
			}
		}
		check("new", signup)
		check("new", signup)
		check("reassigned", false)
		check("changed", false)
		check("unverified", false)
		check("invalid", false)
	}
}

func TestDeviceLoginFlow(t *testing.T) {
	h := testHub(t)
	owner := login(t, h, "first@example.com")
	other := login(t, h, "second@example.com")
	ctx, stop := context.WithCancel(t.Context())
	defer stop()

	ticket, err := link.StartDevice(ctx, h.Origin, "MacBook-Pro")
	if err != nil || ticket.Code == "" || ticket.PollToken == "" || !strings.Contains(ticket.URL, "?enroll=") {
		t.Fatalf("StartDevice failed: %+v %v", ticket, err)
	}
	if _, approved, err := link.PollDevice(ctx, h.Origin, ticket.PollToken); err != nil || approved {
		t.Fatalf("expected pending before approval, got approved=%v err=%v", approved, err)
	}
	// Unauthenticated callers cannot read or approve device codes.
	call(t, browser(), h.Origin+"/hub/device/info?code="+url.QueryEscape(ticket.Code), "", 401)
	call(t, browser(), h.Origin+"/hub/device/approve", fmt.Sprintf(`{"code":%q}`, ticket.Code), 401)

	info, _ := call(t, owner, h.Origin+"/hub/device/info?code="+url.QueryEscape(ticket.Code), "", 200)
	if !strings.Contains(info, `"name":"MacBook-Pro"`) {
		t.Fatalf("unexpected device info: %s", info)
	}
	approvedBody, _ := call(t, owner, h.Origin+"/hub/device/approve", fmt.Sprintf(`{"code":%q}`, ticket.Code), 200)
	if !strings.Contains(approvedBody, `"name":"MacBook-Pro"`) {
		t.Fatalf("unexpected approve response: %s", approvedBody)
	}
	var pending string
	if err := h.DB.QueryRow("SELECT digest FROM nodes WHERE name='MacBook-Pro'").Scan(&pending); err != nil || !strings.HasPrefix(pending, "pending:") {
		t.Fatal("approval must only reserve a node")
	}
	// Re-approving the same code must be rejected.
	call(t, other, h.Origin+"/hub/device/approve", fmt.Sprintf(`{"code":%q}`, ticket.Code), 404)

	cfg, approved, err := link.PollDevice(ctx, h.Origin, ticket.PollToken)
	if err != nil || !approved || cfg.ID == "" || cfg.Token == "" {
		t.Fatalf("PollDevice after approve failed: %+v approved=%v err=%v", cfg, approved, err)
	}
	var stored string
	if err := h.DB.QueryRow("SELECT digest FROM nodes WHERE id=?", cfg.ID).Scan(&stored); err != nil || stored != digest(cfg.Token) {
		t.Fatal("credential not activated by first poll")
	}
	// Replaying poll_token must fail and no transient token may remain in devices.
	if _, _, err := link.PollDevice(ctx, h.Origin, ticket.PollToken); err == nil {
		t.Fatal("replayed poll_token must fail")
	}
	var remaining int
	if err := h.DB.QueryRow("SELECT COUNT(*) FROM devices").Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("transient device row remained: count=%d err=%v", remaining, err)
	}
	meOther, _ := call(t, other, h.Origin+"/hub/me", "", 200)
	if strings.Contains(meOther, cfg.ID) {
		t.Fatal("other account sees approved device")
	}
	meOwner, _ := call(t, owner, h.Origin+"/hub/me", "", 200)
	if !strings.Contains(meOwner, cfg.ID) {
		t.Fatalf("owner missing approved device: %s", meOwner)
	}

	// Declining a pending enrollment immediately invalidates CLI polling.
	t2, err := link.StartDevice(ctx, h.Origin, "Air-M3")
	if err != nil {
		t.Fatal(err)
	}
	call(t, owner, h.Origin+"/hub/device/cancel", fmt.Sprintf(`{"code":%q}`, t2.Code), 204)
	if _, _, err := link.PollDevice(ctx, h.Origin, t2.PollToken); err == nil {
		t.Fatal("cancelled device ticket should fail poll")
	}
}

func TestDevicePickup(t *testing.T) {
	h := testHub(t)
	owner := login(t, h, "first@example.com")
	ctx := t.Context()
	approve := func(name string) (string, string) {
		ticket, err := link.StartDevice(ctx, h.Origin, name)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := call(t, owner, h.Origin+"/hub/device/approve", fmt.Sprintf(`{"code":%q}`, ticket.Code), 200)
		var node Node
		if err := json.Unmarshal([]byte(b), &node); err != nil || node.ID == "" {
			t.Fatal("missing reservation")
		}
		return node.ID, ticket.PollToken
	}
	revoked, poll := approve("revoked")
	call(t, owner, h.Origin+"/hub/nodes/"+revoked+"/remove", "{}", 204)
	if _, _, err := link.PollDevice(ctx, h.Origin, poll); err == nil {
		t.Fatal("removed node could collect credentials")
	}

	live, livePoll := approve("live")
	expired, expiredPoll := approve("expired")
	if _, err := h.DB.Exec("UPDATE devices SET expires=0 WHERE node_id=?", expired); err != nil {
		t.Fatal(err)
	}
	if err := h.ExpireDevices(); err != nil {
		t.Fatal(err)
	}
	if _, _, err := link.PollDevice(ctx, h.Origin, expiredPoll); err == nil {
		t.Fatal("expired node could collect credentials")
	}
	b, _ := call(t, owner, h.Origin+"/hub/me", "", 200)
	if strings.Contains(b, expired) || strings.Contains(b, revoked) || !strings.Contains(b, live) {
		t.Fatal("incorrect reservations after cleanup")
	}

	// A failed activation leaves the ticket available for retry.
	if _, err := h.DB.Exec("CREATE TRIGGER offline BEFORE DELETE ON devices BEGIN SELECT RAISE(ABORT,'test'); END"); err != nil {
		t.Fatal(err)
	}
	call(t, browser(), h.Origin+"/hub/device/poll", fmt.Sprintf(`{"poll_token":%q}`, livePoll), 500)
	if _, err := h.DB.Exec("DROP TRIGGER offline"); err != nil {
		t.Fatal(err)
	}
	results := make(chan link.Config, 2)
	for range 2 {
		go func() {
			cfg, _, _ := link.PollDevice(ctx, h.Origin, livePoll)
			results <- cfg
		}()
	}
	first, second := <-results, <-results
	if first.ID == "" {
		first, second = second, first
	}
	if first.ID != live || first.Token == "" || second.Token != "" {
		t.Fatal("expected exactly one successful pickup")
	}
	if err := h.ExpireDevices(); err != nil {
		t.Fatal(err)
	}
	var stored string
	if err := h.DB.QueryRow("SELECT digest FROM nodes WHERE id=?", live).Scan(&stored); err != nil || stored != digest(first.Token) {
		t.Fatal("active node not preserved")
	}
}
