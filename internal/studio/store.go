package studio

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
	_ "modernc.org/sqlite"
)

const (
	Codex    = "codex"
	Agy      = "antigravity"
	Dsh      = "dsh"
	User     = "user"
	All      = "all"
	initHint = "请用 studiowire 工具通信。"

	StateIdle    = "idle"
	StateWorking = "working"
	StateError   = "error"
)

// AgentType describes one kind of agent conversation a studio can contain.
// The slice order is the display and delivery order everywhere.
type AgentType struct {
	ID        string
	Name      string
	CanCreate bool
}

var AgentTypes = []AgentType{
	{ID: Codex, Name: "Codex", CanCreate: false},
	{ID: Agy, Name: "Antigravity", CanCreate: true},
	{ID: Dsh, Name: "DSH", CanCreate: true},
}

func AgentTypeOf(id string) (AgentType, bool) {
	for _, a := range AgentTypes {
		if a.ID == id {
			return a, true
		}
	}
	return AgentType{}, false
}

func AgentName(id string) string {
	if a, ok := AgentTypeOf(id); ok {
		return a.Name
	}
	return id
}

func agentRank(id string) int {
	for i, a := range AgentTypes {
		if a.ID == id {
			return i
		}
	}
	return len(AgentTypes)
}

type Session struct {
	ID             string `json:"id"`
	ProjectID      string `json:"project_id,omitempty"`
	Project        string `json:"project"`
	Path           string `json:"path"`
	Title          string `json:"title"`
	State          string `json:"state,omitempty"`
	StateDetail    string `json:"state_detail,omitempty"`
	DeliveryError  bool   `json:"delivery_error,omitempty"`
	DeliveryDetail string `json:"delivery_detail,omitempty"`
}

type Project struct {
	ExistingOnly bool      `json:"existing_only,omitempty"`
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Path         string    `json:"path"`
	Sessions     []Session `json:"sessions"`
}

// AgentCatalog is the project/session tree and capabilities of one agent type.
type AgentCatalog struct {
	ID        string    `json:"id"`
	Label     string    `json:"label"`
	CanCreate bool      `json:"can_create"`
	Available bool      `json:"available"`
	Sessions  []Session `json:"sessions"`
	Projects  []Project `json:"projects"`
	Error     string    `json:"error,omitempty"`
}

// Catalog lists every registered agent type in AgentTypes order.
type Catalog struct {
	Agents []AgentCatalog `json:"agents"`
}

func (c Catalog) Find(id string) (AgentCatalog, bool) {
	for _, a := range c.Agents {
		if a.ID == id {
			return a, true
		}
	}
	return AgentCatalog{}, false
}

type MemberSpec struct {
	SessionID string `json:"session_id,omitempty"`
	ProjectID string `json:"project_id,omitempty"`
}

func (m MemberSpec) Empty() bool {
	return strings.TrimSpace(m.SessionID) == "" && strings.TrimSpace(m.ProjectID) == ""
}

// Members maps a provider ID to its single conversation in the studio.
type Members map[string]Session

type Room struct {
	Pins           []Pin    `json:"pins,omitempty"`
	Prompts        []Prompt `json:"prompts,omitempty"`
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Members        Members  `json:"members"`
	Archived       bool     `json:"archived"`
	Revision       int64    `json:"revision"`
	LastTime       int64    `json:"last_time"`
	LastIncomingID int64    `json:"last_incoming_id"`
	LastSeenID     int64    `json:"last_seen_id"`
}

type Delivery struct {
	To     string `json:"to"`
	Status string `json:"status"`
	Detail string `json:"detail,omitempty"`
}

type ImageUpload struct {
	Name string `json:"name"`
	Data string `json:"data"`
	Raw  []byte `json:"-"`
}

type Image struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
	Kind string `json:"kind,omitempty"`
}

type Message struct {
	ID         int64      `json:"id"`
	From       string     `json:"from"`
	To         string     `json:"to"`
	Body       string     `json:"body"`
	Comments   []Comment  `json:"comments,omitempty"`
	Batch      []Comment  `json:"comment_batch,omitempty"`
	Images     []Image    `json:"images,omitempty"`
	Status     string     `json:"status"`
	Detail     string     `json:"detail,omitempty"`
	Deliveries []Delivery `json:"deliveries,omitempty"`
	Time       int64      `json:"time"`
}

type Receipt struct{ Status, Detail string }

// Desktop is the local agent gateway. Implementations expose every provider in
// Catalog.Agents and route create/deliver by provider ID.
type Desktop interface {
	Sessions() Catalog
	CreateSession(provider, projectID, path string) (Session, error)
	Deliver(to, id, from, body string) Receipt
	Ready() bool
}

// WithLanguage shares the database and desktop, but scopes generated text to one request.
func (s Service) WithLanguage(lang i18n.Language) *Service {
	s.lang = lang
	return &s
}

type Service struct {
	lang                i18n.Language
	db                  *sql.DB
	mediaDir            string
	thumbMu             *sync.Mutex
	artifactReads       *artifactReadGate
	previews            *previewRegistry
	ArtifactReadTimeout time.Duration
	ArtifactReadFile    func(string) ([]byte, error)
	Home                string
	Desktop             Desktop
}

