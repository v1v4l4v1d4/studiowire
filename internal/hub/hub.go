// Package hub manages signed-in users and outbound node connections.
// The only persisted user data here is account and node metadata.
package hub

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
	"github.com/v1v4l4v1d4/studiowire/internal/link"
	_ "modernc.org/sqlite"
)

type Hub struct {
	DB           *sql.DB
	Origin       string
	Google       *Google
	GoogleSignup bool
	Assets       fs.FS
	APK          string
	mu           sync.Mutex
	live         map[string]*peer
	slots        chan struct{}
	uploads      chan struct{}
}

type peer struct {
	conn    *websocket.Conn
	done    chan struct{}
	seq     atomic.Uint64
	waiting sync.Map
}

func Open(file, origin string) (*Hub, error) {
	if !link.ValidHub(origin) {
		return nil, errors.New("invalid Hub origin")
	}
	db, err := sql.Open("sqlite", file)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`PRAGMA busy_timeout=5000;
 PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS accounts(email TEXT PRIMARY KEY,subject TEXT UNIQUE);
 CREATE TABLE IF NOT EXISTS profiles(
   email TEXT PRIMARY KEY REFERENCES accounts(email) ON DELETE CASCADE,
   name TEXT NOT NULL, avatar_id TEXT NOT NULL, avatar BLOB
 );
 CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY,email TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS codes(digest TEXT PRIMARY KEY,email TEXT NOT NULL,kind TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS devices(
   poll_digest TEXT PRIMARY KEY,
   code_digest TEXT NOT NULL UNIQUE,
   name TEXT NOT NULL,
   node_id TEXT NOT NULL DEFAULT '',
   expires INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS nodes(id TEXT PRIMARY KEY,email TEXT NOT NULL,name TEXT NOT NULL,digest TEXT NOT NULL UNIQUE);
 CREATE INDEX IF NOT EXISTS owner ON nodes(email);`)
	if err != nil {
		db.Close()
		return nil, err
	}
	return &Hub{DB: db, Origin: origin, live: map[string]*peer{}, slots: make(chan struct{}, 10), uploads: make(chan struct{}, 2)}, nil
}

func random() string {
	var b [32]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}
func digest(s string) string {
	h := sha256.Sum256([]byte(s))
	return base64.RawURLEncoding.EncodeToString(h[:])
}
func mail(s string) string { return strings.ToLower(strings.TrimSpace(s)) }
func (h *Hub) Allow(email string) error {
	if !strings.Contains(email, "@") {
		return errors.New("需要邮箱地址")
	}
	_, err := h.DB.Exec("INSERT OR IGNORE INTO accounts(email) VALUES(?)", mail(email))
	return err
}
func (h *Hub) Issue(email, kind string) (string, error) {
	var ok int
	if err := h.DB.QueryRow("SELECT 1 FROM accounts WHERE email=?", mail(email)).Scan(&ok); err != nil {
		return "", errors.New("请先添加账号")
	}
	code := random()
	_, err := h.DB.Exec("INSERT INTO codes VALUES(?,?,?,unixepoch()+600)", digest(code), mail(email), kind)
	return code, err
}
func send(w http.ResponseWriter, data any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(data)
}
func fail(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	send(w, map[string]string{"error": i18n.Language(w.Header().Get("Content-Language")).Text(msg)})
}
func parse(w http.ResponseWriter, r *http.Request, v any) bool {
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(v)
	if err != nil {
		fail(w, 400, "请求无效")
	}
	return err == nil
}

