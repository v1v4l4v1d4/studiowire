package console

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/v1v4l4v1d4/studiowire/internal/link"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func TestCommentUpdateEndpoint(t *testing.T) {
	s, err := studio.Open(filepath.Join(t.TempDir(), "studio.db"), artifactConsoleDesktop{root: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	room, err := s.Create("notes", "c1", "")
	if err != nil {
		t.Fatal(err)
	}
	msg, err := s.FromAgent(studio.Codex, "c1", studio.User, "msg", "🍎\n原文")
	if err != nil {
		t.Fatal(err)
	}
	note, err := s.AddComment(room.ID, "note", studio.Selection{MessageID: msg.ID, Start: 3, End: 5, Quote: "原文", Text: "初稿"})
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/rooms/" + room.ID + "/comments/update"
	if !link.Allowed("POST", path) || link.Allowed("GET", path) || link.Allowed("POST", path+"/extra") {
		t.Fatal("unexpected Hub forwarding rules")
	}
	h := HTTP("0.0.0.0:0", "secret", s)
	if res := ut.PerformRequest(h.Engine, "POST", path, nil); res.Code != 401 {
		t.Fatal("missing credentials", res.Code)
	}
	post := func(data string, status int) string {
		t.Helper()
		res := ut.PerformRequest(h.Engine, "POST", path, &ut.Body{Body: strings.NewReader(data), Len: len(data)},
			ut.Header{Key: "X-StudioWire", Value: "1"}, ut.Header{Key: "Authorization", Value: "Bearer secret"},
			ut.Header{Key: "Accept-Language", Value: "en"})
		if res.Code != status {
			t.Fatalf("got %d, want %d: %s", res.Code, status, res.Body.String())
		}
		return res.Body.String()
	}
	post(fmt.Sprintf(`{"id":%d,"text":"other","start":0}`, note.ID), 400)
	if !strings.Contains(post(fmt.Sprintf(`{"id":%d,"text":" "}`, note.ID), 400), "Enter a comment") {
		t.Fatal("expected localized validation failure")
	}
	data := fmt.Sprintf(`{"id":%d,"text":" 修订稿 "}`, note.ID)
	var got studio.Comment
	note.Text = "修订稿"
	if err := json.Unmarshal([]byte(post(data, 200)), &got); err != nil || got != note {
		t.Fatalf("updated comment: %+v, %v", got, err)
	}
	if err := s.DeleteComment(room.ID, note.ID); err != nil {
		t.Fatal(err)
	}
	post(data, 404)
}
