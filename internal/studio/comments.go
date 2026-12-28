package studio

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
)

// Coordinates are half-open UTF-16 ranges into the immutable Markdown body.
// Both Android TextView and browser selection offsets use UTF-16 code units.
type Selection struct {
	MessageID  int64  `json:"message_id"`
	Start      int    `json:"start"`
	End        int    `json:"end"`
	Quote      string `json:"quote"`
	Text       string `json:"text"`
	TargetPath string `json:"target_path,omitempty"`
	TargetKind string `json:"target_kind,omitempty"`
	TargetMeta string `json:"target_meta,omitempty"`
}
type Comment struct {
	Selection
	ID       int64  `json:"id"`
	From     string `json:"from"`
	Line     int    `json:"line"`
	LastLine int    `json:"last_line"`
	Time     int64  `json:"time"`
}

const commentSchema = `
CREATE TABLE IF NOT EXISTS comments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 request_key TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
 quote TEXT NOT NULL, text TEXT NOT NULL, line INTEGER NOT NULL, last_line INTEGER NOT NULL,
 created INTEGER NOT NULL, target_path TEXT NOT NULL DEFAULT '', target_kind TEXT NOT NULL DEFAULT '',
 target_meta TEXT NOT NULL DEFAULT '', UNIQUE(message_id,request_key)
);
CREATE TABLE IF NOT EXISTS comment_batches (
 message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 snapshot TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS comment_added AFTER INSERT ON comments BEGIN
 UPDATE rooms SET revision=revision+1 WHERE id=(SELECT room FROM messages WHERE id=NEW.message_id);
END;
CREATE TRIGGER IF NOT EXISTS comment_updated AFTER UPDATE OF text ON comments
WHEN OLD.text <> NEW.text BEGIN
 UPDATE rooms SET revision=revision+1 WHERE id=(SELECT room FROM messages WHERE id=NEW.message_id);
END;
CREATE TRIGGER IF NOT EXISTS comment_removed AFTER DELETE ON comments BEGIN
 UPDATE rooms SET revision=revision+1 WHERE id=(SELECT room FROM messages WHERE id=OLD.message_id);
END;
`

const commentQuery = `SELECT c.id,c.message_id,c.start,c.end,c.quote,c.text,c.line,c.last_line,c.created,m.sender,
 c.target_path,c.target_kind,c.target_meta
 FROM comments c JOIN messages m ON m.id=c.message_id `

func readComment(row scanner) (Comment, error) {
	var c Comment
	err := row.Scan(&c.ID, &c.MessageID, &c.Start, &c.End, &c.Quote, &c.Text, &c.Line, &c.LastLine, &c.Time, &c.From, &c.TargetPath, &c.TargetKind, &c.TargetMeta)
	return c, err
}

func validCommentText(text string) bool {
	return text != "" && !strings.ContainsRune(text, 0) && utf8.RuneCountInString(text) <= 4000
}

