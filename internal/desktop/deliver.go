package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func (l *Local) Ready() bool {
	info, err := os.Stat(filepath.Join(l.Inbox, "alive"))
	return err == nil && time.Since(info.ModTime()) < 6*time.Second
}
func failed(msg string) studio.Receipt { return studio.Receipt{Status: "failed", Detail: msg} }
func unknown() studio.Receipt {
	return studio.Receipt{Status: "unknown", Detail: "未确认投递结果，请先核对收件会话"}
}

func (l *Local) CreateSession(provider, projectID, path string) (studio.Session, error) {
	l.invalidateSessions()
	defer l.invalidateSessions()
	switch provider {
	case studio.Agy:
		id, err := l.createAntigravity(projectID, 25*time.Second)
		if err != nil {
			return studio.Session{}, err
		}
		return studio.Session{ID: id, ProjectID: projectID, Path: path, Title: "未命名对话"}, nil
	case studio.Dsh:
		return l.dshCreate(projectID, path)
	case studio.Codex:
		return l.createCodex(projectID, path)
	default:
		return studio.Session{}, errors.New("不支持的会话类型")
	}
}

func (l *Local) createAntigravity(projectID string, timeout time.Duration) (string, error) {
	if !valid(projectID) {
		return "", errors.New("无效的 Antigravity 项目 ID")
	}
	if !l.Ready() {
		return "", errors.New("请打开 Antigravity 并启用 StudioWire Sidecar")
	}
	job, err := os.MkdirTemp(l.Inbox, "request-")
	if err != nil {
		return "", errors.New("无法创建 Sidecar 请求")
	}
	defer os.RemoveAll(job)
	p := func(name string) string { return filepath.Join(job, name) }
	if os.WriteFile(p("create-project"), []byte(projectID), 0600) != nil ||
		os.WriteFile(p("draft"), nil, 0600) != nil ||
		os.Rename(p("draft"), p("ready")) != nil {
		return "", errors.New("无法写入 Sidecar 新建会话请求")
	}
	end := time.Now().Add(timeout)
	for {
		if status, e := os.ReadFile(p("status")); e == nil {
			raw, e := os.ReadFile(p("result"))
			if e != nil || strings.TrimSpace(string(status)) != "0" {
				return "", errors.New("Antigravity 新建会话失败，请确认客户端已打开")
			}
			var res struct {
				Conversation struct {
					ID string `json:"id"`
				} `json:"conversation"`
			}
			if json.Unmarshal(raw, &res) != nil || !valid(res.Conversation.ID) {
				return "", errors.New("Antigravity 未返回有效的会话 ID")
			}
			return res.Conversation.ID, nil
		}
		if time.Now().After(end) {
			_ = os.Remove(p("ready"))
			return "", errors.New("Sidecar 新建会话超时")
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func replyHint(to, from string) string {
	if to == studio.Codex {
		return " (reply via `studiowire send --to " + from + " -- '<reply>'`; inspect studio via `studiowire peers`)"
	}
	return " (reply via `studio_send` with `to=\"" + from + "\"`; inspect studio via `studio_peers`)"
}

func (l *Local) Deliver(to, id, from, body string) studio.Receipt {
	return l.deliver(to, id, from, body, false)
}

func (l *Local) DeliverInitial(to, id, body string) studio.Receipt {
	return l.deliver(to, id, studio.User, body, true)
}

func (l *Local) deliver(to, id, from, body string, initial bool) studio.Receipt {
	l.invalidateSessions()
	defer l.invalidateSessions()
	if _, ok := studio.AgentTypeOf(to); !ok {
		return failed("无效的桌面消息路由")
	}
	if from == to {
		return failed("无效的桌面消息路由")
	}
	sender := studio.AgentName(from)
	if from == studio.User {
		sender = "User"
	} else if _, ok := studio.AgentTypeOf(from); !ok {
		return failed("无效的桌面消息路由")
	}
	if to == studio.Dsh {
		if strings.TrimSpace(id) == "" {
			return failed("无效的会话 ID")
		}
		// DSH session IDs are namespaced ("session-<uuid>"), not bare UUIDs.
	} else if !valid(id) {
		return failed("无效的会话 ID")
	}
	// Only the delivered copy carries a source label and concise reply guidance.
	// Keep the timeline and idempotency checks on the original text.
	body = "message from [" + sender + "] over **StudioWire**" + replyHint(to, from) + "\n\n" + body
	switch to {
	case studio.Agy:
		return l.inbox(id, from, body, 30*time.Second)
	case studio.Dsh:
		return l.dshDeliver(id, body)
	default:
		if initial {
			return l.startCodex(id, body)
		}
		return l.deliverCodex(id, body)
	}
}

// Check the flags used by deliverCodex without touching a real thread.
func CodexQueueReady(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "codex", "queue", "--help")
	cmd.WaitDelay = 250 * time.Millisecond
	out, err := cmd.Output()
	if err != nil {
		return false
	}
	flags := strings.Fields(string(out))
	return slices.Contains(flags, "--thread") && slices.Contains(flags, "--message")
}

func (l *Local) deliverCodex(id, body string) studio.Receipt {
	if receipt, handled := trySteer(l.CodexHome, id, body); handled {
		return receipt
	}
	bin := l.CodexBin
	if bin == "" {
		var err error
		bin, err = exec.LookPath("codex")
		if err != nil {
			return failed("无法运行 codex CLI")
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "queue", "--thread", id, "--message="+body)
	cmd.Dir = l.Home
	cmd.Env = []string{"HOME=" + l.Home, "CODEX_HOME=" + l.CodexHome, "PATH=" + os.Getenv("PATH"), "LANG=en_US.UTF-8"}
	out, err := cmd.Output()
	if err != nil {
		if ctx.Err() != nil {
			return unknown()
		}
		if _, ok := err.(*exec.ExitError); ok {
			return failed("Codex 入队失败，请核对目标会话和本机登录状态")
		}
		return failed("无法运行 codex CLI")
	}
	match := queuePattern.FindSubmatch(out)
	if len(match) != 3 || string(match[2]) != id || !valid(string(match[1])) {
		return unknown()
	}
	// Queue owns the only copy. A missing or older relay, a lost reply or
	// a failed resume must never cause a retry of the message itself.
	queuedID := string(match[1])
	wake := sessionRPC(l.CodexHome, relayRequest{Op: "wake", steerRequest: steerRequest{Thread: id}, QueueID: queuedID})
	if wake.Status != "" && wake.Status != "skipped" {
		log.Printf("Codex wake %s for queued item %s (thread %s)", wake.Status, queuedID, id)
	}
	return studio.Receipt{Status: "queued", Detail: queuedID}
}

var queuePattern = regexp.MustCompile(`Queued message ([a-f0-9-]+) for thread ([a-f0-9-]+)`)

func (l *Local) inbox(id, from, body string, timeout time.Duration) studio.Receipt {
	if !l.Ready() {
		return failed("请打开 Antigravity 并启用 StudioWire Sidecar")
	}
	job, err := os.MkdirTemp(l.Inbox, "request-")
	if err != nil {
		return failed("无法创建 Sidecar 请求")
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.RemoveAll(job)
		}
	}()
	path := func(name string) string { return filepath.Join(job, name) }
	write := func(name, value string) error { return os.WriteFile(path(name), []byte(value), 0600) }
	flag, title := "title", "StudioWire · "+studio.AgentName(from)
	if from == studio.User {
		flag, title = "as-user", ""
	}
	if write("id", id) != nil || write(flag, title) != nil || write("draft", body) != nil || os.Rename(path("draft"), path("ready")) != nil {
		return failed("无法写入 Sidecar 请求")
	}
	end := time.Now().Add(timeout)
	for {
		if status, e := os.ReadFile(p(job, "status")); e == nil {
			raw, e := os.ReadFile(p(job, "result"))
			if e != nil {
				return unknown()
			}
			var result struct {
				Error any `json:"error"`
			}
			_ = json.Unmarshal(raw, &result)
			if strings.TrimSpace(string(status)) != "0" || result.Error != nil && result.Error != "" {
				return failed("agentapi 拒绝投递，请核对 Antigravity 会话及权限")
			}
			return studio.Receipt{Status: "accepted"}
		}
		if time.Now().After(end) {
			if os.Remove(path("ready")) == nil {
				return failed("Sidecar 未取件，已撤回")
			}
			cleanup = false
			return unknown()
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func p(job, name string) string { return filepath.Join(job, name) }
