package ai

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/ingredient"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
	"github.com/s-frei/rezepte/service/internal/shopping"
	"github.com/s-frei/rezepte/service/internal/user"
)

type previewBody struct {
	Text string `json:"text" minLength:"1" maxLength:"20000" pattern:"\\S" doc:"A pasted list, or with ai the member's own words: typed, dictated or rambling"`
	AI   bool   `json:"ai" doc:"The owner's AI model writes the text as items first"`
}

type previewIn struct {
	ID   string `path:"id"`
	Body previewBody
}

type previewListIn struct{ Body previewBody }

// PreviewItem is one item the text would add, as the list import reads it.
type PreviewItem struct {
	Name       string              `json:"name"`
	NameKey    string              `json:"nameKey" doc:"The key the list merges rows by"`
	Quantity   *float64            `json:"quantity"`
	Unit       *string             `json:"unit"`
	Note       *string             `json:"note"`
	Department shopping.Department `json:"department" enum:"produce,bakery,chilled,meat,pantry,frozen,drinks,household,other" doc:"Where the list sorts it: the household's assignment, else the built-in one"`
	Line       *int                `json:"line,omitempty" doc:"Plain paste only: the text line it came from"`
	Check      bool                `json:"check,omitempty" doc:"AI only: the item holds a number the text sent does not, so the member checks it"`
}

type previewOut struct {
	Body struct {
		Items []PreviewItem `json:"items" nullable:"false" doc:"Empty when the AI found nothing to add"`
	}
}

type previewListOut struct {
	Body struct {
		Name  string        `json:"name" doc:"The text's List: line, empty without one"`
		Items []PreviewItem `json:"items" nullable:"false" doc:"Empty when the AI found nothing to put on the list"`
	}
}

// listTimeout bounds a list request as a whole: the member waits on it in
// an open request, where the scan's first-byte timeout would keep it for
// half an hour. Ten minutes leaves a margin over the 6½ a list took on the
// owner docs' small reference machine (gemma4:e4b on an N150).
var listTimeout = 10 * time.Minute

