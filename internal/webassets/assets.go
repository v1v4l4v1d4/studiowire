// Package webassets defines the public paths shared by the Hub and local console.
package webassets

import (
	"io/fs"
	"iter"
	"maps"
	"mime"
	"path"
	"strings"
)

// WebClip clients may request these names directly, without consulting index.html.
var roots = map[string]string{
	"/":                                 "index.html",
	"/artifact-frame.html":              "artifact-frame.html",
	"/apple-touch-icon.png":             "assets/apple-touch-icon.png",
	"/apple-touch-icon-precomposed.png": "assets/apple-touch-icon.png",
	"/favicon.ico":                      "assets/icon-192.png",
	"/manifest.webmanifest":             "assets/manifest.webmanifest",
}

func RootPaths() iter.Seq[string] { return maps.Keys(roots) }

// Resolve returns a dist-relative filename and MIME type, or empty strings for an unknown path.
func Resolve(urlPath string) (string, string) {
	name, ok := roots[urlPath]
	if !ok {
		name = strings.TrimPrefix(urlPath, "/")
		if !strings.HasPrefix(urlPath, "/assets/") || !fs.ValidPath(name) {
			return "", ""
		}
	}
	// The host MIME database may not know webmanifest. Use the target type for aliases too.
	switch path.Ext(name) {
	case ".webmanifest":
		return name, "application/manifest+json"
	case ".png":
		return name, "image/png"
	default:
		return name, mime.TypeByExtension(path.Ext(name))
	}
}
