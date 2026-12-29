// Package link connects a StudioWire node to its Hub over an outbound WebSocket.
// A frame has one JSON header, LF, and raw bytes (including binary image data).
package link

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
)

const MaxBody = 32 << 20
const MaxFrame = MaxBody + 4096

type Packet struct {
	Language i18n.Language `json:"lang,omitempty"`
	ID       uint64        `json:"id"`
	Method   string        `json:"method,omitempty"`
	Path     string        `json:"path,omitempty"`
	Base     string        `json:"base,omitempty"`
	Location string        `json:"loc,omitempty"`
	Status   int           `json:"status,omitempty"`
	Type     string        `json:"type,omitempty"`
	Body     []byte        `json:"-"`
}

var readPath = regexp.MustCompile(`^/api/(rooms|sessions|rooms/[a-zA-Z0-9-]+/(messages|artifact)|media/[0-9-]+/[a-zA-Z0-9-]+\.[a-z0-9]{1,12})$`)
var writePath = regexp.MustCompile(`^/api/rooms(/[a-zA-Z0-9-]+/(archive|delete|members|messages|answers|seen|comments(/(delete|update))?|pins(/(delete|reorder))?|name|preview/revoke))?$`)
var previewPath = regexp.MustCompile(`^/api/preview/[a-f0-9]{48}(?:/.*)?$`)

func IsPreviewPath(path string) bool {
	return previewPath.MatchString(path)
}

// No arbitrary URLs, request headers, methods, or local administration endpoints.
func Allowed(method, path string) bool {
	if IsPreviewPath(path) {
		switch method {
		case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
			return true
		}
		return false
	}
	return (method == http.MethodGet && readPath.MatchString(path)) || (method == http.MethodPost && writePath.MatchString(path))
}

// Only forward the multipart boundary on message uploads, or safe media types on sandboxed localhost previews.
func UploadType(method, path, contentType string) string {
	if IsPreviewPath(path) {
		if contentType == "" || len(contentType) > 256 {
			return ""
		}
		kind, params, err := mime.ParseMediaType(contentType)
		if err != nil || kind == "" {
			return ""
		}
		return mime.FormatMediaType(kind, params)
	}
	if method == http.MethodPost && strings.HasSuffix(path, "/messages") {
		kind, params, err := mime.ParseMediaType(contentType)
		if b := params["boundary"]; err == nil && kind == "multipart/form-data" && len(b) > 0 && len(b) <= 70 {
			return mime.FormatMediaType(kind, map[string]string{"boundary": b})
		}
	}
	return "application/json"
}

func Write(ctx context.Context, c *websocket.Conn, p Packet) error {
	head, err := json.Marshal(p)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	head = append(head, '\n')
	if len(p.Body) <= 64<<10 {
		return c.Write(ctx, websocket.MessageBinary, append(head, p.Body...))
	}
	// Avoid creating a second copy of an entire photo batch just to prepend its header.
	w, err := c.Writer(ctx, websocket.MessageBinary)
	if err != nil {
		return err
	}
	if _, err = w.Write(head); err == nil {
		_, err = w.Write(p.Body)
	}
	if err != nil {
		_ = c.CloseNow()
		return err
	}
	return w.Close()
}
func Read(ctx context.Context, c *websocket.Conn) (p Packet, err error) {
	typ, data, err := c.Read(ctx)
	if err != nil {
		return p, err
	}
	h, b, ok := bytes.Cut(data, []byte{'\n'})
	if typ != websocket.MessageBinary || !ok || len(h) > 4095 || len(b) > MaxBody || json.Unmarshal(h, &p) != nil || p.ID == 0 {
		return p, errors.New("invalid frame")
	}
	p.Body = b
	return p, nil
}

func Heartbeat(ctx context.Context, c *websocket.Conn) {
	t := time.NewTicker(20 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			ping, stop := context.WithTimeout(ctx, 10*time.Second)
			err := c.Ping(ping)
			stop()
			if err != nil {
				c.CloseNow()
				return
			}
		}
	}
}
