package studio

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/v1v4l4v1d4/studiowire/internal/i18n"
)

const (
	previewTokenTTL         = 30 * time.Minute
	maxPreviewTokens        = 128
	previewRequestTimeout   = 15 * time.Second
	MaxPreviewResponseBytes = MaxArtifactVideoBytes
)

var (
	errPreviewOnlyLoopback error = artifactForbiddenError("仅支持预览当前工作室授权的本机 localhost 端口")
	errPreviewPortRange    error = artifactForbiddenError("仅支持预览 1024–65535 范围内的本机 HTTP 端口")
	errPreviewSelfPort     error = artifactForbiddenError("不能在工作室预览面板中嵌套打开 StudioWire 自身服务端口")
	errPreviewArchived     error = artifactForbiddenError("已归档工作室已停止本机端口预览")
	errPreviewUnauthorized error = artifactForbiddenError("该本机端口未在当前活动工作室的 Agent 消息中授权预览")
	errPreviewExpired      error = artifactForbiddenError("预览会话已失效，请从工作室消息重新打开链接")

	previewTokenPattern  = regexp.MustCompile(`^[a-f0-9]{48}$`)
	previewBasePattern   = regexp.MustCompile(`^/(?:api/preview/[a-f0-9]{48}|hub/preview/[a-zA-Z0-9-]+/[a-f0-9]{48})$`)
	previewMsgURLPattern = regexp.MustCompile(`(?i)(?:^|[^a-zA-Z0-9+.-])http://(?:localhost|127\.0\.0\.1|\[::1\]):(\d{4,5})(?:$|[^0-9a-zA-Z])`)
	htmlAttrPattern      = regexp.MustCompile(`(?i)(\b(?:href|src|action|poster)\s*=\s*)(["'])(/[^"']*)`)
	cssURLPattern        = regexp.MustCompile(`(?i)(\burl\(\s*["']?|@import\s+["'])(/[^"')\s]*)`)
	jsImportPattern      = regexp.MustCompile(`(\b(?:from|import)\s+|\bimport\s*\(\s*)(["'])(/[^"']*)`)

	previewHeadOpenRegex     = regexp.MustCompile(`(?i)<head(?:\s[^>]*)?>`)
	previewRootOpenRegex     = regexp.MustCompile(`(?i)<html(?:\s[^>]*)?>`)
	previewDoctypeRegex      = regexp.MustCompile(`(?i)^\s*<!doctype[^>]*>`)
	previewBodyOrScriptRegex = regexp.MustCompile(`(?i)<(?:body|script)\b`)
	previewBodyOpenRegex     = regexp.MustCompile(`(?i)<body\b`)
	previewCharsetMetaRegex  = regexp.MustCompile(`(?i)<meta\b[^>]*\bcharset\s*=`)
)

type previewEntry struct {
	token    string
	roomID   string
	port     int
	lastUsed time.Time
}

type previewRegistry struct {
	mu       sync.Mutex
	selfPort int
	byToken  map[string]*previewEntry
	byKey    map[string]string
}

func newPreviewRegistry() *previewRegistry {
	return &previewRegistry{
		byToken: map[string]*previewEntry{},
		byKey:   map[string]string{},
	}
}

// SetSelfPort records StudioWire's own console port so self-preview loops are blocked.
func (s *Service) SetSelfPort(port int) {
	if s.previews == nil || port <= 0 {
		return
	}
	s.previews.mu.Lock()
	s.previews.selfPort = port
	for tok, entry := range s.previews.byToken {
		if entry.port == port {
			delete(s.previews.byToken, tok)
			delete(s.previews.byKey, previewKey(entry.roomID, entry.port))
		}
	}
	s.previews.mu.Unlock()
}

func (s *Service) selfPort() int {
	if s.previews == nil {
		return 0
	}
	s.previews.mu.Lock()
	defer s.previews.mu.Unlock()
	return s.previews.selfPort
}

func previewKey(roomID string, port int) string {
	return roomID + ":" + strconv.Itoa(port)
}

// RevokeRoomPreviews immediately drops all active preview tokens for a room.
func (s *Service) RevokeRoomPreviews(roomID string) {
	if s.previews == nil || roomID == "" {
		return
	}
	s.previews.mu.Lock()
	for tok, entry := range s.previews.byToken {
		if entry.roomID == roomID {
			delete(s.previews.byToken, tok)
			delete(s.previews.byKey, previewKey(entry.roomID, entry.port))
		}
	}
	s.previews.mu.Unlock()
}

// RevokePreview immediately invalidates any active preview token for the given localhost URL's port in roomID.
func (s *Service) RevokePreview(roomID, rawURL string) error {
	var exists int
	if err := s.db.QueryRow("SELECT 1 FROM rooms WHERE id=?", roomID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrMissing
		}
		return err
	}
	target, isURL, urlErr := s.parsePreviewURL(rawURL)
	if !isURL || urlErr != nil {
		return errors.New("请求无效")
	}
	if s.previews == nil {
		return nil
	}
	key := previewKey(roomID, target.Port)
	s.previews.mu.Lock()
	if tok, ok := s.previews.byKey[key]; ok {
		delete(s.previews.byKey, key)
		delete(s.previews.byToken, tok)
	}
	for tok, entry := range s.previews.byToken {
		if entry.roomID == roomID && entry.port == target.Port {
			delete(s.previews.byToken, tok)
		}
	}
	s.previews.mu.Unlock()
	return nil
}

func (r *previewRegistry) pruneLocked(now time.Time) {
	for tok, entry := range r.byToken {
		if now.Sub(entry.lastUsed) > previewTokenTTL {
			delete(r.byToken, tok)
			delete(r.byKey, previewKey(entry.roomID, entry.port))
		}
	}
	for len(r.byToken) >= maxPreviewTokens {
		var oldestTok string
		var oldestTime time.Time
		for tok, entry := range r.byToken {
			if oldestTok == "" || entry.lastUsed.Before(oldestTime) {
				oldestTok = tok
				oldestTime = entry.lastUsed
			}
		}
		if oldestTok == "" {
			break
		}
		if victim := r.byToken[oldestTok]; victim != nil {
			delete(r.byKey, previewKey(victim.roomID, victim.port))
		}
		delete(r.byToken, oldestTok)
	}
}

func (s *Service) issuePreviewToken(roomID string, port int) (string, error) {
	if s.previews == nil {
		return "", errPreviewExpired
	}
	now := time.Now()
	key := previewKey(roomID, port)
	s.previews.mu.Lock()
	defer s.previews.mu.Unlock()
	s.previews.pruneLocked(now)
	if existingTok, ok := s.previews.byKey[key]; ok {
		if entry := s.previews.byToken[existingTok]; entry != nil {
			entry.lastUsed = now
			return existingTok, nil
		}
		delete(s.previews.byKey, key)
	}
	var raw [24]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	tok := hex.EncodeToString(raw[:])
	s.previews.byToken[tok] = &previewEntry{
		token:    tok,
		roomID:   roomID,
		port:     port,
		lastUsed: now,
	}
	s.previews.byKey[key] = tok
	return tok, nil
}

func (s *Service) lookupPreviewToken(token string) (roomID string, port int, err error) {
	if s.previews == nil || !previewTokenPattern.MatchString(token) {
		return "", 0, errPreviewExpired
	}
	now := time.Now()
	s.previews.mu.Lock()
	entry := s.previews.byToken[token]
	selfPort := s.previews.selfPort
	if entry == nil {
		s.previews.mu.Unlock()
		return "", 0, errPreviewExpired
	}
	if now.Sub(entry.lastUsed) > previewTokenTTL {
		delete(s.previews.byToken, token)
		delete(s.previews.byKey, previewKey(entry.roomID, entry.port))
		s.previews.mu.Unlock()
		return "", 0, errPreviewExpired
	}
	if selfPort > 0 && entry.port == selfPort {
		delete(s.previews.byToken, token)
		delete(s.previews.byKey, previewKey(entry.roomID, entry.port))
		s.previews.mu.Unlock()
		return "", 0, errPreviewSelfPort
	}
	entry.lastUsed = now
	roomID, port = entry.roomID, entry.port
	s.previews.mu.Unlock()

	var archived int
	if qErr := s.db.QueryRow("SELECT archived FROM rooms WHERE id=?", roomID).Scan(&archived); qErr != nil {
		if errors.Is(qErr, sql.ErrNoRows) {
			s.RevokeRoomPreviews(roomID)
			return "", 0, errPreviewExpired
		}
		return "", 0, qErr
	}
	if archived != 0 {
		s.RevokeRoomPreviews(roomID)
		return "", 0, errPreviewArchived
	}
	return roomID, port, nil
}

type parsedPreviewURL struct {
	Port        int
	SubPath     string
	RawQuery    string
	RawFragment string
	Canonical   string
	Name        string
}

func isHTTPURL(raw string) bool {
	lower := strings.ToLower(strings.TrimSpace(raw))
	return strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://")
}

