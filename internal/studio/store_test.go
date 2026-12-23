package studio

import (
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type blocked struct{ started, resume chan struct{} }

func (d blocked) Sessions() Catalog {
	return Catalog{Codex: []Session{{ID: "c"}}, Agy: []Session{{ID: "a"}}}
}
func (d blocked) Ready() bool { return true }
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
	if _, err = s.send(room, Codex, Agy, "new", "text", nil); err != ErrMissing {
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

func (d partialDesktop) Sessions() Catalog {
	return Catalog{Codex: []Session{{ID: "c"}}, Agy: []Session{{ID: "a"}}}
}
func (d partialDesktop) Ready() bool { return d.agyErr == "" }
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
	return Catalog{
		Codex: []Session{c1, c2},
		Agy:   []Session{a1, a2},
		CodexProjects: []Project{
			{ID: "pc1", Name: "proj-c", Path: "/work/c", Sessions: []Session{c1, c2}},
			{ID: "pc-empty", Name: "empty-c", Path: "/work/empty-c", Sessions: []Session{}},
		},
		AgyProjects: []Project{
			{ID: "pa1", Name: "proj-a", Path: "/work/a", Sessions: []Session{a1, a2}},
			{ID: "pa-empty", Name: "empty-a", Path: "/work/empty-a", Sessions: []Session{}},
		},
	}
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
	d.delivered = append(d.delivered, to+":"+body)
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

	// Create two single-sided Codex rooms (verifies partial unique index allows multiple empty Agy slots).
	r1, err := s.CreateRoom("", MemberSpec{SessionID: "c1"}, MemberSpec{}, "")
	if err != nil || r1.Codex.ID != "c1" || r1.Agy.ID != "" || r1.Name != "proj-c" {
		t.Fatalf("single side r1: %+v %v", r1, err)
	}
	// Codex create-new must be rejected; Antigravity create-new is supported with onboarding + initialPrompt.
	if _, err := s.CreateRoom("禁止Codex新建", MemberSpec{ProjectID: "pc-empty"}, MemberSpec{}, ""); err == nil {
		t.Fatal("expected error creating new Codex session")
	}
	r2, err := s.CreateRoom("单边新建", MemberSpec{}, MemberSpec{ProjectID: "pa-empty"}, "开始初始化任务")
	if err != nil || r2.Codex.ID != "" || r2.Agy.ID == "" {
		t.Fatalf("single side create-new r2: %+v %v", r2, err)
	}
	// Verify onboarding + initialPrompt went ONLY to the newly created Antigravity session and was recorded cleanly in timeline.
	if len(d.delivered) != 1 || !strings.HasPrefix(d.delivered[0], "antigravity:") || !strings.Contains(d.delivered[0], initHint) || !strings.Contains(d.delivered[0], "开始初始化任务") {
		t.Fatalf("unexpected onboarding delivery: %+v", d.delivered)
	}
	h2, _ := s.History(r2.ID, 0)
	if len(h2) != 1 || h2[0].Body != "开始初始化任务" || h2[0].To != Agy {
		t.Fatalf("unexpected timeline onboarding msg: %+v", h2)
	}

	// Single-sided room broadcast targets only the present Codex member; agent send to missing peer fails cleanly.
	um, err := s.FromUser(r1.ID, All, "u1", "单人广播")
	if err != nil || um.To != Codex || len(um.Deliveries) != 1 || um.Deliveries[0].To != Codex {
		t.Fatalf("single-side user broadcast: %+v %v", um, err)
	}
	if _, err := s.FromAgent(Codex, "c1", "", "nope", "找搭档"); err == nil {
		t.Fatal("expected error sending to missing peer")
	}

	// Cannot replace already-bound Codex side; CAN add missing Antigravity side (with new session in empty project).
	if _, err := s.AddMember(r1.ID, Codex, MemberSpec{SessionID: "c2"}, ""); err != ErrConflict {
		t.Fatalf("expected conflict modifying bound member: %v", err)
	}
	d.delivered = nil
	updated, err := s.AddMember(r1.ID, Agy, MemberSpec{ProjectID: "pa-empty"}, "搭档你好")
	if err != nil || updated.Codex.ID != "c1" || updated.Agy.ID == "" {
		t.Fatalf("add missing member failed: %+v %v", updated, err)
	}
	if len(d.delivered) != 1 || !strings.HasPrefix(d.delivered[0], "antigravity:") || !strings.Contains(d.delivered[0], "搭档你好") {
		t.Fatalf("add member onboarding should only target new Agy session: %+v", d.delivered)
	}
	// Once both sides are filled, adding again is rejected.
	if _, err := s.AddMember(r1.ID, Agy, MemberSpec{SessionID: "a1"}, ""); err != ErrConflict {
		t.Fatalf("expected conflict when room full: %v", err)
	}

	// Dynamic title sync updates r1.Codex.Title from "未命名对话" to generated title and persists snapshot.
	d.cTitle = "自动生成的新标题"
	rooms, err := s.Rooms()
	if err != nil {
		t.Fatal(err)
	}
	var synced Room
	for _, rm := range rooms {
		if rm.ID == r1.ID {
			synced = rm
		}
	}
	if synced.Codex.Title != "自动生成的新标题" {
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
