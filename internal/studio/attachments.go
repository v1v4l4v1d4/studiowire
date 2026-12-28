package studio

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const (
	AttachmentImage    = "image"
	AttachmentVideo    = "video"
	AttachmentAudio    = "audio"
	AttachmentDocument = "document"

	MaxAttachmentsPerMessage = 9
	MaxImagesPerMessage      = MaxAttachmentsPerMessage
	MaxImageBytes            = 10 << 20
	MaxDocumentBytes         = 10 << 20
	MaxAudioBytes            = 20 << 20
	MaxVideoUploadBytes      = 20 << 20
	MaxUploadPartBytes       = MaxVideoUploadBytes
)

var allowedTextDocExts = map[string]string{
	".md":         ".md",
	".markdown":   ".md",
	".mdx":        ".mdx",
	".txt":        ".txt",
	".log":        ".log",
	".rst":        ".rst",
	".adoc":       ".adoc",
	".org":        ".org",
	".csv":        ".csv",
	".tsv":        ".tsv",
	".json":       ".json",
	".jsonl":      ".jsonl",
	".ndjson":     ".ndjson",
	".yaml":       ".yaml",
	".yml":        ".yml",
	".toml":       ".toml",
	".ini":        ".ini",
	".cfg":        ".cfg",
	".conf":       ".conf",
	".properties": ".properties",
	".xml":        ".xml",
	".html":       ".html",
	".htm":        ".html",
	".css":        ".css",
	".scss":       ".scss",
	".less":       ".less",
	".js":         ".js",
	".mjs":        ".mjs",
	".cjs":        ".cjs",
	".ts":         ".ts",
	".tsx":        ".tsx",
	".jsx":        ".jsx",
	".vue":        ".vue",
	".svelte":     ".svelte",
	".go":         ".go",
	".py":         ".py",
	".kt":         ".kt",
	".kts":        ".kts",
	".java":       ".java",
	".rs":         ".rs",
	".c":          ".c",
	".h":          ".h",
	".cpp":        ".cpp",
	".hpp":        ".hpp",
	".cc":         ".cc",
	".swift":      ".swift",
	".rb":         ".rb",
	".php":        ".php",
	".sh":         ".sh",
	".bash":       ".bash",
	".zsh":        ".zsh",
	".sql":        ".sql",
	".graphql":    ".graphql",
	".proto":      ".proto",
	".gradle":     ".gradle",
}

var zipOfficeExts = map[string]bool{
	".docx": true,
	".xlsx": true,
	".pptx": true,
	".odt":  true,
	".ods":  true,
	".odp":  true,
	".epub": true,
}

var oleOfficeExts = map[string]bool{
	".doc": true,
	".xls": true,
	".ppt": true,
}

func attachmentKindByExt(ext string) string {
	switch strings.ToLower(ext) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		return AttachmentImage
	case ".mp4", ".webm", ".mov":
		return AttachmentVideo
	case ".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".flac", ".amr", ".weba":
		return AttachmentAudio
	case ".pdf", ".rtf":
		return AttachmentDocument
	}
	lower := strings.ToLower(ext)
	if zipOfficeExts[lower] || oleOfficeExts[lower] {
		return AttachmentDocument
	}
	if _, ok := allowedTextDocExts[lower]; ok {
		return AttachmentDocument
	}
	return ""
}

// AttachmentKindForName derives the attachment kind from a stored media ID or filename.
func AttachmentKindForName(id, name string) string {
	if k := attachmentKindByExt(filepath.Ext(id)); k != "" {
		return k
	}
	if k := attachmentKindByExt(filepath.Ext(name)); k != "" {
		return k
	}
	return AttachmentDocument
}