var (
	ErrConflict    = errors.New("会话已被占用，或工作室成员不可变更")
	ErrNotArchived = errors.New("请先归档工作室后再删除")
	ErrMissing     = errors.New("当前会话未加入活动工作室")
	ErrForbidden   = errors.New("系统权限不足，无法读取该文件")
	ErrBody        = errors.New("请提供 1 至 12000 字的消息（或图片）和有效的请求 ID")
	ErrReuse       = errors.New("同一个请求 ID 已用于其他消息")
	keyPattern     = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)
	dayPattern     = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	filePattern    = regexp.MustCompile(`^[a-f0-9-]{36}\.[a-z0-9]{1,12}$`)
)

const schemaSQL = `
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
  last_seen_id INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, session_id TEXT NOT NULL, snapshot TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (room_id, provider)
);
CREATE UNIQUE INDEX IF NOT EXISTS active_member ON room_members(provider, session_id) WHERE active=1;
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
UPDATE messages SET status='unknown', detail='服务在发送期间退出，请先核对收件会话' WHERE status='sending';
`

// legacyRoom is the old fixed two-member (Codex + Antigravity) room shape.
type legacyRoom struct {
	id, name, c, a, snapshots string
	archived                  int
	revision, created         int64
}

// migrateLegacy converts pre-abstraction rooms (c/a/snapshots columns) into
// rooms plus room_members without losing existing rooms or message history.
func migrateLegacy(db *sql.DB) error {
	rows, err := db.Query("PRAGMA table_info(rooms)")
	if err != nil {
		return err
	}
	legacy := false
	for rows.Next() {
		var cid, notnull, pk int
		var name, ctype string
		var dflt any
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			rows.Close()
			return err
		}
		if name == "c" {
			legacy = true
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil || !legacy {
		return err
	}
	if _, err := db.Exec("PRAGMA foreign_keys=OFF"); err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	old := []legacyRoom{}
	rows, err = tx.Query("SELECT id,name,c,a,snapshots,archived,revision,created FROM rooms")
	if err != nil {
		return err
	}
	for rows.Next() {
		var r legacyRoom
		var archived int
		if err := rows.Scan(&r.id, &r.name, &r.c, &r.a, &r.snapshots, &archived, &r.revision, &r.created); err != nil {
			rows.Close()
			return err
		}
		r.archived = archived
		old = append(old, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	// Old triggers on messages reference rooms; drop them before replacing the
	// table. Open's schemaSQL recreates the current triggers afterwards.
	if _, err := tx.Exec(`DROP INDEX IF EXISTS active_codex;
 DROP INDEX IF EXISTS active_agy;
 DROP TRIGGER IF EXISTS added;
 DROP TRIGGER IF EXISTS changed;
 DROP TRIGGER IF EXISTS delivery_added;
 DROP TRIGGER IF EXISTS delivery_changed;
 DROP TABLE IF EXISTS rooms_v2;
 DROP TABLE IF EXISTS room_members`); err != nil {
		return err
	}
	if _, err := tx.Exec(`CREATE TABLE rooms_v2 (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE room_members (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, session_id TEXT NOT NULL, snapshot TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (room_id, provider)
)`); err != nil {
		return err
	}
	insertMember := func(roomID, provider, sessionID string, sess Session, active int) error {
		raw := snapshotSession(sess)
		_, err := tx.Exec("INSERT INTO room_members(room_id,provider,session_id,snapshot,active) VALUES(?,?,?,?,?)", roomID, provider, sessionID, string(raw), active)
		return err
	}
	for _, r := range old {
		if _, err := tx.Exec("INSERT INTO rooms_v2(id,name,archived,revision,created) VALUES(?,?,?,?,?)", r.id, r.name, r.archived, r.revision, r.created); err != nil {
			return err
		}
		var pair [2]Session
		_ = json.Unmarshal([]byte(r.snapshots), &pair)
		if pair[0].ID == "" && r.c != "" {
			pair[0].ID = r.c
		}
		if pair[1].ID == "" && r.a != "" {
			pair[1].ID = r.a
		}
		active := 1
		if r.archived != 0 {
			active = 0
		}
		if pair[0].ID != "" {
			if err := insertMember(r.id, Codex, pair[0].ID, pair[0], active); err != nil {
				return err
			}
		}
		if pair[1].ID != "" {
			if err := insertMember(r.id, Agy, pair[1].ID, pair[1], active); err != nil {
				return err
			}
		}
	}
	if _, err := tx.Exec("DROP TABLE rooms; ALTER TABLE rooms_v2 RENAME TO rooms"); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	_, err = db.Exec("PRAGMA foreign_keys=ON")
	return err
}

func Open(path string, d Desktop) (*Service, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA busy_timeout=5000"); err != nil {
		db.Close()
		return nil, err
	}
	if err := migrateLegacy(db); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.Exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;"); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.Exec(schemaSQL + commentSchema + pinSchema); err != nil {
		db.Close()
		return nil, err
	}
	if err := migrateSeen(db); err != nil {
		db.Close()
		return nil, err
	}
	_, _ = db.Exec("ALTER TABLE messages ADD COLUMN images TEXT NOT NULL DEFAULT '[]'")
	_, _ = db.Exec("ALTER TABLE comments ADD COLUMN target_path TEXT NOT NULL DEFAULT ''")
	_, _ = db.Exec("ALTER TABLE comments ADD COLUMN target_kind TEXT NOT NULL DEFAULT ''")
	_, _ = db.Exec("ALTER TABLE comments ADD COLUMN target_meta TEXT NOT NULL DEFAULT ''")
	absBase, err := filepath.Abs(filepath.Dir(path))
	if err != nil {
		absBase = filepath.Dir(path)
	}
	home, _ := os.UserHomeDir()
	return &Service{
		db:            db,
		mediaDir:      filepath.Join(absBase, "media"),
		thumbMu:       new(sync.Mutex),
		artifactReads: newArtifactReadGate(),
		previews:      newPreviewRegistry(),
		Home:          home,
		Desktop:       d,
	}, nil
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
		if p.ID == id && p.Path != "" && !p.ExistingOnly {
			return p, nil
		}
	}
	return Project{}, errors.New("请选择列表中带有效目录的项目")
}