func hasDotPathSegment(escapedPath string) bool {
	for _, seg := range strings.Split(escapedPath, "/") {
		if seg == ".." || strings.EqualFold(seg, "%2e%2e") || strings.EqualFold(seg, ".%2e") || strings.EqualFold(seg, "%2e.") {
			return true
		}
	}
	return false
}

func (s *Service) parsePreviewURL(raw string) (parsedPreviewURL, bool, error) {
	trimmed := strings.TrimSpace(raw)
	if !isHTTPURL(trimmed) {
		return parsedPreviewURL{}, false, nil
	}
	u, err := url.Parse(trimmed)
	if err != nil || !strings.EqualFold(u.Scheme, "http") || u.User != nil {
		return parsedPreviewURL{}, true, errPreviewOnlyLoopback
	}
	host := strings.ToLower(u.Hostname())
	if host != "localhost" && host != "127.0.0.1" && host != "::1" {
		return parsedPreviewURL{}, true, errPreviewOnlyLoopback
	}
	portStr := u.Port()
	if portStr == "" {
		return parsedPreviewURL{}, true, errPreviewPortRange
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1024 || port > 65535 {
		return parsedPreviewURL{}, true, errPreviewPortRange
	}
	if sp := s.selfPort(); sp > 0 && port == sp {
		return parsedPreviewURL{}, true, errPreviewSelfPort
	}
	subPath := u.EscapedPath()
	if subPath == "" {
		subPath = "/"
	} else if !strings.HasPrefix(subPath, "/") {
		subPath = "/" + subPath
	}
	rawFrag := u.EscapedFragment()
	canonical := fmt.Sprintf("http://localhost:%d%s", port, subPath)
	if u.RawQuery != "" {
		canonical += "?" + u.RawQuery
	}
	if rawFrag != "" {
		canonical += "#" + rawFrag
	}
	name := fmt.Sprintf("localhost:%d", port)
	if cleanPath := strings.TrimRight(u.Path, "/"); cleanPath != "" {
		name += cleanPath
	}
	if u.Fragment != "" {
		name += "#" + u.Fragment
	}
	return parsedPreviewURL{
		Port:        port,
		SubPath:     subPath,
		RawQuery:    u.RawQuery,
		RawFragment: rawFrag,
		Canonical:   canonical,
		Name:        name,
	}, true, nil
}

func (s *Service) isPortAuthorizedInRoom(roomID string, port int) error {
	if port < 1024 || port > 65535 {
		return errPreviewPortRange
	}
	if sp := s.selfPort(); sp > 0 && port == sp {
		return errPreviewSelfPort
	}
	var archived int
	if err := s.db.QueryRow("SELECT archived FROM rooms WHERE id=?", roomID).Scan(&archived); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrMissing
		}
		return err
	}
	if archived != 0 {
		return errPreviewArchived
	}
	rows, err := s.db.Query("SELECT body FROM messages WHERE room=? AND sender<>'user'", roomID)
	if err != nil {
		return err
	}
	defer rows.Close()
	want := strconv.Itoa(port)
	for rows.Next() {
		var body string
		if err := rows.Scan(&body); err != nil {
			return err
		}
		if !strings.Contains(body, want) {
			continue
		}
		for _, m := range previewMsgURLPattern.FindAllStringSubmatch(body, -1) {
			if len(m) == 2 && m[1] == want {
				return nil
			}
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return errPreviewUnauthorized
}

func (s *Service) urlArtifact(roomID string, target parsedPreviewURL) (Artifact, error) {
	if err := s.isPortAuthorizedInRoom(roomID, target.Port); err != nil {
		return Artifact{}, err
	}
	tok, err := s.issuePreviewToken(roomID, target.Port)
	if err != nil {
		return Artifact{}, err
	}
	previewPath := "preview/" + tok + target.SubPath
	if target.RawQuery != "" {
		previewPath += "?" + target.RawQuery
	}
	if target.RawFragment != "" {
		previewPath += "#" + target.RawFragment
	}
	comments, err := s.roomArtifactComments(roomID, target.Canonical)
	if err != nil {
		return Artifact{}, err
	}
	if comments == nil {
		comments = []Comment{}
	}
	return Artifact{
		Path:        target.Canonical,
		Name:        target.Name,
		Kind:        "url",
		MIME:        "text/html; charset=utf-8",
		PreviewPath: previewPath,
		Comments:    comments,
	}, nil
}

// PreviewResponse holds the upstream response rewritten for StudioWire's sandboxed preview frame.
type PreviewResponse struct {
	Status      int
	ContentType string
	Location    string
	Body        []byte
}

func dialLoopbackPort(ctx context.Context, port int) (net.Conn, error) {
	d := net.Dialer{Timeout: 3 * time.Second}
	portStr := strconv.Itoa(port)
	conn, err := d.DialContext(ctx, "tcp4", "127.0.0.1:"+portStr)
	if err == nil {
		return conn, nil
	}
	conn6, err6 := d.DialContext(ctx, "tcp6", "[::1]:"+portStr)
	if err6 == nil {
		return conn6, nil
	}
	return nil, err
}

func (s *Service) ProxyPreview(
	ctx context.Context,
	token, subPath, rawQuery, method, contentType, accept, basePrefix string,
	reqBody []byte,
) (PreviewResponse, error) {
	_, port, err := s.lookupPreviewToken(token)
	if err != nil {
		return PreviewResponse{}, err
	}
	if !previewBasePattern.MatchString(basePrefix) {
		basePrefix = "/api/preview/" + token
	}
	if subPath == "" {
		subPath = "/"
	} else if !strings.HasPrefix(subPath, "/") {
		subPath = "/" + subPath
	}
	if strings.ContainsAny(subPath, "?#\r\n") || strings.Contains(strings.ToLower(subPath), "%2f") || hasDotPathSegment(subPath) {
		return PreviewResponse{}, errors.New("请求无效")
	}
	parsedSub, parseSubErr := url.ParseRequestURI(subPath)
	if parseSubErr != nil || parsedSub.RawQuery != "" {
		return PreviewResponse{}, errors.New("请求无效")
	}
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
	default:
		return PreviewResponse{}, errors.New("请求无效")
	}

	rctx, cancel := context.WithTimeout(ctx, previewRequestTimeout)
	defer cancel()

	hostPort := fmt.Sprintf("localhost:%d", port)
	reqURL := &url.URL{
		Scheme:   "http",
		Host:     hostPort,
		Path:     parsedSub.Path,
		RawPath:  parsedSub.RawPath,
		RawQuery: rawQuery,
	}
	req, err := http.NewRequestWithContext(rctx, method, "http://"+hostPort+"/", bytes.NewReader(reqBody))
	if err != nil {
		return PreviewResponse{}, errors.New("请求无效")
	}
	*req.URL = *reqURL
	req.Host = hostPort
	req.Header.Set("Accept-Encoding", "identity")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if accept != "" {
		req.Header.Set("Accept", accept)
	}

	tr := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(dctx context.Context, _, _ string) (net.Conn, error) {
			return dialLoopbackPort(dctx, port)
		},
	}
	defer tr.CloseIdleConnections()
	httpClient := &http.Client{
		Transport: tr,
		Timeout:   previewRequestTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	res, err := httpClient.Do(req)
	if err != nil {
		if method == http.MethodGet && (accept == "" || strings.Contains(strings.ToLower(accept), "text/html") || subPath == "/" || strings.HasSuffix(strings.ToLower(subPath), ".html")) {
			return PreviewResponse{
				Status:      http.StatusBadGateway,
				ContentType: "text/html; charset=utf-8",
				Body:        renderPreviewUnavailableHTML(port, s.lang),
			}, nil
		}
		payload, _ := json.Marshal(map[string]string{
			"error": fmt.Sprintf(s.lang.Text("无法连接本机预览服务 localhost:%d，请确认该服务正在运行"), port),
		})
		return PreviewResponse{
			Status:      http.StatusBadGateway,
			ContentType: "application/json; charset=utf-8",
			Body:        payload,
		}, nil
	}
	defer res.Body.Close()

	var body []byte
	if method != http.MethodHead {
		body, err = io.ReadAll(io.LimitReader(res.Body, MaxPreviewResponseBytes+1))
		if err != nil {
			return PreviewResponse{}, errors.New("节点请求失败，请检查本机服务")
		}
		if int64(len(body)) > MaxPreviewResponseBytes {
			return PreviewResponse{}, errArtifactTooLarge
		}
	}

	location := rewritePreviewLocation(reqURL, res.Header.Get("Location"), port, basePrefix)
	rawType := strings.TrimSpace(res.Header.Get("Content-Type"))
	if rawType == "" && len(body) > 0 {
		rawType = http.DetectContentType(body)
	}
	mediaType, params, parseErr := mime.ParseMediaType(rawType)
	if parseErr != nil || mediaType == "" {
		mediaType = "application/octet-stream"
		params = nil
	}

	if method != http.MethodHead && len(body) > 0 {
		switch mediaType {
		case "text/html", "application/xhtml+xml":
			rewritten := rewritePreviewHTMLAttrs(string(body), basePrefix)
			rewritten = injectPreviewHarness(rewritten, basePrefix, port)
			body = []byte(rewritten)
			if params == nil {
				params = map[string]string{"charset": "utf-8"}
			} else if params["charset"] == "" {
				params["charset"] = "utf-8"
			}
			mediaType = "text/html"
		case "text/css":
			body = []byte(rewritePreviewCSS(string(body), basePrefix))
		case "application/javascript", "text/javascript", "application/ecmascript", "text/ecmascript":
			body = []byte(rewritePreviewJS(string(body), basePrefix))
		}
	}

	formattedType := mediaType
	if len(params) > 0 {
		if ft := mime.FormatMediaType(mediaType, params); ft != "" {
			formattedType = ft
		}
	}
	return PreviewResponse{
		Status:      res.StatusCode,
		ContentType: formattedType,
		Location:    location,
		Body:        body,
	}, nil
}

