// Package problem is the body of every error the API answers: RFC 9457
// problem details whose errors each name what was refused with a Code.
//
// A client picks its words by the code and never reads Message, which is
// English prose for whoever reads a log. Importing the package makes huma
// build this body for every error, its own validation errors included, and
// every 4xx carries at least one code.
package problem

import (
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/validation"
)

// Code names one reason a value is refused. The set is the enum of
// ErrorDetail.code in the OpenAPI document; a code is never renamed or
// reused, since clients hold copy for each.
type Code string

// Codes is every code, in the order the OpenAPI enum lists them: the order
// of the declarations below, each of which adds itself.
var Codes []Code

func code(name string) Code {
	if slices.Contains(Codes, Code(name)) {
		panic("problem: code declared twice: " + name)
	}
	Codes = append(Codes, Code(name))
	return Code(name)
}

// The codes. A new one is declared here and nowhere else; the clients' copy
// for it follows from the regenerated OpenAPI document.
var (
	// Invalid is a refusal with no more specific code.
	Invalid = code("invalid")
	// Required is a missing property or an empty value that must be given.
	Required = code("required")
	// Blank is text holding only whitespace.
	Blank = code("blank")
	// TooShort is text below Limit characters.
	TooShort = code("too_short")
	// TooLong is text above Limit characters.
	TooLong = code("too_long")
	// BelowMin is a number below Limit.
	BelowMin = code("below_min")
	// NotAboveMin is a number that must be greater than Limit and is not.
	NotAboveMin = code("not_above_min")
	// AboveMax is a number above Limit.
	AboveMax = code("above_max")
	// TooFew is a list with fewer than Limit items.
	TooFew = code("too_few")
	// TooMany is a list with more than Limit items.
	TooMany = code("too_many")
	// NotUnique is a list holding an item twice.
	NotUnique = code("not_unique")
	// NotOneOf is a value outside the allowed ones.
	NotOneOf = code("not_one_of")
	// NotEmail is text that is no email address.
	NotEmail = code("not_email")
	// NotURL is text that is no web address.
	NotURL = code("not_url")
	// NotDate is text that is no date, or no date and time.
	NotDate = code("not_date")
	// NotNumber is a value that is no number, or no whole one.
	NotNumber = code("not_number")
	// WrongType is a value of another JSON type than the schema's.
	WrongType = code("wrong_type")
	// UnknownField is a property the schema does not have.
	UnknownField = code("unknown_field")
	// Taken is a name somebody else already has.
	Taken = code("taken")
	// WrongPassword is a current password that does not match.
	WrongPassword = code("wrong_password")
	// InvalidCharacters is text with control or invisible characters.
	InvalidCharacters = code("invalid_characters")
	// Unreachable is an address nothing usable answered at.
	Unreachable = code("unreachable")
	// NoRecipe is a page without a recipe on it.
	NoRecipe = code("no_recipe")
	// NoRecipeInText is pasted text without a recipe in it.
	NoRecipeInText = code("no_recipe_in_text")
	// NoItems is a pasted list without an item in it.
	NoItems = code("no_items")
	// LineTooLong is a pasted list whose line Line is too long.
	LineTooLong = code("line_too_long")
	// ImageTooSmall is a picture with a side under Limit pixels.
	ImageTooSmall = code("image_too_small")
	// ImageTooLarge is a picture with a side over Limit pixels, or with
	// more pixels in all than the service decodes.
	ImageTooLarge = code("image_too_large")
	// FileTooLarge is an upload of more than Limit bytes.
	FileTooLarge = code("file_too_large")
	// UnsupportedType is a file of a format the service does not take.
	UnsupportedType = code("unsupported_type")
	// UnreadableFile is a file of a supported format that cannot be read.
	UnreadableFile = code("unreadable_file")

	// The codes of a status that says it all, set by Model when a handler
	// gives no detail of its own.

	// Unauthenticated is a request without a valid session or token (401).
	Unauthenticated = code("unauthenticated")
	// Forbidden is a request its caller may not make (403).
	Forbidden = code("forbidden")
	// NotFound is a thing that does not exist, or no longer (404), and a
	// value naming one.
	NotFound = code("not_found")
	// Conflict is a request the current state rules out (409).
	Conflict = code("conflict")
	// Gone is a link that no longer works (410).
	Gone = code("gone")
	// RequestTooLarge is a body over the size the service reads (413).
	RequestTooLarge = code("request_too_large")
	// RateLimited is one attempt too many for now (429).
	RateLimited = code("rate_limited")

	// NotAllowed is a valid value this thing or this caller cannot have.
	NotAllowed = code("not_allowed")
	// NothingToChange is a change that names nothing to change.
	NothingToChange = code("nothing_to_change")
	// NeedsExactlyOne is several alternatives of which none or more than
	// one was given, or a count that must be one.
	NeedsExactlyOne = code("needs_exactly_one")
	// RangeReversed is a range whose end lies before its start.
	RangeReversed = code("range_reversed")
	// RangeTooLong is a range of more than Limit days.
	RangeTooLong = code("range_too_long")
	// StaleLink is a step's link, time or photo that does not fit its text.
	StaleLink = code("stale_link")
	// UnknownPhoto is a photo id that is not one the caller may attach.
	UnknownPhoto = code("unknown_photo")
	// OrderMismatch is an order that does not list every item exactly once.
	OrderMismatch = code("order_mismatch")
	// BadCrop is a crop that is no square inside the picture, or too small.
	BadCrop = code("bad_crop")
	// NeedsTLS is credentials that would travel over a plain connection.
	NeedsTLS = code("needs_tls")

	// The refusals of a request as a whole that a status alone does not
	// tell apart.

	// BadCredentials is a sign-in with a wrong username or password.
	BadCredentials = code("bad_credentials")
	// TokenRequired is an operation only an API token may call.
	TokenRequired = code("token_required")
	// SessionOnly is an operation an API token may not call.
	SessionOnly = code("session_only")
	// ScopeMissing is an API token without a scope the operation needs.
	ScopeMissing = code("scope_missing")
	// RoleRequired is an operation for a higher role than the caller's.
	RoleRequired = code("role_required")
	// OriginNotAllowed is a write from another origin than the instance's.
	OriginNotAllowed = code("origin_not_allowed")
	// LinkExpired is a signed or one-time link that is unknown, used or past.
	LinkExpired = code("link_expired")
	// Locked is a recipe its author has locked against the caller.
	Locked = code("locked")
	// NotAuthor is a comment only its writer, or an admin, may touch.
	NotAuthor = code("not_author")
	// OwnRecipe is something nobody does to a recipe of their own.
	OwnRecipe = code("own_recipe")
	// SharingOff is public sharing switched off for the instance.
	SharingOff = code("sharing_off")
	// SharingNotAllowed is public sharing withdrawn from the caller.
	SharingNotAllowed = code("sharing_not_allowed")
	// AlreadyShared is a recipe the caller already has a public link for.
	AlreadyShared = code("already_shared")
	// AlreadyAdded is a photo that is in the recipe photos already.
	AlreadyAdded = code("already_added")
	// OwnerProtected is a change to the superadmin's account by another.
	OwnerProtected = code("owner_protected")
	// CannotDeleteSelf is the caller deleting their own account.
	CannotDeleteSelf = code("cannot_delete_self")
	// OwnAddress is the caller's own address sent where another's belongs.
	OwnAddress = code("own_address")
	// NoPendingAddress is a confirmation asked for with nothing to confirm.
	NoPendingAddress = code("no_pending_address")
	// MailOff is a mail asked for on an instance that sends none.
	MailOff = code("mail_off")
	// AIOff is a scan asked for on an instance without an AI model.
	AIOff = code("ai_off")
	// AIRefused is a request the AI model's provider refused.
	AIRefused = code("ai_refused")
	// AITimeout is an AI model that stopped answering.
	AITimeout = code("ai_timeout")
	// AICut is an AI model's answer that broke off at its length limit.
	AICut = code("ai_cut")
	// NeedsPassword is a sign-in method removed from an account that has
	// no password to fall back on.
	NeedsPassword = code("needs_password")
	// EnvLocked is a setting the server's environment decides.
	EnvLocked = code("env_locked")
	// PublicURLMissing is a feature that needs REZEPTE_PUBLIC_URL set.
	PublicURLMissing = code("public_url_missing")
	// SessionEnded is a kept account whose session on the device is over.
	SessionEnded = code("session_ended")
	// ActiveAccount is the signed-in account where another one belongs.
	ActiveAccount = code("active_account")
)

