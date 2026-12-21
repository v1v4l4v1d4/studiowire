package desktop

import (
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestCatalog(t *testing.T) {
	home := t.TempDir()
	local := New(home, filepath.Join(home, "codex"), "")
	if len(local.Sessions().Errors) != 2 {
		t.Fatal("missing indexes should be reported")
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
	c := local.Sessions()
	if len(c.Errors) != 0 || len(c.Codex) != 2 || c.Codex[0].Title != "Chosen name" || c.Codex[0].Project != "Project name" || c.Codex[1].Project != "Project name" ||
		len(c.CodexProjects) != 2 || len(c.CodexProjects[0].Sessions) != 2 || len(c.CodexProjects[1].Sessions) != 0 ||
		len(c.Agy) != 1 || c.Agy[0].Path != "/work/one folder" || c.Agy[0].Project != "Shared" ||
		len(c.AgyProjects) != 2 || c.AgyProjects[0].Name != "Shared" || c.AgyProjects[1].Name != "EmptyAgy" {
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
	for _, sender := range []string{"user", "antigravity"} {
		body := "--test 'quoted'\n$HOME"
		receipt := l.Deliver("codex", id, sender, body)
		if receipt.Status != "queued" {
			t.Fatal(receipt)
		}
		got, _ := os.ReadFile(filepath.Join(dir, "payload"))
		name := map[string]string{"antigravity": "Antigravity", "user": "User"}[sender]
		if string(got) != "--message=message from ["+name+"] over **StudioWire**\n\n"+body {
			t.Fatal(string(got))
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

	// Test CreateSession via codex app-server stdio JSON-RPC (experimentalApi + projectId + turn/start + unsubscribe + cold queue resume).
	newID := uuid.NewString()
	projID := uuid.NewString()
	qdb, err := sql.Open("sqlite", filepath.Join(dir, "queue_1.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := qdb.Exec(`CREATE TABLE queued_items(id, thread_id)`); err != nil {
		t.Fatal(err)
	}
	qdb.Close()

	stub(`set -eu
if [ "$1" = "queue" ]; then
  [ "$2" = "--thread" ] || exit 1
  sqlite3 "` + filepath.Join(dir, "queue_1.sqlite") + `" "INSERT INTO queued_items VALUES('q1','$3');"
  echo "Queued message 00000000-0000-4000-8000-000000000008 for thread $3"
  exit 0
fi
[ "$1" = "app-server" ] || exit 1
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      case "$line" in *'"experimentalApi":true'*) ;; *) exit 2 ;; esac
      echo '{"jsonrpc":"2.0","id":1,"result":{}}'
      ;;
    *'"method":"thread/start"'*)
      case "$line" in *'"projectId":"` + projID + `"'*) ;; *) exit 3 ;; esac
      echo '{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"` + newID + `"}}}'
      ;;
    *'"method":"turn/start"'*)
      printf '%s\n' "$line" >> "` + filepath.Join(dir, "rpc.log") + `"
      echo '{"jsonrpc":"2.0","id":3,"result":{}}'
      echo '{"jsonrpc":"2.0","method":"turn/started","params":{}}'
      echo '{"jsonrpc":"2.0","method":"turn/completed","params":{}}'
      sleep 0.05
      echo '{"jsonrpc":"2.0","method":"turn/started","params":{}}'
      printf 'auto-popped-turn-2\n' >> "` + filepath.Join(dir, "rpc.log") + `"
      echo '{"jsonrpc":"2.0","method":"turn/completed","params":{}}'
      ;;
    *'"method":"thread/resume"'*)
      printf '%s\n' "$line" >> "` + filepath.Join(dir, "rpc.log") + `"
      sqlite3 "` + filepath.Join(dir, "queue_1.sqlite") + `" "DELETE FROM queued_items WHERE thread_id='` + newID + `';"
      echo '{"jsonrpc":"2.0","id":2,"result":{}}'
      echo '{"jsonrpc":"2.0","method":"turn/started","params":{}}'
      echo '{"jsonrpc":"2.0","method":"turn/completed","params":{}}'
      ;;
    *'"method":"thread/unsubscribe"'*)
      printf '%s\n' "$line" >> "` + filepath.Join(dir, "rpc.log") + `"
      echo '{"jsonrpc":"2.0","id":99,"result":{}}'
      ;;
  esac
done`)
	created, err := l.CreateSession("codex", projID, dir)
	if err != nil || created.ID != newID {
		t.Fatalf("CreateSession codex: %+v %v", created, err)
	}
	first := l.Deliver("codex", newID, "user", "首条引导消息")
	if first.Status != "accepted" {
		t.Fatalf("first turn deliver: %+v", first)
	}
	// Wait for turn/completed + thread/unsubscribe to finish.
	for range 50 {
		raw, _ := os.ReadFile(filepath.Join(dir, "rpc.log"))
		if strings.Contains(string(raw), `"thread/unsubscribe"`) {
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	second := l.Deliver("codex", newID, "antigravity", "第二轮冷会话消息")
	if second.Status != "queued" {
		t.Fatalf("second turn queue: %+v", second)
	}
	for range 80 {
		raw, _ := os.ReadFile(filepath.Join(dir, "rpc.log"))
		if strings.Count(string(raw), `"thread/unsubscribe"`) >= 2 {
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	rpcLog, _ := os.ReadFile(filepath.Join(dir, "rpc.log"))
	if !strings.Contains(string(rpcLog), `"turn/start"`) ||
		!strings.Contains(string(rpcLog), `auto-popped-turn-2`) ||
		!strings.Contains(string(rpcLog), `"thread/resume"`) ||
		strings.Count(string(rpcLog), `"thread/unsubscribe"`) < 2 {
		t.Fatalf("expected turn/start, auto-popped-turn-2, thread/resume, and 2x thread/unsubscribe in rpc.log:\n%s", rpcLog)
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
		if string(args) != "send-message\n"+option+"\n"+id+"\nmessage from ["+name+"] over **StudioWire**\n\n原样传入 ' $HOME\n" {
			t.Fatal(string(args))
		}
	}
}
