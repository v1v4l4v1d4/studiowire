package studio

import (
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

type Pin struct {
	ID         int64  `json:"id"`
	TargetType string `json:"target_type"`
	MessageID  int64  `json:"message_id,omitempty"`
	Path       string `json:"path,omitempty"`
	Kind       string `json:"kind"`
	Sender     string `json:"sender,omitempty"`
	MediaID    string `json:"media_id,omitempty"`
	Line       int    `json:"line,omitempty"`
	EndLine    int    `json:"end_line,omitempty"`
	Title      string `json:"title"`
	Position   int    `json:"position"`
	Time       int64  `json:"time"`
}

const pinSchema = `
CREATE TABLE IF NOT EXISTS room_pins (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
 target_type TEXT NOT NULL,
 message_id INTEGER NOT NULL DEFAULT 0,
 target_path TEXT NOT NULL DEFAULT '',
 target_kind TEXT NOT NULL DEFAULT '',
 sender TEXT NOT NULL DEFAULT '',
 media_id TEXT NOT NULL DEFAULT '',
 line INTEGER NOT NULL DEFAULT 0,
 end_line INTEGER NOT NULL DEFAULT 0,
 title TEXT NOT NULL,
 position INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS room_pins_order ON room_pins(room_id,position,created,id);
CREATE UNIQUE INDEX IF NOT EXISTS room_pin_message ON room_pins(room_id,message_id) WHERE target_type='message';
CREATE UNIQUE INDEX IF NOT EXISTS room_pin_artifact ON room_pins(room_id,target_path) WHERE target_type='artifact';
CREATE TRIGGER IF NOT EXISTS pin_added AFTER INSERT ON room_pins BEGIN
 UPDATE rooms SET revision=revision+1 WHERE id=NEW.room_id;
END;
CREATE TRIGGER IF NOT EXISTS pin_updated AFTER UPDATE ON room_pins BEGIN
 UPDATE rooms SET revision=revision+1 WHERE id=NEW.room_id;
END;
CREATE TRIGGER IF NOT EXISTS pin_removed AFTER DELETE ON room_pins BEGIN
 UPDATE rooms SET revision=revision+1 WHERE id=OLD.room_id;
END;
`

// Load the entire sidebar in one ordered query, or just the affected room after a write.
func (s *Service) attachPins(rooms map[string]*Room, id string) error {
	q := `SELECT room_id,id,target_type,message_id,target_path,target_kind,sender,media_id,line,end_line,title,position,created FROM room_pins`
	var args []any
	if id != "" {
		q += " WHERE room_id=?"
		args = append(args, id)
	}
	rows, err := s.db.Query(q+" ORDER BY room_id,position,created,id", args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var room string
		var p Pin
		if err := rows.Scan(&room, &p.ID, &p.TargetType, &p.MessageID, &p.Path, &p.Kind, &p.Sender, &p.MediaID, &p.Line, &p.EndLine, &p.Title, &p.Position, &p.Time); err != nil {
			return err
		}
		if r := rooms[room]; r != nil {
			r.Pins = append(r.Pins, p)
		}
	}
	return rows.Err()
}

func pinTitle(s string, limit int) string {
	s = strings.TrimSpace(s)
	for i, r := range s {
		if limit == 0 || r == '\n' || r == '\r' {
			return strings.TrimSpace(s[:i])
		}
		limit--
	}
	return s
}

func pinArtifactKind(path string) string {
	if strings.HasPrefix(strings.ToLower(path), "http://") || strings.HasPrefix(strings.ToLower(path), "https://") {
		return "web"
	}
	ext := strings.ToLower(filepath.Ext(path))
	switch ext {
	case ".html", ".htm":
		return "web"
	case ".md", ".markdown", ".mdx", ".txt", ".rst", ".adoc", ".pdf", ".doc", ".docx", ".csv", ".tsv":
		return "doc"
	}
	switch {
	case ext == ".svg" || isImageFileExt(ext):
		return AttachmentImage
	case isVideoFileExt(ext):
		return AttachmentVideo
	case isAudioFileExt(ext):
		return AttachmentAudio
	default:
		return "code"
	}
}

// Check activity in the same transaction as the edit. Archived rooms retain their pins.
func (s *Service) changePins(id string, change func(*sql.Tx) error) (Room, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return Room{}, err
	}
	defer tx.Rollback()
	var active int
	if err = tx.QueryRow("SELECT 1 FROM rooms WHERE id=? AND archived=0", id).Scan(&active); errors.Is(err, sql.ErrNoRows) {
		return Room{}, ErrMissing
	} else if err != nil {
		return Room{}, err
	}
	if err = change(tx); err != nil {
		return Room{}, err
	}
	if err = tx.Commit(); err != nil {
		return Room{}, err
	}
	return s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=?", id))
}