func mediaMIMEType(ext string) (string, bool) {
	switch strings.ToLower(ext) {
	case ".png":
		return "image/png", true
	case ".jpg":
		return "image/jpeg", true
	case ".gif":
		return "image/gif", true
	case ".webp":
		return "image/webp", true
	case ".mp4":
		return "video/mp4", true
	case ".webm":
		return "video/webm", true
	case ".mov":
		return "video/quicktime", true
	case ".mp3":
		return "audio/mpeg", true
	case ".m4a":
		return "audio/mp4", true
	case ".aac":
		return "audio/aac", true
	case ".wav":
		return "audio/wav", true
	case ".ogg", ".oga", ".opus":
		return "audio/ogg", true
	case ".flac":
		return "audio/flac", true
	case ".amr":
		return "audio/amr", true
	case ".weba":
		return "audio/webm", true
	case ".pdf":
		return "application/pdf", true
	case ".html":
		// Never serve uploaded HTML directly as executable text/html from /api/media;
		// interactive HTML previews render inside the sandboxed ArtifactViewer frame.
		return "application/octet-stream", true
	}
	lower := strings.ToLower(ext)
	if lower == ".rtf" || zipOfficeExts[lower] || oleOfficeExts[lower] {
		return "application/octet-stream", true
	}
	if _, ok := allowedTextDocExts[lower]; ok {
		return "text/plain; charset=utf-8", true
	}
	return "", false
}

func detectImageExt(raw []byte) string {
	switch http.DetectContentType(raw) {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/gif":
		return ".gif"
	case "image/webp":
		return ".webp"
	default:
		return ""
	}
}

var nonVideoISOBrands = map[string]bool{
	"heic": true,
	"heix": true,
	"hevc": true,
	"hevx": true,
	"mif1": true,
	"msf1": true,
	"avif": true,
	"avis": true,
	"M4A ": true,
	"f4a ": true,
	"crx ": true,
}

func detectVideoExt(raw []byte, filename string) string {
	if len(raw) >= 4 && raw[0] == 0x1A && raw[1] == 0x45 && raw[2] == 0xDF && raw[3] == 0xA3 {
		head := raw
		if len(head) > 96 {
			head = head[:96]
		}
		if http.DetectContentType(raw) == "video/webm" ||
			bytes.Contains(bytes.ToLower(head), []byte("webm")) ||
			strings.EqualFold(filepath.Ext(filename), ".webm") {
			return ".webm"
		}
	}
	if len(raw) >= 12 {
		boxSize := binary.BigEndian.Uint32(raw[0:4])
		boxType := string(raw[4:8])
		if boxType == "ftyp" && (boxSize == 1 || boxSize >= 12) {
			major := string(raw[8:12])
			if nonVideoISOBrands[major] {
				return ""
			}
			if major == "qt  " || strings.EqualFold(filepath.Ext(filename), ".mov") {
				return ".mov"
			}
			return ".mp4"
		}
		if strings.EqualFold(filepath.Ext(filename), ".mov") && (boxSize == 1 || boxSize >= 8) {
			switch boxType {
			case "wide", "moov", "mdat", "free", "skip", "pnot":
				return ".mov"
			}
		}
	}
	return ""
}

var bareTextDocNames = map[string]bool{
	"makefile":   true,
	"dockerfile": true,
	"readme":     true,
	"license":    true,
	"procfile":   true,
}

var nonAudioISOBrands = map[string]bool{
	"heic": true,
	"heix": true,
	"hevc": true,
	"hevx": true,
	"mif1": true,
	"msf1": true,
	"avif": true,
	"avis": true,
	"crx ": true,
	"qt  ": true,
}

