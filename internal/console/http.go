package console

import (
	"bytes"
	"context"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

//go:embed static
var web embed.FS

func reply(c *app.RequestContext, v any, err error) {
	if err == nil {
		c.JSON(200, v)
		return
	}
	code := 400
	switch {
	case errors.Is(err, studio.ErrMissing):
		code = 404
	case errors.Is(err, studio.ErrConflict), errors.Is(err, studio.ErrReuse):
		code = 409
	}
	c.JSON(code, map[string]string{"error": err.Error()})
}

func body(c *app.RequestContext, v any) bool {
	d := json.NewDecoder(bytes.NewReader(c.Request.Body()))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil || d.Decode(new(any)) != io.EOF {
		reply(c, nil, errors.New("请求格式错误"))
		return false
	}
	return true
}

func authorized(host, remote, origin, header, key string) bool {
	if origin != "" && origin != "http://"+host && origin != "https://"+host {
		return false
	}
	local, _, _ := net.SplitHostPort(host)
	ip, _, _ := net.SplitHostPort(remote)
	if net.ParseIP(ip).IsLoopback() && (local == "localhost" || net.ParseIP(local).IsLoopback()) {
		return true
	}
	return key != "" && subtle.ConstantTimeCompare([]byte(header), []byte("Bearer "+key)) == 1
}

func HTTP(addr, key string, s *studio.Service) *server.Hertz {
	h := server.Default(server.WithHostPorts(addr), server.WithMaxRequestBodySize(100000), server.WithWriteTimeout(40*time.Second))
	h.Use(func(ctx context.Context, c *app.RequestContext) {
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		c.Header("Referrer-Policy", "no-referrer")
		c.Header("Cache-Control", "no-store")
		c.Next(ctx)
	})
	api := h.Group("/api", func(ctx context.Context, c *app.RequestContext) {
		get := func(name string) string { return string(c.GetHeader(name)) }
		if get("X-StudioWire") != "1" || !authorized(string(c.Host()), c.RemoteAddr().String(), get("Origin"), get("Authorization"), key) {
			c.AbortWithStatusJSON(401, map[string]string{"error": "需要本机访问密钥"})
			return
		}
		c.Next(ctx)
	})
	api.GET("/sessions", func(_ context.Context, c *app.RequestContext) { c.JSON(200, s.Desktop.Sessions()) })
	api.GET("/rooms", func(_ context.Context, c *app.RequestContext) {
		rooms, e := s.Rooms()
		reply(c, map[string]any{"rooms": rooms, "sidecar": s.Desktop.Ready()}, e)
	})
	api.POST("/rooms", func(_ context.Context, c *app.RequestContext) {
		var q struct{ Name, Codex, Antigravity string }
		if !body(c, &q) {
			return
		}
		room, e := s.Create(q.Name, q.Codex, q.Antigravity)
		reply(c, room, e)
	})
	api.POST("/rooms/:id/archive", func(_ context.Context, c *app.RequestContext) {
		reply(c, map[string]bool{"archived": true}, s.Archive(c.Param("id")))
	})
	api.GET("/rooms/:id/messages", func(_ context.Context, c *app.RequestContext) {
		var before int64
		if v := c.Query("before"); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n < 1 {
				reply(c, nil, errors.New("无效的分页位置"))
				return
			}
			before = n
		}
		ms, e := s.History(c.Param("id"), before)
		reply(c, ms, e)
	})
	api.POST("/rooms/:id/messages", func(_ context.Context, c *app.RequestContext) {
		var q struct{ To, Body, Key string }
		if !body(c, &q) {
			return
		}
		msg, e := s.FromUser(c.Param("id"), q.To, q.Key, q.Body)
		reply(c, msg, e)
	})
	static := func(_ context.Context, c *app.RequestContext) {
		p := string(c.Path())
		if p == "/" {
			p = "/index.html"
		}
		if strings.Contains(p, "..") {
			c.AbortWithStatus(404)
			return
		}
		data, err := web.ReadFile("static/dist" + p)
		if err != nil {
			c.AbortWithStatus(404)
			return
		}
		c.Data(200, mime.TypeByExtension(path.Ext(p)), data)
	}
	h.GET("/", static)
	h.GET("/assets/*file", static)
	return h
}
