package desktop

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func (l *Local) CodexPrompts(ids []string) map[string][]studio.Prompt {
	return sessionRPC(l.CodexHome, relayRequest{Op: "prompts", Threads: ids}).Prompts
}

func (l *Local) AnswerCodex(thread string, a studio.Answer) error {
	l.invalidateSessions()
	defer l.invalidateSessions()
	r := sessionRPC(l.CodexHome, relayRequest{Op: "answer", steerRequest: steerRequest{Thread: thread}, Answer: &a})
	switch r.Status {
	case "submitted":
		return nil
	case "invalid":
		return studio.ErrInvalidAnswer
	case "expired":
		return studio.ErrExpiredPrompt
	default:
		return studio.ErrAnswerUnknown
	}
}

// RPC IDs are scoped to the current app-server. Only the random, single-use
// prompt ID goes to the web/Android clients. No general RPC is exposed.
type livePrompt struct {
	studio.Prompt
	turn, item string
	request    json.RawMessage
	keys       []string
}
type wireQuestion struct {
	ID, Question      string
	IsOther, IsSecret bool
	Options           []studio.Option
}
type asyncAnswer struct {
	Item     string `json:"questionItemId"`
	Question string `json:"question"`
	Answer   string `json:"answer"`
}

const replyStart = "<send_user_message_question_reply>"
const replyEnd = "</send_user_message_question_reply>"

func (b *codexBridge) listPrompts(ids []string) map[string][]studio.Prompt {
	b.mu.Lock()
	defer b.mu.Unlock()
	result := map[string][]studio.Prompt{}
	for _, id := range ids {
		kind := b.waitFlags[id]
		for _, q := range b.questions[id] {
			if q.Kind == "approval" && kind == "approval" || q.Kind != "async" && q.Kind != "approval" && kind == "desktop" {
				kind = ""
			}
			result[id] = append(result[id], q.Prompt)
		}
		if kind != "" {
			result[id] = append(result[id], studio.Prompt{ID: "status-" + kind, Kind: kind, Blocking: true})
		}
		slices.SortStableFunc(result[id], func(a, c studio.Prompt) int {
			if a.Blocking == c.Blocking {
				return 0
			}
			if a.Blocking {
				return -1
			}
			return 1
		})
	}
	return result
}

func (b *codexBridge) endPrompts(thread, turn string, starting, completed bool) {
	if starting || b.active[thread] == turn || b.active[thread] == "" {
		delete(b.waitFlags, thread)
	}
	b.removePrompts(thread, func(p *livePrompt) bool {
		if starting {
			return p.turn != turn
		}
		return p.turn == turn && (!completed || p.Kind != "async")
	})
}

// A desktop answer can arrive before serverRequest/resolved. Retire its
// matching pending ID immediately, but always forward the native frame intact.
func (b *codexBridge) forwardDesktop(line []byte) error {
	if bytes.Contains(line, []byte(`"result"`)) || bytes.Contains(line, []byte(`"error"`)) {
		var frame struct {
			ID, Result, Error json.RawMessage
			Method            string
		}
		if json.Unmarshal(line, &frame) == nil && frame.Method == "" && len(frame.ID) != 0 &&
			(frame.Result != nil || frame.Error != nil) {
			b.mu.Lock()
			for thread := range b.questions {
				b.removePrompts(thread, func(p *livePrompt) bool { return bytes.Equal(p.request, frame.ID) })
			}
			b.mu.Unlock()
		}
	}
	return b.write(line)
}

// Caller holds b.mu.
func (b *codexBridge) removePrompts(thread string, matches func(*livePrompt) bool) {
	left := slices.DeleteFunc(b.questions[thread], matches)
	if len(left) == 0 {
		delete(b.questions, thread)
	} else {
		b.questions[thread] = left
	}
}

