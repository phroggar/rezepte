// Package sse opens a Server-Sent Events response.
package sse

import (
	"io"
	"net/http"
)

// Open answers 200 with the event-stream headers and flushes them, so the
// client sees the stream open before the first event. send writes one
// message and flushes it; it returns false once the client is gone.
func Open(w http.ResponseWriter) (send func(msg string) bool) {
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache")
	h.Set("X-Accel-Buffering", "no") // nginx: do not buffer the stream
	w.WriteHeader(http.StatusOK)
	rc := http.NewResponseController(w)
	_ = rc.Flush() // a client already gone fails the first send
	return func(msg string) bool {
		if _, err := io.WriteString(w, msg); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
}
