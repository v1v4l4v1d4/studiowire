package hub

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type photoTransport func(*http.Request) (*http.Response, error)

func (f photoTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestGoogleProfile(t *testing.T) {
	h := testHub(t)
	h.GoogleSignup = true
	file := filepath.Join(t.TempDir(), "google.json")
	if err := os.WriteFile(file, []byte(fmt.Sprintf(`{"web":{"client_id":"client","client_secret":"example","redirect_uris":[%q]}}`, h.Origin+"/hub/google/callback")), 0600); err != nil {
		t.Fatal(err)
	}
	g, err := LoadGoogle(file, h.Origin)
	if err != nil {
		t.Fatal(err)
	}
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/token" {
			fmt.Fprintf(w, `{"access_token":%q,"token_type":"Bearer"}`, r.FormValue("code"))
			return
		}
		switch r.Header.Get("Authorization") {
		case "Bearer new":
			fmt.Fprint(w, `{"email":"a@example.com","email_verified":true,"sub":"a","name":"Alice","picture":"https://lh3.googleusercontent.com/a"}`)
		case "Bearer renamed":
			fmt.Fprint(w, `{"email":"a@example.com","email_verified":true,"sub":"a","name":"Alice 2"}`)
		default:
			fmt.Fprint(w, `{"email":"a@example.com","email_verified":true,"sub":"other","name":"Wrong"}`)
		}
	}))
	defer provider.Close()
	g.Config.Endpoint.TokenURL, g.UserInfo = provider.URL+"/token", provider.URL+"/user"
	h.Google = g
	var img bytes.Buffer
	if err := png.Encode(&img, image.NewRGBA(image.Rect(0, 0, 250, 250))); err != nil {
		t.Fatal(err)
	}
	g.photoTransport = photoTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != "https://lh3.googleusercontent.com/a" || r.Header.Get("Authorization") != "" {
			t.Errorf("unexpected photo request to %s", r.URL.Host)
			return nil, fmt.Errorf("unexpected request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(img.Bytes()))}, nil
	})
	for _, raw := range []string{"http://lh3.googleusercontent.com/a", "https://lh3.googleusercontent.com.evil.test/a", "https://user@lh3.googleusercontent.com/a", "https://127.0.0.1/a"} {
		if g.photo(context.Background(), raw) != nil {
			t.Fatal("accepted invalid photo source")
		}
	}
	signIn := func(code, redirect string) *http.Client {
		c := browser()
		_, header := call(t, c, h.Origin+"/hub/google", "", 302)
		loc, _ := url.Parse(header.Get("Location"))
		if loc.Query().Get("scope") != "openid email profile" {
			t.Fatal("unexpected Google scopes")
		}
		_, header = call(t, c, h.Origin+"/hub/google/callback?code="+code+"&state="+loc.Query().Get("state"), "", 303)
		if header.Get("Location") != redirect {
			t.Fatal("unexpected callback result")
		}
		return c
	}
	owner := signIn("new", "/")
	signIn("wrong", "/?login=failed")
	b, _ := call(t, owner, h.Origin+"/hub/me", "", 200)
	var profile struct{ Name, Avatar string }
	if json.Unmarshal([]byte(b), &profile) != nil || profile.Name != "Alice" || profile.Avatar == "" || strings.Contains(b, "googleusercontent") {
		t.Fatal(b)
	}
	endpoint := h.Origin + "/hub/avatar/" + profile.Avatar
	photo, headers := call(t, owner, endpoint, "", 200)
	cfg, err := jpeg.DecodeConfig(strings.NewReader(photo))
	if err != nil || cfg.Width != 128 || headers.Get("Cache-Control") != "no-store" || headers.Get("Content-Type") != "image/jpeg" {
		t.Fatal("invalid private photo")
	}
	call(t, browser(), endpoint, "", 401)
	call(t, login(t, h, "second@example.com"), endpoint, "", 404)
	call(t, login(t, h, "a@example.com"), endpoint, "", 200)
	signIn("renamed", "/")
	b, _ = call(t, owner, h.Origin+"/hub/me", "", 200)
	if !strings.Contains(b, `"name":"Alice 2"`) || !strings.Contains(b, `"avatar":""`) {
		t.Fatal(b)
	}
	call(t, owner, endpoint, "", 404)
}
