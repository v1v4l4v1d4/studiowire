package main

import (
	"crypto/tls"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/v1v4l4v1d4/studiowire/internal/console"
	"github.com/v1v4l4v1d4/studiowire/internal/hub"
)

func tunnelOrigin(addr, origin string) bool {
	host, _, err := net.SplitHostPort(addr)
	return err == nil && net.ParseIP(host).IsLoopback() && strings.HasPrefix(origin, "https://")
}

// Only the local tunnel connector supplies the visitor scheme. Build redirects
// with the configured public origin, never the client-provided Host.
func tunnelHandler(origin string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Forwarded-Proto") == "http" {
			w.Header().Set("Cache-Control", "no-store")
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				http.Error(w, "HTTPS required", http.StatusForbidden)
				return
			}
			http.Redirect(w, r, origin+r.URL.RequestURI(), http.StatusPermanentRedirect)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func main() {
	origin := flag.String("origin", "http://127.0.0.1:12345", "Public HTTPS origin")
	addr := flag.String("listen", "127.0.0.1:12345", "Listen address")
	db := flag.String("db", "hub.db", "SQLite database")
	cert := flag.String("cert", "", "TLS certificate chain")
	key := flag.String("key", "", "TLS private key")
	google := flag.String("google", "", "Google OAuth JSON")
	signup := flag.Bool("google-signup", false, "Allow new verified Google accounts to sign up")
	tunnel := flag.Bool("behind-tunnel", false, "Serve HTTP on loopback behind a public HTTPS tunnel")
	apk := flag.String("apk", "", "Android installer path")
	flag.Parse()
	h, e := hub.Open(*db, *origin)
	if e != nil {
		log.Fatal(e)
	}
	defer h.DB.Close()
	if flag.NArg() != 0 {
		email := flag.Arg(1)
		switch flag.Arg(0) {
		case "allow":
			if e = h.Allow(email); e != nil {
				log.Fatal(e)
			}
		case "login", "node":
			token, e := h.Issue(email, flag.Arg(0))
			if e != nil {
				log.Fatal(e)
			}
			fmt.Println(token)
		default:
			log.Fatal("allow|login|node <email>")
		}
		return
	}
	if *google != "" {
		h.Google, e = hub.LoadGoogle(*google, *origin)
		if e != nil {
			log.Fatal(e)
		}
	}
	if *signup && h.Google == nil {
		log.Fatal("-google-signup requires -google")
	}
	h.GoogleSignup = *signup
	h.Assets = console.Assets()
	h.APK = *apk
	go func() {
		for {
			h.DB.Exec("DELETE FROM codes WHERE expires<=unixepoch()")
			if err := h.ExpireDevices(); err != nil {
				log.Printf("expire device requests: %v", err)
			}
			h.DB.Exec("DELETE FROM sessions WHERE expires<=unixepoch()")
			time.Sleep(time.Hour)
		}
	}()
	srv := &http.Server{Addr: *addr, Handler: h.Handler(), ReadHeaderTimeout: 8 * time.Second, ReadTimeout: 60 * time.Second, WriteTimeout: 110 * time.Second, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 32768, TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12}}
	if *cert != "" || *key != "" {
		log.Fatal(srv.ListenAndServeTLS(*cert, *key))
	}
	if *tunnel {
		if !tunnelOrigin(*addr, *origin) {
			log.Fatal("-behind-tunnel requires a loopback listen IP and public HTTPS origin")
		}
		srv.Handler = tunnelHandler(*origin, srv.Handler)
	} else if os.Getenv("SW_INSECURE_LOCAL_TEST") != "1" {
		log.Fatal("provide -cert and -key")
	}
	log.Fatal(srv.ListenAndServe())
}
