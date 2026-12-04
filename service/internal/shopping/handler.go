package shopping

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/problem"
)

type (
	// SummaryList is the response body of the list-shopping-lists operation.
	SummaryList struct {
		Items       []Summary    `json:"items" nullable:"false"`
		Invitations []Invitation `json:"invitations" nullable:"false"`
	}
	nameBody struct {
		Name string `json:"name" minLength:"1" maxLength:"80" pattern:"\\S" doc:"List name; surrounding whitespace is trimmed"`
	}
	addRecipeBody struct {
		RecipeID    string           `json:"recipeId" minLength:"1"`
		Servings    int              `json:"servings" minimum:"1" maximum:"99"`
		Ingredients []IngredientPick `json:"ingredients" minItems:"1" doc:"The recipe ingredients to copy, by group and position"`
	}
	servingsBody struct {
		Servings int `json:"servings" minimum:"1" maximum:"99"`
	}
	textBody struct {
		Text     string   `json:"text" minLength:"1" maxLength:"200" pattern:"\\S" doc:"Free text such as \"2 l Milch\", or only the name when quantity or unit is given"`
		Quantity *float64 `json:"quantity,omitempty" exclusiveMinimum:"0" maximum:"100000" doc:"Overrides an amount parsed from text"`
		Unit     *string  `json:"unit,omitempty" maxLength:"30" doc:"Overrides a unit parsed from text"`
	}
	importListBody struct {
		Text        string `json:"text" maxLength:"20000" doc:"A shopping list as text, one item per line; a first \"Liste:\" or \"List:\" line names it"`
		Name        string `json:"name,omitempty" maxLength:"80" doc:"List name; wins over the text's name line"`
		DefaultName string `json:"defaultName" minLength:"1" maxLength:"80" pattern:"\\S" doc:"List name when neither name nor a name line gives one"`
	}
	importItemsBody struct {
		Text string `json:"text" maxLength:"20000" doc:"Items as text, one per line; a name line is skipped"`
	}
	checkTextIn struct {
		Body struct {
			Text string `json:"text" maxLength:"20000" doc:"Pasted text, as import-shopping-list takes it"`
		}
	}
	checkTextOut struct {
		Body struct {
			Structured bool `json:"structured" doc:"The text is laid out as a list already: one item per line, each named in a few words. False for rambling or dictated text, which an AI can turn into a list; import-shopping-list may still take it"`
		}
	}
	// ItemSet names items by id; exported because huma skips unexported embedded fields.
	ItemSet struct {
		ItemIDs []string `json:"itemIds" maxItems:"500"`
	}
	checkBody struct {
		ItemSet
		Checked bool `json:"checked"`
	}
	departmentBody struct {
		Name       string     `json:"name" minLength:"1" maxLength:"200" pattern:"\\S"`
		Department Department `json:"department" enum:"produce,bakery,chilled,meat,pantry,frozen,drinks,household,other"`
	}

	listID struct {
		ID string `path:"id"`
	}
	removeEntryIn struct {
		ID      string `path:"id"`
		EntryID string `path:"entryId"`
	}
	inviteIn struct {
		ID   string `path:"id"`
		Body struct {
			UserID string `json:"userId" minLength:"1"`
		}
	}
	memberIn struct {
		ID     string `path:"id"`
		UserID string `path:"userId"`
	}
	listOut   struct{ Body List }
	emptyOut  struct{}
	summaries struct{ Body SummaryList }

	createIn struct{ Body nameBody }
	renameIn struct {
		ID   string `path:"id"`
		Body nameBody
	}
	addRecipeIn struct {
		ID   string `path:"id"`
		Body addRecipeBody
	}
	servingsIn struct {
		ID      string `path:"id"`
		EntryID string `path:"entryId"`
		Body    servingsBody
	}
	textIn struct {
		ID   string `path:"id"`
		Body textBody
	}
	checkIn struct {
		ID   string `path:"id"`
		Body checkBody
	}
	removeIn struct {
		ID   string `path:"id"`
		Body ItemSet
	}
	departmentIn  struct{ Body departmentBody }
	importListIn  struct{ Body importListBody }
	importItemsIn struct {
		ID   string `path:"id"`
		Body importItemsBody
	}
)

