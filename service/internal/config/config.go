// Package config loads the service configuration from environment variables.
package config

import (
	"cmp"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/s-frei/rezepte/service/internal/mail"
	"github.com/s-frei/rezepte/service/internal/user"
)

// Config holds every runtime setting. All values come from REZEPTE_* variables.
type Config struct {
	Addr          string     // REZEPTE_ADDR, default ":8060"
	DataDir       string     // REZEPTE_DATA_DIR, default "./data"
	AdminUser     string     // REZEPTE_ADMIN_USER, default "admin"
	AdminPassword string     // REZEPTE_ADMIN_PASSWORD, no default
	LogLevel      slog.Level // REZEPTE_LOG_LEVEL, default "info"
	LogFormat     string     // REZEPTE_LOG_FORMAT, default "text"
	Locale        string     // REZEPTE_LOCALE, default "en"
	SecureCookies bool       // REZEPTE_SECURE_COOKIES, default false
	UpdateCheck   bool       // REZEPTE_UPDATE_CHECK, default true

	// FrameAncestors is the source list of a frame-ancestors policy sent
	// with every response, such as "'self'"; empty sends none, so any page
	// may frame Rezepte (a Home Assistant panel does).
	FrameAncestors string // REZEPTE_FRAME_ANCESTORS, optional, trimmed

	PDFTemplateDir string // REZEPTE_PDF_TEMPLATE_DIR, optional directory with recipe.typ and/or book.typ

	PublicURL        string // REZEPTE_PUBLIC_URL, no default; stored without a trailing slash
	OIDCIssuer       string // REZEPTE_OIDC_ISSUER
	OIDCClientID     string // REZEPTE_OIDC_CLIENT_ID
	OIDCClientSecret string // REZEPTE_OIDC_CLIENT_SECRET, optional
	OIDCName         string // REZEPTE_OIDC_NAME, default "single sign-on"

	OIDCCreateAccounts       bool // REZEPTE_OIDC_CREATE_ACCOUNTS, default false
	OIDCAllowUnverifiedEmail bool // REZEPTE_OIDC_ALLOW_UNVERIFIED_EMAIL, default false; needs create accounts

	// SMTP is the mail server the environment pins; its zero value means
	// the owner configures mail in the UI instead (see package mail).
	SMTP mail.Config
}

// Load reads the configuration from the process environment.
func Load() (Config, error) {
	return load(os.Getenv)
}

// LoadFrom reads the configuration from the given map instead of the process
// environment. Missing keys fall back to defaults. Intended for tests.
func LoadFrom(environment map[string]string) (Config, error) {
	return load(func(key string) string { return environment[key] })
}

