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
	"strings"
	"time"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type Request struct {
	Provider string   `json:"provider"`
	Source   string   `json:"source"`
	Key      string   `json:"key,omitempty"`
	Message  string   `json:"message,omitempty"`
	To       string   `json:"to,omitempty"`
	Images   []string `json:"images,omitempty"`
}

func Serve(listener net.Listener, s *studio.Service) error {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lang := i18n.Parse(r.Header.Get("Accept-Language"))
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
			for _, at := range studio.AgentTypes {
				if at.ID != q.Provider && room.Members[at.ID].ID != "" {
					recipients = append(recipients, at.ID)
				}
			}
			data = struct {
				studio.Room
				Recipients []string `json:"recipients"`
			}{room, recipients}
		case "/send":
			if strings.TrimSpace(q.Key) == "" {
				q.Key = uuid.NewString()
			}
			data, err = s.FromAgentWithImages(q.Provider, q.Source, q.To, q.Key, q.Message, q.Images)
		default:
			http.NotFound(w, r)
			return
		}
		if err != nil {
			http.Error(w, lang.Text(err.Error()), 400)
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
		return "", errors.New(i18n.Local("缺少桌面会话 ID，请从已配对的桌面会话调用"))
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
	req.Header.Set("Accept-Language", string(i18n.LocalLanguage()))
	res, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("%s: %w", i18n.Local("StudioWire 本地连接失败，请核对控制台记录"), err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		return "", err
	}
	if res.StatusCode != 200 {
		return "", errors.New(i18n.Local(string(bytes.TrimSpace(raw))))
	}
	if operation == "send" {
		var msg studio.Message
		if err = json.Unmarshal(raw, &msg); err != nil {
			return "", err
		}
		if msg.Status != "queued" && msg.Status != "accepted" && msg.Status != "posted" {
			return "", fmt.Errorf("%s #%d %s %s", i18n.Local("消息"), msg.ID, msg.Status, i18n.Local(msg.Detail))
		}
	}
	return string(raw), nil
}
func (c Client) CLI(ctx context.Context, operation string, req Request) (string, error) {
	req.Provider, req.Source = studio.Codex, os.Getenv("CODEX_THREAD_ID")
	return c.call(ctx, operation, req)
}

type sendInput struct {
	To      string   `json:"to,omitempty" jsonschema:"回复 [User] 时填 user；发给其他 Agent 时填对方 ID（codex、antigravity、dsh）；省略时发给工作室里其他 Agent。"`
	Message string   `json:"message" jsonschema:"消息正文"`
	Images  []string `json:"images,omitempty" jsonschema:"可选本机图片路径列表（PNG/JPG/WEBP/GIF，最多 9 张），随消息一并发送。"`
	Key     string   `json:"request_id,omitempty" jsonschema:"可选幂等 ID（1 到 80 个英文数字下划线或连字符），仅在重试同一条消息时传入；省略则自动生成。"`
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
	mcp.AddTool(srv, &mcp.Tool{Name: "studio_peers", Description: i18n.Local("查询当前工作室成员和可用收件人（user 及其他 Agent）。")},
		func(ctx context.Context, r *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, any, error) {
			return run(ctx, r, "peers", Request{})
		})
	schema, err := jsonschema.For[sendInput](nil)
	if err != nil {
		return err
	}
	for _, field := range schema.Properties {
		field.Description = i18n.Local(field.Description)
	}
	mcp.AddTool(srv, &mcp.Tool{Name: "studio_send", InputSchema: schema, Description: i18n.Local("通过 StudioWire 发信。收到来自 [User] 的 StudioWire 消息时，用 to=user 把答复发回网页；回复其他 Agent 时 to 填对方 ID；省略时发给其他 Agent。需要用户查看本机文件时请用 Markdown 链接 [文件名](/绝对路径)。")},
		func(ctx context.Context, r *mcp.CallToolRequest, in sendInput) (*mcp.CallToolResult, any, error) {
			return run(ctx, r, "send", Request{To: in.To, Key: in.Key, Message: in.Message, Images: in.Images})
		})
	return srv.Run(ctx, &mcp.StdioTransport{})
}
