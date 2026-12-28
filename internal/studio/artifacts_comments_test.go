package studio

import (
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
)

func sourceRange(content, quote string) (int, int) {
	byteIndex := strings.Index(content, quote)
	if byteIndex < 0 {
		return -1, -1
	}
	start := len(utf16.Encode([]rune(content[:byteIndex])))
	return start, start + len(utf16.Encode([]rune(quote)))
}

func TestArtifactCommentsAndPromptFormatting(t *testing.T) {
	s, d, room, _, project := openArtifactTest(t)
	goSource := "package demo\n\nfunc Add(a, b int) int {\n\treturn a + b\n}\n"
	goPath := writeArtifactFixture(t, project, "math.go", goSource)
	htmlSource := "<!doctype html>\n<section id=\"hero\">\n  <h2>Artifact demo</h2>\n</section>\n"
	htmlPath := writeArtifactFixture(t, project, "page.html", htmlSource)
	mdPath := writeArtifactFixture(t, project, "README.md", "# Readme\n\nSome **bold** words\n")
	writeArtifactFixture(t, project, "shot.png", "not-decoded-here")
	writeArtifactFixture(t, project, "clip.mp4", "video")
	msg, err := s.FromUser(room.ID, Codex, "files-msg", "Please review these files.")
	if err != nil {
		t.Fatal(err)
	}
	quote := "func Add(a, b int) int {\n\treturn a + b"
	start, end := sourceRange(goSource, quote)
	textNote, err := s.AddComment(room.ID, "file-text", Selection{
		MessageID: msg.ID, Start: start, End: end, Quote: quote, Text: "加个溢出测试",
		TargetPath: "math.go", TargetKind: "text", TargetMeta: `{"mode":"source"}`,
	})
	if err != nil || textNote.Line != 3 || textNote.LastLine != 4 || textNote.TargetPath != canonicalRoot(goPath) || textNote.TargetKind != "text" || textNote.TargetMeta != `{"mode":"source"}` {
		t.Fatalf("text artifact comment: %+v %v", textNote, err)
	}
	// The same request key with a different target is rejected as reuse.
	if _, err := s.AddComment(room.ID, "file-text", Selection{
		MessageID: msg.ID, Start: start, End: end, Quote: quote, Text: "不同的评论内容",
		TargetPath: "math.go", TargetKind: "text", TargetMeta: `{"mode":"source"}`,
	}); err != ErrReuse {
		t.Fatalf("reuse artifact key: %v", err)
	}
	if _, err := s.AddComment(room.ID, "bad-range", Selection{
		MessageID: msg.ID, Start: start, End: end, Quote: "different quote", Text: "x",
		TargetPath: "math.go", TargetKind: "text",
	}); err == nil {
		t.Fatal("mismatched file selection accepted")
	}
	if _, err := s.AddComment(room.ID, "bad-meta", Selection{
		MessageID: msg.ID, Quote: "region", Text: "x", TargetPath: "shot.png", TargetKind: "image", TargetMeta: "{bad",
	}); err == nil {
		t.Fatal("invalid target meta accepted")
	}
	if _, err := s.AddComment(room.ID, "bad-kind", Selection{
		MessageID: msg.ID, Quote: "region", Text: "x", TargetPath: "shot.png", TargetKind: "binary",
	}); err == nil {
		t.Fatal("invalid target kind accepted")
	}
	// HTML source range gets UTF-16 validation and line numbers.
	htmlQuote := "<h2>Artifact demo</h2>"
	hs, he := sourceRange(htmlSource, htmlQuote)
	htmlSourceNote, err := s.AddComment(room.ID, "html-source", Selection{
		MessageID: msg.ID, Start: hs, End: he, Quote: htmlQuote, Text: "标题保持简洁",
		TargetPath: "page.html", TargetKind: "html", TargetMeta: `{"mode":"source"}`,
	})
	if err != nil || htmlSourceNote.Line != 3 || htmlSourceNote.LastLine != 3 {
		t.Fatalf("html source comment: %+v %v", htmlSourceNote, err)
	}
	// Rendered HTML text selection looks up the quote in the source file.
	htmlTextNote, err := s.AddComment(room.ID, "html-text", Selection{
		MessageID: msg.ID, Quote: "Artifact demo", Text: "这里需要说明", TargetPath: "page.html", TargetKind: "html", TargetMeta: `{"mode":"text","selector":"#hero h2"}`,
	})
	if err != nil || htmlTextNote.Line != 3 || htmlTextNote.LastLine != 3 || htmlTextNote.End != 0 {
		t.Fatalf("rendered html text comment: %+v %v", htmlTextNote, err)
	}
	// HTML region without matching literal stays at line 0 and keeps metadata.
	htmlRegionNote, err := s.AddComment(room.ID, "html-region", Selection{
		MessageID: msg.ID, Quote: "span#status-dot", Text: "这块留白太多", TargetPath: "page.html", TargetKind: "html", TargetMeta: `{"x":0.1,"y":0.2,"w":0.3,"h":0.4,"selector":"span#status-dot","tag":"<span class=\"dot\" id=\"status-dot\">","element":true}`,
	})
	if err != nil || htmlRegionNote.Line != 0 || htmlRegionNote.LastLine != 0 {
		t.Fatalf("html region comment: %+v %v", htmlRegionNote, err)
	}
	// Image regions and whole image comments.
	imageNote, err := s.AddComment(room.ID, "image-region", Selection{
		MessageID: msg.ID, Quote: "图片区域 · x 10%，y 20%，w 30%，h 40%", Text: "这里裁掉", TargetPath: "shot.png", TargetKind: "image", TargetMeta: `{"x":0.1,"y":0.2,"w":0.3,"h":0.4}`,
	})
	if err != nil || imageNote.Line != 0 || imageNote.LastLine != 0 || imageNote.TargetPath != canonicalRoot(filepath.Join(project, "shot.png")) {
		t.Fatalf("image region comment: %+v %v", imageNote, err)
	}
	wholeNote, err := s.AddComment(room.ID, "image-whole", Selection{
		MessageID: msg.ID, Quote: "整张图片", Text: "清晰", TargetPath: "shot.png", TargetKind: "image", TargetMeta: `{"x":0,"y":0,"w":1,"h":1}`,
	})
	if err != nil || wholeNote.Line != 0 {
		t.Fatalf("whole image comment: %+v %v", wholeNote, err)
	}
	// Video timestamp comment.
	videoNote, err := s.AddComment(room.ID, "video-time", Selection{
		MessageID: msg.ID, Quote: "00:12", Text: "画面在这里闪了一下", TargetPath: "clip.mp4", TargetKind: "video", TargetMeta: `{"time":12.34}`,
	})
	if err != nil || videoNote.Line != 0 || videoNote.TargetMeta != `{"time":12.34}` {
		t.Fatalf("video comment: %+v %v", videoNote, err)
	}
	// Rendered Markdown selection stores the exact quote without source offsets.
	mdNote, err := s.AddComment(room.ID, "md-preview", Selection{
		MessageID: msg.ID, Quote: "Some bold words", Text: "改成普通段落", TargetPath: "README.md", TargetKind: "markdown", TargetMeta: `{"mode":"preview"}`,
	})
	if err != nil || mdNote.Line != 0 || mdNote.TargetPath != canonicalRoot(mdPath) {
		t.Fatalf("markdown preview comment: %+v %v", mdNote, err)
	}
	// All artifact comments are attached to the associated message and queryable by file.
	history, err := s.History(room.ID, 0)
	if err != nil || len(history) != 1 || len(history[0].Comments) != 8 {
		t.Fatalf("history artifact comments: %+v %v", history, err)
	}
	list, err := s.RoomArtifactComments(room.ID, canonicalRoot(goPath))
	if err != nil || len(list) != 1 || list[0].ID != textNote.ID {
		t.Fatalf("RoomArtifactComments: %+v %v", list, err)
	}
	artifact, err := s.Artifact(room.ID, "math.go", Codex)
	if err != nil || len(artifact.Comments) != 1 || artifact.Comments[0].ID != textNote.ID {
		t.Fatalf("artifact includes comments: %+v %v", artifact, err)
	}
	// Chinese prompt formatting for mixed message/file comments.
	d.delivered = nil
	ids := []int64{textNote.ID, imageNote.ID, videoNote.ID, htmlSourceNote.ID, htmlTextNote.ID, htmlRegionNote.ID}
	if _, err := s.WithLanguage(i18n.Chinese).FromUserWithComments(room.ID, Codex, "bundle-zh", "", nil, ids); err != nil {
		t.Fatal(err)
	}
	if len(d.delivered) != 1 {
		t.Fatalf("delivered zh bundle: %v", d.delivered)
	}
	zh := d.delivered[0]
	for _, want := range []string{
		"用户对工作室消息的 6 条评论：",
		"文件 " + canonicalRoot(goPath) + "，第 3–4 行（关联消息 #1 · 评论 #" + itoa(textNote.ID) + "）",
		"选中内容：",
		"上下文：",
		"评论：加个溢出测试",
		"文件 " + canonicalRoot(filepath.Join(project, "shot.png")) + " [image]（关联消息 #1 · 评论 #" + itoa(imageNote.ID) + "）",
		"位置/内容：",
		"这里裁掉",
		"文件 " + canonicalRoot(filepath.Join(project, "clip.mp4")) + " [video]（关联消息 #1 · 评论 #" + itoa(videoNote.ID) + "）",
		"评论：画面在这里闪了一下",
		"文件 " + canonicalRoot(htmlPath) + "，第 3 行（关联消息 #1 · 评论 #" + itoa(htmlSourceNote.ID) + "）",
		"节点：#hero h2",
		"节点：span#status-dot (<span class=\"dot\" id=\"status-dot\">) · 区域：x 10.0%, y 20.0%, w 30.0%, h 40.0%",
	} {
		if !strings.Contains(zh, want) {
			t.Fatalf("zh snapshot missing %q:\n%s", want, zh)
		}
	}
	// English prompt formatting.
	d.delivered = nil
	if _, err := s.WithLanguage(i18n.English).FromUserWithComments(room.ID, Codex, "bundle-en", "", nil, ids); err != nil {
		t.Fatal(err)
	}
	en := d.delivered[0]
	for _, want := range []string{
		"User comments (6)",
		"File " + canonicalRoot(goPath) + ", line 3–4 (from message #1 · comment #" + itoa(textNote.ID) + ")",
		"Selected text:",
		"Context:",
		"Comment: 加个溢出测试",
		"File " + canonicalRoot(filepath.Join(project, "shot.png")) + " [image] (from message #1 · comment #" + itoa(imageNote.ID) + ")",
		"Target:",
		"File " + canonicalRoot(filepath.Join(project, "clip.mp4")) + " [video] (from message #1 · comment #" + itoa(videoNote.ID) + ")",
		"Comment: 画面在这里闪了一下",
		"Element: #hero h2",
		"Element: span#status-dot (<span class=\"dot\" id=\"status-dot\">) · Region: x 10.0%, y 20.0%, w 30.0%, h 40.0%",
	} {
		if !strings.Contains(en, want) {
			t.Fatalf("en snapshot missing %q:\n%s", want, en)
		}
	}
	// Deleting an artifact comment removes it from the file list as well.
	if err := s.DeleteComment(room.ID, imageNote.ID); err != nil {
		t.Fatal(err)
	}
	afterDelete, _ := s.RoomArtifactComments(room.ID, canonicalRoot(filepath.Join(project, "shot.png")))
	if len(afterDelete) != 1 || afterDelete[0].ID != wholeNote.ID {
		t.Fatalf("delete artifact comment: %+v", afterDelete)
	}
}

func itoa(v int64) string {
	if v == 0 {
		return "0"
	}
	var buf [24]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return string(buf[i:])
}