// RegisterListWrites installs the shopping lists' AI path: the text model
// (else the image model, as a scan's text mode) writes the member's own
// text as a list in the "Copy AI instruction" format, and the list import's
// reader (shopping.ParseListText) answers its items, so nothing parses it
// twice. Nothing is written: the member checks the items, and the list
// import creates the list or adds them. One request: a list is a few short
// lines. Session only, as scans, and it holds a slot of the model's scan
// limit while it runs (Jobs.Hold).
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
		wctx, cancel := context.WithTimeout(ctx, listTimeout)
		defer cancel()
		answer, err := c.Stream(wctx, m, ListRequest(string(u.Locale), text), func(string) {})
		switch {
		// The list's own deadline, not the member leaving.
		case err != nil && ctx.Err() == nil && wctx.Err() != nil:
			err = ErrTimeout
		// The format asks for one code block: a block that never closes
		// broke off, an answer without one is prose, a table or JSON,
		// never a list.
		case err == nil && recipeimport.OpenFence(answer):
			err = ErrCut
		case err == nil && !recipeimport.Fenced(answer):
			logEnd("ai: list not written", nil, "reason", "unfenced")
			return "", shopping.Fail(shopping.ErrNoItems, "text")
		}
		var reason string
		if err != nil && ctx.Err() == nil {
			reason = scanReason(err)
			c.noteFailure(m, reason, err) // empty and too long too: the owner's card says so
		}
		switch {
		case err == nil:
			return answer, nil
		case ctx.Err() != nil:
			return "", fmt.Errorf("write list: %w", ctx.Err()) // the member left
		case errors.Is(err, ErrEmpty):
			// An empty answer holds no list: "nothing found".
			return "", nil
		case errors.Is(err, ErrTooLong):
			// An endless answer is unreadable, never "nothing found".
			return "", shopping.Fail(shopping.ErrNoItems, "text")
		case errors.Is(err, ErrCut):
			// A list cut short would lose its last items unnoticed.
			logEnd("ai: list not written", err, "reason", "cut")
			return "", problem.Coded(http.StatusBadGateway, problem.AICut, "the AI model's answer broke off")
		}
		logEnd("ai: list not written", err, "reason", reason)
		switch reason {
		case "timeout":
			return "", problem.Coded(http.StatusGatewayTimeout, problem.AITimeout, "the AI model stopped answering")
		case "refused":
			return "", problem.Coded(http.StatusBadGateway, problem.AIRefused, "the AI model's provider refused the request")
		}
		return "", problem.Coded(http.StatusBadGateway, problem.Unreachable, "the AI model did not answer")
	}
	// read answers the text's list name and items as the list import would
	// take them, the AI writing the text first with withAI.
	read := func(ctx context.Context, u user.User, text string, withAI bool) (string, []PreviewItem, error) {
		items := []PreviewItem{}
		invented := func(recipe.Ingredient) bool { return false }
		if withAI {
			invented = recipeimport.InventedItems(text)
			var err error
			if text, err = write(ctx, u, text); err != nil {
				return "", nil, err
			}
			// An empty answer is the model's "nothing to add", not an unreadable one.
			if strings.TrimSpace(text) == "" {
				return "", items, nil
			}
		}
		lt, err := shopping.ParseListText(text)
		if err != nil {
			// A line too long or too many items are the answer's, not the
			// member's: a line number would point into the wrong text, a
			// limit asks them to shorten what they never wrote.
			if _, ok := errors.AsType[*shopping.LineError](err); withAI && (ok || errors.Is(err, shopping.ErrTooManyItems)) {
				err = shopping.ErrNoItems
			}
			return "", nil, shopping.Fail(err, "text")
		}
		department, err := lists.Departments(ctx)
		if err != nil {
			return "", nil, err
		}
		for i, it := range lt.Items {
			key := ingredient.Key(it.Name)
			item := PreviewItem{Name: it.Name, NameKey: key, Quantity: it.Quantity, Unit: it.Unit, Note: it.Note, Department: department(key), Check: invented(it)}
			if !withAI {
				item.Line = &lt.Lines[i]
			}
			items = append(items, item)
		}
		// Cut as the list import cuts it, so "Create list" takes the name shown.
		name, _ := recipeimport.Cut(lt.Name, 80)
		return name, items, nil
	}
	const failures = "422 says `ai_off` without an AI model, `no_items` when a paste holds no item, `line_too_long` when one of its lines is too long, `too_many` when it holds more than 200 items, or the model's answer no list to read: nothing, prose, a table or JSON instead of the format's code block, more than 200 items, a line too long, or an answer that would not end; 429 that you, or the instance, run as much on the model as it allows, scans included; " +
		"502 `unreachable` when the model did not answer or should be asked again later, `ai_refused` when its provider refused the request, `ai_cut` when its answer broke off, at the model's length limit or with the stream dropped; 504 `ai_timeout` when it stopped answering or took longer than ten minutes."

	huma.Register(api, huma.Operation{
		OperationID: "preview-shopping-list", Method: http.MethodPost, Path: "/api/v1/shopping-lists/preview",
		Summary: "Read a new list from text without creating it", Tags: []string{"shopping-lists"},
		Description: "Reads the text as `import-shopping-list` would, or with `ai` has the owner's AI model write it as a list first, and answers its name and items with the department each sorts under. Creates nothing: `import-shopping-list` creates the list from the items kept. " +
			"An AI answer with nothing to add is an empty `items`. " + failures,
		Security: auth.SessionSecurity,
		Errors:   []int{401, 403, 422, 429, 502, 504},
	}, func(ctx context.Context, in *previewListIn) (*previewListOut, error) {
		u, err := auth.CurrentUser(ctx)
		if err != nil {
			return nil, err
		}
		out := &previewListOut{}
		if out.Body.Name, out.Body.Items, err = read(ctx, u, in.Body.Text, in.Body.AI); err != nil {
			return nil, err
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "preview-shopping-items", Method: http.MethodPost, Path: "/api/v1/shopping-lists/{id}/preview",
		Summary: "Read items from text without adding them", Tags: []string{"shopping-lists"},
		Description: "Reads the text as `import-into-shopping-list` would, or with `ai` has the owner's AI model write it as items first, and answers the items with the department each sorts under. Writes nothing. " +
			"An AI answer with nothing to add is an empty `items`. 404 when you cannot reach the list; " + failures,
		Security: auth.SessionSecurity,
		Errors:   []int{401, 403, 404, 422, 429, 502, 504},
	}, func(ctx context.Context, in *previewIn) (*previewOut, error) {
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
		out := &previewOut{}
		if _, out.Body.Items, err = read(ctx, u, in.Body.Text, in.Body.AI); err != nil {
			return nil, err
		}
		return out, nil
	})
}
