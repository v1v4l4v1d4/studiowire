package link

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/spf13/cobra"
	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
)

type Config struct{ Hub, ID, Token string }
type Registration struct {
	Token string `json:"token"`
	Name  string `json:"name"`
}

var client = &http.Client{Timeout: 65 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func ValidHub(hub string) bool {
	u, err := url.Parse(hub)
	return err == nil && u.Host != "" && u.User == nil && u.Path == "" && u.RawQuery == "" && u.Fragment == "" && (u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"))
}
func Join(ctx context.Context, hub, name, token string) (Config, error) {
	if !ValidHub(hub) {
		return Config{}, errors.New(i18n.Local("请填写 Hub 的 HTTPS 地址"))
	}
	body, _ := json.Marshal(Registration{token, name})
	req, err := http.NewRequestWithContext(ctx, "POST", hub+"/hub/join", bytes.NewReader(body))
	if err != nil {
		return Config{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return Config{}, err
	}
	defer res.Body.Close()
	var cfg Config
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&cfg) != nil || cfg.ID == "" || cfg.Token == "" {
		return Config{}, errors.New(i18n.Local("注册失败，请检查地址和一次性接入码"))
	}
	cfg.Hub = hub
	return cfg, nil
}

func NodeCommand(dir string) *cobra.Command {
	path := filepath.Join(dir, "node.json")
	var hub, name, token string
	root := &cobra.Command{Use: "node", Short: i18n.Local("管理本机与 StudioWire Hub 的连接")}
	join := &cobra.Command{Use: "join", Args: cobra.NoArgs, Short: i18n.Local("使用 Hub 一次性接入码注册本机"), RunE: func(cmd *cobra.Command, args []string) error {
		if name == "" {
			name, _ = os.Hostname()
		}
		if token == "-" {
			b, e := io.ReadAll(io.LimitReader(cmd.InOrStdin(), 512))
			if e != nil {
				return e
			}
			token = strings.TrimSpace(string(b))
		}
		if token == "" {
			return errors.New(i18n.Local("请提供 --token，或用 --token - 从标准输入读取"))
		}
		if err := os.MkdirAll(dir, 0700); err != nil {
			return err
		}
		if _, e := os.Stat(path); !os.IsNotExist(e) {
			return errors.New(i18n.Local("本机已经绑定，请先运行 studiowire node leave"))
		}
		cfg, e := Join(cmd.Context(), strings.TrimRight(hub, "/"), name, token)
		if e != nil {
			return e
		}
		// Publish only a complete credential file. Link also protects a concurrent join.
		f, e := os.CreateTemp(dir, ".enroll-*")
		if e != nil {
			return e
		}
		defer os.Remove(f.Name())
		e = json.NewEncoder(f).Encode(cfg)
		ce := f.Close()
		if e != nil {
			return e
		}
		if ce != nil {
			return ce
		}
		if e = os.Link(f.Name(), path); e != nil {
			return e
		}
		fmt.Printf(i18n.Local("已注册 %s (%s)，运行中的服务将自动连接。")+"\n", name, cfg.ID)
		return nil
	}}
	join.Flags().StringVar(&hub, "hub", "", i18n.Local("Hub 地址"))
	join.Flags().StringVar(&name, "name", "", i18n.Local("节点名称（默认主机名）"))
	join.Flags().StringVar(&token, "token", "", i18n.Local("一次性接入码，- 表示从标准输入读取"))
	root.AddCommand(join, &cobra.Command{Use: "leave", Short: i18n.Local("从 Hub 移除本机并断开连接"), Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, args []string) error {
		b, e := os.ReadFile(path)
		if e != nil {
			return e
		}
		var cfg Config
		if json.Unmarshal(b, &cfg) != nil || !ValidHub(cfg.Hub) {
			return errors.New(i18n.Local("节点配置错误"))
		}
		req, e := http.NewRequestWithContext(cmd.Context(), "POST", cfg.Hub+"/hub/leave", nil)
		if e != nil {
			return e
		}
		req.Header.Set("Authorization", "Bearer "+cfg.Token)
		r, e := client.Do(req)
		if e != nil {
			return e
		}
		defer r.Body.Close()
		if r.StatusCode != 204 && r.StatusCode != 401 {
			return errors.New(i18n.Local("Hub 移除节点失败"))
		}
		return os.Remove(path)
	}})
	return root
}

// Run follows node.json, including joining and leaving while serve is running.
func Run(ctx context.Context, dir, local, key string) {
	var current Config
	var stop context.CancelFunc
	defer func() {
		if stop != nil {
			stop()
		}
	}()
	for {
		var next Config
		if b, e := os.ReadFile(filepath.Join(dir, "node.json")); e == nil {
			_ = json.Unmarshal(b, &next)
		}
		if next != current {
			if stop != nil {
				stop()
			}
			current = next
			if ValidHub(next.Hub) && next.Token != "" {
				run, cancel := context.WithCancel(ctx)
				stop = cancel
				go func() {
					defer cancel()
					reconnect(run, next, local, key)
				}()
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

func reconnect(ctx context.Context, cfg Config, local, key string) {
	delay := time.Second
	for ctx.Err() == nil {
		start := time.Now()
		if Connect(ctx, cfg, local, key) == http.StatusUnauthorized {
			fmt.Fprintln(os.Stderr, i18n.Local("StudioWire Hub 已撤销节点，请 node leave 后重新注册"))
			return
		}
		if time.Since(start) > time.Minute {
			delay = time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(30*time.Second, delay*2)
	}
}
func Connect(ctx context.Context, cfg Config, local, key string) int {
	dial, cancel := context.WithTimeout(ctx, 12*time.Second)
	ws, res, err := websocket.Dial(dial, "ws"+strings.TrimPrefix(cfg.Hub, "http")+"/hub/connect", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + cfg.Token}}, HTTPClient: client})
	cancel()
	if err != nil {
		if res != nil {
			return res.StatusCode
		}
		return 0
	}
	defer ws.CloseNow()
	ws.SetReadLimit(MaxFrame)
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	go Heartbeat(ctx, ws)
	jobs := make(chan struct{}, 6)
	for {
		p, err := Read(ctx, ws)
		if err != nil {
			return 0
		}
		select {
		case jobs <- struct{}{}:
		case <-ctx.Done():
			return 0
		}
		go func() {
			defer func() { <-jobs }()
			out := forward(ctx, local, key, p)
			if Write(ctx, ws, out) != nil {
				ws.CloseNow()
			}
		}()
	}
}
func forward(ctx context.Context, local, key string, p Packet) Packet {
	lang := i18n.Parse(string(p.Language))
	failure, _ := json.Marshal(map[string]string{"error": lang.Text("节点请求失败，请检查本机服务")})
	bad := Packet{ID: p.ID, Status: 502, Type: "application/json", Body: failure}
	u, e := url.ParseRequestURI(p.Path)
	if e != nil || u.IsAbs() || u.Host != "" || u.RawPath != "" || len(p.Path) > 2048 || !Allowed(p.Method, u.Path) {
		return bad
	}
	r, e := http.NewRequestWithContext(ctx, p.Method, local+p.Path, bytes.NewReader(p.Body))
	if e != nil {
		return bad
	}
	r.Header.Set("X-StudioWire", "1")
	r.Header.Set("Accept-Language", string(lang))
	r.Header.Set("Authorization", "Bearer "+key)
	r.Header.Set("Content-Type", UploadType(p.Method, u.Path, p.Type))
	res, e := client.Do(r)
	if e != nil {
		return bad
	}
	defer res.Body.Close()
	b, e := io.ReadAll(io.LimitReader(res.Body, MaxBody+1))
	if e != nil || len(b) > MaxBody {
		return bad
	}
	return Packet{ID: p.ID, Status: res.StatusCode, Type: res.Header.Get("Content-Type"), Body: b}
}