// byStatus is the code of an error that carries no detail: its status.
var byStatus = map[int]Code{
	http.StatusUnauthorized:          Unauthenticated,
	http.StatusForbidden:             Forbidden,
	http.StatusNotFound:              NotFound,
	http.StatusConflict:              Conflict,
	http.StatusGone:                  Gone,
	http.StatusRequestEntityTooLarge: RequestTooLarge,
	http.StatusUnsupportedMediaType:  UnsupportedType,
	http.StatusTooManyRequests:       RateLimited,
}

// Schema makes the code an enum in the OpenAPI document.
func (Code) Schema(huma.Registry) *huma.Schema {
	enum := make([]any, len(Codes))
	for i, c := range Codes {
		enum[i] = string(c)
	}
	return &huma.Schema{Type: huma.TypeString, Enum: enum, Description: "What was refused; stable, and what a client picks its message by"}
}

// ErrorDetail is one refused value.
type ErrorDetail struct {
	Code     Code     `json:"code"`
	Limit    *float64 `json:"limit,omitempty" doc:"The bound the value broke: characters, items or the number itself"`
	Line     int      `json:"line,omitempty" doc:"The 1-based line of the text the code is about"`
	Message  string   `json:"message,omitempty" doc:"The refusal in English, for a person reading a log; it may change, so never branch on it"`
	Location string   `json:"location,omitempty" doc:"Where the error occurred, e.g. 'body.items[3].tags' or 'path.thing-id'"`
	Value    any      `json:"value,omitempty" doc:"The value at the given location"`
	PageText string   `json:"pageText,omitempty" doc:"With no_recipe: the visible text of the page, whitespace folded, at most 20000 characters, for an AI to write the recipe from"`
}

