// Package httpserver wires the HTTP API, static assets and server lifecycle.
package httpserver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/config"
	"github.com/s-frei/rezepte/service/internal/problem"
)

// Server owns the mux, the huma API and the http.Server lifecycle.
type Server struct {
	cfg    config.Config
	logger *slog.Logger
	mux    *http.ServeMux
	api    huma.API
	opts   Options
	onStop []func()
}

// Options configures a Server. Every field may be left zero.
type Options struct {
	// APIMiddleware is an API-wide huma middleware: it receives the server's
	// huma.API (for writing errors with huma.WriteErr) and returns the
	// middleware. New installs it before it returns, so it runs for every
	// operation registered afterwards - there is no window in which an
	// operation could be registered ahead of it.
	APIMiddleware func(api huma.API) func(huma.Context, func(huma.Context))
	// SecuritySchemes are the OpenAPI security schemes the operations refer
	// to; huma.DefaultConfig declares none, so without them the document
	// names schemes it never defines. They come from the auth package, which
	// owns the names.
	SecuritySchemes map[string]*huma.SecurityScheme
	// SpecGuard wraps the routes huma hangs straight off the mux for the
	// contract itself - the OpenAPI document, the JSON schemas and the docs
	// page. They are not operations, so APIMiddleware never runs for them;
	// auth.RequireAuthOrLogin guards them here (see
	// docs/memory/content/features/users-and-auth.mdx).
	SpecGuard func(http.Handler) http.Handler
	// LinkPreview gives a page its own link preview in the app shell - a
	// shared recipe's title and cover; without it every page carries the
	// app's own. See docs/memory/content/features/link-previews.mdx.
	LinkPreview PreviewFunc
	// ShellHeaders adjusts the app shell's response headers for the page a
	// request asks for - the public share page sends noindex and no-referrer.
	ShellHeaders ShellHeaderFunc
	// Version is the build version /healthz reports and the OpenAPI document
	// carries as info.version; empty means "dev", what a plain `go build`
	// produces.
	Version string
}

// errorLogger holds the logger the huma error hook below logs to. New stores
// its logger here; when multiple Servers exist, the last call to New wins
// for every server's errors, since the hook is a single package-level
// override of huma.NewErrorWithContext. This is fine in this process, which
// only ever runs one Server, and is acceptable in tests, which each build
// their own short-lived Server sequentially.
var errorLogger atomic.Pointer[slog.Logger]

// installErrorHookOnce guards the one-time capture of huma's original
// NewErrorWithContext and installation of the replacement below.
var installErrorHookOnce sync.Once

// installErrorHook overrides huma.NewErrorWithContext - the constructor huma
// calls both for handler errors and from huma.WriteErr - so that a plain
// error returned from a handler (mapped by huma to a 500) never leaks its
// message (which may contain internal details such as SQL driver errors) to
// the client. Status codes below 500 keep huma's normal behavior via the
// captured original constructor.
func installErrorHook() {
	installErrorHookOnce.Do(func() {
		original := huma.NewErrorWithContext
		huma.NewErrorWithContext = func(ctx huma.Context, status int, msg string, errs ...error) huma.StatusError {
			if status < http.StatusInternalServerError {
				return original(ctx, status, msg, errs...)
			}
			if logger := errorLogger.Load(); logger != nil {
				logger.Error("http: internal error",
					"operation", ctx.Operation().OperationID,
					"method", ctx.Method(),
					"path", ctx.URL().Path,
					"err", errors.Join(errs...))
			}
			return &problem.ErrorModel{
				Title:  http.StatusText(status),
				Status: status,
				Detail: "internal error",
			}
		}
	})
}

// New builds a server serving the API under /api/v1 and static assets from
// fsys. Options run after the huma API is created and before any operation
// can be registered on it; use Options.APIMiddleware to install API-wide
// middleware (such as auth.Middleware) with that guarantee.
func New(cfg config.Config, logger *slog.Logger, static fs.FS, opts Options) *Server {
	mux := http.NewServeMux()
	if opts.Version == "" {
		opts.Version = defaultVersion
	}
	s := &Server{cfg: cfg, logger: logger, mux: mux, api: newAPI(mux), opts: opts}

	installErrorHook()
	errorLogger.Store(logger)

	if opts.APIMiddleware != nil {
		s.api.UseMiddleware(opts.APIMiddleware(s.api))
	}
	if opts.SecuritySchemes != nil {
		components := s.api.OpenAPI().Components
		if components.SecuritySchemes == nil {
			components.SecuritySchemes = map[string]*huma.SecurityScheme{}
		}
		maps.Copy(components.SecuritySchemes, opts.SecuritySchemes)
	}
	// The API is versioned with the application: one number, bumped by the
	// release tag, never by hand. See docs/memory/content/architecture/api.mdx.
	s.api.OpenAPI().Info.Version = opts.Version

	// The version is public here by decision: it is the one place an operator
	// can read what a running instance is without shell access to it.
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok", "version": opts.Version})
	})
	// huma's own operations register more specific patterns (e.g.
	// "GET /api/v1/openapi.json") which take precedence over these catch-alls.
	mux.Handle("/api", notFound("no such API route"))
	mux.Handle("/api/", notFound("no such API route"))
	// Nothing is published under /.well-known/. An MCP client that gets a
	// 401 from /mcp looks there for OAuth metadata, and the SPA's index.html
	// with a 200 would read as a broken document rather than "none here".
	mux.Handle("/.well-known/", notFound("no such document"))
	mux.Handle("GET /manifest.webmanifest", ManifestHandler(static, cfg.Locale))
	mux.Handle("/", SPAHandler(static, cfg.SecureCookies, opts.LinkPreview, opts.ShellHeaders))
	return s
}

