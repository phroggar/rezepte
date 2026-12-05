package ai

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/shopping"
	"github.com/s-frei/rezepte/service/internal/user"
)

type writeListIn struct {
	Body struct {
		Text        string `json:"text" minLength:"1" maxLength:"20000" pattern:"\\S" doc:"The member's own words: typed, dictated or rambling"`
		Name        string `json:"name,omitempty" maxLength:"80" doc:"List name; wins over the name the model writes"`
		DefaultName string `json:"defaultName" minLength:"1" maxLength:"80" pattern:"\\S" doc:"List name when neither name nor the model gives one"`
	}
}

type writeItemsIn struct {
	ID   string `path:"id"`
	Body struct {
		Text string `json:"text" minLength:"1" maxLength:"20000" pattern:"\\S" doc:"The member's own words: typed, dictated or rambling"`
	}
}

type writtenListOut struct{ Body shopping.List }

// RegisterListWrites installs the shopping-list import's AI path: the text
// model (else the image model, as a scan's text mode) writes the member's
// own text as a list in the "Copy AI instruction" format, and the list
// import reads the answer (shopping.ParseListText), so nothing parses it
// twice. One request: a list is a few short lines. Session only, as scans,
// and it holds a slot of the model's scan limit while it runs (Jobs.Hold).
func RegisterListWrites(api huma.API, jobs *Jobs, settings *SettingsService, c *Client, lists *shopping.Service) {
	// write asks the model; a failure is the answer to send.
	write := func(ctx context.Context, u user.User, text string) (string, error) {
		s, err := settings.Get(ctx)
		if err != nil {
			return "", err
		}
		m, ok := s.For(ModeText)
		if !ok {
			return "", problem.Refuse(problem.AIOff, "no AI model is configured")
		}
		release, err := jobs.Hold(u.ID, ModeText)
		if err != nil {
			return "", errBusy()
		}
		defer release()
		req := Request{System: Prompt(string(u.Locale), FormatList, SourceOwnText), User: []Part{{Text: text}}}
		answer, err := c.Stream(ctx, m, req, func(string) {})
		switch {
		case err == nil:
			return answer, nil
		case ctx.Err() != nil:
			return "", fmt.Errorf("write list: %w", ctx.Err()) // the member left
		case errors.Is(err, ErrEmpty), errors.Is(err, ErrTooLong):
			// An empty or endless answer holds no list: the import says no items.
			return "", nil
		case errors.Is(err, ErrCut):
			// A list cut short would import without its last items, unreviewed.
			logEnd("ai: list not written", err, "reason", "cut")
			return "", problem.Coded(http.StatusBadGateway, problem.AICut, "the AI model's answer broke off")
		}
		reason := scanReason(err)
		logEnd("ai: list not written", err, "reason", reason)
		switch reason {
		case "timeout":
			return "", problem.Coded(http.StatusGatewayTimeout, problem.AITimeout, "the AI model stopped answering")
		case "refused":
			return "", problem.Coded(http.StatusBadGateway, problem.AIRefused, "the AI model's provider refused the request")
		}
		return "", problem.Coded(http.StatusBadGateway, problem.Unreachable, "the AI model did not answer")
	}
	// fail maps the import of the answer. A line too long is the answer's,
	// not the member's: its number would point into the wrong text.
	fail := func(err error, field string) error {
		if _, ok := errors.AsType[*shopping.LineError](err); ok {
			err = shopping.ErrNoItems
		}
		return shopping.Fail(err, field)
	}

	huma.Register(api, huma.Operation{
		OperationID: "write-shopping-list", Method: http.MethodPost, Path: "/api/v1/shopping-lists/write",
		Summary: "Create a shopping list from your own words with the AI", Tags: []string{"shopping-lists"},
		Description: "The owner's AI model writes the text as a list, which is then imported as `import-shopping-list` does. " +
			"422 says `ai_off` without an AI model, `no_items` when the model found nothing to buy; 429 that you, or the instance, run as much on the model as it allows, scans included; " +
			"502 `unreachable` when the model did not answer or should be asked again later, `ai_refused` when its provider refused the request, `ai_cut` when its answer broke off; 504 `ai_timeout` when it stopped answering.",
		Security: auth.SessionSecurity, DefaultStatus: http.StatusCreated,
		Errors: []int{401, 403, 422, 429, 502, 504},
	}, func(ctx context.Context, in *writeListIn) (*writtenListOut, error) {
		u, err := auth.CurrentUser(ctx)
		if err != nil {
			return nil, err
		}
		answer, err := write(ctx, u, in.Body.Text)
		if err != nil {
			return nil, err
		}
		l, err := lists.ImportList(ctx, u.ID, answer, in.Body.Name, in.Body.DefaultName)
		if err != nil {
			return nil, fail(err, "name")
		}
		return &writtenListOut{Body: l}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "write-into-shopping-list", Method: http.MethodPost, Path: "/api/v1/shopping-lists/{id}/write",
		Summary: "Add items from your own words with the AI", Tags: []string{"shopping-lists"},
		Description: "The owner's AI model writes the text as items, which are then added as `import-into-shopping-list` does. " +
			"422 says `ai_off` without an AI model, `no_items` when the model found nothing to buy; 429 that you, or the instance, run as much on the model as it allows, scans included; " +
			"502 `unreachable` when the model did not answer or should be asked again later, `ai_refused` when its provider refused the request, `ai_cut` when its answer broke off; 504 `ai_timeout` when it stopped answering.",
		Security: auth.SessionSecurity,
		Errors:   []int{401, 403, 404, 422, 429, 502, 504},
	}, func(ctx context.Context, in *writeItemsIn) (*writtenListOut, error) {
		u, err := auth.CurrentUser(ctx)
		if err != nil {
			return nil, err
		}
		// A list the member cannot reach costs no model request.
		if ok, err := lists.CanAccess(ctx, u.ID, in.ID); err != nil {
			return nil, err
		} else if !ok {
			return nil, shopping.Fail(shopping.ErrNotFound, "")
		}
		answer, err := write(ctx, u, in.Body.Text)
		if err != nil {
			return nil, err
		}
		l, err := lists.ImportItems(ctx, u.ID, in.ID, answer)
		if err != nil {
			return nil, fail(err, "text")
		}
		return &writtenListOut{Body: l}, nil
	})
}
