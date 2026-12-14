package studio

import (
	"path/filepath"
	"testing"
	"time"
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

func TestWebSessionLifecycle(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db")
	open := func() *Service {
		s, err := Open(path, nil)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	start := time.Now()
	s := open()
	for _, remember := range []bool{true, false} {
		id := []byte{0}
		if remember {
			id[0] = 1
		}
		if err := s.NewWebSession(id, remember, start); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = open()
	defer s.Close()
	check := func(id byte, after time.Duration, want WebSession) {
		t.Helper()
		if got, err := s.WebSession([]byte{id}, start.Add(after)); err != nil || got != want {
			t.Fatalf("at %v: got %+v, %v, want %+v", after, got, err, want)
		}
	}
	check(0, time.Hour, WebSession{Valid: true})
	check(0, day, WebSession{})
	check(1, time.Hour, WebSession{Valid: true, Remembered: true})
	check(1, RememberFor-day, WebSession{Valid: true, Remembered: true, Renewed: true})
	check(1, RememberFor-day+time.Second, WebSession{Valid: true, Remembered: true})
	check(1, RememberFor+day, WebSession{Valid: true, Remembered: true, Renewed: true})
	check(1, RememberFor*2+day, WebSession{})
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
