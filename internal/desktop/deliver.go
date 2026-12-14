package desktop

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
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

func (l *Local) Deliver(to, id, from, body string) studio.Receipt {
	if !valid(id) {
		return failed("无效的会话 ID")
	}
	// Only the delivered copy carries a source label. Keep the timeline and
	// idempotency checks on the original text.
	sender := map[string]string{studio.User: "User", studio.Codex: "Codex", studio.Agy: "Antigravity"}[from]
	if sender == "" || (to != studio.Codex && to != studio.Agy) || from == to {
		return failed("无效的桌面消息路由")
	}
	body = "message from [" + sender + "] over **StudioWire**\n\n" + body
	if to == studio.Agy {
		return l.inbox(id, from, body, 30*time.Second)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, l.CodexBin, "queue", "--thread", id, "--message="+body)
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
	return studio.Receipt{Status: "queued", Detail: string(match[1])}
}

var queuePattern = regexp.MustCompile(`Queued message ([a-f0-9-]+) for thread ([a-f0-9-]+)`)

func (l *Local) inbox(id, from, body string, timeout time.Duration) studio.Receipt {
	if !l.Ready() {
		return failed("Local Inbox 离线，请打开 Antigravity 并启用 Sidecar")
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
	flag, title := "title", "StudioWire · Codex"
	if from == studio.User {
		flag, title = "as-user", ""
	}
	if write("id", id) != nil || write(flag, title) != nil || write("draft", body) != nil || os.Rename(path("draft"), path("ready")) != nil {
		return failed("无法写入 Sidecar 请求")
	}
	end := time.Now().Add(timeout)
	for {
		if status, e := os.ReadFile(path("status")); e == nil {
			raw, e := os.ReadFile(path("result"))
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
