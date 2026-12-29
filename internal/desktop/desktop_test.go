package desktop

import (
	"database/sql"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func TestCatalog(t *testing.T) {
	home := t.TempDir()
	local := New(home, filepath.Join(home, "codex"), "")
	agent := func(c studio.Catalog, id string) studio.AgentCatalog {
		t.Helper()
		a, ok := c.Find(id)
		if !ok {
			t.Fatalf("missing agent %s", id)
		}
		return a
	}
	initial := local.Sessions()
	if len(initial.Agents) != 3 || agent(initial, studio.Codex).Error == "" || agent(initial, studio.Agy).Error == "" || agent(initial, studio.Dsh).Error == "" {
		t.Fatalf("missing indexes or DSH bridge should be reported: %+v", initial)
	}
	create := func(path, sqlText string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		db, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		if _, err = db.Exec(sqlText); err != nil {
			t.Fatal(err)
		}
	}
	create(filepath.Join(local.CodexHome, "state_5.sqlite"), `CREATE TABLE projects(id,name,position);
 INSERT INTO projects VALUES('p','Project name',0),('p-empty','Empty Codex Project',1);
 CREATE TABLE project_roots(project_id,position,path);
 INSERT INTO project_roots VALUES('p',0,'/a'),('p-empty',0,'/empty-codex');
 CREATE TABLE threads(id,project_id,cwd,name,title,archived,attached_thread_parent_id,source,preview,has_user_event,updated_at_ms);
 INSERT INTO threads VALUES
 ('00000000-0000-4000-8000-000000000001','p','/a','Chosen name','prompt',0,NULL,'vscode','preview',1,3),
 ('00000000-0000-4000-8000-000000000002',NULL,'/a/sub',NULL,'cli chat',0,NULL,'cli','preview',1,1),
 ('00000000-0000-4000-8000-000000000003',NULL,'/a',NULL,'archived',1,NULL,'vscode','preview',1,1),
 ('00000000-0000-4000-8000-000000000004',NULL,'/a',NULL,'exec',0,NULL,'exec','preview',1,1),
 ('00000000-0000-4000-8000-000000000005',NULL,'/a',NULL,'child',0,'parent','vscode','preview',1,1);`)
	create(filepath.Join(home, ".gemini/antigravity/conversation_summaries.db"), `CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,project_id,parent_conversation_id,nesting_depth,killed,last_modified_time);
 CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED,archived UNINDEXED,title);
 INSERT INTO conversation_summaries VALUES
 ('00000000-0000-4000-8000-000000000009','Agy','["file:///work/one%20folder"]','00000000-0000-4000-8000-000000000011','',0,0,20),
 ('00000000-0000-4000-8000-000000000008','child','[]','','parent',1,0,10),
 ('00000000-0000-4000-8000-000000000007','archived','[]','','',0,0,1);
 INSERT INTO conversations_fts VALUES('00000000-0000-4000-8000-000000000007',1,'old');`)
	dir := filepath.Join(home, ".gemini/config/projects")
	os.MkdirAll(dir, 0700)
	_ = os.WriteFile(filepath.Join(dir, "00000000-0000-4000-8000-000000000011.json"), []byte(`{"id":"00000000-0000-4000-8000-000000000011","name":"Shared","projectResources":{"resources":[{"gitFolder":{"folderUri":"file:///work/one%20folder"}}]}}`), 0600)
	_ = os.WriteFile(filepath.Join(dir, "00000000-0000-4000-8000-000000000012.json"), []byte(`{"id":"00000000-0000-4000-8000-000000000012","name":"EmptyAgy","projectResources":{"resources":[{"gitFolder":{"folderUri":"file:///work/empty"}}]}}`), 0600)
	// Internal sidecar pseudo-project without workspace folders must be excluded.
	_ = os.WriteFile(filepath.Join(dir, "00000000-0000-4000-8000-000000000013.json"), []byte(`{"id":"00000000-0000-4000-8000-000000000013","name":"swarm/swarm_board","projectResources":{},"sidecar":{"sidecarId":"swarm/swarm_board"}}`), 0600)
	local.invalidateSessions()
	c := local.Sessions()
	codex, agy, dsh := agent(c, studio.Codex), agent(c, studio.Agy), agent(c, studio.Dsh)
	if codex.Error != "" || !codex.Available || codex.CanCreate ||
		len(codex.Sessions) != 2 || codex.Sessions[0].Title != "Chosen name" || codex.Sessions[0].Project != "Project name" || codex.Sessions[1].Project != "Project name" ||
		len(codex.Projects) != 2 || len(codex.Projects[0].Sessions) != 2 || len(codex.Projects[1].Sessions) != 0 ||
		agy.Error != "" || !agy.Available || !agy.CanCreate ||
		len(agy.Sessions) != 1 || agy.Sessions[0].Path != "/work/one folder" || agy.Sessions[0].Project != "Shared" ||
		len(agy.Projects) != 2 || agy.Projects[0].Name != "Shared" || agy.Projects[1].Name != "EmptyAgy" ||
		dsh.Available || !dsh.CanCreate || len(dsh.Sessions) != 0 || len(dsh.Projects) != 0 {
		t.Fatalf("%+v", c)
	}
}

func TestQueue(t *testing.T) {
	dir := t.TempDir()
	l := New(dir, dir, filepath.Join(dir, "codex"))
	id := uuid.NewString()
	stub := func(src string) {
		if err := os.WriteFile(l.CodexBin, []byte("#!/bin/sh\n"+src), 0700); err != nil {
			t.Fatal(err)
		}
	}
	stub(`[ "$#" = 4 ] && [ "$1" = queue ] && [ "$2" = --thread ] || exit 1
 printf %s "$4" > payload
 echo "Queued message 00000000-0000-4000-8000-000000000007 for thread $3"`)
	for _, sender := range []string{"user", "antigravity", "dsh"} {
		body := "--test 'quoted'\n$HOME"
		receipt := l.Deliver("codex", id, sender, body)
		if receipt.Status != "queued" {
			t.Fatal(receipt)
		}
		got, _ := os.ReadFile(filepath.Join(dir, "payload"))
		name := map[string]string{"antigravity": "Antigravity", "dsh": "DSH", "user": "User"}[sender]
		want := "--message=message from [" + name + "] over **StudioWire** (reply via `studiowire send --to " + sender + " -- '<reply>'`; inspect studio via `studiowire peers`)\n\n" + body
		if string(got) != want {
			t.Fatalf("got:\n%s\nwant:\n%s", string(got), want)
		}
	}
	stub("echo Queued message " + id + " for thread " + uuid.NewString())
	if l.Deliver("codex", id, "user", "hi").Status != "unknown" {
		t.Fatal("accepted a mismatched queue id")
	}
	stub("exit 1")
	if l.Deliver("codex", id, "user", "hi").Status != "failed" {
		t.Fatal("ignored CLI failure")
	}
	if _, err := l.CreateSession("codex", uuid.NewString(), dir); err == nil {
		t.Fatal("Codex CreateSession must be rejected")
	}
	t.Setenv("PATH", dir)
	noCodex := New(dir, dir, "")
	_ = os.Remove(l.CodexBin)
	if r := noCodex.Deliver("codex", id, "user", "hi"); r.Status != "failed" {
		t.Fatalf("missing codex binary should fail gracefully: %+v", r)
	}
}

func TestInbox(t *testing.T) {
	dir := t.TempDir()
	l := New(dir, dir, "")
	id := uuid.NewString()
	if l.Deliver("antigravity", id, "user", "hi").Status != "failed" {
		t.Fatal("sidecar should be offline")
	}
	if err := os.MkdirAll(l.Inbox, 0700); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(l.Inbox, "alive"), nil, 0600)
	for _, from := range []string{"user", "codex"} {
		ch := make(chan string, 1)
		go func() {
			for range 100 {
				jobs, _ := filepath.Glob(filepath.Join(l.Inbox, "request-*", "ready"))
				if len(jobs) == 0 {
					time.Sleep(5 * time.Millisecond)
					continue
				}
				job := filepath.Dir(jobs[0])
				p := func(name string) string { return filepath.Join(job, name) }
				if os.Rename(jobs[0], p("claimed")) != nil {
					break
				}
				read := func(n string) string { raw, _ := os.ReadFile(p(n)); return string(raw) }
				if read("id") != id || read("claimed") != "hi" {
					break
				}
				_, userErr := os.Stat(p("as-user"))
				if (userErr == nil) != (from == "user") || strings.Contains(read("title"), "Codex") != (from == "codex") {
					break
				}
				os.WriteFile(p("result"), []byte("{}"), 0600)
				os.WriteFile(p("done"), []byte("0\n"), 0600)
				os.Rename(p("done"), p("status"))
				ch <- "ok"
				return
			}
			ch <- "invalid request"
		}()
		r := l.inbox(id, from, "hi", time.Second)
		if result := <-ch; result != "ok" || r.Status != "accepted" {
			t.Fatal(result, r)
		}
	}
	if r := l.inbox(id, "user", "hi", 0); r.Status != "failed" {
		t.Fatal(r)
	}
	entries, _ := os.ReadDir(l.Inbox)
	if len(entries) != 1 {
		t.Fatal("abandoned jobs", entries)
	}
}