func (d *ErrorDetail) Error() string { return d.Message }

// At is a refusal of the value at location, e.g. "body.username".
func At(location string, code Code, message string) *ErrorDetail {
	return &ErrorDetail{Code: code, Message: message, Location: location}
}

// Limited is At with the bound the value broke.
func Limited(location string, code Code, limit float64, message string) *ErrorDetail {
	return &ErrorDetail{Code: code, Limit: &limit, Message: message, Location: location}
}

// ErrorModel is huma's ErrorModel with coded details. The fields and their
// tags are huma's, so the document reads as it did.
type ErrorModel struct {
	Type     string         `json:"type,omitempty" format:"uri" default:"about:blank" example:"https://example.com/errors/example" doc:"A URI reference to human-readable documentation for the error."`
	Title    string         `json:"title,omitempty" example:"Bad Request" doc:"A short, human-readable summary of the problem type. This value should not change between occurrences of the error."`
	Status   int            `json:"status,omitempty" example:"400" doc:"HTTP status code"`
	Detail   string         `json:"detail,omitempty" example:"Property foo is required but is missing." doc:"A human-readable explanation specific to this occurrence of the problem."`
	Instance string         `json:"instance,omitempty" format:"uri" example:"https://example.com/error-log/abc123" doc:"A URI reference that identifies the specific occurrence of the problem."`
	Errors   []*ErrorDetail `json:"errors,omitempty" doc:"Optional list of individual error details"`
}

