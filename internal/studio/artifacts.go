package studio

import (
	"bytes"
	"errors"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	MaxArtifactTextBytes       = 2 << 20
	MaxArtifactImageBytes      = 15 << 20
	MaxArtifactVideoBytes      = 20 << 20
	MaxArtifactAudioBytes      = 20 << 20
	defaultArtifactReadTimeout = 3 * time.Second
)

type artifactMissingError struct{}

func (artifactMissingError) Error() string { return "文件不存在或已被移动" }
func (artifactMissingError) Unwrap() error { return ErrMissing }

// ErrArtifactMissing matches ErrMissing for HTTP status mapping while keeping
// a clear message for a file that disappeared from disk.
var ErrArtifactMissing error = artifactMissingError{}

type artifactForbiddenError string

func (e artifactForbiddenError) Error() string { return string(e) }
func (artifactForbiddenError) Unwrap() error   { return ErrForbidden }

var (
	errArtifactDirectory         = errors.New("该路径是目录，请选择具体文件")
	errArtifactRegular           = errors.New("仅支持预览常规文件")
	errArtifactSensitive   error = artifactForbiddenError("出于安全限制，不允许读取该敏感路径")
	errArtifactMacPrivacy  error = artifactForbiddenError("macOS 隐私权限不足，无法读取文稿/桌面/下载目录中的文件；请在节点 Mac 的「系统设置 → 隐私与安全性 → 完全磁盘访问权限（或文件与文件夹）」中允许 studiowire")
	errArtifactMacPrompt   error = artifactForbiddenError("读取文稿/桌面/下载目录超时：macOS 正在节点桌面上等待隐私授权弹窗确认，请前往该 Mac 点击「允许」，或在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中允许 studiowire")
	errArtifactReadTimeout error = artifactForbiddenError("读取文件超时，请检查文件所在磁盘或系统隐私权限")
	errArtifactFormat            = errors.New("暂不支持预览该文件格式")
	errArtifactTooLarge          = errors.New("文件超过预览大小限制")
	errArtifactBadText           = errors.New("文件不是有效的 UTF-8 文本")
	artifactMediaShortcut        = regexp.MustCompile(`^media/([0-9]{4}-[0-9]{2}-[0-9]{2})/([a-zA-Z0-9._-]+)$`)
	artifactColonLine            = regexp.MustCompile(`^(.*?):[0-9]+(?::[0-9]+)?$`)
)

type artifactReadGate struct {
	mu      sync.Mutex
	blocked map[string]struct{}
}

func newArtifactReadGate() *artifactReadGate {
	return &artifactReadGate{blocked: map[string]struct{}{}}
}

type artifactReadResult struct {
	data []byte
	err  error
}

// Artifact is the metadata and preview payload for one local file or authorized localhost URL.
type Artifact struct {
	Path        string    `json:"path"`
	Name        string    `json:"name"`
	Kind        string    `json:"kind"`
	Size        int64     `json:"size"`
	MIME        string    `json:"mime,omitempty"`
	Content     string    `json:"content,omitempty"`
	PreviewPath string    `json:"preview_path,omitempty"`
	Reason      string    `json:"reason,omitempty"`
	Comments    []Comment `json:"comments"`
}

func artifactMIME(ext string) string {
	switch ext {
	case ".md", ".markdown", ".mdx":
		return "text/markdown; charset=utf-8"
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".svg":
		return "image/svg+xml"
	case ".mp4":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	case ".mov":
		return "video/quicktime"
	case ".mp3":
		return "audio/mpeg"
	case ".m4a":
		return "audio/mp4"
	case ".aac":
		return "audio/aac"
	case ".wav":
		return "audio/wav"
	case ".ogg", ".oga", ".opus":
		return "audio/ogg"
	case ".flac":
		return "audio/flac"
	case ".amr":
		return "audio/amr"
	case ".weba":
		return "audio/webm"
	default:
		return "text/plain; charset=utf-8"
	}
}

func canonicalRoot(root string) string {
	root = filepath.Clean(root)
	if resolved, err := filepath.EvalSymlinks(root); err == nil {
		return resolved
	}
	return root
}

func pathWithin(path, root string) bool {
	if path == "" || root == "" {
		return false
	}
	cleanPath, cleanRoot := filepath.Clean(path), filepath.Clean(root)
	return cleanPath == cleanRoot || strings.HasPrefix(cleanPath, cleanRoot+string(filepath.Separator))
}

func (s *Service) artifactHome() string {
	if s.Home != "" {
		return s.Home
	}
	home, _ := os.UserHomeDir()
	return home
}

func (s *Service) expandArtifactHome(p string) string {
	home := s.artifactHome()
	if p == "~" {
		return home
	}
	if home != "" && strings.HasPrefix(p, "~/") {
		return filepath.Join(home, strings.TrimPrefix(p, "~/"))
	}
	return p
}

