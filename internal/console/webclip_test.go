package console

import (
	"bytes"
	"testing"

	"github.com/cloudwego/hertz/pkg/common/ut"
	"github.com/v1v4l4v1d4/studiowire/internal/studio"
)

func TestWebClipAssets(t *testing.T) {
	h := HTTP("0.0.0.0:0", "secret", &studio.Service{})
	for _, tc := range []struct{ url, asset, mime string }{
		{"/apple-touch-icon.png", "apple-touch-icon.png", "image/png"},
		{"/apple-touch-icon-precomposed.png", "apple-touch-icon.png", "image/png"},
		{"/favicon.ico", "icon-192.png", "image/png"},
		{"/manifest.webmanifest", "manifest.webmanifest", "application/manifest+json"},
	} {
		want, err := web.ReadFile("static/dist/assets/" + tc.asset)
		if err != nil || len(want) == 0 {
			t.Fatalf("missing embedded %s: %v", tc.asset, err)
		}
		for _, method := range []string{"GET", "HEAD"} {
			res := ut.PerformRequest(h.Engine, method, tc.url, nil)
			if mime := res.Header().Peek("Content-Type"); res.Code != 200 || string(mime) != tc.mime {
				t.Errorf("%s %s: %d, %q", method, tc.url, res.Code, mime)
			}
			if method == "GET" && !bytes.Equal(res.Body.Bytes(), want) {
				t.Errorf("%s does not serve %s", tc.url, tc.asset)
			}
		}
	}
	if res := ut.PerformRequest(h.Engine, "GET", "/icon-512.png", nil); res.Code != 404 {
		t.Errorf("unexpected root alias for /assets/icon-512.png: %d", res.Code)
	}
}
