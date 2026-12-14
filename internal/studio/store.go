package studio

import (
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	_ "modernc.org/sqlite"
)

const (
	Codex = "codex"
	Agy   = "antigravity"
	User  = "user"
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
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Codex    Session `json:"codex"`
	Agy      Session `json:"antigravity"`
	Archived bool    `json:"archived"`
	Revision int64   `json:"revision"`
}

type Message struct {
	ID     int64  `json:"id"`
	From   string `json:"from"`
	To     string `json:"to"`
	Body   string `json:"body"`
	Status string `json:"status"`
	Detail string `json:"detail,omitempty"`
	Time   int64  `json:"time"`
}

type Receipt struct{ Status, Detail string }
type Desktop interface {
	Sessions() Catalog
	Deliver(to, id, from, body string) Receipt
	Ready() bool
}

type Service struct {
	db      *sql.DB
	Desktop Desktop
}

var (
	ErrConflict = errors.New("会话已被占用，或工作室仍有消息正在发送")
	ErrMissing  = errors.New("当前会话未加入活动工作室")
	ErrBody     = errors.New("请提供 1 至 12000 字的消息和有效的请求 ID")
	ErrReuse    = errors.New("同一个请求 ID 已用于其他消息")
	keyPattern  = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)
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
 CREATE TABLE IF NOT EXISTS web_sessions (
   digest BLOB PRIMARY KEY, expires INTEGER NOT NULL, remembered INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS rooms (
   id TEXT PRIMARY KEY, name TEXT NOT NULL, c TEXT NOT NULL, a TEXT NOT NULL,
   snapshots TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0
 );
 CREATE UNIQUE INDEX IF NOT EXISTS active_codex ON rooms(c) WHERE archived=0;
 CREATE UNIQUE INDEX IF NOT EXISTS active_agy ON rooms(a) WHERE archived=0;
 CREATE TABLE IF NOT EXISTS messages (
   id INTEGER PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id), sender TEXT NOT NULL,
   recipient TEXT NOT NULL, request_key TEXT NOT NULL, body TEXT NOT NULL,
   status TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', sent INTEGER NOT NULL,
   UNIQUE(room, sender, request_key)
 );
 CREATE INDEX IF NOT EXISTS history ON messages(room,id);
 CREATE TRIGGER IF NOT EXISTS added AFTER INSERT ON messages BEGIN
   UPDATE rooms SET revision=revision+1 WHERE id=NEW.room;
 END;
 CREATE TRIGGER IF NOT EXISTS changed AFTER UPDATE ON messages BEGIN
   UPDATE rooms SET revision=revision+1 WHERE id=NEW.room;
 END;
 UPDATE messages SET status='unknown', detail='服务在发送期间退出，请先核对收件会话' WHERE status='sending';`)
	if err != nil {
		db.Close()
		return nil, err
	}
	return &Service{db, d}, nil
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
	room := Room{ID: uuid.NewString(), Name: name, Codex: cs, Agy: as}
	raw, _ := json.Marshal([2]Session{cs, as})
	res, err := s.db.Exec("INSERT INTO rooms(id,name,c,a,snapshots) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING", room.ID, name, c, a, string(raw))
	if err != nil {
		return Room{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Room{}, ErrConflict
	}
	return room, nil
}

const roomSQL = "SELECT id,name,snapshots,archived,revision FROM rooms"

type scanner interface{ Scan(...any) error }

func readRoom(r scanner) (Room, error) {
	var room Room
	var raw string
	if err := r.Scan(&room.ID, &room.Name, &raw, &room.Archived, &room.Revision); err != nil {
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
	rows, err := s.db.Query(roomSQL + " ORDER BY archived,rowid DESC")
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
	res, err := s.db.Exec("UPDATE rooms SET archived=1 WHERE id=? AND archived=0 AND NOT EXISTS(SELECT 1 FROM messages WHERE room=? AND status='sending')", id, id)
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
	return readRoom(s.db.QueryRow(roomSQL+" WHERE archived=0 AND "+column+"=?", id))
}

const messageSQL = "SELECT id,sender,recipient,body,status,detail,sent FROM messages"

func readMessage(row scanner) (Message, error) {
	var m Message
	err := row.Scan(&m.ID, &m.From, &m.To, &m.Body, &m.Status, &m.Detail, &m.Time)
	return m, err
}

func (s *Service) History(id string, before int64) ([]Message, error) {
	var exists int
	if err := s.db.QueryRow("SELECT 1 FROM rooms WHERE id=?", id).Scan(&exists); err != nil {
		return nil, ErrMissing
	}
	rows, err := s.db.Query(messageSQL+" WHERE room=? AND (?=0 OR id<?) ORDER BY id DESC LIMIT 50", id, before, before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ms := []Message{}
	for rows.Next() {
		m, err := readMessage(rows)
		if err != nil {
			return nil, err
		}
		ms = append(ms, m)
	}
	for i, j := 0, len(ms)-1; i < j; i, j = i+1, j-1 {
		ms[i], ms[j] = ms[j], ms[i]
	}
	return ms, rows.Err()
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
	return s.send(room, provider, to, key, body)
}

func (s *Service) FromUser(roomID, to, key, body string) (Message, error) {
	room, err := readRoom(s.db.QueryRow(roomSQL+" WHERE id=? AND archived=0", roomID))
	if err != nil {
		return Message{}, err
	}
	if to != Codex && to != Agy {
		return Message{}, errors.New("请选择收件人")
	}
	return s.send(room, User, to, key, body)
}

func (s *Service) send(room Room, from, to, key, body string) (Message, error) {
	if !keyPattern.MatchString(key) || strings.TrimSpace(body) == "" || utf8.RuneCountInString(body) > 12000 || strings.ContainsRune(body, 0) {
		return Message{}, ErrBody
	}
	// The Web timeline is the user's inbox. Commit these messages in one step,
	// without handing them to either desktop client.
	status := "sending"
	if to == User {
		status = "posted"
	}
	// Reserve exactly once while both sessions still belong to this room.
	res, err := s.db.Exec(`INSERT INTO messages(room,sender,recipient,request_key,body,status,sent)
 SELECT id,?,?,?,?,?,? FROM rooms WHERE id=? AND archived=0
 ON CONFLICT(room,sender,request_key) DO NOTHING`, from, to, key, body, status, time.Now().UnixMilli(), room.ID)
	if err != nil {
		return Message{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		m, err := readMessage(s.db.QueryRow(messageSQL+" WHERE room=? AND sender=? AND request_key=?", room.ID, from, key))
		if errors.Is(err, sql.ErrNoRows) {
			return Message{}, ErrMissing
		}
		if err != nil {
			return Message{}, err
		}
		if m.To != to || m.Body != body {
			return Message{}, ErrReuse
		}
		return m, nil
	}
	msgID, err := res.LastInsertId()
	if err != nil {
		return Message{}, err
	}
	if to == User {
		return readMessage(s.db.QueryRow(messageSQL+" WHERE id=?", msgID))
	}
	target := room.Codex.ID
	if to == Agy {
		target = room.Agy.ID
	}
	receipt := s.Desktop.Deliver(to, target, from, body)
	if _, err = s.db.Exec("UPDATE messages SET status=?,detail=? WHERE id=?", receipt.Status, receipt.Detail, msgID); err != nil {
		return Message{}, err
	}
	return readMessage(s.db.QueryRow(messageSQL+" WHERE id=?", msgID))
}