// protectedMacFolderRoot returns the TCC-protected user folder root
// (~/Documents, ~/Desktop, ~/Downloads) when path resides inside one.
func (s *Service) protectedMacFolderRoot(path string) string {
	home := s.artifactHome()
	if home == "" || path == "" {
		return ""
	}
	cleanHome, realHome := filepath.Clean(home), canonicalRoot(home)
	for _, folder := range []string{"Documents", "Desktop", "Downloads"} {
		root := filepath.Join(cleanHome, folder)
		realRoot := filepath.Join(realHome, folder)
		if pathWithin(path, root) || pathWithin(path, realRoot) || pathWithin(path, canonicalRoot(root)) {
			return root
		}
	}
	return ""
}

func (s *Service) classifyArtifactFS(path string, err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, os.ErrPermission) {
		log.Printf("[WARN] studio: permission denied accessing artifact %s: %v", path, err)
		if s.protectedMacFolderRoot(path) != "" {
			return errArtifactMacPrivacy
		}
		return ErrForbidden
	}
	return ErrArtifactMissing
}

func (s *Service) artifactBlockedError(path string) error {
	if s.protectedMacFolderRoot(path) != "" {
		return errArtifactMacPrompt
	}
	return errArtifactReadTimeout
}

func (s *Service) artifactLockScope(path string) string {
	if root := s.protectedMacFolderRoot(path); root != "" {
		return root
	}
	return filepath.Clean(path)
}

func (s *Service) isArtifactScopeBlocked(path string) bool {
	if s.artifactReads == nil {
		return false
	}
	scope := s.artifactLockScope(path)
	s.artifactReads.mu.Lock()
	_, blocked := s.artifactReads.blocked[scope]
	s.artifactReads.mu.Unlock()
	return blocked
}

// readArtifactFile bounds local file reads so a macOS TCC desktop prompt on
// ~/Documents, ~/Desktop, or ~/Downloads never hangs HTTP workers or piles up
// blocked OS threads across retries.
func (s *Service) readArtifactFile(path string) ([]byte, error) {
	scope := s.artifactLockScope(path)
	gate := s.artifactReads
	if gate != nil {
		gate.mu.Lock()
		_, blocked := gate.blocked[scope]
		gate.mu.Unlock()
		if blocked {
			return nil, s.artifactBlockedError(path)
		}
	}
	readFn := os.ReadFile
	if s.ArtifactReadFile != nil {
		readFn = s.ArtifactReadFile
	}
	timeout := s.ArtifactReadTimeout
	if timeout <= 0 {
		timeout = defaultArtifactReadTimeout
	}
	ch := make(chan artifactReadResult, 1)
	go func() {
		data, err := readFn(path)
		ch <- artifactReadResult{data: data, err: err}
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case res := <-ch:
		return res.data, s.classifyArtifactFS(path, res.err)
	case <-timer.C:
		if gate != nil {
			gate.mu.Lock()
			select {
			case res := <-ch:
				gate.mu.Unlock()
				return res.data, s.classifyArtifactFS(path, res.err)
			default:
				gate.blocked[scope] = struct{}{}
				gate.mu.Unlock()
				go func() {
					<-ch
					gate.mu.Lock()
					delete(gate.blocked, scope)
					gate.mu.Unlock()
				}()
			}
		}
		log.Printf("[WARN] studio: artifact read timed out after %s for %s (likely waiting on macOS Privacy & Security / TCC prompt)", timeout, path)
		return nil, s.artifactBlockedError(path)
	}
}

func (s *Service) checkArtifactAllowed(clean, real string) error {
	base := strings.ToLower(filepath.Base(real))
	if base == ".env" || strings.HasPrefix(base, ".env.") {
		switch base {
		case ".env.example", ".env.sample", ".env.template":
		default:
			return errArtifactSensitive
		}
	}
	switch base {
	case "id_rsa", "id_ed25519", "credentials.json":
		return errArtifactSensitive
	}
	home := s.artifactHome()
	protected := []string{"/etc/ssh"}
	if home != "" {
		for _, name := range []string{".ssh", ".gnupg", ".aws", filepath.Join(".config", "gcloud")} {
			protected = append(protected, filepath.Join(home, name))
		}
	}
	for _, root := range protected {
		if pathWithin(clean, root) || pathWithin(real, canonicalRoot(root)) {
			return errArtifactSensitive
		}
	}
	dataDir := filepath.Dir(s.mediaDir)
	dataRoots := []string{dataDir, canonicalRoot(dataDir)}
	allowedRoots := []string{s.mediaDir, canonicalRoot(s.mediaDir), filepath.Join(dataDir, "dsh-plugin"), canonicalRoot(filepath.Join(dataDir, "dsh-plugin"))}
	underData := pathWithin(clean, dataRoots[0]) || pathWithin(real, dataRoots[1])
	if underData {
		allowed := false
		for _, root := range allowedRoots {
			if pathWithin(clean, root) || pathWithin(real, root) {
				allowed = true
				break
			}
		}
		if !allowed {
			return errArtifactSensitive
		}
	}
	return nil
}

