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
	Codex    = "codex"
	Agy      = "antigravity"
	User     = "user"
	All      = "all"
	initHint = "请用 studiowire 工具通信。"
)

type Session struct {
	ID        string `json:"id"`
	ProjectID string `json:"project_id,omitempty"`
	Project   string `json:"project"`
	Path      string `json:"path"`
	Title     string `json:"title"`
}

type Project struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Path     string    `json:"path"`
	Sessions []Session `json:"sessions"`
}

type Catalog struct {
	Codex         []Session         `json:"codex"`
	Agy           []Session         `json:"antigravity"`
	CodexProjects []Project         `json:"codex_projects"`
	AgyProjects   []Project         `json:"antigravity_projects"`
	Errors        map[string]string `json:"errors"`
}

type MemberSpec struct {
	SessionID string `json:"session_id,omitempty"`
	ProjectID string `json:"project_id,omitempty"`
}

func (m MemberSpec) Empty() bool {
	return strings.TrimSpace(m.SessionID) == "" && strings.TrimSpace(m.ProjectID) == ""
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
	CreateSession(provider, projectID, path string) (Session, error)
	Deliver(to, id, from, body string) Receipt
	Ready() bool
}

type Service struct {
	db       *sql.DB
	mediaDir string
	Desktop  Desktop
}

var (
	ErrConflict    = errors.New("会话已被占用，或工作室成员不可变更")
	ErrNotArchived = errors.New("请先归档工作室后再删除")
	ErrMissing     = errors.New("当前会话未加入活动工作室")
	ErrBody        = errors.New("请提供 1 至 12000 字的消息（或图片）和有效的请求 ID")
	ErrReuse       = errors.New("同一个请求 ID 已用于其他消息")
	keyPattern     = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)
	dayPattern     = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	filePattern    = regexp.MustCompile(`^[a-f0-9-]{36}\.(png|jpg|gif|webp)$`)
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
 DROP INDEX IF EXISTS active_codex;
 DROP INDEX IF EXISTS active_agy;
 CREATE UNIQUE INDEX IF NOT EXISTS active_codex ON rooms(c) WHERE archived=0 AND c<>'';
 CREATE UNIQUE INDEX IF NOT EXISTS active_agy ON rooms(a) WHERE archived=0 AND a<>'';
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
	_, _ = db.Exec("ALTER TABLE rooms ADD COLUMN created INTEGER NOT NULL DEFAULT 0")
	_, _ = db.Exec("ALTER TABLE messages ADD COLUMN images TEXT NOT NULL DEFAULT '[]'")
	absBase, err := filepath.Abs(filepath.Dir(path))
	if err != nil {
		absBase = filepath.Dir(path)
	}
	return &Service{db: db, mediaDir: filepath.Join(absBase, "media"), Desktop: d}, nil
}

func (s *Service) Close() error { return s.db.Close() }

func lookupSession(sessions []Session, projects []Project, id string) (Session, error) {
	if id == "" {
		return Session{}, errors.New("请选择列表中的有效会话")
	}
	for _, sess := range sessions {
		if sess.ID == id {
			return sess, nil
		}
	}
	for _, p := range projects {
		for _, sess := range p.Sessions {
			if sess.ID == id {
				return sess, nil
			}
		}
	}
	return Session{}, errors.New("请选择列表中的有效会话")
}

func lookupProject(projects []Project, id string) (Project, error) {
	if id == "" {
		return Project{}, errors.New("请选择有效的项目")
	}
	for _, p := range projects {
		if p.ID == id && p.Path != "" {
			return p, nil
		}
	}
	return Project{}, errors.New("请选择列表中带有效目录的项目")
}

func (s *Service) isSessionTaken(side, sessionID string) bool {
	if sessionID == "" {
		return false
	}
	col := "c"
	if side == Agy {
		col = "a"
	}
	var one int
	return s.db.QueryRow("SELECT 1 FROM rooms WHERE archived=0 AND "+col+"=?", sessionID).Scan(&one) == nil
}

