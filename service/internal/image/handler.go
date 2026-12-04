package image

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/problem"
	"github.com/s-frei/rezepte/service/internal/recipe"
)

// uploadForm is the multipart body of the upload operation: exactly one
// part named "file". huma validates the part's declared Content-Type
// against the contentType list (422 on mismatch) before the handler runs;
// the bytes themselves are sniffed by decode (415 when they are not JPEG,
// PNG or WebP).
type uploadForm struct {
	File huma.FormFile `form:"file" contentType:"image/jpeg,image/png,image/webp" required:"true"`
}

type uploadInput struct {
	ID      string `path:"id"`
	RawBody huma.MultipartFormFiles[uploadForm]
}

type imageOutput struct {
	Body recipe.Image
}

type deleteImageInput struct {
	ID      string `path:"id"`
	ImageID string `path:"imageId"`
}

type deleteImageOutput struct{}

// FocusInput is the body of the set-image-focus operation.
type FocusInput struct {
	Focus recipe.ImageFocus `json:"focus"`
}

type focusInput struct {
	ID      string `path:"id"`
	ImageID string `path:"imageId"`
	Body    FocusInput
}

// OrderInput is the body of the reorder operation.
type OrderInput struct {
	ImageIDs []string `json:"imageIds" maxItems:"20" doc:"Every image id of the recipe, in the new order; the first becomes the cover"`
}

type orderInput struct {
	ID   string `path:"id"`
	Body OrderInput
}

// OrderResult is the body of the reorder response. It is not named
// ImageList because that stutters as image.ImageList, nor List because a
// generic name like that risks colliding with another feature package's
// OpenAPI schema name (huma panics on a duplicate).
type OrderResult struct {
	Items []recipe.Image `json:"items" nullable:"false"`
}

type orderOutput struct {
	Body OrderResult
}

// CoverInput is the body of the set-cover operation.
type CoverInput struct {
	ImageID string `json:"imageId" minLength:"1"`
}

type coverInput struct {
	ID   string `path:"id"`
	Body CoverInput
}

type coverOutput struct{}

