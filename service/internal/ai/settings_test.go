package ai_test

import (
	"context"
	"errors"
	"net/netip"
	"testing"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
)

func newService(t *testing.T) *ai.SettingsService {
	t.Helper()
	return ai.NewSettings(sqlc.New(dbtest.Open(t)))
}

func TestSaveTrimsBaseURL(t *testing.T) {
	ctx := context.Background()
	for _, in := range []string{"http://ollama:11434/v1/", "http://ollama:11434/v1/chat/completions"} {
		s := newService(t)
		if err := s.Save(ctx, ai.KindText, ai.Model{BaseURL: in, ModelID: "m"}, nil, ""); err != nil {
			t.Fatalf("%s: %v", in, err)
		}
		got, err := s.Get(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if got.Text.BaseURL != "http://ollama:11434/v1" {
			t.Errorf("%s stored as %q", in, got.Text.BaseURL)
		}
	}
}

func TestSaveRefusesBadBaseURL(t *testing.T) {
	s := newService(t)
	for _, in := range []string{"", "ollama:11434", "ftp://box/v1", "http://", "not a url"} {
		err := s.Save(context.Background(), ai.KindImage, ai.Model{BaseURL: in, ModelID: "m"}, nil, "")
		if !errors.Is(err, ai.ErrInvalidBaseURL) {
			t.Errorf("%q: %v, want ErrInvalidBaseURL", in, err)
		}
	}
}

func TestForRules(t *testing.T) {
	text := ai.Model{Name: "t", BaseURL: "http://t/v1", ModelID: "tm"}
	image := ai.Model{Name: "i", BaseURL: "http://i/v1", ModelID: "im"}
	for _, c := range []struct {
		name         string
		s            ai.Settings
		text, photo  ai.Model
		hasT, hasPho bool
	}{
		{"only text", ai.Settings{Text: text}, text, ai.Model{}, true, false},
		{"only image", ai.Settings{Image: image}, image, image, true, true},
		{"both", ai.Settings{Text: text, Image: image}, text, image, true, true},
		{"none", ai.Settings{}, ai.Model{}, ai.Model{}, false, false},
	} {
		m, ok := c.s.For(ai.ModeText)
		if m != c.text || ok != c.hasT {
			t.Errorf("%s: text mode = %+v %v", c.name, m, ok)
		}
		m, ok = c.s.For(ai.ModePhoto)
		if m != c.photo || ok != c.hasPho {
			t.Errorf("%s: photo mode = %+v %v", c.name, m, ok)
		}
	}
}

func TestAvailableNamesFallBackToModelID(t *testing.T) {
	s := ai.Settings{Image: ai.Model{BaseURL: "http://i/v1", ModelID: "qwen-vl"}}
	got := s.Available()
	if got.Text.V == nil || got.Text.V.Name != "qwen-vl" || got.Image.V == nil || got.Image.V.Name != "qwen-vl" {
		t.Fatalf("%+v", got)
	}
	s = ai.Settings{Text: ai.Model{Name: "Qwen lokal", BaseURL: "http://t/v1", ModelID: "q"}}
	if got := s.Available(); got.Text.V == nil || got.Text.V.Name != "Qwen lokal" || got.Image.V != nil {
		t.Fatalf("%+v", got)
	}
	if got := (ai.Settings{}).Available(); got.Text.V != nil || got.Image.V != nil {
		t.Fatalf("%+v", got)
	}
}

func TestAvailableMarksLocalModels(t *testing.T) {
	for url, want := range map[string]bool{
		"http://10.20.30.40:11434/v1":                             true,
		"http://localhost:11434/v1":                               true,
		"http://127.0.0.1:11434/v1":                               true,
		"http://[fd00::1]:11434/v1":                               true,
		"http://ollama:11434/v1":                                  true,
		"http://box.local/v1":                                     true,
		"https://api.openai.com/v1":                               false,
		"https://generativelanguage.googleapis.com/v1beta/openai": false,
		"http://[::1]:11434/v1":                                   true,
		"http://box.local./v1":                                    true,
		"http://ollama./v1":                                       true,
		"http://100.101.102.103:11434/v1":                         true,
		"http://[::ffff:10.0.0.1]/v1":                             true,
		"http://nas.lan/v1":                                       true,
		"http://ai.home.arpa/v1":                                  true,
		"http://169.254.1.1/v1":                                   false, // refused by the client
		"http://[fe80::1]/v1":                                     false,
		"http://[fd00:ec2::254]/v1":                               false,
		"http://100.128.0.1/v1":                                   false,
		"http://8.8.8.8/v1":                                       false,
	} {
		got := ai.Settings{Image: ai.Model{BaseURL: url, ModelID: "m"}}.Available()
		if got.Image.V == nil || got.Image.V.Local != want {
			t.Errorf("%s: local = %+v, want %v", url, got.Image.V, want)
		}
	}
}

func TestScansAtOnceFollowTheAddressUntilSet(t *testing.T) {
	ctx := context.Background()
	s := newService(t)
	for _, c := range []struct {
		base  string
		scans int
		want  int
	}{
		{"http://ollama:11434/v1", 0, 1},
		{"https://api.anthropic.com/v1", 0, 3},
		{"http://ollama:11434/v1", 2, 2},
		{"https://api.anthropic.com/v1", 5, 5},
	} {
		if err := s.Save(ctx, ai.KindImage, ai.Model{BaseURL: c.base, ModelID: "m", Scans: c.scans}, nil, ""); err != nil {
			t.Fatal(err)
		}
		got, err := s.Get(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if got.Image.Scans != c.scans || got.Image.ScansAtOnce() != c.want {
			t.Errorf("%s with %d: stored %d, at once %d, want %d", c.base, c.scans, got.Image.Scans, got.Image.ScansAtOnce(), c.want)
		}
	}
	if err := s.Clear(ctx, ai.KindImage); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Get(ctx); got.Image.Scans != 0 {
		t.Errorf("cleared model keeps %d scans", got.Image.Scans)
	}
}

// A name is local by what it resolves to; its shape decides only when it
// does not resolve.
func TestLocalFollowsTheResolvedAddress(t *testing.T) {
	defer ai.SetLookup(map[string][]netip.Addr{
		"ollama.example.org": {netip.MustParseAddr("192.168.1.5")},
		"ts.example.org":     {netip.MustParseAddr("100.64.1.2"), netip.MustParseAddr("fd7a:115c::1")},
		"mixed.example.org":  {netip.MustParseAddr("10.0.0.1"), netip.MustParseAddr("8.8.8.8")},
		"public":             {netip.MustParseAddr("8.8.8.8")},
		"meta.example.org":   {netip.MustParseAddr("169.254.169.254")},
	})()
	for url, want := range map[string]bool{
		"http://ollama.example.org/v1": true,
		"http://ts.example.org/v1":     true,
		"http://mixed.example.org/v1":  false,
		"http://public/v1":             false, // no dot, but a public address
		"http://meta.example.org/v1":   false,
		"http://nas.lan/v1":            true, // does not resolve: its suffix
		"https://api.openai.com/v1":    false,
	} {
		got := ai.Settings{Image: ai.Model{BaseURL: url, ModelID: "m"}}.Available()
		if got.Image.V == nil || got.Image.V.Local != want {
			t.Errorf("%s: local = %+v, want %v", url, got.Image.V, want)
		}
	}
}
