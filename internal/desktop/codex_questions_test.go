package desktop

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func TestNativePrompt(t *testing.T) {
	for _, desktopFirst := range []bool{true, false} {
		thread := uuid.NewString()
		w := make(frameWriter, 4)
		b := newCodexBridge(w)
		b.consume(boundary("started", thread, "turn"))
		path := filepath.Join(t.TempDir(), "rollout-test-"+thread+".jsonl")
		args := `{"questions":[{"id":"a","question":"Pick one","options":[{"label":"A"},{"label":"B"}]},{"id":"b","question":"Details?"}]}`
		line := fmt.Sprintf(`{"type":"response_item","payload":{"type":"function_call","call_id":"item","name":"request_user_input","arguments":%q}}`, args)
		if err := os.WriteFile(path, []byte(line), 0600); err != nil {
			t.Fatal(err)
		}
		incoming := fmt.Sprintf(`{"method":"item/tool/requestUserInput","id":0,"params":{"threadId":%q,"turnId":"turn","itemId":"item","isBlocking":true,%s}}`, thread, args[1:len(args)-1])
		if b.consume([]byte(incoming)) {
			t.Fatal("stole the desktop request")
		}
		list := func() []studio.Prompt { return b.listPrompts([]string{thread})[thread] }
		if p := list(); len(p) != 1 || p[0].Kind != "desktop" || len(p[0].Questions) != 0 {
			t.Fatalf("unverified: %+v", p)
		}
		expectWakeRPC(t, w, b, "thread/read", thread)(fmt.Sprintf(`{"thread":{"id":%q,"path":%q}}`, thread, path))
		for end := time.Now().Add(time.Second); list()[0].Kind != "form" && time.Now().Before(end); {
			time.Sleep(time.Millisecond)
		}
		p := list()[0]
		if p.Kind != "form" || !p.Blocking || len(p.Questions) != 2 || !p.Questions[1].Custom {
			t.Fatal(p)
		}
		a := studio.Answer{ID: p.ID, Answers: []string{"A", "text"}}
		if b.answerPrompt(uuid.NewString(), a) != "expired" || b.answerPrompt(thread, studio.Answer{ID: p.ID, Dismiss: true}) != "invalid" ||
			b.answerPrompt(thread, studio.Answer{ID: p.ID, Answers: []string{"bogus", "text"}}) != "invalid" {
			t.Fatal("invalid answer accepted")
		}
		if desktopFirst {
			reply := `{"id":0,"result":{"answers":{"a":{"answers":["B"]}}}}`
			if err := b.forwardDesktop([]byte(reply)); err != nil || string(<-w) != reply || b.answerPrompt(thread, a) != "expired" {
				t.Fatal("desktop did not win")
			}
		} else {
			results := make(chan string, 2)
			for range 2 {
				go func() { results <- b.answerPrompt(thread, a) }()
			}
			x, y := <-results, <-results
			if x+y != "submittedexpired" && x+y != "expiredsubmitted" {
				t.Fatal(x, y)
			}
			if got := strings.TrimSpace(string(<-w)); got != `{"id":0,"result":{"answers":{"a":{"answers":["A"]},"b":{"answers":["text"]}}}}` {
				t.Fatal(got)
			}
		}
		if len(w) > 0 || len(list()) != 0 {
			t.Fatal("duplicate or stale question")
		}
	}
}