// load reads every variable through getenv. A variable set to "" counts as
// unset and gets its default; values are used verbatim, never trimmed,
// except REZEPTE_FRAME_ANCESTORS, whose blank value means off.
func load(getenv func(string) string) (Config, error) {
	get := func(key, fallback string) string { return cmp.Or(getenv(key), fallback) }
	cfg := Config{
		Addr:          get("REZEPTE_ADDR", ":8060"),
		DataDir:       get("REZEPTE_DATA_DIR", "./data"),
		AdminUser:     get("REZEPTE_ADMIN_USER", "admin"),
		AdminPassword: getenv("REZEPTE_ADMIN_PASSWORD"),
		LogFormat:     get("REZEPTE_LOG_FORMAT", "text"),
		Locale:        get("REZEPTE_LOCALE", "en"),

		PDFTemplateDir:   getenv("REZEPTE_PDF_TEMPLATE_DIR"),
		PublicURL:        getenv("REZEPTE_PUBLIC_URL"),
		OIDCIssuer:       getenv("REZEPTE_OIDC_ISSUER"),
		OIDCClientID:     getenv("REZEPTE_OIDC_CLIENT_ID"),
		OIDCClientSecret: getenv("REZEPTE_OIDC_CLIENT_SECRET"),
		OIDCName:         get("REZEPTE_OIDC_NAME", "single sign-on"),

		FrameAncestors: strings.TrimSpace(getenv("REZEPTE_FRAME_ANCESTORS")),
	}
	// The messages keep the wording of the env library this replaced, which
	// names the Config field rather than the variable.
	// Each error is wrapped, and the one returned wraps all of them, so the
	// chain survives; errors.Join would separate them by newlines instead.
	var errs []any
	if err := cfg.LogLevel.UnmarshalText([]byte(get("REZEPTE_LOG_LEVEL", "info"))); err != nil {
		errs = append(errs, fmt.Errorf(`parse error on field "LogLevel" of type "slog.Level": %w`, err))
	}
	secure, err := strconv.ParseBool(get("REZEPTE_SECURE_COOKIES", "false"))
	if err != nil {
		errs = append(errs, fmt.Errorf(`parse error on field "SecureCookies" of type "bool": %w`, err))
	}
	cfg.SecureCookies = secure
	updateCheck, err := strconv.ParseBool(get("REZEPTE_UPDATE_CHECK", "true"))
	if err != nil {
		errs = append(errs, fmt.Errorf(`parse error on field "UpdateCheck" of type "bool": %w`, err))
	}
	cfg.UpdateCheck = updateCheck
	createAccounts, err := strconv.ParseBool(get("REZEPTE_OIDC_CREATE_ACCOUNTS", "false"))
	if err != nil {
		errs = append(errs, fmt.Errorf(`parse error on field "OIDCCreateAccounts" of type "bool": %w`, err))
	}
	cfg.OIDCCreateAccounts = createAccounts
	allowUnverified, err := strconv.ParseBool(get("REZEPTE_OIDC_ALLOW_UNVERIFIED_EMAIL", "false"))
	if err != nil {
		errs = append(errs, fmt.Errorf(`parse error on field "OIDCAllowUnverifiedEmail" of type "bool": %w`, err))
	}
	cfg.OIDCAllowUnverifiedEmail = allowUnverified
	if len(errs) > 0 {
		format := "parse environment: env: %w" + strings.Repeat("; %w", len(errs)-1)
		return Config{}, fmt.Errorf(format, errs...)
	}
	if cfg.LogFormat != "text" && cfg.LogFormat != "json" {
		return Config{}, fmt.Errorf("REZEPTE_LOG_FORMAT must be text or json, got %q", cfg.LogFormat)
	}
	if _, err := user.ParseLocale(cfg.Locale); err != nil {
		return Config{}, fmt.Errorf("REZEPTE_LOCALE must be one of %v, got %q", user.Locales, cfg.Locale)
	}
	// A bare keyword is a host of that name to the browser, which then
	// lets no page frame Rezepte, silently: the keywords take quotes.
	for src := range strings.FieldsSeq(cfg.FrameAncestors) {
		if k := strings.ToLower(src); k == "self" || k == "none" {
			return Config{}, fmt.Errorf("REZEPTE_FRAME_ANCESTORS: %q is a host name to the browser; write the keyword quoted, '%s'", src, k)
		}
	}
	if cfg.PDFTemplateDir != "" {
		if info, err := os.Stat(cfg.PDFTemplateDir); err != nil {
			return Config{}, fmt.Errorf("REZEPTE_PDF_TEMPLATE_DIR must be a directory: %w", err)
		} else if !info.IsDir() {
			return Config{}, fmt.Errorf("REZEPTE_PDF_TEMPLATE_DIR must be a directory: %s is a file", cfg.PDFTemplateDir)
		}
	}
	if cfg.PublicURL != "" {
		public, err := parsePublicURL(cfg.PublicURL)
		if err != nil {
			return Config{}, err
		}
		cfg.PublicURL = public
	}
	if (cfg.OIDCIssuer != "" || cfg.OIDCClientID != "") &&
		(cfg.OIDCIssuer == "" || cfg.OIDCClientID == "" || cfg.PublicURL == "") {
		return Config{}, fmt.Errorf("REZEPTE_OIDC_ISSUER, REZEPTE_OIDC_CLIENT_ID and REZEPTE_PUBLIC_URL must be set together")
	}
	if cfg.OIDCCreateAccounts && cfg.OIDCIssuer == "" {
		return Config{}, fmt.Errorf("REZEPTE_OIDC_CREATE_ACCOUNTS needs REZEPTE_OIDC_ISSUER")
	}
	if cfg.OIDCAllowUnverifiedEmail && !cfg.OIDCCreateAccounts {
		return Config{}, fmt.Errorf("REZEPTE_OIDC_ALLOW_UNVERIFIED_EMAIL needs REZEPTE_OIDC_CREATE_ACCOUNTS")
	}
	if host := getenv("REZEPTE_SMTP_HOST"); host != "" {
		port, err := strconv.Atoi(get("REZEPTE_SMTP_PORT", "587"))
		if err != nil {
			return Config{}, fmt.Errorf("REZEPTE_SMTP_PORT must be a number, got %q", getenv("REZEPTE_SMTP_PORT"))
		}
		security, err := mail.ParseSecurity(get("REZEPTE_SMTP_SECURITY", "starttls"))
		if err != nil {
			return Config{}, fmt.Errorf("REZEPTE_SMTP_SECURITY: %w", err)
		}
		cfg.SMTP = mail.Config{
			Host: host, Port: port, Security: security,
			Username: getenv("REZEPTE_SMTP_USERNAME"), Password: getenv("REZEPTE_SMTP_PASSWORD"),
			From: getenv("REZEPTE_SMTP_FROM"), FromName: get("REZEPTE_SMTP_FROM_NAME", "Rezepte"),
		}
		if err := cfg.SMTP.Validate(); err != nil {
			return Config{}, fmt.Errorf("REZEPTE_SMTP_*: %w", err)
		}
		if cfg.PublicURL == "" {
			return Config{}, fmt.Errorf("REZEPTE_SMTP_HOST needs REZEPTE_PUBLIC_URL: a mailed link must be absolute")
		}
	}
	return cfg, nil
}