func (s *Service) resolveSpec(side string, spec MemberSpec, catalog Catalog) (Session, bool, error) {
	spec.SessionID = strings.TrimSpace(spec.SessionID)
	spec.ProjectID = strings.TrimSpace(spec.ProjectID)
	if spec.SessionID != "" && spec.ProjectID != "" {
		return Session{}, false, errors.New("同一侧不能同时选择已有会话和新建会话")
	}
	if spec.Empty() {
		return Session{}, false, nil
	}
	if side == Codex && spec.ProjectID != "" {
		return Session{}, false, errors.New("Codex 仅支持选择已有会话")
	}
	if errMsg := catalog.Errors[side]; errMsg != "" {
		return Session{}, false, errors.New(errMsg)
	}
	sessions, projects := catalog.Codex, catalog.CodexProjects
	if side == Agy {
		sessions, projects = catalog.Agy, catalog.AgyProjects
	}
	if spec.SessionID != "" {
		sess, err := lookupSession(sessions, projects, spec.SessionID)
		if err != nil {
			return Session{}, false, err
		}
		if s.isSessionTaken(side, sess.ID) {
			return Session{}, false, ErrConflict
		}
		return sess, false, nil
	}
	proj, err := lookupProject(projects, spec.ProjectID)
	if err != nil {
		return Session{}, false, err
	}
	created, err := s.Desktop.CreateSession(side, proj.ID, proj.Path)
	if err != nil {
		return Session{}, false, err
	}
	if strings.TrimSpace(created.ID) == "" {
		return Session{}, false, errors.New("未能获取新建会话 ID")
	}
	created.ProjectID = proj.ID
	if created.Project == "" {
		created.Project = proj.Name
	}
	if created.Path == "" {
		created.Path = proj.Path
	}
	if strings.TrimSpace(created.Title) == "" {
		created.Title = "未命名对话"
	}
	return created, true, nil
}

func (s *Service) Create(name, c, a string) (Room, error) {
	return s.CreateRoom(name, MemberSpec{SessionID: c}, MemberSpec{SessionID: a}, "")
}

func (s *Service) CreateRoom(name string, cSpec, aSpec MemberSpec, initialPrompt string) (Room, error) {
	if cSpec.Empty() && aSpec.Empty() {
		return Room{}, errors.New("请至少选择或新建一个会话")
	}
	if utf8.RuneCountInString(initialPrompt) > 12000 || strings.ContainsRune(initialPrompt, 0) {
		return Room{}, errors.New("初始 Prompt 最长 12000 字")
	}
	catalog := s.Desktop.Sessions()
	// Pre-validate existing session conflicts before spawning a new session on the other side.
	if id := strings.TrimSpace(cSpec.SessionID); id != "" {
		if msg := catalog.Errors[Codex]; msg != "" {
			return Room{}, errors.New(msg)
		}
		if _, err := lookupSession(catalog.Codex, catalog.CodexProjects, id); err != nil {
			return Room{}, err
		}
		if s.isSessionTaken(Codex, id) {
			return Room{}, ErrConflict
		}
	}
	if id := strings.TrimSpace(aSpec.SessionID); id != "" {
		if msg := catalog.Errors[Agy]; msg != "" {
			return Room{}, errors.New(msg)
		}
		if _, err := lookupSession(catalog.Agy, catalog.AgyProjects, id); err != nil {
			return Room{}, err
		}
		if s.isSessionTaken(Agy, id) {
			return Room{}, ErrConflict
		}
	}

	cs, newC, err := s.resolveSpec(Codex, cSpec, catalog)
	if err != nil {
		return Room{}, err
	}
	as, newA, err := s.resolveSpec(Agy, aSpec, catalog)
	if err != nil {
		return Room{}, err
	}

	name = strings.TrimSpace(name)
	if name == "" {
		switch {
		case cs.ID != "" && as.ID != "":
			name = cs.Project
			if cs.Project != as.Project {
				name += " × " + as.Project
			}
		case cs.ID != "":
			name = cs.Project
		default:
			name = as.Project
		}
	}
	if utf8.RuneCountInString(name) > 100 {
		return Room{}, errors.New("工作室名称最长 100 字")
	}

	now := time.Now().UnixMilli()
	room := Room{ID: uuid.NewString(), Name: name, Codex: cs, Agy: as, LastTime: now}
	raw, _ := json.Marshal([2]Session{cs, as})
	res, err := s.db.Exec(
		"INSERT INTO rooms(id,name,c,a,snapshots,created) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING",
		room.ID, name, cs.ID, as.ID, string(raw), now,
	)
	if err != nil {
		return Room{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Room{}, ErrConflict
	}

	if newC || newA {
		initTo := All
		if newC && !newA {
			initTo = Codex
		} else if newA && !newC {
			initTo = Agy
		}
		_ = s.dispatchOnboarding(room, initTo, initialPrompt)
		if updated, err := readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=?", room.ID)); err == nil {
			room = updated
		}
	}
	return room, nil
}

