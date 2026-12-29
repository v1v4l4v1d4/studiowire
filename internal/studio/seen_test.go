package studio

import (
	"path/filepath"
	"sync"
	"testing"
)

func TestSeenMigrationAndMonotonicCursor(t *testing.T) {
	path := filepath.Join(t.TempDir(), "studio.db")
	open := func() *Service {
		s, e := Open(path, &multiSessionDesktop{})
		if e != nil {
			t.Fatal(e)
		}
		return s
	}
	s := open()
	defer func() { s.Close() }()
	a, e := s.Create("first", "c1", "")
	if e != nil {
		t.Fatal(e)
	}
	b, e := s.Create("second", "c2", "")
	if e != nil {
		t.Fatal(e)
	}
	incoming := func(session, key string) int64 {
		t.Helper()
		m, e := s.FromAgent(Codex, session, User, key, "incoming")
		if e != nil {
			t.Fatal(e)
		}
		return m.ID
	}
	check := func(room string, seen int64) Room {
		t.Helper()
		r, err := s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=?", room))
		if err != nil || r.LastSeenID != seen {
			t.Fatalf("want seen %d, got %+v err %v", seen, r, err)
		}
		return r
	}
	first := incoming("c1", "i1")
	if _, err := s.FromUser(a.ID, Codex, "u1", "ok"); err != nil {
		t.Fatal(err)
	}
	check(a.ID, first)
	second := incoming("c2", "i2")
	if _, err := s.db.Exec("ALTER TABLE rooms DROP COLUMN last_seen_id"); err != nil {
		t.Fatal(err)
	}
	s.Close()
	s = open()
	check(a.ID, first)
	check(b.ID, second)
	x := incoming("c1", "i3")
	y := incoming("c1", "i4")
	other := incoming("c2", "i5")
	s.Close()
	s = open()
	before := check(a.ID, first)
	if v, err := s.MarkSeen(a.ID, x); err != nil || v != x {
		t.Fatal(v, err)
	}
	var wg sync.WaitGroup
	for _, target := range []int64{first, x, y, other, 1 << 62, x, first} {
		wg.Go(func() {
			if _, err := s.MarkSeen(a.ID, target); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if check(a.ID, y).Revision != before.Revision {
		t.Fatal("read invalidated message history")
	}
	check(b.ID, second)
	if _, err := s.FromUser(b.ID, Codex, "invalid", ""); err == nil {
		t.Fatal("empty body")
	}
	check(b.ID, second)
	if _, err := s.FromUser(b.ID, Codex, "send", "hello"); err != nil {
		t.Fatal(err)
	}
	check(b.ID, other)
	latest := incoming("c2", "i6")
	if _, err := s.FromUser(b.ID, Codex, "send", "hello"); err != nil {
		t.Fatal(err)
	}
	check(b.ID, other)
	if got, err := s.MarkSeen(b.ID, -1); err != nil || got != latest {
		t.Fatal(got, err)
	}
	if err := s.Archive(b.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.MarkSeen(b.ID, 0); err != ErrMissing {
		t.Fatal(err)
	}
}

func TestDeliveryErrorIsIndependentOfRuntime(t *testing.T) {
	d := &liveStatusDesktop{catalog: statusCatalog(StateWorking, StateIdle, StateIdle), ready: true}
	s, err := Open(filepath.Join(t.TempDir(), "db"), d)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	r, err := s.Create("test", "c1", "")
	if err != nil {
		t.Fatal(err)
	}
	m, err := s.FromUser(r.ID, Codex, "u1", "hi")
	if err != nil {
		t.Fatal(err)
	}
	get := func() Session {
		rooms, e := s.Rooms()
		if e != nil {
			t.Fatal(e)
		}
		return rooms[0].Members[Codex]
	}
	for _, status := range []string{"failed", "unknown"} {
		if _, err := s.db.Exec("UPDATE deliveries SET status=?,detail='check' WHERE message_id=?", status, m.ID); err != nil {
			t.Fatal(err)
		}
		if v := get(); !v.DeliveryError || v.State != StateWorking || v.DeliveryDetail != "check" {
			t.Fatal(v)
		}
	}
	d.update(func(c *Catalog) { c.Agents[0].Available = false; c.Agents[0].Error = "offline" })
	if v := get(); !v.DeliveryError || v.StateDetail != "offline" {
		t.Fatal(v)
	}
	if _, err := s.FromAgent(Codex, "c1", User, "i1", "next"); err != nil {
		t.Fatal(err)
	}
	if v := get(); v.DeliveryError || v.DeliveryDetail != "" || v.State != StateError {
		t.Fatal(v)
	}
}
