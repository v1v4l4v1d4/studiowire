package desktop

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type Local struct {
	Home, CodexHome, CodexBin, Inbox, DshSocket string
	scanMu                                      sync.Mutex
	generation                                  atomic.Uint64
	cachedGeneration                            uint64
	validUntil                                  time.Time
	cached                                      studio.Catalog
}

func New(home, codexHome, bin string) *Local {
	return NewWithDsh(home, codexHome, bin, filepath.Join(home, ".local/share/studiowire/dsh.sock"))
}

func NewWithDsh(home, codexHome, bin, dshSocket string) *Local {
	return &Local{
		Home:      home,
		CodexHome: codexHome,
		CodexBin:  bin,
		Inbox:     filepath.Join(home, ".gemini/antigravity/sidecar_data/studiowire/data"),
		DshSocket: dshSocket,
	}
}

// Sessions shares a read-only snapshot across concurrent room polls. Localized
// catalogs clone their slices before changing them. Mutations invalidate even
// a scan already in progress without waiting for any desktop socket.
func (l *Local) Sessions() studio.Catalog {
	l.scanMu.Lock()
	defer l.scanMu.Unlock()
	gen := l.generation.Load()
	if gen != l.cachedGeneration || !time.Now().Before(l.validUntil) {
		l.cached = l.scanSessions()
		l.cachedGeneration = gen
		l.validUntil = time.Now().Add(time.Second)
	}
	return l.cached
}

func (l *Local) invalidateSessions() { l.generation.Add(1) }

func (l *Local) scanSessions() studio.Catalog {
	out := studio.Catalog{Agents: make([]studio.AgentCatalog, 0, len(studio.AgentTypes))}
	for _, at := range studio.AgentTypes {
		canCreate := at.CanCreate
		var sessions []studio.Session
		var projects []studio.Project
		var err error
		message := ""
		switch at.ID {
		case studio.Codex:
			sessions, projects, err = l.codex()
			if err == nil && CodexCreateReady(l.CodexHome) {
				for i := range projects {
					p := &projects[i]
					p.ExistingOnly = !valid(p.ID) || !projectDirectory(p.Path)
					canCreate = canCreate || !p.ExistingOnly
				}
			}
			message = "无法读取 Codex 会话索引，请确认客户端已启动和索引版本"
		case studio.Agy:
			sessions, projects, err = l.antigravity()
			message = "无法读取 Antigravity 会话索引，请确认客户端已启动和索引版本"
		case studio.Dsh:
			sessions, projects, err = l.dshCatalog()
			if err != nil {
				message = err.Error()
			}
		}
		if sessions == nil {
			sessions = []studio.Session{}
		}
		if projects == nil {
			projects = []studio.Project{}
		}
		entry := studio.AgentCatalog{
			ID:        at.ID,
			Label:     at.Name,
			CanCreate: canCreate,
			Available: err == nil,
			Sessions:  sessions,
			Projects:  projects,
		}
		if err != nil {
			entry.Error = message
		}
		out.Agents = append(out.Agents, entry)
	}
	return out
}

// Desktop apps can checkpoint and remove both WAL files on idle. Open a
// fresh read-only connection for each refresh, never create a missing index.
func index(path string) (*sql.DB, error) {
	if _, err := os.Stat(path); err != nil {
		return nil, err
	}
	uri := (&url.URL{Scheme: "file", Path: path}).String() + "?mode=ro&_pragma=busy_timeout(2000)"
	if _, err := os.Stat(path + "-wal"); os.IsNotExist(err) {
		uri += "&immutable=1"
	}
	return sql.Open("sqlite", uri)
}

func valid(id string) bool { u, err := uuid.Parse(id); return err == nil && id == u.String() }
func tidy(s string) string {
	r := []rune(strings.Join(strings.Fields(s), " "))
	if len(r) > 120 {
		return string(r[:120]) + "…"
	}
	if len(r) == 0 {
		return "未命名对话"
	}
	return string(r)
}

func cleanURIPath(raw string) string {
	if raw == "" {
		return ""
	}
	if u, err := url.Parse(raw); err == nil && u.Scheme == "file" {
		if u.Path != "" {
			return filepath.Clean(u.Path)
		}
	}
	return filepath.Clean(raw)
}

func pathUnder(child, root string) bool {
	if child == "" || root == "" {
		return false
	}
	c := filepath.Clean(child)
	r := filepath.Clean(root)
	return c == r || strings.HasPrefix(c, r+string(filepath.Separator))
}

type projectBucket struct {
	studio.Project
	roots []string
}

func matchBucketByPath(buckets []*projectBucket, path string) *projectBucket {
	if path == "" {
		return nil
	}
	var best *projectBucket
	bestLen := -1
	for _, b := range buckets {
		for _, root := range b.roots {
			if pathUnder(path, root) && len(root) > bestLen {
				best = b
				bestLen = len(root)
			}
		}
	}
	return best
}