func (b *codexBridge) observePrompt(line []byte) {
	// Keep token deltas and large unrelated frames off the JSON decoding path.
	if !bytes.Contains(line, []byte("requestUserInput")) && !bytes.Contains(line, []byte("thread/status/changed")) &&
		!bytes.Contains(line, []byte("serverRequest/resolved")) && !bytes.Contains(line, []byte("requestApproval")) &&
		!bytes.Contains(line, []byte("mcpServer/elicitation/request")) &&
		!(bytes.Contains(line, []byte("item/completed")) && (bytes.Contains(line, []byte(`"questions"`)) || bytes.Contains(line, []byte("send_user_message_question_reply")))) {
		return
	}
	var f struct {
		ID     json.RawMessage
		Method string
		Params struct {
			ThreadID, TurnID, ItemID string
			RequestID                json.RawMessage
			IsBlocking               *bool
			Questions                []wireQuestion
			Status                   struct {
				Type        string
				ActiveFlags []string
			}
			Item struct {
				Type, ID, Delivery string
				Questions          []struct {
					Title    string
					Options  []string
					IsSecret bool
				}
				Content []struct{ Type, Text string }
			}
		}
	}
	if json.Unmarshal(line, &f) != nil {
		return
	}
	p := f.Params
	t := p.ThreadID
	if !valid(t) {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	switch f.Method {
	case "thread/status/changed":
		delete(b.waitFlags, t)
		if slices.Contains(p.Status.ActiveFlags, "waitingOnApproval") {
			b.waitFlags[t] = "approval"
		} else if slices.Contains(p.Status.ActiveFlags, "waitingOnUserInput") {
			b.waitFlags[t] = "desktop"
		}
		if p.Status.Type == "idle" || p.Status.Type == "notLoaded" || p.Status.Type == "systemError" {
			b.removePrompts(t, func(q *livePrompt) bool { return q.Kind != "async" })
		}
		return
	case "serverRequest/resolved":
		b.removePrompts(t, func(q *livePrompt) bool { return len(q.request) > 0 && bytes.Equal(p.RequestID, q.request) })
		return
	case "item/completed":
		if p.Item.Type == "userMessage" {
			for _, part := range p.Item.Content {
				if part.Type == "text" {
					b.observeAsyncReply(t, part.Text)
				}
			}
			return
		}
		if p.Item.Type != "agentMessage" || p.Item.Delivery != "async" || p.Item.ID == "" || len(p.Item.Questions) == 0 || len(p.Item.Questions) > 32 {
			return
		}
		p.ItemID = p.Item.ID
	case "item/tool/requestUserInput", "item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval", "mcpServer/elicitation/request":
		if len(f.ID) == 0 || string(f.ID) == "null" {
			return
		}
	default:
		return
	}
	for _, q := range b.questions[t] {
		if (len(f.ID) > 0 && bytes.Equal(q.request, f.ID)) || (len(f.ID) == 0 && q.item == p.ItemID) {
			return
		}
	}
	q := &livePrompt{Prompt: studio.Prompt{ID: uuid.NewString(), Kind: "approval", Blocking: true}, turn: p.TurnID, item: p.ItemID, request: f.ID}
	b.questions[t] = append(b.questions[t], q)
	switch f.Method {
	case "item/tool/requestUserInput":
		q.Kind = "desktop"
		q.Blocking = p.IsBlocking == nil || *p.IsBlocking
		if q.item == "" || len(p.Questions) == 0 || len(p.Questions) > 32 {
			return
		}
		for _, question := range p.Questions {
			if question.IsSecret || question.ID == "" || question.Question == "" || strings.HasPrefix(question.ID, "mcp_tool_call_approval") {
				return
			}
		}
		// Some connector approvals use the very same request method. Verify
		// the originating tool outside the stdio pump before publishing text.
		go b.verifyForm(t, q, p.Questions)
	case "item/completed":
		q.Blocking = false
		for _, question := range p.Item.Questions {
			if question.IsSecret || strings.TrimSpace(question.Title) == "" {
				q.Kind = "desktop"
				return
			}
		}
		q.Kind = "async"
		for i, question := range p.Item.Questions {
			key, _ := json.Marshal([]any{"request_user_input_async", q.item, i})
			q.keys = append(q.keys, string(key))
			questionData := studio.Question{Title: question.Title, Custom: true}
			for _, option := range question.Options {
				questionData.Options = append(questionData.Options, studio.Option{Label: option})
			}
			q.Questions = append(q.Questions, questionData)
		}
	}
}

func (b *codexBridge) verifyForm(t string, q *livePrompt, questions []wireQuestion) {
	r, ok := b.call("thread/read", map[string]any{"threadId": t, "includeTurns": false}, 2*time.Second)
	th := r.Result.Thread
	if !ok || r.Error != nil || th.ID != t || !strings.HasSuffix(filepath.Base(th.Path), "-"+t+".jsonl") {
		return
	}
	for _, delay := range []time.Duration{0, 100 * time.Millisecond, 500 * time.Millisecond} {
		time.Sleep(delay)
		if !ordinaryForm(th.Path, q.item, questions) {
			continue
		}
		b.mu.Lock()
		defer b.mu.Unlock()
		if !slices.Contains(b.questions[t], q) {
			return
		}
		q.Kind = "form"
		for _, v := range questions {
			q.keys = append(q.keys, v.ID)
			q.Questions = append(q.Questions, studio.Question{Title: v.Question, Options: v.Options, Custom: v.IsOther || len(v.Options) == 0})
		}
		return
	}
}

func ordinaryForm(path, item string, questions []wireQuestion) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return false
	}
	buf := make([]byte, min(st.Size(), 512<<10))
	if _, err = f.ReadAt(buf, st.Size()-int64(len(buf))); err != nil {
		return false
	}
	lines := bytes.Split(buf, []byte{'\n'})
	for i := len(lines) - 1; i >= 0; i-- {
		if !bytes.Contains(lines[i], []byte(item)) {
			continue
		}
		var record struct {
			Type    string
			Payload struct {
				Type, Name, Arguments string
				Call                  string `json:"call_id"`
			}
		}
		if json.Unmarshal(lines[i], &record) != nil || record.Type != "response_item" || record.Payload.Call != item {
			continue
		}
		if record.Payload.Type != "function_call" || record.Payload.Name != "request_user_input" {
			return false
		}
		var args struct{ Questions []wireQuestion }
		if json.Unmarshal([]byte(record.Payload.Arguments), &args) != nil || len(args.Questions) != len(questions) {
			return false
		}
		for j, q := range args.Questions {
			if q.ID != questions[j].ID || q.Question != questions[j].Question || q.IsSecret {
				return false
			}
		}
		return true
	}
	return false
}