func (e *ErrorModel) Error() string { return e.Detail }

// GetStatus is the HTTP status the error answers with.
func (e *ErrorModel) GetStatus() int { return e.Status }

// ContentType turns the JSON content types into their problem flavors.
func (e *ErrorModel) ContentType(ct string) string { return (&huma.ErrorModel{}).ContentType(ct) }

func init() { huma.NewError = New }

// New is huma.NewError; see Model.
func New(status int, msg string, errs ...error) huma.StatusError { return Model(status, msg, errs...) }

// Coded is an error of status about the request as a whole, with the code
// that says which refusal it is where the status alone does not.
func Coded(status int, code Code, msg string) huma.StatusError {
	return Model(status, msg, &ErrorDetail{Code: code, Message: msg})
}

// Refuse is a 422 that names no field, with the code that says why.
func Refuse(code Code, msg string) huma.StatusError {
	return Model(http.StatusUnprocessableEntity, msg, &ErrorDetail{Code: code, Message: msg})
}

// Model is the body for status, with one coded detail per error: an
// ErrorDetail keeps its code, huma's own validation errors are translated,
// and anything else is Invalid. No 4xx leaves without a code: one given no
// detail takes the code of its status. A 422 has no such code - its status
// says only that something was refused - so a handler must name it, and one
// that does not panics under go test, where every handler test reaches it,
// and reads Invalid in production.
func Model(status int, msg string, errs ...error) *ErrorModel {
	details := make([]*ErrorDetail, 0, len(errs))
	for _, err := range errs {
		var own *ErrorDetail
		var humas huma.ErrorDetailer
		switch {
		case err == nil:
		case errors.As(err, &own):
			details = append(details, own)
		case errors.As(err, &humas):
			details = append(details, FromHuma(humas.ErrorDetail()))
		default:
			details = append(details, &ErrorDetail{Code: Invalid, Message: err.Error()})
		}
	}
	if len(details) == 0 && status >= 400 && status < 500 {
		code, ok := byStatus[status]
		if !ok {
			if status == http.StatusUnprocessableEntity && testing.Testing() {
				panic("problem: a 422 without a coded detail: " + msg)
			}
			code = Invalid
		}
		details = append(details, &ErrorDetail{Code: code, Message: msg})
	}
	return &ErrorModel{Status: status, Title: http.StatusText(status), Detail: msg, Errors: details}
}

// rule ties a schema keyword to the message huma refuses with and the code
// that names it. format is one of huma's exported message variables, read
// when it is matched, so a reworded message still matches.
type rule struct {
	// keyword is the JSON Schema keyword, with its value for type and format.
	keyword string
	format  *string
	code    Code
	// arg says what the message's one verb holds.
	arg arg
}

type arg int

const (
	argNone arg = iota
	argLimit
	argProperty
	argPattern
)