func TestBundledWorker(t *testing.T) {
	dir := t.TempDir()
	l := New(dir, dir, "")
	bin := filepath.Join(dir, ".gemini/antigravity/bin")
	config := filepath.Join(dir, ".gemini/config")
	side := filepath.Join(config, "sidecars/studiowire")
	for _, path := range []string{bin, filepath.Join(dir, ".local/bin")} {
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for path, script := range map[string]string{
		filepath.Join(dir, ".local/bin/studiowire"): "exit 1",
		filepath.Join(bin, "agentapi"):              `printf '%s\n' "$@" > args; echo '{}'`,
		filepath.Join(bin, "agy"): `set -eu
test "$*" = "mcp add studiowire $HOME/.local/bin/studiowire mcp"
file="$HOME/.gemini/config/mcp_config.json"
test ! -e "$file"
printf '{"mcpServers":{"studiowire":{"command":"%s","args":["mcp"]}}}' "$4" > "$file"`,
	} {
		if err := os.WriteFile(path, []byte("#!/bin/sh\n"+script+"\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	// Start without any user configuration, then check a second install.
	for range 2 {
		setup := exec.Command("python3", "../../scripts/setup-antigravity.py")
		setup.Env = []string{"HOME=" + dir, "PATH=" + bin + ":/bin:/usr/bin"}
		if out, err := setup.CombinedOutput(); err != nil {
			t.Fatalf("%s: %v", out, err)
		}
	}
	var settings struct {
		Sidecars map[string]struct{ Enabled bool }
	}
	data, err := os.ReadFile(filepath.Join(config, "config.json"))
	if err != nil || json.Unmarshal(data, &settings) != nil || !settings.Sidecars["studiowire"].Enabled {
		t.Fatalf("sidecar not enabled: %s %v", data, err)
	}
	if _, err := os.Stat(filepath.Join(config, "mcp_config.json")); err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Command string
		Args    []string
	}
	data, err = os.ReadFile(filepath.Join(side, "sidecar.json"))
	if err != nil || json.Unmarshal(data, &spec) != nil || spec.Command != "/bin/sh" {
		t.Fatalf("invalid sidecar: %s %v", data, err)
	}
	inbox := filepath.Join(dir, ".gemini/antigravity/sidecar_data", filepath.Base(side), "data")
	if err := os.MkdirAll(inbox, 0700); err != nil {
		t.Fatal(err)
	}
	wantProject := uuid.NewString()
	createdConvID := uuid.NewString()
	ls := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if r.URL.Path != "/product.v1.ConversationService/CreateConversation" ||
			r.Header.Get("Connect-Protocol-Version") != "1" ||
			r.Header.Get("x-antigravity-csrf-token") != "csrf-secret" ||
			string(raw) != `{"projectId":"`+wantProject+`"}` {
			http.Error(w, "bad request", 400)
			return
		}
		_, _ = w.Write([]byte(`{"conversation":{"id":"` + createdConvID + `"}}`))
	}))
	defer ls.Close()
	lsHost := strings.TrimPrefix(ls.URL, "http://")

	cmd := exec.Command(spec.Command, spec.Args...)
	cmd.Dir = side
	cmd.Env = []string{
		"PATH=" + bin + ":/bin:/usr/bin",
		"ANTIGRAVITY_EXECUTABLE_DATA_DIR=" + inbox,
		"ANTIGRAVITY_LS_ADDRESS=" + lsHost,
		"ANTIGRAVITY_CSRF_TOKEN=csrf-secret",
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	for range 100 {
		if l.Ready() {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	newSess, err := l.CreateSession("antigravity", wantProject, "/work/proj")
	if err != nil || newSess.ID != createdConvID {
		t.Fatalf("CreateSession antigravity via inbox.sh: %+v %v", newSess, err)
	}
	id := uuid.NewString()
	for _, sender := range []string{"user", "codex"} {
		r := l.Deliver("antigravity", id, sender, "原样传入 ' $HOME")
		if r.Status != "accepted" {
			t.Fatal(r)
		}
		args, err := os.ReadFile(filepath.Join(l.Inbox, "args"))
		if err != nil {
			t.Fatal(err)
		}
		option := "--as-user"
		if sender == "codex" {
			option = "--title=StudioWire · Codex"
		}
		name := map[string]string{"codex": "Codex", "user": "User"}[sender]
		want := "send-message\n" + option + "\n" + id + "\nmessage from [" + name + "] over **StudioWire** (reply via `studio_send` with `to=\"" + sender + "\"`; inspect studio via `studio_peers`)\n\n原样传入 ' $HOME\n"
		if string(args) != want {
			t.Fatalf("got:\n%s\nwant:\n%s", string(args), want)
		}
	}
}

func TestDshBridgeAdapter(t *testing.T) {
	dir := t.TempDir()
	sock := filepath.Join(dir, "dsh.sock")
	id := "session-" + uuid.NewString()
	project := uuid.NewString()
	var delivered []string
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/catalog":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"sessions": []studio.Session{{ID: id, ProjectID: project, Project: "proj", Path: "/work", Title: "DSH title"}},
				"projects": []studio.Project{{ID: project, Name: "proj", Path: "/work", Sessions: []studio.Session{{ID: id, ProjectID: project, Project: "proj", Path: "/work", Title: "DSH title"}}}},
			})
		case "/create":
			_ = json.NewEncoder(w).Encode(map[string]string{"session_id": "session-" + uuid.NewString()})
		case "/deliver":
			var q map[string]string
			_ = json.NewDecoder(r.Body).Decode(&q)
			if q["session_id"] != id {
				http.Error(w, `{"error":"bad session"}`, 400)
				return
			}
			delivered = append(delivered, q["body"])
			_ = json.NewEncoder(w).Encode(map[string]bool{"accepted": true})
		default:
			http.NotFound(w, r)
		}
	})}
	go srv.Serve(ln)
	defer srv.Close()
	l := NewWithDsh(dir, dir, "", sock)
	ac, ok := l.Sessions().Find(studio.Dsh)
	if !ok || !ac.Available || ac.Error != "" || len(ac.Sessions) != 1 || ac.Sessions[0].Title != "DSH title" || len(ac.Projects) != 1 || len(ac.Projects[0].Sessions) != 1 {
		t.Fatalf("unexpected dsh catalog: %+v", ac)
	}
	created, err := l.CreateSession(studio.Dsh, project, "/work")
	if err != nil || !strings.HasPrefix(created.ID, "session-") || created.Title != "未命名对话" {
		t.Fatalf("dsh create: %+v %v", created, err)
	}
	r := l.Deliver(studio.Dsh, id, studio.Codex, "hello dsh")
	if r.Status != "accepted" || len(delivered) != 1 || !strings.HasPrefix(delivered[0], "message from [Codex] over **StudioWire**") || !strings.Contains(delivered[0], `to="codex"`) || !strings.HasSuffix(delivered[0], "hello dsh") {
		t.Fatalf("dsh deliver: %+v %v", r, delivered)
	}
	r = l.Deliver(studio.Dsh, id, studio.Agy, "from agy")
	if r.Status != "accepted" || !strings.HasPrefix(delivered[1], "message from [Antigravity]") {
		t.Fatalf("dsh deliver from agy: %+v %v", r, delivered)
	}
	if r = l.Deliver(studio.Dsh, "session-missing", studio.User, "x"); r.Status != "failed" || !strings.Contains(r.Detail, "bad session") {
		t.Fatalf("expected bridge failure detail: %+v", r)
	}
	if r = l.Deliver(studio.Dsh, "session-missing", studio.User, "x"); r.Status != "failed" {
		t.Fatalf("expected failed: %+v", r)
	}
	if r = l.Deliver(studio.Agy, uuid.NewString(), studio.Dsh, "to agy"); r.Status != "failed" || !strings.Contains(r.Detail, "Sidecar") {
		t.Fatalf("expected Agy sidecar offline: %+v", r)
	}
	if r = l.Deliver(studio.Dsh, id, studio.Dsh, "self"); r.Status != "failed" {
		t.Fatalf("self delivery must fail: %+v", r)
	}
}
