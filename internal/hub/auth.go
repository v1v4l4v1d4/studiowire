package hub

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"golang.org/x/oauth2"
)

type Google struct {
	Config         oauth2.Config
	UserInfo       string
	photoTransport http.RoundTripper
}

func LoadGoogle(file, origin string) (*Google, error) {
	var credentials struct {
		Web struct {
			ID     string   `json:"client_id"`
			Secret string   `json:"client_secret"`
			URIs   []string `json:"redirect_uris"`
		} `json:"web"`
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	if json.Unmarshal(data, &credentials) != nil || credentials.Web.ID == "" || credentials.Web.Secret == "" {
		return nil, errors.New("invalid Google web credentials")
	}
	redirect := origin + "/hub/google/callback"
	for _, uri := range credentials.Web.URIs {
		if uri == redirect {
			return &Google{Config: oauth2.Config{
				ClientID: credentials.Web.ID, ClientSecret: credentials.Web.Secret, RedirectURL: redirect, Scopes: []string{"openid", "email", "profile"},
				Endpoint: oauth2.Endpoint{AuthURL: "https://accounts.google.com/o/oauth2/v2/auth", TokenURL: "https://oauth2.googleapis.com/token", AuthStyle: oauth2.AuthStyleInParams},
			}, UserInfo: "https://openidconnect.googleapis.com/v1/userinfo"}, nil
		}
	}
	return nil, errors.New("missing Google redirect URI: " + redirect)
}

func (h *Hub) cookie(name, value string, maxAge int) *http.Cookie {
	secure := strings.HasPrefix(h.Origin, "https:")
	if secure {
		name = "__Secure-" + name
	}
	return &http.Cookie{Name: name, Value: value, MaxAge: maxAge, Secure: secure, HttpOnly: true, Path: "/hub/", SameSite: http.SameSiteLaxMode}
}
func (h *Hub) value(r *http.Request, name string) string {
	c, err := r.Cookie(h.cookie(name, "", 0).Name)
	if err != nil {
		return ""
	}
	return c.Value
}
func (h *Hub) session(r *http.Request) string {
	var email string
	_ = h.DB.QueryRow("SELECT email FROM sessions WHERE digest=? AND expires>unixepoch()", digest(h.value(r, "sw_session"))).Scan(&email)
	return email
}
func (h *Hub) user(fn func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		email := h.session(r)
		if email == "" {
			fail(w, 401, "请先登录")
			return
		}
		fn(w, r, email)
	}
}
func (h *Hub) issueSession(w http.ResponseWriter, email string) bool {
	token := random()
	const age = 180 * 24 * 60 * 60
	_, err := h.DB.Exec("INSERT INTO sessions VALUES(?,?,unixepoch()+?)", digest(token), email, age)
	if err != nil {
		fail(w, 500, "无法登录")
		return false
	}
	http.SetCookie(w, h.cookie("sw_session", token, age))
	return true
}
func (h *Hub) logout(w http.ResponseWriter, r *http.Request) {
	_, err := h.DB.Exec("DELETE FROM sessions WHERE digest=?", digest(h.value(r, "sw_session")))
	if err != nil {
		fail(w, 500, "退出失败")
		return
	}
	http.SetCookie(w, h.cookie("sw_session", "", -1))
	w.WriteHeader(204)
}

type Node struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Online bool   `json:"online"`
}

func (h *Hub) me(w http.ResponseWriter, r *http.Request) {
	email := h.session(r)
	var name, avatar string
	list := []Node{}
	if email != "" {
		_ = h.DB.QueryRow("SELECT name,avatar_id FROM profiles WHERE email=?", email).Scan(&name, &avatar)
		rows, err := h.DB.Query("SELECT id,name FROM nodes WHERE email=? ORDER BY rowid", email)
		if err != nil {
			fail(w, 500, "读取节点失败")
			return
		}
		defer rows.Close()
		for rows.Next() {
			var n Node
			if rows.Scan(&n.ID, &n.Name) == nil {
				list = append(list, n)
			}
		}
		rows.Close()
		h.mu.Lock()
		for i := range list {
			list[i].Online = h.live[list[i].ID] != nil
		}
		h.mu.Unlock()
	}
	send(w, map[string]any{"email": email, "name": name, "avatar": avatar, "nodes": list, "google": h.Google != nil, "android": h.APK != ""})
}

