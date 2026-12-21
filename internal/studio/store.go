package studio

import (
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	_ "modernc.org/sqlite"
)

const (
	Codex = "codex"
	Agy   = "antigravity"
	User  = "user"
	All   = "all"
)

type Session struct {
	ID      string `json:"id"`
	Project string `json:"project"`
	Path    string `json:"path"`
	Title   string `json:"title"`
}

type Catalog struct {
	Codex  []Session         `json:"codex"`
	Agy    []Session         `json:"antigravity"`
	Errors map[string]string `json:"errors"`
}

type Room struct {
	ID             string  `json:"id"`
	Name           string  `json:"name"`
	Codex          Session `json:"codex"`
	Agy            Session `json:"antigravity"`
	Archived       bool    `json:"archived"`
	Revision       int64   `json:"revision"`
	LastTime       int64   `json:"last_time"`
	LastIncomingID int64   `json:"last_incoming_id"`
}

type Delivery struct {
	To     string `json:"to"`
	Status string `json:"status"`
	Detail string `json:"detail,omitempty"`
}

type ImageUpload struct {
	Name string `json:"name"`
	Data string `json:"data"`
}

type Image struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
}

type Message struct {
	ID         int64      `json:"id"`
	From       string     `json:"from"`
	To         string     `json:"to"`
	Body       string     `json:"body"`
	Images     []Image    `json:"images,omitempty"`
	Status     string     `json:"status"`
	Detail     string     `json:"detail,omitempty"`
	Deliveries []Delivery `json:"deliveries,omitempty"`
	Time       int64      `json:"time"`
}

type Receipt struct{ Status, Detail string }
type Desktop interface {
	Sessions() Catalog
	Deliver(to, id, from, body string) Receipt
	Ready() bool
}

type Service struct {
	db       *sql.DB
	mediaDir string
	Desktop  Desktop
}

var (
	ErrConflict = errors.New("会话已被占用，或工作室仍有消息正在发送")
	ErrMissing  = errors.New("当前会话未加入活动工作室")
	ErrBody     = errors.New("请提供 1 至 12000 字的消息（或图片）和有效的请求 ID")
	ErrReuse    = errors.New("同一个请求 ID 已用于其他消息")
	keyPattern  = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)
	dayPattern  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	filePattern = regexp.MustCompile(`^[a-f0-9-]{36}\.(png|jpg|gif|webp)$`)
)

func Open(path string, d Desktop) (*Service, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`PRAGMA foreign_keys=ON;
 PRAGMA busy_timeout=5000;
 PRAGMA journal_mode=WAL;
 DROP TABLE IF EXISTS web_sessions;
 CREATE TABLE IF NOT EXISTS rooms (
   id TEXT PRIMARY KEY, name TEXT NOT NULL, c TEXT NOT NULL, a TEXT NOT NULL,
   snapshots TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0,
   created INTEGER NOT NULL DEFAULT 0
 );
 CREATE UNIQUE INDEX IF NOT EXISTS active_codex ON rooms(c) WHERE archived=0;
 CREATE UNIQUE INDEX IF NOT EXISTS active_agy ON rooms(a) WHERE archived=0;
 CREATE TABLE IF NOT EXISTS messages (
   id INTEGER PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id), sender TEXT NOT NULL,
   recipient TEXT NOT NULL, request_key TEXT NOT NULL, body TEXT NOT NULL,
   status TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', sent INTEGER NOT NULL,
   images TEXT NOT NULL DEFAULT '[]',
   UNIQUE(room, sender, request_key)
 );
 CREATE INDEX IF NOT EXISTS history ON messages(room,id);
 CREATE TABLE IF NOT EXISTS deliveries (
   message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
   recipient TEXT NOT NULL,
   status TEXT NOT NULL,
   detail TEXT NOT NULL DEFAULT '',
   PRIMARY KEY (message_id, recipient)
 );
 CREATE TRIGGER IF NOT EXISTS added AFTER INSERT ON messages BEGIN
   UPDATE rooms SET revision=revision+1 WHERE id=NEW.room;
 END;
 CREATE TRIGGER IF NOT EXISTS changed AFTER UPDATE ON messages BEGIN
   UPDATE rooms SET revision=revision+1 WHERE id=NEW.room;
 END;
 CREATE TRIGGER IF NOT EXISTS delivery_added AFTER INSERT ON deliveries BEGIN
   UPDATE rooms SET revision=revision+1 WHERE id=(SELECT room FROM messages WHERE id=NEW.message_id);
 END;
 CREATE TRIGGER IF NOT EXISTS delivery_changed AFTER UPDATE ON deliveries BEGIN
   UPDATE rooms SET revision=revision+1 WHERE id=(SELECT room FROM messages WHERE id=NEW.message_id);
 END;
 UPDATE deliveries SET status='unknown', detail='服务在发送期间退出，请先核对收件会话' WHERE status='sending';
 UPDATE messages SET status='unknown', detail='服务在发送期间退出，请先核对收件会话' WHERE status='sending';`)
	if err != nil {
		db.Close()
		return nil, err
	}
	// Upgrade older databases that predate rooms.created and messages.images.
	_, _ = db.Exec("ALTER TABLE rooms ADD COLUMN created INTEGER NOT NULL DEFAULT 0")
	_, _ = db.Exec("ALTER TABLE messages ADD COLUMN images TEXT NOT NULL DEFAULT '[]'")
	absBase, err := filepath.Abs(filepath.Dir(path))
	if err != nil {
		absBase = filepath.Dir(path)
	}
	return &Service{db: db, mediaDir: filepath.Join(absBase, "media"), Desktop: d}, nil
}

