package hub

import (
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/v1v4l4v1d4/studiowire/internal/link"
)

func validDeviceName(raw string) (string, bool) {
	name := strings.TrimSpace(raw)
	if len(name) < 1 || len(name) > 120 || utf8.RuneCountInString(name) > 80 {
		return "", false
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return "", false
		}
	}
	return name, true
}

func (h *Hub) startDevice(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
	}
	if !parse(w, r, &in) {
		return
	}
	name, ok := validDeviceName(in.Name)
	if !ok {
		fail(w, 400, "节点名称无效")
		return
	}
	_, _ = h.DB.Exec("DELETE FROM devices WHERE expires<=unixepoch()")
	var pending int
	if err := h.DB.QueryRow("SELECT COUNT(*) FROM devices").Scan(&pending); err != nil {
		fail(w, 500, "服务暂不可用")
		return
	}
	if pending >= 200 {
		fail(w, 503, "请求较多，请稍后再试")
		return
	}
	pollToken := random()
	code := random()
	const ttl = 600
	_, err := h.DB.Exec(
		"INSERT INTO devices(poll_digest,code_digest,name,expires) VALUES(?,?,?,unixepoch()+?)",
		digest(pollToken), digest(code), name, ttl,
	)
	if err != nil {
		fail(w, 500, "服务暂不可用")
		return
	}
	send(w, link.DeviceTicket{
		PollToken: pollToken,
		Code:      code,
		URL:       h.Origin + "/?enroll=" + url.QueryEscape(code),
		ExpiresIn: ttl,
	})
}

func (h *Hub) deviceInfo(w http.ResponseWriter, r *http.Request, _ string) {
	code := strings.TrimSpace(r.URL.Query().Get("code"))
	if code == "" {
		fail(w, 400, "请求无效")
		return
	}
	var name string
	err := h.DB.QueryRow(
		"SELECT name FROM devices WHERE code_digest=? AND node_id='' AND expires>unixepoch()",
		digest(code),
	).Scan(&name)
	if err != nil {
		fail(w, 404, "接入请求无效或已过期")
		return
	}
	send(w, map[string]string{"name": name})
}

func (h *Hub) approveDevice(w http.ResponseWriter, r *http.Request, email string) {
	var in struct {
		Code string `json:"code"`
	}
	if !parse(w, r, &in) {
		return
	}
	code := strings.TrimSpace(in.Code)
	if code == "" {
		fail(w, 400, "请求无效")
		return
	}
	tx, err := h.DB.Begin()
	if err != nil {
		fail(w, 500, "服务暂不可用")
		return
	}
	defer tx.Rollback()
	var name string
	err = tx.QueryRow(
		"SELECT name FROM devices WHERE code_digest=? AND node_id='' AND expires>unixepoch()",
		digest(code),
	).Scan(&name)
	if err != nil {
		fail(w, 404, "接入请求无效或已过期")
		return
	}
	cfg := link.Config{ID: uuid.NewString(), Token: random(), Hub: h.Origin}
	if _, err = tx.Exec("INSERT INTO nodes VALUES(?,?,?,?)", cfg.ID, email, name, digest(cfg.Token)); err != nil {
		fail(w, 500, "注册失败")
		return
	}
	res, err := tx.Exec(
		"UPDATE devices SET node_id=?,node_token=? WHERE code_digest=? AND node_id='' AND expires>unixepoch()",
		cfg.ID, cfg.Token, digest(code),
	)
	if err != nil {
		fail(w, 500, "注册失败")
		return
	}
	if n, _ := res.RowsAffected(); n != 1 || tx.Commit() != nil {
		fail(w, 404, "接入请求无效或已过期")
		return
	}
	send(w, map[string]string{"id": cfg.ID, "name": name})
}

func (h *Hub) cancelDevice(w http.ResponseWriter, r *http.Request, _ string) {
	var in struct {
		Code string `json:"code"`
	}
	if !parse(w, r, &in) {
		return
	}
	code := strings.TrimSpace(in.Code)
	if code != "" {
		_, _ = h.DB.Exec("DELETE FROM devices WHERE code_digest=? AND node_id=''", digest(code))
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Hub) pollDevice(w http.ResponseWriter, r *http.Request) {
	var in struct {
		PollToken string `json:"poll_token"`
	}
	if !parse(w, r, &in) {
		return
	}
	tok := strings.TrimSpace(in.PollToken)
	if tok == "" {
		fail(w, 400, "请求无效")
		return
	}
	hash := digest(tok)
	var id, nodeToken string
	err := h.DB.QueryRow(
		"DELETE FROM devices WHERE poll_digest=? AND node_token<>'' AND expires>unixepoch() RETURNING node_id,node_token",
		hash,
	).Scan(&id, &nodeToken)
	if err == nil {
		send(w, link.Config{ID: id, Token: nodeToken, Hub: h.Origin})
		return
	}
	var ok int
	if h.DB.QueryRow("SELECT 1 FROM devices WHERE poll_digest=? AND node_id='' AND expires>unixepoch()", hash).Scan(&ok) == nil {
		w.WriteHeader(http.StatusAccepted)
		send(w, map[string]string{"status": "pending"})
		return
	}
	fail(w, 404, "接入请求无效或已过期")
}