// An administrative login code is scoped to an existing account and single-use.
// Android browser handoffs additionally require the app's original verifier.
func (h *Hub) login(w http.ResponseWriter, r *http.Request) {
	var q struct{ Email, Code, Verifier string }
	if !parse(w, r, &q) {
		return
	}
	kind := "login"
	if q.Verifier != "" {
		kind = "android:" + digest(q.Verifier)
	}
	var email string
	err := h.DB.QueryRow("DELETE FROM codes WHERE kind=? AND digest=? AND (email=? OR ?<>'login') AND expires>unixepoch() RETURNING email", kind, digest(strings.TrimSpace(q.Code)), mail(q.Email), kind).Scan(&email)
	if err != nil {
		fail(w, 401, "登录码无效或已过期")
		return
	}
	if h.issueSession(w, email) {
		send(w, map[string]string{"email": email})
	}
}

var challengePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

func (h *Hub) startGoogle(w http.ResponseWriter, r *http.Request) {
	if h.Google == nil {
		fail(w, 503, "Google 登录尚未启用")
		return
	}
	challenge := r.URL.Query().Get("android")
	if challenge != "" && !challengePattern.MatchString(challenge) {
		fail(w, 400, "无效请求")
		return
	}
	verifier := oauth2.GenerateVerifier()
	// Bind the OAuth state and optional Android challenge to this browser.
	state := random()
	http.SetCookie(w, h.cookie("sw_oauth", state+"."+verifier+"."+challenge, 600))
	http.Redirect(w, r, h.Google.Config.AuthCodeURL(state, oauth2.S256ChallengeOption(verifier), oauth2.SetAuthURLParam("prompt", "select_account")), 302)
}
func (h *Hub) finishGoogle(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(h.value(r, "sw_oauth"), ".")
	http.SetCookie(w, h.cookie("sw_oauth", "", -1))
	reject := func() { http.Redirect(w, r, "/?login=failed", 303) }
	if h.Google == nil || len(parts) != 3 || len(parts[0]) < 40 || subtle.ConstantTimeCompare([]byte(parts[0]), []byte(r.URL.Query().Get("state"))) != 1 || r.URL.Query().Get("code") == "" {
		reject()
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	token, err := h.Google.Config.Exchange(ctx, r.URL.Query().Get("code"), oauth2.VerifierOption(parts[1]))
	if err != nil {
		reject()
		return
	}
	// Only the server-redeemed access token is used. Never trust a client-supplied email.
	req, err := http.NewRequestWithContext(ctx, "GET", h.Google.UserInfo, nil)
	if err != nil {
		reject()
		return
	}
	token.SetAuthHeader(req)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		reject()
		return
	}
	defer res.Body.Close()
	var user struct {
		Email, Sub, Name, Picture string
		Verified                  bool `json:"email_verified"`
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 16384)).Decode(&user) != nil || !user.Verified || user.Sub == "" {
		reject()
		return
	}
	email := mail(user.Email)
	if !strings.Contains(email, "@") {
		reject()
		return
	}
	// Keep the allowlist as the default. Never replace a bound Google subject,
	// even if Google later verifies the same email for a different account.
	query := "UPDATE accounts SET subject=?1 WHERE email=?2 AND (subject IS NULL OR subject=?1)"
	if h.GoogleSignup {
		query = `INSERT INTO accounts(subject,email) VALUES(?1,?2)
			ON CONFLICT(email) DO UPDATE SET subject=excluded.subject
			WHERE accounts.subject IS NULL OR accounts.subject=excluded.subject`
	}
	// Resolve the optional photo before opening a transaction on the single DB connection.
	photo := h.Google.photo(ctx, user.Picture)
	tx, err := h.DB.BeginTx(r.Context(), nil)
	if err != nil {
		reject()
		return
	}
	defer tx.Rollback()
	result, err := tx.Exec(query, user.Sub, email)
	if err != nil {
		reject()
		return
	}
	if n, _ := result.RowsAffected(); n != 1 {
		reject()
		return
	}
	var avatarID string
	if len(photo) != 0 {
		avatarID = digest(string(photo))
	}
	_, err = tx.Exec(`INSERT INTO profiles(email,name,avatar_id,avatar) VALUES(?,?,?,?)
		ON CONFLICT(email) DO UPDATE SET name=excluded.name, avatar_id=excluded.avatar_id, avatar=excluded.avatar`,
		email, strings.TrimSpace(user.Name), avatarID, photo)
	if err != nil || tx.Commit() != nil {
		reject()
		return
	}
	if parts[2] != "" {
		if !challengePattern.MatchString(parts[2]) {
			reject()
			return
		}
		code, err := h.Issue(email, "android:"+parts[2])
		if err != nil {
			reject()
			return
		}
		http.Redirect(w, r, "studiowire://login?code="+url.QueryEscape(code)+"&challenge="+parts[2], 303)
		return
	}
	if h.issueSession(w, email) {
		http.Redirect(w, r, "/", 303)
	}
}
