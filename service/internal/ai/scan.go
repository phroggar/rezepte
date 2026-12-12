package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
	"github.com/s-frei/rezepte/service/internal/sse"
)

const (
	maxScanBody  = 17 << 20
	maxScanPhoto = 4 << 20
	maxPages     = 4
)

// ScanRequest is the chat turn a scan sends: the prompt, the recognized or
// own text and, in photo mode, every photo. The scan and cmd/aieval both use it.
func ScanRequest(in Input) Request {
	src := SourcePages
	if ownText(in) != "" {
		src = SourceOwnText
	}
	return Request{System: prompt(in.Locale, FormatRecipe, src, in.KeepLanguage), User: pageParts(in), Reason: src == SourceOwnText, trace: traceOf(in)}
}

// ListRequest asks for the shopping list in a member's text, with
// reasoning, which keeps a long list's first item.
func ListRequest(locale, text string) Request {
	return Request{System: Prompt(locale, FormatList, SourceList), User: []Part{{Text: text}}, Reason: true,
		trace: &traceInput{Task: "list", Mode: ModeText, Locale: locale, Text: text}}
}

// pageParts are the pages a request sends: the recognized or own text, and
// in photo mode each photo, cropped where it is framed.
func pageParts(in Input) []Part {
	var parts []Part
	if in.Text != "" {
		parts = append(parts, Part{Text: in.Text})
	}
	if in.Mode == ModePhoto {
		for _, p := range in.Photos {
			if p.Crop != nil {
				parts = append(parts, Part{Image: p.Crop, MIME: "image/jpeg"})
			} else {
				parts = append(parts, Part{Image: p.Data, MIME: p.MIME})
			}
		}
	}
	return parts
}

// NewRun reads a scan with c and turns the answer into a draft with
// imports, or runs a refine (in.Refine set).
func NewRun(c *Client, imports *recipeimport.Service) RunFunc {
	return func(ctx context.Context, in Input, preview func(any)) Outcome {
		if in.Refine != nil {
			return refine(ctx, c, in, preview)
		}
		req := ScanRequest(in)
		known, err := imports.Tags(ctx)
		if err != nil {
			slog.Warn("ai: scan preview without the collection's tags", "err", err)
		}
		// Each piece that completes a line reads the answer up to its last
		// line again: one parser, the final draft's, and never half a line.
		// ponytail: reads the whole answer per line, O(lines²); a recipe is
		// at most a few hundred lines.
		var text strings.Builder
		answer, err := c.Stream(ctx, in.Model, req, func(d string) {
			text.WriteString(d)
			if strings.Contains(d, "\n") {
				s := text.String()
				preview(recipeimport.Preview(s[:strings.LastIndex(s, "\n")+1], known))
			}
		})
		if ctx.Err() != nil {
			return Outcome{} // deleted or shut down: nobody hears of it
		}
		// An answer cut at the provider's length limit is a draft to check,
		// as one whose fence never closes. Cut before its heading (a stream
		// dropped before any content) it stays cut: worth a retry, never
		// "no recipe in the text".
		cut := errors.Is(err, ErrCut) && recipeimport.Headed(answer)
		if cut {
			err = nil
		}
		if err == nil && !recipeimport.Headed(answer) {
			err = recipeimport.ErrNoRecipeInText // prose: the format's heading is missing
		}
		var res recipeimport.Result
		if err == nil {
			// A text-mode scan sent the model text alone, so every number of
			// the answer must be in it; a photo-mode answer reads the photo,
			// which code cannot hold it against.
			var sent string
			if in.Mode == ModeText {
				sent = in.Text
			}
			res, err = imports.FromAnswer(ctx, answer, sent)
			res.Draft.Cut = res.Draft.Cut || cut
			res.Draft.Hints = withUnreadable(res.Draft.Hints, in)
		}
		var out Outcome
		if err == nil {
			out.Title = res.Draft.Recipe.Title
			out.Result, err = json.Marshal(recipeimport.DraftBody(res, imports))
		}
		if err != nil {
			out = Outcome{Reason: scanReason(err)}
			c.noteFailure(in.Model, out.Reason, err)
		}
		logEnd("ai: scan ended", err, "mode", in.Mode, "reason", out.Reason)
		return out
	}
}

// logEnd logs a request to the model: an unreachable or timed-out one at
// Warn with its cause, anything else at Info with the provider's status.
func logEnd(msg string, err error, attrs ...any) {
	attrs = append(attrs, "status", providerStatus(err))
	if c := cause(err); c != "" {
		slog.Warn(msg, append(attrs, "err", c)...)
		return
	}
	slog.Info(msg, attrs...)
}

