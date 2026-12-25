package main

import (
	"crypto/tls"
	"flag"
	"fmt"
	"github.com/v1v4l4v1d4/studiowire/internal/console"
	"github.com/v1v4l4v1d4/studiowire/internal/hub"
	"log"
	"net/http"
	"os"
	"time"
)

func main() {
	origin := flag.String("origin", "http://127.0.0.1:12345", "Public HTTPS origin")
	addr := flag.String("listen", "127.0.0.1:12345", "Listen address")
	db := flag.String("db", "hub.db", "SQLite database")
	cert := flag.String("cert", "", "TLS certificate chain")
	key := flag.String("key", "", "TLS private key")
	google := flag.String("google", "", "Google OAuth JSON")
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
	h.Assets = console.Assets()
	h.APK = *apk
	go func() {
		for {
			h.DB.Exec("DELETE FROM codes WHERE expires<=unixepoch()")
			h.DB.Exec("DELETE FROM sessions WHERE expires<=unixepoch()")
			time.Sleep(time.Hour)
		}
	}()
	srv := &http.Server{Addr: *addr, Handler: h.Handler(), ReadHeaderTimeout: 8 * time.Second, ReadTimeout: 60 * time.Second, WriteTimeout: 110 * time.Second, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 32768, TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12}}
	if *cert != "" || *key != "" {
		log.Fatal(srv.ListenAndServeTLS(*cert, *key))
	}
	if os.Getenv("SW_INSECURE_LOCAL_TEST") != "1" {
		log.Fatal("provide -cert and -key")
	}
	log.Fatal(srv.ListenAndServe())
}
