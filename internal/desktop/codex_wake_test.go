package desktop

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
)

func expectWakeRPC(t *testing.T, w frameWriter, b *codexBridge, method, thread string) func(string) {
	t.Helper()
	var rpc struct {
		ID, Method string
		Params     map[string]any
	}
	select {
	case raw := <-w:
		if err := json.Unmarshal(raw, &rpc); err != nil || rpc.Method != method || rpc.Params["threadId"] != thread {
			t.Fatalf("expected %s for %s, got %s", method, thread, raw)
		}
	case <-time.After(time.Second):
		t.Fatal("missing", method)
	}
	if method == "thread/resume" && (len(rpc.Params) != 2 || rpc.Params["excludeTurns"] != true) {
		t.Fatalf("resume must only specify thread and excludeTurns: %v", rpc.Params)
	}
	if method == "thread/turns/list" && (rpc.Params["limit"] != float64(1) || rpc.Params["sortDirection"] != "desc" || rpc.Params["itemsView"] != "notLoaded") {
		t.Fatalf("expected latest turn metadata only: %v", rpc.Params)
	}
	return func(result string) {
		t.Helper()
		if !b.consume([]byte(fmt.Sprintf(`{"id":%q,"result":%s}`, rpc.ID, result))) {
			t.Fatal("wake response leaked to desktop")
		}
	}
}

func TestWakeQueued(t *testing.T) {
	thread, id := uuid.NewString(), uuid.NewString()
	type step struct{ method, response string }
	cold := step{"thread/read", fmt.Sprintf(`{"thread":{"id":%q,"status":{"type":"notLoaded"}}}`, thread)}
	last := step{"thread/turns/list", `{"data":[{"status":"completed"}]}`}
	item := step{"thread/queue/list", fmt.Sprintf(`{"data":[{"id":%q}]}`, id)}
	resume := step{"thread/resume", fmt.Sprintf(`{"thread":{"id":%q}}`, thread)}
	for _, tc := range []struct {
		name, want string
		steps      []step
	}{
		{"cold", "resumed", []step{cold, last, item, resume}},
		{"next-page", "resumed", []step{cold, last, {"thread/queue/list", `{"data":[{"id":"older"}],"nextCursor":"page2"}`}, item, resume}},
		{"active", "skipped", []step{{"thread/read", fmt.Sprintf(`{"thread":{"id":%q,"status":{"type":"active"}}}`, thread)}}},
		{"wrong-thread", "unknown", []step{{"thread/read", fmt.Sprintf(`{"thread":{"id":%q,"status":{"type":"notLoaded"}}}`, uuid.NewString())}}},
		{"interrupted", "skipped", []step{cold, {"thread/turns/list", `{"data":[{"status":"interrupted"}]}`}}},
		{"in-progress", "skipped", []step{cold, {"thread/turns/list", `{"data":[{"status":"inProgress"}]}`}}},
		{"unsupported", "unknown", []step{cold, {"thread/turns/list", `{}`}}},
		{"concurrent-start", "skipped", []step{cold, last, item}},
		{"removed", "skipped", []step{cold, last, {"thread/queue/list", `{"data":[{"id":"other"}]}`}}},
		{"failed-resume", "unknown", []step{cold, last, item, {"thread/resume", `{}`}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := make(frameWriter, 8)
			b := newCodexBridge(w)
			result := make(chan string, 1)
			go func() { result <- b.wakeQueued(thread, id) }()
			for _, step := range tc.steps {
				reply := expectWakeRPC(t, w, b, step.method, thread)
				if step.method == "thread/read" && b.wakeQueued(thread, uuid.NewString()) != "skipped" {
					t.Fatal("duplicate concurrent resume")
				}
				if step.method == "thread/queue/list" && tc.name == "concurrent-start" {
					b.consume(boundary("started", thread, "live"))
				}
				reply(step.response)
			}
			select {
			case got := <-result:
				if got != tc.want || len(w) != 0 || len(b.waking) != 0 {
					t.Fatalf("wake = %s, want %s, extra RPCs %d", got, tc.want, len(w))
				}
			case <-time.After(time.Second):
				t.Fatal("wake did not finish")
			}
		})
	}
}