func rewritePreviewLocation(reqURL *url.URL, loc string, port int, basePrefix string) string {
	loc = strings.TrimSpace(loc)
	if loc == "" || strings.HasPrefix(loc, "//") {
		return ""
	}
	ref, err := url.Parse(loc)
	if err != nil {
		return ""
	}
	resolved := reqURL.ResolveReference(ref)
	if !strings.EqualFold(resolved.Scheme, "http") || resolved.User != nil {
		return ""
	}
	host := strings.ToLower(resolved.Hostname())
	if (host != "localhost" && host != "127.0.0.1" && host != "::1") || resolved.Port() != strconv.Itoa(port) {
		return ""
	}
	p := resolved.EscapedPath()
	if p == "" {
		p = "/"
	}
	out := p
	if !strings.HasPrefix(p, basePrefix+"/") && p != basePrefix {
		out = basePrefix + p
	}
	if resolved.RawQuery != "" {
		out += "?" + resolved.RawQuery
	}
	if frag := resolved.EscapedFragment(); frag != "" {
		out += "#" + frag
	}
	return out
}

func rewritePreviewHTMLAttrs(src, basePrefix string) string {
	return htmlAttrPattern.ReplaceAllStringFunc(src, func(m string) string {
		parts := htmlAttrPattern.FindStringSubmatch(m)
		if len(parts) != 4 {
			return m
		}
		prefix, quote, pathPart := parts[1], parts[2], parts[3]
		if strings.HasPrefix(pathPart, "//") || strings.HasPrefix(pathPart, basePrefix+"/") || pathPart == basePrefix {
			return m
		}
		return prefix + quote + basePrefix + pathPart
	})
}

func rewritePreviewCSS(src, basePrefix string) string {
	return cssURLPattern.ReplaceAllStringFunc(src, func(m string) string {
		parts := cssURLPattern.FindStringSubmatch(m)
		if len(parts) != 3 {
			return m
		}
		prefix, pathPart := parts[1], parts[2]
		if strings.HasPrefix(pathPart, "//") || strings.HasPrefix(pathPart, basePrefix+"/") || pathPart == basePrefix {
			return m
		}
		return prefix + basePrefix + pathPart
	})
}

func rewritePreviewJS(src, basePrefix string) string {
	return jsImportPattern.ReplaceAllStringFunc(src, func(m string) string {
		parts := jsImportPattern.FindStringSubmatch(m)
		if len(parts) != 4 {
			return m
		}
		prefix, quote, pathPart := parts[1], parts[2], parts[3]
		if strings.HasPrefix(pathPart, "//") || strings.HasPrefix(pathPart, basePrefix+"/") || pathPart == basePrefix {
			return m
		}
		return prefix + quote + basePrefix + pathPart
	})
}

func renderPreviewUnavailableHTML(port int, lang i18n.Language) []byte {
	title := fmt.Sprintf("localhost:%d", port)
	heading := fmt.Sprintf(lang.Text("无法连接本机预览服务 localhost:%d，请确认该服务正在运行"), port)
	hint := lang.Text("请确认 Agent 启动的本地 Web 服务仍在运行，然后点右上角「刷新」重试。")
	page := fmt.Sprintf(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>%s</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf8f3;color:#24222c;font:14px/1.55 system-ui,-apple-system,sans-serif;padding:24px;box-sizing:border-box}.card{max-width:420px;background:#fff;border:1.5px solid #24222c;border-radius:14px;box-shadow:0 3px 0 #24222c;padding:20px 22px;text-align:center}h1{font-size:15px;margin:0 0 8px}p{margin:0;color:#6c6678;font-size:13px}code{display:inline-block;margin-top:12px;padding:4px 10px;border-radius:8px;background:#f3f0e8;font-family:ui-monospace,SFMono-Regular,monospace;font-size:12px}</style></head><body><div class="card"><h1>%s</h1><p>%s</p><code>http://localhost:%d/</code></div><script>try{window.parent&&window.parent!==window&&window.parent.postMessage({source:'sw-artifact',type:'ready'},'*');window.StudioWireBridge&&window.StudioWireBridge.onReady();}catch(_){}</script></body></html>`,
		html.EscapeString(title), html.EscapeString(heading), html.EscapeString(hint), port)
	return []byte(page)
}

func injectPreviewHarness(rawHTML, basePrefix string, port int) string {
	cutoff := len(rawHTML)
	if loc := previewBodyOrScriptRegex.FindStringIndex(rawHTML); loc != nil {
		cutoff = loc[0]
	}
	prologue := rawHTML[:cutoff]
	var sb strings.Builder
	if !previewCharsetMetaRegex.MatchString(prologue) {
		sb.WriteString(`<meta charset="utf-8">`)
	}
	sb.WriteString(buildPreviewHarnessSnippet(basePrefix, port))
	snippet := sb.String()

	if loc := previewHeadOpenRegex.FindStringIndex(rawHTML); loc != nil && loc[0] < cutoff {
		return rawHTML[:loc[1]] + snippet + rawHTML[loc[1]:]
	}
	if loc := previewRootOpenRegex.FindStringIndex(rawHTML); loc != nil && loc[0] < cutoff {
		return rawHTML[:loc[1]] + "<head>" + snippet + "</head>" + rawHTML[loc[1]:]
	}
	if loc := previewDoctypeRegex.FindStringIndex(rawHTML); loc != nil {
		return rawHTML[:loc[1]] + "<head>" + snippet + "</head>" + rawHTML[loc[1]:]
	}
	if previewBodyOpenRegex.MatchString(rawHTML) {
		return "<!doctype html><html><head>" + snippet + "</head>" + rawHTML + "</html>"
	}
	return "<!doctype html><html><head>" + snippet + "</head><body>" + rawHTML + "</body></html>"
}