func (b *codexBridge) observeAsyncReply(t, body string) {
	body = strings.TrimSpace(body)
	if !strings.HasPrefix(body, replyStart) || !strings.HasSuffix(body, replyEnd) {
		return
	}
	var replies []asyncAnswer
	if json.Unmarshal([]byte(strings.TrimSuffix(strings.TrimPrefix(body, replyStart), replyEnd)), &replies) != nil {
		return
	}
	b.removePrompts(t, func(p *livePrompt) bool {
		if p.Kind != "async" {
			return false
		}
		for _, reply := range replies {
			if reply.Item == p.item {
				return true
			}
			if i := slices.Index(p.keys, reply.Item); i >= 0 {
				p.keys = slices.Delete(p.keys, i, i+1)
				p.Questions = slices.Delete(slices.Clone(p.Questions), i, i+1)
				// Invalidate drafts based on the old question order.
				p.ID = uuid.NewString()
			}
		}
		return len(p.keys) == 0
	})
}

// Claim under the same mutex used for desktop lifecycle events. A lost
// acknowledgment never puts the question back into the send path.
func (b *codexBridge) answerPrompt(thread string, a studio.Answer) string {
	b.mu.Lock()
	var prompt *livePrompt
	for _, q := range b.questions[thread] {
		if q.ID == a.ID {
			prompt = q
			break
		}
	}
	if prompt == nil || (prompt.Kind != "form" && prompt.Kind != "async") {
		b.mu.Unlock()
		return "expired"
	}
	if a.Dismiss {
		defer b.mu.Unlock()
		if prompt.Kind != "async" || len(a.Answers) > 0 {
			return "invalid"
		}
		b.removePrompts(thread, func(q *livePrompt) bool { return q == prompt })
		return "submitted"
	}
	if len(a.Answers) != len(prompt.Questions) || len(a.Answers) == 0 {
		b.mu.Unlock()
		return "invalid"
	}
	for i, v := range a.Answers {
		q := prompt.Questions[i]
		if strings.TrimSpace(v) == "" || (!q.Custom && !slices.ContainsFunc(q.Options, func(opt studio.Option) bool { return opt.Label == v })) {
			b.mu.Unlock()
			return "invalid"
		}
	}
	turn := b.active[thread]
	if turn != "" && turn != prompt.turn {
		b.mu.Unlock()
		return "expired"
	}
	b.removePrompts(thread, func(q *livePrompt) bool { return q == prompt })
	b.mu.Unlock()

	if prompt.Kind == "form" {
		answers := map[string]any{}
		for i, v := range a.Answers {
			answers[prompt.keys[i]] = map[string][]string{"answers": {v}}
		}
		frame, err := json.Marshal(map[string]any{"id": prompt.request, "result": map[string]any{"answers": answers}})
		if err != nil || b.write(append(frame, '\n')) != nil {
			return "unknown"
		}
		return "submitted"
	}

	// The native client matches these per-question IDs on userMessage.
	// Do not prepend the normal StudioWire chat header.
	answers := make([]asyncAnswer, len(a.Answers))
	for i, v := range a.Answers {
		answers[i] = asyncAnswer{Item: prompt.keys[i], Question: prompt.Questions[i].Title, Answer: v}
	}
	raw, _ := json.Marshal(answers)
	body := replyStart + "\n" + string(raw) + "\n" + replyEnd
	params := map[string]any{"threadId": thread, "clientUserMessageId": uuid.NewString(), "input": []map[string]string{{"type": "text", "text": body}}}
	method := "thread/queue/add"
	if turn != "" {
		method = "turn/steer"
		params["expectedTurnId"] = turn
	}
	r, ok := b.call(method, params, steerTimeout)
	if !ok || r.Error != nil || turn != "" && r.Result.TurnID != turn {
		return "unknown"
	}
	return "submitted"
}
