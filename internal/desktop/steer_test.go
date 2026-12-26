package desktop

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func bridgeHome(t *testing.T) string {
	t.Helper()
	h, err := os.MkdirTemp("/tmp", "sw-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(h) })
	return h
}

func boundary(event, thread, turn string) []byte {
	return []byte(fmt.Sprintf(`{"method":"turn/%s","params":{"threadId":%q,"turn":{"id":%q}}}`, event, thread, turn))
}

type frameWriter chan []byte

func (w frameWriter) Write(p []byte) (int, error) { w <- bytes.Clone(p); return len(p), nil }

func TestSteerDelivery(t *testing.T) {
	h := bridgeHome(t)
	local := New(h, h, filepath.Join(h, "codex"))
	if err := os.WriteFile(local.CodexBin, []byte(`#!/bin/sh
test "$1" = queue || exit 1
echo "$3" >> calls
echo "Queued message 00000000-0000-4000-8000-000000000007 for thread $3"
`), 0700); err != nil {
		t.Fatal(err)
	}
	ln, err := listenSteer(h)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	w := make(frameWriter, 8)
	b := newCodexBridge(w)
	go b.serve(ln)
	if ln2, err := listenSteer(h); err == nil {
		ln2.Close()
		t.Fatal("replaced active listener")
	}
	if !CodexSteerReady(h) {
		t.Fatal("unavailable")
	}
	thread, other := uuid.NewString(), uuid.NewString()
	b.consume(boundary("started", thread, "first"))
	b.consume(boundary("started", thread, "next"))
	b.consume(boundary("completed", thread, "first"))
	queueIdle := func(id string) {
		t.Helper()
		done := make(chan studio.Receipt, 1)
		go func() { done <- local.Deliver("codex", id, "user", "idle") }()
		reply := expectWakeRPC(t, w, b, "thread/read", id)
		reply(fmt.Sprintf(`{"thread":{"id":%q,"status":{"type":"idle"}}}`, id))
		if r := <-done; r.Status != "queued" || r.Detail != "00000000-0000-4000-8000-000000000007" || len(w) != 0 {
			t.Fatal("idle delivery", r)
		}
	}
	queueIdle(other)
	cases := []struct{ from, reply, want string }{
		{"user", `"result":{"turnId":"next"}`, "accepted"},
		{"antigravity", `"result":{"turnId":"next"}`, "accepted"},
		{"dsh", `"result":{"turnId":"next"}`, "accepted"},
		{"user", `"result":{"turnId":"first"}`, "unknown"},
		{"user", `"error":{"code":-32603}`, "unknown"},
		{"user", `"error":{"code":-32600}`, "queued"},
	}
	for _, c := range cases {
		done := make(chan studio.Receipt, 1)
		go func() { done <- local.Deliver("codex", thread, c.from, "你好\n\"body\"") }()
		var rpc struct {
			ID, Method string
			Params     struct {
				ThreadID, ExpectedTurnID, ClientUserMessageID string
				Input                                         []struct{ Type, Text string }
			}
		}
		select {
		case raw := <-w:
			if err := json.Unmarshal(raw, &rpc); err != nil {
				t.Fatal(err)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("missing steer")
		}
		p := rpc.Params
		if rpc.Method != "turn/steer" || p.ThreadID != thread || p.ExpectedTurnID != "next" || !valid(p.ClientUserMessageID) || len(p.Input) != 1 || p.Input[0].Type != "text" || !strings.Contains(p.Input[0].Text, "--to "+c.from+" ") || !strings.HasSuffix(p.Input[0].Text, "你好\n\"body\"") {
			t.Fatalf("invalid steer %+v", rpc)
		}
		raw := []byte(fmt.Sprintf(`{"id":%q,%s}`, rpc.ID, c.reply))
		if !b.consume(raw) || !b.consume(raw) {
			t.Fatal("leaked reply")
		}
		if r := <-done; r.Status != c.want {
			t.Fatalf("%s: %+v", c.reply, r)
		}
	}
	b.consume(boundary("completed", thread, "next"))
	queueIdle(thread)
	calls, err := os.ReadFile(filepath.Join(h, "calls"))
	if err != nil || string(calls) != other+"\n"+thread+"\n"+thread+"\n" {
		t.Fatalf("unexpected queue calls %q %v", calls, err)
	}
}

func TestRelayProjectGuards(t *testing.T) {
	home := bridgeHome(t)
	ln, err := listenSteer(home)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	w := make(frameWriter, 4)
	b := newCodexBridge(w)
	go b.serve(ln)
	check := make(chan bool, 1)
	go func() { check <- CodexCreateReady(home) }()
	var probe struct{ ID, Method string }
	select {
	case raw := <-w:
		if json.Unmarshal(raw, &probe) != nil || probe.Method != "project/list" {
			t.Fatalf("bad probe %s", raw)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no capability probe")
	}
	b.consume([]byte(fmt.Sprintf(`{"id":%q,"error":{"code":-32601}}`, probe.ID)))
	if <-check {
		t.Fatal("unsupported app-server enabled project creation")
	}
	l := New(home, home, "/missing")
	if _, err := l.CreateSession("codex", "path:"+home, home); err == nil {
		t.Fatal("accepted unregistered project")
	}
	if _, err := l.CreateSession("codex", uuid.NewString(), filepath.Join(home, "missing")); err == nil {
		t.Fatal("accepted missing directory")
	}
	if r := l.DeliverInitial("codex", uuid.NewString(), "hello"); r.Status != "failed" {
		t.Fatalf("started arbitrary thread: %+v", r)
	}
	if len(w) != 0 {
		t.Fatal("forwarded unsupported request")
	}
}

func TestSteerConcurrentReplies(t *testing.T) {
	w := make(frameWriter, 2)
	b := newCodexBridge(w)
	threads := []string{uuid.NewString(), uuid.NewString()}
	for _, id := range threads {
		b.consume(boundary("started", id, "turn-"+id))
	}
	results := make(chan string, 2)
	for _, id := range threads {
		go func() { results <- b.submit(steerRequest{id, "hello"}) }()
	}
	replies := []string{}
	for range threads {
		var rpc struct {
			ID     string
			Params struct{ ThreadID, ExpectedTurnID string }
		}
		if err := json.Unmarshal(<-w, &rpc); err != nil {
			t.Fatal(err)
		}
		turn := "turn-" + rpc.Params.ThreadID
		if rpc.Params.ExpectedTurnID != turn {
			t.Fatal(rpc)
		}
		replies = append(replies, fmt.Sprintf(`{"id":%q,"result":{"turnId":%q}}`, rpc.ID, turn))
	}
	b.consume([]byte(replies[1]))
	b.consume([]byte(replies[0]))
	for range threads {
		if got := <-results; got != "accepted" {
			t.Fatal(got)
		}
	}
}

func TestSteerTimedOut(t *testing.T) {
	w := make(frameWriter, 1)
	b := newCodexBridge(w)
	thread := uuid.NewString()
	b.consume(boundary("started", thread, "original"))
	result := make(chan string, 1)
	go func() { result <- b.submit(steerRequest{thread, "do not duplicate"}) }()
	var req struct{ ID string }
	if err := json.Unmarshal(<-w, &req); err != nil {
		t.Fatal(err)
	}
	if got := <-result; got != "unknown" {
		t.Fatal(got)
	}
	if !b.consume([]byte(fmt.Sprintf(`{"id":%q,"result":{"turnId":"original"}}`, req.ID))) {
		t.Fatal("late reply forwarded")
	}
}

func TestSteerLostReply(t *testing.T) {
	h := bridgeHome(t)
	ln, err := listenSteer(h)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		var req steerRequest
		_ = json.NewDecoder(c).Decode(&req)
	}()
	if r := New(h, h, "/missing").Deliver("codex", uuid.NewString(), "user", "test"); r.Status != "unknown" {
		t.Fatal(r)
	}
}

func TestSteerPreservesDesktopFrames(t *testing.T) {
	b := newCodexBridge(io.Discard)
	data := []byte("{\"id\":777,\"result\":{}}\n" + strings.Repeat("a", 1<<20) + "\n" + string(boundary("started", uuid.NewString(), "a")) + "\npartial")
	var dst bytes.Buffer
	if err := pump(bytes.NewReader(data), func(line []byte) error {
		if b.consume(line) {
			t.Fatal("swallowed desktop data")
		}
		_, err := dst.Write(line)
		return err
	}); err != nil || !bytes.Equal(dst.Bytes(), data) {
		t.Fatalf("changed desktop stream: %v", err)
	}
	for _, args := range [][]string{{"app-server", "proxy"}, {"queue"}, {"app-server", "--listen", "unix://"}, {"app-server", "--listen=ws://localhost:9999"}, {"-c", "x=y", "app-server", "daemon", "start"}} {
		if desktopServer(args) {
			t.Fatalf("unexpected relay: %v", args)
		}
	}
	if !desktopServer([]string{"-c", "features.code_mode_host=true", "app-server", "--analytics-default-enabled"}) {
		t.Fatal("desktop not matched")
	}
}

func TestSteerPrivateSocket(t *testing.T) {
	h := bridgeHome(t)
	path := steerSocket(h)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	ln.SetUnlinkOnClose(false)
	ln.Close()
	again, err := listenSteer(h)
	if err != nil {
		t.Fatal(err)
	}
	if fi, err := os.Stat(path); err != nil || fi.Mode().Perm() != 0600 {
		t.Fatal("expected private socket")
	}
	again.Close()
	if err := os.Chmod(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if ln, err := listenSteer(h); err == nil {
		ln.Close()
		t.Fatal("allowed non-private directory")
	}
}
