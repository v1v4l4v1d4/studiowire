package hub

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"regexp"
	"time"

	"github.com/disintegration/imaging"
	_ "golang.org/x/image/webp"
)

var googlePhotoHost = regexp.MustCompile(`^lh[0-9]+\.googleusercontent\.com$`)

// Fetch only the public profile photo supplied by Google, without forwarding
// the OAuth token. A missing or unavailable image must not prevent sign-in.
func (g *Google) photo(ctx context.Context, raw string) []byte {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil || req.URL.Scheme != "https" || req.URL.User != nil || !googlePhotoHost.MatchString(req.URL.Host) {
		return nil
	}
	client := http.Client{Transport: g.photoTransport, Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	res, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil
	}
	const limit = 512 << 10
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(data) > limit {
		return nil
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 1024 || cfg.Height > 1024 {
		return nil
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil
	}
	var out bytes.Buffer
	if jpeg.Encode(&out, imaging.Fit(img, 128, 128, imaging.Linear), &jpeg.Options{Quality: 90}) != nil {
		return nil
	}
	return out.Bytes()
}

func (h *Hub) avatar(w http.ResponseWriter, r *http.Request, email string) {
	var photo []byte
	err := h.DB.QueryRow("SELECT avatar FROM profiles WHERE email=? AND avatar_id=?", email, r.PathValue("id")).Scan(&photo)
	if err != nil || len(photo) == 0 {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Write(photo)
}