// scanReason is the reason code a member sees for err.
func scanReason(err error) string {
	switch {
	case errors.Is(err, ErrRefused):
		return "refused"
	case errors.Is(err, ErrTimeout):
		return "timeout"
	case errors.Is(err, ErrEmpty):
		return "empty" // the model answered nothing: no verdict on the pages
	case errors.Is(err, recipeimport.ErrNoRecipeInText):
		return "no-recipe-in-text"
	case errors.Is(err, ErrCut):
		return "cut" // broken off: worth a retry
	case errors.Is(err, ErrTooLong):
		// A runaway repeats on a retry: a shorter request or the owner helps.
		return "too-long"
	case errors.Is(err, ErrUnreachable):
		return "unreachable"
	}
	// A database error while building the draft is ours, never the
	// provider's: worth a retry.
	slog.Error("ai: scan failed", "err", err)
	return "internal"
}

type scanForm struct {
	Mode  string          `form:"mode" required:"false" enum:"photo,text" doc:"photo sends the photos to the image model, text sends only text"`
	Text  string          `form:"text" required:"false" maxLength:"65536" doc:"The recognized text of every page, or the member's own text, at most 65,536 characters; required in text mode"`
	Photo []huma.FormFile `form:"photo" required:"false" doc:"1 to 4 pages in order, JPEG, PNG or WebP, each at most 4 MiB; text mode only keeps them and takes none for text alone"`
	// One per photo, in order, or none at all. Never empty: huma reads a
	// form field whose first value is empty as absent.
	Region       []string `form:"region" required:"false" doc:"Per photo, in order: the framed part as x,y,w,h fractions of the upright page (w and h at least 0.1), 0,0,1,1 for the whole page. Photo mode sends the model only that part; the job keeps the whole photo. Give one per photo or none."`
	KeepLanguage bool     `form:"keepLanguage" required:"false" doc:"true writes the recipe in the language of the pages or the text; by default it is written in the member's language"`
	Unreadable   bool     `form:"unreadable" required:"false" doc:"true says the browser's text recognition could not read part of the pages; the draft's hints then carry unreadable"`
}

type startScanInput struct {
	RawBody huma.MultipartFormFiles[scanForm]
}

// ScanStarted names a job just started.
type ScanStarted struct {
	ID string `json:"id"`
}

type startScanOutput struct{ Body ScanStarted }

type listScansOutput struct {
	Body []ScanJob `nullable:"false"`
}

// ScanRoom says per mode whether a scan could start now.
type ScanRoom struct {
	Photo Room `json:"photo" enum:"free,own,full"`
	Text  Room `json:"text" enum:"free,own,full"`
}

type scanRoomOutput struct{ Body ScanRoom }

// ScanState is a member's room and jobs, as watch-recipe-scans sends them.
type ScanState struct {
	Room ScanRoom  `json:"room"`
	Jobs []ScanJob `json:"jobs" nullable:"false"`
}

// errBusy answers ErrBusy, for a scan and a list write alike: both count
// on the model's limit.
func errBusy() error {
	return huma.Error429TooManyRequests("you, or the instance, run as much on this AI model as it allows")
}

type scanID struct {
	ID string `path:"id"`
}

type scanPhotoInput struct {
	ID string `path:"id"`
	N  int    `path:"n" doc:"The page, from 0"`
}

// refused is a 422 for a scan's or refine's start, the value at location
// named by code.
func refused(location string, code problem.Code, limit float64) error {
	d := problem.At(location, code, "refused")
	if limit > 0 {
		d = problem.Limited(location, code, limit, "refused")
	}
	return huma.Error422UnprocessableEntity("refused", d)
}

// scanFailure is the data of a job's final error event.
type scanFailure struct {
	Reason string `json:"reason" enum:"unreachable,refused,timeout,empty,no-recipe-in-text,cut,too-long,internal"`
}

// streamEvent is one event of a stream: its name and its data's type.
type streamEvent struct {
	name string
	data reflect.Type
}

