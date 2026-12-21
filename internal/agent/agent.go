// Package agent is the local-only transport for desktop tools. The public
// HTTP listener has no agent endpoints or sender selector.
package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type Request struct {
	Provider string `json:"provider"`
	Source   string `json:"source"`
	Key      string `json:"key,omitempty"`
	Message  string `json:"message,omitempty"`
	To       string `json:"to,omitempty"`
}

func Serve(listener net.Listener, s *studio.Service) error {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var q Request
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 100000))
		dec.DisallowUnknownFields()
		if r.Method != "POST" || dec.Decode(&q) != nil {
			http.Error(w, "invalid request", 400)
			return
		}
		var data any
		var err error
		switch r.URL.Path {
		case "/peers":
			var room studio.Room
			room, err = s.Peer(q.Provider, q.Source)
			recipients := []string{studio.User}
			if q.Provider == studio.Codex && room.Agy.ID != "" {
				recipients = append(recipients, studio.Agy)
			} else if q.Provider == studio.Agy && room.Codex.ID != "" {
				recipients = append(recipients, studio.Codex)
			}
			data = struct {
				studio.Room
				Recipients []string `json:"recipients"`
			}{room, recipients}
		case "/send":
			data, err = s.FromAgent(q.Provider, q.Source, q.To, q.Key, q.Message)
		default:
			http.NotFound(w, r)
			return
		}
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(data)
	})
	srv := http.Server{Handler: h, ReadTimeout: 5 * time.Second, WriteTimeout: 40 * time.Second}
	return srv.Serve(listener)
}

type Client struct{ Socket string }

func (c Client) call(ctx context.Context, operation string, q Request) (string, error) {
	if q.Source == "" {
		return "", errors.New("缺少桌面会话 ID，请从已配对的桌面会话调用")
	}
	transport := &http.Transport{DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", c.Socket)
	}}
	defer transport.CloseIdleConnections()
	client := http.Client{Transport: transport, Timeout: 38 * time.Second}
	data, _ := json.Marshal(q)
	req, err := http.NewRequestWithContext(ctx, "POST", "http://studiowire/"+operation, bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	res, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("StudioWire 本地连接失败，请核对控制台记录: %w", err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		return "", err
	}
	if res.StatusCode != 200 {
		return "", errors.New(string(bytes.TrimSpace(raw)))
	}
	if operation == "send" {
		var msg studio.Message
		if err = json.Unmarshal(raw, &msg); err != nil {
			return "", err
		}
		if msg.Status != "queued" && msg.Status != "accepted" && msg.Status != "posted" {
			return "", fmt.Errorf("消息 #%d %s %s", msg.ID, msg.Status, msg.Detail)
		}
	}
	return string(raw), nil
}
func (c Client) CLI(ctx context.Context, operation string, req Request) (string, error) {
	req.Provider, req.Source = studio.Codex, os.Getenv("CODEX_THREAD_ID")
	return c.call(ctx, operation, req)
}

type sendInput struct {
	To      string `json:"to,omitempty" jsonschema:"回复 [User] 时填 user，发给搭档填 codex。省略时发给 Codex。"`
	Message string `json:"message" jsonschema:"消息正文"`
	Key     string `json:"request_id" jsonschema:"每条新消息的唯一 ID，1 到 80 个英文数字下划线或连字符，重试沿用相同 ID"`
}

func (c Client) MCP(ctx context.Context) error {
	srv := mcp.NewServer(&mcp.Implementation{Name: "studiowire", Version: "1.0.0"}, nil)
	run := func(ctx context.Context, r *mcp.CallToolRequest, op string, req Request) (*mcp.CallToolResult, any, error) {
		id, _ := r.Params.Meta["antigravity.google/conversation_id"].(string)
		req.Provider, req.Source = studio.Agy, id
		text, err := c.call(ctx, op, req)
		if err != nil {
			return nil, nil, err
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: text}}}, nil, nil
	}
	mcp.AddTool(srv, &mcp.Tool{Name: "studio_peers", Description: "查询当前工作室成员和可用收件人（user、codex）。"},
		func(ctx context.Context, r *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, any, error) {
			return run(ctx, r, "peers", Request{})
		})
	mcp.AddTool(srv, &mcp.Tool{Name: "studio_send", Description: "通过 StudioWire 发信。收到来自 [User] 的 StudioWire 消息时，用 to=user 把答复发回网页。回复 [Codex] 用 to=codex。"},
		func(ctx context.Context, r *mcp.CallToolRequest, in sendInput) (*mcp.CallToolResult, any, error) {
			return run(ctx, r, "send", Request{To: in.To, Key: in.Key, Message: in.Message})
		})
	return srv.Run(ctx, &mcp.StdioTransport{})
}
