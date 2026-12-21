package desktop

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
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

type rpcMsg struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

type codexConn struct {
	cmd       *exec.Cmd
	stdin     io.WriteCloser
	ch        chan rpcMsg
	done      chan struct{}
	writeMu   sync.Mutex
	closeOnce sync.Once
	timer     *time.Timer
}

func (l *Local) startCodexConn(cwd string) (*codexConn, error) {
	cmd := exec.Command(l.CodexBin, "app-server", "-c", "thread_unload_delay_secs=1")
	cmd.Dir = cwd
	cmd.Env = []string{
		"HOME=" + l.Home,
		"CODEX_HOME=" + l.CodexHome,
		"PATH=" + os.Getenv("PATH"),
		"LANG=en_US.UTF-8",
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, errors.New("无法启动 Codex app-server")
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, errors.New("无法读取 Codex app-server 输出")
	}
	if err := cmd.Start(); err != nil {
		return nil, errors.New("无法运行 codex app-server")
	}
	c := &codexConn{
		cmd:   cmd,
		stdin: stdin,
		ch:    make(chan rpcMsg, 64),
		done:  make(chan struct{}),
	}
	go func() {
		defer close(c.done)
		defer close(c.ch)
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
		for sc.Scan() {
			var m rpcMsg
			if json.Unmarshal(sc.Bytes(), &m) == nil {
				c.ch <- m
			}
		}
		_ = cmd.Wait()
	}()

	if _, err := c.call(1, "initialize", map[string]any{
		"clientInfo":   map[string]string{"name": "studiowire", "version": "1.0.0"},
		"capabilities": map[string]any{"experimentalApi": true},
	}, 20*time.Second); err != nil {
		c.closeGracefully()
		return nil, err
	}
	_ = c.send(map[string]any{"jsonrpc": "2.0", "method": "initialized", "params": map[string]any{}})
	return c, nil
}

func (c *codexConn) send(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err = c.stdin.Write(append(raw, '\n'))
	return err
}

func (c *codexConn) call(id int, method string, params any, timeout time.Duration) (json.RawMessage, error) {
	if err := c.send(map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
		"params":  params,
	}); err != nil {
		return nil, errors.New("Codex 请求发送失败")
	}
	want := strconv.Itoa(id)
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	for {
		select {
		case m, ok := <-c.ch:
			if !ok {
				return nil, errors.New("Codex app-server 未响应请求")
			}
			if string(bytes.TrimSpace(m.ID)) != want {
				if len(m.ID) > 0 && m.Method != "" {
					_ = c.send(map[string]any{
						"jsonrpc": "2.0",
						"id":      m.ID,
						"error":   map[string]any{"code": -32601, "message": "headless"},
					})
				}
				continue
			}
			if m.Error != nil {
				return nil, errors.New(m.Error.Message)
			}
			return m.Result, nil
		case <-deadline.C:
			return nil, errors.New("Codex app-server 响应超时")
		}
	}
}

func (c *codexConn) closeGracefully() {
	c.closeOnce.Do(func() {
		if c.timer != nil {
			c.timer.Stop()
		}
		_ = c.stdin.Close()
		select {
		case <-c.done:
		case <-time.After(2 * time.Second):
			if c.cmd.Process != nil {
				_ = c.cmd.Process.Kill()
			}
			<-c.done
		}
	})
}

func (l *Local) stashNewborn(id string, c *codexConn) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.newborn == nil {
		l.newborn = map[string]*codexConn{}
	}
	if old, ok := l.newborn[id]; ok {
		go old.closeGracefully()
	}
	c.timer = time.AfterFunc(30*time.Second, func() {
		if stale := l.takeNewborn(id); stale != nil {
			stale.closeGracefully()
		}
	})
	l.newborn[id] = c
}

func (l *Local) takeNewborn(id string) *codexConn {
	l.mu.Lock()
	defer l.mu.Unlock()
	c := l.newborn[id]
	if c != nil {
		delete(l.newborn, id)
		if c.timer != nil {
			c.timer.Stop()
		}
	}
	return c
}

func (l *Local) hasQueuedCodexItems(threadID string) bool {
	path := latestSQLite(l.CodexHome, "queue_")
	if path == "" {
		return false
	}
	db, err := index(path)
	if err != nil {
		return false
	}
	defer db.Close()
	var one int
	return db.QueryRow(`SELECT 1 FROM queued_items WHERE thread_id=? LIMIT 1`, threadID).Scan(&one) == nil
}

