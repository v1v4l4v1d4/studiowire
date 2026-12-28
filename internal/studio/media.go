package studio

import (
	"bytes"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"os"
	"path/filepath"

	"github.com/disintegration/imaging"
	_ "golang.org/x/image/webp"
)

func (s *Service) thumbPath(day, file string) string {
	return filepath.Join(s.mediaDir, ".thumbs", day, file+".thumb")
}

// Media keeps originals immutable. Generate previews lazily for both old and new
// messages, serializing decodes to bound peak memory and coordinate deletion.
func (s *Service) Media(day, file string, thumb bool) ([]byte, string, error) {
	isImage := attachmentKindByExt(filepath.Ext(file)) == AttachmentImage
	if thumb && !isImage {
		return nil, "", ErrMissing
	}
	if thumb {
		s.thumbMu.Lock()
		defer s.thumbMu.Unlock()
	}
	full, kind, err := s.MediaPath(day, file)
	if err != nil {
		return nil, "", err
	}
	cache := s.thumbPath(day, file)
	if thumb {
		if b, err := os.ReadFile(cache); err == nil && len(b) > 0 {
			return b, http.DetectContentType(b), nil
		}
	}
	b, err := os.ReadFile(full)
	if err != nil {
		return nil, "", ErrMissing
	}
	if thumb {
		if small := thumbnail(b); len(small) > 0 && len(small) < len(b) {
			saveThumbnail(cache, small)
			return small, http.DetectContentType(small), nil
		}
	}
	return b, kind, nil
}

func thumbnail(data []byte) []byte {
	const edge = 512
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 ||
		max(cfg.Width, cfg.Height) <= edge || max(cfg.Width, cfg.Height) > 32768 ||
		cfg.Width*cfg.Height > 32_000_000 {
		return nil
	}
	src, err := imaging.Decode(bytes.NewReader(data), imaging.AutoOrientation(true))
	if err != nil {
		return nil
	}
	dst := imaging.Fit(src, edge, edge, imaging.Box)
	var buf bytes.Buffer
	if dst.Opaque() {
		err = jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 82})
	} else {
		err = png.Encode(&buf, dst)
	}
	if err != nil {
		return nil
	}
	return buf.Bytes()
}

// Cache writes are best effort. Never serve a partial file after a restart.
func saveThumbnail(path string, data []byte) {
	dir := filepath.Dir(path)
	if os.MkdirAll(dir, 0700) != nil {
		return
	}
	f, err := os.CreateTemp(dir, ".preview-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if f.Close() == nil && err == nil {
		_ = os.Rename(f.Name(), path)
	}
}
