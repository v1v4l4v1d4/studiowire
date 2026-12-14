package desktop

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type Local struct {
	Home, CodexHome, CodexBin, Inbox string
}

func New(home, codexHome, bin string) *Local {
	return &Local{home, codexHome, bin, filepath.Join(home, ".gemini/antigravity/sidecar_data/local-inbox/data")}
}

func (l *Local) Sessions() studio.Catalog {
	out := studio.Catalog{Errors: map[string]string{}}
	var err error
	if out.Codex, err = l.codex(); err != nil {
		out.Errors[studio.Codex] = "无法读取 Codex 会话索引，请确认客户端已启动和索引版本"
	}
	if out.Agy, err = l.antigravity(); err != nil {
		out.Errors[studio.Agy] = "无法读取 Antigravity 会话索引，请确认客户端已启动和索引版本"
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
func (l *Local) codex() ([]studio.Session, error) {
	paths, _ := filepath.Glob(filepath.Join(l.CodexHome, "state_*.sqlite"))
	path := ""
	version := 0
	for _, p := range paths {
		n, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(filepath.Base(p), "state_"), ".sqlite"))
		if err == nil && n > version {
			path = p
			version = n
		}
	}
	if path == "" {
		return nil, errors.New("missing state database")
	}
	db, err := index(path)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	rows, err := db.Query(`SELECT t.id,coalesce(p.name,''),t.cwd,coalesce(nullif(t.name,''),substr(t.title,1,160),'')
 FROM threads t LEFT JOIN projects p ON p.id=t.project_id
 WHERE t.archived=0 AND t.attached_thread_parent_id IS NULL
 AND t.source IN ('cli','vscode','{"custom":"atlas"}','{"custom":"chatgpt"}')
 AND (t.preview<>'' OR t.name<>'' OR t.has_user_event=1)
 ORDER BY t.updated_at_ms DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []studio.Session{}
	for rows.Next() {
		var s studio.Session
		if err = rows.Scan(&s.ID, &s.Project, &s.Path, &s.Title); err != nil {
			return nil, err
		}
		if !valid(s.ID) {
			continue
		}
		if s.Project == "" {
			s.Project = projectName(s.Path)
		}
		s.Title = tidy(s.Title)
		list = append(list, s)
	}
	return list, rows.Err()
}

func projectName(path string) string {
	if path == "" || path == "." {
		return "未关联项目"
	}
	return filepath.Base(path)
}

func (l *Local) antigravity() ([]studio.Session, error) {
	db, err := index(filepath.Join(l.Home, ".gemini/antigravity/conversation_summaries.db"))
	if err != nil {
		return nil, err
	}
	defer db.Close()
	rows, err := db.Query(`SELECT conversation_id,title,workspace_uris,project_id
 FROM conversation_summaries c WHERE parent_conversation_id='' AND nesting_depth=0 AND killed=0
 AND c.conversation_id NOT IN (SELECT conversation_id FROM conversations_fts WHERE archived=1 AND conversation_id IS NOT NULL)
 ORDER BY last_modified_time DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []studio.Session{}
	names := map[string]string{}
	for rows.Next() {
		var s studio.Session
		var raw, project string
		if err = rows.Scan(&s.ID, &s.Title, &raw, &project); err != nil {
			return nil, err
		}
		if !valid(s.ID) {
			continue
		}
		var uris []string
		if json.Unmarshal([]byte(raw), &uris) == nil && len(uris) > 0 {
			s.Path = uris[0]
			if u, e := url.Parse(uris[0]); e == nil && u.Scheme == "file" {
				s.Path = u.Path
			}
		}
		if valid(project) || project == "outside-of-project" {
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
		list = append(list, s)
	}
	return list, rows.Err()
}