func latestSQLite(dir, prefix string) string {
	paths, _ := filepath.Glob(filepath.Join(dir, prefix+"*.sqlite"))
	best := ""
	version := 0
	for _, p := range paths {
		n, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(filepath.Base(p), prefix), ".sqlite"))
		if err == nil && n > version {
			best = p
			version = n
		}
	}
	return best
}

func (l *Local) codex() ([]studio.Session, []studio.Project, error) {
	path := latestSQLite(l.CodexHome, "state_")
	if path == "" {
		return nil, nil, errors.New("missing state database")
	}
	db, err := index(path)
	if err != nil {
		return nil, nil, err
	}
	defer db.Close()

	var buckets []*projectBucket
	byID := map[string]*projectBucket{}
	if pRows, pErr := db.Query(`SELECT p.id, p.name, r.path
 FROM projects p JOIN project_roots r ON r.project_id=p.id
 WHERE r.path<>''
 ORDER BY p.position ASC, r.position ASC`); pErr == nil {
		for pRows.Next() {
			var id, name, root string
			if pRows.Scan(&id, &name, &root) != nil || id == "" || root == "" {
				continue
			}
			cleanRoot := filepath.Clean(root)
			b, exists := byID[id]
			if !exists {
				if strings.TrimSpace(name) == "" {
					name = projectName(cleanRoot)
				}
				b = &projectBucket{
					Project: studio.Project{ID: id, Name: name, Path: cleanRoot, Sessions: []studio.Session{}},
				}
				byID[id] = b
				buckets = append(buckets, b)
			}
			b.roots = append(b.roots, cleanRoot)
		}
		pRows.Close()
	}

	rolloutExpr := "''"
	if sqliteColumns(db, "threads")["rollout_path"] {
		rolloutExpr = "coalesce(t.rollout_path,'')"
	}
	rows, err := db.Query(`SELECT t.id, coalesce(t.project_id,''), coalesce(p.name,''), t.cwd,
 coalesce(nullif(t.name,''), nullif(substr(t.title,1,160),''), substr(t.preview,1,160), '')
 ,` + rolloutExpr + `
 FROM threads t LEFT JOIN projects p ON p.id=t.project_id
 WHERE t.archived=0 AND t.attached_thread_parent_id IS NULL
 AND t.source NOT LIKE '{"subagent%' AND t.source NOT IN ('exec','mcp')
 ORDER BY t.updated_at_ms DESC`)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	list := []studio.Session{}
	for rows.Next() {
		var s studio.Session
		var pid, rolloutPath string
		if err = rows.Scan(&s.ID, &pid, &s.Project, &s.Path, &s.Title, &rolloutPath); err != nil {
			return nil, nil, err
		}
		if !valid(s.ID) {
			continue
		}
		if s.Path != "" {
			s.Path = filepath.Clean(s.Path)
		}
		bucket := byID[pid]
		if bucket == nil {
			bucket = matchBucketByPath(buckets, s.Path)
		}
		if bucket != nil {
			s.ProjectID = bucket.ID
			s.Project = bucket.Name
		} else if s.Project == "" {
			s.Project = projectName(s.Path)
		}
		s.Title = tidy(s.Title)
		s.State = studio.StateIdle
		if rolloutPath != "" {
			s.State, s.StateDetail = codexRolloutState(rolloutPath)
		}
		if bucket == nil {
			key := "path:" + s.Path
			bucket = byID[key]
			if bucket == nil {
				bucket = &projectBucket{
					Project: studio.Project{ID: key, Name: s.Project, Path: s.Path, Sessions: []studio.Session{}},
				}
				byID[key] = bucket
				buckets = append(buckets, bucket)
			}
		}
		bucket.Sessions = append(bucket.Sessions, s)
		list = append(list, s)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}

	projects := make([]studio.Project, 0, len(buckets))
	for _, b := range buckets {
		projects = append(projects, b.Project)
	}
	return list, projects, nil
}

func projectName(path string) string {
	if path == "" || path == "." {
		return "未关联项目"
	}
	return filepath.Base(path)
}

