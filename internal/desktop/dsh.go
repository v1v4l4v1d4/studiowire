package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

// DshClient speaks to the StudioWire bridge running inside DeepSeek Harness
// over a private Unix socket.
type DshClient struct {
	Socket string
}

const dshUnavailable = "无法连接 DSH StudioWire 桥接插件，请确认 DSH 正在运行并已启用该插件"

func (c *DshClient) client() *http.Client {
	tr := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 1500 * time.Millisecond}).DialContext(ctx, "unix", c.Socket)
		},
		DisableKeepAlives: true,
	}
	return &http.Client{Transport: tr}
}

func (c *DshClient) do(method, path string, payload any, timeout time.Duration) (int, []byte, error) {
	if strings.TrimSpace(c.Socket) == "" {
		return 0, nil, os.ErrNotExist
	}
	if _, err := os.Stat(c.Socket); err != nil {
		return 0, nil, err
	}
	var body io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return 0, nil, err
		}
		body = bytes.NewReader(raw)
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, "http://studiowire"+path, body)
	if err != nil {
		return 0, nil, err
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("X-StudioWire", "1")
	res, err := c.client().Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return res.StatusCode, nil, err
	}
	return res.StatusCode, raw, nil
}

func dshMessage(raw []byte, fallback string) string {
	var parsed struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(raw, &parsed) == nil && strings.TrimSpace(parsed.Error) != "" {
		return parsed.Error
	}
	return fallback
}

func (l *Local) dshCatalog() ([]studio.Session, []studio.Project, error) {
	c := &DshClient{Socket: l.DshSocket}
	status, raw, err := c.do("GET", "/catalog", nil, 8*time.Second)
	if err != nil {
		return nil, nil, errors.New(dshUnavailable)
	}
	if status != 200 {
		return nil, nil, errors.New(dshMessage(raw, "DSH 无法读取项目和对话列表"))
	}
	var out struct {
		Sessions []studio.Session `json:"sessions"`
		Projects []studio.Project `json:"projects"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, nil, errors.New("DSH 返回了无效的项目列表")
	}
	if out.Sessions == nil {
		out.Sessions = []studio.Session{}
	}
	if out.Projects == nil {
		out.Projects = []studio.Project{}
	}
	for i := range out.Projects {
		if out.Projects[i].Sessions == nil {
			out.Projects[i].Sessions = []studio.Session{}
		}
	}
	return out.Sessions, out.Projects, nil
}

func (l *Local) dshCreate(projectID, path string) (studio.Session, error) {
	c := &DshClient{Socket: l.DshSocket}
	status, raw, err := c.do("POST", "/create", map[string]string{"project_id": projectID}, 30*time.Second)
	if err != nil {
		return studio.Session{}, errors.New(dshUnavailable)
	}
	if status != 200 {
		return studio.Session{}, errors.New(dshMessage(raw, "DSH 新建对话失败，请确认 DSH 正在运行"))
	}
	var out struct {
		SessionID string `json:"session_id"`
	}
	if json.Unmarshal(raw, &out) != nil || strings.TrimSpace(out.SessionID) == "" {
		return studio.Session{}, errors.New("DSH 未返回有效的新对话 ID")
	}
	return studio.Session{ID: out.SessionID, ProjectID: projectID, Path: path, Title: "未命名对话"}, nil
}

func (l *Local) dshDeliver(id, body string) studio.Receipt {
	c := &DshClient{Socket: l.DshSocket}
	status, raw, err := c.do("POST", "/deliver", map[string]string{"session_id": id, "body": body}, 32*time.Second)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || os.IsTimeout(err) {
			return unknown()
		}
		return failed(dshUnavailable)
	}
	if status != 200 {
		return failed(dshMessage(raw, "DSH 拒绝接收该消息，请核对目标对话"))
	}
	return studio.Receipt{Status: "accepted"}
}
