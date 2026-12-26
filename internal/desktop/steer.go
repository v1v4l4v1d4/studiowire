package desktop

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

// Keep the original steering request compatible with already running relays.
type steerRequest struct {
	Thread string `json:"thread"`
	Body   string `json:"body"`
}

const steerTimeout = 5 * time.Second

func steerSocket(home string) string {
	return filepath.Join(home, "studiowire", "steer.sock")
}

func privateDir(path string) bool {
	fi, err := os.Lstat(path)
	return err == nil && fi.IsDir() && fi.Mode().Perm()&0077 == 0 && int(fi.Sys().(*syscall.Stat_t).Uid) == os.Geteuid()
}

// A missing bridge or a definite rejection is safe to queue. After writing
// to a live bridge we need an explicit answer: a lost reply can mean success.
func trySteer(home, thread, body string) (studio.Receipt, bool) {
	path := steerSocket(home)
	if !privateDir(filepath.Dir(path)) {
		return studio.Receipt{}, false
	}
	conn, err := net.DialTimeout("unix", path, 300*time.Millisecond)
	if err != nil {
		return studio.Receipt{}, false
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(steerTimeout + time.Second))
	if err := json.NewEncoder(conn).Encode(steerRequest{thread, body}); err != nil {
		return unknown(), true
	}
	var answer string
	if err := json.NewDecoder(io.LimitReader(conn, 128)).Decode(&answer); err == nil {
		switch answer {
		case "queue":
			return studio.Receipt{}, false
		case "accepted":
			return studio.Receipt{Status: "accepted"}, true
		}
	}
	return unknown(), true
}

// stdin is shared by the desktop and turn/steer. Keep whole JSON-RPC lines
// together. Never hold the bookkeeping mutex across IO in either direction.
type codexBridge struct {
	in        io.Writer
	writeMu   sync.Mutex
	mu        sync.Mutex
	active    map[string]string
	pending   map[string]chan steerResponse
	prefix    string
	projects  bool
	fresh     map[string]bool
	waking    map[string]bool
	questions map[string][]*livePrompt
	waitFlags map[string]string
}

type steerResponse struct {
	ID     string `json:"id"`
	Result struct {
		TurnID     string          `json:"turnId"`
		Data       json.RawMessage `json:"data"`
		NextCursor string          `json:"nextCursor"`
		Project    struct {
			ID    string
			Roots []struct{ Path string }
		}
		Thread struct {
			ID, ProjectID, Cwd   string
			Path                 string
			Status               struct{ Type string }
			Ephemeral            bool
			CanAcceptDirectInput *bool
		}
		Turn struct{ ID, Status string }
	} `json:"result"`
	Error *struct {
		Code int `json:"code"`
	} `json:"error"`
}

func newCodexBridge(in io.Writer) *codexBridge {
	return &codexBridge{
		questions: make(map[string][]*livePrompt), waitFlags: make(map[string]string),
		in: in, prefix: "sw-" + uuid.NewString() + "-",
		active: make(map[string]string), fresh: make(map[string]bool),
		waking: make(map[string]bool), pending: make(map[string]chan steerResponse),
	}
}

func (b *codexBridge) write(line []byte) error {
	b.writeMu.Lock()
	defer b.writeMu.Unlock()
	_, err := b.in.Write(line)
	return err
}