// Register installs the shopping-list operations onto api. Every operation
// needs a session or a token (lists:write, or lists:read for the readers); a list is visible to its creator and accepted members.
func Register(api huma.API, svc *Service) {
	op := func(id, method, path, summary string, status int, errs ...int) huma.Operation {
		return huma.Operation{
			OperationID: id, Method: method, Path: path, Summary: summary,
			Tags: []string{"shopping-lists"}, Security: auth.Protected(auth.ScopeListsWrite),
			DefaultStatus: status, Errors: errs,
		}
	}
	// reader marks a read-only operation as reachable with lists:read.
	reader := func(o huma.Operation) huma.Operation {
		o.Security = auth.Protected(auth.ScopeListsRead)
		return o
	}
	// mutation wraps the common shape: authenticate, call, map errors.
	mutation := func(ctx context.Context, field string, f func(uid string) (List, error)) (*listOut, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		l, err := f(uid)
		if err != nil {
			return nil, Fail(err, field)
		}
		return &listOut{Body: l}, nil
	}
	// command is mutation for the operations that answer with no body.
	command := func(ctx context.Context, field string, f func(uid string) error) (*emptyOut, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		if err := f(uid); err != nil {
			return nil, Fail(err, field)
		}
		return &emptyOut{}, nil
	}

	huma.Register(api, reader(op("list-shopping-lists", http.MethodGet, "/api/v1/shopping-lists", "List the caller's shopping lists", http.StatusOK)),
		func(ctx context.Context, _ *struct{}) (*summaries, error) {
			uid, err := auth.CurrentUserID(ctx)
			if err != nil {
				return nil, err
			}
			items, err := svc.Lists(ctx, uid)
			if err != nil {
				return nil, err
			}
			invs, err := svc.Invitations(ctx, uid)
			if err != nil {
				return nil, err
			}
			return &summaries{Body: SummaryList{Items: items, Invitations: invs}}, nil
		})

	huma.Register(api, op("create-shopping-list", http.MethodPost, "/api/v1/shopping-lists", "Create a shopping list", http.StatusCreated, 422),
		func(ctx context.Context, in *createIn) (*listOut, error) {
			return mutation(ctx, "name", func(uid string) (List, error) { return svc.Create(ctx, uid, in.Body.Name) })
		})

	huma.Register(api, op("import-shopping-list", http.MethodPost, "/api/v1/shopping-lists/import", "Create a shopping list from text", http.StatusCreated, 422),
		func(ctx context.Context, in *importListIn) (*listOut, error) {
			return mutation(ctx, "name", func(uid string) (List, error) {
				return svc.ImportList(ctx, uid, in.Body.Text, in.Body.Name, in.Body.DefaultName)
			})
		})

	// The text's shape from the import's own reading, without touching the
	// database, so the import dialog can ask while the member types and
	// offer the AI for text not laid out as a list.
	huma.Register(api, op("check-shopping-list-text", http.MethodPost, "/api/v1/shopping-lists/check", "Tell whether pasted text is laid out as a shopping list", http.StatusOK, 422),
		func(_ context.Context, in *checkTextIn) (*checkTextOut, error) {
			out := &checkTextOut{}
			out.Body.Structured = ListShape(in.Body.Text)
			return out, nil
		})

	huma.Register(api, reader(op("get-shopping-list", http.MethodGet, "/api/v1/shopping-lists/{id}", "Get a shopping list", http.StatusOK, 404)),
		func(ctx context.Context, in *listID) (*listOut, error) {
			return mutation(ctx, "", func(uid string) (List, error) { return svc.Get(ctx, uid, in.ID) })
		})

	stream := reader(op("stream-shopping-list", http.MethodGet, "/api/v1/shopping-lists/{id}/events", "Follow a shopping list's changes", http.StatusOK, 404))
	stream.Description = "A Server-Sent Events stream: `retry: 3000` first, then `event: changed` once as you connect and after every change to the list, its JSON data carrying the list's `revision` " +
		"(refetch the list to see what changed, unless the one you hold already has that revision), and a `: ping` comment every 25 seconds. The stream ends when the caller loses access to the list or the server shuts down."
	stream.Responses = map[string]*huma.Response{"200": {
		Description: "The event stream",
		Content:     map[string]*huma.MediaType{"text/event-stream": {Schema: &huma.Schema{Type: "string"}}},
	}}
	huma.Register(api, stream, func(ctx context.Context, in *listID) (*huma.StreamResponse, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		if ok, err := svc.CanAccess(ctx, uid, in.ID); err != nil {
			return nil, err
		} else if !ok {
			return nil, Fail(ErrNotFound, "")
		}
		return svc.stream(uid, in.ID), nil
	})

	huma.Register(api, op("rename-shopping-list", http.MethodPatch, "/api/v1/shopping-lists/{id}", "Rename a shopping list", http.StatusOK, 404, 422),
		func(ctx context.Context, in *renameIn) (*listOut, error) {
			return mutation(ctx, "name", func(uid string) (List, error) { return svc.Rename(ctx, uid, in.ID, in.Body.Name) })
		})

	huma.Register(api, op("delete-shopping-list", http.MethodDelete, "/api/v1/shopping-lists/{id}", "Delete a shopping list", http.StatusNoContent, 404),
		func(ctx context.Context, in *listID) (*emptyOut, error) {
			return command(ctx, "", func(uid string) error { return svc.Delete(ctx, uid, in.ID) })
		})

	huma.Register(api, op("leave-shopping-list", http.MethodDelete, "/api/v1/shopping-lists/{id}/membership", "Leave a list or decline its invitation", http.StatusNoContent, 404, 422),
		func(ctx context.Context, in *listID) (*emptyOut, error) {
			return command(ctx, "", func(uid string) error { return svc.Leave(ctx, uid, in.ID) })
		})

	huma.Register(api, op("invite-to-shopping-list", http.MethodPost, "/api/v1/shopping-lists/{id}/invitations", "Invite a person to a list", http.StatusOK, 404, 422),
		func(ctx context.Context, in *inviteIn) (*listOut, error) {
			return mutation(ctx, "userId", func(uid string) (List, error) { return svc.Invite(ctx, uid, in.ID, in.Body.UserID) })
		})

	huma.Register(api, op("remove-shopping-list-member", http.MethodDelete, "/api/v1/shopping-lists/{id}/members/{userId}", "Remove a member or withdraw an invitation", http.StatusOK, 404),
		func(ctx context.Context, in *memberIn) (*listOut, error) {
			return mutation(ctx, "", func(uid string) (List, error) { return svc.RemoveMember(ctx, uid, in.ID, in.UserID) })
		})

	huma.Register(api, op("accept-shopping-list-invitation", http.MethodPost, "/api/v1/shopping-lists/{id}/membership", "Accept an invitation to a list", http.StatusOK, 404),
		func(ctx context.Context, in *listID) (*listOut, error) {
			return mutation(ctx, "", func(uid string) (List, error) { return svc.Accept(ctx, uid, in.ID) })
		})

	huma.Register(api, op("add-recipe-to-shopping-list", http.MethodPost, "/api/v1/shopping-lists/{id}/recipes", "Copy a recipe's ingredients onto a list", http.StatusOK, 404, 422),
		func(ctx context.Context, in *addRecipeIn) (*listOut, error) {
			return mutation(ctx, "ingredients", func(uid string) (List, error) {
				return svc.AddRecipe(ctx, uid, in.ID, in.Body.RecipeID, in.Body.Servings, in.Body.Ingredients)
			})
		})

	huma.Register(api, op("set-shopping-entry-servings", http.MethodPatch, "/api/v1/shopping-lists/{id}/recipes/{entryId}", "Change the servings of a recipe on a list", http.StatusOK, 404, 422),
		func(ctx context.Context, in *servingsIn) (*listOut, error) {
			return mutation(ctx, "servings", func(uid string) (List, error) {
				return svc.SetServings(ctx, uid, in.ID, in.EntryID, in.Body.Servings)
			})
		})

	huma.Register(api, op("remove-shopping-entry", http.MethodDelete, "/api/v1/shopping-lists/{id}/recipes/{entryId}", "Remove a recipe and its items from a list", http.StatusOK, 404),
		func(ctx context.Context, in *removeEntryIn) (*listOut, error) {
			return mutation(ctx, "", func(uid string) (List, error) { return svc.RemoveEntry(ctx, uid, in.ID, in.EntryID) })
		})

	huma.Register(api, op("add-shopping-item", http.MethodPost, "/api/v1/shopping-lists/{id}/items", "Add a free-text item", http.StatusOK, 404, 422),
		func(ctx context.Context, in *textIn) (*listOut, error) {
			return mutation(ctx, "text", func(uid string) (List, error) {
				return svc.AddItem(ctx, uid, in.ID, in.Body.Text, in.Body.Quantity, in.Body.Unit)
			})
		})

	huma.Register(api, op("import-into-shopping-list", http.MethodPost, "/api/v1/shopping-lists/{id}/import", "Add items from text", http.StatusOK, 404, 422),
		func(ctx context.Context, in *importItemsIn) (*listOut, error) {
			return mutation(ctx, "text", func(uid string) (List, error) { return svc.ImportItems(ctx, uid, in.ID, in.Body.Text) })
		})

	huma.Register(api, op("check-shopping-items", http.MethodPost, "/api/v1/shopping-lists/{id}/items/check", "Tick or untick items", http.StatusOK, 404),
		func(ctx context.Context, in *checkIn) (*listOut, error) {
			return mutation(ctx, "", func(uid string) (List, error) {
				return svc.SetChecked(ctx, uid, in.ID, in.Body.ItemIDs, in.Body.Checked)
			})
		})

	huma.Register(api, op("remove-shopping-items", http.MethodPost, "/api/v1/shopping-lists/{id}/items/remove", "Remove items", http.StatusOK, 404),
		func(ctx context.Context, in *removeIn) (*listOut, error) {
			return mutation(ctx, "", func(uid string) (List, error) { return svc.RemoveItems(ctx, uid, in.ID, in.Body.ItemIDs) })
		})

	huma.Register(api, op("clear-checked-shopping-items", http.MethodPost, "/api/v1/shopping-lists/{id}/clear-checked", "Remove every ticked item", http.StatusOK, 404),
		func(ctx context.Context, in *listID) (*listOut, error) {
			return mutation(ctx, "", func(uid string) (List, error) { return svc.ClearChecked(ctx, uid, in.ID) })
		})

	huma.Register(api, op("set-shopping-department", http.MethodPut, "/api/v1/shopping-departments", "Sort an ingredient name under a department on every list", http.StatusNoContent, 422),
		func(ctx context.Context, in *departmentIn) (*emptyOut, error) {
			return command(ctx, "name", func(uid string) error { return svc.SetDepartment(ctx, uid, in.Body.Name, in.Body.Department) })
		})
}

