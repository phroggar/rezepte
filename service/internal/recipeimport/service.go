package recipeimport

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/html/charset"

	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/sign"
)

const (
	pageLimit  = 5 << 20
	photoLimit = 10 << 20
	photoTTL   = 2 * time.Minute
)

// The messages of the first two are the reasons the API reports.
var (
	ErrNoRecipe       = errors.New("no-recipe")
	ErrNoRecipeInText = errors.New("no-recipe-in-text")
	ErrPhotoNotFound  = errors.New("photo not found")
)

// NoRecipeError is ErrNoRecipe for a page that was read: PageText is its
// visible text, for the member to import as text instead.
type NoRecipeError struct{ PageText string }

func (e *NoRecipeError) Error() string { return ErrNoRecipe.Error() }

// Unwrap makes errors.Is(err, ErrNoRecipe) hold.
func (e *NoRecipeError) Unwrap() error { return ErrNoRecipe }

// Result is a draft and what the service found around it.
type Result struct {
	Draft     Draft
	Duplicate *recipe.SourceMatch
}

// Service builds drafts.
type Service struct {
	recipes *recipe.Service
	fetch   *Fetcher
	photos  *sign.Signer
}

// NewService draws a fresh photo-signing key; tokens live two minutes, so
// one that does not survive a restart costs at most a photo.
func NewService(recipes *recipe.Service, version string, allow func(netip.Addr) bool) *Service {
	key := make([]byte, 32)
	_, _ = rand.Read(key) // crypto/rand.Read never fails on supported platforms
	return &Service{recipes: recipes, fetch: NewFetcher(version, allow), photos: sign.New(key, "rezepte draft photo")}
}

// FromURL fetches and reads a recipe page.
func (s *Service) FromURL(ctx context.Context, raw string) (Result, error) {
	got, err := s.fetch.Get(ctx, raw, "text/html,application/xhtml+xml", pageLimit)
	if err != nil {
		return Result{}, err
	}
	if ct := strings.ToLower(got.ContentType); ct != "" && !strings.Contains(ct, "html") {
		return Result{}, fmt.Errorf("%w: content type %q", ErrUnreachable, ct)
	}
	dec, err := charset.NewReader(bytes.NewReader(got.Body), got.ContentType) // "K\xe4se" in Latin-1 is "Käse"
	if err != nil {
		return Result{}, fmt.Errorf("%w: %w", ErrUnreachable, err)
	}
	body, err := io.ReadAll(dec)
	if err != nil {
		return Result{}, fmt.Errorf("%w: %w", ErrUnreachable, err)
	}
	page, ok := ReadPage(body, got.URL)
	if !ok {
		return Result{}, &NoRecipeError{PageText: PageText(body)}
	}
	r, err := s.build(ctx, page)
	if err != nil {
		return Result{}, err
	}
	r.Duplicate, err = s.recipes.FindBySource(ctx, []string{raw, got.URL.String(), page.SourceURL})
	return r, err
}

// FromText reads pasted text; a "Source:" link finds a duplicate as a
// page's link does. A fenced block that never closes marks the draft Cut:
// an AI answer that stopped early leaves a fragment as its last line.
func (s *Service) FromText(ctx context.Context, text string) (Result, error) {
	page, ok := ReadText(text)
	if !ok {
		return Result{}, ErrNoRecipeInText
	}
	return s.fromPage(ctx, page, text)
}

// FromAnswer is FromText for an AI's answer, without its link (unlinked).
// sent is the text the answer was written from, "" for none (a photo):
// Build marks the numbers it lacks (Page.Sent).
func (s *Service) FromAnswer(ctx context.Context, text, sent string) (Result, error) {
	page, ok := ReadText(text)
	if !ok {
		return Result{}, ErrNoRecipeInText
	}
	page.Sent = sent
	return s.fromPage(ctx, unlinked(page), text)
}

// unlinked is p without its source link: an AI's answer never brings one,
// since a page or a pasted text may plant a link the member would follow.
// The source's name stays.
func unlinked(p Page) Page {
	p.SourceURL = ""
	return p
}

func (s *Service) fromPage(ctx context.Context, page Page, text string) (Result, error) {
	r, err := s.build(ctx, page)
	r.Draft.Cut = OpenFence(text)
	if err != nil || page.SourceURL == "" {
		return r, err
	}
	r.Duplicate, err = s.recipes.FindBySource(ctx, []string{page.SourceURL})
	return r, err
}

func (s *Service) build(ctx context.Context, page Page) (Result, error) {
	known, err := s.Tags(ctx)
	if err != nil {
		return Result{}, err
	}
	return Result{Draft: Build(page, known)}, nil
}

// Tags names the collection's tags, which Build and Preview spell keywords by.
func (s *Service) Tags(ctx context.Context) ([]string, error) {
	counts, err := s.recipes.TagsFor(ctx, recipe.ListParams{})
	if err != nil {
		return nil, fmt.Errorf("load tags: %w", err)
	}
	known := make([]string, len(counts))
	for i, c := range counts {
		known[i] = c.Name
	}
	return known, nil
}

// PreviewAnswer is the draft an answer still being written reads as so
// far, plus what the draft cannot say: whether its servings were read or
// are Build's default.
type PreviewAnswer struct {
	DraftAnswer
	ServingsRead bool `json:"servingsRead" doc:"The text names the servings; false while recipe.servings is the default"`
}

// Preview is the draft an answer still being written reads as so far, as
// DraftBody answers it: the same reading and Build as FromAnswer, without the
// verdict, the database or a photo, so it runs after every line. known are
// the collection's tags (Tags), read once per answer.
func Preview(text string, known []string) PreviewAnswer {
	page := unlinked(ReadPartial(text))
	return PreviewAnswer{
		DraftAnswer:  DraftBody(Result{Draft: Build(page, known)}, nil),
		ServingsRead: page.Servings > 0,
	}
}

// PhotoHref is the address the browser redeems for the draft's photo.
func (s *Service) PhotoHref(src string) string {
	token, _ := s.photos.Sign(src, photoTTL)
	return "/api/v1/recipe-drafts/photo?" + url.Values{"src": {src}, "token": {token}}.Encode()
}

// Photo fetches a photo the service itself found, proven by token.
func (s *Service) Photo(ctx context.Context, src, token string) ([]byte, string, error) {
	if !s.photos.Verify(src, token) {
		return nil, "", ErrPhotoNotFound
	}
	got, err := s.fetch.Get(ctx, src, "image/jpeg,image/png,image/webp", photoLimit)
	if err != nil {
		return nil, "", fmt.Errorf("%w: %w", ErrPhotoNotFound, err)
	}
	ct := strings.ToLower(strings.TrimSpace(strings.Split(got.ContentType, ";")[0]))
	switch ct {
	case "image/jpeg", "image/png", "image/webp":
		return got.Body, ct, nil
	}
	return nil, "", fmt.Errorf("%w: content type %q", ErrPhotoNotFound, ct)
}