// notFound answers a route that must not fall through to the SPA with an
// RFC 9457 problem+json 404 instead of the stdlib's plain-text one.
func notFound(detail string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		WriteProblem(w, http.StatusNotFound, detail)
	})
}

// WriteProblem answers with an RFC 9457 problem+json body in the shape huma
// gives its own errors, for the responses written outside a huma operation.
func WriteProblem(w http.ResponseWriter, status int, detail string, errs ...error) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(problem.Model(status, detail, errs...))
}

// publicError is huma's ErrorModel under a type of its own. huma's schema
// link transformer recognizes a response body by its Go type, and a bare
// ErrorModel would get a "$schema" key and a Link header pointing at a
// schema route that needs a session.
type publicError struct{ problem.ErrorModel }

// PublicNotFound is the 404 of an operation anyone may call without a
// session: the problem+json body huma gives, minus the schema link a
// stranger could not follow.
func PublicNotFound(detail string) error { return PublicError(http.StatusNotFound, detail) }

// PublicError is PublicNotFound for any status, such as the 410 of an
// unsubscribe link that no longer works.
func PublicError(status int, detail string, errs ...error) error {
	return &publicError{*problem.Model(status, detail, errs...)}
}

// API exposes the huma API so feature packages can register operations.
func (s *Server) API() huma.API { return s.api }

// Handler returns the root handler with Origin check, request logging,
// nosniff and the configured frame-ancestors policy on every response.
func (s *Server) Handler() http.Handler {
	return s.logRequests(noSniff(frameAncestors(s.cfg.FrameAncestors, checkOrigin(s.guardSpec(s.mux)))))
}

// frameAncestors sends Content-Security-Policy: frame-ancestors with sources
// on every response, so only those pages may frame Rezepte. Empty sources
// send nothing: framing stays open by default, since a Home Assistant panel
// on the same site embeds Rezepte signed in. No X-Frame-Options: it knows no
// list of origins, and browsers ignore it beside frame-ancestors anyway.
func frameAncestors(sources string, next http.Handler) http.Handler {
	if sources == "" {
		return next
	}
	policy := "frame-ancestors " + sources
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", policy)
		next.ServeHTTP(w, r)
	})
}

// noSniff sets X-Content-Type-Options: nosniff on every response, so a
// browser takes each one for the type it declares: an uploaded file or an
// error body is never run as a script or rendered as a page it is not.
func noSniff(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}

// guardSpec routes the contract paths through the middleware Options.SpecGuard
// installed and lets everything else reach the mux untouched. With no guard
// configured the mux is returned as it is, so a Server built without the
// option behaves exactly as before.
func (s *Server) guardSpec(next http.Handler) http.Handler {
	if s.opts.SpecGuard == nil {
		return next
	}
	guarded := s.opts.SpecGuard(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isSpecRoute(r.URL.Path) {
			guarded.ServeHTTP(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// OnShutdown registers f to run when Run starts shutting down, such as
// ending long-lived streams so that shutdown need not wait them out.
func (s *Server) OnShutdown(f func()) { s.onStop = append(s.onStop, f) }

// Run serves until ctx is canceled, then shuts down gracefully, waiting at
// most wait for open requests. The caller owns the process's stop budget,
// so it decides how much of it the requests get.
func (s *Server) Run(ctx context.Context, wait time.Duration) error {
	srv := &http.Server{
		Addr:              s.cfg.Addr,
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	for _, f := range s.onStop {
		srv.RegisterOnShutdown(f)
	}
	errc := make(chan error, 1)
	go func() {
		s.logger.Info("http: listening", "addr", s.cfg.Addr, "url", s.cfg.OpenURL())
		errc <- srv.ListenAndServe()
	}()
	select {
	case err := <-errc:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("listen on %s: %w", s.cfg.Addr, err)
	case <-ctx.Done():
		s.logger.Info("http: shutting down")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), wait)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			return fmt.Errorf("shutdown: %w", err)
		}
		return nil
	}
}

func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)

		level := slog.LevelDebug
		switch {
		case rec.status >= http.StatusInternalServerError:
			level = slog.LevelError
		case rec.status >= http.StatusBadRequest:
			level = slog.LevelWarn
		}
		s.logger.Log(r.Context(), level, "http: request",
			"method", r.Method, "path", r.URL.Path,
			"status", rec.status, "duration", time.Since(start))
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

// Unwrap exposes the underlying writer so http.ResponseController can reach
// Flush, Hijack and deadline support through the logging middleware.
func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }
