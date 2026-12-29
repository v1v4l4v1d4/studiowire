package console

import (
	"bytes"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/cloudwego/hertz/pkg/app/server"
	"github.com/cloudwego/hertz/pkg/route"
	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
	"github.com/v1v4l4v1d4/studiowire/internal/webassets"
)

//go:embed static
var web embed.FS

func Assets() fs.FS {
	assets, err := fs.Sub(web, "static/dist")
	if err != nil {
		panic(err)
	}
	return assets
}

func language(c *app.RequestContext) i18n.Language {
	return i18n.Parse(string(c.GetHeader("Accept-Language")))
}

func reply(c *app.RequestContext, v any, err error) {
	if err == nil {
		c.JSON(200, v)
		return
	}
	code := 400
	switch {
	case errors.Is(err, studio.ErrMissing):
		code = 404
	case errors.Is(err, studio.ErrForbidden):
		code = 403
	case errors.Is(err, studio.ErrAnswerUnknown):
		code = 502
	case errors.Is(err, studio.ErrConflict), errors.Is(err, studio.ErrReuse), errors.Is(err, studio.ErrNotArchived), errors.Is(err, studio.ErrExpiredPrompt):
		code = 409
	}
	c.JSON(code, map[string]string{"error": language(c).Text(err.Error())})
}

func decodeJSON(data []byte, v any) bool {
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
}

func body(c *app.RequestContext, v any) bool {
	if !decodeJSON(c.Request.Body(), v) {
		reply(c, nil, errors.New("请求格式错误"))
		return false
	}
	return true
}

func setCORS(c *app.RequestContext) {
	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")
	c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-StudioWire, Accept, Accept-Language, X-Requested-With")
	c.Header("Access-Control-Allow-Private-Network", "true")
	c.Header("Access-Control-Max-Age", "600")
}

func HTTP(addr, key string, s *studio.Service) *server.Hertz {
	if _, portStr, err := net.SplitHostPort(addr); err == nil {
		if p, err := strconv.Atoi(portStr); err == nil && p > 0 {
			s.SetSelfPort(p)
		}
	}
	h := server.Default(server.WithHostPorts(addr), server.WithMaxRequestBodySize(32*1024*1024), server.WithDisablePreParseMultipartForm(true), server.WithWriteTimeout(75*time.Second))
	h.Use(func(ctx context.Context, c *app.RequestContext) {
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("Content-Security-Policy", "default-src 'self'; connect-src http: https:; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' data: blob:; frame-src 'self' http: https:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		c.Header("Referrer-Policy", "no-referrer")
		c.Header("Cache-Control", "no-store")
		if strings.HasPrefix(string(c.Path()), "/api/") {
			setCORS(c)
			c.Header("Content-Language", string(language(c)))
			if string(c.Method()) == "OPTIONS" {
				c.AbortWithStatus(204)
				return
			}
		}
		c.Next(ctx)
	})
	auth := webAuth{key: key}
	h.OPTIONS("/api/*any", func(_ context.Context, c *app.RequestContext) {
		setCORS(c)
		c.Header("Content-Language", string(language(c)))
		c.Status(204)
	})
	registerPreview(h, s)
	registerAPI(h.Group("/api", auth.requireAccess), s)
	for p := range webassets.RootPaths() {
		h.GET(p, static)
		h.HEAD(p, static)
	}
	h.GET("/assets/*file", static)
	h.HEAD("/assets/*file", static)
	return h
}

const artifactFrameCSP = "sandbox allow-scripts; default-src 'unsafe-inline' 'unsafe-eval' data: blob: https: http:; frame-src 'none'; frame-ancestors 'self'"
const previewFrameCSP = "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https: http: ws: wss:; frame-src 'self' blob: data:; frame-ancestors *"

func hasDotSegment(escapedPath string) bool {
	for _, seg := range strings.Split(escapedPath, "/") {
		if seg == ".." || strings.EqualFold(seg, "%2e%2e") || strings.EqualFold(seg, ".%2e") || strings.EqualFold(seg, "%2e.") {
			return true
		}
	}
	return false
}

func registerPreview(h *server.Hertz, s *studio.Service) {
	handle := func(ctx context.Context, c *app.RequestContext) {
		c.Header("Content-Security-Policy", previewFrameCSP)
		token := c.Param("token")
		method := string(c.Method())
		rawURI := string(c.Request.Header.RequestURI())
		if rawURI == "" {
			rawURI = string(c.URI().RequestURI())
		}
		rawEscapedPath, rawQuery, hasQuery := strings.Cut(rawURI, "?")
		if rawEscapedPath == "" {
			rawEscapedPath = string(c.Path())
		}
		if !hasQuery {
			rawQuery = string(c.URI().QueryString())
		}
		if strings.Contains(strings.ToLower(rawEscapedPath), "%2f") || hasDotSegment(rawEscapedPath) {
			c.AbortWithStatus(404)
			return
		}
		prefix := "/api/preview/" + token
		if rawEscapedPath == prefix && method == "GET" {
			target := prefix + "/"
			if rawQuery != "" {
				target += "?" + rawQuery
			}
			c.Redirect(307, []byte(target))
			return
		}
		if rawEscapedPath != prefix && !strings.HasPrefix(rawEscapedPath, prefix+"/") {
			c.AbortWithStatus(404)
			return
		}
		subPath := strings.TrimPrefix(rawEscapedPath, prefix)
		if subPath == "" {
			subPath = "/"
		}
		basePrefix := strings.TrimSpace(string(c.GetHeader("X-StudioWire-Preview-Base")))
		resp, err := s.WithLanguage(language(c)).ProxyPreview(
			ctx,
			token,
			subPath,
			rawQuery,
			method,
			string(c.GetHeader("Content-Type")),
			string(c.GetHeader("Accept")),
			basePrefix,
			c.Request.Body(),
		)
		if err != nil {
			reply(c, nil, err)
			return
		}
		if resp.Location != "" {
			c.Header("Location", resp.Location)
		}
		if method == "HEAD" {
			c.Header("Content-Type", resp.ContentType)
			c.Status(resp.Status)
			return
		}
		c.Data(resp.Status, resp.ContentType, resp.Body)
	}
	for _, method := range []string{"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"} {
		h.Handle(method, "/api/preview/:token", handle)
		h.Handle(method, "/api/preview/:token/*path", handle)
	}
}

func registerAPI(api *route.RouterGroup, s *studio.Service) {
	api.GET("/sessions", func(_ context.Context, c *app.RequestContext) {
		c.JSON(200, localCatalog(s.Desktop.Sessions(), language(c)))
	})
	api.GET("/rooms", func(_ context.Context, c *app.RequestContext) {
		rooms, e := s.Rooms()
		if e != nil {
			reply(c, nil, e)
			return
		}
		lang := language(c)
		for i := range rooms {
			localRoom(&rooms[i], lang)
		}
		// encoding/json sorts map keys, including member IDs.
		snapshot := map[string]any{"rooms": rooms, "sidecar": s.Desktop.Ready(), "binary_upload": true}
		hash := sha256.New()
		hash.Write(c.GetHeader("Accept-Language"))
		hash.Write([]byte{0})
		if err := json.NewEncoder(hash).Encode(snapshot); err != nil {
			reply(c, nil, err)
			return
		}
		digest := hex.EncodeToString(hash.Sum(nil)[:12])
		if digest == c.Query("digest") {
			c.JSON(200, map[string]any{"unchanged": true, "digest": digest})
			return
		}
		snapshot["digest"] = digest
		c.JSON(200, snapshot)
	})
	api.POST("/rooms/:id/seen", func(_ context.Context, c *app.RequestContext) {
		var req struct {
			ID int64 `json:"id"`
		}
		if !body(c, &req) {
			return
		}
		seen, err := s.MarkSeen(c.Param("id"), req.ID)
		reply(c, map[string]int64{"last_seen_id": seen}, err)
	})
	api.POST("/rooms", func(_ context.Context, c *app.RequestContext) {
		var q struct {
			Name          string                       `json:"name"`
			Members       map[string]studio.MemberSpec `json:"members"`
			InitialPrompt string                       `json:"initial_prompt"`
			// Legacy two-sided fields remain accepted from older web clients.
			Codex        string `json:"codex"`
			Antigravity  string `json:"antigravity"`
			CodexProject string `json:"codex_project"`
			AgyProject   string `json:"antigravity_project"`
		}
		if !body(c, &q) {
			return
		}
		members := q.Members
		if members == nil {
			members = map[string]studio.MemberSpec{}
			if q.Codex != "" || q.CodexProject != "" {
				members[studio.Codex] = studio.MemberSpec{SessionID: q.Codex, ProjectID: q.CodexProject}
			}
			if q.Antigravity != "" || q.AgyProject != "" {
				members[studio.Agy] = studio.MemberSpec{SessionID: q.Antigravity, ProjectID: q.AgyProject}
			}
		}
		room, e := s.WithLanguage(language(c)).CreateRoom(q.Name, members, q.InitialPrompt)
		localRoom(&room, language(c))
		reply(c, room, e)
	})
	api.POST("/rooms/:id/members", func(_ context.Context, c *app.RequestContext) {
		var q struct {
			Changes       map[string]studio.MemberSpec `json:"changes"`
			InitialPrompt string                       `json:"initial_prompt"`
			// Legacy single-side add/modify payload.
			Side      string `json:"side"`
			SessionID string `json:"session_id"`
			ProjectID string `json:"project_id"`
		}
		if !body(c, &q) {
			return
		}
		changes := q.Changes
		if changes == nil && q.Side != "" {
			changes = map[string]studio.MemberSpec{q.Side: {SessionID: q.SessionID, ProjectID: q.ProjectID}}
		}
		room, e := s.WithLanguage(language(c)).UpdateMembers(c.Param("id"), changes, q.InitialPrompt)
		localRoom(&room, language(c))
		reply(c, room, e)
	})
	api.POST("/rooms/:id/name", func(_ context.Context, c *app.RequestContext) {
		var q struct {
			Name string `json:"name"`
		}
		if !body(c, &q) {
			return
		}
		room, e := s.Rename(c.Param("id"), q.Name)
		localRoom(&room, language(c))
		reply(c, room, e)
	})
	api.POST("/rooms/:id/pins", func(_ context.Context, c *app.RequestContext) {
		var q struct {
			TargetType string `json:"target_type"`
			MessageID  int64  `json:"message_id"`
			Path       string `json:"path"`
			Kind       string `json:"kind"`
			Sender     string `json:"sender"`
			MediaID    string `json:"media_id"`
			Line       int    `json:"line"`
			EndLine    int    `json:"end_line"`
			Title      string `json:"title"`
		}
		if !body(c, &q) {
			return
		}
		room, err := s.AddPin(c.Param("id"), studio.Pin{
			TargetType: q.TargetType, MessageID: q.MessageID, Path: q.Path, Kind: q.Kind,
			Sender: q.Sender, MediaID: q.MediaID, Line: q.Line, EndLine: q.EndLine, Title: q.Title,
		})
		localRoom(&room, language(c))
		reply(c, room, err)
	})
	api.POST("/rooms/:id/pins/delete", func(_ context.Context, c *app.RequestContext) {
		var q struct {
			ID int64 `json:"id"`
		}
		if !body(c, &q) {
			return
		}
		room, err := s.DeletePin(c.Param("id"), q.ID)
		localRoom(&room, language(c))
		reply(c, room, err)
	})
	api.POST("/rooms/:id/pins/reorder", func(_ context.Context, c *app.RequestContext) {
		var q struct {
			IDs []int64 `json:"ids"`
		}
		if !body(c, &q) {
			return
		}
		room, err := s.ReorderPins(c.Param("id"), q.IDs)
		localRoom(&room, language(c))
		reply(c, room, err)
	})
	api.POST("/rooms/:id/archive", func(_ context.Context, c *app.RequestContext) {
		reply(c, map[string]bool{"archived": true}, s.Archive(c.Param("id")))
	})
	api.POST("/rooms/:id/delete", func(_ context.Context, c *app.RequestContext) {
		reply(c, map[string]bool{"deleted": true}, s.Delete(c.Param("id")))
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
		onlyUser := c.Query("filter") == "mine"
		ms, e := s.History(c.Param("id"), before, onlyUser)
		for i := range ms {
			localMessage(&ms[i], language(c))
		}
		reply(c, ms, e)
	})
	api.POST("/rooms/:id/comments", func(_ context.Context, c *app.RequestContext) {
		var q struct {
			studio.Selection
			Key string `json:"key"`
		}
		if !body(c, &q) {
			return
		}
		comment, e := s.AddComment(c.Param("id"), q.Key, q.Selection)
		reply(c, comment, e)
	})
	api.POST("/rooms/:id/comments/update", func(_ context.Context, c *app.RequestContext) {
		var q struct {
			ID   int64  `json:"id"`
			Text string `json:"text"`
		}
		if !body(c, &q) {
			return
		}
		comment, err := s.UpdateComment(c.Param("id"), q.ID, q.Text)
		reply(c, comment, err)
	})
	api.POST("/rooms/:id/comments/delete", func(_ context.Context, c *app.RequestContext) {
		var q struct {
			ID int64 `json:"id"`
		}
		if !body(c, &q) {
			return
		}
		reply(c, map[string]bool{"deleted": true}, s.DeleteComment(c.Param("id"), q.ID))
	})
	api.GET("/rooms/:id/artifact", func(_ context.Context, c *app.RequestContext) {
		rawPath := c.Query("path")
		if strings.TrimSpace(rawPath) == "" {
			reply(c, nil, studio.ErrArtifactMissing)
			return
		}
		sender := c.Query("sender")
		if c.Query("raw") == "1" {
			data, mimeType, err := s.ArtifactRaw(c.Param("id"), rawPath, sender, c.Query("thumb") == "1")
			if err != nil {
				reply(c, nil, err)
				return
			}
			c.Data(200, mimeType, data)
			return
		}
		artifact, err := s.WithLanguage(language(c)).Artifact(c.Param("id"), rawPath, sender)
		if err != nil {
			reply(c, nil, err)
			return
		}
		reply(c, artifact, nil)
	})
	api.POST("/rooms/:id/preview/revoke", func(_ context.Context, c *app.RequestContext) {
		var q struct {
			Path string `json:"path"`
		}
		if !body(c, &q) {
			return
		}
		reply(c, map[string]bool{"revoked": true}, s.RevokePreview(c.Param("id"), q.Path))
	})
	api.POST("/rooms/:id/answers", func(_ context.Context, c *app.RequestContext) {
		var a studio.Answer
		if body(c, &a) {
			reply(c, map[string]bool{"submitted": true}, s.Answer(c.Param("id"), a))
		}
	})
	api.POST("/rooms/:id/messages", func(_ context.Context, c *app.RequestContext) {
		q, err := messageBody(c)
		if err != nil {
			reply(c, nil, err)
			return
		}
		msg, e := s.WithLanguage(language(c)).FromUserWithComments(c.Param("id"), q.To, q.Key, q.Body, q.Images, q.CommentIDs)
		localMessage(&msg, language(c))
		reply(c, msg, e)
	})
	api.GET("/media/:day/:file", func(_ context.Context, c *app.RequestContext) {
		data, mimeType, err := s.Media(c.Param("day"), c.Param("file"), c.Query("thumb") == "1")
		if err != nil {
			reply(c, nil, err)
			return
		}
		if mimeType == "application/octet-stream" {
			c.Header("Content-Disposition", "attachment")
		}
		c.Data(200, mimeType, data)
	})
}

func static(_ context.Context, c *app.RequestContext) {
	p, kind := webassets.Resolve(string(c.Path()))
	if p == "" {
		c.AbortWithStatus(404)
		return
	}
	data, err := web.ReadFile("static/dist/" + p)
	if err != nil {
		c.AbortWithStatus(404)
		return
	}
	if p == "artifact-frame.html" {
		c.Header("Content-Security-Policy", artifactFrameCSP)
	}
	c.Data(200, kind, data)
}
