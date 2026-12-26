package studio

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

type liveStatusDesktop struct {
	mu      sync.Mutex
	catalog Catalog
	ready   bool
}

func (d *liveStatusDesktop) Sessions() Catalog {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.catalog
}
func (d *liveStatusDesktop) Ready() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.ready
}
func (d *liveStatusDesktop) CreateSession(provider, projectID, path string) (Session, error) {
	return Session{ID: "new-" + provider, ProjectID: projectID, Path: path, Title: "未命名对话"}, nil
}
func (d *liveStatusDesktop) Deliver(to, id, from, body string) Receipt {
	return Receipt{Status: "accepted"}
}
func (d *liveStatusDesktop) update(fn func(*Catalog)) {
	d.mu.Lock()
	defer d.mu.Unlock()
	fn(&d.catalog)
}
func (d *liveStatusDesktop) setReady(ready bool) {
	d.mu.Lock()
	d.ready = ready
	d.mu.Unlock()
}

func statusCatalog(codexState, agyState, dshState string) Catalog {
	c1 := Session{ID: "c1", ProjectID: "pc1", Project: "proj-c", Path: "/work/c", Title: "Codex title", State: codexState}
	a1 := Session{ID: "a1", ProjectID: "pa1", Project: "proj-a", Path: "/work/a", Title: "Agy title", State: agyState}
	d1 := Session{ID: "session-d1", ProjectID: "pd1", Project: "proj-d", Path: "/work/d", Title: "DSH title", State: dshState, StateDetail: map[bool]string{true: "最近回合执行失败"}[dshState == StateError]}
	return Catalog{Agents: []AgentCatalog{
		{ID: Codex, Label: "Codex", Available: true, Sessions: []Session{c1}, Projects: []Project{{ID: "pc1", Name: "proj-c", Path: "/work/c", Sessions: []Session{c1}}}},
		{ID: Agy, Label: "Antigravity", CanCreate: true, Available: true, Sessions: []Session{a1}, Projects: []Project{{ID: "pa1", Name: "proj-a", Path: "/work/a", Sessions: []Session{a1}}}},
		{ID: Dsh, Label: "DSH", CanCreate: true, Available: true, Sessions: []Session{d1}, Projects: []Project{{ID: "pd1", Name: "proj-d", Path: "/work/d", Sessions: []Session{d1}}}},
	}}
}

