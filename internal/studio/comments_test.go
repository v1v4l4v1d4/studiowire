package studio

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestUpdateCommentPreservesAnchorAndSentBatch(t *testing.T) {
	s, d, room, _, project := openArtifactTest(t)
	writeArtifactFixture(t, project, "shot.png", "image")
	msg, err := s.FromAgent(Codex, "c1", User, "source", "See shot.png")
	if err != nil {
		t.Fatal(err)
	}
	comment, err := s.AddComment(room.ID, "region", Selection{
		MessageID: msg.ID, Quote: "corner", Text: "before", TargetKind: "image",
		TargetPath: "shot.png", TargetMeta: `{"x":0.2,"y":0.1,"w":0.3,"h":0.4}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	send := func(key string) Message {
		t.Helper()
		m, err := s.FromUserWithComments(room.ID, Codex, key, "", nil, []int64{comment.ID})
		if err != nil || len(m.Batch) != 1 {
			t.Fatalf("send: %+v %v", m, err)
		}
		return m
	}
	send("original")
	revision := func() int64 {
		t.Helper()
		rooms, err := s.Rooms()
		if err != nil || len(rooms) != 1 {
			t.Fatal(rooms, err)
		}
		return rooms[0].Revision
	}
	before := revision()
	for _, bad := range []string{"", "  \n", "a\x00b", strings.Repeat("🍏", 4001)} {
		if _, err := s.UpdateComment(room.ID, comment.ID, bad); err == nil {
			t.Fatal("accepted invalid comment")
		}
	}
	if _, err := s.UpdateComment("other", comment.ID, "wrong room"); err != ErrMissing {
		t.Fatal("foreign update", err)
	}
	if revision() != before {
		t.Fatal("failed edits changed the revision")
	}
	want := comment
	want.Text = strings.Repeat("🍏", 4000)
	for range 2 {
		got, err := s.UpdateComment(room.ID, comment.ID, "  "+want.Text+"\n")
		if err != nil || got != want || revision() != before+1 {
			t.Fatal("expected one in-place edit, including on retry", err)
		}
	}
	history, err := s.History(room.ID, 0)
	if err != nil || len(history) != 2 || len(history[0].Comments) != 1 || history[0].Comments[0] != want ||
		len(history[1].Batch) != 1 || history[1].Batch[0] != comment {
		t.Fatal("live comment or frozen snapshot mismatch", err)
	}
	if send("original").Batch[0] != comment || len(d.delivered) != 1 {
		t.Fatal("edit changed an earlier delivery")
	}
	if send("updated").Batch[0] != want || len(d.delivered) != 2 || !strings.Contains(d.delivered[1], want.Text) {
		t.Fatal("new delivery missed the edit")
	}
	if err := s.Archive(room.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpdateComment(room.ID, comment.ID, "archived"); err != ErrMissing {
		t.Fatal("archived update", err)
	}
}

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