func (s *Service) AddMember(roomID, side string, spec MemberSpec, initialPrompt string) (Room, error) {
	side = strings.ToLower(strings.TrimSpace(side))
	if side != Codex && side != Agy {
		return Room{}, errors.New("无效的成员类型")
	}
	if spec.Empty() {
		return Room{}, errors.New("请选择或新建一个会话")
	}
	if utf8.RuneCountInString(initialPrompt) > 12000 || strings.ContainsRune(initialPrompt, 0) {
		return Room{}, errors.New("初始 Prompt 最长 12000 字")
	}
	room, err := readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=? AND r.archived=0", roomID))
	if err != nil {
		return Room{}, err
	}
	if (side == Codex && room.Codex.ID != "") || (side == Agy && room.Agy.ID != "") {
		return Room{}, ErrConflict
	}

	catalog := s.Desktop.Sessions()
	sess, isNew, err := s.resolveSpec(side, spec, catalog)
	if err != nil {
		return Room{}, err
	}

	pair := [2]Session{room.Codex, room.Agy}
	col := "c"
	if side == Codex {
		pair[0] = sess
	} else {
		pair[1] = sess
		col = "a"
	}
	raw, _ := json.Marshal(pair)
	res, err := s.db.Exec(
		"UPDATE rooms SET "+col+"=?, snapshots=?, revision=revision+1 WHERE id=? AND archived=0 AND "+col+"=''",
		sess.ID, string(raw), room.ID,
	)
	if err != nil {
		return Room{}, ErrConflict
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Room{}, ErrConflict
	}
	room.Codex, room.Agy = pair[0], pair[1]
	if isNew {
		_ = s.dispatchOnboarding(room, side, initialPrompt)
	}
	return readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=?", room.ID))
}