// Fail maps a service error to its answer; field is the body field a
// validation error names. Other packages that import into a list use it too.
func Fail(err error, field string) error {
	switch {
	case errors.Is(err, ErrNotFound):
		return huma.Error404NotFound("shopping list not found")
	case errors.Is(err, ErrRecipeNotFound):
		return huma.Error404NotFound("recipe not found")
	case errors.Is(err, ErrNoItems), errors.Is(err, ErrTooManyItems), errors.As(err, new(*LineError)):
		return huma.Error422UnprocessableEntity("validation failed", importRefusal(err))
	case errors.Is(err, ErrInvalid):
		return Refusal(err, field)
	}
	return err
}

// importRefusal names why a pasted list is refused: no items, too many, or
// a line too long, with its number.
func importRefusal(err error) *problem.ErrorDetail {
	var le *LineError
	switch {
	case errors.As(err, &le):
		return &problem.ErrorDetail{Code: problem.LineTooLong, Line: le.Line, Location: "body.text", Message: err.Error()}
	case errors.Is(err, ErrTooManyItems):
		return problem.Limited("body.text", problem.TooMany, maxImportItems, err.Error())
	}
	return problem.At("body.text", problem.NoItems, err.Error())
}

// Refusal is the 422 for an ErrInvalid, with its code: at the body field
// err names, else at field, else at no field, with the message as detail.
func Refusal(err error, field string) error {
	msg := strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": ")
	d := problem.ErrorDetail{Code: problem.Invalid}
	if fe := new(FieldError); errors.As(err, &fe) {
		d = fe.ErrorDetail
	}
	d.Message = msg
	if d.Location == "" {
		d.Location = field
	}
	if d.Location == "" {
		return huma.Error422UnprocessableEntity(msg, &d)
	}
	d.Location = "body." + d.Location
	return huma.Error422UnprocessableEntity("validation failed", &d)
}