// streamEvents is a stream in huma's sse shape: one entry per event name,
// its data by $ref. Jobs.Watch and Jobs.WatchScans write their streams
// themselves, so sse.Register, which sends typed values, does not fit. The
// $ref also keeps RefineResult in the document, which drops unreferenced
// schemas.
func streamEvents(api huma.API, events ...streamEvent) *huma.Schema {
	entries := make([]*huma.Schema, len(events))
	for i, e := range events {
		entries[i] = &huma.Schema{
			Title: "Event " + e.name, Type: huma.TypeObject, Required: []string{"data", "event"},
			Properties: map[string]*huma.Schema{
				"event": {Type: huma.TypeString, Description: "The event name.", Extensions: map[string]any{"const": e.name}},
				"data":  api.OpenAPI().Components.Schemas.Schema(e.data, true, e.name),
			},
		}
	}
	return &huma.Schema{
		Title:       "Server Sent Events",
		Description: "Each oneOf object in the array represents one possible Server Sent Events (SSE) message, serialized as UTF-8 text according to the SSE specification.",
		Type:        huma.TypeArray,
		Items:       &huma.Schema{OneOf: entries},
	}
}

// readPage checks one uploaded page and, in photo mode, crops it to its
// region ("" for the whole page): the scan's start and the refine's share
// it. fileAt and regionAt name where a refusal points.
func readPage(ctx context.Context, images *image.Service, data []byte, region string, mode Mode, fileAt, regionAt string) (Photo, error) {
	if len(data) > maxScanPhoto {
		return Photo{}, huma.Error413RequestEntityTooLarge("a photo is larger than 4 MiB",
			problem.Limited(fileAt, problem.FileTooLarge, maxScanPhoto, "a photo is larger than 4 MiB"))
	}
	p := Photo{Data: data, MIME: http.DetectContentType(data)}
	switch p.MIME {
	case "image/jpeg", "image/png", "image/webp":
	default:
		return Photo{}, refused(fileAt, problem.UnsupportedType, 0)
	}
	if region == "" {
		return p, nil
	}
	r, err := image.ParseRegion(region)
	if err != nil {
		return Photo{}, refused(regionAt, problem.Invalid, 0)
	}
	p.Region = r
	if r == nil || mode != ModePhoto {
		return p, nil
	}
	if p.Crop, err = images.CropRegion(ctx, data, *r); err != nil {
		if ctx.Err() != nil {
			return Photo{}, fmt.Errorf("crop page region: %w", err)
		}
		return Photo{}, refused(fileAt, problem.UnreadableFile, 0)
	}
	return p, nil
}