func detectAudioExt(raw []byte, filename string) string {
	origExt := strings.ToLower(filepath.Ext(strings.TrimSpace(filename)))
	if len(raw) >= 12 && bytes.Equal(raw[0:4], []byte("RIFF")) && bytes.Equal(raw[8:12], []byte("WAVE")) {
		return ".wav"
	}
	if len(raw) >= 4 && bytes.Equal(raw[0:4], []byte("fLaC")) {
		return ".flac"
	}
	if bytes.HasPrefix(raw, []byte("#!AMR\n")) || bytes.HasPrefix(raw, []byte("#!AMR-WB\n")) {
		return ".amr"
	}
	if len(raw) >= 4 && bytes.Equal(raw[0:4], []byte("OggS")) {
		head := raw
		if len(head) > 128 {
			head = head[:128]
		}
		if bytes.Contains(head, []byte("OpusHead")) || origExt == ".opus" {
			return ".opus"
		}
		return ".ogg"
	}
	if len(raw) >= 4 && raw[0] == 0x1A && raw[1] == 0x45 && raw[2] == 0xDF && raw[3] == 0xA3 && origExt == ".weba" {
		return ".weba"
	}
	if len(raw) >= 12 {
		boxSize := binary.BigEndian.Uint32(raw[0:4])
		boxType := string(raw[4:8])
		if boxType == "ftyp" && (boxSize == 1 || boxSize >= 12) {
			major := string(raw[8:12])
			if major == "M4A " || major == "M4B " || major == "f4a " || (origExt == ".m4a" && !nonAudioISOBrands[major]) {
				return ".m4a"
			}
		}
	}
	offset := 0
	hasValidID3 := false
	if len(raw) >= 10 && bytes.Equal(raw[0:3], []byte("ID3")) && raw[3] <= 4 && (raw[6]|raw[7]|raw[8]|raw[9])&0x80 == 0 {
		hasValidID3 = true
		tagLen := int(raw[6]&0x7f)<<21 | int(raw[7]&0x7f)<<14 | int(raw[8]&0x7f)<<7 | int(raw[9]&0x7f)
		offset = 10 + tagLen
		if raw[5]&0x10 != 0 {
			offset += 10
		}
	}
	if offset+4 <= len(raw) {
		b0, b1, b2 := raw[offset], raw[offset+1], raw[offset+2]
		if b0 == 0xFF && (b1&0xE0) == 0xE0 {
			layer := (b1 >> 1) & 0x03
			version := (b1 >> 3) & 0x03
			if layer == 0 && (b1&0xF0) == 0xF0 && (b1&0x06) == 0x00 {
				return ".aac"
			}
			if layer != 0 && version != 1 && (b2>>4) != 0x0F && ((b2>>2)&0x03) != 0x03 {
				return ".mp3"
			}
		}
	}
	if hasValidID3 {
		if origExt == ".aac" {
			return ".aac"
		}
		return ".mp3"
	}
	return ""
}

func isAudioFileExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".flac", ".amr", ".weba", ".wma", ".aiff", ".aif":
		return true
	}
	return false
}

func isImageFileExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".heic", ".avif", ".ico", ".tiff", ".tif":
		return true
	}
	return false
}

func isVideoFileExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".mp4", ".webm", ".mov", ".m4v", ".avi", ".mkv", ".flv", ".wmv":
		return true
	}
	return false
}

func detectDocumentExt(raw []byte, filename string) string {
	trimmed := strings.TrimSpace(filename)
	base := strings.ToLower(filepath.Base(trimmed))
	origExt := strings.ToLower(filepath.Ext(trimmed))
	if isImageFileExt(origExt) || isVideoFileExt(origExt) || isAudioFileExt(origExt) {
		return ""
	}
	if bytes.HasPrefix(raw, []byte("%PDF-")) && (origExt == "" || origExt == ".pdf") {
		return ".pdf"
	}
	if bytes.HasPrefix(raw, []byte("{\\rtf")) && (origExt == "" || origExt == ".rtf") {
		return ".rtf"
	}
	if bytes.HasPrefix(raw, []byte("PK\x03\x04")) && zipOfficeExts[origExt] {
		return origExt
	}
	if bytes.HasPrefix(raw, []byte{0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1}) && oleOfficeExts[origExt] {
		return origExt
	}
	if utf8.Valid(raw) && bytes.IndexByte(raw, 0) < 0 {
		if mapped, ok := allowedTextDocExts[origExt]; ok {
			return mapped
		}
		if origExt == "" && (trimmed == "" || bareTextDocNames[base]) {
			return ".txt"
		}
	}
	return ""
}

