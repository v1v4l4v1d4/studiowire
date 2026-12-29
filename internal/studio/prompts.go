package studio

import (
	"errors"
	"strings"

	"github.com/google/uuid"
)

// Prompts are live on the desktop connection. Only expose them through the
// authenticated room list, never in member snapshots or agent discovery.
type Prompt struct {
	ID        string     `json:"id"`
	Kind      string     `json:"kind"` // form, async, approval, desktop
	Blocking  bool       `json:"blocking"`
	Questions []Question `json:"questions,omitempty"`
}
type Question struct {
	Title   string   `json:"title"`
	Options []Option `json:"options,omitempty"`
	Custom  bool     `json:"custom"`
}
type Option struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}
type Answer struct {
	ID      string   `json:"id"`
	Answers []string `json:"answers,omitempty"`
	Dismiss bool     `json:"dismiss,omitempty"`
}

type PromptDesktop interface {
	CodexPrompts(threads []string) map[string][]Prompt
	AnswerCodex(thread string, answer Answer) error
}

var (
	ErrExpiredPrompt = errors.New("问题已处理或已失效，请刷新工作室")
	ErrInvalidAnswer = errors.New("请填写每道题的有效答案")
	ErrAnswerUnknown = errors.New("无法确认回答结果，请先核对桌面端")
)

func (s *Service) attachPrompts(rooms []Room) {
	d, ok := s.Desktop.(PromptDesktop)
	if !ok {
		return
	}
	var ids []string
	for _, r := range rooms {
		if id := r.Members[Codex].ID; !r.Archived && id != "" {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return
	}
	byThread := d.CodexPrompts(ids)
	for i, r := range rooms {
		if id := r.Members[Codex].ID; !r.Archived && id != "" {
			rooms[i].Prompts = byThread[id]
		}
	}
}

func (s *Service) Answer(room string, a Answer) error {
	d, ok := s.Desktop.(PromptDesktop)
	if !ok {
		return ErrExpiredPrompt
	}
	if uuid.Validate(a.ID) != nil || len(a.Answers) > 32 || a.Dismiss != (len(a.Answers) == 0) {
		return ErrInvalidAnswer
	}
	for i, v := range a.Answers {
		a.Answers[i] = strings.TrimSpace(v)
		if a.Answers[i] == "" || len(v) > 12000 {
			return ErrInvalidAnswer
		}
	}
	var thread string
	if err := s.db.QueryRow(`SELECT m.session_id FROM room_members m JOIN rooms r ON r.id=m.room_id
 WHERE m.room_id=? AND m.provider=? AND m.active=1 AND r.archived=0`, room, Codex).Scan(&thread); err != nil {
		return ErrMissing
	}
	if err := d.AnswerCodex(thread, a); err != nil {
		return err
	}
	_, err := s.MarkSeen(room, 0)
	return err
}