func (s *Service) isSessionTaken(provider, sessionID string) bool {
	if sessionID == "" {
		return false
	}
	var one int
	return s.db.QueryRow("SELECT 1 FROM room_members WHERE active=1 AND provider=? AND session_id=?", provider, sessionID).Scan(&one) == nil
}

func normalizeSpecs(specs map[string]MemberSpec) (map[string]MemberSpec, error) {
	out := map[string]MemberSpec{}
	for raw, spec := range specs {
		provider := strings.ToLower(strings.TrimSpace(raw))
		if _, ok := AgentTypeOf(provider); !ok {
			return nil, errors.New("不支持的会话类型")
		}
		spec.SessionID = strings.TrimSpace(spec.SessionID)
		spec.ProjectID = strings.TrimSpace(spec.ProjectID)
		if spec.SessionID != "" && spec.ProjectID != "" {
			return nil, errors.New("同一侧不能同时选择已有会话和新建会话")
		}
		if spec.Empty() {
			continue
		}
		out[provider] = spec
	}
	return out, nil
}

// validateSpec checks one spec without creating a conversation.
func (s *Service) validateSpec(provider string, spec MemberSpec, catalog Catalog) error {
	ac, ok := catalog.Find(provider)
	if !ok {
		return errors.New("不支持的会话类型")
	}
	spec.SessionID = strings.TrimSpace(spec.SessionID)
	spec.ProjectID = strings.TrimSpace(spec.ProjectID)
	if spec.SessionID != "" && spec.ProjectID != "" {
		return errors.New("同一侧不能同时选择已有会话和新建会话")
	}
	if ac.Error != "" {
		return errors.New(ac.Error)
	}
	if spec.ProjectID != "" {
		if !ac.CanCreate {
			return errors.New(AgentName(provider) + " 仅支持选择已有会话")
		}
		if _, err := lookupProject(ac.Projects, spec.ProjectID); err != nil {
			return err
		}
		return nil
	}
	sess, err := lookupSession(ac.Sessions, ac.Projects, spec.SessionID)
	if err != nil {
		return err
	}
	if s.isSessionTaken(provider, sess.ID) {
		return ErrConflict
	}
	return nil
}

func (s *Service) resolveSpec(provider string, spec MemberSpec, catalog Catalog) (Session, bool, error) {
	spec.SessionID = strings.TrimSpace(spec.SessionID)
	spec.ProjectID = strings.TrimSpace(spec.ProjectID)
	if spec.Empty() {
		return Session{}, false, nil
	}
	if err := s.validateSpec(provider, spec, catalog); err != nil {
		return Session{}, false, err
	}
	ac, _ := catalog.Find(provider)
	if spec.SessionID != "" {
		sess, err := lookupSession(ac.Sessions, ac.Projects, spec.SessionID)
		return sess, false, err
	}
	proj, err := lookupProject(ac.Projects, spec.ProjectID)
	if err != nil {
		return Session{}, false, err
	}
	created, err := s.Desktop.CreateSession(provider, proj.ID, proj.Path)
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

func defaultRoomName(members Members, lang i18n.Language) string {
	names := []string{}
	for _, at := range AgentTypes {
		sess, ok := members[at.ID]
		if !ok || sess.Project == "" {
			continue
		}
		project := sess.Project
		if project == "未关联项目" {
			project = lang.Text(project)
		}
		seen := false
		for _, n := range names {
			if n == project {
				seen = true
				break
			}
		}
		if !seen {
			names = append(names, project)
		}
	}
	if len(names) == 0 {
		return lang.Text("未命名工作室")
	}
	return strings.Join(names, " × ")
}

func validRoomName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if utf8.RuneCountInString(name) > 100 || strings.ContainsRune(name, 0) {
		return "", errors.New("工作室名称最长 100 字")
	}
	return name, nil
}

func validPrompt(prompt string) error {
	if utf8.RuneCountInString(prompt) > 12000 || strings.ContainsRune(prompt, 0) {
		return errors.New("初始 Prompt 最长 12000 字")
	}
	return nil
}

