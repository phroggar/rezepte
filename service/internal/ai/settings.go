// Package ai holds the owner's AI configuration: two OpenAI-compatible
// models, one for text and one for photos.
package ai

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/recipe"
)

// ErrInvalidBaseURL means a base URL is not an http or https address.
var ErrInvalidBaseURL = errors.New("the base URL must start with http:// or https://")

// ErrKeyRequired means a kept key was asked for while the base URL changed:
// the stored key never goes to another address.
var ErrKeyRequired = errors.New("enter the key for a different address, or remove it")

// ErrWebSearch means a model id that turns on the provider's web search
// (OpenRouter's ":online"): a page sent to the model could then steer it
// to fetch what the page names.
var ErrWebSearch = errors.New("pick a model without the provider's web search")

// checkModelID refuses a model id with the provider's web search.
func checkModelID(id string) error {
	if strings.HasSuffix(strings.ToLower(strings.TrimSpace(id)), ":online") {
		return ErrWebSearch
	}
	return nil
}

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
	// Scans is how many scans may run at once on this model across the
	// instance; 0 follows the address (ScansAtOnce).
	Scans int
}

// key names m's provider and model in the Client's per-model maps.
func (m Model) key() string { return m.BaseURL + "\x00" + m.ModelID }

// ScansAtOnce is the model's limit: the owner's, or one on the owner's own
// network, where a small machine serves one scan at a time, and three in
// the cloud.
func (m Model) ScansAtOnce() int {
	if m.Scans > 0 {
		return m.Scans
	}
	if isLocal(m.BaseURL) {
		return 1
	}
	return 3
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
	Local bool   `json:"local" doc:"True when the model runs on the owner's own network: its address, or the one its name resolves to, is loopback or private; a name that does not resolve counts when it has no dot or a home suffix such as .local"`
}

// AIAvailability is which scan modes work, by the model each would use.
type AIAvailability struct { //nolint:revive // the prefix is the API schema name
	Text  recipe.OrNull[AIModelName] `json:"text" doc:"The model text mode would use; null when none is set up"`
	Image recipe.OrNull[AIModelName] `json:"image" doc:"The photo model; null when none is set up"`
}

// For returns the model a mode uses: photo needs the image model, text
// prefers the text model and falls back to the image model.
func (s Settings) For(mode Mode) (Model, bool) {
	if m := s.Of(s.kindFor(mode)); m.Set() {
		return m, true
	}
	return Model{}, false
}

// kindFor is the model a scan in mode goes to: the text model for text
// while one is set, the image model otherwise.
func (s Settings) kindFor(mode Mode) Kind {
	if mode == ModeText && s.Text.Set() {
		return KindText
	}
	return KindImage
}

// Named is the model as members see it: its name, else its ID.
func (m Model) Named() AIModelName {
	return AIModelName{Name: cmp.Or(m.Name, m.ModelID), Local: isLocal(m.BaseURL)}
}

// Available is the settings as members may see them.
func (s Settings) Available() AIAvailability {
	var a AIAvailability
	if m, ok := s.For(ModeText); ok {
		n := m.Named()
		a.Text.V = &n
	}
	if s.Image.Set() {
		n := s.Image.Named()
		a.Image.V = &n
	}
	return a
}

// isLocal reports whether the base URL points at the owner's own network:
// an address, or a name resolving only to addresses, that are loopback,
// private (ULA included) or CGNAT and that the client does not refuse
// (refusedAddr). A name that does not resolve falls back to its shape: no
// dot, or a home suffix such as .local. A name's answer is kept until
// resolveLocal asks again, at a save, a test and a scan's start, so no
// settings read waits for DNS twice.
func isLocal(base string) bool {
	h := hostOf(base)
	if ip, err := netip.ParseAddr(h); err == nil {
		return localAddr(ip)
	}
	if v, ok := localNames.Load(h); ok {
		return v.(bool)
	}
	return resolveHost(h)
}

// resolveLocal resolves the base URL's host anew for isLocal.
func resolveLocal(base string) { resolveHost(hostOf(base)) }

// hostOf is the base URL's host, lower case without a trailing dot; empty
// when the URL does not parse.
func hostOf(base string) string {
	u, err := url.Parse(base)
	if err != nil {
		return ""
	}
	return strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
}

// localNames holds each host name's last answer of resolveHost.
var localNames sync.Map