func (l *Local) antigravity() ([]studio.Session, []studio.Project, error) {
	var buckets []*projectBucket
	byID := map[string]*projectBucket{}
	files, _ := filepath.Glob(filepath.Join(l.Home, ".gemini/config/projects/*.json"))
	for _, file := range files {
		data, err := os.ReadFile(file)
		if err != nil {
			continue
		}
		var cfg struct {
			ID               string `json:"id"`
			Name             string `json:"name"`
			ProjectResources struct {
				Resources []struct {
					GitFolder struct {
						FolderURI string `json:"folderUri"`
					} `json:"gitFolder"`
				} `json:"resources"`
			} `json:"projectResources"`
		}
		if json.Unmarshal(data, &cfg) != nil {
			continue
		}
		id := cfg.ID
		if id == "" {
			id = strings.TrimSuffix(filepath.Base(file), ".json")
		}
		if !valid(id) {
			continue
		}
		var roots []string
		for _, res := range cfg.ProjectResources.Resources {
			if p := cleanURIPath(res.GitFolder.FolderURI); p != "" && p != "." {
				roots = append(roots, p)
			}
		}
		// Only include registered user projects that have a workspace folder.
		if len(roots) == 0 {
			continue
		}
		name := strings.TrimSpace(cfg.Name)
		if name == "" {
			name = projectName(roots[0])
		}
		b := &projectBucket{
			Project: studio.Project{ID: id, Name: name, Path: roots[0], Sessions: []studio.Session{}},
			roots:   roots,
		}
		byID[id] = b
		buckets = append(buckets, b)
	}
	sort.Slice(buckets, func(i, j int) bool {
		return strings.ToLower(buckets[i].Name) < strings.ToLower(buckets[j].Name)
	})

	db, err := index(filepath.Join(l.Home, ".gemini/antigravity/conversation_summaries.db"))
	if err != nil {
		return nil, nil, err
	}
	defer db.Close()
	columns := sqliteColumns(db, "conversation_summaries")
	statusExpr, idleExpr := "''", "0"
	if columns["status"] {
		statusExpr = "coalesce(c.status,'')"
	}
	if columns["not_fully_idle"] {
		idleExpr = "coalesce(c.not_fully_idle,0)"
	}
	rows, err := db.Query(`SELECT conversation_id,title,workspace_uris,project_id,` + statusExpr + `,` + idleExpr + `
 FROM conversation_summaries c WHERE parent_conversation_id='' AND nesting_depth=0 AND killed=0
 AND c.conversation_id NOT IN (SELECT conversation_id FROM conversations_fts WHERE archived=1 AND conversation_id IS NOT NULL)
 ORDER BY last_modified_time DESC`)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	list := []studio.Session{}
	names := map[string]string{}
	// Track first-seen order from most-recent sessions so recently active projects sort first.
	recentRank := map[string]int{}
	for rows.Next() {
		var s studio.Session
		var raw, project, runStatus string
		var notFullyIdle int
		if err = rows.Scan(&s.ID, &s.Title, &raw, &project, &runStatus, &notFullyIdle); err != nil {
			return nil, nil, err
		}
		if !valid(s.ID) {
			continue
		}
		var uris []string
		if json.Unmarshal([]byte(raw), &uris) == nil && len(uris) > 0 {
			s.Path = cleanURIPath(uris[0])
		}
		bucket := byID[project]
		if bucket == nil {
			bucket = matchBucketByPath(buckets, s.Path)
		}
		if bucket != nil {
			s.ProjectID = bucket.ID
			s.Project = bucket.Name
			if _, seen := recentRank[bucket.ID]; !seen {
				recentRank[bucket.ID] = len(recentRank) + 1
			}
		} else if valid(project) || project == "outside-of-project" {
			if _, ok := names[project]; !ok {
				data, _ := os.ReadFile(filepath.Join(l.Home, ".gemini/config/projects", project+".json"))
				var cfg struct {
					Name string `json:"name"`
				}
				_ = json.Unmarshal(data, &cfg)
				names[project] = cfg.Name
			}
			s.Project = names[project]
		}
		if s.Project == "" {
			s.Project = projectName(s.Path)
		}
		s.Title = tidy(s.Title)
		switch {
		case !l.Ready():
			s.State, s.StateDetail = studio.StateError, "Antigravity 未就绪"
		case runStatus == "CASCADE_RUN_STATUS_RUNNING" || notFullyIdle != 0:
			s.State = studio.StateWorking
		case strings.Contains(runStatus, "ERROR") || strings.Contains(runStatus, "FAILED"):
			s.State, s.StateDetail = studio.StateError, "最近回合执行失败"
		default:
			s.State = studio.StateIdle
		}
		if bucket == nil {
			key := "path:" + s.Path
			bucket = byID[key]
			if bucket == nil {
				bucket = &projectBucket{
					Project: studio.Project{ID: key, Name: s.Project, Path: s.Path, Sessions: []studio.Session{}},
				}
				byID[key] = bucket
				buckets = append(buckets, bucket)
			}
		}
		bucket.Sessions = append(bucket.Sessions, s)
		list = append(list, s)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}

	sort.SliceStable(buckets, func(i, j int) bool {
		ri, rj := recentRank[buckets[i].ID], recentRank[buckets[j].ID]
		if ri > 0 && rj > 0 {
			return ri < rj
		}
		if ri > 0 {
			return true
		}
		if rj > 0 {
			return false
		}
		return false
	})

	projects := make([]studio.Project, 0, len(buckets))
	for _, b := range buckets {
		projects = append(projects, b.Project)
	}
	return list, projects, nil
}

// sqliteColumns lets catalog readers stay compatible with older or synthetic
// desktop indexes that do not yet expose runtime state columns.
func sqliteColumns(db *sql.DB, table string) map[string]bool {
	out := map[string]bool{}
	rows, err := db.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var cid, notNull, pk int
		var name, kind string
		var dflt sql.NullString
		if rows.Scan(&cid, &name, &kind, &notNull, &dflt, &pk) == nil {
			out[name] = true
		}
	}
	return out
}
