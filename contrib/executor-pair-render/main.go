package main

import (
	"bytes"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"time"
)

const version = "2.0.0-beta.90"
const tag = `<link rel="stylesheet" href="/assets/globals-BmiGVjPC.css" data-precedence="default"/>`
const fallback = `<style id="pair-fallback">body{font:16px system-ui;margin:0;color:#202124;background:#fff}.connect-form{max-width:360px;margin:12vh auto;padding:20px}svg{max-width:48px;max-height:48px}</style><link rel="stylesheet" media="print" onload="this.media='all';document.getElementById('pair-fallback')?.remove()"  href="/assets/globals-BmiGVjPC.css" data-precedence="default"/>`

func render(build string, b []byte) []byte {
	if build != version || bytes.Count(b, []byte(tag)) != 1 || !bytes.Contains(b, []byte("authenticated:!1")) || !bytes.Contains(b, []byte("Open Executor locally")) {
		return b
	}
	return bytes.Replace(b, []byte(tag), []byte(fallback), 1)
}

var upstream = http.Client{
	Timeout:       4 * time.Second,
	Transport:     &http.Transport{DisableCompression: true, MaxConnsPerHost: 16, IdleConnTimeout: 30 * time.Second},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func landing(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" || r.URL.Path != "/" || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
		w.WriteHeader(502)
		return
	}
	// Never forward incoming headers, user data or query parameters.
	req, _ := http.NewRequestWithContext(r.Context(), "GET", "http://127.0.0.1:4312/", nil)
	res, err := upstream.Do(req)
	if err != nil {
		w.WriteHeader(502)
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("Set-Cookie") != "" || res.Header.Get("Executor-Build") != version {
		w.WriteHeader(502)
		return
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 262145))
	if err != nil || len(b) > 262144 {
		w.WriteHeader(502)
		return
	}
	out := render(res.Header.Get("Executor-Build"), b)
	if bytes.Equal(out, b) {
		w.WriteHeader(502)
		return
	}
	for k, vs := range res.Header {
		switch k {
		case "Content-Length", "Connection", "Transfer-Encoding", "Etag", "Date":
			continue
		}
		for _, v := range vs {
			w.Header().Add(k, v)
		}
	}
	w.Write(out)
}
func main() {
	if os.Getenv("LISTEN_FDS") != "1" {
		log.Fatal("expected one systemd socket")
	}
	f := os.NewFile(3, "http.sock")
	l, err := net.FileListener(f)
	f.Close()
	if err != nil {
		log.Fatal(err)
	}
	s := http.Server{Handler: http.HandlerFunc(landing), ReadHeaderTimeout: 3 * time.Second, WriteTimeout: 6 * time.Second, IdleTimeout: 30 * time.Second}
	log.Fatal(s.Serve(l))
}
