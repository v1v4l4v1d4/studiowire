package studio

import (
	"bytes"
	"encoding/base64"
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

func minimalMP4() []byte {
	// 24-byte valid ftypisom box
	return []byte{
		0x00, 0x00, 0x00, 0x18,
		'f', 't', 'y', 'p',
		'i', 's', 'o', 'm',
		0x00, 0x00, 0x02, 0x00,
		'i', 's', 'o', 'm',
		'm', 'p', '4', '1',
	}
}

func minimalMOV() []byte {
	return []byte{
		0x00, 0x00, 0x00, 0x14,
		'f', 't', 'y', 'p',
		'q', 't', ' ', ' ',
		0x20, 0x05, 0x03, 0x00,
		'q', 't', ' ', ' ',
	}
}

func minimalWebM() []byte {
	return []byte("\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\xf7\x81\x01\x42\xf2\x81\x04\x42\xf3\x81\x08\x42\x82\x84webm\x42\x87\x81\x02\x42\x85\x81\x02")
}

func TestDocumentAndVideoAttachmentsLifecycle(t *testing.T) {
	d := &multiSessionDesktop{}
	s, err := Open(filepath.Join(t.TempDir(), "db"), d)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	room, err := s.Create("attachments", "c1", "a1")
	if err != nil {
		t.Fatal(err)
	}

	const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	pngRaw, _ := base64.StdEncoding.DecodeString(png1x1)
	mdRaw := []byte("# 规格说明\n\n支持图片、文档、视频正方形附件。\n")
	htmlRaw := []byte("<!doctype html><title>Demo</title><p>Hello</p>")
	pdfRaw := []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n")
	mp4Raw := minimalMP4()
	webmRaw := minimalWebM()
	movRaw := minimalMOV()

	// 1. Mixed batch: image + markdown + html + pdf + mp4 + webm + mov
	msg, err := s.FromUser(
		room.ID,
		Codex,
		"mixed-1",
		"请查看这批附件",
		ImageUpload{Name: "截图.png", Raw: pngRaw},
		ImageUpload{Name: "需求说明.md", Raw: mdRaw},
		ImageUpload{Name: "原型预览.html", Raw: htmlRaw},
		ImageUpload{Name: "验收单.pdf", Raw: pdfRaw},
		ImageUpload{Name: "录屏压缩.mp4", Raw: mp4Raw},
		ImageUpload{Name: "片段.webm", Raw: webmRaw},
		ImageUpload{Name: "原片.mov", Raw: movRaw},
	)
	if err != nil {
		t.Fatalf("FromUser mixed attachments: %v", err)
	}
	if len(msg.Images) != 7 {
		t.Fatalf("expected 7 attachments, got %d", len(msg.Images))
	}

	wantKinds := []string{
		AttachmentImage,
		AttachmentDocument,
		AttachmentDocument,
		AttachmentDocument,
		AttachmentVideo,
		AttachmentVideo,
		AttachmentVideo,
	}
	for i, want := range wantKinds {
		if msg.Images[i].Kind != want {
			t.Fatalf("attachment[%d] (%s) kind = %q, want %q", i, msg.Images[i].Name, msg.Images[i].Kind, want)
		}
	}

	// Verify wire prompt delivered to Codex contains mixed header, saved paths, and original document/video names.
	if len(d.delivered) != 1 {
		t.Fatalf("expected 1 delivery, got %d", len(d.delivered))
	}
	wire := d.delivered[0]
	if !strings.Contains(wire, "附带附件已保存在本机，可直接读取查看：") {
		t.Fatalf("missing mixed attachment header: %q", wire)
	}
	for _, item := range msg.Images {
		if !strings.Contains(wire, item.Path) {
			t.Fatalf("wire prompt missing path %s: %q", item.Path, wire)
		}
	}
	if !strings.Contains(wire, "(需求说明.md)") || !strings.Contains(wire, "(录屏压缩.mp4)") {
		t.Fatalf("wire prompt missing original display filenames: %q", wire)
	}

	// Verify History reloads Kind accurately and Media() / Artifact() serve safely.
	hist, err := s.History(room.ID, 0)
	if err != nil || len(hist) != 1 || len(hist[0].Images) != 7 {
		t.Fatalf("History: %+v %v", hist, err)
	}
	for i, want := range wantKinds {
		if hist[0].Images[i].Kind != want {
			t.Fatalf("history[%d] kind = %q, want %q", i, hist[0].Images[i].Kind, want)
		}
	}

	// HTML attachment must NOT be served as executable text/html from Media(),
	// while Artifact() still previews it as sandboxed kind="html".
	htmlDay, htmlFile, _ := strings.Cut(msg.Images[2].ID, "/")
	if data, mimeType, err := s.Media(htmlDay, htmlFile, false); err != nil || mimeType != "application/octet-stream" || !bytes.Equal(data, htmlRaw) {
		t.Fatalf("HTML Media() unsafe or mismatched: mime=%q err=%v", mimeType, err)
	}
	if _, _, err := s.Media(htmlDay, htmlFile, true); !errors.Is(err, ErrMissing) {
		t.Fatalf("non-image thumb request should return ErrMissing, got %v", err)
	}
	if art, err := s.Artifact(room.ID, "media/"+msg.Images[2].ID, User); err != nil || art.Kind != "html" || art.Content != string(htmlRaw) {
		t.Fatalf("HTML Artifact(): %+v %v", art, err)
	}
	if art, err := s.Artifact(room.ID, "media/"+msg.Images[1].ID, User); err != nil || art.Kind != "markdown" || art.Content != string(mdRaw) {
		t.Fatalf("Markdown Artifact(): %+v %v", art, err)
	}
	if art, err := s.Artifact(room.ID, "media/"+msg.Images[4].ID, User); err != nil || art.Kind != "video" {
		t.Fatalf("MP4 Artifact(): %+v %v", art, err)
	}
	if art, err := s.Artifact(room.ID, "media/"+msg.Images[3].ID, User); err != nil || art.Kind != "unsupported" {
		t.Fatalf("PDF Artifact() metadata fallback: %+v %v", art, err)
	}

	// 2. Reject invalid binary blobs and non-video ISO-BMFF brands (HEIC).
	heic := []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'h', 'e', 'i', 'c', 0, 0, 0, 0, 'm', 'i', 'f', '1', 'h', 'e', 'i', 'c'}
	if _, err := s.FromUser(room.ID, Codex, "bad-heic", "", ImageUpload{Name: "photo.heic", Raw: heic}); err == nil {
		t.Fatal("expected HEIC binary to be rejected")
	}
	elf := []byte{0x7f, 'E', 'L', 'F', 0x02, 0x01, 0x01, 0x00}
	if _, err := s.FromUser(room.ID, Codex, "bad-bin", "", ImageUpload{Name: "app.bin", Raw: elf}); err == nil {
		t.Fatal("expected arbitrary binary to be rejected")
	}

	// 3. Video allows >10MB up to 20MB, while document >10MB is rejected.
	vid12MB := make([]byte, 12<<20)
	copy(vid12MB, mp4Raw)
	vidMsg, err := s.FromUser(room.ID, Codex, "vid-12mb", "", ImageUpload{Name: "clip.mp4", Raw: vid12MB})
	if err != nil || len(vidMsg.Images) != 1 || vidMsg.Images[0].Kind != AttachmentVideo {
		t.Fatalf("12MB compressed video should succeed: %+v %v", vidMsg, err)
	}
	doc11MB := bytes.Repeat([]byte("a"), 11<<20)
	if _, err := s.FromUser(room.ID, Codex, "doc-11mb", "", ImageUpload{Name: "huge.txt", Raw: doc11MB}); err == nil || !strings.Contains(err.Error(), "10MB") {
		t.Fatalf("expected >10MB document error, got %v", err)
	}
	vid21MB := make([]byte, 21<<20)
	copy(vid21MB, mp4Raw)
	if _, err := s.FromUser(room.ID, Codex, "vid-21mb", "", ImageUpload{Name: "huge.mp4", Raw: vid21MB}); err == nil || !strings.Contains(err.Error(), "20MB") {
		t.Fatalf("expected >20MB video error, got %v", err)
	}

	// 4. Audio attachments (MP3, WAV, M4A, OGG, FLAC, AAC), anti-spoofing, delivery prompt, and Artifact() + comments.
	wavRaw := append([]byte("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x44\xac\x00\x00\x88\x58\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00"), 0, 0)
	mp3Raw := []byte{'I', 'D', '3', 3, 0, 0, 0, 0, 0, 0, 0xFF, 0xFB, 0x90, 0x64, 0, 0}
	m4aRaw := []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'M', '4', 'A', ' ', 0, 0, 0, 0, 'M', '4', 'A', ' ', 'i', 's', 'o', 'm'}
	m4aIsomRaw := minimalMP4() // Android voice recorder .m4a often uses ftypisom
	oggRaw := []byte("OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x01\x1e\x01vorbis")
	flacRaw := []byte("fLaC\x80\x00\x00\x22" + strings.Repeat("\x00", 34))
	aacRaw := []byte{0xFF, 0xF1, 0x50, 0x80, 0x01, 0x1F, 0xFC, 0x21}

	audMsg, err := s.FromUser(
		room.ID,
		Codex,
		"audio-batch",
		"听一下这几段录音",
		ImageUpload{Name: "voice.mp3", Raw: mp3Raw},
		ImageUpload{Name: "sample.wav", Raw: wavRaw},
		ImageUpload{Name: "memo.m4a", Raw: m4aRaw},
		ImageUpload{Name: "recorder.m4a", Raw: m4aIsomRaw},
		ImageUpload{Name: "note.ogg", Raw: oggRaw},
		ImageUpload{Name: "lossless.flac", Raw: flacRaw},
		ImageUpload{Name: "clip.aac", Raw: aacRaw},
	)
	if err != nil {
		t.Fatalf("FromUser audio attachments: %v", err)
	}
	if len(audMsg.Images) != 7 {
		t.Fatalf("expected 7 audio attachments, got %d", len(audMsg.Images))
	}
	for i, item := range audMsg.Images {
		if item.Kind != AttachmentAudio {
			t.Fatalf("audio[%d] (%s) kind = %q, want %q", i, item.Name, item.Kind, AttachmentAudio)
		}
	}
	audWire := d.delivered[len(d.delivered)-1]
	if !strings.Contains(audWire, "附带音频已保存在本机，可直接读取查看：") || !strings.Contains(audWire, "(voice.mp3)") {
		t.Fatalf("unexpected audio wire delivery: %q", audWire)
	}
	audArt, err := s.Artifact(room.ID, "media/"+audMsg.Images[0].ID, User)
	if err != nil || audArt.Kind != "audio" || audArt.MIME != "audio/mpeg" {
		t.Fatalf("audio Artifact(): %+v %v", audArt, err)
	}
	if _, err := s.AddComment(room.ID, "aud-note-1", Selection{
		MessageID:  audMsg.ID,
		TargetPath: audArt.Path,
		TargetKind: "audio",
		TargetMeta: `{"time":12.5}`,
		Quote:      "00:12",
		Text:       "这里有杂音",
	}); err != nil {
		t.Fatalf("audio Comment(): %v", err)
	}
	if _, err := s.FromUser(room.ID, Codex, "spoofed-mp3", "", ImageUpload{Name: "fake.mp3", Raw: []byte("plain utf8 text pretending to be mp3")}); err == nil {
		t.Fatal("expected spoofed .mp3 with plain text bytes to be rejected")
	}
	aud12MB := make([]byte, 12<<20)
	copy(aud12MB, wavRaw)
	if _, err := s.FromUser(room.ID, Codex, "aud-12mb", "", ImageUpload{Name: "long.wav", Raw: aud12MB}); err != nil {
		t.Fatalf("12MB audio should succeed: %v", err)
	}
	aud21MB := make([]byte, 21<<20)
	copy(aud21MB, wavRaw)
	if _, err := s.FromUser(room.ID, Codex, "aud-21mb", "", ImageUpload{Name: "too-big.wav", Raw: aud21MB}); err == nil || !strings.Contains(err.Error(), "20MB") {
		t.Fatalf("expected >20MB audio error, got %v", err)
	}
}