// resolveArtifactPath validates a link target, expands ~ and media shorthands,
// resolves relative paths against studio projects, and blocks private data.
func (s *Service) resolveArtifactPath(room Room, rawPath, sender string) (string, os.FileInfo, error) {
	raw := strings.TrimSpace(rawPath)
	if raw == "" {
		return "", nil, ErrArtifactMissing
	}
	var p string
	if strings.HasPrefix(strings.ToLower(raw), "file://") {
		u, err := url.Parse(raw)
		if err != nil || !strings.EqualFold(u.Scheme, "file") || (u.Host != "" && !strings.EqualFold(u.Host, "localhost")) {
			return "", nil, ErrArtifactMissing
		}
		p = u.Path
		if decoded, err := url.PathUnescape(u.EscapedPath()); err == nil {
			p = decoded
		}
	} else {
		if before, _, ok := strings.Cut(raw, "#"); ok {
			raw = before
		}
		p = raw
		if decoded, err := url.PathUnescape(p); err == nil {
			p = decoded
		}
	}
	p = strings.TrimSpace(p)
	if p == "" {
		return "", nil, ErrArtifactMissing
	}
	if m := artifactColonLine.FindStringSubmatch(p); m != nil {
		if _, err := os.Stat(s.expandArtifactHome(p)); err != nil {
			p = m[1]
		}
	}
	if m := artifactMediaShortcut.FindStringSubmatch(filepath.ToSlash(p)); m != nil {
		realPath, _, err := s.MediaPath(m[1], m[2])
		if err != nil {
			return "", nil, ErrArtifactMissing
		}
		info, err := os.Stat(realPath)
		if err != nil {
			return "", nil, s.classifyArtifactFS(realPath, err)
		}
		if err := s.checkArtifactAllowed(realPath, realPath); err != nil {
			return "", nil, err
		}
		return realPath, info, nil
	}
	p = s.expandArtifactHome(p)
	if !filepath.IsAbs(p) {
		candidates := []string{}
		seen := map[string]bool{}
		addCandidate := func(base string) {
			if base == "" || seen[base] {
				return
			}
			seen[base] = true
			candidates = append(candidates, base)
		}
		if sender != "" {
			if sess, ok := room.Members[sender]; ok && sess.Path != "" {
				addCandidate(sess.Path)
			}
		}
		for _, at := range AgentTypes {
			if sess, ok := room.Members[at.ID]; ok && sess.ID != "" && sess.Path != "" {
				addCandidate(sess.Path)
			}
		}
		found := ""
		var permPath string
		var permErr error
		for _, base := range candidates {
			candidate := filepath.Join(base, p)
			_, err := os.Stat(candidate)
			if err == nil {
				found = candidate
				break
			}
			if permErr == nil && errors.Is(err, os.ErrPermission) {
				permPath, permErr = candidate, err
			}
		}
		if found == "" {
			if permErr != nil {
				return "", nil, s.classifyArtifactFS(permPath, permErr)
			}
			return "", nil, ErrArtifactMissing
		}
		p = found
	}
	clean := filepath.Clean(p)
	realPath, err := filepath.EvalSymlinks(clean)
	if err != nil {
		return "", nil, s.classifyArtifactFS(clean, err)
	}
	info, err := os.Stat(realPath)
	if err != nil {
		return "", nil, s.classifyArtifactFS(realPath, err)
	}
	if info.IsDir() {
		return "", nil, errArtifactDirectory
	}
	if !info.Mode().IsRegular() {
		return "", nil, errArtifactRegular
	}
	if err := s.checkArtifactAllowed(clean, realPath); err != nil {
		return "", nil, err
	}
	return realPath, info, nil
}

func artifactKind(ext string, info os.FileInfo) string {
	switch ext {
	case ".md", ".markdown", ".mdx":
		return "markdown"
	case ".html", ".htm":
		return "html"
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg":
		return "image"
	case ".mp4", ".webm", ".mov":
		return "video"
	case ".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".flac", ".amr", ".weba":
		return "audio"
	}
	if artifactBinaryExtension(ext) {
		return "unsupported"
	}
	if info.Size() <= MaxArtifactTextBytes {
		return "text"
	}
	return "unsupported"
}