func (l *Local) waitTurnAndRelease(c *codexConn, threadID string, expectImmediate bool) {
	ranTurn := false
	defer func() {
		_, _ = c.call(99, "thread/unsubscribe", map[string]any{"threadId": threadID}, 1500*time.Millisecond)
		c.closeGracefully()
		time.Sleep(1200 * time.Millisecond)
		if ranTurn && l.hasQueuedCodexItems(threadID) {
			go l.wakeCodexIfCold(threadID, 100*time.Millisecond)
		}
	}()

	maxWait := time.NewTimer(30 * time.Minute)
	defer maxWait.Stop()
	var idleTimer *time.Timer
	var idleCh <-chan time.Time
	stopIdle := func() {
		if idleTimer != nil {
			if !idleTimer.Stop() {
				select {
				case <-idleTimer.C:
				default:
				}
			}
			idleCh = nil
		}
	}
	setIdle := func(d time.Duration) {
		stopIdle()
		idleTimer = time.NewTimer(d)
		idleCh = idleTimer.C
	}
	defer stopIdle()

	if !expectImmediate {
		setIdle(8 * time.Second)
	}
	for {
		select {
		case m, ok := <-c.ch:
			if !ok {
				return
			}
			if len(m.ID) > 0 && m.Method != "" {
				_ = c.send(map[string]any{
					"jsonrpc": "2.0",
					"id":      m.ID,
					"error":   map[string]any{"code": -32601, "message": "headless"},
				})
				continue
			}
			switch m.Method {
			case "turn/started":
				ranTurn = true
				stopIdle()
			case "turn/completed":
				ranTurn = true
				// codex app-server automatically pops the next queued item ~10ms after
				// emitting turn/completed; wait for a quiet window so closing stdin
				// never aborts a newly popped follow-up turn.
				quiet := 450 * time.Millisecond
				if l.hasQueuedCodexItems(threadID) {
					quiet = 1500 * time.Millisecond
				}
				setIdle(quiet)
			}
		case <-idleCh:
			return
		case <-maxWait.C:
			return
		}
	}
}

func (l *Local) wakeCodexIfCold(threadID string, delay time.Duration) {
	if delay > 0 {
		time.Sleep(delay)
	}
	if !l.hasQueuedCodexItems(threadID) {
		return
	}
	cwd := l.Home
	if cwd == "" {
		cwd = "."
	}
	c, err := l.startCodexConn(cwd)
	if err != nil {
		return
	}
	_, err = c.call(2, "thread/resume", map[string]any{
		"threadId":     threadID,
		"excludeTurns": true,
	}, 20*time.Second)
	if err != nil {
		if !strings.Contains(strings.ToLower(err.Error()), "active writer") {
			fmt.Fprintf(os.Stderr, "studiowire: codex thread/resume %s: %v\n", threadID, err)
		}
		c.closeGracefully()
		return
	}
	l.waitTurnAndRelease(c, threadID, false)
}

func (l *Local) CreateSession(provider, projectID, path string) (studio.Session, error) {
	switch provider {
	case studio.Agy:
		id, err := l.createAntigravity(projectID, 25*time.Second)
		if err != nil {
			return studio.Session{}, err
		}
		return studio.Session{ID: id, ProjectID: projectID, Path: path, Title: "未命名对话"}, nil
	case studio.Codex:
		id, err := l.createCodex(projectID, path)
		if err != nil {
			return studio.Session{}, err
		}
		return studio.Session{ID: id, ProjectID: projectID, Path: path, Title: "未命名对话"}, nil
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

func (l *Local) createCodex(projectID, cwd string) (string, error) {
	if cwd == "" {
		return "", errors.New("缺少项目目录")
	}
	if info, err := os.Stat(cwd); err != nil || !info.IsDir() {
		return "", errors.New("项目目录不存在，请检查本机路径")
	}
	c, err := l.startCodexConn(cwd)
	if err != nil {
		return "", err
	}
	params := map[string]any{
		"cwd":          cwd,
		"ephemeral":    false,
		"threadSource": "user",
	}
	if valid(projectID) {
		params["projectId"] = projectID
	}
	raw, err := c.call(2, "thread/start", params, 25*time.Second)
	if err != nil {
		c.closeGracefully()
		return "", errors.New("Codex 新建会话失败: " + err.Error())
	}
	var started struct {
		Thread struct {
			ID string `json:"id"`
		} `json:"thread"`
	}
	if json.Unmarshal(raw, &started) != nil || !valid(started.Thread.ID) {
		c.closeGracefully()
		return "", errors.New("Codex 未返回有效的会话 ID")
	}
	l.stashNewborn(started.Thread.ID, c)
	return started.Thread.ID, nil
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
	if conn := l.takeNewborn(id); conn != nil {
		_, err := conn.call(3, "turn/start", map[string]any{
			"threadId": id,
			"input":    []map[string]string{{"type": "text", "text": body}},
		}, 25*time.Second)
		if err != nil {
			conn.closeGracefully()
			return failed("Codex 首轮会话启动失败: " + err.Error())
		}
		go l.waitTurnAndRelease(conn, id, true)
		return studio.Receipt{Status: "accepted"}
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
	go l.wakeCodexIfCold(id, 500*time.Millisecond)
	return studio.Receipt{Status: "queued", Detail: string(match[1])}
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
	flag, title := "title", "StudioWire · Codex"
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
