package ai_test

import (
	"context"
	"errors"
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
	for _, in := range []string{"http://box:11434/v1/", "http://box:11434/v1/chat/completions"} {
		s := newService(t)
		if err := s.Save(ctx, ai.KindText, ai.Model{BaseURL: in, ModelID: "m"}, nil); err != nil {
			t.Fatalf("%s: %v", in, err)
		}
		got, err := s.Get(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if got.Text.BaseURL != "http://box:11434/v1" {
			t.Errorf("%s stored as %q", in, got.Text.BaseURL)
		}
	}
}

func TestSaveRefusesBadBaseURL(t *testing.T) {
	s := newService(t)
	for _, in := range []string{"", "box:11434", "ftp://box/v1", "http://", "not a url"} {
		err := s.Save(context.Background(), ai.KindImage, ai.Model{BaseURL: in, ModelID: "m"}, nil)
		if !errors.Is(err, ai.ErrInvalidBaseURL) {
			t.Errorf("%q: %v, want ErrInvalidBaseURL", in, err)
		}
	}
}

func TestSaveKey(t *testing.T) {
	ctx := context.Background()
	s := newService(t)
	m := ai.Model{BaseURL: "https://api.example/v1", ModelID: "m"}
	empty := ""
	k1 := "k1"
	for _, c := range []struct {
		key  *string
		want string
	}{{&k1, "k1"}, {nil, "k1"}, {&empty, ""}} {
		if err := s.Save(ctx, ai.KindImage, m, c.key); err != nil {
			t.Fatal(err)
		}
		got, _ := s.Get(ctx)
		if got.Image.Key != c.want {
			t.Errorf("key = %q, want %q", got.Image.Key, c.want)
		}
	}
}

func TestClear(t *testing.T) {
	ctx := context.Background()
	s := newService(t)
	k := "k"
	_ = s.Save(ctx, ai.KindText, ai.Model{Name: "a", BaseURL: "http://a/v1", ModelID: "m"}, &k)
	_ = s.Save(ctx, ai.KindImage, ai.Model{Name: "b", BaseURL: "http://b/v1", ModelID: "m"}, &k)
	if err := s.Clear(ctx, ai.KindText); err != nil {
		t.Fatal(err)
	}
	got, _ := s.Get(ctx)
	if got.Text != (ai.Model{}) || got.Image.Name != "b" {
		t.Fatalf("got %+v", got)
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
	if got.Text == nil || got.Text.Name != "qwen-vl" || got.Image == nil || got.Image.Name != "qwen-vl" {
		t.Fatalf("%+v", got)
	}
	s = ai.Settings{Text: ai.Model{Name: "Qwen lokal", BaseURL: "http://t/v1", ModelID: "q"}}
	if got := s.Available(); got.Text == nil || got.Text.Name != "Qwen lokal" || got.Image != nil {
		t.Fatalf("%+v", got)
	}
	if got := (ai.Settings{}).Available(); got.Text != nil || got.Image != nil {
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
		"http://169.254.1.1/v1":                                   true,
		"http://100.128.0.1/v1":                                   false,
		"http://8.8.8.8/v1":                                       false,
	} {
		got := ai.Settings{Image: ai.Model{BaseURL: url, ModelID: "m"}}.Available()
		if got.Image == nil || got.Image.Local != want {
			t.Errorf("%s: local = %+v, want %v", url, got.Image, want)
		}
	}
}