// Register installs the image operations onto api: upload (multipart),
// delete, set-image-focus, reorder, set-cover and the file route. Every
// operation requires a session or a scoped API token
// (Security: auth.Protected(...)).
func Register(api huma.API, svc *Service) {
	huma.Register(api, huma.Operation{
		OperationID:   "upload-image",
		Method:        http.MethodPost,
		Path:          "/api/v1/recipes/{id}/images",
		Summary:       "Upload an image (JPEG, PNG or WebP, at most 10 MiB)",
		Tags:          []string{"images"},
		Security:      auth.Protected(auth.ScopeRecipesWrite),
		DefaultStatus: http.StatusCreated,
		MaxBodyBytes:  MaxUploadBytes,
		Middlewares:   huma.Middlewares{LimitUpload(api)},
		Errors:        []int{403, 404, 413, 415, 422},
	}, func(ctx context.Context, in *uploadInput) (*imageOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		file := in.RawBody.Data().File
		defer file.Close()
		img, err := svc.Upload(ctx, in.ID, u, file)
		if err != nil {
			return nil, imageErr(err)
		}
		return &imageOutput{Body: img}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "delete-image",
		Method:        http.MethodDelete,
		Path:          "/api/v1/recipes/{id}/images/{imageId}",
		Summary:       "Delete an image",
		Tags:          []string{"images"},
		Security:      auth.Protected(auth.ScopeRecipesWrite),
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{403, 404},
	}, func(ctx context.Context, in *deleteImageInput) (*deleteImageOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := svc.Delete(ctx, in.ID, in.ImageID, u); err != nil {
			return nil, imageErr(err)
		}
		return &deleteImageOutput{}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "set-image-focus",
		Method:      http.MethodPatch,
		Path:        "/api/v1/recipes/{id}/images/{imageId}",
		Summary:     "Set a photo's focus point",
		Description: "The point that stays in view wherever the photo is cropped, as fractions of the upright photo: 0 is the left or top edge, 1 the right or bottom one.",
		Tags:        []string{"images"},
		Security:    auth.Protected(auth.ScopeRecipesWrite),
		Errors:      []int{403, 404, 422},
	}, func(ctx context.Context, in *focusInput) (*imageOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		img, err := svc.SetFocus(ctx, in.ID, in.ImageID, u, in.Body.Focus)
		if err != nil {
			return nil, imageErr(err)
		}
		return &imageOutput{Body: img}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "reorder-images",
		Method:      http.MethodPut,
		Path:        "/api/v1/recipes/{id}/images/order",
		Summary:     "Reorder a recipe's images",
		Description: "The first image in the new order becomes the recipe's cover.",
		Tags:        []string{"images"},
		Security:    auth.Protected(auth.ScopeRecipesWrite),
		Errors:      []int{403, 404, 422},
	}, func(ctx context.Context, in *orderInput) (*orderOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		items, err := svc.Reorder(ctx, in.ID, u, in.Body.ImageIDs)
		if err != nil {
			return nil, imageErr(err)
		}
		if items == nil {
			items = []recipe.Image{}
		}
		return &orderOutput{Body: OrderResult{Items: items}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "set-cover",
		Method:        http.MethodPut,
		Path:          "/api/v1/recipes/{id}/cover",
		Summary:       "Choose the cover image",
		Description:   "Moves the image to the front of the recipe's images; the others keep their order behind it.",
		Tags:          []string{"images"},
		Security:      auth.Protected(auth.ScopeRecipesWrite),
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{403, 404},
	}, func(ctx context.Context, in *coverInput) (*coverOutput, error) {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := svc.SetCover(ctx, in.ID, in.Body.ImageID, u); err != nil {
			return nil, imageErr(err)
		}
		return &coverOutput{}, nil
	})
	registerFile(api, svc)
	registerCommentImages(api, svc)
}

// imageErr maps the service's domain errors to their HTTP status; anything
// else is returned as is and becomes a 500.
func imageErr(err error) error {
	switch {
	case errors.Is(err, ErrNotFound):
		return huma.Error404NotFound(err.Error())
	case errors.Is(err, recipe.ErrEditForbidden):
		return problem.Coded(http.StatusForbidden, problem.Locked, err.Error())
	case errors.Is(err, ErrAlreadyInRecipe):
		return problem.Coded(http.StatusConflict, problem.AlreadyAdded, err.Error())
	}
	if refusal := UploadRefusal(err); refusal != nil {
		return refusal
	}
	return err
}

// UploadRefusal is the answer to a picture the service will not take, for
// the recipe photos and the avatars alike: the status it always had, now
// with the code that says why. Nil for any other error.
func UploadRefusal(err error) error {
	const file = "body.file"
	at := func(location string, code problem.Code) error {
		return huma.Error422UnprocessableEntity(err.Error(), problem.At(location, code, err.Error()))
	}
	limited := func(code problem.Code, limit float64) error {
		return huma.Error422UnprocessableEntity(err.Error(), problem.Limited(file, code, limit, err.Error()))
	}
	switch {
	case errors.Is(err, ErrUnsupported):
		return huma.Error415UnsupportedMediaType(err.Error(), problem.At(file, problem.UnsupportedType, err.Error()))
	case errors.Is(err, ErrTooSmall):
		return limited(problem.ImageTooSmall, minSide)
	case errors.Is(err, ErrSideTooLong):
		return limited(problem.ImageTooLarge, maxSide)
	case errors.Is(err, ErrTooLarge):
		return at(file, problem.ImageTooLarge)
	case errors.Is(err, ErrFileTooLarge):
		return limited(problem.FileTooLarge, MaxUploadBytes)
	case errors.Is(err, ErrInvalid):
		return at(file, problem.UnreadableFile)
	case errors.Is(err, ErrTooMany):
		return limited(problem.TooMany, maxImages)
	case errors.Is(err, ErrBadOrder):
		return at("body.imageIds", problem.OrderMismatch)
	case errors.Is(err, ErrBadCrop):
		return at("body.crop", problem.BadCrop)
	}
	return nil
}

// LimitUpload enforces the upload cap on the wire. A declared
// Content-Length above the cap is answered 413 before anything is read;
// http.MaxBytesReader stops chunked or lying clients at the cap, which huma
// reports as a 413 too. Since v2.40.0 humago's GetMultipartForm wraps the
// body in its own MaxBytesReader from Operation.MaxBodyBytes, so that half
// is a backstop; the early refusal of a declared length is what huma lacks.
//
// The declared length is read from Request.ContentLength rather than the
// raw header: net/http parses the header into it for every server request
// (-1 when the length is unknown, e.g. chunked), and httptest.NewRequest
// populates it without writing the header at all.
func LimitUpload(api huma.API) func(ctx huma.Context, next func(huma.Context)) {
	return LimitBody(api, "body.file", MaxUploadBytes)
}

// LimitBody is LimitUpload with a cap of maxBytes, refused at location.
func LimitBody(api huma.API, location string, maxBytes int64) func(ctx huma.Context, next func(huma.Context)) {
	msg := fmt.Sprintf("upload larger than %d MiB", maxBytes>>20)
	return func(ctx huma.Context, next func(huma.Context)) {
		r, w := humago.Unwrap(ctx)
		if r.ContentLength > maxBytes {
			_ = huma.WriteErr(api, ctx, http.StatusRequestEntityTooLarge, msg,
				problem.Limited(location, problem.FileTooLarge, float64(maxBytes), msg))
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
		next(ctx)
	}
}
