package studio

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestCommentLifecycleAndBatch(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db")
	d := &multiSessionDesktop{}
	s, err := Open(path, d)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { s.Close() }()
	room, err := s.Create("first", "c1", "a1")
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.Create("second", "c2", "a2")
	if err != nil {
		t.Fatal(err)
	}
	m, err := s.FromAgent(Codex, "c1", User, "msg", "🍎重复\n重复\n下文")
	if err != nil {
		t.Fatal(err)
	}
	sel := Selection{MessageID: m.ID, Start: 5, End: 10, Quote: "重复\n下文", Text: "展开这段"}
	if _, err := s.AddComment(other.ID, "wrong", sel); err == nil {
		t.Fatal("foreign message")
	}
	for _, bad := range []Selection{
		{MessageID: m.ID, Start: 0, End: 1, Quote: "�", Text: "half"},
		{MessageID: m.ID, Start: 1, End: 2, Quote: "�", Text: "half"},
		{MessageID: m.ID, Start: 5, End: 7, Quote: "错误", Text: "x"},
		{MessageID: m.ID, Start: 5, End: 10, Quote: sel.Quote, Text: " "},
		{MessageID: m.ID, Start: -1, End: 1, Quote: "🍎", Text: "x"},
	} {
		if _, err := s.AddComment(room.ID, "bad", bad); err == nil {
			t.Fatal(bad)
		}
	}
	a, err := s.AddComment(room.ID, "a", sel)
	if err != nil || a.Line != 2 || a.LastLine != 3 {
		t.Fatal(a, err)
	}
	if again, err := s.AddComment(room.ID, "a", sel); err != nil || again != a {
		t.Fatal(again, err)
	}
	b, err := s.AddComment(room.ID, "b", Selection{MessageID: m.ID, Start: 5, End: 7, Quote: "重复", Text: "请举例"})
	if err != nil {
		t.Fatal(err)
	}
	if len(d.delivered) != 0 {
		t.Fatal("saving delivered a message")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(path, d)
	if err != nil {
		t.Fatal(err)
	}
	ms, err := s.History(room.ID, 0)
	if err != nil || len(ms) != 1 || len(ms[0].Comments) != 2 || ms[0].Comments[0] != a {
		t.Fatal(ms, err)
	}
	send := func(room, key string, ids ...int64) (Message, error) {
		return s.FromUserWithComments(room, Codex, key, "", nil, ids)
	}
	if _, err := send(other.ID, "foreign", a.ID); err == nil {
		t.Fatal("foreign comment sent")
	}
	if _, err := send(room.ID, "dupe", b.ID, b.ID); err == nil {
		t.Fatal("duplicate comment")
	}
	sent, err := send(room.ID, "reply", b.ID, a.ID)
	if err != nil || len(sent.Batch) != 2 || sent.Batch[0] != b || len(d.delivered) != 1 {
		t.Fatal(sent, d.delivered, err)
	}
	for _, piece := range []string{"Codex 的消息 #1", "第 2–3 行", "展开这段", "请举例", "重复"} {
		if !strings.Contains(d.delivered[0], piece) {
			t.Fatal(d.delivered)
		}
	}
	if s.DeleteComment(other.ID, a.ID) == nil {
		t.Fatal("foreign delete")
	}
	if err := s.DeleteComment(room.ID, a.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := send(room.ID, "reply", b.ID, a.ID); err != nil || len(d.delivered) != 1 {
		t.Fatal("retry", err)
	}
	if _, err := send(room.ID, "reply", b.ID); err != ErrReuse {
		t.Fatal(err)
	}
	if _, err := send(room.ID, "gone", a.ID); err == nil {
		t.Fatal("deleted comment sent")
	}
	ms, err = s.History(room.ID, 0)
	if err != nil || len(ms) != 2 || len(ms[0].Comments) != 1 || len(ms[1].Batch) != 2 {
		t.Fatal(ms, err)
	}
	if err = s.Archive(room.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AddComment(room.ID, "archive", sel); err == nil || s.DeleteComment(room.ID, b.ID) == nil {
		t.Fatal("archived room writable")
	}
	if err = s.Delete(room.ID); err != nil {
		t.Fatal(err)
	}
	var n int
	if err = s.db.QueryRow("SELECT (SELECT count(*) FROM comments)+(SELECT count(*) FROM comment_batches)").Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
}