func (s *Service) Close() error { return s.db.Close() }

func lookup(sessions []Session, id string) (Session, error) {
	for _, sess := range sessions {
		if sess.ID == id && id != "" {
			return sess, nil
		}
	}
	return Session{}, errors.New("请选择列表中的有效会话")
}

func (s *Service) Create(name, c, a string) (Room, error) {
	catalog := s.Desktop.Sessions()
	if len(catalog.Errors) > 0 {
		return Room{}, errors.New("会话索引读取失败，请刷新")
	}
	cs, err := lookup(catalog.Codex, c)
	if err != nil {
		return Room{}, err
	}
	as, err := lookup(catalog.Agy, a)
	if err != nil {
		return Room{}, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = cs.Project
		if cs.Project != as.Project {
			name += " × " + as.Project
		}
	}
	if utf8.RuneCountInString(name) > 100 {
		return Room{}, errors.New("工作室名称最长 100 字")
	}
	now := time.Now().UnixMilli()
	room := Room{ID: uuid.NewString(), Name: name, Codex: cs, Agy: as, LastTime: now}
	raw, _ := json.Marshal([2]Session{cs, as})
	res, err := s.db.Exec("INSERT INTO rooms(id,name,c,a,snapshots,created) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING", room.ID, name, c, a, string(raw), now)
	if err != nil {
		return Room{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Room{}, ErrConflict
	}
	return room, nil
}

const roomSQL = `SELECT r.id,r.name,r.snapshots,r.archived,r.revision,
 COALESCE((SELECT MAX(m.sent) FROM messages m WHERE m.room=r.id), r.created) AS last_time,
 COALESCE((SELECT MAX(m.id) FROM messages m WHERE m.room=r.id AND m.sender<>'user'), 0) AS last_incoming_id
 FROM rooms r`

type scanner interface{ Scan(...any) error }

func readRoom(r scanner) (Room, error) {
	var room Room
	var raw string
	if err := r.Scan(&room.ID, &room.Name, &raw, &room.Archived, &room.Revision, &room.LastTime, &room.LastIncomingID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Room{}, ErrMissing
		}
		return Room{}, err
	}
	var pair [2]Session
	if err := json.Unmarshal([]byte(raw), &pair); err != nil {
		return Room{}, err
	}
	room.Codex, room.Agy = pair[0], pair[1]
	return room, nil
}

