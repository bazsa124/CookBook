package api

import (
	"embed"
	"net/http"
)

// The browser view of the recipe list (/recipes): a static page that calls /api with the same
// token as the app. The page itself holds no data, so it is served without the token.
//
//go:embed web
var webFS embed.FS

func serveWeb(name, contentType string) http.HandlerFunc {
	body, err := webFS.ReadFile("web/" + name)
	if err != nil {
		panic(err)
	}
	return func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Type", contentType)
		h.Set("Cache-Control", "no-cache")
		// Scripts only from this server; photos and PDFs come in as blob: URLs (fetched with the token).
		h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		w.Write(body)
	}
}