// Forward complete frames of any size, including attachments larger than a
// bufio.Scanner token. Do not block the desktop while resolving prompts.
func pump(src io.Reader, send func([]byte) error) error {
	reader := bufio.NewReader(src)
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			if e := send(line); e != nil {
				return e
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

func (b *codexBridge) consume(line []byte) bool {
	if bytes.Contains(line, []byte(b.prefix)) {
		var reply steerResponse
		if json.Unmarshal(line, &reply) == nil && strings.HasPrefix(reply.ID, b.prefix) {
			b.mu.Lock()
			ch := b.pending[reply.ID]
			delete(b.pending, reply.ID)
			b.mu.Unlock()
			if ch != nil {
				ch <- reply
			}
			return true // late replies must not leak to the desktop either
		}
	}
	b.observePrompt(line)
	if !bytes.Contains(line, []byte(`"turn/started"`)) && !bytes.Contains(line, []byte(`"turn/completed"`)) {
		return false
	}
	var evt struct {
		Method string `json:"method"`
		Params struct {
			Thread string `json:"threadId"`
			Turn   struct {
				ID     string `json:"id"`
				Status string `json:"status"`
			} `json:"turn"`
		} `json:"params"`
	}
	if json.Unmarshal(line, &evt) != nil {
		return false
	}
	thread, turn := evt.Params.Thread, evt.Params.Turn.ID
	if !valid(thread) || turn == "" {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	switch evt.Method {
	case "turn/started":
		b.endPrompts(thread, turn, true, false)
		b.active[thread] = turn
		delete(b.fresh, thread)
	case "turn/completed":
		b.endPrompts(thread, turn, false, evt.Params.Turn.Status == "completed" || evt.Params.Turn.Status == "")
		if b.active[thread] == turn {
			delete(b.active, thread)
		}
	}
	return false
}

func (b *codexBridge) call(method string, params any, timeout time.Duration) (steerResponse, bool) {
	id := b.prefix + uuid.NewString()
	reply := make(chan steerResponse, 1)
	b.mu.Lock()
	b.pending[id] = reply
	b.mu.Unlock()
	defer func() {
		b.mu.Lock()
		delete(b.pending, id)
		b.mu.Unlock()
	}()
	msg, err := json.Marshal(map[string]any{"method": method, "id": id, "params": params})
	if err != nil || b.write(append(msg, '\n')) != nil {
		return steerResponse{}, false
	}
	select {
	case r := <-reply:
		return r, true
	case <-time.After(timeout):
		return steerResponse{}, false
	}
}

func (b *codexBridge) submit(req steerRequest) string {
	b.mu.Lock()
	turn := b.active[req.Thread]
	b.mu.Unlock()
	if turn == "" {
		return "queue"
	}
	if r, ok := b.call("turn/steer", map[string]any{
		"threadId": req.Thread, "expectedTurnId": turn, "clientUserMessageId": uuid.NewString(),
		"input": []map[string]string{{"type": "text", "text": req.Body}},
	}, steerTimeout); ok {
		if r.Error != nil {
			// Invalid request, unknown method or invalid params. In particular,
			// Codex returns -32600 when the observed turn has already ended.
			switch r.Error.Code {
			case -32600, -32601, -32602:
				return "queue"
			}
		} else if r.Result.TurnID == turn {
			return "accepted"
		}
	}
	return "unknown"
}

func (b *codexBridge) handle(c net.Conn) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(steerTimeout + time.Second))
	var req relayRequest
	if json.NewDecoder(io.LimitReader(c, 2<<20)).Decode(&req) != nil {
		return
	}
	if req.Op == "" {
		if valid(req.Thread) && req.Body != "" {
			_ = json.NewEncoder(c).Encode(b.submit(req.steerRequest))
		}
		return
	}
	c.SetDeadline(time.Now().Add(createTimeout + time.Second))
	_ = json.NewEncoder(c).Encode(b.sessionRequest(req))
}

func (b *codexBridge) serve(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		go b.handle(c)
	}
}

func listenSteer(home string) (net.Listener, error) {
	path := steerSocket(home)
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	if !privateDir(dir) {
		return nil, errors.New("private Codex bridge directory required")
	}
	// A second desktop launch must not replace the socket of a live owner.
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return nil, err
	}
	if info, err := os.Lstat(path); err == nil && info.Mode()&os.ModeSocket != 0 {
		c, err := net.DialTimeout("unix", path, 250*time.Millisecond)
		if err == nil {
			c.Close()
			return nil, errors.New("Codex bridge already running")
		}
		if !errors.Is(err, syscall.ECONNREFUSED) {
			return nil, err
		}
		if err := os.Remove(path); err != nil {
			return nil, err
		}
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0600); err != nil {
		ln.Close()
		return nil, err
	}
	return ln, nil
}