func (s *Service) dispatchOnboarding(room Room, to, initialPrompt string) error {
	clean := strings.TrimSpace(initialPrompt)
	displayBody := initHint
	wirePrefix := ""
	if clean != "" {
		displayBody = clean
		wirePrefix = initHint + "\n\n"
	}
	_, err := s.sendWithPrefix(room, User, to, "init-"+uuid.NewString(), displayBody, wirePrefix, nil)
	return err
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

func freshTitle(current, latest string) (string, bool) {
	latest = strings.TrimSpace(latest)
	if latest == "" || latest == current {
		return current, false
	}
	if latest == "未命名对话" && current != "" {
		return current, false
	}
	return latest, true
}

func (s *Service) Rooms() ([]Room, error) {
	rows, err := s.db.Query(roomSQL + " ORDER BY r.archived ASC, last_time DESC, r.rowid DESC")
	if err != nil {
		return nil, err
	}
	rooms := []Room{}
	hasActive := false
	for rows.Next() {
		r, err := readRoom(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		if !r.Archived {
			hasActive = true
		}
		rooms = append(rooms, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if hasActive && s.Desktop != nil {
		catalog := s.Desktop.Sessions()
		cTitles := make(map[string]string, len(catalog.Codex))
		for _, sess := range catalog.Codex {
			cTitles[sess.ID] = sess.Title
		}
		aTitles := make(map[string]string, len(catalog.Agy))
		for _, sess := range catalog.Agy {
			aTitles[sess.ID] = sess.Title
		}
		for i := range rooms {
			if rooms[i].Archived {
				continue
			}
			dirty := false
			if id := rooms[i].Codex.ID; id != "" {
				if next, ok := freshTitle(rooms[i].Codex.Title, cTitles[id]); ok {
					rooms[i].Codex.Title = next
					dirty = true
				}
			}
			if id := rooms[i].Agy.ID; id != "" {
				if next, ok := freshTitle(rooms[i].Agy.Title, aTitles[id]); ok {
					rooms[i].Agy.Title = next
					dirty = true
				}
			}
			if dirty {
				raw, _ := json.Marshal([2]Session{rooms[i].Codex, rooms[i].Agy})
				_, _ = s.db.Exec("UPDATE rooms SET snapshots=? WHERE id=?", string(raw), rooms[i].ID)
			}
		}
	}
	return rooms, nil
}

func (s *Service) Rename(id, name string) (Room, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Room{}, errors.New("工作室名称不能为空")
	}
	if utf8.RuneCountInString(name) > 100 || strings.ContainsRune(name, 0) {
		return Room{}, errors.New("工作室名称最长 100 字")
	}
	res, err := s.db.Exec("UPDATE rooms SET name=? WHERE id=?", name, id)
	if err != nil {
		return Room{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Room{}, ErrMissing
	}
	return readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=?", id))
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

func (s *Service) Delete(id string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var archived int
	if err := tx.QueryRow("SELECT archived FROM rooms WHERE id=?", id).Scan(&archived); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrMissing
		}
		return err
	}
	if archived == 0 {
		return ErrNotArchived
	}

	rows, err := tx.Query("SELECT images FROM messages WHERE room=? AND images<>'' AND images<>'[]'", id)
	if err != nil {
		return err
	}
	var mediaIDs []string
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			rows.Close()
			return err
		}
		var imgs []Image
		if json.Unmarshal([]byte(raw), &imgs) == nil {
			for _, img := range imgs {
				if img.ID != "" {
					mediaIDs = append(mediaIDs, img.ID)
				}
			}
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	if _, err := tx.Exec("DELETE FROM messages WHERE room=?", id); err != nil {
		return err
	}
	res, err := tx.Exec("DELETE FROM rooms WHERE id=? AND archived=1", id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotArchived
	}
	if err := tx.Commit(); err != nil {
		return err
	}

	for _, mid := range mediaIDs {
		day, file, ok := strings.Cut(mid, "/")
		if ok && dayPattern.MatchString(day) && filePattern.MatchString(file) {
			_ = os.Remove(filepath.Join(s.mediaDir, day, file))
		}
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
	peerID := room.Codex.ID
	if provider == Codex {
		peer = Agy
		peerID = room.Agy.ID
	}
	switch strings.ToLower(strings.TrimSpace(to)) {
	case User:
		to = User
	case "", "peer", peer:
		if peerID == "" {
			return Message{}, errors.New("当前工作室尚未添加搭档会话，仅支持向 user 发信")
		}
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
		switch {
		case room.Codex.ID != "" && room.Agy.ID != "":
			to = All
		case room.Codex.ID != "":
			to = Codex
		case room.Agy.ID != "":
			to = Agy
		default:
			return Message{}, errors.New("工作室暂无可用成员")
		}
	case Codex:
		if room.Codex.ID == "" {
			return Message{}, errors.New("工作室尚未添加 Codex 会话")
		}
		to = Codex
	case Agy:
		if room.Agy.ID == "" {
			return Message{}, errors.New("工作室尚未添加 Antigravity 会话")
		}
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
	return s.sendWithPrefix(room, from, to, key, body, "", uploads)
}

func (s *Service) sendWithPrefix(room Room, from, to, key, body, wirePrefix string, uploads []ImageUpload) (Message, error) {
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
		if room.Codex.ID != "" {
			targets = append(targets, Codex)
		}
		if room.Agy.ID != "" {
			targets = append(targets, Agy)
		}
	default:
		targets = []string{to}
	}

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

	deliveredText := formatDeliveryBody(wirePrefix+body, savedImages)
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
