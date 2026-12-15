package main

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type backend func(*http.Request) (*http.Response, error)

func (b backend) RoundTrip(r *http.Request) (*http.Response, error) { return b(r) }

func TestLanding(t *testing.T) {
	page := "Open Executor locally authenticated:!1 " + tag
	old := upstream
	defer func() { upstream = old }()
	for _, tc := range []struct {
		name, path, method, header, build, body string
		want                                    int
	}{
		{"landing", "/?mobile=2132", "GET", "", version, page, 200},
		{"unknown-build", "/", "GET", "", "future", page, 502},
		{"authenticated", "/", "GET", "", version, strings.Replace(page, "!1", "!0", 1), 502},
		{"cookie", "/", "GET", "Cookie", version, page, 502},
		{"authorization", "/", "GET", "Authorization", version, page, 502},
		{"duplicate", "/", "GET", "", version, page + tag, 502},
		{"unrecognized", "/", "GET", "", version, "generic", 502},
		{"post", "/", "POST", "", version, page, 502},
		{"api", "/auth/exchange", "GET", "", version, page, 502},
		{"oversize", "/", "GET", "", version, page + strings.Repeat("x", 262145), 502},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream.Transport = backend(func(q *http.Request) (*http.Response, error) {
				if tc.header != "" || tc.method != "GET" || tc.path == "/auth/exchange" {
					t.Fatal("unexpected upstream request")
				}
				if q.URL.String() != "http://127.0.0.1:4312/" || len(q.Header) > 0 {
					t.Fatal("forwarded request details")
				}
				return &http.Response{StatusCode: 200, Header: http.Header{"Executor-Build": {tc.build}, "Cache-Control": {"private, no-store"}}, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})
			w := httptest.NewRecorder()
			r := httptest.NewRequest(tc.method, tc.path, nil)
			if tc.header != "" {
				r.Header.Set(tc.header, "fixture")
			}
			landing(w, r)
			if w.Code != tc.want {
				t.Fatalf("got %d", w.Code)
			}
			if tc.want == 200 && (!bytes.Contains(w.Body.Bytes(), []byte(fallback)) || w.Header().Get("Cache-Control") != "private, no-store") {
				t.Fatal("missing patch or cache policy")
			}
		})
	}
}