func buildPreviewHarnessSnippet(basePrefix string, port int) string {
	baseJSON, _ := json.Marshal(basePrefix)
	return fmt.Sprintf(`<style id="sw-preview-style">
html,body,*{scrollbar-width:none;-ms-overflow-style:none}
html::-webkit-scrollbar,body::-webkit-scrollbar,*::-webkit-scrollbar{display:none}
html.sw-region,html.sw-region *{cursor:crosshair!important;user-select:none!important;-webkit-user-select:none!important;touch-action:pinch-zoom!important}
html.sw-region .sw-pin{cursor:pointer!important}
.sw-overlay{position:absolute;left:0;top:0;pointer-events:none;z-index:2147483647}
.sw-region-box{position:absolute;box-sizing:border-box;border:2px solid #e9a400;border-radius:6px;background:rgba(255,220,98,.1);box-shadow:0 0 0 1px rgba(255,255,255,.65) inset;pointer-events:none}
.sw-region-box.active{background:rgba(255,220,98,.52);border-color:#d49600}
.sw-draft-box{position:absolute;box-sizing:border-box;border:2px dashed #d18c00;border-radius:6px;background:rgba(255,220,98,.22);pointer-events:none}
.sw-text-mark{position:absolute;box-sizing:border-box;border-bottom:2px solid #f0c040;background:transparent;border-radius:2px;pointer-events:none}
.sw-text-mark.active{background:rgba(255,220,98,.52);border-bottom:2px solid #d49600}
.sw-pin{position:absolute;display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;padding:0 5px;box-sizing:border-box;border:1.5px solid #2a2533;border-radius:999px;background:#ffdc62;color:#24222c;box-shadow:1px 2px 0 #24222c;font:700 11px/1 ui-rounded,"SF Pro Rounded","Avenir Next",system-ui,sans-serif;cursor:pointer;pointer-events:auto;z-index:2}
.sw-pin:hover,.sw-pin.active{background:#ffe680;transform:translateY(-1px)}
</style><script id="sw-preview-harness">
(function(){
  'use strict';
  var BASE=%s, PORT=%d;
  var bridge=(window===window.top)?window.StudioWireBridge:null;
  try{delete window.StudioWireBridge;}catch(_){}
  (function(){
    var ok=false;
    try{ok=!!window.localStorage;if(ok)window.localStorage.getItem('__sw');}catch(_){ok=false;}
    if(!ok){
      function makeStore(){
        var m=Object.create(null);
        return {
          getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null;},
          setItem:function(k,v){m[k]=String(v);},
          removeItem:function(k){delete m[k];},
          clear:function(){m=Object.create(null);},
          key:function(i){return Object.keys(m)[i]||null;},
          get length(){return Object.keys(m).length;}
        };
      }
      try{
        Object.defineProperty(window,'localStorage',{value:makeStore(),configurable:true});
        Object.defineProperty(window,'sessionStorage',{value:makeStore(),configurable:true});
      }catch(_){}
    }
  })();

  function rewriteUrl(u){
    if(typeof u!=='string'||!u)return u;
    if(u===BASE||u.indexOf(BASE+'/')===0)return u;
    if(u.charAt(0)==='/'&&u.charAt(1)!=='/')return BASE+u;
    var m=/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)(\/[^\s]*|\?[^\s]*|#[^\s]*|$)/i.exec(u);
    if(m&&Number(m[1])===PORT){
      var rest=m[2]||'/';
      if(rest.charAt(0)!=='/')rest='/'+rest;
      return BASE+rest;
    }
    return u;
  }

  if(typeof window.fetch==='function'){
    var origFetch=window.fetch;
    window.fetch=function(input,init){
      try{
        if(typeof input==='string'){input=rewriteUrl(input);}
        else if(typeof URL!=='undefined'&&input instanceof URL){
          var rw=rewriteUrl(input.href);
          if(rw!==input.href)input=rw;
        }else if(typeof Request!=='undefined'&&input instanceof Request){
          var rwu=rewriteUrl(input.url);
          if(rwu!==input.url)input=new Request(rwu,input);
        }
      }catch(_){}
      return origFetch.call(this,input,init);
    };
  }
  if(typeof XMLHttpRequest!=='undefined'&&XMLHttpRequest.prototype){
    var origOpen=XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open=function(method,url){
      var args=Array.prototype.slice.call(arguments);
      if(typeof url==='string')args[1]=rewriteUrl(url);
      return origOpen.apply(this,args);
    };
  }

  var state={regionMode:false,marks:[],drag:null,draftBox:null,lastUrl:'',activeNoteId:null,activeIds:[],lastOrderSig:''};
  var renderingMarks=false,rafPending=0,bodyObserver=null,observedBody=null;
  var OBSERVED_ATTRS=['class','style','hidden','open','aria-selected','aria-hidden','data-active','data-state','data-tab','data-step'];
  function isInsideOverlay(node){
    if(!node)return false;
    if(node.id==='sw-overlay-root')return true;
    var el=node.nodeType===1?node:node.parentElement;
    return !!(el&&el.closest&&el.closest('#sw-overlay-root,.sw-overlay'));
  }
  function scheduleRenderMarks(){
    if(rafPending)return;
    rafPending=window.requestAnimationFrame(function(){
      rafPending=0;
      if(state.marks.length||state.draftBox){renderMarks();emitActiveRect();}
    });
  }
  function ensureBodyObserver(){
    if(!window.MutationObserver||!document.body)return;
    if(bodyObserver&&observedBody===document.body)return;
    if(bodyObserver){try{bodyObserver.disconnect();}catch(_){}}
    observedBody=document.body;
    bodyObserver=new MutationObserver(function(records){
      if(renderingMarks||(!state.marks.length&&!state.draftBox))return;
      var relevant=false;
      for(var i=0;i<records.length;i++){
        var rec=records[i];
        if(isInsideOverlay(rec.target))continue;
        if(rec.type==='childList'){
          var hasUser=false;
          for(var a=0;a<rec.addedNodes.length;a++){if(!isInsideOverlay(rec.addedNodes[a])){hasUser=true;break;}}
          if(!hasUser){for(var r=0;r<rec.removedNodes.length;r++){if(!isInsideOverlay(rec.removedNodes[r])){hasUser=true;break;}}}
          if(!hasUser)continue;
        }
        relevant=true;break;
      }
      if(relevant)scheduleRenderMarks();
    });
    bodyObserver.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:OBSERVED_ATTRS});
  }
  function post(type,data){
    if(!window.parent||window.parent===window)return;
    var msg=data||{};
    msg.source='sw-artifact';
    msg.type=type;
    try{window.parent.postMessage(msg,'*');}catch(_){}
  }
  function currentPreviewSuffix(){
    var pathname=String(window.location.pathname||'/');
    if(pathname===BASE)pathname='/';
    else if(pathname.indexOf(BASE+'/')===0)pathname=pathname.slice(BASE.length)||'/';
    if(pathname.charAt(0)!=='/')pathname='/'+pathname;
    return pathname+(window.location.search||'')+(window.location.hash||'');
  }
  function currentPageUrl(){
    return 'http://localhost:'+PORT+currentPreviewSuffix();
  }
  function currentDocTitle(){
    return String(document.title||'').replace(/\s+/g,' ').trim().slice(0,200);
  }
  function reportTitle(){
    var t=currentDocTitle();
    if(t===state.lastTitle)return;
    state.lastTitle=t;
    post('page-title',{title:t});
    if(bridge&&bridge.onTitle)bridge.onTitle(t);
  }
  function reportLocation(force){
    var u=currentPageUrl(),s=currentPreviewSuffix(),t=currentDocTitle();
    reportTitle();
    if(!force&&u===state.lastUrl)return;
    state.lastUrl=u;
    post('navigate',{url:u,suffix:s,title:t});
    if(bridge&&bridge.onNavigate)bridge.onNavigate(u,s);
  }
  try{
    if(window.history){
      var origPush=window.history.pushState;
      if(typeof origPush==='function'){
        window.history.pushState=function(st,ti,u){
          var args=Array.prototype.slice.call(arguments);
          if(typeof u==='string')args[2]=rewriteUrl(u);
          var r=origPush.apply(this,args);
          setTimeout(function(){reportLocation(false);},0);
          return r;
        };
      }
      var origReplace=window.history.replaceState;
      if(typeof origReplace==='function'){
        window.history.replaceState=function(st,ti,u){
          var args=Array.prototype.slice.call(arguments);
          if(typeof u==='string')args[2]=rewriteUrl(u);
          var r=origReplace.apply(this,args);
          setTimeout(function(){reportLocation(false);},0);
          return r;
        };
      }
    }
  }catch(_){}
  window.addEventListener('hashchange',function(){reportLocation(false);});
  window.addEventListener('popstate',function(){reportLocation(false);});
  function overlayRoot(){
    var root=document.getElementById('sw-overlay-root');
    if(!root&&document.documentElement){
      root=document.createElement('div');
      root.id='sw-overlay-root';
      root.className='sw-overlay';
      document.documentElement.appendChild(root);
    }
    return root;
  }
  function documentSize(){
    var root=document.getElementById('sw-overlay-root');
    if(root){root.style.width='0px';root.style.height='0px';}
    var d=document.documentElement,b=document.body;
    return {
      width:Math.max(window.innerWidth||1,d?d.scrollWidth:0,b?b.scrollWidth:0),
      height:Math.max(window.innerHeight||1,d?d.scrollHeight:0,b?b.scrollHeight:0)
    };
  }
  function toRatios(cl,ct,cr,cb){
    var vv=window.visualViewport;
    var ox=vv?vv.offsetLeft:0,oy=vv?vv.offsetTop:0;
    var vw=Math.max(1,vv?vv.width:window.innerWidth),vh=Math.max(1,vv?vv.height:window.innerHeight);
    return [(cl-ox)/vw,(ct-oy)/vh,(cr-ox)/vw,(cb-oy)/vh];
  }
  function selectorFor(el){
    if(!el||el.nodeType!==1)return 'body';
    if(el===document.documentElement)return 'html';
    if(el===document.body)return 'body';
    var parts=[],node=el;
    while(node&&node.nodeType===1&&node!==document.body&&parts.length<6){
      var part=node.tagName.toLowerCase();
      if(node.id){
        part+='#'+(window.CSS&&CSS.escape?CSS.escape(node.id):node.id);
        parts.unshift(part);
        break;
      }
      var cls=Array.prototype.slice.call(node.classList||[]).filter(function(n){return n.indexOf('sw-')!==0;}).slice(0,2);
      cls.forEach(function(n){part+='.'+(window.CSS&&CSS.escape?CSS.escape(n):n);});
      var sibs=node.parentElement?Array.prototype.filter.call(node.parentElement.children,function(x){return x.tagName===node.tagName;}):[];
      if(sibs.length>1)part+=':nth-of-type('+(sibs.indexOf(node)+1)+')';
      parts.unshift(part);
      node=node.parentElement;
    }
    return parts.join(' > ')||'body';
  }
  function openTagFor(el){
    if(!el||el.nodeType!==1||el===document.body||el===document.documentElement)return '';
    try{
      var clone=el.cloneNode(false);
      if(clone.classList){
        Array.prototype.slice.call(clone.classList).forEach(function(n){if(n.indexOf('sw-')===0)clone.classList.remove(n);});
        if(!clone.className)clone.removeAttribute('class');
      }
      return String(clone.outerHTML||'').replace(/<\/[^>]+>\s*$/,'').replace(/\s+/g,' ').trim().slice(0,180);
    }catch(_){return '<'+String(el.tagName||'').toLowerCase()+'>';}
  }
  function quoteFor(el){
    if(!el||el.nodeType!==1)return '';
    var text=String(el.innerText||el.textContent||el.getAttribute('aria-label')||el.getAttribute('alt')||el.getAttribute('title')||el.getAttribute('placeholder')||'').replace(/\s+/g,' ').trim();
    return text.slice(0,180)||selectorFor(el);
  }
  function clip01(n){return Math.max(0,Math.min(1,n));}
  function round5(n){return Math.round(n*100000)/100000;}
  function collapseWhitespace(raw){return String(raw||'').replace(/\s+/g,' ').trim();}
  function hasVisibleStyleChain(el,cache){
    if(!el||el.nodeType!==1)return false;
    if(cache&&cache.has(el))return cache.get(el);
    var ok=true;
    if(el.id==='sw-overlay-root'||(el.classList&&el.classList.contains('sw-overlay'))||/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(el.tagName)||el.hasAttribute('hidden')){
      ok=false;
    }else if(el.parentElement&&el.parentElement.tagName==='DETAILS'&&!el.parentElement.open&&el.tagName!=='SUMMARY'){
      ok=false;
    }else{
      var cs=window.getComputedStyle(el);
      if(!cs||cs.display==='none'||cs.visibility==='hidden'||cs.visibility==='collapse'||parseFloat(cs.opacity)===0){
        ok=false;
      }else{
        if(el!==document.body&&el!==document.documentElement&&((cs.overflowX&&cs.overflowX!=='visible')||(cs.overflowY&&cs.overflowY!=='visible'))){
          var cr=el.getBoundingClientRect();
          if((cs.overflowX&&cs.overflowX!=='visible'&&cr.width<=0)||(cs.overflowY&&cs.overflowY!=='visible'&&cr.height<=0))ok=false;
        }
        if(ok&&el!==document.documentElement&&el.parentElement)ok=hasVisibleStyleChain(el.parentElement,cache);
      }
    }
    if(cache)cache.set(el,ok);
    return ok;
  }
  function isRectClippedByAncestors(rect,el){
    if(!rect||rect.width<=0||rect.height<=0)return true;
    var left=rect.left,top=rect.top,right=rect.right,bottom=rect.bottom;
    var cur=el?el.parentElement:null;
    while(cur&&cur.nodeType===1&&cur!==document.body&&cur!==document.documentElement){
      var cs=window.getComputedStyle(cur);
      if(cs){
        var ox=cs.overflowX,oy=cs.overflowY;
        if((ox&&ox!=='visible')||(oy&&oy!=='visible')){
          var cr=cur.getBoundingClientRect();
          if(ox&&ox!=='visible'){
            if(cr.width<=0)return true;
            if(ox==='hidden'||ox==='clip'){left=Math.max(left,cr.left);right=Math.min(right,cr.right);}
          }
          if(oy&&oy!=='visible'){
            if(cr.height<=0)return true;
            if(oy==='hidden'||oy==='clip'){top=Math.max(top,cr.top);bottom=Math.min(bottom,cr.bottom);}
          }
          if(right<=left||bottom<=top)return true;
        }
      }
      cur=cur.parentElement;
    }
    return false;
  }
  function isElementVisible(el){
    if(!hasVisibleStyleChain(el,null))return false;
    var er=el.getBoundingClientRect();
    return er.width>0&&er.height>0&&!isRectClippedByAncestors(er,el);
  }
  function isPureMediaElement(el){
    if(!el||el.nodeType!==1)return false;
    var tag=String(el.tagName||'').toUpperCase();
    if(tag==='IMG'||tag==='SVG'||tag==='CANVAS'||tag==='VIDEO'||tag==='AUDIO'||tag==='PICTURE')return true;
    return !!(el.closest&&el.closest('svg'));
  }
  function normalizedText(container){
    var chars=[],map=[],pending=null;
    if(!container)return {text:'',map:map};
    var cache=typeof WeakMap==='function'?new WeakMap():null;
    if(container.nodeType===1&&!hasVisibleStyleChain(container,cache))return {text:'',map:map};
    var walker=document.createTreeWalker(container,NodeFilter.SHOW_TEXT,{acceptNode:function(node){
      var p=node.parentElement;
      if(!p||!hasVisibleStyleChain(p,cache))return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }});
    var node;
    while((node=walker.nextNode())){
      var raw=node.nodeValue||'';
      for(var i=0;i<raw.length;i++){
        var ch=raw.charAt(i);
        if(/\s/.test(ch)){if(chars.length&&chars[chars.length-1]!==' '&&!pending)pending={node:node,offset:i};}
        else{if(pending&&chars.length){chars.push(' ');map.push(pending);}pending=null;chars.push(ch);map.push({node:node,offset:i});}
      }
    }
    return {text:chars.join(''),map:map};
  }
  function elementVisibleText(el){
    if(!el||el.nodeType!==1||el===document.documentElement||isPureMediaElement(el))return '';
    return collapseWhitespace(normalizedText(el).text);
  }
  function textHintFor(el){
    if(!el||el===document.body||el===document.documentElement)return '';
    var txt=elementVisibleText(el);
    return txt?txt.slice(0,36):'';
  }
  function rangeRects(range){
    var out=[],rects=range.getClientRects();
    var anchor=range.commonAncestorContainer;
    var anchorEl=anchor&&anchor.nodeType===1?anchor:(anchor?anchor.parentElement:null);
    for(var i=0;i<rects.length;i++){var rc=rects[i];if(rc.width>0&&rc.height>0&&!isRectClippedByAncestors(rc,anchorEl))out.push(rc);}
    return out;
  }
  function findNormalizedRange(container,needle,textOffset,mustIntersectEl){
    var normalized=normalizedText(container),from=0,bestRange=null,bestDist=Infinity,idx;
    while(from<=normalized.text.length-needle.length){
      idx=normalized.text.indexOf(needle,from);
      if(idx<0)break;
      var first=normalized.map[idx],last=normalized.map[idx+needle.length-1];
      if(first&&last){
        var cand=document.createRange();
        cand.setStart(first.node,first.offset);cand.setEnd(last.node,last.offset+1);
        var okInt=true;
        if(mustIntersectEl){try{okInt=cand.intersectsNode(mustIntersectEl);}catch(_){okInt=false;}}
        if(okInt&&rangeRects(cand).length>0){
          if(typeof textOffset==='number'&&isFinite(textOffset)){var dist=Math.abs(idx-textOffset);if(dist<bestDist){bestDist=dist;bestRange=cand;}}
          else{return cand;}
        }
      }
      from=idx+1;
    }
    return bestRange;
  }
  function locateQuote(quote,meta){
    var needle=collapseWhitespace(quote);
    if(!needle||!document.body)return null;
    var offset=meta&&typeof meta.textOffset==='number'&&isFinite(meta.textOffset)?meta.textOffset:undefined;
    var hasScoped=meta&&typeof meta.selector==='string'&&meta.selector&&meta.selector!=='body'&&meta.selector!=='html';
    if(hasScoped){
      var scopedEl=null;
      try{scopedEl=document.querySelector(meta.selector);}catch(_){scopedEl=null;}
      if(!scopedEl||scopedEl===document.documentElement)return null;
      if(!hasVisibleStyleChain(scopedEl,null))return null;
      var scopedRange=findNormalizedRange(scopedEl,needle,offset,null);
      if(scopedRange)return scopedRange;
      return findNormalizedRange(document.body,needle,offset,scopedEl);
    }
    return findNormalizedRange(document.body,needle,offset,null);
  }
  function normalizedOffsetForRange(normalized,range){
    for(var i=0;i<normalized.map.length;i++){var m=normalized.map[i];try{if(range.comparePoint(m.node,m.offset)>=0)return i;}catch(_){}}
    return normalized.map.length;
  }
  function attachPin(root,pinNumber,mark,left,top,active){
    var pin=document.createElement('button');
    pin.type='button';
    pin.className='sw-pin'+(active?' active':'');
    pin.textContent=String(pinNumber);
    pin.style.left=Math.max(2,Math.min(root.clientWidth-26,left-9))+'px';
    pin.style.top=Math.max(2,Math.min(root.clientHeight-26,top-11))+'px';
    if(mark.quote)pin.title=String(mark.quote).slice(0,120);
    function anchorRect(){
      var r=pin.getBoundingClientRect();
      return {left:r.left,top:r.top,bottom:r.bottom,width:r.width,height:r.height};
    }
    pin.addEventListener('pointerenter',function(){
      if(!state.regionMode)post('hover-note',{id:mark.id,rect:anchorRect(),pin:true});
    });
    pin.addEventListener('pointerleave',function(){post('leave-note');});
    pin.addEventListener('click',function(ev){
      ev.preventDefault();ev.stopPropagation();
      post('click-note',{id:mark.id,rect:anchorRect(),pin:true});
      if(bridge&&bridge.onOpenPin)bridge.onOpenPin(mark.id);
    });
    root.appendChild(pin);
  }
  function renderMarks(){
    renderingMarks=true;
    try{
      var savedX=window.scrollX,savedY=window.scrollY;
      var root=overlayRoot();
      if(!root)return;
      var size=documentSize();
      root.innerHTML='';
      root.style.width=size.width+'px';
      root.style.height=size.height+'px';
      var markIds=[],regionPins=[];
      (state.marks||[]).forEach(function(mark){
        var numId=Number(mark.id);
        if(isFinite(numId)&&numId>0)markIds.push(numId);
        var meta=mark.meta;
        if(typeof meta==='string'){try{meta=JSON.parse(meta);}catch(_){meta=null;}}
        if(meta&&meta.mode==='whole')return;
        var active=(state.activeNoteId!==null&&state.activeNoteId!==undefined&&isFinite(numId)&&Number(state.activeNoteId)===numId)||(isFinite(numId)&&state.activeIds&&state.activeIds.indexOf(numId)!==-1);
        var hasRegion=meta&&meta.mode!=='text'&&meta.mode!=='source'&&[meta.x,meta.y,meta.w,meta.h].every(function(n){return typeof n==='number'&&Number.isFinite(n);})&&meta.w>0&&meta.h>0;
        if(hasRegion){
          var hasSelector=typeof meta.selector==='string'&&meta.selector&&meta.selector!=='body'&&meta.selector!=='html';
          var matched=null;
          if(hasSelector){
            try{matched=document.querySelector(meta.selector);}catch(_){matched=null;}
            if(!matched||matched===document.documentElement)return;
            if(matched!==document.body&&!isElementVisible(matched))return;
          }
          var bx,by,bw,bh;
          if(meta.element&&matched&&matched!==document.body&&matched!==document.documentElement){
            var er=matched.getBoundingClientRect();
            bx=er.left+window.scrollX;by=er.top+window.scrollY;bw=er.width;bh=er.height;
          }else{
            var x=clip01(meta.x),y=clip01(meta.y);
            var w=Math.min(1-x,clip01(meta.w)),h=Math.min(1-y,clip01(meta.h));
            bx=x*size.width;by=y*size.height;bw=Math.max(4,w*size.width);bh=Math.max(4,h*size.height);
          }
          var hint=meta&&typeof meta.textHint==='string'?collapseWhitespace(meta.textHint):'';
          if(hint){
            var quotePrefix=collapseWhitespace(mark.quote).slice(0,36);
            var probeTarget=matched;
            if(!probeTarget||probeTarget===document.body||probeTarget===document.documentElement){
              var cx=bx+bw/2-window.scrollX,cy=by+bh/2-window.scrollY;
              if(cx>=0&&cy>=0&&cx<=window.innerWidth&&cy<=window.innerHeight){
                var hitEl=document.elementFromPoint(cx,cy);
                if(hitEl&&!isInsideOverlay(hitEl))probeTarget=hitEl;
              }
            }
            var curText=probeTarget&&probeTarget!==document.documentElement?elementVisibleText(probeTarget):elementVisibleText(document.body);
            if(!curText)return;
            var matchesTarget=curText.indexOf(hint)>=0||(quotePrefix&&curText.indexOf(quotePrefix)>=0);
            if(!matchesTarget&&!matched&&probeTarget&&probeTarget.parentElement&&probeTarget.parentElement!==document.documentElement){
              var parentText=elementVisibleText(probeTarget.parentElement);
              if(parentText&&(parentText.indexOf(hint)>=0||(quotePrefix&&parentText.indexOf(quotePrefix)>=0)))matchesTarget=true;
            }
            if(!matchesTarget)return;
          }
          var box=document.createElement('div');
          box.className='sw-region-box'+(active?' active':'');
          box.setAttribute('data-note-id',String(mark.id));
          box.style.left=bx+'px';box.style.top=by+'px';box.style.width=bw+'px';box.style.height=bh+'px';
          root.appendChild(box);
          regionPins.push({mark:mark,left:bx,top:by,active:active});
          return;
        }
        var range=locateQuote(mark.quote,meta);
        var rects=range?rangeRects(range).map(function(rc){return {left:rc.left+window.scrollX,top:rc.top+window.scrollY,width:rc.width,height:rc.height};}):[];
        rects.forEach(function(rect){
          var glow=document.createElement('div');
          glow.className='sw-text-mark'+(active?' active':'');
          glow.setAttribute('data-note-id',String(mark.id));
          glow.style.left=rect.left+'px';glow.style.top=rect.top+'px';glow.style.width=rect.width+'px';glow.style.height=rect.height+'px';
          root.appendChild(glow);
        });
      });
      regionPins.sort(function(a,b){return (a.top-b.top)||(a.left-b.left)||((Number(a.mark.id)||0)-(Number(b.mark.id)||0));});
      for(var rpi=0;rpi<regionPins.length;rpi++){
        var rp=regionPins[rpi];
        attachPin(root,rp.mark.number||(rpi+1),rp.mark,rp.left,rp.top,rp.active);
      }
      if(state.draftBox){
        var draft=document.createElement('div');
        draft.className='sw-draft-box';
        draft.style.left=state.draftBox.x+'px';draft.style.top=state.draftBox.y+'px';
        draft.style.width=Math.max(4,state.draftBox.w)+'px';draft.style.height=Math.max(4,state.draftBox.h)+'px';
        root.appendChild(draft);
      }
      var orderNodes=root.querySelectorAll('[data-note-id]'),seen={},orders=[],visibleIds=[],draftY=null;
      for(var oi=0;oi<orderNodes.length;oi++){
        var el=orderNodes[oi],id=Number(el.getAttribute('data-note-id')),rect=el.getBoundingClientRect();
        if(!isFinite(id)||rect.width<=0||rect.height<=0)continue;
        if(id===0){if(draftY===null)draftY=Math.round(rect.top+window.scrollY);continue;}
        if(id<0||seen[id])continue;
        seen[id]=true;orders.push({id:id,y:Math.round(rect.top+window.scrollY),x:Math.round(rect.left+window.scrollX)});
      }
      if(draftY===null&&state.draftBox)draftY=Math.round(state.draftBox.y);
      var docHeight=Math.round(size.height);
      orders.sort(function(a,b){return a.y-b.y||a.x-b.x||a.id-b.id;});
      for(var vi=0;vi<orders.length;vi++)visibleIds.push(orders[vi].id);
      var orderSig=JSON.stringify({orders:orders,visibleIds:visibleIds,markIds:markIds,draftY:draftY,docHeight:docHeight});
      if(orderSig!==state.lastOrderSig){
        state.lastOrderSig=orderSig;
        post('note-order',{orders:orders,visibleIds:visibleIds,markIds:markIds,draftY:draftY,docHeight:docHeight,scrollTop:Math.round(window.scrollY||(document.documentElement&&document.documentElement.scrollTop)||0)});
      }
      if(window.scrollX!==savedX||window.scrollY!==savedY)window.scrollTo(savedX,savedY);
    }finally{
      renderingMarks=false;
    }
  }
  function updateRegionMode(){
    if(document.documentElement)document.documentElement.classList.toggle('sw-region',state.regionMode);
  }
  function emitActiveRect(){
    if(!bridge||!bridge.onUpdateRect)return;
    if(state.draftBox){
      var cl=state.draftBox.x-window.scrollX,ct=state.draftBox.y-window.scrollY;
      var rr=toRatios(cl,ct,cl+state.draftBox.w,ct+state.draftBox.h);
      bridge.onUpdateRect(rr[0],rr[1],rr[2],rr[3]);
      return;
    }
    var sel=window.getSelection();
    if(sel&&sel.rangeCount&&!sel.isCollapsed){
      var rect=sel.getRangeAt(0).getBoundingClientRect();
      if(rect.width>0||rect.height>0){
        var tr=toRatios(rect.left,rect.top,rect.right,rect.bottom);
        bridge.onUpdateRect(tr[0],tr[1],tr[2],tr[3]);
      }
    }
  }
  function measureRangeAnchor(sel,range){
    var rects=Array.prototype.filter.call(range.getClientRects(),function(rc){return rc.width>0||rc.height>0;});
    var box=range.getBoundingClientRect();
    var first=rects[0]||box,last=rects[rects.length-1]||box,backward=false;
    if(sel.anchorNode&&sel.focusNode){
      if(sel.anchorNode===sel.focusNode)backward=sel.focusOffset<sel.anchorOffset;
      else if(sel.anchorNode.compareDocumentPosition)backward=Boolean(sel.anchorNode.compareDocumentPosition(sel.focusNode)&2);
    }
    var target=backward?first:last;
    return {startX:first.left||box.left,endX:last.right||box.right||box.left,top:target.top||box.top,bottom:target.bottom||box.bottom,backward:backward};
  }
  function reportTextSelection(){
    if(state.regionMode)return;
    var sel=window.getSelection();
    if(!sel||!sel.rangeCount||sel.isCollapsed){
      post('clear-pick');
      if(bridge&&bridge.onClearText)bridge.onClearText();
      return;
    }
    var quote=sel.toString().trim();
    if(!quote){
      post('clear-pick');
      if(bridge&&bridge.onClearText)bridge.onClearText();
      return;
    }
    var range=sel.getRangeAt(0);
    var anchorNode=range.commonAncestorContainer;
    if(anchorNode&&anchorNode.nodeType!==1)anchorNode=anchorNode.parentElement;
    var rect=range.getBoundingClientRect();
    var selStr=selectorFor(anchorNode),tagStr=openTagFor(anchorNode);
    var normalized=normalizedText(anchorNode);
    var textOffset=normalizedOffsetForRange(normalized,range);
    post('select-text',{
      quote:quote.slice(0,2000),
      selector:selStr,
      tag:tagStr,
      textOffset:textOffset,
      x:Math.round(rect.left+window.scrollX),
      y:Math.round(rect.top+window.scrollY),
      w:Math.round(rect.width),
      h:Math.round(rect.height),
      rect:{left:rect.left,top:rect.top,bottom:rect.bottom,width:rect.width,height:rect.height},
      anchor:measureRangeAnchor(sel,range)
    });
    if(bridge){
      var rr=toRatios(rect.left,rect.top,rect.right,rect.bottom);
      var off=(typeof textOffset==='number'&&isFinite(textOffset)&&textOffset>=0)?Math.round(textOffset):-1;
      if(typeof bridge.onSelectTextAt==='function')bridge.onSelectTextAt(quote.slice(0,2000),selStr,tagStr,off,rr[0],rr[1],rr[2],rr[3]);
      else if(typeof bridge.onSelectText==='function')bridge.onSelectText(quote.slice(0,2000),selStr,tagStr,rr[0],rr[1],rr[2],rr[3]);
    }
  }
  function emitRegion(quote,meta,rect){
    var left=rect.left,top=rect.top,width=rect.width,bottom=rect.bottom!==undefined?rect.bottom:top+(rect.height||0);
    post('select-region',{
      quote:quote||'region',
      meta:meta,
      rect:{left:left,top:top,bottom:bottom,width:width,height:rect.height},
      anchor:{startX:left,endX:left+width,top:top,bottom:bottom,backward:false}
    });
    if(bridge&&bridge.onSelectRegion){
      var rr=toRatios(left,top,left+width,bottom);
      var fullMeta=Object.assign({mode:'region'},meta);
      bridge.onSelectRegion(quote||'region',JSON.stringify(fullMeta),rr[0],rr[1],rr[2],rr[3]);
    }
  }

  window.__swClearPick=function(){
    state.draftBox=null;
    try{var s=window.getSelection();if(s)s.removeAllRanges();}catch(_){}
    renderMarks();
  };
  window.__swSelectAll=function(){
    try{
      if(!document.body)return;
      var range=document.createRange();
      range.selectNodeContents(document.body);
      var s=window.getSelection();
      s.removeAllRanges();s.addRange(range);
    }catch(_){}
  };
  window.__swSync=function(data){
    if(!data)return;
    if(!data.regionMode||data.clearDraft)state.draftBox=null;
    ensureBodyObserver();
    var root=overlayRoot();
    if(root&&!root.isConnected&&document.documentElement)document.documentElement.appendChild(root);
    state.marks=Array.isArray(data.marks)?data.marks:[];
    if(Array.isArray(data.activeIds)){
      state.activeIds=data.activeIds.map(Number).filter(function(n){return isFinite(n)&&n>0;});
      state.activeNoteId=null;
    }
    if('activeNoteId' in data){
      var aid=data.activeNoteId===null||data.activeNoteId===undefined?null:Number(data.activeNoteId);
      state.activeNoteId=aid!==null&&isFinite(aid)?aid:null;
      if(!Array.isArray(data.activeIds))state.activeIds=state.activeNoteId!==null&&state.activeNoteId>0?[state.activeNoteId]:[];
    }
    state.regionMode=!!data.regionMode;
    updateRegionMode();
    renderMarks();
  };

  document.addEventListener('pointerdown',function(ev){
    if(!state.regionMode)return;
    if(ev.button===2){
      if(state.drag||state.draftBox){
        state.drag=null;state.draftBox=null;renderMarks();post('clear-pick');
        ev.preventDefault();ev.stopPropagation();
      }
      return;
    }
    if(!ev.isPrimary||ev.button>0)return;
    if(ev.target&&ev.target.closest&&ev.target.closest('.sw-pin'))return;
    state.drag={x:ev.clientX,y:ev.clientY,target:ev.target,moved:false,id:ev.pointerId};
    try{ev.target.setPointerCapture&&ev.target.setPointerCapture(ev.pointerId);}catch(_){}
    ev.preventDefault();
  },true);

  document.addEventListener('pointermove',function(ev){
    if(!state.regionMode||!state.drag||ev.pointerId!==state.drag.id)return;
    var dx=ev.clientX-state.drag.x,dy=ev.clientY-state.drag.y;
    if(Math.hypot(dx,dy)>6)state.drag.moved=true;
    if(state.drag.moved){
      state.draftBox={x:Math.min(state.drag.x,ev.clientX)+window.scrollX,y:Math.min(state.drag.y,ev.clientY)+window.scrollY,w:Math.abs(dx),h:Math.abs(dy)};
      renderMarks();
    }
  },true);

  document.addEventListener('pointerup',function(ev){
    if(!state.regionMode||!state.drag||ev.pointerId!==state.drag.id)return;
    var start=state.drag;state.drag=null;
    var size=documentSize(),dx=ev.clientX-start.x,dy=ev.clientY-start.y;
    ev.preventDefault();ev.stopPropagation();
    if(start.moved||Math.hypot(dx,dy)>6){
      var left=Math.min(start.x,ev.clientX),top=Math.min(start.y,ev.clientY),w=Math.abs(dx),h=Math.abs(dy);
      state.draftBox={x:left+window.scrollX,y:top+window.scrollY,w:w,h:h};
      renderMarks();
      var ax=clip01((left+window.scrollX)/size.width),ay=clip01((top+window.scrollY)/size.height);
      var bx=clip01((Math.max(start.x,ev.clientX)+window.scrollX)/size.width),by=clip01((Math.max(start.y,ev.clientY)+window.scrollY)/size.height);
      var centerEl=document.elementFromPoint(left+w/2,top+h/2);
      var startEl=document.elementFromPoint(start.x,start.y);
      if(!startEl||startEl===document.body||startEl===document.documentElement||isInsideOverlay(startEl)){
        startEl=centerEl&&!isInsideOverlay(centerEl)?centerEl:(startEl||document.body);
      }
      var st=openTagFor(startEl),sh=textHintFor(startEl);
      var meta={x:round5(ax),y:round5(ay),w:round5(bx-ax),h:round5(by-ay),selector:selectorFor(startEl)};
      if(st)meta.tag=st;
      if(sh)meta.textHint=sh;
      emitRegion(quoteFor(startEl),meta,{left:left,top:top,bottom:Math.max(start.y,ev.clientY),width:w,height:h});
    }else{
      var el=start.target&&start.target.nodeType===1?start.target:(document.elementFromPoint(ev.clientX,ev.clientY)||document.body);
      var r=el.getBoundingClientRect();
      state.draftBox={x:r.left+window.scrollX,y:r.top+window.scrollY,w:r.width,h:r.height};
      renderMarks();
      var px=clip01((r.left+window.scrollX)/size.width),py=clip01((r.top+window.scrollY)/size.height);
      var qx=clip01((r.right+window.scrollX)/size.width),qy=clip01((r.bottom+window.scrollY)/size.height);
      var et=openTagFor(el),eh=textHintFor(el);
      var elMeta={x:round5(px),y:round5(py),w:round5(Math.max(0,qx-px)),h:round5(Math.max(0,qy-py)),selector:selectorFor(el),element:true};
      if(et)elMeta.tag=et;
      if(eh)elMeta.textHint=eh;
      emitRegion(quoteFor(el),elMeta,r);
    }
  },true);

  document.addEventListener('pointercancel',function(){state.drag=null;},true);
  document.addEventListener('contextmenu',function(ev){
    if(state.regionMode){ev.preventDefault();}
  },true);
  function hitNoteAt(clientX,clientY){
    var root=overlayRoot(),nodes=root.querySelectorAll('[data-note-id]');
    for(var i=nodes.length-1;i>=0;i--){
      var el=nodes[i],rect=el.getBoundingClientRect();
      if(rect.width>0&&rect.height>0&&clientX>=rect.left&&clientX<=rect.right&&clientY>=rect.top&&clientY<=rect.bottom){
        var id=Number(el.getAttribute('data-note-id'));
        if(isFinite(id)&&id)return {id:id,rect:{left:rect.left,top:rect.top,bottom:rect.bottom,width:rect.width,height:rect.height}};
      }
    }
    return null;
  }
  document.addEventListener('click',function(ev){
    if(state.regionMode){
      if(ev.target&&ev.target.closest&&ev.target.closest('.sw-pin'))return;
      ev.preventDefault();ev.stopPropagation();
      return;
    }
    var a=ev.target&&ev.target.closest?ev.target.closest('a[href]'):null;
    if(a&&!ev.defaultPrevented){
      var raw=a.getAttribute('href')||'';
      var rw=rewriteUrl(raw);
      if(rw!==raw)a.setAttribute('href',rw);
    }
    if(ev.target&&ev.target.closest&&ev.target.closest('.sw-pin,a[href],button,input,textarea,select,[role="button"]'))return;
    var sel=window.getSelection();
    if(!sel||!sel.isCollapsed)return;
    var hit=hitNoteAt(ev.clientX,ev.clientY);
    if(hit){
      post('click-note',{id:hit.id,y:ev.clientY,rect:hit.rect});
      if(bridge&&typeof bridge.onOpenPin==='function')bridge.onOpenPin(hit.id);
    }
  },true);
  document.addEventListener('submit',function(ev){
    var form=ev.target;
    if(form&&form.getAttribute){
      var raw=form.getAttribute('action')||'';
      if(raw){
        var rw=rewriteUrl(raw);
        if(rw!==raw)form.setAttribute('action',rw);
      }
    }
  },true);

  var textPointerDown=false,textTimer=null;
  function clearTextTimer(){if(textTimer!==null){clearTimeout(textTimer);textTimer=null;}}
  function scheduleTextReport(delay){
    clearTextTimer();
    textTimer=setTimeout(function(){textTimer=null;if(!textPointerDown)reportTextSelection();},delay);
  }
  document.addEventListener('pointerdown',function(){
    if(state.regionMode)return;
    textPointerDown=true;clearTextTimer();post('clear-pick');
  });
  document.addEventListener('pointerup',function(){
    if(state.regionMode||!textPointerDown)return;
    textPointerDown=false;scheduleTextReport(75);
  });
  document.addEventListener('pointercancel',function(){textPointerDown=false;scheduleTextReport(60);});
  document.addEventListener('mouseup',function(){textPointerDown=false;scheduleTextReport(60);});
  document.addEventListener('keyup',function(ev){
    if(ev.key==='Escape'&&state.draftBox){
      state.draftBox=null;renderMarks();post('clear-pick');return;
    }
    if(!textPointerDown)scheduleTextReport(120);
  });
  document.addEventListener('touchend',function(){textPointerDown=false;scheduleTextReport(90);});
  document.addEventListener('selectionchange',function(){
    if(state.regionMode)return;
    var sel=window.getSelection();
    if(!sel||!sel.rangeCount||sel.isCollapsed){
      clearTextTimer();post('clear-pick');
      if(bridge&&bridge.onClearText)bridge.onClearText();
      return;
    }
    if(bridge&&(typeof bridge.onSelectTextAt==='function'||typeof bridge.onSelectText==='function')){
      var q=sel.toString().trim();
      if(!q){
        bridge.onClearText&&bridge.onClearText();
      }else{
        var rg=sel.getRangeAt(0),rc=rg.getBoundingClientRect();
        var an=rg.commonAncestorContainer;
        if(an&&an.nodeType!==1)an=an.parentElement;
        var rr=toRatios(rc.left,rc.top,rc.right,rc.bottom);
        var selS=selectorFor(an),tagS=openTagFor(an);
        if(typeof bridge.onSelectTextAt==='function'){
          var norm=normalizedText(an),toff=normalizedOffsetForRange(norm,rg);
          bridge.onSelectTextAt(q.slice(0,2000),selS,tagS,(typeof toff==='number'&&isFinite(toff)&&toff>=0)?Math.round(toff):-1,rr[0],rr[1],rr[2],rr[3]);
        }else{
          bridge.onSelectText(q.slice(0,2000),selS,tagS,rr[0],rr[1],rr[2],rr[3]);
        }
      }
    }
    if(!textPointerDown)scheduleTextReport(150);
  });
  document.addEventListener('toggle',function(ev){
    if(!isInsideOverlay(ev.target)&&(state.marks.length||state.draftBox))scheduleRenderMarks();
  },true);
  document.addEventListener('transitionend',function(ev){
    if(!isInsideOverlay(ev.target)&&(state.marks.length||state.draftBox))scheduleRenderMarks();
  },true);
  var scrollRaf=0;
  function scheduleScrollReport(){
    if(scrollRaf)return;
    scrollRaf=requestAnimationFrame(function(){
      scrollRaf=0;
      post('scroll',{scrollTop:Math.round(window.scrollY||(document.documentElement&&document.documentElement.scrollTop)||0),docHeight:Math.round(documentSize().height)});
    });
  }
  window.addEventListener('scroll',function(){
    post('clear-pick');emitActiveRect();scheduleScrollReport();
  },{passive:true});
  document.addEventListener('scroll',function(ev){
    var t=ev.target;
    if(t&&t!==document&&t!==document.documentElement&&t!==document.body&&t!==window&&!isInsideOverlay(t)){
      post('clear-pick');emitActiveRect();
      if(state.marks.length||state.draftBox)scheduleRenderMarks();
    }
  },{capture:true,passive:true});
  window.addEventListener('resize',function(){
    if(state.marks.length||state.draftBox)renderMarks();
    emitActiveRect();
  });
  window.addEventListener('message',function(ev){
    if(ev.source&&ev.source!==window.parent)return;
    var d=ev.data||{};
    if(d.type==='sw-sync'){
      window.__swSync(d);
    }else if(d.type==='sw-mode'){
      state.regionMode=!!d.regionMode;
      updateRegionMode();
    }else if(d.type==='sw-clear-selection'){
      try{var ss=window.getSelection();if(ss)ss.removeAllRanges();}catch(_){}
    }else if(d.type==='sw-wheel'){
      var dx=Number(d.deltaX)||0,dy=Number(d.deltaY)||0,by=window.scrollY;
      window.scrollBy(dx,dy);
      if(dy&&window.scrollY===by&&document.elementFromPoint){
        var el=document.elementFromPoint(Math.round(window.innerWidth/2),Math.round(window.innerHeight/2));
        while(el&&el!==document.body&&el!==document.documentElement){
          var cs=window.getComputedStyle(el);
          if((cs.overflowY==='auto'||cs.overflowY==='scroll')&&el.scrollHeight>el.clientHeight+1){el.scrollTop+=dy;break;}
          el=el.parentElement;
        }
      }
    }else if(d.type==='sw-focus-note'){
      var fid=d.id===null||d.id===undefined?null:Number(d.id);
      state.activeNoteId=fid!==null&&isFinite(fid)?fid:null;
      state.activeIds=state.activeNoteId!==null&&state.activeNoteId>0?[state.activeNoteId]:[];
      renderMarks();
      if(state.activeNoteId!==null&&overlayRoot){
        var focused=overlayRoot().querySelector('[data-note-id="'+state.activeNoteId+'"]');
        if(focused){
          if(d.onlyIfNeeded){
            var rc=focused.getBoundingClientRect();
            var topPad=Math.max(12,Number(d.topPad)||20),bottomPad=Math.max(12,Number(d.bottomPad)||20);
            var cardH=Math.min(Math.max(36,Number(d.cardHeight)||110),Math.max(60,(window.innerHeight-topPad-bottomPad)*0.78));
            var minY=topPad,maxY=Math.max(minY+12,window.innerHeight-bottomPad-cardH);
            if(rc.top<minY)window.scrollBy({top:rc.top-(minY+12),behavior:'smooth'});
            else if(rc.top>maxY)window.scrollBy({top:rc.top-maxY,behavior:'smooth'});
          }else if(focused.scrollIntoView){
            try{focused.scrollIntoView({behavior:'smooth',block:'center',inline:'nearest'});}catch(_){}
          }
        }
      }
    }else if(d.type==='sw-ping'){
      post('ready',{url:currentPageUrl(),suffix:currentPreviewSuffix(),title:currentDocTitle()});
      reportLocation(false);
    }
  });
  function boot(){
    try{
      ensureBodyObserver();
      if(window.ResizeObserver&&document.body){
        new ResizeObserver(function(){if(state.marks.length||state.draftBox)renderMarks();emitActiveRect();}).observe(document.body);
      }
      if(window.MutationObserver&&document.head){
        new MutationObserver(function(){reportTitle();}).observe(document.head,{subtree:true,childList:true,characterData:true});
      }
    }catch(_){}
    renderMarks();
    var u=currentPageUrl(),s=currentPreviewSuffix(),t=currentDocTitle();
    state.lastUrl=u;state.lastTitle=t;
    post('ready',{url:u,suffix:s,title:t});
    if(bridge&&bridge.onTitle)bridge.onTitle(t);
    if(bridge&&bridge.onNavigate)bridge.onNavigate(u,s);
    if(bridge&&bridge.onReady)bridge.onReady();
  }
  if(document.readyState==='loading'){
    document.addEventListener('DOMContentLoaded',boot,{once:true});
  }else{
    setTimeout(boot,0);
  }
  window.addEventListener('load',function(){
    ensureBodyObserver();
    renderMarks();emitActiveRect();
    var u=currentPageUrl(),s=currentPreviewSuffix(),t=currentDocTitle();
    post('ready',{url:u,suffix:s,title:t});
    reportTitle();
    reportLocation(false);
  });
})();
</script>`, string(baseJSON), port)
}