// OversizeUploadError returns the appropriate localized-key error when a multipart part exceeds MaxUploadPartBytes.
func OversizeUploadError(sample []byte, filename string) error {
	if detectImageExt(sample) != "" {
		return errors.New("单张图片大小不能超过 10MB")
	}
	if detectAudioExt(sample, filename) != "" {
		return errors.New("单个音频大小不能超过 20MB")
	}
	if detectVideoExt(sample, filename) != "" {
		return errors.New("单个视频压缩后大小不能超过 20MB")
	}
	return errors.New("单个文档大小不能超过 10MB")
}

type decodedAttachment struct {
	name string
	ext  string
	kind string
	raw  []byte
}

func sanitizeAttachmentName(rawName, defaultBase, ext string) string {
	clean := filepath.Base(strings.TrimSpace(rawName))
	if clean == "" || clean == "." || clean == "/" || clean == "\\" {
		clean = defaultBase + ext
	}
	if r := []rune(clean); len(r) > 80 {
		clean = string(r[:80])
	}
	return clean
}

func decodeUploads(uploads []ImageUpload, imagesOnly bool) ([]decodedAttachment, error) {
	if len(uploads) > MaxAttachmentsPerMessage {
		if imagesOnly {
			return nil, fmt.Errorf("单条消息最多附加 %d 张图片", MaxImagesPerMessage)
		}
		return nil, fmt.Errorf("单条消息最多附加 %d 个附件", MaxAttachmentsPerMessage)
	}
	out := make([]decodedAttachment, 0, len(uploads))
	for _, u := range uploads {
		raw := u.Raw
		if raw == nil {
			payload := strings.TrimSpace(u.Data)
			if idx := strings.Index(payload, ";base64,"); idx >= 0 && strings.HasPrefix(payload, "data:") {
				payload = payload[idx+8:]
			}
			var err error
			raw, err = base64.StdEncoding.DecodeString(payload)
			if err != nil {
				if imagesOnly {
					return nil, errors.New("图片数据格式不正确")
				}
				return nil, errors.New("附件数据格式不正确")
			}
		}
		if len(raw) == 0 {
			if imagesOnly {
				return nil, errors.New("图片数据格式不正确")
			}
			return nil, errors.New("附件数据格式不正确")
		}
		if imgExt := detectImageExt(raw); imgExt != "" {
			if len(raw) > MaxImageBytes {
				return nil, errors.New("单张图片大小不能超过 10MB")
			}
			out = append(out, decodedAttachment{
				name: sanitizeAttachmentName(u.Name, "image", imgExt),
				ext:  imgExt,
				kind: AttachmentImage,
				raw:  raw,
			})
			continue
		}
		if imagesOnly {
			if len(raw) > MaxImageBytes {
				return nil, errors.New("单张图片大小不能超过 10MB")
			}
			return nil, errors.New("仅支持 PNG、JPG、WEBP 或 GIF 图片")
		}
		if audExt := detectAudioExt(raw, u.Name); audExt != "" {
			if len(raw) > MaxAudioBytes {
				return nil, errors.New("单个音频大小不能超过 20MB")
			}
			out = append(out, decodedAttachment{
				name: sanitizeAttachmentName(u.Name, "audio", audExt),
				ext:  audExt,
				kind: AttachmentAudio,
				raw:  raw,
			})
			continue
		}
		if vidExt := detectVideoExt(raw, u.Name); vidExt != "" {
			if len(raw) > MaxVideoUploadBytes {
				return nil, errors.New("单个视频压缩后大小不能超过 20MB")
			}
			out = append(out, decodedAttachment{
				name: sanitizeAttachmentName(u.Name, "video", vidExt),
				ext:  vidExt,
				kind: AttachmentVideo,
				raw:  raw,
			})
			continue
		}
		if docExt := detectDocumentExt(raw, u.Name); docExt != "" {
			if len(raw) > MaxDocumentBytes {
				return nil, errors.New("单个文档大小不能超过 10MB")
			}
			out = append(out, decodedAttachment{
				name: sanitizeAttachmentName(u.Name, "document", docExt),
				ext:  docExt,
				kind: AttachmentDocument,
				raw:  raw,
			})
			continue
		}
		return nil, errors.New("仅支持图片、视频、音频或常见文档格式")
	}
	return out, nil
}