var rules = []rule{
	{"required", &validation.MsgExpectedRequiredProperty, Required, argProperty},
	{"additionalProperties", &validation.MsgUnexpectedProperty, UnknownField, argNone},
	{"minLength", &validation.MsgExpectedMinLength, TooShort, argLimit},
	{"maxLength", &validation.MsgExpectedMaxLength, TooLong, argLimit},
	{"minimum", &validation.MsgExpectedMinimumNumber, BelowMin, argLimit},
	{"exclusiveMinimum", &validation.MsgExpectedExclusiveMinimumNumber, NotAboveMin, argLimit},
	{"maximum", &validation.MsgExpectedMaximumNumber, AboveMax, argLimit},
	{"minItems", &validation.MsgExpectedMinItems, TooFew, argLimit},
	{"maxItems", &validation.MsgExpectedMaxItems, TooMany, argLimit},
	{"uniqueItems", &validation.MsgExpectedArrayItemsUnique, NotUnique, argNone},
	{"enum", &validation.MsgExpectedOneOf, NotOneOf, argNone},
	{"pattern", &validation.MsgExpectedMatchPattern, Invalid, argPattern},
	{"format:email", &validation.MsgExpectedRFC5322Email, NotEmail, argNone},
	{"format:email", &validation.MsgExpectedRFC5322EmailBare, NotEmail, argNone},
	{"format:uri", &validation.MsgExpectedRFC3986URI, NotURL, argNone},
	{"format:uri", &validation.MsgExpectedRFC3986AbsoluteURI, NotURL, argNone},
	{"format:date", &validation.MsgExpectedRFC3339Date, NotDate, argNone},
	{"format:date-time", &validation.MsgExpectedRFC3339DateTime, NotDate, argNone},
	{"type:number", &validation.MsgExpectedNumber, NotNumber, argNone},
	{"type:integer", &validation.MsgExpectedInteger, NotNumber, argNone},
	{"type:string", &validation.MsgExpectedString, WrongType, argNone},
	{"type:boolean", &validation.MsgExpectedBoolean, WrongType, argNone},
	{"type:array", &validation.MsgExpectedArray, WrongType, argNone},
	{"type:object", &validation.MsgExpectedObject, WrongType, argNone},
}

// patterns names what each pattern in the API's schemas refuses. A pattern
// missing here reads as Invalid; the wiring test fails on one.
var patterns = map[string]Code{
	`\S`:                   Blank,
	`^https?://`:           NotURL,
	`^https?://[^/?#\s]+$`: NotURL,
	`^/recipes/`:           Invalid,
}

// Covers reports whether a refusal by keyword has a code: a JSON Schema
// keyword, "type:<type>" or "format:<format>".
func Covers(keyword string) bool {
	for _, r := range rules {
		if r.keyword == keyword {
			return true
		}
	}
	return false
}

// CoversPattern reports whether pattern has a code of its own.
func CoversPattern(pattern string) bool {
	_, ok := patterns[pattern]
	return ok
}

// match reports whether msg is the rule's message, and what its verb holds.
func (r rule) match(msg string) (string, bool) {
	before, after, verb := strings.Cut(*r.format, "%")
	if !verb {
		return "", msg == before
	}
	after = after[1:] // the verb's letter
	if len(msg) < len(before)+len(after) || !strings.HasPrefix(msg, before) || !strings.HasSuffix(msg, after) {
		return "", false
	}
	return msg[len(before) : len(msg)-len(after)], true
}

func ruleFor(msg string) (*rule, string) {
	for i := range rules {
		if arg, ok := rules[i].match(msg); ok {
			return &rules[i], arg
		}
	}
	return nil, ""
}

// FromHuma names a huma validation error, for New and for a caller that
// runs huma.Validate itself. This is the one place huma's
// messages are read: each is matched against the variable huma built it
// from, never against a copy of its text. What huma refuses outside its
// schema validation (a malformed body, a query value of the wrong type)
// has no variable and reads as Invalid.
func FromHuma(d *huma.ErrorDetail) *ErrorDetail {
	out := &ErrorDetail{Code: Invalid, Message: d.Message, Location: d.Location, Value: d.Value}
	r, arg := ruleFor(d.Message)
	if r == nil {
		return out
	}
	out.Code = r.code
	switch r.arg {
	case argNone:
	case argLimit:
		if limit, err := strconv.ParseFloat(arg, 64); err == nil {
			out.Limit = &limit
		}
	case argProperty:
		// The location names the missing property, as every other error
		// names the value it is about, not the object it is missing from.
		out.Location = strings.TrimPrefix(d.Location+"."+arg, ".")
	case argPattern:
		if code, ok := patterns[arg]; ok {
			out.Code = code
		}
	}
	return out
}