// RegisterScans installs the scan jobs' operations, which follow refines
// too: session only, and a job is visible only to the person who started it.
func RegisterScans(api huma.API, jobs *Jobs, settings *SettingsService, images *image.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "start-recipe-scan", Method: http.MethodPost, Path: "/api/v1/recipe-drafts/scans",
		Summary: "Read photographed recipe pages in the background", Tags: []string{"recipes"},
		Description: "Starts a job that asks the owner's AI model to read the pages, or in text mode a text alone without pages, and answers its id at once. " +
			"422 says `ai_off` without an AI model for the mode (a photo scan needs the image model), else the refused field; 429 means the model's limit of AI tasks at once is reached, by yours alone or by everyone's.",
		Security: auth.SessionSecurity, DefaultStatus: http.StatusAccepted,
		MaxBodyBytes: maxScanBody, BodyReadTimeout: 60 * time.Second,
		Middlewares: huma.Middlewares{image.LimitBody(api, "body.photo", maxScanBody)},
		Errors:      []int{401, 403, 413, 422, 429},
	}, func(ctx context.Context, in *startScanInput) (*startScanOutput, error) {
		u, err := auth.CurrentUser(ctx)
		if err != nil {
			return nil, err
		}
		f := in.RawBody.Data()
		defer func() {
			for _, p := range f.Photo {
				_ = p.Close()
			}
		}()
		s, err := settings.Get(ctx)
		if err != nil {
			return nil, err
		}
		mode := Mode(f.Mode)
		if mode != ModePhoto && mode != ModeText {
			return nil, refused("body.mode", problem.NotOneOf, 0)
		}
		// A photo scan needs the image model; a text scan takes either.
		m, ok := s.For(mode)
		if !ok {
			return nil, problem.Refuse(problem.AIOff, "no AI model is configured for this mode")
		}
		resolveLocal(m.BaseURL) // the job's model says local as its address does now
		// The text's length is the schema's to check (maxLength).
		switch {
		case mode == ModeText && strings.TrimSpace(f.Text) == "":
			return nil, refused("body.text", problem.Required, 0)
		case len(f.Photo) == 0 && mode == ModePhoto:
			return nil, refused("body.photo", problem.Required, 0)
		case len(f.Photo) > maxPages:
			return nil, refused("body.photo", problem.TooMany, maxPages)
		case len(f.Region) > 0 && (len(f.Region) != len(f.Photo) || slices.Contains(f.Region, "")):
			return nil, refused("body.region", problem.Invalid, 0)
		}
		// No page is copied, decoded or cropped for a scan that cannot run;
		// Start decides again under its lock.
		if jobs.Room(u.ID, mode) != RoomFree {
			return nil, errBusy()
		}
		// huma's temporary files go with the request: copy every page.
		photos := make([]Photo, len(f.Photo))
		for i, p := range f.Photo {
			data, err := io.ReadAll(io.LimitReader(p, maxScanPhoto+1))
			if err != nil {
				return nil, fmt.Errorf("read scan photo: %w", err)
			}
			region := ""
			if len(f.Region) > 0 {
				region = f.Region[i]
			}
			if photos[i], err = readPage(ctx, images, data, region, mode, "body.photo", "body.region"); err != nil {
				return nil, err
			}
		}
		id, err := jobs.Start(u.ID, Input{Mode: mode, Model: m, Locale: string(u.Locale), Text: f.Text, Photos: photos, KeepLanguage: f.KeepLanguage, Unreadable: f.Unreadable})
		if errors.Is(err, ErrBusy) {
			return nil, errBusy()
		}
		if err != nil {
			return nil, err
		}
		return &startScanOutput{Body: ScanStarted{ID: id}}, nil
	})
	// huma reads no constraint tag on a file field: the page limit reaches
	// the schema, and the browser's tray, from here.
	form := api.OpenAPI().Paths["/api/v1/recipe-drafts/scans"].Post.RequestBody.Content["multipart/form-data"].Schema
	form.Properties["photo"].MaxItems = new(maxPages)

	huma.Register(api, huma.Operation{
		OperationID: "list-recipe-scans", Method: http.MethodGet, Path: "/api/v1/recipe-drafts/scans",
		Summary: "Your scans and refines that run or wait to be taken", Tags: []string{"recipes"},
		Security: auth.SessionSecurity, Errors: []int{401, 403},
	}, func(ctx context.Context, _ *struct{}) (*listScansOutput, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		return &listScansOutput{Body: jobs.List(uid)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-recipe-scan-room", Method: http.MethodGet, Path: "/api/v1/recipe-drafts/scans/room",
		Summary: "Whether a scan or refine could start now", Tags: []string{"recipes"},
		Description: "Per mode: `free` when a scan would start, `own` when your own running AI tasks fill the model's limit (AI tasks at once), `full` when everyone's together do. " +
			"Read it before uploading; `start-recipe-scan` and `refine-recipe` still answer 429 when another job started meanwhile.",
		Security: auth.SessionSecurity, Errors: []int{401, 403},
	}, func(ctx context.Context, _ *struct{}) (*scanRoomOutput, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		return &scanRoomOutput{Body: ScanRoom{Photo: jobs.Room(uid, ModePhoto), Text: jobs.Room(uid, ModeText)}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "watch-recipe-scans", Method: http.MethodGet, Path: "/api/v1/recipe-drafts/scans/events",
		Summary: "Follow your room and your scans and refines", Tags: []string{"recipes"},
		Description: "A Server-Sent Events stream: one `event: scans` at once, then another whenever your room or your jobs changed (a job of anyone's starts or ends, a slot is taken or given back, the owner changes a model), and a `: ping` comment every 5 seconds while nothing does. " +
			"Its JSON data carries `room`, as `get-recipe-scan-room` answers it, and `jobs`, as `list-recipe-scans` does. The stream ends when the server shuts down.",
		Security: auth.SessionSecurity, Errors: []int{401, 403},
		Responses: map[string]*huma.Response{"200": {
			Description: "The event stream",
			Content: map[string]*huma.MediaType{"text/event-stream": {Schema: streamEvents(api,
				streamEvent{"scans", reflect.TypeFor[ScanState]()},
			)}},
		}},
	}, func(ctx context.Context, _ *struct{}) (*huma.StreamResponse, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		return &huma.StreamResponse{Body: func(hctx huma.Context) {
			r, w := humago.Unwrap(hctx)
			send := sse.Open(w)
			if send("retry: 3000\n\n") {
				jobs.WatchScans(r.Context(), uid, send)
			}
		}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "watch-recipe-scan", Method: http.MethodGet, Path: "/api/v1/recipe-drafts/scans/{id}/events",
		Summary: "Follow a scan or refine", Tags: []string{"recipes"},
		Description: "A Server-Sent Events stream: while the scan runs, first one `event: preview` with the draft the model's answer reads as so far (if any), then a new `event: preview` whenever a line of the answer completes and changes it; " +
			"its JSON data is the draft as `create-recipe-draft` answers it, read by the same parser from the complete lines so far, without a photo or duplicate, plus `servingsRead`, false while `recipe.servings` is the default because no line named them yet. Then " +
			"a `: ping` comment every 5 seconds, and exactly one final `event: draft` (the JSON of `create-recipe-draft`) or `event: error` whose JSON data carries `reason`: " +
			"`unreachable`, `refused`, `timeout`, `empty` (the model answered nothing), `no-recipe-in-text`, `cut` (the answer broke off), `too-long` (the answer ran past its bound) or `internal` (Rezepte failed, not the model). A finished scan answers its final event at once. Closing the stream does not stop the scan; " +
			"the stream ends without a final event when the scan is deleted or the server shuts down. " +
			"A refine sends `event: refining` in place of `preview`, whenever its answer grows: a `RefinePreview`, the `RefineResult` its complete changes read as so far plus `words`, the words of the answer's texts. It ends in exactly one final `event: refine` (the JSON of `RefineResult`) or `event: error` with the same reasons.",
		Security: auth.SessionSecurity, Errors: []int{401, 403, 404},
		Responses: map[string]*huma.Response{"200": {
			Description: "The event stream",
			Content: map[string]*huma.MediaType{"text/event-stream": {Schema: streamEvents(api,
				streamEvent{"draft", reflect.TypeFor[recipeimport.DraftAnswer]()},
				streamEvent{"error", reflect.TypeFor[scanFailure]()},
				streamEvent{"preview", reflect.TypeFor[recipeimport.PreviewAnswer]()},
				streamEvent{"refine", reflect.TypeFor[RefineResult]()},
				streamEvent{"refining", reflect.TypeFor[RefinePreview]()},
			)}},
		}},
	}, func(ctx context.Context, in *scanID) (*huma.StreamResponse, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		if _, ok := jobs.Get(uid, in.ID); !ok {
			return nil, huma.Error404NotFound("scan not found")
		}
		return &huma.StreamResponse{Body: func(hctx huma.Context) {
			r, w := humago.Unwrap(hctx)
			jobs.Watch(r.Context(), uid, in.ID, sse.Open(w))
		}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-recipe-scan-photo", Method: http.MethodGet, Path: "/api/v1/recipe-drafts/scans/{id}/photos/{n}",
		Summary: "A page of a scan or refine", Tags: []string{"recipes"},
		Security: auth.SessionSecurity, Errors: []int{401, 403, 404},
		Responses: map[string]*huma.Response{"200": {
			Description: "The page as it was uploaded",
			Content: map[string]*huma.MediaType{
				"image/jpeg": {Schema: &huma.Schema{Type: "string", Format: "binary"}},
				"image/png":  {Schema: &huma.Schema{Type: "string", Format: "binary"}},
				"image/webp": {Schema: &huma.Schema{Type: "string", Format: "binary"}},
			},
		}},
	}, func(ctx context.Context, in *scanPhotoInput) (*huma.StreamResponse, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		p, ok := jobs.Photo(uid, in.ID, in.N)
		if !ok {
			return nil, huma.Error404NotFound("scan photo not found")
		}
		return &huma.StreamResponse{Body: func(hctx huma.Context) {
			_, w := humago.Unwrap(hctx)
			w.Header().Set("Content-Type", p.MIME)
			w.Header().Set("Cache-Control", "private, no-store")
			_, _ = w.Write(p.Data)
		}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "see-recipe-scan", Method: http.MethodPost, Path: "/api/v1/recipe-drafts/scans/{id}/seen",
		Summary: "Say a scan's or refine's result is on your screen", Tags: []string{"recipes"},
		Description: "The job stays until it is taken or deleted, and its push is not sent.",
		Security:    auth.SessionSecurity, DefaultStatus: http.StatusNoContent, Errors: []int{401, 403, 404},
	}, func(ctx context.Context, in *scanID) (*struct{}, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		if !jobs.Seen(uid, in.ID) {
			return nil, huma.Error404NotFound("scan not found")
		}
		return &struct{}{}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "delete-recipe-scan", Method: http.MethodDelete, Path: "/api/v1/recipe-drafts/scans/{id}",
		Summary: "Cancel or discard a scan or refine", Tags: []string{"recipes"},
		Security: auth.SessionSecurity, DefaultStatus: http.StatusNoContent, Errors: []int{401, 403, 404},
	}, func(ctx context.Context, in *scanID) (*struct{}, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		if !jobs.Delete(uid, in.ID) {
			return nil, huma.Error404NotFound("scan not found")
		}
		return &struct{}{}, nil
	})
}