func (h *Hub) Handler() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /hub/connect", h.connect)
	m.HandleFunc("POST /hub/join", h.join)
	m.HandleFunc("POST /hub/leave", h.leave)
	m.HandleFunc("GET /hub/google", h.startGoogle)
	m.HandleFunc("GET /hub/google/callback", h.finishGoogle)
	m.HandleFunc("POST /hub/login", h.login)
	m.HandleFunc("GET /hub/me", h.me)
	m.HandleFunc("GET /hub/avatar/{id}", h.user(h.avatar))
	m.HandleFunc("POST /hub/logout", h.logout)
	m.HandleFunc("POST /hub/enroll", h.user(h.enroll))
	m.HandleFunc("POST /hub/device", h.startDevice)
	m.HandleFunc("POST /hub/device/poll", h.pollDevice)
	m.HandleFunc("GET /hub/device/info", h.user(h.deviceInfo))
	m.HandleFunc("POST /hub/device/approve", h.user(h.approveDevice))
	m.HandleFunc("POST /hub/device/cancel", h.user(h.cancelDevice))
	m.HandleFunc("POST /hub/nodes/{id}/remove", h.user(h.remove))
	m.HandleFunc("GET /hub/nodes/{id}/api/{rest...}", h.user(h.proxy))
	m.HandleFunc("POST /hub/nodes/{id}/api/{rest...}", h.user(h.proxy))
	for _, method := range []string{"GET", "POST", "PUT", "PATCH", "DELETE"} {
		m.HandleFunc(method+" /hub/preview/{id}/{token}", h.preview)
		m.HandleFunc(method+" /hub/preview/{id}/{token}/{rest...}", h.preview)
	}
	m.HandleFunc("GET /StudioWire.apk", func(w http.ResponseWriter, r *http.Request) {
		if h.APK == "" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/vnd.android.package-archive")
		w.Header().Set("Content-Disposition", "attachment; filename=StudioWire.apk")
		http.ServeFile(w, r, h.APK)
	})
	m.HandleFunc("GET /", h.static)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if strings.HasPrefix(r.URL.Path, "/hub/") {
			w.Header().Set("Content-Language", string(i18n.Parse(r.Header.Get("Accept-Language"))))
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		isPreview := strings.HasPrefix(r.URL.Path, "/hub/preview/")
		if isPreview {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Accept, Accept-Language, X-Requested-With")
			w.Header().Set("Access-Control-Max-Age", "600")
			w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https: http: ws: wss:; frame-src 'self' blob: data:; frame-ancestors 'self'")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			m.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; frame-src 'self'; font-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'")
		if o := r.Header.Get("Origin"); o != "" && o != h.Origin {
			fail(w, 403, "来源无效")
			return
		}
		if r.Method == "POST" && r.URL.Path != "/hub/join" && r.URL.Path != "/hub/leave" && r.Header.Get("X-StudioWire") != "1" {
			fail(w, 403, "请求无效")
			return
		}
		m.ServeHTTP(w, r)
	})
}
func (h *Hub) static(w http.ResponseWriter, r *http.Request) {
	p := strings.TrimPrefix(r.URL.Path, "/")
	if p == "" {
		p = "index.html"
	} else if !strings.HasPrefix(p, "assets/") && p != "artifact-frame.html" {
		http.NotFound(w, r)
		return
	}
	if h.Assets == nil {
		http.NotFound(w, r)
		return
	}
	data, err := fs.ReadFile(h.Assets, p)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if p == "index.html" {
		data = bytes.Replace(data, []byte("<head>"), []byte(`<head><meta name="studiowire-hub" content="1">`), 1)
	} else {
		w.Header().Set("Cache-Control", "public,max-age=3600")
		if p == "artifact-frame.html" {
			w.Header().Set("Content-Security-Policy", "sandbox allow-scripts; default-src 'unsafe-inline' 'unsafe-eval' data: blob: https: http:; frame-ancestors 'self'")
		}
	}
	w.Header().Set("Content-Type", mime.TypeByExtension(path.Ext(p)))
	w.Write(data)
}
func (h *Hub) enroll(w http.ResponseWriter, r *http.Request, email string) {
	code, err := h.Issue(email, "node")
	if err != nil {
		fail(w, 500, "无法生成接入码")
		return
	}
	send(w, map[string]string{"token": code, "hub": h.Origin})
}
func (h *Hub) join(w http.ResponseWriter, r *http.Request) {
	var in link.Registration
	if !parse(w, r, &in) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if len(name) < 1 || len(name) > 120 {
		fail(w, 400, "节点名称无效")
		return
	}
	tx, err := h.DB.Begin()
	if err != nil {
		fail(w, 500, "服务暂不可用")
		return
	}
	defer tx.Rollback()
	var email string
	err = tx.QueryRow("DELETE FROM codes WHERE digest=? AND kind='node' AND expires>unixepoch() RETURNING email", digest(in.Token)).Scan(&email)
	if err != nil {
		fail(w, 401, "接入码无效或已使用")
		return
	}
	cfg := link.Config{ID: uuid.NewString(), Token: random(), Hub: h.Origin}
	_, err = tx.Exec("INSERT INTO nodes VALUES(?,?,?,?)", cfg.ID, email, name, digest(cfg.Token))
	if err != nil || tx.Commit() != nil {
		fail(w, 500, "注册失败")
		return
	}
	send(w, cfg)
}
func bearer(r *http.Request) string {
	s, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return ""
	}
	return digest(s)
}
func (h *Hub) drop(w http.ResponseWriter, query string, args ...any) {
	h.mu.Lock()
	defer h.mu.Unlock()
	var id string
	if err := h.DB.QueryRow(query, args...).Scan(&id); err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			fail(w, 503, "无法移除节点，请重试")
			return
		}
		fail(w, 401, "无权操作该节点")
		return
	}
	if p := h.live[id]; p != nil {
		delete(h.live, id)
		go p.conn.CloseNow()
	}
	w.WriteHeader(204)
}
func (h *Hub) remove(w http.ResponseWriter, r *http.Request, email string) {
	h.drop(w, "DELETE FROM nodes WHERE email=? AND id=? RETURNING id", email, r.PathValue("id"))
}
func (h *Hub) leave(w http.ResponseWriter, r *http.Request) {
	h.drop(w, "DELETE FROM nodes WHERE digest=? RETURNING id", bearer(r))
}