// lookupIP resolves a host name; tests replace it.
var lookupIP = func(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

func resolveHost(h string) bool {
	if _, err := netip.ParseAddr(h); err == nil || h == "" {
		return false // an address needs no resolving
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	ips, err := lookupIP(ctx, h)
	local := err == nil && len(ips) > 0
	for _, ip := range ips {
		local = local && localAddr(ip)
	}
	if err != nil || len(ips) == 0 {
		local = localShape(h)
	}
	localNames.Store(h, local)
	return local
}

func localAddr(ip netip.Addr) bool {
	ip = ip.Unmap()
	return !refusedAddr(ip) && (ip.IsLoopback() || ip.IsPrivate() || cgnat.Contains(ip))
}

// localShape is isLocal for a name that does not resolve.
func localShape(h string) bool {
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
type SettingsService struct {
	q       *sqlc.Queries
	changed func()
}

// OnChange sets fn to be called after every saved or removed model.
func (s *SettingsService) OnChange(fn func()) { s.changed = fn }

func (s *SettingsService) stir() {
	if s.changed != nil {
		s.changed()
	}
}

// NewSettings reads and writes the models through q.
func NewSettings(q *sqlc.Queries) *SettingsService { return &SettingsService{q: q} }

// Get reads both models, keys included.
func (s *SettingsService) Get(ctx context.Context) (Settings, error) {
	r, err := s.q.GetAISettings(ctx)
	if err != nil {
		return Settings{}, fmt.Errorf("read ai settings: %w", err)
	}
	return Settings{
		Text:  Model{Name: r.AiTextName, BaseURL: r.AiTextBaseUrl, Key: r.AiTextKey, ModelID: r.AiTextModel, Scans: int(r.AiTextScans)},
		Image: Model{Name: r.AiImageName, BaseURL: r.AiImageBaseUrl, Key: r.AiImageKey, ModelID: r.AiImageModel, Scans: int(r.AiImageScans)},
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

// Save stores m as kind. A nil key keeps the stored one, "" clears it; with
// keyFrom set, a nil key takes keyFrom's stored key instead, so one
// connection serves both models without the key ever reaching the browser.
// A stored key goes only to the address it was saved for.
func (s *SettingsService) Save(ctx context.Context, kind Kind, m Model, key *string, keyFrom Kind) error {
	if err := checkModelID(m.ModelID); err != nil {
		return fmt.Errorf("save %s model: %w", kind, err)
	}
	base, err := NormalizeBaseURL(m.BaseURL)
	if err != nil {
		return fmt.Errorf("save %s model: %w", kind, err)
	}
	m.BaseURL = base
	resolveLocal(base)
	if key != nil {
		m.Key = *key
	} else {
		stored, ok, err := s.storedKey(ctx, kind, keyFrom, base)
		if err != nil {
			return fmt.Errorf("save %s model: %w", kind, err)
		}
		if !ok {
			return fmt.Errorf("save %s model: %w", kind, ErrKeyRequired)
		}
		m.Key = stored
	}
	if kind == KindText {
		err = s.q.UpdateAITextModel(ctx, sqlc.UpdateAITextModelParams{AiTextName: m.Name, AiTextBaseUrl: m.BaseURL, AiTextKey: m.Key, AiTextModel: m.ModelID, AiTextScans: int64(m.Scans)})
	} else {
		err = s.q.UpdateAIImageModel(ctx, sqlc.UpdateAIImageModelParams{AiImageName: m.Name, AiImageBaseUrl: m.BaseURL, AiImageKey: m.Key, AiImageModel: m.ModelID, AiImageScans: int64(m.Scans)})
	}
	if err != nil {
		return fmt.Errorf("save %s model: %w", kind, err)
	}
	s.stir()
	return nil
}

// storedKey is the key stored for kind, or for keyFrom when set, and
// whether it may go to base: a stored key goes only to the address it was
// saved for. Save refuses otherwise, RunTest goes without.
func (s *SettingsService) storedKey(ctx context.Context, kind, keyFrom Kind, base string) (key string, ok bool, err error) {
	cur, err := s.Get(ctx)
	if err != nil {
		return "", false, err
	}
	m := cur.Of(cmp.Or(keyFrom, kind))
	return m.Key, m.Key == "" || m.BaseURL == base, nil
}

// Limits is the Jobs limit from the settings, read on each call so a saved
// change counts from the next start: a model allows its ScansAtOnce on the
// whole instance and to each member alike, a text scan without a text
// model counting on the image model. Without a model, or when the
// settings cannot be read, DefaultLimits holds.
func (s *SettingsService) Limits(ctx context.Context) Limits {
	return func(mode Mode) (model Kind, n int) {
		cur, err := s.Get(ctx)
		if err != nil {
			return DefaultLimits(mode)
		}
		model = cur.kindFor(mode)
		m := cur.Of(model)
		if !m.Set() {
			return DefaultLimits(mode)
		}
		return model, m.ScansAtOnce()
	}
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
	s.stir()
	return nil
}