func TestRoomsLiveStatesSnapshotsAndArchived(t *testing.T) {
	d := &liveStatusDesktop{catalog: statusCatalog(StateWorking, StateIdle, StateError), ready: true}
	s, err := Open(filepath.Join(t.TempDir(), "db"), d)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	room, err := s.CreateRoom("live", map[string]MemberSpec{
		Codex: {SessionID: "c1"}, Agy: {SessionID: "a1"}, Dsh: {SessionID: "session-d1"},
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	// Runtime state must never be persisted in member snapshots.
	rows, err := s.db.Query("SELECT provider,snapshot FROM room_members WHERE room_id=?", room.ID)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var provider, raw string
		if err := rows.Scan(&provider, &raw); err != nil {
			t.Fatal(err)
		}
		var snap map[string]any
		if err := json.Unmarshal([]byte(raw), &snap); err != nil {
			t.Fatal(err)
		}
		if snap["state"] != nil || snap["state_detail"] != nil || strings.Contains(raw, "state") {
			t.Fatalf("%s snapshot persisted runtime state: %s", provider, raw)
		}
	}
	rows.Close()
	rooms, err := s.Rooms()
	if err != nil || len(rooms) != 1 {
		t.Fatal(rooms, err)
	}
	got := rooms[0].Members
	if got[Codex].State != StateWorking || got[Agy].State != StateIdle ||
		got[Dsh].State != StateError || got[Dsh].StateDetail != "最近回合执行失败" {
		t.Fatalf("live states: %+v", got)
	}
	// A title refresh updates durable metadata without writing transient state.
	d.update(func(c *Catalog) {
		c.Agents[0].Sessions[0].Title = "Renamed Codex"
		c.Agents[0].Projects[0].Sessions[0].Title = "Renamed Codex"
	})
	rooms, err = s.Rooms()
	if err != nil || rooms[0].Members[Codex].Title != "Renamed Codex" || rooms[0].Members[Codex].State != StateWorking {
		t.Fatalf("title refresh: %+v %v", rooms, err)
	}
	var raw string
	if err := s.db.QueryRow("SELECT snapshot FROM room_members WHERE room_id=? AND provider=?", room.ID, Codex).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(raw, "state") || !strings.Contains(raw, "Renamed Codex") {
		t.Fatalf("updated snapshot should have title but no transient state: %s", raw)
	}
	// Catalog unavailable wins with its own error detail.
	d.update(func(c *Catalog) {
		c.Agents[1].Available = false
		c.Agents[1].Error = "Sidecar 离线"
	})
	rooms, _ = s.Rooms()
	if rooms[0].Members[Agy].State != StateError || rooms[0].Members[Agy].StateDetail != "Sidecar 离线" {
		t.Fatalf("unavailable catalog: %+v", rooms[0].Members[Agy])
	}
	d.update(func(c *Catalog) {
		c.Agents[1].Available = true
		c.Agents[1].Error = ""
	})
	d.setReady(false)
	rooms, _ = s.Rooms()
	if rooms[0].Members[Agy].State != StateError || rooms[0].Members[Agy].StateDetail != "Antigravity 未就绪" {
		t.Fatalf("offline sidecar: %+v", rooms[0].Members[Agy])
	}
	d.setReady(true)
	// Archived rooms never expose runtime state.
	if err := s.Archive(room.ID); err != nil {
		t.Fatal(err)
	}
	rooms, _ = s.Rooms()
	for provider, member := range rooms[0].Members {
		if member.State != "" || member.StateDetail != "" {
			t.Fatalf("archived member %s kept state: %+v", provider, member)
		}
	}
}

func TestRoomsDeliveryStatusOverrides(t *testing.T) {
	d := &liveStatusDesktop{catalog: statusCatalog(StateIdle, StateIdle, StateIdle), ready: true}
	s, err := Open(filepath.Join(t.TempDir(), "db"), d)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	room, err := s.CreateRoom("deliveries", map[string]MemberSpec{Codex: {SessionID: "c1"}, Agy: {SessionID: "a1"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	insertMessage := func(key, sender, recipient, status, detail string, delivery bool) int64 {
		t.Helper()
		res, err := s.db.Exec(`INSERT INTO messages(room,sender,recipient,request_key,body,images,status,sent) VALUES(?,?,?,?,?,?,?,?)`,
			room.ID, sender, recipient, key, "body", "[]", status, 1000)
		if err != nil {
			t.Fatal(err)
		}
		id, _ := res.LastInsertId()
		if delivery {
			if _, err := s.db.Exec(`INSERT INTO deliveries(message_id,recipient,status,detail) VALUES(?,?,?,?)`, id, recipient, status, detail); err != nil {
				t.Fatal(err)
			}
		}
		return id
	}
	sendingID := insertMessage("send-codex", User, Codex, "sending", "", true)
	insertMessage("send-agy", User, Agy, "sending", "", true)
	d.setReady(false) // sending must override even Antigravity offline
	rooms, err := s.Rooms()
	if err != nil {
		t.Fatal(err)
	}
	if rooms[0].Members[Codex].State != StateWorking || rooms[0].Members[Codex].StateDetail != "" {
		t.Fatalf("sending should force working: %+v", rooms[0].Members[Codex])
	}
	if rooms[0].Members[Agy].State != StateWorking {
		t.Fatalf("sending should override offline error: %+v", rooms[0].Members[Agy])
	}
	d.setReady(true)
	if _, err := s.db.Exec("UPDATE deliveries SET status='failed',detail='最近投递失败测试' WHERE message_id=? AND recipient=?", sendingID, Codex); err != nil {
		t.Fatal(err)
	}
	rooms, _ = s.Rooms()
	if rooms[0].Members[Codex].State != StateError || rooms[0].Members[Codex].StateDetail != "最近投递失败测试" {
		t.Fatalf("failed delivery should mark idle agent as error: %+v", rooms[0].Members[Codex])
	}
	// A newer message from Codex resolves the failed-delivery error.
	if _, err := s.FromAgent(Codex, "c1", User, "codex-replied", "done"); err != nil {
		t.Fatal(err)
	}
	rooms, _ = s.Rooms()
	if rooms[0].Members[Codex].State != StateIdle || rooms[0].Members[Codex].StateDetail != "" {
		t.Fatalf("newer agent reply should clear delivery error: %+v", rooms[0].Members[Codex])
	}
	// Empty failure detail uses the default notice.
	insertMessage("failed-empty", User, Codex, "failed", "", true)
	rooms, _ = s.Rooms()
	if rooms[0].Members[Codex].State != StateError || rooms[0].Members[Codex].StateDetail != "最近一次投递失败" {
		t.Fatalf("empty failure detail fallback: %+v", rooms[0].Members[Codex])
	}
	// A working catalog state is not downgraded by an older failed delivery.
	d.update(func(c *Catalog) {
		c.Agents[0].Sessions[0].State = StateWorking
		c.Agents[0].Projects[0].Sessions[0].State = StateWorking
	})
	rooms, _ = s.Rooms()
	if rooms[0].Members[Codex].State != StateWorking || rooms[0].Members[Codex].StateDetail != "" {
		t.Fatalf("working should not be overridden by failed delivery: %+v", rooms[0].Members[Codex])
	}
}