func (h *Hub) connect(w http.ResponseWriter, r *http.Request) {
	var id string
	hash := bearer(r)
	if err := h.DB.QueryRow("SELECT id FROM nodes WHERE digest=?", hash).Scan(&id); err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			fail(w, 503, "服务暂不可用")
			return
		}
		fail(w, 401, "节点身份无效")
		return
	}
	ws, e := websocket.Accept(w, r, nil)
	if e != nil {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(link.MaxFrame)
	p := &peer{conn: ws, done: make(chan struct{})}
	h.mu.Lock()
	if h.DB.QueryRow("SELECT id FROM nodes WHERE digest=?", hash).Scan(&id) != nil {
		h.mu.Unlock()
		return
	}
	if prev := h.live[id]; prev != nil {
		go prev.conn.CloseNow()
	}
	h.live[id] = p
	h.mu.Unlock()
	defer func() {
		close(p.done)
		h.mu.Lock()
		if h.live[id] == p {
			delete(h.live, id)
		}
		h.mu.Unlock()
	}()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	go link.Heartbeat(ctx, ws)
	for {
		packet, e := link.Read(ctx, ws)
		if e != nil {
			return
		}
		if ch, ok := p.waiting.LoadAndDelete(packet.ID); ok {
			ch.(chan link.Packet) <- packet
		}
	}
}
func (h *Hub) proxy(w http.ResponseWriter, r *http.Request, email string) {
	id := r.PathValue("id")
	route := "/api/" + r.PathValue("rest")
	if !link.Allowed(r.Method, route) || len(r.RequestURI) > 2048 || r.URL.RawPath != "" {
		fail(w, 404, "接口不存在")
		return
	}
	if r.URL.RawQuery != "" {
		route += "?" + r.URL.RawQuery
	}
	var ok int
	if h.DB.QueryRow("SELECT 1 FROM nodes WHERE email=? AND id=?", email, id).Scan(&ok) != nil {
		fail(w, 404, "节点不存在")
		return
	}
	h.mu.Lock()
	p := h.live[id]
	h.mu.Unlock()
	if p == nil {
		fail(w, 503, "节点离线，请检查节点服务")
		return
	}
	select {
	case h.slots <- struct{}{}:
		defer func() { <-h.slots }()
	default:
		fail(w, 503, "请求较多，请稍后再试")
		return
	}
	// Limit memory used by concurrent image uploads independently of chat traffic.
	limit := int64(1 << 20)
	if r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/messages") {
		limit = link.MaxBody
	}
	if r.ContentLength > limit {
		fail(w, 413, "请求过大")
		return
	}
	if limit > 1<<20 && (r.ContentLength < 0 || r.ContentLength > 1<<20) {
		select {
		case h.uploads <- struct{}{}:
			defer func() { <-h.uploads }()
		default:
			fail(w, 503, "请求较多，请稍后再试")
			return
		}
	}
	var body []byte
	var err error
	if r.ContentLength > 0 {
		body = make([]byte, r.ContentLength)
		_, err = io.ReadFull(r.Body, body)
	} else {
		body, err = io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	}
	if err != nil {
		fail(w, 413, "请求过大")
		return
	}
	ctx, stop := context.WithTimeout(r.Context(), 70*time.Second)
	defer stop()
	req := link.Packet{ID: p.seq.Add(1), Method: r.Method, Path: route, Body: body, Language: i18n.Parse(r.Header.Get("Accept-Language"))}
	req.Type = link.UploadType(r.Method, r.URL.Path, r.Header.Get("Content-Type"))
	ch := make(chan link.Packet, 1)
	p.waiting.Store(req.ID, ch)
	defer p.waiting.Delete(req.ID)
	// A browser navigation cancels only the wait, not the shared node socket.
	if link.Write(context.WithoutCancel(ctx), p.conn, req) == nil {
		select {
		case res := <-ch:
			if res.Status < 200 || res.Status > 599 {
				break
			}
			kind, _, _ := mime.ParseMediaType(res.Type)
			switch kind {
			case "image/jpeg", "image/png", "image/gif", "image/webp", "image/svg+xml",
				"video/mp4", "video/webm", "video/quicktime",
				"application/pdf", "text/plain", "application/octet-stream":
			default:
				kind = "application/json"
			}
			w.Header().Set("Content-Type", kind)
			w.WriteHeader(res.Status)
			w.Write(res.Body)
			return
		case <-p.done:
		case <-ctx.Done():
		}
	}
	fail(w, 502, "连接中断，请先核对投递结果")
}

