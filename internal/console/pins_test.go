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

func TestPinEndpoints(t *testing.T) {
	s, err := studio.Open(filepath.Join(t.TempDir(), "studio.db"), artifactConsoleDesktop{root: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	room, err := s.Create("pins", "c1", "")
	if err != nil {
		t.Fatal(err)
	}
	h := HTTP("0.0.0.0:0", "key", s)
	path := "/api/rooms/" + room.ID + "/pins"
	for _, suffix := range []string{"", "/delete", "/reorder"} {
		route := path + suffix
		if !link.Allowed("POST", route) || link.Allowed("GET", route) || link.Allowed("POST", route+"/anything") {
			t.Fatal(route)
		}
		if got := ut.PerformRequest(h.Engine, "POST", route, nil); got.Code != 401 {
			t.Fatal(got.Code)
		}
	}
	post := func(suffix, data string, status int) studio.Room {
		t.Helper()
		res := ut.PerformRequest(h.Engine, "POST", path+suffix, &ut.Body{Body: strings.NewReader(data), Len: len(data)}, ut.Header{Key: "X-StudioWire", Value: "1"}, ut.Header{Key: "Authorization", Value: "Bearer key"}, ut.Header{Key: "Accept-Language", Value: "en"})
		if res.Code != status {
			t.Fatalf("%s %d: %s", suffix, res.Code, res.Body.String())
		}
		var got studio.Room
		if status == 200 {
			if err := json.Unmarshal([]byte(res.Body.String()), &got); err != nil || got.ID != room.ID {
				t.Fatal(res.Body.String(), err)
			}
		} else if strings.Contains(res.Body.String(), "书签") {
			t.Fatal("untranslated pin error")
		}
		return got
	}
	post("", `{"target_type":"artifact","path":" "}`, 400)
	post("", `{"target_type":"artifact","path":"a","position":4}`, 400)
	post("", `{"target_type":"artifact","path":"a.mp3"}`, 200)
	two := post("", `{"target_type":"artifact","path":"b.md","title":"Project"}`, 200)
	if len(two.Pins) != 2 || two.Pins[0].Kind != "audio" || two.Pins[1].Title != "Project" {
		t.Fatal(two)
	}
	id := two.Pins[1].ID
	ordered := post("/reorder", fmt.Sprintf(`{"ids":[%d]}`, id), 200)
	if ordered.Pins[0].ID != id {
		t.Fatal(ordered)
	}
	left := post("/delete", fmt.Sprintf(`{"id":%d}`, id), 200)
	if len(left.Pins) != 1 || left.Pins[0].Path != "a.mp3" {
		t.Fatal(left)
	}
	if err := s.Archive(room.ID); err != nil {
		t.Fatal(err)
	}
	post("/reorder", `{"ids":[]}`, 404)
}
