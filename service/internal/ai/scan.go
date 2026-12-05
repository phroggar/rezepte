package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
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
	req := Request{System: Prompt(in.Locale, FormatRecipe, src)}
	if in.Text != "" {
		req.User = append(req.User, Part{Text: in.Text})
	}
	if in.Mode == ModePhoto {
		for _, p := range in.Photos {
			if p.Crop != nil {
				req.User = append(req.User, Part{Image: p.Crop, MIME: "image/jpeg"})
			} else {
				req.User = append(req.User, Part{Image: p.Data, MIME: p.MIME})
			}
		}
	}
	return req
}

// NewRun reads a scan with c and turns the answer into a draft with imports.
func NewRun(c *Client, imports *recipeimport.Service) RunFunc {
	return func(ctx context.Context, in Input, preview func(recipeimport.PreviewAnswer)) Outcome {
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
		// as one whose fence never closes.
		cut := errors.Is(err, ErrCut)
		if cut {
			err = nil
		}
		var res recipeimport.Result
		if err == nil {
			res, err = imports.FromText(ctx, answer)
			res.Draft.Cut = res.Draft.Cut || cut
		}
		var out Outcome
		if err == nil {
			out.Title = res.Draft.Recipe.Title
			out.Draft, err = json.Marshal(recipeimport.DraftBody(res, imports))
		}
		if err != nil {
			out = Outcome{Reason: scanReason(err)}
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
	case errors.Is(err, ErrEmpty), errors.Is(err, ErrTooLong), errors.Is(err, recipeimport.ErrNoRecipeInText):
		return "no-recipe-in-text"
	case errors.Is(err, ErrUnreachable):
		return "unreachable"
	}
	// A database error while building the draft is ours, never the
	// provider's: worth a retry.
	slog.Error("ai: scan failed", "err", err)
	return "unreachable"
}

type scanForm struct {
	Mode  string          `form:"mode" required:"false" enum:"photo,text" doc:"photo sends the photos to the image model, text sends only text"`
	Text  string          `form:"text" required:"false" maxLength:"65536" doc:"The recognized text of every page, or the member's own text, at most 65,536 characters; required in text mode"`
	Photo []huma.FormFile `form:"photo" required:"false" doc:"1 to 4 pages in order, JPEG, PNG or WebP, each at most 4 MiB; text mode only keeps them and takes none for text alone"`
	// One per photo, in order, or none at all. Never empty: huma reads a
	// form field whose first value is empty as absent.
	Region []string `form:"region" required:"false" doc:"Per photo, in order: the framed part as x,y,w,h fractions of the upright page (w and h at least 0.1), 0,0,1,1 for the whole page. Photo mode sends the model only that part; the job keeps the whole photo. Give one per photo or none."`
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

// refused is a 422 for the scan's form, the value at location named by code.
func refused(location string, code problem.Code, limit float64) error {
	d := problem.At(location, code, "scan refused")
	if limit > 0 {
		d = problem.Limited(location, code, limit, "scan refused")
	}
	return huma.Error422UnprocessableEntity("scan refused", d)
}

// RegisterScans installs the scan jobs' operations: session only, and a
// job is visible only to the person who started it.
func RegisterScans(api huma.API, jobs *Jobs, settings *SettingsService, images *image.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "start-recipe-scan", Method: http.MethodPost, Path: "/api/v1/recipe-drafts/scans",
		Summary: "Read photographed recipe pages in the background", Tags: []string{"recipes"},
		Description: "Starts a job that asks the owner's AI model to read the pages, or in text mode a text alone without pages, and answers its id at once. " +
			"422 says `ai_off` without an AI model for the mode (a photo scan needs the image model), else the refused field; 429 means a scan of yours runs, or as many as the instance allows.",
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
		case len(f.Region) > 0 && len(f.Region) != len(f.Photo):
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
			if len(data) > maxScanPhoto {
				return nil, huma.Error413RequestEntityTooLarge("a photo is larger than 4 MiB",
					problem.Limited("body.photo", problem.FileTooLarge, maxScanPhoto, "a photo is larger than 4 MiB"))
			}
			photos[i] = Photo{Data: data, MIME: http.DetectContentType(data)}
			switch photos[i].MIME {
			case "image/jpeg", "image/png", "image/webp":
			default:
				return nil, refused("body.photo", problem.UnsupportedType, 0)
			}
			if len(f.Region) == 0 {
				continue
			}
			r, err := image.ParseRegion(f.Region[i])
			if err != nil {
				return nil, refused("body.region", problem.Invalid, 0)
			}
			photos[i].Region = r
			if r == nil || mode != ModePhoto {
				continue
			}
			if photos[i].Crop, err = images.CropRegion(ctx, data, *r); err != nil {
				if ctx.Err() != nil {
					return nil, fmt.Errorf("crop scan region: %w", err)
				}
				return nil, refused("body.photo", problem.UnreadableFile, 0)
			}
		}
		id, err := jobs.Start(u.ID, Input{Mode: mode, Model: m, Locale: string(u.Locale), Text: f.Text, Photos: photos})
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
		Summary: "Your scans that run or wait to be taken", Tags: []string{"recipes"},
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
		Summary: "Whether a scan could start now", Tags: []string{"recipes"},
		Description: "Per mode: `free` when a scan would start, `own` when a scan of yours runs, `full` when the instance runs as many in that mode as it allows. " +
			"Read it before uploading; `start-recipe-scan` still answers 429 when another scan started meanwhile.",
		Security: auth.SessionSecurity, Errors: []int{401, 403},
	}, func(ctx context.Context, _ *struct{}) (*scanRoomOutput, error) {
		uid, err := auth.CurrentUserID(ctx)
		if err != nil {
			return nil, err
		}
		return &scanRoomOutput{Body: ScanRoom{Photo: jobs.Room(uid, ModePhoto), Text: jobs.Room(uid, ModeText)}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "watch-recipe-scan", Method: http.MethodGet, Path: "/api/v1/recipe-drafts/scans/{id}/events",
		Summary: "Follow a scan", Tags: []string{"recipes"},
		Description: "A Server-Sent Events stream: while the scan runs, first one `event: preview` with the draft the model's answer reads as so far (if any), then a new `event: preview` whenever a line of the answer completes and changes it; " +
			"its JSON data is the draft as `create-recipe-draft` answers it, read by the same parser from the complete lines so far, without a photo or duplicate, plus `servingsRead`, false while `recipe.servings` is the default because no line named them yet. Then " +
			"a `: ping` comment every 5 seconds, and exactly one final `event: draft` (the JSON of `create-recipe-draft`) or `event: error` whose JSON data carries `reason`: " +
			"`unreachable`, `refused`, `timeout` or `no-recipe-in-text`. A finished scan answers its final event at once. Closing the stream does not stop the scan; " +
			"the stream ends without a final event when the scan is deleted or the server shuts down.",
		Security: auth.SessionSecurity, Errors: []int{401, 403, 404},
		Responses: map[string]*huma.Response{"200": {
			Description: "The event stream",
			Content:     map[string]*huma.MediaType{"text/event-stream": {Schema: &huma.Schema{Type: "string"}}},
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
			hd := w.Header()
			hd.Set("Content-Type", "text/event-stream")
			hd.Set("Cache-Control", "no-cache")
			hd.Set("X-Accel-Buffering", "no") // nginx: do not buffer the stream
			w.WriteHeader(http.StatusOK)
			rc := http.NewResponseController(w)
			if rc.Flush() != nil {
				return
			}
			jobs.Watch(r.Context(), uid, in.ID, func(msg string) bool {
				if _, err := io.WriteString(w, msg); err != nil {
					return false
				}
				return rc.Flush() == nil
			})
		}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-recipe-scan-photo", Method: http.MethodGet, Path: "/api/v1/recipe-drafts/scans/{id}/photos/{n}",
		Summary: "A page of a scan", Tags: []string{"recipes"},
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
		Summary: "Say a scan's result is on your screen", Tags: []string{"recipes"},
		Description: "The scan stays until it is taken or deleted, and its push is not sent.",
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
		Summary: "Cancel or discard a scan", Tags: []string{"recipes"},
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
