package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"math/rand/v2"
	"mime/multipart"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/v1v4l4v1d4/studiowire/internal/console"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func TestMediaAPI(t *testing.T) {
	s, d := fixture(t)
	h := console.HTTP("0.0.0.0:0", "secret", s)
	headers := []ut.Header{{Key: "X-StudioWire", Value: "1"}, {Key: "Authorization", Value: "Bearer secret"}}
	room, err := s.Create("media", "c1", "")
	if err != nil {
		t.Fatal(err)
	}
	msg, err := s.FromAgent(studio.Codex, "c1", studio.User, "intro", "hello")
	if err != nil {
		t.Fatal(err)
	}
	note, err := s.AddComment(room.ID, "note", studio.Selection{MessageID: msg.ID, Start: 1, End: 4, Quote: "ell", Text: "here"})
	if err != nil {
		t.Fatal(err)
	}
	fields := fmt.Sprintf(`{"key":"binary","to":"codex","body":"截图","comment_ids":[%d]}`, note.ID)
	post := func(metadata string, raw []byte, count, status int) studio.Message {
		t.Helper()
		var b bytes.Buffer
		w := multipart.NewWriter(&b)
		if err := w.WriteField("message", metadata); err != nil {
			t.Fatal(err)
		}
		for i := range count {
			f, err := w.CreateFormFile("images", fmt.Sprintf("原图-%d.png", i))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := f.Write(raw); err != nil {
				t.Fatal(err)
			}
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		r := ut.PerformRequest(h.Engine, "POST", "/api/rooms/"+room.ID+"/messages", &ut.Body{Body: &b, Len: b.Len()}, append(headers, ut.Header{Key: "Content-Type", Value: w.FormDataContentType()})...)
		if r.Code != status {
			t.Fatalf("POST: %d %s", r.Code, r.Body.String())
		}
		var result studio.Message
		if status == 200 {
			if err := json.Unmarshal(r.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
		}
		return result
	}
	bad := []byte("plain text")
	post(fields, bad, 1, 400)
	post(fields, nil, 0, 400)
	post(fields, nil, 10, 400)
	post(fields, make([]byte, studio.MaxImageBytes+1), 1, 400)
	img := image.NewNRGBA(image.Rect(0, 0, 320, 1024))
	rng := rand.New(rand.NewPCG(1, 2))
	for i := range img.Pix {
		img.Pix[i] = byte(rng.Uint32())
		if i%4 == 3 {
			img.Pix[i] = 255
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	post(`{"from":"codex","key":"impersonate"}`, buf.Bytes(), 1, 400)
	result := post(fields, buf.Bytes(), 2, 200)
	if len(result.Images) != 2 || result.Images[1].Name != "原图-1.png" || len(result.Batch) != 1 || result.Batch[0].ID != note.ID {
		t.Fatalf("lost attachment metadata: %+v", result)
	}
	if repeat := post(fields, buf.Bytes(), 2, 200); repeat.ID != result.ID || len(d.sent) != 1 || !strings.Contains(d.sent[0].body, result.Images[0].Path) {
		t.Fatal("repeat delivery or missing agent path")
	}
	item := result.Images[0]
	url := "/api/media/" + item.ID
	if r := ut.PerformRequest(h.Engine, "GET", url+"?thumb=1", nil); r.Code != 401 {
		t.Fatal("unauthorized thumbnail", r.Code)
	}
	get := func(query string, status int) []byte {
		t.Helper()
		r := ut.PerformRequest(h.Engine, "GET", url+query, nil, headers...)
		if r.Code != status {
			t.Fatalf("GET: %d", r.Code)
		}
		return r.Body.Bytes()
	}
	thumb := get("?thumb=1", 200)
	cfg, format, err := image.DecodeConfig(bytes.NewReader(thumb))
	if err != nil || format != "jpeg" || cfg.Height != 512 || cfg.Width != 160 || len(thumb) >= buf.Len() {
		t.Fatalf("preview: %v %s %v bytes=%d", cfg, format, err, len(thumb))
	}
	if !bytes.Equal(get("", 200), buf.Bytes()) {
		t.Fatal("original changed")
	}
	cache := filepath.Join(filepath.Dir(filepath.Dir(item.Path)), ".thumbs", item.ID+".thumb")
	old := time.Unix(10000, 0)
	if err := os.Chtimes(cache, old, old); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(get("?thumb=1", 200), thumb) {
		t.Fatal("different preview")
	}
	if st, err := os.Stat(cache); err != nil || !st.ModTime().Equal(old) {
		t.Fatal("preview was regenerated")
	}
	if err := s.Archive(room.ID); err != nil {
		t.Fatal(err)
	}
	get("?thumb=1", 200)
	if err := s.Delete(room.ID); err != nil {
		t.Fatal(err)
	}
	get("?thumb=1", 404)
	if _, err := os.Stat(cache); !os.IsNotExist(err) {
		t.Fatal("preview survived deletion")
	}
}
