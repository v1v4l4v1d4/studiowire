package hub

import (
	"testing"

	"github.com/v1v4l4v1d4/studiowire/internal/console"
)

func TestWebClipAssets(t *testing.T) {
	h := testHub(t)
	h.Assets = console.Assets()
	c := browser()
	for _, tc := range []struct{ url, asset, mime string }{
		{"/apple-touch-icon.png", "/assets/apple-touch-icon.png", "image/png"},
		{"/apple-touch-icon-precomposed.png", "/assets/apple-touch-icon.png", "image/png"},
		{"/favicon.ico", "/assets/icon-192.png", "image/png"},
		{"/manifest.webmanifest", "/assets/manifest.webmanifest", "application/manifest+json"},
	} {
		want, headers := call(t, c, h.Origin+tc.asset, "", 200)
		got, alias := call(t, c, h.Origin+tc.url, "", 200)
		if len(got) == 0 || got != want || alias.Get("Content-Type") != tc.mime || headers.Get("Content-Type") != tc.mime {
			t.Errorf("GET %s: size %d, type %q, asset type %q", tc.url, len(got), alias.Get("Content-Type"), headers.Get("Content-Type"))
		}
		res, err := c.Head(h.Origin + tc.url)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 200 || res.Header.Get("Content-Type") != tc.mime {
			t.Errorf("HEAD %s: %d, %q", tc.url, res.StatusCode, res.Header.Get("Content-Type"))
		}
	}
	call(t, c, h.Origin+"/icon-512.png", "", 404)
}
