package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/console"
	"github.com/v1v4l4v1d4/studiowire/internal/desktop"
	"github.com/v1v4l4v1d4/studiowire/internal/setup"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func TestCodexStatus(t *testing.T) {
	home, err := os.MkdirTemp("/tmp", "sw-status-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(home)
	t.Setenv("CODEX_HOME", home)
	t.Setenv("PATH", home)
	t.Setenv("LC_ALL", "en_US.UTF-8")
	check := func(want string) {
		t.Helper()
		var out bytes.Buffer
		cmd := statusCommand(home, home)
		cmd.SetOut(&out)
		cmd.SetArgs([]string{})
		if err := cmd.ExecuteContext(t.Context()); err != nil {
			t.Fatal(err)
		}
		var lines []string
		for line := range strings.SplitSeq(out.String(), "\n") {
			if strings.HasPrefix(line, "Codex") {
				lines = append(lines, line)
			}
		}
		if len(lines) != 1 || lines[0] != "Codex: "+want {
			t.Fatalf("expected one Codex line (%s), got %q", want, lines)
		}
	}
	check("not detected")
	cli := func(script string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(home, "codex"), []byte("#!/bin/sh\n"+script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	cli("echo --thread --message; exit 1")
	check("not detected")
	cli("echo --thread --message-id")
	check("not detected")
	cli(`test "$*" = "queue --help" && echo 'Usage: codex queue --thread <THREAD> --message <TEXT>'`)
	check("CLI ready (queue only)")

	dir := filepath.Join(home, "studiowire")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("unix", filepath.Join(dir, "steer.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	var projects atomic.Bool
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			var req struct{ Op string }
			if json.NewDecoder(conn).Decode(&req) == nil && req.Op == "capabilities" && projects.Load() {
				_, _ = io.WriteString(conn, `{"status":"ready"}`)
			}
			conn.Close()
		}
	}()
	check("Desktop connected (new sessions unavailable)")
	projects.Store(true)
	check("Desktop ready")
	t.Setenv("LC_ALL", "zh_CN.UTF-8")
	check("桌面端已就绪")
}

// Use the actual Codex runtime with an isolated HOME and a local Responses
// fixture. Verify model input and turn boundaries, not just the RPC receipt.
func TestBundledCodexSteer(t *testing.T) {
	bin := os.Getenv("SW_TEST_CODEX_BIN")
	if bin == "" {
		t.Skip("set SW_TEST_CODEX_BIN to a Codex executable")
	}
	home, err := os.MkdirTemp("/tmp", "sw-steer-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(home)
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Second)
	seen := make(chan bool, 4)
	release := make(chan struct{})
	marker := "steer-" + uuid.NewString()
	cold := "wake-" + uuid.NewString()
	follow := "follow-" + uuid.NewString()
	woke := make(chan int, 3)
	resume := make(chan struct{})
	interrupt := make(chan struct{})
	var count atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || !strings.HasSuffix(r.URL.Path, "/responses") {
			http.NotFound(w, r)
			return
		}
		n := count.Add(1)
		raw, _ := io.ReadAll(r.Body)
		if n == 1 && (!bytes.Contains(raw, []byte("sw-project-prompt")) || !bytes.Contains(raw, []byte("studiowire send"))) {
			t.Error("first model request missing onboarding prompt or reply instructions")
		}
		switch n {
		case 1, 2:
			seen <- bytes.Contains(raw, []byte(marker))
		case 3, 4:
			if n == 4 && !bytes.Contains(raw, []byte(follow)) {
				t.Error("follow-up did not reach the woken turn")
			}
			woke <- bytes.Count(raw, []byte(cold))
		case 5:
			close(interrupt)
		default:
			t.Errorf("unexpected extra request %d", n)
		}
		if n == 1 || n == 3 || n == 5 {
			var gate <-chan struct{}
			switch n {
			case 1:
				gate = release
			case 3:
				gate = resume
			}
			select {
			case <-gate:
			case <-ctx.Done():
				return
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"type\":\"response.created\",\"response\":{\"id\":\"r%d\"}}\n\n", n)
		fmt.Fprintf(w, "data: {\"type\":\"response.output_item.done\",\"item\":{\"type\":\"message\",\"id\":\"m%d\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"ok\"}]}}\n\n", n)
		fmt.Fprintf(w, "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r%d\"}}\n\n", n)
	}))
	defer model.Close()
	defer cancel()
	conf := fmt.Sprintf(`model = "gpt-5"
model_provider = "local_fixture"
chatgpt_base_url = "%s"
approval_policy = "never"
sandbox_mode = "read-only"
[model_providers.local_fixture]
name = "local_fixture"
base_url = "%s/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
`, model.URL, model.URL)
	if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(conf), 0600); err != nil {
		t.Fatal(err)
	}
	launcher, err := setup.CodexLauncher(home, os.Args[0], bin)
	if err != nil {
		t.Fatal(err)
	}
	var enc *json.Encoder
	var dec *json.Decoder
	stop := func() {}
	defer func() { stop() }()
	type frame struct {
		ID     int
		Method string
		Params struct {
			Thread   struct{ ID, ProjectID, Cwd string }
			ThreadID string
			Turn     struct {
				ID     string
				Status string
			}
		}
		Result struct {
			Project struct{ ID string }
			Data    []struct{ ID, ProjectID, Cwd string }
			Thread  struct{ Status struct{ Type string } }
		}
		Error json.RawMessage
	}
	starts := 0
	var thread, turn, completed, pid, cwd string
	next := func() frame {
		t.Helper()
		var f frame
		if err := dec.Decode(&f); err != nil {
			t.Fatal(err)
		}
		if f.Error != nil || f.Method == "error" {
			t.Fatalf("Codex error %s %s", f.Method, f.Error)
		}
		if f.Method == "turn/started" {
			starts++
			turn = f.Params.Turn.ID
			if f.Params.ThreadID != thread {
				t.Fatal("unexpected turn owner", f.Params.ThreadID)
			}
		}
		if f.Method == "turn/completed" {
			completed = f.Params.Turn.ID
		}
		if f.Method == "thread/started" {
			th := f.Params.Thread
			if th.ID != thread || th.ProjectID != pid || th.Cwd != cwd {
				t.Fatalf("unexpected desktop notification %+v", th)
			}
		}
		return f
	}
	call := func(id int, m string, params any) frame {
		t.Helper()
		if err := enc.Encode(map[string]any{"method": m, "id": id, "params": params}); err != nil {
			t.Fatal(err)
		}
		for {
			f := next()
			if f.ID == id {
				return f
			}
		}
	}
	launch := func() {
		t.Helper()
		stop()
		cmd := exec.CommandContext(ctx, launcher, "-c", "features.code_mode_host=true", "app-server")
		cmd.Dir = home
		cmd.Env = []string{"HOME=" + home, "CODEX_HOME=" + home, "SW_HELPER=cli", "CODEX_INTERNAL_ORIGINATOR_OVERRIDE=Codex Desktop", "PATH=/usr/bin:/bin", "RUST_LOG=error"}
		cmd.Stderr = os.Stderr
		in, err := cmd.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		out, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		stop = func() { in.Close(); _ = cmd.Wait() }
		enc, dec = json.NewEncoder(in), json.NewDecoder(out)
		call(1, "initialize", map[string]any{"clientInfo": map[string]string{"name": "studiowire_test", "version": "1"}, "capabilities": map[string]bool{"experimentalApi": true}})
		if err := enc.Encode(map[string]string{"method": "initialized"}); err != nil {
			t.Fatal(err)
		}
	}
	launch()
	base, err := filepath.EvalSymlinks(home)
	if err != nil {
		t.Fatal(err)
	}
	cwd = filepath.Join(base, "project")
	if err := os.Mkdir(cwd, 0700); err != nil {
		t.Fatal(err)
	}
	pid = call(2, "project/create", map[string]any{"name": "empty project", "idempotencyKey": uuid.NewString(), "roots": []map[string]string{{"path": cwd}}}).Result.Project.ID
	l := desktop.New(home, home, filepath.Join(home, "no-queue"))
	s, err := studio.Open(filepath.Join(home, "test-studio.db"), l)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	h := console.HTTP("0.0.0.0:0", "test", s)
	headers := []ut.Header{{Key: "X-StudioWire", Value: "1"}, {Key: "Authorization", Value: "Bearer test"}}
	r := ut.PerformRequest(h.Engine, "GET", "/api/sessions", nil, headers...)
	var catalog studio.Catalog
	if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &catalog) != nil {
		t.Fatal(r.Code, r.Body.String())
	}
	c, _ := catalog.Find("codex")
	if !c.CanCreate || len(c.Projects) != 1 || c.Projects[0].ID != pid || c.Projects[0].ExistingOnly {
		t.Fatalf("unexpected catalog %+v", c)
	}
	if _, err := l.CreateSession(studio.Codex, pid, base); err == nil {
		t.Fatal("accepted a directory outside registered project")
	}
	payload := fmt.Sprintf(`{"members":{"codex":{"project_id":%q}},"initial_prompt":"sw-project-prompt"}`, pid)
	r = ut.PerformRequest(h.Engine, "POST", "/api/rooms", &ut.Body{Body: strings.NewReader(payload), Len: len(payload)}, headers...)
	var room studio.Room
	if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &room) != nil {
		t.Fatal(r.Code, r.Body.String())
	}
	thread = room.Members[studio.Codex].ID
	if peer, err := s.Peer("codex", thread); err != nil || peer.ID != room.ID {
		t.Fatal("membership missing", peer, err)
	}
	if messages, err := s.History(room.ID, 0); err != nil || len(messages) != 1 || messages[0].Status != "accepted" || messages[0].Body != "sw-project-prompt" {
		t.Fatalf("first turn %+v %v", messages, err)
	}
	for starts == 0 {
		next()
	}
	select {
	case present := <-seen:
		if present {
			t.Fatal("marker already present")
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if l.DeliverInitial("codex", thread, "duplicate").Status != "failed" {
		t.Fatal("duplicate first turn")
	}
	result := l.Deliver("codex", thread, "user", marker)
	close(release)
	if result.Status != "accepted" {
		t.Fatalf("steer receipt: %+v", result)
	}
	for {
		f := next()
		if f.Method == "turn/completed" {
			if f.Params.Turn.ID != turn || f.Params.Turn.Status != "completed" || starts != 1 {
				t.Fatalf("starts=%d turn=%+v", starts, f.Params.Turn)
			}
			break
		}
	}
	select {
	case ok := <-seen:
		if !ok {
			t.Fatal("steer missing from second model request")
		}
	default:
		t.Fatal("no second model request")
	}
	t.Logf("turn %s, %d start, %d model requests; second contains marker", turn, starts, count.Load())
	list := call(3, "thread/list", map[string]any{"projectId": pid}).Result.Data
	if len(list) != 1 || list[0].ID != thread || list[0].Cwd != cwd || list[0].ProjectID != pid {
		t.Fatalf("wrong project %+v", list)
	}
	c, _ = l.Sessions().Find("codex")
	if len(c.Sessions) != 1 || c.Sessions[0].ID != thread || c.Sessions[0].ProjectID != pid {
		t.Fatalf("wrong index %+v", c)
	}

	// Reproduce a desktop restart without ever selecting the conversation.
	id := map[string]string{"threadId": thread}
	status := func() string { return call(10, "thread/read", id).Result.Thread.Status.Type }
	launch()
	l.CodexBin = bin
	if got := status(); got != "notLoaded" {
		t.Fatal("expected cold thread", got)
	}
	queued := l.Deliver("codex", thread, "user", cold)
	if queued.Status != "queued" {
		t.Fatal(queued)
	}
	select {
	case copies := <-woke:
		if copies != 1 {
			t.Fatalf("cold message copies: %d", copies)
		}
	case <-time.After(8 * time.Second):
		t.Fatalf("still waiting for cold queue, status %s", status())
	}
	if receipt := l.Deliver("codex", thread, "user", follow); receipt.Status != "accepted" {
		t.Fatal("steer after wake", receipt)
	}
	close(resume)
	for next().Method != "turn/completed" {
	}
	if starts != 2 || count.Load() != 4 || len(call(11, "thread/queue/list", id).Result.Data) != 0 {
		t.Fatalf("wake: starts %d, requests %d", starts, count.Load())
	}
	t.Log("cold queue delivered once and next message steered into the same turn")

	// Interrupt a real turn, then simulate another restart and send again.
	if result := l.Deliver("codex", thread, "user", "idle"); result.Status != "queued" {
		t.Fatal(result)
	}
	for next().Method != "turn/started" {
	}
	select {
	case <-interrupt:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	call(14, "thread/queue/add", map[string]any{
		"threadId": thread, "clientUserMessageId": uuid.NewString(),
		"input": []map[string]string{{"type": "text", "text": "preserve this queued item"}},
	})
	call(12, "turn/interrupt", map[string]string{"threadId": thread, "turnId": turn})
	for completed != turn {
		next()
	}
	launch()
	pending := l.Deliver("codex", thread, "user", "do not restart an interrupted turn")
	remaining := call(13, "thread/queue/list", id).Result.Data
	if pending.Status != "queued" || len(remaining) != 2 || remaining[1].ID != pending.Detail || status() != "notLoaded" || count.Load() != 5 {
		t.Fatalf("interrupted thread resumed: %+v %+v", pending, remaining)
	}
	t.Log("interrupted thread remained unloaded with its message queued")
}
