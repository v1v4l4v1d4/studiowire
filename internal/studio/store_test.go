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
}

func (d *multiSessionDesktop) Sessions() Catalog {
	return Catalog{
		Codex: []Session{{ID: "c1"}, {ID: "c2"}},
		Agy:   []Session{{ID: "a1"}, {ID: "a2"}},
	}
}
func (d *multiSessionDesktop) Ready() bool { return true }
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