// Create creates a two-sided room; it is kept for older callers and tests.
func (s *Service) Create(name, c, a string) (Room, error) {
	specs := map[string]MemberSpec{}
	if strings.TrimSpace(c) != "" {
		specs[Codex] = MemberSpec{SessionID: c}
	}
	if strings.TrimSpace(a) != "" {
		specs[Agy] = MemberSpec{SessionID: a}
	}
	return s.CreateRoom(name, specs, "")
}

func (s *Service) CreateRoom(name string, specs map[string]MemberSpec, initialPrompt string) (Room, error) {
	normalized, err := normalizeSpecs(specs)
	if err != nil {
		return Room{}, err
	}
	if len(normalized) == 0 {
		return Room{}, errors.New("请至少选择或新建一个会话")
	}
	if err := validPrompt(initialPrompt); err != nil {
		return Room{}, err
	}
	catalog := s.Desktop.Sessions()
	// Validate every requested member before creating anything.
	for _, at := range AgentTypes {
		if spec, ok := normalized[at.ID]; ok {
			if err := s.validateSpec(at.ID, spec, catalog); err != nil {
				return Room{}, err
			}
		}
	}
	members := Members{}
	newMembers := []string{}
	for _, at := range AgentTypes {
		spec, ok := normalized[at.ID]
		if !ok {
			continue
		}
		sess, isNew, err := s.resolveSpec(at.ID, spec, catalog)
		if err != nil {
			return Room{}, err
		}
		members[at.ID] = sess
		if isNew {
			newMembers = append(newMembers, at.ID)
		}
	}
	name, err = validRoomName(name)
	if err != nil {
		return Room{}, err
	}
	if name == "" {
		name = defaultRoomName(members, s.lang)
	}
	now := time.Now().UnixMilli()
	room := Room{ID: uuid.NewString(), Name: name, Members: members, LastTime: now}
	tx, err := s.db.Begin()
	if err != nil {
		return Room{}, err
	}
	if _, err = tx.Exec("INSERT INTO rooms(id,name,created) VALUES(?,?,?)", room.ID, name, now); err != nil {
		_ = tx.Rollback()
		return Room{}, err
	}
	for _, at := range AgentTypes {
		sess, ok := members[at.ID]
		if !ok {
			continue
		}
		raw := snapshotSession(sess)
		if _, err = tx.Exec("INSERT INTO room_members(room_id,provider,session_id,snapshot,active) VALUES(?,?,?,?,1)", room.ID, at.ID, sess.ID, string(raw)); err != nil {
			_ = tx.Rollback()
			if strings.Contains(strings.ToLower(err.Error()), "unique") {
				return Room{}, ErrConflict
			}
			return Room{}, err
		}
	}
	if err = tx.Commit(); err != nil {
		return Room{}, err
	}
	if len(newMembers) > 0 {
		_ = s.dispatchOnboarding(room, newMembers, initialPrompt)
	}
	return s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=?", room.ID))
}

func (s *Service) AddMember(roomID, side string, spec MemberSpec, initialPrompt string) (Room, error) {
	return s.UpdateMembers(roomID, map[string]MemberSpec{side: spec}, initialPrompt)
}

type memberChange struct {
	provider string
	remove   bool
	spec     MemberSpec
	session  Session
	isNew    bool
}

