package studio

import (
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"
)

func TestPinLifecycle(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db")
	d := &artifactTestDesktop{root: t.TempDir()}
	s, err := Open(path, d)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { s.Close() }()
	r, err := s.Create("one", "c1", "")
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.Create("two", "", "a1")
	if err != nil {
		t.Fatal(err)
	}
	m, err := s.FromAgent(Codex, "c1", User, "doc", "  \n  first line \n other")
	if err != nil {
		t.Fatal(err)
	}
	msg := Pin{TargetType: "message", MessageID: m.ID, Kind: "web"}
	if _, err = s.AddPin(other.ID, msg); err == nil {
		t.Fatal("cross-room message")
	}
	for _, p := range []Pin{{}, {TargetType: "message"}, {TargetType: "message", MessageID: 999}, {TargetType: "artifact", Path: "   "}, {TargetType: "artifact", Path: "a\x00b"}, {TargetType: "artifact", Path: strings.Repeat("路", 2001)}} {
		if _, err = s.AddPin(r.ID, p); err == nil {
			t.Fatal("invalid pin", p.TargetType)
		}
	}
	add := func(p Pin) Room {
		t.Helper()
		got, e := s.AddPin(r.ID, p)
		if e != nil {
			t.Fatal(e)
		}
		return got
	}
	first := add(msg)
	a := first.Pins[0]
	if a.Kind != "message" || a.Title != "Codex #1 first line" || a.Sender != Codex || a.Position != 0 || a.Time <= 0 {
		t.Fatal(a)
	}
	if dup := add(msg); dup.Revision != first.Revision || !slices.Equal(dup.Pins, first.Pins) {
		t.Fatal(dup)
	}
	src := Pin{TargetType: "artifact", Path: "  /demo/Test.go ", Kind: "?", MessageID: m.ID, Sender: Codex, Line: 2, EndLine: 4, MediaID: "id"}
	second := add(src)
	b := second.Pins[1]
	if b.Kind != "code" || b.Path != "/demo/Test.go" || b.Title != "Test.go" || b.MessageID != m.ID || b.Line != 2 || b.EndLine != 4 || b.MediaID != "id" || b.Sender != Codex || second.Revision != first.Revision+1 {
		t.Fatal(b)
	}
	src.Title = "repeated"
	if dup := add(src); !slices.Equal(dup.Pins, second.Pins) || dup.Revision != second.Revision {
		t.Fatal(dup)
	}
	foreign, err := s.AddPin(other.ID, src)
	if err != nil || len(foreign.Pins) != 1 {
		t.Fatal(foreign, err)
	}
	third := add(Pin{TargetType: "artifact", Path: "https://test.invalid/a.md"})
	c := third.Pins[2]
	if c.Title != "test.invalid/a.md" || c.Kind != "web" {
		t.Fatal(c)
	}
	got, err := s.ReorderPins(r.ID, []int64{foreign.Pins[0].ID, c.ID, c.ID, -1})
	if err != nil || len(got.Pins) != 3 || got.Revision <= third.Revision {
		t.Fatal(got, err)
	}
	for i, id := range []int64{c.ID, a.ID, b.ID} {
		if got.Pins[i].ID != id || got.Pins[i].Position != i {
			t.Fatal(got.Pins)
		}
	}
	dup, err := s.DeletePin(r.ID, foreign.Pins[0].ID)
	if err != nil || dup.Revision != got.Revision || !slices.Equal(dup.Pins, got.Pins) {
		t.Fatal(dup, err)
	}
	renamed, err := s.Rename(r.ID, "renamed")
	if err != nil || !slices.Equal(renamed.Pins, got.Pins) {
		t.Fatal(renamed, err)
	}
	updated, err := s.UpdateMembers(r.ID, map[string]MemberSpec{Codex: {SessionID: "c1"}}, "")
	if err != nil || !slices.Equal(updated.Pins, got.Pins) {
		t.Fatal(updated, err)
	}
	gone, err := s.DeletePin(r.ID, a.ID)
	if err != nil || gone.Revision != got.Revision+1 || len(gone.Pins) != 2 {
		t.Fatal(gone, err)
	}
	if again, err := s.DeletePin(r.ID, a.ID); err != nil || again.Revision != gone.Revision {
		t.Fatal(again, err)
	}
	if err = s.Archive(r.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = s.AddPin(r.ID, msg); err != ErrMissing {
		t.Fatal("archived add", err)
	}
	if _, err = s.DeletePin(r.ID, c.ID); err != ErrMissing {
		t.Fatal("archived delete", err)
	}
	if _, err = s.ReorderPins(r.ID, nil); err != ErrMissing {
		t.Fatal("archived reorder", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path, d)
	if err != nil {
		t.Fatal(err)
	}
	s = reopened
	rooms, err := s.Rooms()
	if err != nil || len(rooms) != 2 || !slices.Equal(rooms[0].Pins, foreign.Pins) || !rooms[1].Archived || !slices.Equal(rooms[1].Pins, gone.Pins) {
		t.Fatal(rooms, err)
	}
	if err = s.Delete(r.ID); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = s.db.QueryRow("SELECT count(*) FROM room_pins").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
}

func TestPinConcurrencyAndTypes(t *testing.T) {
	s, _, r, _, _ := openArtifactTest(t)
	for path, want := range map[string]string{"x.md": "doc", "file.Docx": "doc", "test.tsv": "doc", "x.HTML": "web", "photo.svg": "image", "app.ico": "image", "x.jpg": "image", "a.webm": "video", "s.FlAc": "audio", "x.py": "code"} {
		if got := pinArtifactKind(path); got != want {
			t.Errorf("%s: %s", path, got)
		}
	}
	p := Pin{TargetType: "artifact", Path: strings.Repeat("🐈", 2000), Kind: "image"}
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got, err := s.AddPin(r.ID, p)
			if err != nil || len(got.Pins) != 1 || got.Pins[0].Kind != "image" || utf8.RuneCountInString(got.Pins[0].Title) != 120 || got.Revision != r.Revision+1 {
				t.Error(got.Revision, err)
			}
		}()
	}
	wg.Wait()
}
