package studio

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

type blocked struct{ started, resume chan struct{} }

func staticCatalog() Catalog {
	return Catalog{Agents: []AgentCatalog{
		{ID: Codex, Label: "Codex", Available: true, Sessions: []Session{{ID: "c"}}},
		{ID: Agy, Label: "Antigravity", CanCreate: true, Available: true, Sessions: []Session{{ID: "a"}}},
		{ID: Dsh, Label: "DSH", CanCreate: true, Available: true, Sessions: []Session{}},
	}}
}

func (d blocked) Sessions() Catalog { return staticCatalog() }
func (d blocked) Ready() bool       { return true }
func (d blocked) CreateSession(provider, projectID, path string) (Session, error) {
	return Session{ID: "new-" + provider, ProjectID: projectID, Path: path, Title: "未命名对话"}, nil
}
func (d blocked) Deliver(to, id, from, body string) Receipt {
	close(d.started)
	<-d.resume
	return Receipt{Status: "unknown"}
}

func TestArchiveAndRestart(t *testing.T) {
	d := blocked{make(chan struct{}), make(chan struct{})}
	path := filepath.Join(t.TempDir(), "db")
	s, err := Open(path, d)
	if err != nil {
		t.Fatal(err)
	}
	room, err := s.Create("test", "c", "a")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, e := s.FromAgent(Codex, "c", "", "request", "text"); done <- e }()
	<-d.started
	if err = s.Archive(room.ID); err != ErrConflict {
		t.Errorf("archive while sending: %v", err)
	}
	close(d.resume)
	if err = <-done; err != nil {
		t.Fatal(err)
	}
	// Simulate an abrupt shutdown between dispatch and receipt.
	if _, err = s.db.Exec("UPDATE messages SET status='sending'"); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(path, d)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	msg, err := s.FromAgent(Codex, "c", "", "request", "text")
	if err != nil || msg.Status != "unknown" {
		t.Fatal(msg, err)
	}
	if err = s.Archive(room.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Create("again", "c", "a"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.send(room, Codex, Agy, []string{Agy}, "new", "text", nil); err != ErrMissing {
		t.Fatalf("stale room: %v", err)
	}
	ms, err := s.History(room.ID, 0)
	if err != nil || len(ms) != 1 || ms[0].Status != "unknown" {
		t.Fatal(ms, err)
	}
}

type partialDesktop struct {
	agyErr string
}

func (d partialDesktop) Sessions() Catalog { return staticCatalog() }
func (d partialDesktop) Ready() bool       { return d.agyErr == "" }
func (d partialDesktop) CreateSession(provider, projectID, path string) (Session, error) {
	return Session{ID: "new-" + provider, ProjectID: projectID, Path: path, Title: "未命名对话"}, nil
}
func (d partialDesktop) Deliver(to, id, from, body string) Receipt {
	if to == Codex {
		return Receipt{Status: "queued", Detail: "q1"}
	}
	if d.agyErr != "" {
		return Receipt{Status: "failed", Detail: d.agyErr}
	}
	return Receipt{Status: "accepted"}
}

func TestBroadcastDeliveries(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db")
	s, err := Open(path, partialDesktop{agyErr: "Sidecar 离线"})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	room, err := s.Create("broadcast", "c", "a")
	if err != nil {
		t.Fatal(err)
	}
	// Default empty recipient broadcasts to both Codex and Antigravity.
	m1, err := s.FromUser(room.ID, "", "b1", "hello all")
	if err != nil {
		t.Fatal(err)
	}
	if m1.To != All || m1.Status != "failed" || len(m1.Deliveries) != 2 ||
		m1.Deliveries[0].To != Codex || m1.Deliveries[0].Status != "queued" ||
		m1.Deliveries[1].To != Agy || m1.Deliveries[1].Status != "failed" || m1.Deliveries[1].Detail != "Sidecar 离线" {
		t.Fatalf("unexpected partial broadcast: %+v", m1)
	}
	// Retry with same key returns identical broadcast result.
	retry, err := s.FromUser(room.ID, All, "b1", "hello all")
	if err != nil || retry.ID != m1.ID || len(retry.Deliveries) != 2 {
		t.Fatalf("retry failed: %+v %v", retry, err)
	}
	// Switching to online desktop succeeds for both targets.
	s.Desktop = partialDesktop{}
	m2, err := s.FromUser(room.ID, All, "b2", "both ok")
	if err != nil || m2.Status != "accepted" || len(m2.Deliveries) != 2 ||
		m2.Deliveries[0].Status != "queued" || m2.Deliveries[1].Status != "accepted" {
		t.Fatalf("unexpected full broadcast: %+v %v", m2, err)
	}
}

type multiSessionDesktop struct {
	mu        sync.Mutex
	delivered []string
	cTitle    string
	seq       int
}

func (d *multiSessionDesktop) Sessions() Catalog {
	title := d.cTitle
	if title == "" {
		title = "未命名对话"
	}
	c1 := Session{ID: "c1", ProjectID: "pc1", Project: "proj-c", Path: "/work/c", Title: title}
	c2 := Session{ID: "c2", ProjectID: "pc1", Project: "proj-c", Path: "/work/c", Title: "c2 title"}
	a1 := Session{ID: "a1", ProjectID: "pa1", Project: "proj-a", Path: "/work/a", Title: "a1 title"}
	a2 := Session{ID: "a2", ProjectID: "pa1", Project: "proj-a", Path: "/work/a", Title: "a2 title"}
	d1 := Session{ID: "session-d1", ProjectID: "pd1", Project: "proj-d", Path: "/work/d", Title: "d1 title"}
	d2 := Session{ID: "session-d2", ProjectID: "pd1", Project: "proj-d", Path: "/work/d", Title: "d2 title"}
	return Catalog{Agents: []AgentCatalog{
		{ID: Codex, Label: "Codex", Available: true, Sessions: []Session{c1, c2}, Projects: []Project{
			{ID: "pc1", Name: "proj-c", Path: "/work/c", Sessions: []Session{c1, c2}},
			{ID: "pc-empty", Name: "empty-c", Path: "/work/empty-c", Sessions: []Session{}},
		}},
		{ID: Agy, Label: "Antigravity", CanCreate: true, Available: true, Sessions: []Session{a1, a2}, Projects: []Project{
			{ID: "pa1", Name: "proj-a", Path: "/work/a", Sessions: []Session{a1, a2}},
			{ID: "pa-empty", Name: "empty-a", Path: "/work/empty-a", Sessions: []Session{}},
		}},
		{ID: Dsh, Label: "DSH", CanCreate: true, Available: true, Sessions: []Session{d1, d2}, Projects: []Project{
			{ID: "pd1", Name: "proj-d", Path: "/work/d", Sessions: []Session{d1, d2}},
			{ID: "pd-empty", Name: "empty-d", Path: "/work/empty-d", Sessions: []Session{}},
		}},
	}}
}
func (d *multiSessionDesktop) Ready() bool { return true }
func (d *multiSessionDesktop) CreateSession(provider, projectID, path string) (Session, error) {
	d.seq++
	return Session{
		ID:        provider + "-created-" + string(rune('0'+d.seq)),
		ProjectID: projectID,
		Path:      path,
		Title:     "未命名对话",
	}, nil
}
func (d *multiSessionDesktop) Deliver(to, id, from, body string) Receipt {
	d.mu.Lock()
	d.delivered = append(d.delivered, to+":"+body)
	d.mu.Unlock()
	return Receipt{Status: "accepted"}
}

func TestImagesFilterAndRecencyOrder(t *testing.T) {
	d := &multiSessionDesktop{}
	s, err := Open(filepath.Join(t.TempDir(), "db"), d)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	r1, err := s.Create("older", "c1", "a1")
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(5 * time.Millisecond)
	r2, err := s.Create("newer", "c2", "a2")
	if err != nil {
		t.Fatal(err)
	}
	// Initially r2 is newer than r1.
	rooms, _ := s.Rooms()
	if len(rooms) != 2 || rooms[0].ID != r2.ID {
		t.Fatalf("expected r2 first: %+v", rooms)
	}

	// Send a message in r1 -> r1 jumps ahead of r2, and incoming id updates only for agent messages.
	time.Sleep(5 * time.Millisecond)
	const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	imgMsg, err := s.FromUser(r1.ID, Codex, "img1", "请看图", ImageUpload{Name: "shot.png", Data: "data:image/png;base64," + png1x1})
	if err != nil || len(imgMsg.Images) != 1 {
		t.Fatalf("image send: %+v %v", imgMsg, err)
	}
	if len(d.delivered) != 1 || !strings.Contains(d.delivered[0], "附带图片已保存在本机") || !strings.Contains(d.delivered[0], imgMsg.Images[0].Path) {
		t.Fatalf("delivered body missing image path: %+v", d.delivered)
	}
	parts := strings.Split(imgMsg.Images[0].ID, "/")
	if full, mimeType, err := s.MediaPath(parts[0], parts[1]); err != nil || mimeType != "image/png" || full != imgMsg.Images[0].Path {
		t.Fatalf("MediaPath: %s %s %v", full, mimeType, err)
	}

	// Agent-to-agent message increments LastIncomingID and should be excluded by onlyUser filter.
	if _, err := s.FromAgent(Codex, "c1", Agy, "a2a", "内部讨论"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.FromAgent(Agy, "a1", User, "a2u", "汇报给用户"); err != nil {
		t.Fatal(err)
	}

	rooms, _ = s.Rooms()
	if rooms[0].ID != r1.ID || rooms[0].LastIncomingID == 0 {
		t.Fatalf("recency / incoming id not updated: %+v", rooms)
	}

	allMsgs, _ := s.History(r1.ID, 0, false)
	mineMsgs, _ := s.History(r1.ID, 0, true)
	if len(allMsgs) != 3 || len(mineMsgs) != 2 || mineMsgs[0].Body != "请看图" || mineMsgs[1].Body != "汇报给用户" {
		t.Fatalf("filter mismatch: all=%+v mine=%+v", allMsgs, mineMsgs)
	}
}

func TestSingleSideAddMemberCreateNewAndTitleSync(t *testing.T) {
	d := &multiSessionDesktop{}
	s, err := Open(filepath.Join(t.TempDir(), "db"), d)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	// Create two single-sided rooms with different providers; absent providers have no row.
	r1, err := s.CreateRoom("", map[string]MemberSpec{Codex: {SessionID: "c1"}}, "")
	if err != nil || r1.Members[Codex].ID != "c1" || r1.Members[Agy].ID != "" || len(r1.Members) != 1 || r1.Name != "proj-c" {
		t.Fatalf("single side r1: %+v %v", r1, err)
	}
	// Codex cannot create new; Antigravity and DSH can with onboarding + initialPrompt.
	if _, err := s.CreateRoom("禁止Codex新建", map[string]MemberSpec{Codex: {ProjectID: "pc-empty"}}, ""); err == nil {
		t.Fatal("expected error creating new Codex session")
	}
	r2, err := s.CreateRoom("单边新建", map[string]MemberSpec{Agy: {ProjectID: "pa-empty"}}, "开始初始化任务")
	if err != nil || r2.Members[Codex].ID != "" || r2.Members[Agy].ID == "" || len(r2.Members) != 1 {
		t.Fatalf("single side create-new r2: %+v %v", r2, err)
	}
	// Verify onboarding + initialPrompt went ONLY to the newly created Antigravity session and was recorded cleanly.
	if len(d.delivered) != 1 || !strings.HasPrefix(d.delivered[0], "antigravity:") || !strings.Contains(d.delivered[0], initHint) || !strings.Contains(d.delivered[0], "开始初始化任务") {
		t.Fatalf("unexpected onboarding delivery: %+v", d.delivered)
	}
	h2, _ := s.History(r2.ID, 0)
	if len(h2) != 1 || h2[0].Body != "开始初始化任务" || h2[0].To != Agy {
		t.Fatalf("unexpected timeline onboarding msg: %+v", h2)
	}

	// Single-sided room broadcast targets only its present member; an agent with no peers can only message the user.
	um, err := s.FromUser(r1.ID, All, "u1", "单人广播")
	if err != nil || um.To != Codex || len(um.Deliveries) != 1 || um.Deliveries[0].To != Codex {
		t.Fatalf("single-side user broadcast: %+v %v", um, err)
	}
	if _, err := s.FromAgent(Codex, "c1", "", "nope", "找搭档"); err == nil {
		t.Fatal("expected error sending to missing peer")
	}

	// Add the missing Agy member with a new session in an empty project.
	d.delivered = nil
	updated, err := s.UpdateMembers(r1.ID, map[string]MemberSpec{Agy: {ProjectID: "pa-empty"}}, "搭档你好")
	if err != nil || updated.Members[Codex].ID != "c1" || updated.Members[Agy].ID == "" {
		t.Fatalf("add missing member failed: %+v %v", updated, err)
	}
	if len(d.delivered) != 1 || !strings.HasPrefix(d.delivered[0], "antigravity:") || !strings.Contains(d.delivered[0], "搭档你好") {
		t.Fatalf("add member onboarding should only target new Agy session: %+v", d.delivered)
	}

	// A bound member's conversation can be replaced; the old session is released.
	updated, err = s.UpdateMembers(r1.ID, map[string]MemberSpec{Codex: {SessionID: "c2"}}, "")
	if err != nil || updated.Members[Codex].ID != "c2" || updated.Members[Agy].ID == "" {
		t.Fatalf("modify bound member failed: %+v %v", updated, err)
	}
	if s.isSessionTaken(Codex, "c1") || !s.isSessionTaken(Codex, "c2") {
		t.Fatalf("session lock was not moved from c1 to c2")
	}
	reusedRoom, err := s.CreateRoom("reuse freed", map[string]MemberSpec{Codex: {SessionID: "c1"}}, "")
	if err != nil {
		t.Fatalf("expected released c1 to be reusable: %v", err)
	}

	// Add a DSH member, then remove it; only changes are applied and the room keeps its other members.
	updated, err = s.UpdateMembers(r1.ID, map[string]MemberSpec{Dsh: {SessionID: "session-d1"}}, "")
	if err != nil || updated.Members[Dsh].ID != "session-d1" || len(updated.Members) != 3 {
		t.Fatalf("add DSH member failed: %+v %v", updated, err)
	}
	updated, err = s.UpdateMembers(r1.ID, map[string]MemberSpec{Dsh: {}}, "")
	if err != nil || updated.Members[Dsh].ID != "" || len(updated.Members) != 2 {
		t.Fatalf("remove DSH member failed: %+v %v", updated, err)
	}
	if s.isSessionTaken(Dsh, "session-d1") {
		t.Fatal("removed DSH session should be released")
	}
	// The last remaining member cannot be removed.
	if _, err := s.UpdateMembers(r2.ID, map[string]MemberSpec{Agy: {}}, ""); err == nil {
		t.Fatal("expected error removing the last member")
	}

	// Dynamic title sync updates the Codex member snapshot for the room bound to c1.
	d.cTitle = "自动生成的新标题"
	rooms, err := s.Rooms()
	if err != nil {
		t.Fatal(err)
	}
	var synced Room
	for _, rm := range rooms {
		if rm.ID == reusedRoom.ID {
			synced = rm
		}
	}
	if synced.Members[Codex].Title != "自动生成的新标题" {
		t.Fatalf("dynamic title not synced: %+v", synced)
	}

	// Rename active or archived room, validating empty / overlong / missing IDs.
	if _, err := s.Rename(r1.ID, "   "); err == nil {
		t.Fatal("expected error for empty room name")
	}
	if _, err := s.Rename("missing-room", "新名字"); err != ErrMissing {
		t.Fatalf("expected ErrMissing, got %v", err)
	}
	renamed, err := s.Rename(r1.ID, "  重命名后的工作室  ")
	if err != nil || renamed.Name != "重命名后的工作室" {
		t.Fatalf("rename failed: %+v %v", renamed, err)
	}

	// Delete rejects missing or active rooms, and deletes archived rooms along with messages, deliveries, and stored media.
	if err := s.Delete("missing-room"); err != ErrMissing {
		t.Fatalf("expected ErrMissing on delete, got %v", err)
	}
	if err := s.Delete(r1.ID); err != ErrNotArchived {
		t.Fatalf("expected ErrNotArchived on active room delete, got %v", err)
	}
	const onePxPNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	imgMsg, err := s.FromUser(r1.ID, Codex, "img-del", "带图归档删除测试", ImageUpload{Name: "dot.png", Data: onePxPNG})
	if err != nil || len(imgMsg.Images) != 1 {
		t.Fatalf("image message failed: %+v %v", imgMsg, err)
	}
	day, file, _ := strings.Cut(imgMsg.Images[0].ID, "/")
	if _, _, err := s.MediaPath(day, file); err != nil {
		t.Fatalf("expected media file before delete: %v", err)
	}
	if err := s.Archive(r1.ID); err != nil {
		t.Fatalf("archive before delete failed: %v", err)
	}
	if err := s.Delete(r1.ID); err != nil {
		t.Fatalf("delete archived room failed: %v", err)
	}
	if _, err := s.History(r1.ID, 0); err != ErrMissing {
		t.Fatalf("expected ErrMissing history after delete, got %v", err)
	}
	if _, _, err := s.MediaPath(day, file); err != ErrMissing {
		t.Fatalf("expected media file removed after room delete, got %v", err)
	}
}

func TestDSHMemberNewConversationBroadcastAndRouting(t *testing.T) {
	d := &multiSessionDesktop{}
	s, err := Open(filepath.Join(t.TempDir(), "db"), d)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	room, err := s.CreateRoom("多 Agent", map[string]MemberSpec{Codex: {SessionID: "c1"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	// Create a new DSH conversation under an existing DSH project.
	updated, err := s.UpdateMembers(room.ID, map[string]MemberSpec{Dsh: {ProjectID: "pd-empty"}}, "初始化 DSH")
	if err != nil || updated.Members[Dsh].ID != "dsh-created-1" || updated.Members[Dsh].ProjectID != "pd-empty" || updated.Members[Dsh].Project != "empty-d" {
		t.Fatalf("create new DSH conversation: %+v %v", updated, err)
	}
	if len(d.delivered) != 1 || !strings.HasPrefix(d.delivered[0], "dsh:") || !strings.Contains(d.delivered[0], initHint) || !strings.Contains(d.delivered[0], "初始化 DSH") {
		t.Fatalf("DSH onboarding should target only new DSH conversation: %+v", d.delivered)
	}
	h, _ := s.History(room.ID, 0)
	if len(h) != 1 || h[0].To != Dsh || h[0].Body != "初始化 DSH" || h[0].Deliveries[0].Status != "accepted" {
		t.Fatalf("unexpected DSH onboarding history: %+v", h)
	}
	// Add Agy existing; order must be Codex, Antigravity, DSH.
	if _, err := s.UpdateMembers(room.ID, map[string]MemberSpec{Agy: {SessionID: "a1"}}, ""); err != nil {
		t.Fatal(err)
	}
	// A DSH session already active in another room is rejected.
	holder, err := s.CreateRoom("dsh holder", map[string]MemberSpec{Dsh: {SessionID: "session-d1"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateRoom("conflict", map[string]MemberSpec{Dsh: {SessionID: "session-d1"}}, ""); err != ErrConflict {
		t.Fatalf("expected DSH session conflict, got %v", err)
	}
	if err := s.Archive(holder.ID); err != nil {
		t.Fatal(err)
	}
	// Broadcast reaches all three agents with independent receipts in provider order.
	d.delivered = nil
	m, err := s.FromUser(room.ID, All, "b1", "全员广播")
	if err != nil || m.To != All || len(m.Deliveries) != 3 || m.Deliveries[0].To != Codex || m.Deliveries[1].To != Agy || m.Deliveries[2].To != Dsh || m.Status != "accepted" {
		t.Fatalf("DSH broadcast: %+v %v", m, err)
	}
	got := append([]string(nil), d.delivered...)
	sort.Strings(got)
	if len(got) != 3 || !strings.HasPrefix(got[0], "antigravity:") || !strings.HasPrefix(got[1], "codex:") || !strings.HasPrefix(got[2], "dsh:") {
		t.Fatalf("delivery targets: %+v", d.delivered)
	}
	// Targeted DSH message and DSH's own routing: to user, explicit peer, default all other peers.
	if _, err := s.FromUser(room.ID, Dsh, "d1", "只发给 DSH"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.FromAgent(Dsh, "dsh-created-1", User, "u1", "DSH 汇报"); err != nil {
		t.Fatal(err)
	}
	msg, err := s.FromAgent(Dsh, "dsh-created-1", Codex, "p1", "只找 Codex")
	if err != nil || msg.To != Codex || len(msg.Deliveries) != 1 || msg.Deliveries[0].To != Codex {
		t.Fatalf("DSH -> Codex routing: %+v %v", msg, err)
	}
	bcast, err := s.FromAgent(Dsh, "dsh-created-1", "", "p2", "找所有搭档")
	if err != nil || bcast.To != All || len(bcast.Deliveries) != 2 || bcast.Deliveries[0].To != Codex || bcast.Deliveries[1].To != Agy {
		t.Fatalf("DSH default peer routing: %+v %v", bcast, err)
	}
	if _, err := s.FromAgent(Dsh, "dsh-created-1", Dsh, "p3", "self"); err == nil {
		t.Fatal("expected error sending to self")
	}
	// Changing DSH to an existing conversation releases the created one.
	updated, err = s.UpdateMembers(room.ID, map[string]MemberSpec{Dsh: {SessionID: "session-d2"}}, "")
	if err != nil || updated.Members[Dsh].ID != "session-d2" || s.isSessionTaken(Dsh, "dsh-created-1") || !s.isSessionTaken(Dsh, "session-d2") {
		t.Fatalf("modify DSH member: %+v %v", updated, err)
	}
	// Archived rooms release all members for reuse.
	if err := s.Archive(room.ID); err != nil {
		t.Fatal(err)
	}
	if s.isSessionTaken(Codex, "c1") || s.isSessionTaken(Agy, "a1") || s.isSessionTaken(Dsh, "session-d2") {
		t.Fatal("archive should release all members")
	}
	if _, err := s.UpdateMembers(room.ID, map[string]MemberSpec{Dsh: {SessionID: "session-d1"}}, ""); err != ErrMissing {
		t.Fatalf("archived room must not be editable: %v", err)
	}
}

func TestMigrateLegacyTwoSidedRooms(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	legacy := `CREATE TABLE rooms (
   id TEXT PRIMARY KEY, name TEXT NOT NULL, c TEXT NOT NULL, a TEXT NOT NULL,
   snapshots TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0,
   created INTEGER NOT NULL DEFAULT 0
 );
 CREATE UNIQUE INDEX active_codex ON rooms(c) WHERE archived=0 AND c<>'';
 CREATE UNIQUE INDEX active_agy ON rooms(a) WHERE archived=0 AND a<>'';
 CREATE TABLE messages (
   id INTEGER PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id), sender TEXT NOT NULL,
   recipient TEXT NOT NULL, request_key TEXT NOT NULL, body TEXT NOT NULL,
   status TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', sent INTEGER NOT NULL,
   images TEXT NOT NULL DEFAULT '[]',
   UNIQUE(room, sender, request_key)
 );
 CREATE TABLE deliveries (
   message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
   recipient TEXT NOT NULL,
   status TEXT NOT NULL,
   detail TEXT NOT NULL DEFAULT '',
   PRIMARY KEY (message_id, recipient)
 );
 CREATE TRIGGER added AFTER INSERT ON messages BEGIN
   UPDATE rooms SET revision=revision+1 WHERE id=NEW.room;
 END;
 CREATE TRIGGER changed AFTER UPDATE ON messages BEGIN
   UPDATE rooms SET revision=revision+1 WHERE id=NEW.room;
 END;
 CREATE TRIGGER delivery_added AFTER INSERT ON deliveries BEGIN
   UPDATE rooms SET revision=revision+1 WHERE id=(SELECT room FROM messages WHERE id=NEW.message_id);
 END;
 CREATE TRIGGER delivery_changed AFTER UPDATE ON deliveries BEGIN
   UPDATE rooms SET revision=revision+1 WHERE id=(SELECT room FROM messages WHERE id=NEW.message_id);
 END;`
	if _, err := db.Exec(legacy); err != nil {
		t.Fatal(err)
	}
	roomID := "00000000-0000-4000-8000-000000000101"
	archivedID := "00000000-0000-4000-8000-000000000102"
	c1 := Session{ID: "c1", ProjectID: "pc", Project: "proj-c", Path: "/work/c", Title: "Codex 旧标题"}
	a1 := Session{ID: "00000000-0000-4000-8000-000000000011", ProjectID: "pa", Project: "proj-a", Path: "/work/a", Title: "Agy 旧标题"}
	raw, _ := json.Marshal([2]Session{c1, a1})
	if _, err := db.Exec("INSERT INTO rooms(id,name,c,a,snapshots,created) VALUES(?,?,?,?,?,?)", roomID, "旧工作室", c1.ID, a1.ID, string(raw), 100); err != nil {
		t.Fatal(err)
	}
	// One-sided active old room and an archived old room must also migrate.
	if _, err := db.Exec("INSERT INTO rooms(id,name,c,a,snapshots,archived,created) VALUES(?,?,?,?,?,1,?)", archivedID, "旧归档", c1.ID, "", `[{"id":"c1","title":"旧归档会话"}]`, 90); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO messages(room,sender,recipient,request_key,body,status,sent) VALUES(?,?,?,?,?,?,?)", roomID, User, Codex, "k1", "旧消息", "posted", 123); err != nil {
		t.Fatal(err)
	}
	db.Close()

	d := &multiSessionDesktop{cTitle: "Codex 新标题"}
	s, err := Open(path, d)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	rooms, err := s.Rooms()
	if err != nil || len(rooms) != 2 {
		t.Fatalf("rooms after migration: %+v %v", rooms, err)
	}
	var active, archived Room
	for _, r := range rooms {
		if r.ID == roomID {
			active = r
		} else {
			archived = r
		}
	}
	if active.Members[Codex].ID != "c1" || active.Members[Agy].ID != a1.ID || active.Members[Codex].Title != "Codex 新标题" || active.Members[Agy].Title != "Agy 旧标题" || archived.Members[Codex].ID != "c1" || archived.Members[Agy].ID != "" || !archived.Archived {
		t.Fatalf("unexpected migrated rooms: active=%+v archived=%+v", active, archived)
	}
	ms, err := s.History(roomID, 0)
	if err != nil || len(ms) != 1 || ms[0].Body != "旧消息" {
		t.Fatalf("legacy history lost: %+v %v", ms, err)
	}
	// The migrated active Codex session must still be protected by the new uniqueness constraint.
	if _, err := s.CreateRoom("冲突", map[string]MemberSpec{Codex: {SessionID: "c1"}}, ""); err != ErrConflict {
		t.Fatalf("migrated session should be taken, got %v", err)
	}
	// Once archived, migrated members are released and can be bound to a new room.
	if err := s.Archive(active.ID); err != nil {
		t.Fatalf("archive migrated room: %v", err)
	}
	if s.isSessionTaken(Agy, a1.ID) {
		t.Fatal("archived migrated Agy session should be released")
	}
	if _, err := s.CreateRoom("复用", map[string]MemberSpec{Codex: {SessionID: "c1"}}, ""); err != nil {
		t.Fatalf("archived migrated sessions should be reusable: %v", err)
	}
}
