package console

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"net"
	"strings"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/protocol"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

const (
	browserPath   = "/api/studiowire"
	sessionCookie = "studiowire_session"
)

type webAuth struct {
	key   string
	store *studio.Service
}

func deny(c *app.RequestContext) {
	c.AbortWithStatusJSON(401, map[string]string{"error": "需要本机访问密钥"})
}

func checkOrigin(ctx context.Context, c *app.RequestContext) {
	host, origin := string(c.Host()), string(c.GetHeader("Origin"))
	if string(c.GetHeader("X-StudioWire")) != "1" || (origin != "" && origin != "http://"+host && origin != "https://"+host) {
		deny(c)
		return
	}
	c.Next(ctx)
}

func localAccess(host, remote string) bool {
	local, _, _ := net.SplitHostPort(host)
	ip, _, _ := net.SplitHostPort(remote)
	return net.ParseIP(ip).IsLoopback() && (local == "localhost" || net.ParseIP(local).IsLoopback())
}

func (a webAuth) validKey(header string) bool {
	return a.key != "" && subtle.ConstantTimeCompare([]byte(header), []byte("Bearer "+a.key)) == 1
}

func (a webAuth) requireKey(ctx context.Context, c *app.RequestContext) {
	if !localAccess(string(c.Host()), c.RemoteAddr().String()) && !a.validKey(string(c.GetHeader("Authorization"))) {
		deny(c)
		return
	}
	c.Next(ctx)
}

// Bind credentials to the requested host and the current access key. A new
// access key invalidates existing browser sessions on service restart.
func (a webAuth) digest(c *app.RequestContext, token string) []byte {
	mac := hmac.New(sha256.New, []byte(a.key))
	mac.Write(c.Host())
	mac.Write([]byte{0})
	mac.Write([]byte(token))
	return mac.Sum(nil)
}

func isHTTPS(c *app.RequestContext) bool {
	return string(c.Request.Scheme()) == "https" || strings.HasPrefix(string(c.GetHeader("Origin")), "https://")
}

func setSession(c *app.RequestContext, token string, age int) {
	// Behind a TLS proxy, later GETs may carry no Origin. Preserve Secure on renewal.
	secure := strings.HasPrefix(token, "s.") || isHTTPS(c)
	c.SetCookie(sessionCookie, token, age, browserPath, "", protocol.CookieSameSiteStrictMode, secure, true)
}

func sessionError(c *app.RequestContext) {
	c.AbortWithStatusJSON(500, map[string]string{"error": "无法读写登录信息，请稍后重试"})
}

func (a webAuth) login(_ context.Context, c *app.RequestContext) {
	if !a.validKey(string(c.GetHeader("Authorization"))) {
		deny(c)
		return
	}
	var q struct{ Remember bool }
	if !body(c, &q) {
		return
	}
	token := rand.Text()
	if isHTTPS(c) {
		token = "s." + token
	}
	if err := a.store.NewWebSession(a.digest(c, token), q.Remember, time.Now()); err != nil {
		sessionError(c)
		return
	}
	age := 0
	if q.Remember {
		age = int(studio.RememberFor.Seconds())
	}
	setSession(c, token, age)
	c.JSON(200, map[string]bool{"ok": true})
}

func (a webAuth) logout(_ context.Context, c *app.RequestContext) {
	if token := string(c.Cookie(sessionCookie)); token != "" {
		if err := a.store.RevokeWebSession(a.digest(c, token)); err != nil {
			sessionError(c)
			return
		}
	}
	setSession(c, "", -1)
	c.JSON(200, map[string]bool{"ok": true})
}

func (a webAuth) requireSession(ctx context.Context, c *app.RequestContext) {
	if localAccess(string(c.Host()), c.RemoteAddr().String()) {
		c.Next(ctx)
		return
	}
	token := string(c.Cookie(sessionCookie))
	if token == "" || a.key == "" {
		deny(c)
		return
	}
	session, err := a.store.WebSession(a.digest(c, token), time.Now())
	if err != nil {
		sessionError(c)
		return
	}
	if !session.Valid {
		deny(c)
		return
	}
	if session.Renewed {
		setSession(c, token, int(studio.RememberFor.Seconds()))
	}
	if session.Remembered {
		c.Set("session", "remembered")
	} else {
		c.Set("session", "temporary")
	}
	c.Next(ctx)
}