// parsePublicURL accepts an http(s) origin, optionally with a trailing slash,
// and returns it without one. Rezepte is served from the root of its host, so
// a path would only produce a redirect URI nothing answers.
func parsePublicURL(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" ||
		(u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return "", fmt.Errorf("REZEPTE_PUBLIC_URL must be an http or https origin like https://rezepte.example.org, got %q", raw)
	}
	return strings.TrimSuffix(raw, "/"), nil
}

// CookiesWithoutSecure reports an https REZEPTE_PUBLIC_URL with
// REZEPTE_SECURE_COOKIES off: the session cookie then also travels over
// plain http, such as the redirect hop to https. It is worth a warning at
// start, not a Secure flag derived from the URL: an instance reached over
// https from outside may also be opened over plain http on the LAN, where a
// Secure cookie would be dropped and sign-in would fail without a word.
func (c Config) CookiesWithoutSecure() bool {
	return !c.SecureCookies && strings.HasPrefix(strings.ToLower(c.PublicURL), "https://")
}

// OpenURL is the address to open the instance at: REZEPTE_PUBLIC_URL when
// set, else REZEPTE_ADDR on this machine, an address naming every interface
// (":8060", "0.0.0.0:8060") shown as localhost.
func (c Config) OpenURL() string {
	if c.PublicURL != "" {
		return c.PublicURL
	}
	addr, err := LocalAddr(c.Addr, "localhost")
	if err != nil {
		return c.Addr
	}
	return "http://" + addr
}

// LocalAddr is addr, a REZEPTE_ADDR, with host in place of a host that names
// every interface ("", "0.0.0.0", "::").
func LocalAddr(addr, host string) (string, error) {
	h, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "", fmt.Errorf("parse %q: %w", addr, err)
	}
	switch h {
	case "", "0.0.0.0", "::":
		h = host
	}
	return net.JoinHostPort(h, port), nil
}
