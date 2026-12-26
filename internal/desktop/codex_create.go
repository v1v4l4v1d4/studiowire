package desktop

import (
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"time"

	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

const createTimeout = 20 * time.Second

// Keep the relay limited to specific desktop operations. Callers cannot
// supply arbitrary RPC methods, history or permission overrides.
type relayRequest struct {
	steerRequest
	Op        string         `json:"op"`
	QueueID   string         `json:"queue_id,omitempty"`
	Threads   []string       `json:"threads,omitempty"`
	Answer    *studio.Answer `json:"answer,omitempty"`
	ProjectID string         `json:"project_id,omitempty"`
	Path      string         `json:"path,omitempty"`
}
type relayResult struct {
	Prompts map[string][]studio.Prompt `json:"prompts,omitempty"`
	Status  string                     `json:"status"`
	Thread  string                     `json:"thread,omitempty"`
}

func sessionRPC(home string, req relayRequest) relayResult {
	path := steerSocket(home)
	if !privateDir(filepath.Dir(path)) {
		return relayResult{}
	}
	c, err := net.DialTimeout("unix", path, 300*time.Millisecond)
	if err != nil {
		return relayResult{}
	}
	defer c.Close()
	timeout := createTimeout + 2*time.Second
	switch req.Op {
	case "prompts":
		timeout = time.Second
	case "answer":
		timeout = steerTimeout + time.Second
	case "capabilities":
		timeout = 2 * time.Second
	case "wake":
		// The relay may finish loading a large thread after we return the
		// successful queue receipt to the caller.
		timeout = 3 * time.Second
	}
	c.SetDeadline(time.Now().Add(timeout))
	var result relayResult
	limit := int64(1024)
	if req.Op == "prompts" {
		limit = 2 << 20
	}
	if json.NewEncoder(c).Encode(req) != nil || json.NewDecoder(io.LimitReader(c, limit)).Decode(&result) != nil {
		return relayResult{Status: "unknown"}
	}
	return result
}

func CodexCreateReady(home string) bool {
	return sessionRPC(home, relayRequest{Op: "capabilities"}).Status == "ready"
}

func (l *Local) createCodex(projectID, path string) (studio.Session, error) {
	if !valid(projectID) || !projectDirectory(path) {
		return studio.Session{}, errors.New("请选择列表中带有效目录的项目")
	}
	reply := sessionRPC(l.CodexHome, relayRequest{Op: "create", ProjectID: projectID, Path: path})
	if reply.Status == "unknown" {
		return studio.Session{}, errors.New("未确认 Codex 新建结果，请先核对桌面端")
	}
	if reply.Status != "created" || !valid(reply.Thread) {
		return studio.Session{}, errors.New("无法创建 Codex 会话，请检查桌面端连接和项目目录")
	}
	return studio.Session{ID: reply.Thread, ProjectID: projectID, Path: path, Title: "未命名对话"}, nil
}

func (l *Local) startCodex(id, body string) studio.Receipt {
	reply := sessionRPC(l.CodexHome, relayRequest{Op: "start", steerRequest: steerRequest{Thread: id, Body: body}})
	switch reply.Status {
	case "accepted":
		return studio.Receipt{Status: "accepted"}
	case "unknown":
		return unknown()
	default:
		return failed("Codex 首轮未启动，请检查桌面端中的新会话")
	}
}

func projectDirectory(path string) bool {
	if !filepath.IsAbs(path) {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

// Probe the actual initialized app-server once per relay. Older relays
// ignore the capabilities request and remain usable for ordinary steering.
func (b *codexBridge) projectSupport() bool {
	b.mu.Lock()
	supported := b.projects
	b.mu.Unlock()
	if supported {
		return true
	}
	r, ok := b.call("project/list", map[string]int{"limit": 1}, 1500*time.Millisecond)
	if !ok || r.Error != nil || len(r.Result.Data) == 0 || r.Result.Data[0] != '[' {
		return false
	}
	b.mu.Lock()
	b.projects = true
	b.mu.Unlock()
	return true
}

func (b *codexBridge) sessionRequest(req relayRequest) relayResult {
	rejected := relayResult{Status: "failed"}
	uncertain := relayResult{Status: "unknown"}
	switch req.Op {
	case "prompts":
		return relayResult{Status: "ready", Prompts: b.listPrompts(req.Threads)}
	case "answer":
		if req.Answer == nil || !valid(req.Thread) {
			return rejected
		}
		return relayResult{Status: b.answerPrompt(req.Thread, *req.Answer)}
	case "wake":
		return relayResult{Status: b.wakeQueued(req.Thread, req.QueueID)}
	case "capabilities":
		if b.projectSupport() {
			return relayResult{Status: "ready"}
		}
	case "create":
		if !valid(req.ProjectID) || !projectDirectory(req.Path) || !b.projectSupport() {
			return rejected
		}
		// Recheck the selected root on the desktop, even if the catalog was
		// correct when it was read. Never start in a caller-supplied arbitrary cwd.
		lookup, ok := b.call("project/read", map[string]string{"projectId": req.ProjectID}, 3*time.Second)
		p := lookup.Result.Project
		if !ok || lookup.Error != nil || p.ID != req.ProjectID {
			return rejected
		}
		cwd := ""
		for _, root := range p.Roots {
			if filepath.Clean(root.Path) == req.Path {
				cwd = req.Path
				break
			}
		}
		if cwd == "" {
			return rejected
		}
		r, ok := b.call("thread/start", map[string]any{"projectId": p.ID, "cwd": cwd, "ephemeral": false, "threadSource": "user"}, 14*time.Second)
		if !ok {
			return uncertain
		}
		th := r.Result.Thread
		if r.Error != nil {
			return rejected
		}
		if !valid(th.ID) || th.ProjectID != p.ID || filepath.Clean(th.Cwd) != cwd {
			return uncertain
		}
		b.mu.Lock()
		if b.active[th.ID] != "" {
			b.mu.Unlock()
			return uncertain
		}
		b.fresh[th.ID] = true
		b.mu.Unlock()
		// Abandon unused, unbound drafts if another member or the room commit fails.
		time.AfterFunc(2*time.Minute, func() { b.mu.Lock(); delete(b.fresh, th.ID); b.mu.Unlock() })
		return relayResult{Status: "created", Thread: th.ID}
	case "start":
		if !valid(req.Thread) || req.Body == "" {
			return rejected
		}
		b.mu.Lock()
		fresh := b.fresh[req.Thread]
		delete(b.fresh, req.Thread)
		b.mu.Unlock()
		if !fresh {
			return rejected
		}
		r, ok := b.call("turn/start", map[string]any{"threadId": req.Thread, "input": []map[string]string{{"type": "text", "text": req.Body}}}, createTimeout)
		if !ok {
			return uncertain
		}
		if r.Error != nil || r.Result.Turn.Status == "failed" {
			return rejected
		}
		if r.Result.Turn.ID == "" {
			return uncertain
		}
		return relayResult{Status: "accepted"}
	}
	return rejected
}
