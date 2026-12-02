// Package ai holds the owner's AI configuration: two OpenAI-compatible
// models, one for text and one for photos.
package ai

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"strings"

	"github.com/s-frei/rezepte/service/internal/db/sqlc"
)

// ErrInvalidBaseURL means a base URL is not an http or https address.
var ErrInvalidBaseURL = errors.New("the base URL must start with http:// or https://")

// ErrKeyRequired means a kept key was asked for while the base URL changed:
// the stored key never goes to another address.
var ErrKeyRequired = errors.New("enter the key for a different address, or remove it")

// Kind names one of the two configured models.
type Kind string

// The two models.
const (
	KindText  Kind = "text"
	KindImage Kind = "image"
)

// Mode is what a scan reads: photos or pasted text.
type Mode string

// The two scan modes.
const (
	ModePhoto Mode = "photo"
	ModeText  Mode = "text"
)

// Model is one configured endpoint. Key never leaves the service.
type Model struct {
	Name, BaseURL, Key, ModelID string
}

// Set reports whether the model is usable.
func (m Model) Set() bool { return m.BaseURL != "" && m.ModelID != "" }

// Settings is both models.
type Settings struct{ Text, Image Model }

// Of is the model stored for kind.
func (s Settings) Of(kind Kind) Model {
	if kind == KindText {
		return s.Text
	}
	return s.Image
}

// AIModelName is a model as members see it: its name only.
type AIModelName struct { //nolint:revive // the prefix is the API schema name, apart from Model
	Name  string `json:"name"`
	Local bool   `json:"local" doc:"True when the model runs on the owner's own network: a loopback or private address, a host without a dot, or a .local name"`
}

// AIAvailability is which scan modes work, by the model each would use.
type AIAvailability struct { //nolint:revive // the prefix is the API schema name
	Text  *AIModelName `json:"text" doc:"The model text mode would use; null when none is set up"`
	Image *AIModelName `json:"image" doc:"The photo model; null when none is set up"`
}

// For returns the model a mode uses: photo needs the image model, text
// prefers the text model and falls back to the image model.
func (s Settings) For(mode Mode) (Model, bool) {
	if mode == ModeText && s.Text.Set() {
		return s.Text, true
	}
	if s.Image.Set() {
		return s.Image, true
	}
	return Model{}, false
}

// Available is the settings as members may see them.
func (s Settings) Available() AIAvailability {
	var a AIAvailability
	name := func(m Model) *AIModelName {
		n := &AIModelName{Name: m.Name, Local: isLocal(m.BaseURL)}
		if n.Name == "" {
			n.Name = m.ModelID
		}
		return n
	}
	if m, ok := s.For(ModeText); ok {
		a.Text = name(m)
	}
	if s.Image.Set() {
		a.Image = name(s.Image)
	}
	return a
}

// isLocal reports whether the base URL points at the owner's own network.
func isLocal(base string) bool {
	u, err := url.Parse(base)
	if err != nil {
		return false
	}
	h := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if ip, err := netip.ParseAddr(h); err == nil {
		ip = ip.Unmap()
		return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || cgnat.Contains(ip)
	}
	if !strings.Contains(h, ".") {
		return true
	}
	for _, suffix := range []string{".local", ".lan", ".internal", ".home.arpa"} {
		if strings.HasSuffix(h, suffix) {
			return true
		}
	}
	return false
}

// cgnat is the shared address space Tailscale hands out.
var cgnat = netip.MustParsePrefix("100.64.0.0/10")

// SettingsService stores the models in the instance settings.
type SettingsService struct{ q *sqlc.Queries }

// NewSettings reads and writes the models through q.
func NewSettings(q *sqlc.Queries) *SettingsService { return &SettingsService{q: q} }

// Get reads both models, keys included.
func (s *SettingsService) Get(ctx context.Context) (Settings, error) {
	r, err := s.q.GetAISettings(ctx)
	if err != nil {
		return Settings{}, fmt.Errorf("read ai settings: %w", err)
	}
	return Settings{
		Text:  Model{Name: r.AiTextName, BaseURL: r.AiTextBaseUrl, Key: r.AiTextKey, ModelID: r.AiTextModel},
		Image: Model{Name: r.AiImageName, BaseURL: r.AiImageBaseUrl, Key: r.AiImageKey, ModelID: r.AiImageModel},
	}, nil
}

// NormalizeBaseURL checks the address and drops a trailing slash and a
// pasted /chat/completions from its path, so the client appends its own
// path (endpoint). A query, such as Azure's api-version, stays; a fragment
// never reaches a server and goes.
func NormalizeBaseURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", ErrInvalidBaseURL
	}
	u.Fragment, u.RawFragment = "", ""
	path := strings.TrimSuffix(strings.TrimRight(u.Path, "/"), "/chat/completions")
	u.Path, u.RawPath = strings.TrimRight(path, "/"), ""
	return u.String(), nil
}

// endpoint is base with path appended to its path, its query kept.
func endpoint(base, path string) string {
	u, err := url.Parse(base)
	if err != nil {
		return base + path // a stored base was normalized; the request reports it
	}
	u.Path, u.RawPath = strings.TrimRight(u.Path, "/")+path, ""
	return u.String()
}

// Save stores m as kind. A nil key keeps the stored one, "" clears it.
func (s *SettingsService) Save(ctx context.Context, kind Kind, m Model, key *string) error {
	base, err := NormalizeBaseURL(m.BaseURL)
	if err != nil {
		return err
	}
	m.BaseURL = base
	if key != nil {
		m.Key = *key
	} else {
		cur, err := s.Get(ctx)
		if err != nil {
			return err
		}
		stored := cur.Of(kind)
		if stored.Key != "" && stored.BaseURL != m.BaseURL {
			return fmt.Errorf("save %s model: %w", kind, ErrKeyRequired)
		}
		m.Key = stored.Key
	}
	if kind == KindText {
		err = s.q.UpdateAITextModel(ctx, sqlc.UpdateAITextModelParams{AiTextName: m.Name, AiTextBaseUrl: m.BaseURL, AiTextKey: m.Key, AiTextModel: m.ModelID})
	} else {
		err = s.q.UpdateAIImageModel(ctx, sqlc.UpdateAIImageModelParams{AiImageName: m.Name, AiImageBaseUrl: m.BaseURL, AiImageKey: m.Key, AiImageModel: m.ModelID})
	}
	if err != nil {
		return fmt.Errorf("save %s model: %w", kind, err)
	}
	return nil
}

// Clear resets one model.
func (s *SettingsService) Clear(ctx context.Context, kind Kind) error {
	var err error
	if kind == KindText {
		err = s.q.ClearAITextModel(ctx)
	} else {
		err = s.q.ClearAIImageModel(ctx)
	}
	if err != nil {
		return fmt.Errorf("clear %s model: %w", kind, err)
	}
	return nil
}