func (s *Service) AddComment(room, key string, input Selection) (Comment, error) {
	input.Text = strings.TrimSpace(input.Text)
	if !keyPattern.MatchString(key) || !validCommentText(input.Text) {
		return Comment{}, errors.New("请填写 1 至 4000 字的评论和有效的请求 ID")
	}
	input.TargetPath = strings.TrimSpace(input.TargetPath)
	if input.TargetPath == "" {
		input.TargetKind, input.TargetMeta = "", ""
	}
	activeRoom, err := s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=? AND r.archived=0", room))
	if err != nil {
		return Comment{}, ErrMissing
	}
	var body, sender string
	if err = s.db.QueryRow(`SELECT body,sender FROM messages m JOIN rooms r ON r.id=m.room
 WHERE m.id=? AND m.room=? AND r.archived=0`, input.MessageID, room).Scan(&body, &sender); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Comment{}, ErrMissing
		}
		return Comment{}, err
	}
	a, b := input.Start, input.End
	var line, lastLine int
	if input.TargetPath == "" {
		units := utf16.Encode([]rune(body))
		if a < 0 || a >= b || b > len(units) || strings.TrimSpace(input.Quote) == "" ||
			utf16.IsSurrogate(rune(units[a])) && units[a] >= 0xdc00 ||
			units[b-1] >= 0xd800 && units[b-1] < 0xdc00 ||
			string(utf16.Decode(units[a:b])) != input.Quote {
			return Comment{}, errors.New("选区与消息原文不符，请重新选择")
		}
		line = 1 + strings.Count(string(utf16.Decode(units[:a])), "\n")
		lastLine = line + strings.Count(input.Quote, "\n")
	} else if target, isURL, urlErr := s.parsePreviewURL(input.TargetPath); isURL {
		if urlErr != nil {
			return Comment{}, urlErr
		}
		input.TargetKind = strings.ToLower(strings.TrimSpace(input.TargetKind))
		if input.TargetKind == "" {
			input.TargetKind = "url"
		}
		if input.TargetKind != "url" {
			return Comment{}, errors.New("无效的文件批注类型")
		}
		if err := s.isPortAuthorizedInRoom(room, target.Port); err != nil {
			return Comment{}, err
		}
		input.TargetPath = target.Canonical
		if input.Start != 0 || input.End != 0 {
			return Comment{}, errors.New("选区与文件原文不符，请重新选择")
		}
		quote := strings.TrimSpace(input.Quote)
		if quote == "" || utf8.RuneCountInString(quote) > 2000 {
			return Comment{}, errors.New("文件批注内容无效")
		}
		if len(input.TargetMeta) > 1024 || (input.TargetMeta != "" && !json.Valid([]byte(input.TargetMeta))) {
			return Comment{}, errors.New("文件批注范围无效")
		}
	} else {
		input.TargetKind = strings.ToLower(strings.TrimSpace(input.TargetKind))
		if !validArtifactKind(input.TargetKind) || input.TargetKind == "url" {
			return Comment{}, errors.New("无效的文件批注类型")
		}
		canonical, _, resolveErr := s.resolveArtifactPath(activeRoom, input.TargetPath, sender)
		if resolveErr != nil {
			return Comment{}, resolveErr
		}
		input.TargetPath = canonical
		if input.End > input.Start && (input.TargetKind == "text" || input.TargetKind == "markdown" || input.TargetKind == "html") {
			if input.Start < 0 {
				return Comment{}, errors.New("选区与文件原文不符，请重新选择")
			}
			data, readErr := s.readArtifactFile(canonical)
			if readErr != nil {
				return Comment{}, readErr
			}
			units := utf16.Encode([]rune(string(data)))
			if a < 0 || a >= b || b > len(units) || strings.TrimSpace(input.Quote) == "" ||
				utf16.IsSurrogate(rune(units[a])) && units[a] >= 0xdc00 ||
				units[b-1] >= 0xd800 && units[b-1] < 0xdc00 ||
				string(utf16.Decode(units[a:b])) != input.Quote {
				return Comment{}, errors.New("选区与文件原文不符，请重新选择")
			}
			line = 1 + strings.Count(string(utf16.Decode(units[:a])), "\n")
			lastLine = line + strings.Count(input.Quote, "\n")
		} else {
			if input.Start != 0 || input.End != 0 {
				return Comment{}, errors.New("选区与文件原文不符，请重新选择")
			}
			quote := strings.TrimSpace(input.Quote)
			if quote == "" || utf8.RuneCountInString(quote) > 2000 {
				return Comment{}, errors.New("文件批注内容无效")
			}
			if len(input.TargetMeta) > 1024 || (input.TargetMeta != "" && !json.Valid([]byte(input.TargetMeta))) {
				return Comment{}, errors.New("文件批注范围无效")
			}
			if (input.TargetKind == "html" || input.TargetKind == "markdown") && !s.isArtifactScopeBlocked(canonical) {
				if data, readErr := s.readArtifactFile(canonical); readErr == nil {
					if idx := strings.Index(string(data), input.Quote); idx >= 0 {
						line = 1 + strings.Count(string(data[:idx]), "\n")
						lastLine = line + strings.Count(input.Quote, "\n")
					}
				}
			}
		}
	}
	tx, err := s.db.Begin()
	if err != nil {
		return Comment{}, err
	}
	defer tx.Rollback()
	var exists int
	if err = tx.QueryRow(`SELECT 1 FROM messages m JOIN rooms r ON r.id=m.room
 WHERE m.id=? AND m.room=? AND r.archived=0`, input.MessageID, room).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Comment{}, ErrMissing
		}
		return Comment{}, err
	}
	_, err = tx.Exec(`INSERT INTO comments(message_id,request_key,start,end,quote,text,line,last_line,created,target_path,target_kind,target_meta)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(message_id,request_key) DO NOTHING`,
		input.MessageID, key, a, b, input.Quote, input.Text, line, lastLine, time.Now().UnixMilli(), input.TargetPath, input.TargetKind, input.TargetMeta)
	if err != nil {
		return Comment{}, err
	}
	c, err := readComment(tx.QueryRow(commentQuery+"WHERE c.message_id=? AND c.request_key=?", input.MessageID, key))
	if err != nil {
		return Comment{}, err
	}
	if c.Selection != input {
		return Comment{}, ErrReuse
	}
	return c, tx.Commit()
}

func validArtifactKind(kind string) bool {
	switch kind {
	case "text", "markdown", "html", "image", "video", "audio", "url":
		return true
	}
	return false
}