func isHexToken48(s string) bool {
	if len(s) != 48 {
		return false
	}
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f')) {
			return false
		}
	}
	return true
}

func hasDotPathSegment(escapedPath string) bool {
	for _, seg := range strings.Split(escapedPath, "/") {
		if seg == ".." || strings.EqualFold(seg, "%2e%2e") || strings.EqualFold(seg, ".%2e") || strings.EqualFold(seg, "%2e.") {
			return true
		}
	}
	return false
}

func (h *Hub) preview(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	token := r.PathValue("token")
	escapedPath := r.URL.EscapedPath()
	if id == "" || !isHexToken48(token) || len(r.RequestURI) > 2048 || strings.ContainsAny(escapedPath, "\r\n") || strings.Contains(strings.ToLower(escapedPath), "%2f") || hasDotPathSegment(escapedPath) {
		fail(w, 404, "接口不存在")
		return
	}
	basePrefix := "/hub/preview/" + id + "/" + token
	if r.PathValue("rest") == "" && !strings.HasSuffix(r.URL.Path, "/") && r.Method == http.MethodGet {
		target := basePrefix + "/"
		if r.URL.RawQuery != "" {
			target += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, target, http.StatusTemporaryRedirect)
		return
	}
	if escapedPath != basePrefix && !strings.HasPrefix(escapedPath, basePrefix+"/") {
		fail(w, 404, "接口不存在")
		return
	}
	sub := strings.TrimPrefix(escapedPath, basePrefix)
	if sub == "" {
		sub = "/"
	}
	cleanRoute := "/api/preview/" + token + sub
	if !link.Allowed(r.Method, cleanRoute) {
		fail(w, 404, "接口不存在")
		return
	}
	route := cleanRoute
	if r.URL.RawQuery != "" {
		route += "?" + r.URL.RawQuery
	}
	h.mu.Lock()
	p := h.live[id]
	h.mu.Unlock()
	if p == nil {
		var ok int
		if h.DB.QueryRow("SELECT 1 FROM nodes WHERE id=?", id).Scan(&ok) != nil {
			fail(w, 404, "节点不存在")
			return
		}
		fail(w, 503, "节点离线，请检查节点服务")
		return
	}
	select {
	case h.slots <- struct{}{}:
		defer func() { <-h.slots }()
	default:
		fail(w, 503, "请求较多，请稍后再试")
		return
	}
	const limit = int64(4 << 20)
	if r.ContentLength > limit {
		fail(w, 413, "请求过大")
		return
	}
	var body []byte
	var err error
	if r.ContentLength > 0 {
		body = make([]byte, r.ContentLength)
		_, err = io.ReadFull(r.Body, body)
	} else if r.Body != nil {
		body, err = io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	}
	if err != nil {
		fail(w, 413, "请求过大")
		return
	}
	ctx, stop := context.WithTimeout(r.Context(), 30*time.Second)
	defer stop()
	req := link.Packet{
		ID:       p.seq.Add(1),
		Method:   r.Method,
		Path:     route,
		Base:     basePrefix,
		Type:     link.UploadType(r.Method, cleanRoute, r.Header.Get("Content-Type")),
		Body:     body,
		Language: i18n.Parse(r.Header.Get("Accept-Language")),
	}
	ch := make(chan link.Packet, 1)
	p.waiting.Store(req.ID, ch)
	defer p.waiting.Delete(req.ID)
	if link.Write(context.WithoutCancel(ctx), p.conn, req) == nil {
		select {
		case res := <-ch:
			if res.Status < 200 || res.Status > 599 {
				break
			}
			contentType := "application/octet-stream"
			if kind, params, err := mime.ParseMediaType(res.Type); err == nil && kind != "" {
				if formatted := mime.FormatMediaType(kind, params); formatted != "" {
					contentType = formatted
				} else {
					contentType = kind
				}
			}
			w.Header().Set("Content-Type", contentType)
			if strings.HasPrefix(res.Location, basePrefix+"/") || res.Location == basePrefix {
				w.Header().Set("Location", res.Location)
			}
			w.WriteHeader(res.Status)
			if r.Method != http.MethodHead {
				w.Write(res.Body)
			}
			return
		case <-p.done:
		case <-ctx.Done():
		}
	}
	fail(w, 502, "节点请求失败，请检查本机服务")
}