func TestPromptPrivacyAndStatus(t *testing.T) {
	thread := uuid.NewString()
	w := make(frameWriter, 10)
	b := newCodexBridge(w)
	b.consume(boundary("started", thread, "turn"))
	list := func() []studio.Prompt { return b.listPrompts([]string{thread})[thread] }
	status := func(flag string) {
		b.consume([]byte(fmt.Sprintf(`{"method":"thread/status/changed","params":{"threadId":%q,"status":{"type":"active","activeFlags":[%q]}}}`, thread, flag)))
	}
	status("waitingOnUserInput")
	if p := list(); len(p) != 1 || p[0].Kind != "desktop" || !p[0].Blocking {
		t.Fatal(p)
	}
	for _, tc := range []struct {
		method, key string
		secret      bool
	}{
		{"item/tool/requestUserInput", "password", true},
		{"item/tool/requestUserInput", "mcp_tool_call_approval_1", false},
		{"item/fileChange/requestApproval", "file", false},
		{"item/permissions/requestApproval", "permissions", false},
		{"item/commandExecution/requestApproval", "command", false},
		{"mcpServer/elicitation/request", "url", false},
	} {
		if tc.method != "item/tool/requestUserInput" {
			status("waitingOnApproval")
		}
		b.consume([]byte(fmt.Sprintf(`{"id":"rpc","method":%q,"params":{"threadId":%q,"turnId":"turn","itemId":"call","questions":[{"id":%q,"question":"private","isSecret":%t}]}}`, tc.method, thread, tc.key, tc.secret)))
		p := list()
		raw, _ := json.Marshal(p)
		if len(p) != 1 || len(p[0].Questions) > 0 || strings.Contains(string(raw), "private") || b.answerPrompt(thread, studio.Answer{ID: p[0].ID, Answers: []string{"Yes"}}) != "expired" {
			t.Fatal(string(raw))
		}
		b.consume([]byte(fmt.Sprintf(`{"method":"serverRequest/resolved","params":{"threadId":%q,"requestId":"rpc"}}`, thread)))
	}
	status("")
	if len(list()) != 0 || len(w) != 0 {
		t.Fatal(list())
	}
	path := filepath.Join(t.TempDir(), "log")
	if err := os.WriteFile(path, []byte(`{"type":"response_item","payload":{"type":"function_call","name":"connector","call_id":"test","arguments":"{}"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if ordinaryForm(path, "test", nil) {
		t.Fatal("connector treated as ordinary prompt")
	}
}

func TestAsyncPromptLifetime(t *testing.T) {
	thread := uuid.NewString()
	b := newCodexBridge(make(frameWriter, 1))
	list := func() []studio.Prompt { return b.listPrompts([]string{thread})[thread] }
	open := func() {
		b.consume(boundary("started", thread, "turn"))
		b.consume([]byte(fmt.Sprintf(`{"method":"item/completed","params":{"threadId":%q,"turnId":"turn","item":{"id":"ask","type":"agentMessage","delivery":"async","questions":[{"title":"One","options":["A"]},{"title":"Two"}]}}}`, thread)))
	}
	open()
	p := list()[0]
	if p.Kind != "async" || p.Blocking || len(p.Questions) != 2 {
		t.Fatal(p)
	}
	reply := replyStart + `[{"questionItemId":"[\"request_user_input_async\",\"ask\",0]","answer":"A"}]` + replyEnd
	b.consume([]byte(fmt.Sprintf(`{"method":"item/completed","params":{"threadId":%q,"item":{"type":"userMessage","content":[{"type":"text","text":%q}]}}}`, thread, reply)))
	b.consume(boundary("completed", thread, "turn"))
	next := list()[0]
	if next.ID == p.ID || len(next.Questions) != 1 || next.Questions[0].Title != "Two" {
		t.Fatal(next)
	}
	if b.answerPrompt(thread, studio.Answer{ID: next.ID, Dismiss: true}) != "submitted" || len(list()) != 0 {
		t.Fatal("dismiss failed")
	}
	open()
	b.consume([]byte(fmt.Sprintf(`{"method":"turn/completed","params":{"threadId":%q,"turn":{"id":"turn","status":"interrupted"}}}`, thread)))
	if len(list()) != 0 {
		t.Fatal("aborted")
	}
	open()
	b.consume(boundary("started", thread, "next"))
	if len(list()) != 0 {
		t.Fatal("stale form on new turn")
	}
}
