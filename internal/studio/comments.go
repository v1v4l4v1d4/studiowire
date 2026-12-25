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
	MessageID int64  `json:"message_id"`
	Start     int    `json:"start"`
	End       int    `json:"end"`
	Quote     string `json:"quote"`
	Text      string `json:"text"`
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
 created INTEGER NOT NULL, UNIQUE(message_id,request_key)
);
CREATE TABLE IF NOT EXISTS comment_batches (
 message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 snapshot TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS comment_added AFTER INSERT ON comments BEGIN
 UPDATE rooms SET revision=revision+1 WHERE id=(SELECT room FROM messages WHERE id=NEW.message_id);
END;
CREATE TRIGGER IF NOT EXISTS comment_removed AFTER DELETE ON comments BEGIN
 UPDATE rooms SET revision=revision+1 WHERE id=(SELECT room FROM messages WHERE id=OLD.message_id);
END;
`

const commentQuery = `SELECT c.id,c.message_id,c.start,c.end,c.quote,c.text,c.line,c.last_line,c.created,m.sender
 FROM comments c JOIN messages m ON m.id=c.message_id `

func readComment(row scanner) (Comment, error) {
	var c Comment
	err := row.Scan(&c.ID, &c.MessageID, &c.Start, &c.End, &c.Quote, &c.Text, &c.Line, &c.LastLine, &c.Time, &c.From)
	return c, err
}

func (s *Service) AddComment(room, key string, input Selection) (Comment, error) {
	input.Text = strings.TrimSpace(input.Text)
	if !keyPattern.MatchString(key) || input.Text == "" || strings.ContainsRune(input.Text, 0) || utf8.RuneCountInString(input.Text) > 4000 {
		return Comment{}, errors.New("请填写 1 至 4000 字的评论和有效的请求 ID")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return Comment{}, err
	}
	defer tx.Rollback()
	var body string
	if err = tx.QueryRow(`SELECT body FROM messages m JOIN rooms r ON r.id=m.room
 WHERE m.id=? AND m.room=? AND r.archived=0`, input.MessageID, room).Scan(&body); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Comment{}, ErrMissing
		}
		return Comment{}, err
	}
	units := utf16.Encode([]rune(body))
	a, b := input.Start, input.End
	if a < 0 || a >= b || b > len(units) || strings.TrimSpace(input.Quote) == "" ||
		utf16.IsSurrogate(rune(units[a])) && units[a] >= 0xdc00 ||
		units[b-1] >= 0xd800 && units[b-1] < 0xdc00 ||
		string(utf16.Decode(units[a:b])) != input.Quote {
		return Comment{}, errors.New("选区与消息原文不符，请重新选择")
	}
	line := 1 + strings.Count(string(utf16.Decode(units[:a])), "\n")
	_, err = tx.Exec(`INSERT INTO comments(message_id,request_key,start,end,quote,text,line,last_line,created)
 VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(message_id,request_key) DO NOTHING`,
		input.MessageID, key, a, b, input.Quote, input.Text, line, line+strings.Count(input.Quote, "\n"), time.Now().UnixMilli())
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

func (s *Service) DeleteComment(room string, id int64) error {
	result, err := s.db.Exec(`DELETE FROM comments WHERE id=? AND message_id IN
 (SELECT m.id FROM messages m JOIN rooms r ON r.id=m.room WHERE m.room=? AND r.archived=0)`, id, room)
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
func snapshotComments(tx *sql.Tx, room string, msgID int64, ids []int64, lang i18n.Language) (string, error) {
	if len(ids) == 0 {
		return "", nil
	}
	var out strings.Builder
	header, quote, excerpt, note := "\n\n用户对工作室消息的 %d 条评论：", "\n\n%d. %s 的消息 #%d，第 %s 行（评论 #%d）\n选中原文：%q", "\n上下文：%q", "\n评论：%s"
	if lang == i18n.English {
		header, quote, excerpt, note = "\n\nUser comments (%d)", "\n\n%d. %s message #%d, line %s (comment #%d)\nSelected text: %q", "\nContext: %q", "\nComment: %s"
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