func (s *Service) roomArtifactComments(room, canonicalPath string) ([]Comment, error) {
	rows, err := s.db.Query(commentQuery+"WHERE m.room=? AND c.target_path=? ORDER BY c.id ASC", room, canonicalPath)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Comment{}
	for rows.Next() {
		c, err := readComment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// RoomArtifactComments returns every comment attached to one canonical file.
func (s *Service) RoomArtifactComments(room, canonicalPath string) ([]Comment, error) {
	return s.roomArtifactComments(room, canonicalPath)
}

const writableComment = `id=? AND EXISTS (
 SELECT 1 FROM messages m JOIN rooms r ON r.id=m.room
 WHERE m.id=comments.message_id AND m.room=? AND r.archived=0
)`

// UpdateComment keeps the original anchor and leaves sent comment batches frozen.
func (s *Service) UpdateComment(room string, id int64, text string) (Comment, error) {
	text = strings.TrimSpace(text)
	if !validCommentText(text) {
		return Comment{}, errors.New("请填写 1 至 4000 字的评论")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return Comment{}, err
	}
	defer tx.Rollback()
	result, err := tx.Exec("UPDATE comments SET text=? WHERE "+writableComment, text, id, room)
	if err != nil {
		return Comment{}, err
	}
	if n, err := result.RowsAffected(); err != nil {
		return Comment{}, err
	} else if n == 0 {
		return Comment{}, ErrMissing
	}
	c, err := readComment(tx.QueryRow(commentQuery+"WHERE c.id=?", id))
	if err != nil {
		return Comment{}, err
	}
	return c, tx.Commit()
}

func (s *Service) DeleteComment(room string, id int64) error {
	result, err := s.db.Exec("DELETE FROM comments WHERE "+writableComment, id, room)
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return ErrMissing
	}
	return nil
}

func (s *Service) attachComments(ms []Message) error {
	if len(ms) == 0 {
		return nil
	}
	byID := make(map[int64]*Message, len(ms))
	args := make([]any, len(ms))
	for i := range ms {
		byID[ms[i].ID] = &ms[i]
		args[i] = ms[i].ID
	}
	rows, err := s.db.Query(commentQuery+"WHERE c.message_id IN (?"+strings.Repeat(",?", len(ms)-1)+") ORDER BY c.id", args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		c, err := readComment(rows)
		if err != nil {
			return err
		}
		m := byID[c.MessageID]
		m.Comments = append(m.Comments, c)
	}
	return rows.Err()
}

// Freeze a copy on the outgoing message. Removing a mark later cannot rewrite
// what was delivered. Never trust a client-supplied quote or author at send time.
func (s *Service) snapshotComments(tx *sql.Tx, room string, msgID int64, ids []int64, lang i18n.Language) (string, error) {
	if len(ids) == 0 {
		return "", nil
	}
	var out strings.Builder
	header, quote, excerpt, note := "\n\n用户对工作室消息的 %d 条评论：", "\n\n%d. %s 的消息 #%d，第 %s 行（评论 #%d）\n选中原文：%q", "\n上下文：%q", "\n评论：%s"
	fileLine := "\n\n%d. 文件 %s，第 %s 行（关联消息 #%d · 评论 #%d）\n选中内容：%q"
	fileTargetHead := "\n\n%d. 文件 %s [%s]（关联消息 #%d · 评论 #%d）"
	urlTargetHead := "\n\n%d. 网页 %s [%s]（关联消息 #%d · 评论 #%d）"
	fileTargetBody := "\n位置/内容：%q\n评论：%s"
	fileContext := "\n上下文：%q"
	fileNote := "\n评论：%s"
	if lang == i18n.English {
		header, quote, excerpt, note = "\n\nUser comments (%d)", "\n\n%d. %s message #%d, line %s (comment #%d)\nSelected text: %q", "\nContext: %q", "\nComment: %s"
		fileLine = "\n\n%d. File %s, line %s (from message #%d · comment #%d)\nSelected text: %q"
		fileTargetHead = "\n\n%d. File %s [%s] (from message #%d · comment #%d)"
		urlTargetHead = "\n\n%d. Page %s [%s] (from message #%d · comment #%d)"
		fileTargetBody = "\nTarget: %q\nComment: %s"
		fileContext = "\nContext: %q"
		fileNote = "\nComment: %s"
	}
	fmt.Fprintf(&out, header, len(ids))
	batch := make([]Comment, 0, len(ids))
	seen := map[int64]bool{}
	sources := map[int64]string{}
	for i, id := range ids {
		if seen[id] {
			return "", errors.New("评论附件重复")
		}
		seen[id] = true
		c, err := readComment(tx.QueryRow(commentQuery+"WHERE m.room=? AND c.id=?", room, id))
		if errors.Is(err, sql.ErrNoRows) {
			return "", errors.New("评论已删除或不属于本工作室，请移除该附件后重试")
		}
		if err != nil {
			return "", err
		}
		batch = append(batch, c)
		lines := fmt.Sprint(c.Line)
		if c.LastLine != c.Line {
			lines += fmt.Sprintf("–%d", c.LastLine)
		}
		if c.TargetPath != "" {
			metaLine := formatTargetMetaLine(c, lang)
			if c.Line > 0 {
				fmt.Fprintf(&out, fileLine, i+1, c.TargetPath, lines, c.MessageID, c.ID, c.Quote)
				out.WriteString(metaLine)
				if c.End > c.Start && !s.isArtifactScopeBlocked(c.TargetPath) {
					if data, err := s.readArtifactFile(c.TargetPath); err == nil {
						if context := commentContext(string(data), c); context != "" {
							fmt.Fprintf(&out, fileContext, context)
						}
					}
				}
				fmt.Fprintf(&out, fileNote, c.Text)
			} else {
				kind := c.TargetKind
				if kind == "" {
					kind = "file"
				}
				headFmt := fileTargetHead
				if kind == "url" {
					headFmt = urlTargetHead
				}
				fmt.Fprintf(&out, headFmt, i+1, c.TargetPath, kind, c.MessageID, c.ID)
				out.WriteString(metaLine)
				fmt.Fprintf(&out, fileTargetBody, c.Quote, c.Text)
			}
			if out.Len() > 64000 {
				return "", errors.New("评论附件过长，请分批发送")
			}
			continue
		}
		body, ok := sources[c.MessageID]
		if !ok {
			if err := tx.QueryRow("SELECT body FROM messages WHERE id=? AND room=?", c.MessageID, room).Scan(&body); err != nil {
				return "", err
			}
			sources[c.MessageID] = body
		}
		fmt.Fprintf(&out, quote, i+1, AgentName(c.From), c.MessageID, lines, c.ID, c.Quote)
		if context := commentContext(body, c); context != "" {
			fmt.Fprintf(&out, excerpt, context)
		}
		fmt.Fprintf(&out, note, c.Text)
		if out.Len() > 64000 {
			return "", errors.New("评论附件过长，请分批发送")
		}
	}
	raw, err := json.Marshal(batch)
	if err != nil {
		return "", err
	}
	_, err = tx.Exec("INSERT INTO comment_batches(message_id,snapshot) VALUES(?,?)", msgID, string(raw))
	return out.String(), err
}

func formatTargetMetaLine(c Comment, lang i18n.Language) string {
	if strings.TrimSpace(c.TargetMeta) == "" {
		return ""
	}
	var meta struct {
		Selector string   `json:"selector"`
		Tag      string   `json:"tag"`
		X        *float64 `json:"x"`
		Y        *float64 `json:"y"`
		W        *float64 `json:"w"`
		H        *float64 `json:"h"`
	}
	if err := json.Unmarshal([]byte(c.TargetMeta), &meta); err != nil {
		return ""
	}
	var parts []string
	sel := strings.TrimSpace(meta.Selector)
	tag := strings.TrimSpace(meta.Tag)
	if sel != "" {
		node := sel
		if tag != "" {
			node += " (" + tag + ")"
		}
		if lang == i18n.English {
			parts = append(parts, "Element: "+node)
		} else {
			parts = append(parts, "节点："+node)
		}
	}
	if c.TargetKind != "image" && meta.X != nil && meta.Y != nil && meta.W != nil && meta.H != nil && *meta.W > 0 && *meta.H > 0 {
		if lang == i18n.English {
			parts = append(parts, fmt.Sprintf("Region: x %.1f%%, y %.1f%%, w %.1f%%, h %.1f%%", *meta.X*100, *meta.Y*100, *meta.W*100, *meta.H*100))
		} else {
			parts = append(parts, fmt.Sprintf("区域：x %.1f%%, y %.1f%%, w %.1f%%, h %.1f%%", *meta.X*100, *meta.Y*100, *meta.W*100, *meta.H*100))
		}
	}
	if len(parts) == 0 {
		return ""
	}
	return "\n" + strings.Join(parts, " · ")
}

// Identify the occurrence even if the same term appears twice on one line.
func commentContext(body string, c Comment) string {
	units := utf16.Encode([]rune(body))
	prefix := utf16.Decode(units[:c.Start])
	suffix := utf16.Decode(units[c.End:])
	if len(prefix) == 0 && len(suffix) == 0 {
		return ""
	}
	left := string(prefix[max(0, len(prefix)-80):])
	right := string(suffix[:min(len(suffix), 80)])
	selection := c.Quote
	if utf8.RuneCountInString(selection) > 160 {
		selection = "…"
	}
	return left + "【" + selection + "】" + right
}

func sameBatch(batch []Comment, ids []int64) bool {
	if len(batch) != len(ids) {
		return false
	}
	for i, c := range batch {
		if c.ID != ids[i] {
			return false
		}
	}
	return true
}