func artifactBinaryExtension(ext string) bool {
	switch ext {
	case ".pdf", ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar",
		".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
		".exe", ".dll", ".dylib", ".so", ".o", ".a", ".bin", ".class", ".jar", ".war", ".wasm",
		".dmg", ".iso", ".pkg", ".apk", ".ipa", ".deb", ".rpm",
		".db", ".sqlite", ".sqlite3", ".ttf", ".otf", ".woff", ".woff2", ".eot",
		".wma", ".aiff", ".aif",
		".ico", ".icns", ".psd", ".ai", ".sketch", ".heic", ".tiff", ".tif",
		".bmp", ".avif":
		return true
	}
	return false
}

// Artifact returns a safe preview payload and the comments attached to a file or authorized localhost URL.
func (s *Service) Artifact(roomID, rawPath, sender string) (Artifact, error) {
	if target, isURL, urlErr := s.parsePreviewURL(rawPath); isURL {
		if urlErr != nil {
			return Artifact{}, urlErr
		}
		return s.urlArtifact(roomID, target)
	}
	room, err := s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=?", roomID))
	if err != nil {
		return Artifact{}, ErrMissing
	}
	realPath, info, err := s.resolveArtifactPath(room, rawPath, sender)
	if err != nil {
		return Artifact{}, err
	}
	ext := strings.ToLower(filepath.Ext(realPath))
	kind := artifactKind(ext, info)
	out := Artifact{Path: realPath, Name: filepath.Base(realPath), Size: info.Size(), MIME: artifactMIME(ext), Kind: kind}
	unsupported := func(reason error) (Artifact, error) {
		out.Kind = "unsupported"
		out.Reason = s.lang.Text(reason.Error())
		out.Content = ""
		out.MIME = ""
		return out, nil
	}
	class := ""
	switch ext {
	case ".md", ".markdown", ".mdx":
		class = "markdown"
	case ".html", ".htm":
		class = "html"
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg":
		class = "image"
	case ".mp4", ".webm", ".mov":
		class = "video"
	case ".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".flac", ".amr", ".weba":
		class = "audio"
	default:
		if artifactBinaryExtension(ext) {
			return unsupported(errArtifactFormat)
		}
		class = "text"
	}
	switch class {
	case "markdown", "html", "text":
		if info.Size() > MaxArtifactTextBytes {
			return unsupported(errArtifactTooLarge)
		}
		data, readErr := s.readArtifactFile(realPath)
		if readErr != nil {
			return Artifact{}, readErr
		}
		if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
			if class == "text" {
				return unsupported(errArtifactFormat)
			}
			return unsupported(errArtifactBadText)
		}
		out.Kind, out.Content = class, string(data)
	case "image":
		if info.Size() > MaxArtifactImageBytes {
			return unsupported(errArtifactTooLarge)
		}
	case "video":
		if info.Size() > MaxArtifactVideoBytes {
			return unsupported(errArtifactTooLarge)
		}
	case "audio":
		if info.Size() > MaxArtifactAudioBytes {
			return unsupported(errArtifactTooLarge)
		}
	}
	comments, err := s.roomArtifactComments(roomID, realPath)
	if err != nil {
		return Artifact{}, err
	}
	if comments == nil {
		comments = []Comment{}
	}
	out.Comments = comments
	return out, nil
}

// ArtifactRaw streams the original (or an image thumbnail) from a resolved file.
func (s *Service) ArtifactRaw(roomID, rawPath, sender string, thumb bool) ([]byte, string, error) {
	room, err := s.readRoom(s.db.QueryRow(roomSQL+" WHERE r.id=?", roomID))
	if err != nil {
		return nil, "", ErrMissing
	}
	realPath, info, err := s.resolveArtifactPath(room, rawPath, sender)
	if err != nil {
		return nil, "", err
	}
	ext := strings.ToLower(filepath.Ext(realPath))
	kind := artifactKind(ext, info)
	if kind == "unsupported" || (ext != "" && kind == "text" && info.Size() > MaxArtifactTextBytes) {
		return nil, "", errArtifactFormat
	}
	switch kind {
	case "image":
		if info.Size() > MaxArtifactImageBytes {
			return nil, "", errArtifactTooLarge
		}
	case "video":
		if info.Size() > MaxArtifactVideoBytes {
			return nil, "", errArtifactTooLarge
		}
	case "audio":
		if info.Size() > MaxArtifactAudioBytes {
			return nil, "", errArtifactTooLarge
		}
	default:
		if info.Size() > MaxArtifactTextBytes {
			return nil, "", errArtifactTooLarge
		}
	}
	data, err := s.readArtifactFile(realPath)
	if err != nil {
		return nil, "", err
	}
	if kind == "text" && (!utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0) {
		return nil, "", errArtifactFormat
	}
	mimeType := artifactMIME(ext)
	if kind == "image" && thumb {
		if small := thumbnail(data); len(small) > 0 && len(small) < len(data) {
			return small, http.DetectContentType(small), nil
		}
	}
	return data, mimeType, nil
}