func (s *Service) AddPin(room string, p Pin) (Room, error) {
	return s.changePins(room, func(tx *sql.Tx) error {
		p.Title = pinTitle(p.Title, 120)
		if strings.ContainsRune(p.Title, 0) {
			return errors.New("无效的书签信息")
		}
		switch p.TargetType {
		case "message":
			var sender, body string
			err := tx.QueryRow("SELECT sender,body FROM messages WHERE room=? AND id=? AND id>0", room, p.MessageID).Scan(&sender, &body)
			if errors.Is(err, sql.ErrNoRows) {
				return errors.New("请选择当前工作室的消息")
			}
			if err != nil {
				return err
			}
			p = Pin{TargetType: "message", MessageID: p.MessageID, Kind: "message", Sender: sender, Title: p.Title}
			if p.Title == "" {
				name := AgentName(sender)
				if sender == User {
					name = "User"
				}
				p.Title = pinTitle(fmt.Sprintf("%s #%d %s", name, p.MessageID, strings.TrimSpace(body)), 100)
			}
		case "artifact":
			p.Path = strings.TrimSpace(p.Path)
			if p.Path == "" || utf8.RuneCountInString(p.Path) > 2000 || strings.ContainsRune(p.Path, 0) {
				return errors.New("书签路径需为 1 至 2000 个字符")
			}
			if p.MessageID < 0 || p.Line < 0 || p.EndLine < 0 || strings.ContainsRune(p.Sender+p.MediaID, 0) || len(p.Sender) > 128 || len(p.MediaID) > 512 {
				return errors.New("无效的书签信息")
			}
			switch p.Kind {
			case "web", "doc", "code", "image", "video", "audio":
			default:
				p.Kind = pinArtifactKind(p.Path)
			}
			if p.Title == "" {
				title := filepath.Base(p.Path)
				if scheme, rest, ok := strings.Cut(p.Path, "://"); ok && (strings.EqualFold(scheme, "http") || strings.EqualFold(scheme, "https")) {
					title = rest
				}
				p.Title = pinTitle(title, 120)
			}
		default:
			return errors.New("无效的书签类型")
		}
		_, err := tx.Exec(`INSERT INTO room_pins(room_id,target_type,message_id,target_path,target_kind,sender,media_id,line,end_line,title,position,created)
 VALUES(?,?,?,?,?,?,?,?,?,?,COALESCE((SELECT MAX(position)+1 FROM room_pins WHERE room_id=?),0),?)
 ON CONFLICT DO NOTHING`, room, p.TargetType, p.MessageID, p.Path, p.Kind, p.Sender, p.MediaID, p.Line, p.EndLine, p.Title, room, time.Now().UnixMilli())
		return err
	})
}

func (s *Service) DeletePin(room string, id int64) (Room, error) {
	return s.changePins(room, func(tx *sql.Tx) error {
		_, err := tx.Exec("DELETE FROM room_pins WHERE room_id=? AND id=?", room, id)
		return err
	})
}

func (s *Service) ReorderPins(room string, ids []int64) (Room, error) {
	return s.changePins(room, func(tx *sql.Tx) error {
		rows, err := tx.Query("SELECT id FROM room_pins WHERE room_id=? ORDER BY position,created,id", room)
		if err != nil {
			return err
		}
		defer rows.Close()
		var original []int64
		remaining := make(map[int64]bool)
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				return err
			}
			original = append(original, id)
			remaining[id] = true
		}
		if err := rows.Err(); err != nil {
			return err
		}
		// Take only the first occurrence of each local ID. A concurrent addition
		// missing from an older client's order keeps its place in the suffix.
		pos := 0
		for _, group := range [][]int64{ids, original} {
			for _, id := range group {
				if !remaining[id] {
					continue
				}
				delete(remaining, id)
				if _, err := tx.Exec("UPDATE room_pins SET position=? WHERE room_id=? AND id=? AND position<>?", pos, room, id, pos); err != nil {
					return err
				}
				pos++
			}
		}
		return nil
	})
}