func (s *Service) Rooms() ([]Room, error) {
	rows, err := s.db.Query(roomSQL + " ORDER BY r.archived ASC, last_time DESC, r.rowid DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	rooms := []Room{}
	for rows.Next() {
		r, err := readRoom(rows)
		if err != nil {
			return nil, err
		}
		rooms = append(rooms, r)
	}
	return rooms, rows.Err()
}

func (s *Service) Archive(id string) error {
	res, err := s.db.Exec(`UPDATE rooms SET archived=1 WHERE id=? AND archived=0
 AND NOT EXISTS(SELECT 1 FROM messages WHERE room=? AND status='sending')
 AND NOT EXISTS(SELECT 1 FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE m.room=? AND d.status='sending')`, id, id, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrConflict
	}
	return nil
}

func (s *Service) Peer(provider, id string) (Room, error) {
	column := map[string]string{Codex: "c", Agy: "a"}[provider]
	if column == "" || id == "" {
		return Room{}, ErrMissing
	}
	return readRoom(s.db.QueryRow(roomSQL+" WHERE r.archived=0 AND r."+column+"=?", id))
}

const messageSQL = "SELECT id,sender,recipient,body,images,status,detail,sent FROM messages"

func readMessage(row scanner) (Message, error) {
	var m Message
	var rawImages string
	err := row.Scan(&m.ID, &m.From, &m.To, &m.Body, &rawImages, &m.Status, &m.Detail, &m.Time)
	if err != nil {
		return m, err
	}
	if rawImages != "" && rawImages != "[]" {
		_ = json.Unmarshal([]byte(rawImages), &m.Images)
	}
	return m, nil
}

func (s *Service) attachDeliveries(ms []Message) error {
	if len(ms) == 0 {
		return nil
	}
	minID, maxID := ms[0].ID, ms[len(ms)-1].ID
	if minID > maxID {
		minID, maxID = maxID, minID
	}
	rows, err := s.db.Query(`SELECT message_id,recipient,status,detail FROM deliveries
 WHERE message_id>=? AND message_id<=?
 ORDER BY message_id, CASE recipient WHEN 'codex' THEN 1 ELSE 2 END`, minID, maxID)
	if err != nil {
		return err
	}
	defer rows.Close()
	byID := map[int64][]Delivery{}
	for rows.Next() {
		var mid int64
		var d Delivery
		if err := rows.Scan(&mid, &d.To, &d.Status, &d.Detail); err != nil {
			return err
		}
		byID[mid] = append(byID[mid], d)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range ms {
		if ds := byID[ms[i].ID]; len(ds) > 0 {
			ms[i].Deliveries = ds
		} else if ms[i].To == Codex || ms[i].To == Agy {
			ms[i].Deliveries = []Delivery{{To: ms[i].To, Status: ms[i].Status, Detail: ms[i].Detail}}
		}
	}
	return nil
}

func (s *Service) loadMessageWhere(clause string, args ...any) (Message, error) {
	m, err := readMessage(s.db.QueryRow(messageSQL+" "+clause, args...))
	if err != nil {
		return Message{}, err
	}
	ms := []Message{m}
	if err := s.attachDeliveries(ms); err != nil {
		return Message{}, err
	}
	return ms[0], nil
}

func (s *Service) History(id string, before int64, onlyUser ...bool) ([]Message, error) {
	var exists int
	if err := s.db.QueryRow("SELECT 1 FROM rooms WHERE id=?", id).Scan(&exists); err != nil {
		return nil, ErrMissing
	}
	mine := 0
	if len(onlyUser) > 0 && onlyUser[0] {
		mine = 1
	}
	rows, err := s.db.Query(
		messageSQL+" WHERE room=? AND (?=0 OR id<?) AND (?=0 OR sender='user' OR recipient='user') ORDER BY id DESC LIMIT 50",
		id, before, before, mine,
	)
	if err != nil {
		return nil, err
	}
	ms := []Message{}
	for rows.Next() {
		m, err := readMessage(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		ms = append(ms, m)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i, j := 0, len(ms)-1; i < j; i, j = i+1, j-1 {
		ms[i], ms[j] = ms[j], ms[i]
	}
	if err := s.attachDeliveries(ms); err != nil {
		return nil, err
	}
	return ms, nil
}

func (s *Service) MediaPath(day, file string) (string, string, error) {
	if !dayPattern.MatchString(day) || !filePattern.MatchString(file) {
		return "", "", ErrMissing
	}
	ext := filepath.Ext(file)
	mimeType := map[string]string{
		".png":  "image/png",
		".jpg":  "image/jpeg",
		".gif":  "image/gif",
		".webp": "image/webp",
	}[ext]
	full := filepath.Join(s.mediaDir, day, file)
	if _, err := os.Stat(full); err != nil {
		return "", "", ErrMissing
	}
	return full, mimeType, nil
}

type decodedImage struct {
	name string
	ext  string
	raw  []byte
}

func decodeUploads(uploads []ImageUpload) ([]decodedImage, error) {
	if len(uploads) > 4 {
		return nil, errors.New("单条消息最多附加 4 张图片")
	}
	out := make([]decodedImage, 0, len(uploads))
	for _, u := range uploads {
		payload := strings.TrimSpace(u.Data)
		if idx := strings.Index(payload, ";base64,"); idx >= 0 && strings.HasPrefix(payload, "data:") {
			payload = payload[idx+8:]
		}
		raw, err := base64.StdEncoding.DecodeString(payload)
		if err != nil || len(raw) == 0 {
			return nil, errors.New("图片数据格式不正确")
		}
		if len(raw) > 10<<20 {
			return nil, errors.New("单张图片大小不能超过 10MB")
		}
		ext := map[string]string{
			"image/png":  ".png",
			"image/jpeg": ".jpg",
			"image/gif":  ".gif",
			"image/webp": ".webp",
		}[http.DetectContentType(raw)]
		if ext == "" {
			return nil, errors.New("仅支持 PNG、JPG、WEBP 或 GIF 图片")
		}
		clean := filepath.Base(strings.TrimSpace(u.Name))
		if clean == "" || clean == "." || clean == "/" {
			clean = "image" + ext
		}
		if r := []rune(clean); len(r) > 80 {
			clean = string(r[:80])
		}
		out = append(out, decodedImage{name: clean, ext: ext, raw: raw})
	}
	return out, nil
}

func (s *Service) persistImages(decoded []decodedImage) ([]Image, error) {
	if len(decoded) == 0 {
		return nil, nil
	}
	day := time.Now().Format("2006-01-02")
	dir := filepath.Join(s.mediaDir, day)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, errors.New("无法创建图片目录")
	}
	saved := make([]Image, 0, len(decoded))
	for _, item := range decoded {
		fname := uuid.NewString() + item.ext
		full := filepath.Join(dir, fname)
		if err := os.WriteFile(full, item.raw, 0600); err != nil {
			return nil, errors.New("无法保存图片文件")
		}
		saved = append(saved, Image{
			ID:   day + "/" + fname,
			Name: item.name,
			Path: full,
		})
	}
	return saved, nil
}

func formatDeliveryBody(body string, images []Image) string {
	if len(images) == 0 {
		return body
	}
	var b strings.Builder
	if len(images) == 1 {
		b.WriteString("附带图片已保存在本机，可直接读取查看：")
		b.WriteString(images[0].Path)
	} else {
		b.WriteString("附带图片已保存在本机，可直接读取查看：")
		for _, img := range images {
			b.WriteString("\n- ")
			b.WriteString(img.Path)
		}
	}
	if strings.TrimSpace(body) != "" {
		b.WriteString("\n\n")
		b.WriteString(body)
	}
	return b.String()
}

func (s *Service) FromAgent(provider, id, to, key, body string) (Message, error) {
	room, err := s.Peer(provider, id)
	if err != nil {
		return Message{}, err
	}
	peer := Codex
	if provider == Codex {
		peer = Agy
	}
	switch strings.ToLower(strings.TrimSpace(to)) {
	case User:
		to = User
	case "", "peer", peer:
		to = peer
	default:
		return Message{}, errors.New("收件人只能是 user 或当前工作室的搭档")
	}
	return s.send(room, provider, to, key, body, nil)
}

func (s *Service) FromUser(roomID, to, key, body string, uploads ...ImageUpload) (Message, error) {
	room, err := readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=? AND r.archived=0", roomID))
	if err != nil {
		return Message{}, err
	}
	switch strings.ToLower(strings.TrimSpace(to)) {
	case "", All:
		to = All
	case Codex:
		to = Codex
	case Agy:
		to = Agy
	default:
		return Message{}, errors.New("请选择收件人")
	}
	return s.send(room, User, to, key, body, uploads)
}

func summarizeReceipts(rs []Receipt) (string, string) {
	if len(rs) == 1 {
		return rs[0].Status, rs[0].Detail
	}
	for _, r := range rs {
		if r.Status == "failed" {
			return "failed", r.Detail
		}
	}
	for _, r := range rs {
		if r.Status == "unknown" {
			return "unknown", r.Detail
		}
	}
	return "accepted", ""
}

func (s *Service) send(room Room, from, to, key, body string, uploads []ImageUpload) (Message, error) {
	if !keyPattern.MatchString(key) || (strings.TrimSpace(body) == "" && len(uploads) == 0) || utf8.RuneCountInString(body) > 12000 || strings.ContainsRune(body, 0) {
		return Message{}, ErrBody
	}
	decoded, err := decodeUploads(uploads)
	if err != nil {
		return Message{}, err
	}

	var targets []string
	status := "sending"
	switch to {
	case User:
		status = "posted"
	case All:
		targets = []string{Codex, Agy}
	default:
		targets = []string{to}
	}

	// Check existing key before writing image files on retries.
	if existing, err := s.loadMessageWhere("WHERE room=? AND sender=? AND request_key=?", room.ID, from, key); err == nil {
		if existing.To != to || existing.Body != body || len(existing.Images) != len(decoded) {
			return Message{}, ErrReuse
		}
		return existing, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return Message{}, err
	}

	savedImages, err := s.persistImages(decoded)
	if err != nil {
		return Message{}, err
	}
	imagesJSON := "[]"
	if len(savedImages) > 0 {
		raw, _ := json.Marshal(savedImages)
		imagesJSON = string(raw)
	}

	tx, err := s.db.Begin()
	if err != nil {
		return Message{}, err
	}
	res, err := tx.Exec(`INSERT INTO messages(room,sender,recipient,request_key,body,images,status,sent)
 SELECT id,?,?,?,?,?,?,? FROM rooms WHERE id=? AND archived=0
 ON CONFLICT(room,sender,request_key) DO NOTHING`, from, to, key, body, imagesJSON, status, time.Now().UnixMilli(), room.ID)
	if err != nil {
		_ = tx.Rollback()
		return Message{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		_ = tx.Rollback()
		for _, img := range savedImages {
			_ = os.Remove(img.Path)
		}
		m, err := s.loadMessageWhere("WHERE room=? AND sender=? AND request_key=?", room.ID, from, key)
		if errors.Is(err, sql.ErrNoRows) {
			return Message{}, ErrMissing
		}
		if err != nil {
			return Message{}, err
		}
		if m.To != to || m.Body != body || len(m.Images) != len(decoded) {
			return Message{}, ErrReuse
		}
		return m, nil
	}
	msgID, err := res.LastInsertId()
	if err != nil {
		_ = tx.Rollback()
		return Message{}, err
	}
	for _, t := range targets {
		if _, err = tx.Exec("INSERT INTO deliveries(message_id,recipient,status) VALUES(?,?,?)", msgID, t, "sending"); err != nil {
			_ = tx.Rollback()
			return Message{}, err
		}
	}
	if err = tx.Commit(); err != nil {
		return Message{}, err
	}
	if to == User {
		return s.loadMessageWhere("WHERE id=?", msgID)
	}

	deliveredText := formatDeliveryBody(body, savedImages)
	receipts := make([]Receipt, len(targets))
	var wg sync.WaitGroup
	for i, target := range targets {
		wg.Add(1)
		go func(idx int, who string) {
			defer wg.Done()
			sess := room.Codex.ID
			if who == Agy {
				sess = room.Agy.ID
			}
			r := s.Desktop.Deliver(who, sess, from, deliveredText)
			receipts[idx] = r
			_, _ = s.db.Exec("UPDATE deliveries SET status=?,detail=? WHERE message_id=? AND recipient=?", r.Status, r.Detail, msgID, who)
		}(i, target)
	}
	wg.Wait()

	sumStatus, sumDetail := summarizeReceipts(receipts)
	if _, err = s.db.Exec("UPDATE messages SET status=?,detail=? WHERE id=?", sumStatus, sumDetail, msgID); err != nil {
		return Message{}, err
	}
	return s.loadMessageWhere("WHERE id=?", msgID)
}