// UpdateMembers applies a partial map of member changes: an omitted provider
// stays as it is, an empty spec removes its conversation, and a session or
// project spec adds or replaces it. New sessions are only created after every
// change validates, and initialPrompt is delivered only to newly created ones.
func (s *Service) UpdateMembers(roomID string, changes map[string]MemberSpec, initialPrompt string) (Room, error) {
	if err := validPrompt(initialPrompt); err != nil {
		return Room{}, err
	}
	normalized := map[string]MemberSpec{}
	for raw, spec := range changes {
		provider := strings.ToLower(strings.TrimSpace(raw))
		if _, ok := AgentTypeOf(provider); !ok {
			return Room{}, errors.New("无效的成员类型")
		}
		spec.SessionID = strings.TrimSpace(spec.SessionID)
		spec.ProjectID = strings.TrimSpace(spec.ProjectID)
		if spec.SessionID != "" && spec.ProjectID != "" {
			return Room{}, errors.New("同一侧不能同时选择已有会话和新建会话")
		}
		normalized[provider] = spec
	}
	room, err := s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=? AND r.archived=0", roomID))
	if err != nil {
		return Room{}, err
	}
	catalog := s.Desktop.Sessions()
	ops := []*memberChange{}
	for _, at := range AgentTypes {
		spec, changed := normalized[at.ID]
		if !changed {
			continue
		}
		current, has := room.Members[at.ID]
		if spec.Empty() {
			if has {
				ops = append(ops, &memberChange{provider: at.ID, remove: true})
			}
			continue
		}
		if has && spec.ProjectID == "" && spec.SessionID == current.ID {
			continue
		}
		if err := s.validateSpec(at.ID, spec, catalog); err != nil {
			return Room{}, err
		}
		ops = append(ops, &memberChange{provider: at.ID, spec: spec})
	}
	if len(ops) == 0 {
		return room, nil
	}
	remaining := len(room.Members)
	for _, op := range ops {
		if op.remove {
			remaining--
		} else if _, has := room.Members[op.provider]; !has {
			remaining++
		}
	}
	if remaining == 0 {
		return Room{}, errors.New("工作室至少保留一个 Agent 会话")
	}
	for _, op := range ops {
		if op.remove {
			continue
		}
		sess, isNew, err := s.resolveSpec(op.provider, op.spec, catalog)
		if err != nil {
			return Room{}, err
		}
		op.session, op.isNew = sess, isNew
	}
	tx, err := s.db.Begin()
	if err != nil {
		return Room{}, err
	}
	dirty := false
	for _, op := range ops {
		if op.remove {
			res, e := tx.Exec("DELETE FROM room_members WHERE room_id=? AND provider=?", room.ID, op.provider)
			if e != nil {
				_ = tx.Rollback()
				return Room{}, e
			}
			if n, _ := res.RowsAffected(); n > 0 {
				dirty = true
			}
			continue
		}
		raw := snapshotSession(op.session)
		res, e := tx.Exec("UPDATE room_members SET session_id=?,snapshot=?,active=1 WHERE room_id=? AND provider=?", op.session.ID, string(raw), room.ID, op.provider)
		if e != nil {
			_ = tx.Rollback()
			if strings.Contains(strings.ToLower(e.Error()), "unique") {
				return Room{}, ErrConflict
			}
			return Room{}, e
		}
		if n, _ := res.RowsAffected(); n == 0 {
			if _, e = tx.Exec("INSERT INTO room_members(room_id,provider,session_id,snapshot,active) VALUES(?,?,?,?,1)", room.ID, op.provider, op.session.ID, string(raw)); e != nil {
				_ = tx.Rollback()
				if strings.Contains(strings.ToLower(e.Error()), "unique") {
					return Room{}, ErrConflict
				}
				return Room{}, e
			}
		}
		dirty = true
	}
	if dirty {
		if _, err = tx.Exec("UPDATE rooms SET revision=revision+1 WHERE id=?", room.ID); err != nil {
			_ = tx.Rollback()
			return Room{}, err
		}
	}
	if err = tx.Commit(); err != nil {
		return Room{}, err
	}
	newMembers := []string{}
	for _, op := range ops {
		// The in-memory room still holds the membership from before this
		// transaction. Dispatch only to the sessions we just committed.
		if op.remove {
			delete(room.Members, op.provider)
			continue
		}
		room.Members[op.provider] = op.session
		if op.isNew {
			newMembers = append(newMembers, op.provider)
		}
	}
	if len(newMembers) > 0 {
		_ = s.dispatchOnboarding(room, newMembers, initialPrompt)
	}
	return s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=?", room.ID))
}

func (s *Service) dispatchOnboarding(room Room, targets []string, initialPrompt string) error {
	clean := strings.TrimSpace(initialPrompt)
	hint := s.lang.Text(initHint)
	displayBody := hint
	wirePrefix := ""
	if clean != "" {
		displayBody = clean
		wirePrefix = hint + "\n\n"
	}
	for _, target := range targets {
		if _, err := s.dispatch(room, User, target, []string{target}, "init-"+uuid.NewString(), displayBody, wirePrefix, true, nil); err != nil {
			return err
		}
	}
	return nil
}

const roomSQL = `SELECT r.id,r.name,r.archived,r.revision,
 COALESCE((SELECT MAX(m.sent) FROM messages m WHERE m.room=r.id), r.created) AS last_time,
 COALESCE((SELECT MAX(m.id) FROM messages m WHERE m.room=r.id AND m.sender<>'user'), 0) AS last_incoming_id, r.last_seen_id
 FROM rooms r`

type scanner interface{ Scan(...any) error }

func scanRoomBase(r scanner) (Room, error) {
	var room Room
	err := r.Scan(&room.ID, &room.Name, &room.Archived, &room.Revision, &room.LastTime, &room.LastIncomingID, &room.LastSeenID)
	if errors.Is(err, sql.ErrNoRows) {
		return Room{}, ErrMissing
	}
	room.Members = Members{}
	return room, err
}

func (s *Service) attachMembers(room *Room) error {
	room.Members = Members{}
	rows, err := s.db.Query("SELECT provider,session_id,snapshot FROM room_members WHERE room_id=?", room.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var provider, sessionID, raw string
		if err := rows.Scan(&provider, &sessionID, &raw); err != nil {
			return err
		}
		var sess Session
		if err := json.Unmarshal([]byte(raw), &sess); err != nil {
			sess = Session{ID: sessionID}
		}
		if sess.ID == "" {
			sess.ID = sessionID
		}
		room.Members[provider] = sess
	}
	return rows.Err()
}

