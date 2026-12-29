package desktop

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func writeSQLiteFixture(t *testing.T, path, schema string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}
}

func TestAntigravityLiveRuntimeStates(t *testing.T) {
	home := t.TempDir()
	local := New(home, filepath.Join(home, "codex"), "")
	if err := os.MkdirAll(local.Inbox, 0700); err != nil {
		t.Fatal(err)
	}
	alive := filepath.Join(local.Inbox, "alive")
	if err := os.WriteFile(alive, nil, 0600); err != nil {
		t.Fatal(err)
	}
	project := "00000000-0000-4000-8000-000000000011"
	dir := filepath.Join(home, ".gemini/config/projects")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	config := `{"id":"` + project + `","name":"Shared","projectResources":{"resources":[{"gitFolder":{"folderUri":"file:///work/proj"}}]}}`
	if err := os.WriteFile(filepath.Join(dir, project+".json"), []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	writeSQLiteFixture(t, filepath.Join(home, ".gemini/antigravity/conversation_summaries.db"), `
CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,project_id,parent_conversation_id,nesting_depth,killed,last_modified_time,status,not_fully_idle);
CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED,archived UNINDEXED,title);
INSERT INTO conversation_summaries VALUES
 ('00000000-0000-4000-8000-000000000001','running','["file:///work/proj"]','`+project+`','',0,0,40,'CASCADE_RUN_STATUS_RUNNING',0),
 ('00000000-0000-4000-8000-000000000002','not idle','["file:///work/proj"]','`+project+`','',0,0,30,'',1),
 ('00000000-0000-4000-8000-000000000003','failed','["file:///work/proj"]','`+project+`','',0,0,20,'CASCADE_RUN_STATUS_FAILED',0),
 ('00000000-0000-4000-8000-000000000004','idle','["file:///work/proj"]','`+project+`','',0,0,10,'CASCADE_RUN_STATUS_COMPLETED',0);
`)
	agent := func() studio.AgentCatalog {
		catalog := local.Sessions()
		ac, ok := catalog.Find(studio.Agy)
		if !ok || !ac.Available {
			t.Fatalf("missing Agy catalog: %+v", catalog)
		}
		return ac
	}
	byID := map[string]studio.Session{}
	for _, sess := range agent().Sessions {
		byID[sess.ID] = sess
	}
	check := func(id, state, detail string) {
		t.Helper()
		got, ok := byID[id]
		if !ok || got.State != state || got.StateDetail != detail {
			t.Fatalf("session %s: got %+v, want state=%s detail=%q", id, got, state, detail)
		}
	}
	check("00000000-0000-4000-8000-000000000001", studio.StateWorking, "")
	check("00000000-0000-4000-8000-000000000002", studio.StateWorking, "")
	check("00000000-0000-4000-8000-000000000003", studio.StateError, "最近回合执行失败")
	check("00000000-0000-4000-8000-000000000004", studio.StateIdle, "")

	if err := os.Remove(alive); err != nil {
		t.Fatal(err)
	}
	local.invalidateSessions()
	byID = map[string]studio.Session{}
	for _, sess := range agent().Sessions {
		byID[sess.ID] = sess
	}
	for _, id := range []string{
		"00000000-0000-4000-8000-000000000001",
		"00000000-0000-4000-8000-000000000002",
		"00000000-0000-4000-8000-000000000003",
		"00000000-0000-4000-8000-000000000004",
	} {
		check(id, studio.StateError, "Antigravity 未就绪")
	}
}

func TestCodexRolloutLifecycleAndCache(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "rollout.jsonl")
	stamp := time.Now().Add(-time.Minute).Truncate(time.Second)
	write := func(content string) os.FileInfo {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, stamp, stamp); err != nil {
			t.Fatal(err)
		}
		fi, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		return fi
	}
	startedLine := `{"type":"event_msg","payload":{"type": "task_started"}}`
	completeLine := `{"type":"event_msg","payload":{"type":"task_complete"}}`
	write(startedLine + "\n")
	if state, detail := codexRolloutState(path); state != studio.StateWorking || detail != "" {
		t.Fatalf("task_started: %s %q", state, detail)
	}
	// Same byte length and mtime: a cached hit must not re-read the file, so the
	// rewritten task_complete content stays invisible until stat changes.
	completeLine += strings.Repeat(" ", len(startedLine)-len(completeLine))
	write(completeLine + "\n")
	if state, _ := codexRolloutState(path); state != studio.StateWorking {
		t.Fatalf("expected cache hit to keep working, got %s", state)
	}
	// Change the size: cache miss parses the new tail and sees task_complete.
	write(completeLine + "\n" + `{"type":"event_msg","payload":{"type":"task_complete"}}` + "\n")
	if state, _ := codexRolloutState(path); state != studio.StateIdle {
		t.Fatalf("task_complete: %s", state)
	}
	write(`{"type":"event_msg","payload":{"type":"error","message":"boom"}}` + "\n")
	if state, detail := codexRolloutState(path); state != studio.StateError || detail != "最近回合执行失败" {
		t.Fatalf("error event: %s %q", state, detail)
	}
	write(`{"type":"response_item","payload":{"type":"task_started"}}` + "\n" + `{"type":"event_msg","payload":{"type":"turn_aborted"}}` + "\n")
	if state, _ := codexRolloutState(path); state != studio.StateIdle {
		t.Fatalf("turn_aborted: %s", state)
	}
	// Stale task_started without a newer lifecycle event falls back to idle.
	old := time.Now().Add(-25 * time.Minute)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	writeTimestamp := func(content string, mtime time.Time) {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}
	writeTimestamp(startedLine+"\n", old)
	if state, _ := codexRolloutState(path); state != studio.StateIdle {
		t.Fatalf("stale task_started: %s", state)
	}
	writeTimestamp(`{"type":"event_msg","payload":{"type":"task_started"}}`+"\n", time.Now().Add(-25*time.Minute))
	rolloutCache.Lock()
	fi, _ := os.Stat(path)
	rolloutCache.entries[path] = rolloutStateEntry{size: fi.Size(), mtimeNano: fi.ModTime().UnixNano(), state: studio.StateWorking}
	rolloutCache.Unlock()
	if state, _ := codexRolloutState(path); state != studio.StateIdle {
		t.Fatalf("cached working state must expire after 20 minutes without modification: %s", state)
	}
	if state, _ := codexRolloutState(filepath.Join(dir, "missing.jsonl")); state != studio.StateIdle {
		t.Fatalf("missing rollout: %s", state)
	}

	// Multi-MB active turns (>2 MiB of tool outputs / reasoning / world_state
	// after task_started, and even turns exceeding rolloutMaxTail) must still
	// report StateWorking until task_complete arrives.
	longPath := filepath.Join(dir, "long-turn.jsonl")
	f, err := os.Create(longPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(startedLine + "\n"); err != nil {
		t.Fatal(err)
	}
	midTurnLine := `{"type":"response_item","payload":{"type":"reasoning","encrypted_content":"` + strings.Repeat("x", 32768) + `"}}` + "\n"
	for written := 0; written < 4<<20; written += len(midTurnLine) {
		if _, err := f.WriteString(midTurnLine); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if state, _ := codexRolloutState(longPath); state != studio.StateWorking {
		t.Fatalf("4 MiB active turn should be working, got %s", state)
	}
	// Exceed rolloutMaxTail (16 MiB) without any terminal event: mid-turn activity
	// + fresh mtime keeps reporting StateWorking, then flips to StateIdle once
	// task_complete is appended.
	f, err = os.OpenFile(longPath, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	for written := 0; written < 13<<20; written += len(midTurnLine) {
		if _, err := f.WriteString(midTurnLine); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if state, _ := codexRolloutState(longPath); state != studio.StateWorking {
		t.Fatalf("17 MiB active turn exceeding rolloutMaxTail should stay working, got %s", state)
	}
	f, err = os.OpenFile(longPath, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(`{"type":"event_msg","payload":{"type":"task_complete"}}` + "\n"); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if state, _ := codexRolloutState(longPath); state != studio.StateIdle {
		t.Fatalf("17 MiB turn after task_complete should become idle, got %s", state)
	}
}
