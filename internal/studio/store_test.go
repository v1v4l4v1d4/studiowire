package studio

import (
	"path/filepath"
	"testing"
)

type blocked struct{ started, resume chan struct{} }

func (d blocked) Sessions() Catalog {
	return Catalog{Codex: []Session{{ID: "c"}}, Agy: []Session{{ID: "a"}}}
}
func (d blocked) Ready() bool { return true }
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
	if _, err = s.send(room, Codex, Agy, "new", "text"); err != ErrMissing {
		t.Fatalf("stale room: %v", err)
	}
	ms, err := s.History(room.ID, 0)
	if err != nil || len(ms) != 1 || ms[0].Status != "unknown" {
		t.Fatal(ms, err)
	}
}