func (s *Service) readRoom(r scanner) (Room, error) {
	room, err := scanRoomBase(r)
	if err != nil {
		return Room{}, err
	}
	if err := s.attachMembers(&room); err != nil {
		return Room{}, err
	}
	if err := s.attachPins(map[string]*Room{room.ID: &room}, room.ID); err != nil {
		return Room{}, err
	}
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

// member snapshots are durable metadata only; runtime states are always live.
func snapshotSession(sess Session) []byte {
	sess.State, sess.StateDetail = "", ""
	sess.DeliveryError, sess.DeliveryDetail = false, ""
	raw, _ := json.Marshal(sess)
	return raw
}

func (s *Service) Rooms() ([]Room, error) {
	rows, err := s.db.Query(roomSQL + " ORDER BY r.archived ASC, last_time DESC, r.rowid DESC")
	if err != nil {
		return nil, err
	}
	rooms := []Room{}
	hasActive := false
	for rows.Next() {
		r, err := scanRoomBase(rows)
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
	byID := make(map[string]*Room, len(rooms))
	for i := range rooms {
		if err := s.attachMembers(&rooms[i]); err != nil {
			return nil, err
		}
		byID[rooms[i].ID] = &rooms[i]
	}
	if err := s.attachPins(byID, ""); err != nil {
		return nil, err
	}
	if hasActive && s.Desktop != nil {
		catalog := s.Desktop.Sessions()
		type liveSession struct {
			title, state, detail string
		}
		live := map[string]map[string]liveSession{}
		agents := map[string]AgentCatalog{}
		for _, ac := range catalog.Agents {
			m := make(map[string]liveSession, len(ac.Sessions))
			for _, sess := range ac.Sessions {
				m[sess.ID] = liveSession{title: sess.Title, state: sess.State, detail: sess.StateDetail}
			}
			for _, p := range ac.Projects {
				for _, sess := range p.Sessions {
					m[sess.ID] = liveSession{title: sess.Title, state: sess.State, detail: sess.StateDetail}
				}
			}
			live[ac.ID] = m
			agents[ac.ID] = ac
		}
		for i := range rooms {
			if rooms[i].Archived {
				for provider, sess := range rooms[i].Members {
					sess.State, sess.StateDetail = "", ""
					rooms[i].Members[provider] = sess
				}
				continue
			}
			for provider, sess := range rooms[i].Members {
				info := live[provider][sess.ID]
				if next, ok := freshTitle(sess.Title, info.title); ok {
					sess.Title = next
					_, _ = s.db.Exec("UPDATE room_members SET snapshot=? WHERE room_id=? AND provider=?", string(snapshotSession(sess)), rooms[i].ID, provider)
				}
				ac := agents[provider]
				state, detail := info.state, info.detail
				if state == "" && ac.Available {
					state = StateIdle
				}
				if !ac.Available {
					state = StateError
					detail = ac.Error
				}
				if provider == Agy && !s.Desktop.Ready() {
					state = StateError
					detail = "Antigravity 未就绪"
				}
				sess.State, sess.StateDetail, sess.DeliveryDetail = s.roomDeliveryStatus(rooms[i].ID, provider, state, detail)
				sess.DeliveryError = sess.DeliveryDetail != ""
				rooms[i].Members[provider] = sess
			}
		}
	} else {
		for i := range rooms {
			if !rooms[i].Archived {
				continue
			}
			for provider, sess := range rooms[i].Members {
				sess.State, sess.StateDetail = "", ""
				rooms[i].Members[provider] = sess
			}
		}
	}
	s.attachPrompts(rooms)
	return rooms, nil
}

func (s *Service) Rename(id, name string) (Room, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Room{}, errors.New("工作室名称不能为空")
	}
	if _, err := validRoomName(name); err != nil {
		return Room{}, err
	}
	res, err := s.db.Exec("UPDATE rooms SET name=? WHERE id=?", name, id)
	if err != nil {
		return Room{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Room{}, ErrMissing
	}
	return s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=?", id))
}

func (s *Service) Archive(id string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`UPDATE rooms SET archived=1 WHERE id=? AND archived=0
 AND NOT EXISTS(SELECT 1 FROM messages WHERE room=? AND status='sending')
 AND NOT EXISTS(SELECT 1 FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE m.room=? AND d.status='sending')`, id, id, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrConflict
	}
	if _, err := tx.Exec("UPDATE room_members SET active=0 WHERE room_id=?", id); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.RevokeRoomPreviews(id)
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
	if _, err := tx.Exec("DELETE FROM room_members WHERE room_id=?", id); err != nil {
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
	s.RevokeRoomPreviews(id)

	s.thumbMu.Lock()
	defer s.thumbMu.Unlock()
	for _, mid := range mediaIDs {
		day, file, ok := strings.Cut(mid, "/")
		if ok && dayPattern.MatchString(day) && filePattern.MatchString(file) {
			_ = os.Remove(filepath.Join(s.mediaDir, day, file))
			_ = os.Remove(s.thumbPath(day, file))
		}
	}
	return nil
}

func (s *Service) Peer(provider, id string) (Room, error) {
	if _, ok := AgentTypeOf(provider); !ok || id == "" {
		return Room{}, ErrMissing
	}
	var roomID string
	err := s.db.QueryRow(`SELECT m.room_id FROM room_members m JOIN rooms r ON r.id=m.room_id
 WHERE m.active=1 AND m.provider=? AND m.session_id=? AND r.archived=0`, provider, id).Scan(&roomID)
	if err != nil {
		return Room{}, ErrMissing
	}
	return s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=? AND r.archived=0", roomID))
}

const messageSQL = "SELECT id,sender,recipient,body,images,status,detail,sent,COALESCE((SELECT snapshot FROM comment_batches WHERE message_id=messages.id),'') FROM messages"

func readMessage(row scanner) (Message, error) {
	var m Message
	var rawImages, batch string
	err := row.Scan(&m.ID, &m.From, &m.To, &m.Body, &rawImages, &m.Status, &m.Detail, &m.Time, &batch)
	if err != nil {
		return m, err
	}
	if batch != "" {
		if err = json.Unmarshal([]byte(batch), &m.Batch); err != nil {
			return m, err
		}
	}
	if rawImages != "" && rawImages != "[]" {
		_ = json.Unmarshal([]byte(rawImages), &m.Images)
		for i := range m.Images {
			if m.Images[i].Kind == "" {
				m.Images[i].Kind = AttachmentKindForName(m.Images[i].ID, m.Images[i].Name)
			}
		}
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
 ORDER BY message_id`, minID, maxID)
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
			sort.SliceStable(ds, func(a, b int) bool { return agentRank(ds[a].To) < agentRank(ds[b].To) })
			ms[i].Deliveries = ds
		} else if _, ok := AgentTypeOf(ms[i].To); ok {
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
	if err := s.attachComments(ms); err != nil {
		return nil, err
	}
	return ms, nil
}

func (s *Service) MediaPath(day, file string) (string, string, error) {
	if !dayPattern.MatchString(day) || !filePattern.MatchString(file) {
		return "", "", ErrMissing
	}
	mimeType, ok := mediaMIMEType(filepath.Ext(file))
	if !ok {
		return "", "", ErrMissing
	}
	full := filepath.Join(s.mediaDir, day, file)
	if _, err := os.Stat(full); err != nil {
		return "", "", ErrMissing
	}
	return full, mimeType, nil
}

func (s *Service) persistImages(decoded []decodedAttachment) ([]Image, error) {
	if len(decoded) == 0 {
		return nil, nil
	}
	day := time.Now().Format("2006-01-02")
	dir := filepath.Join(s.mediaDir, day)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, errors.New("无法创建附件目录")
	}
	saved := make([]Image, 0, len(decoded))
	for _, item := range decoded {
		fname := uuid.NewString() + item.ext
		full := filepath.Join(dir, fname)
		if err := os.WriteFile(full, item.raw, 0600); err != nil {
			return nil, errors.New("无法保存附件文件")
		}
		saved = append(saved, Image{
			ID:   day + "/" + fname,
			Name: item.name,
			Path: full,
			Kind: item.kind,
		})
	}
	return saved, nil
}

func formatDeliveryItem(img Image) string {
	if img.Kind == "" || img.Kind == AttachmentImage {
		return img.Path
	}
	name := strings.TrimSpace(img.Name)
	if name == "" || name == filepath.Base(img.Path) {
		return img.Path
	}
	return img.Path + " (" + name + ")"
}

func (s *Service) formatDeliveryBody(body string, images []Image) string {
	if len(images) == 0 {
		return body
	}
	imgCount, vidCount, audCount, docCount := 0, 0, 0, 0
	for _, item := range images {
		switch item.Kind {
		case "", AttachmentImage:
			imgCount++
		case AttachmentVideo:
			vidCount++
		case AttachmentAudio:
			audCount++
		default:
			docCount++
		}
	}
	header := "附带附件已保存在本机，可直接读取查看："
	switch {
	case imgCount == len(images):
		header = "附带图片已保存在本机，可直接读取查看："
	case vidCount == len(images):
		header = "附带视频已保存在本机，可直接读取查看："
	case audCount == len(images):
		header = "附带音频已保存在本机，可直接读取查看："
	case docCount == len(images):
		header = "附带文档已保存在本机，可直接读取查看："
	}
	var b strings.Builder
	b.WriteString(s.lang.Text(header))
	if len(images) == 1 {
		b.WriteString(formatDeliveryItem(images[0]))
	} else {
		for _, img := range images {
			b.WriteString("\n- ")
			b.WriteString(formatDeliveryItem(img))
		}
	}
	if strings.TrimSpace(body) != "" {
		b.WriteString("\n\n")
		b.WriteString(body)
	}
	return b.String()
}

func (s *Service) presentAgents(room Room, exclude string) []string {
	out := []string{}
	for _, at := range AgentTypes {
		if at.ID != exclude && room.Members[at.ID].ID != "" {
			out = append(out, at.ID)
		}
	}
	return out
}

func (s *Service) FromAgent(provider, id, to, key, body string) (Message, error) {
	return s.FromAgentWithImages(provider, id, to, key, body, nil)
}

func (s *Service) readAgentImages(room Room, provider string, paths []string) ([]ImageUpload, error) {
	if len(paths) == 0 {
		return nil, nil
	}
	if len(paths) > MaxImagesPerMessage {
		return nil, fmt.Errorf("单条消息最多附加 %d 张图片", MaxImagesPerMessage)
	}
	uploads := make([]ImageUpload, 0, len(paths))
	for _, raw := range paths {
		full, info, err := s.resolveArtifactPath(room, raw, provider)
		if err != nil {
			return nil, err
		}
		if info.Size() > MaxImageBytes {
			return nil, errors.New("单张图片大小不能超过 10MB")
		}
		data, err := s.readArtifactFile(full)
		if err != nil {
			return nil, err
		}
		if len(data) > MaxImageBytes {
			return nil, errors.New("单张图片大小不能超过 10MB")
		}
		uploads = append(uploads, ImageUpload{Name: filepath.Base(full), Raw: data})
	}
	return uploads, nil
}

func (s *Service) FromAgentWithImages(provider, id, to, key, body string, imagePaths []string) (Message, error) {
	room, err := s.Peer(provider, id)
	if err != nil {
		return Message{}, err
	}
	uploads, err := s.readAgentImages(room, provider, imagePaths)
	if err != nil {
		return Message{}, err
	}
	others := s.presentAgents(room, provider)
	target := strings.ToLower(strings.TrimSpace(to))
	switch target {
	case User:
		return s.send(room, provider, User, []string{User}, key, body, uploads)
	case "", "peer", "all":
		if len(others) == 0 {
			return Message{}, errors.New("当前工作室尚未添加其他 Agent 会话，仅支持向 user 发信")
		}
		label := All
		if len(others) == 1 {
			label = others[0]
		}
		return s.send(room, provider, label, others, key, body, uploads)
	default:
		if target == provider {
			return Message{}, errors.New("不能给自己发信")
		}
		if _, ok := AgentTypeOf(target); !ok || room.Members[target].ID == "" {
			return Message{}, errors.New("收件人只能是 user 或当前工作室的其他 Agent")
		}
		return s.send(room, provider, target, []string{target}, key, body, uploads)
	}
}

func (s *Service) FromUser(roomID, to, key, body string, uploads ...ImageUpload) (Message, error) {
	return s.FromUserWithComments(roomID, to, key, body, uploads, nil)
}

func (s *Service) FromUserWithComments(roomID, to, key, body string, uploads []ImageUpload, ids []int64) (Message, error) {
	room, err := s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=? AND r.archived=0", roomID))
	if err != nil {
		return Message{}, err
	}
	present := s.presentAgents(room, "")
	if len(present) == 0 {
		return Message{}, errors.New("工作室暂无可用成员")
	}
	target := strings.ToLower(strings.TrimSpace(to))
	switch target {
	case "", All:
		if len(present) == 1 {
			return s.send(room, User, present[0], []string{present[0]}, key, body, uploads, ids...)
		}
		return s.send(room, User, All, present, key, body, uploads, ids...)
	default:
		if _, ok := AgentTypeOf(target); !ok {
			return Message{}, errors.New("请选择收件人")
		}
		if room.Members[target].ID == "" {
			return Message{}, errors.New("工作室尚未添加 " + AgentName(target) + " 会话")
		}
		return s.send(room, User, target, []string{target}, key, body, uploads, ids...)
	}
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

func (s *Service) send(room Room, from, to string, targets []string, key, body string, uploads []ImageUpload, ids ...int64) (Message, error) {
	return s.dispatch(room, from, to, targets, key, body, "", false, uploads, ids...)
}

func (s *Service) dispatch(room Room, from, to string, targets []string, key, body, wirePrefix string, initial bool, uploads []ImageUpload, ids ...int64) (Message, error) {
	if len(ids) > 100 {
		return Message{}, errors.New("单条消息最多附 100 条评论")
	}
	if !keyPattern.MatchString(key) || (strings.TrimSpace(body) == "" && len(uploads) == 0 && len(ids) == 0) || utf8.RuneCountInString(body) > 12000 || strings.ContainsRune(body, 0) {
		return Message{}, ErrBody
	}
	decoded, err := decodeUploads(uploads, from != User)
	if err != nil {
		return Message{}, err
	}

	status := "sending"
	if to == User {
		status = "posted"
		targets = nil
	}
	if to == All && len(targets) == 0 {
		targets = s.presentAgents(room, from)
	}

	if existing, err := s.loadMessageWhere("WHERE room=? AND sender=? AND request_key=?", room.ID, from, key); err == nil {
		if !sameBatch(existing.Batch, ids) || existing.To != to || existing.Body != body || len(existing.Images) != len(decoded) {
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
		if !sameBatch(m.Batch, ids) || m.To != to || m.Body != body || len(m.Images) != len(decoded) {
			return Message{}, ErrReuse
		}
		return m, nil
	}
	msgID, err := res.LastInsertId()
	if err != nil {
		_ = tx.Rollback()
		return Message{}, err
	}
	if from == User && !initial {
		if _, err = advanceSeen(tx, room.ID, 0); err != nil {
			_ = tx.Rollback()
			return Message{}, err
		}
	}
	attached, err := s.snapshotComments(tx, room.ID, msgID, ids, s.lang)
	if err != nil {
		_ = tx.Rollback()
		for _, img := range savedImages {
			_ = os.Remove(img.Path)
		}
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

	deliveredText := s.formatDeliveryBody(wirePrefix+body+attached, savedImages)
	receipts := make([]Receipt, len(targets))
	var wg sync.WaitGroup
	for i, target := range targets {
		wg.Add(1)
		go func(idx int, who string) {
			defer wg.Done()
			sess := room.Members[who].ID
			// A new thread may need a first turn on its owning desktop. Only
			// start it after membership and the initial message are committed.
			var r Receipt
			if starter, ok := s.Desktop.(interface {
				DeliverInitial(string, string, string) Receipt
			}); initial && ok {
				r = starter.DeliverInitial(who, sess, deliveredText)
			} else {
				r = s.Desktop.Deliver(who, sess, from, deliveredText)
			}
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
