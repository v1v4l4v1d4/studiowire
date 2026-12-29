package console

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

type pollingDesktop struct {
	artifactConsoleDesktop
	state, detail, prompt string
	ready                 bool
}

func (d *pollingDesktop) Ready() bool { return d.ready }
func (d *pollingDesktop) Sessions() studio.Catalog {
	c := d.artifactConsoleDesktop.Sessions()
	s := &c.Agents[0].Projects[0].Sessions[0]
	s.State = d.state
	s.StateDetail = d.detail
	return c
}
func (d *pollingDesktop) CodexPrompts([]string) map[string][]studio.Prompt {
	if d.prompt == "" {
		return nil
	}
	return map[string][]studio.Prompt{"c1": {{ID: d.prompt, Kind: "async"}}}
}
func (d *pollingDesktop) AnswerCodex(thread string, a studio.Answer) error {
	if d.prompt != a.ID {
		return studio.ErrExpiredPrompt
	}
	d.prompt = ""
	return nil
}

func TestRoomDigestAndSeen(t *testing.T) {
	d := &pollingDesktop{artifactConsoleDesktop: artifactConsoleDesktop{root: t.TempDir()}}
	s, e := studio.Open(filepath.Join(t.TempDir(), "db"), d)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	room, e := s.Create("test", "c1", "")
	if e != nil {
		t.Fatal(e)
	}
	h := HTTP("0.0.0.0:0", "secret", s)
	path := "/api/rooms/" + room.ID + "/seen"
	headers := []ut.Header{{Key: "Authorization", Value: "Bearer secret"}, {Key: "X-StudioWire", Value: "1"}, {Key: "Accept-Language", Value: "en-US"}}
	if ut.PerformRequest(h.Engine, "POST", path, nil).Code != 401 {
		t.Fatal("missing auth")
	}
	digest := ""
	poll := func(changed bool, seen int64) {
		t.Helper()
		res := ut.PerformRequest(h.Engine, "GET", "/api/rooms?digest="+digest, nil, headers...)
		var got struct {
			Rooms              []studio.Room
			Unchanged, Sidecar bool
			Digest             string
			Binary             bool `json:"binary_upload"`
		}
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &got) != nil || got.Unchanged == changed || got.Digest == "" || changed == (got.Digest == digest) {
			t.Fatal(res.Body.String())
		}
		if changed {
			if len(got.Rooms) != 1 || got.Rooms[0].LastSeenID != seen || got.Sidecar != d.ready || !got.Binary {
				t.Fatal(got)
			}
		} else if got.Rooms != nil || res.Body.Len() > 64 {
			t.Fatal(res.Body.String())
		}
		digest = got.Digest
	}
	post := func(data string, code int) {
		t.Helper()
		r := ut.PerformRequest(h.Engine, "POST", path, &ut.Body{Body: strings.NewReader(data), Len: len(data)}, headers...)
		if r.Code != code {
			t.Fatal(r.Code, r.Body.String())
		}
	}
	poll(true, 0)
	poll(false, 0)
	headers[2].Value = "zh-CN"
	poll(true, 0)
	d.ready = true
	poll(true, 0)
	d.state = "working"
	poll(true, 0)
	d.detail = "test"
	poll(true, 0)
	d.prompt = uuid.NewString()
	poll(true, 0)
	poll(false, 0)
	if _, err := s.AddPin(room.ID, studio.Pin{TargetType: "artifact", Path: "/tmp/example.md"}); err != nil {
		t.Fatal(err)
	}
	poll(true, 0)
	poll(false, 0)
	incoming := func(key string) int64 {
		m, e := s.FromAgent(studio.Codex, "c1", studio.User, key, "hello")
		if e != nil {
			t.Fatal(e)
		}
		return m.ID
	}
	id := incoming("a")
	poll(true, 0)
	post(`{"id":"1"}`, 400)
	poll(false, 0)
	post(`{"id":9999}`, 200)
	poll(true, id)
	post("{}", 200)
	poll(false, id)
	next := incoming("b")
	poll(true, id)
	post("{}", 200)
	poll(true, next)
	for i, dismiss := range []bool{true, false} {
		d.prompt = uuid.NewString()
		mid := incoming([]string{"dismiss", "answer"}[i])
		a := studio.Answer{ID: d.prompt, Dismiss: dismiss}
		if !dismiss {
			a.Answers = []string{"ok"}
		}
		if err := s.Answer(room.ID, a); err != nil {
			t.Fatal(err)
		}
		poll(true, mid)
		poll(false, mid)
	}
	if e := s.Archive(room.ID); e != nil {
		t.Fatal(e)
	}
	post("{}", 404)
}
