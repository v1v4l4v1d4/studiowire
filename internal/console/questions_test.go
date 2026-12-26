package console

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/link"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type questionDesktop struct {
	artifactConsoleDesktop
	id     string
	answer string
}

func (d *questionDesktop) CodexPrompts(threads []string) map[string][]studio.Prompt {
	if len(threads) != 1 || threads[0] != "c1" || d.answer != "" {
		return nil
	}
	return map[string][]studio.Prompt{"c1": {{ID: d.id, Kind: "form", Blocking: true, Questions: []studio.Question{{Title: "Pick one", Custom: true}}}}}
}
func (d *questionDesktop) AnswerCodex(thread string, answer studio.Answer) error {
	if thread != "c1" || answer.ID != d.id || d.answer != "" {
		return studio.ErrExpiredPrompt
	}
	if len(answer.Answers) != 1 {
		return studio.ErrInvalidAnswer
	}
	if answer.Answers[0] == "lost" {
		return studio.ErrAnswerUnknown
	}
	d.answer = answer.Answers[0]
	return nil
}

func TestRoomPromptEndpoint(t *testing.T) {
	d := &questionDesktop{artifactConsoleDesktop: artifactConsoleDesktop{root: t.TempDir()}, id: uuid.NewString()}
	s, err := studio.Open(filepath.Join(t.TempDir(), "studio.db"), d)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	room, err := s.CreateRoom("test", map[string]studio.MemberSpec{studio.Codex: {SessionID: "c1"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	h := HTTP("0.0.0.0:0", "secret", s)
	path := "/api/rooms/" + room.ID + "/answers"
	if !link.Allowed("POST", path) || link.Allowed("GET", path) {
		t.Fatal("hub method")
	}
	headers := []ut.Header{{Key: "X-StudioWire", Value: "1"}, {Key: "Authorization", Value: "Bearer secret"}}
	post := func(id, answer string, code int) {
		t.Helper()
		data := fmt.Sprintf(`{"id":%q,"answers":[%q]}`, id, answer)
		r := ut.PerformRequest(h.Engine, "POST", path, &ut.Body{Body: strings.NewReader(data), Len: len(data)}, headers...)
		if r.Code != code {
			t.Fatalf("got %d expected %d: %s", r.Code, code, r.Body.String())
		}
	}
	has := func() bool {
		return strings.Contains(ut.PerformRequest(h.Engine, "GET", "/api/rooms", nil, headers...).Body.String(), "Pick one")
	}
	if !has() || !has() {
		t.Fatal("pending prompt disappeared on reconnect")
	}
	if r := ut.PerformRequest(h.Engine, "POST", path, nil); r.Code != 401 {
		t.Fatal(r.Code)
	}
	post("wrong", "A", 400)
	post(uuid.NewString(), "A", 409)
	post(d.id, " ", 400)
	post(d.id, "lost", 502)
	post(d.id, " A ", 200)
	post(d.id, "B", 409)
	if d.answer != "A" || has() {
		t.Fatal("stale answer")
	}
	d.answer = ""
	if err := s.Archive(room.ID); err != nil {
		t.Fatal(err)
	}
	if has() {
		t.Fatal("prompt exposed after archive")
	}
	post(d.id, "A", 404)
}
