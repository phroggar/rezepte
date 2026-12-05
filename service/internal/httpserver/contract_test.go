package httpserver_test

import (
	"encoding/json"
	"net/http"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"

	"github.com/s-frei/rezepte/service/internal/user"
)

// schemaRefs collects the component names s reaches, following $ref into
// the registry, so a body's nested types count as part of the body.
func schemaRefs(reg huma.Registry, s *huma.Schema, seen map[string]bool) {
	if s == nil {
		return
	}
	if s.Ref != "" {
		name := strings.TrimPrefix(s.Ref, "#/components/schemas/")
		if seen[name] {
			return
		}
		seen[name] = true
		schemaRefs(reg, reg.SchemaFromRef(s.Ref), seen)
	}
	schemaRefs(reg, s.Items, seen)
	for _, p := range s.Properties {
		schemaRefs(reg, p, seen)
	}
	for _, group := range [][]*huma.Schema{s.OneOf, s.AnyOf, s.AllOf} {
		for _, sub := range group {
			schemaRefs(reg, sub, seen)
		}
	}
	if extra, ok := s.AdditionalProperties.(*huma.Schema); ok {
		schemaRefs(reg, extra, seen)
	}
}

// contractSchemas splits the document's components into those a response
// reaches and those a request reaches; a type can be in both.
func contractSchemas(api huma.API) (responses, requests map[string]bool) {
	reg := api.OpenAPI().Components.Schemas
	responses, requests = map[string]bool{}, map[string]bool{}
	for _, item := range api.OpenAPI().Paths {
		for _, op := range []*huma.Operation{item.Get, item.Put, item.Post, item.Delete, item.Patch} {
			if op == nil {
				continue
			}
			for _, r := range op.Responses {
				for _, mt := range r.Content {
					schemaRefs(reg, mt.Schema, responses)
				}
			}
			if op.RequestBody != nil {
				for _, mt := range op.RequestBody.Content {
					schemaRefs(reg, mt.Schema, requests)
				}
			}
			for _, p := range op.Parameters {
				schemaRefs(reg, p.Schema, requests)
			}
		}
	}
	return responses, requests
}

// TestResponseNullsAreDocumented pins the rule in architecture/api.mdx: a
// response field that can be null on the wire says so in the document. A
// pointer field without omitempty marshals as null; huma documents a pointer
// to a struct as a bare $ref, which a generated client reads as never null,
// so such a field must be recipe.OrNull (or carry nullable:"true" for a
// scalar). A response array is never null: services build empty slices, and
// the field carries nullable:"false" so the document says so too. Arrays of
// types a request shares stay nullable, since a request may send null; an
// omitempty field is absent rather than null.
func TestResponseNullsAreDocumented(t *testing.T) {
	api := newFullApp(t).srv.API()
	reg := api.OpenAPI().Components.Schemas
	responses, requests := contractSchemas(api)
	provider := reflect.TypeFor[huma.SchemaProvider]()
	for name := range responses {
		if name == "ErrorModel" {
			continue
		}
		s := reg.SchemaFromRef("#/components/schemas/" + name)
		typ := reg.TypeFromRef("#/components/schemas/" + name)
		for typ != nil && typ.Kind() == reflect.Pointer {
			typ = typ.Elem()
		}
		if typ == nil || typ.Kind() != reflect.Struct {
			continue
		}
		for _, f := range reflect.VisibleFields(typ) {
			field, opts, _ := strings.Cut(f.Tag.Get("json"), ",")
			prop := s.Properties[field]
			if f.Anonymous || !f.IsExported() || prop == nil || strings.Contains(opts, "omit") || f.Type.Implements(provider) {
				continue
			}
			switch {
			case f.Type.Kind() == reflect.Pointer && !prop.Nullable:
				t.Errorf("%s.%s is a pointer the document calls never null; use recipe.OrNull or nullable:\"true\"", name, field)
			case f.Type.Kind() == reflect.Slice && prop.Nullable && !requests[name]:
				t.Errorf("%s.%s is a response array the document calls nullable; tag it nullable:\"false\"", name, field)
			}
		}
	}
}

// servedDocument is the committed docs/user/public/openapi.json, which CI
// regenerates from the binary and diffs, so it holds every operation main
// registers; newFullApp leaves several packages out.
func servedDocument(t *testing.T) (doc struct {
	Paths map[string]map[string]struct {
		Responses map[string]struct {
			Content map[string]struct{ Schema map[string]any }
		}
	}
	Components struct {
		Schemas map[string]struct{ Properties map[string]map[string]any }
	}
}) {
	t.Helper()
	b, err := os.ReadFile("../../../docs/user/public/openapi.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	return doc
}

// TestTopLevelArraysAreNotNull extends the rule above to a body that is
// itself an array (`Body []T`), which no component schema holds: its field
// on the output struct carries nullable:"false".
func TestTopLevelArraysAreNotNull(t *testing.T) {
	for path, item := range servedDocument(t).Paths {
		for method, op := range item {
			for code, r := range op.Responses {
				typ, _ := r.Content["application/json"].Schema["type"].([]any)
				if slices.Contains(typ, any("array")) && slices.Contains(typ, any("null")) {
					t.Errorf("%s %s %s answers an array the document calls nullable; tag the Body field nullable:\"false\"", method, path, code)
				}
			}
		}
	}
}

// TestColorsAreThePalette holds every `color` in the document, request or
// response, to the enum of user.Colors, so a client can rely on a palette
// token wherever a person is shown.
func TestColorsAreThePalette(t *testing.T) {
	want := make([]any, len(user.Colors))
	for i, c := range user.Colors {
		want[i] = string(c)
	}
	checked := 0
	for name, s := range servedDocument(t).Components.Schemas {
		if p := s.Properties["color"]; p != nil {
			checked++
			if !reflect.DeepEqual(p["enum"], want) {
				t.Errorf("%s.color has enum %v, want user.Colors %v", name, p["enum"], want)
			}
		}
	}
	if checked < 10 {
		t.Fatalf("found only %d color fields; the walk no longer reaches them", checked)
	}
}

// nullArrays reports every place in v where the document promises an array
// and the answer holds null.
func nullArrays(reg huma.Registry, s *huma.Schema, v any, at string) []string {
	if s == nil {
		return nil
	}
	if s.Ref != "" {
		s = reg.SchemaFromRef(s.Ref)
	}
	switch v := v.(type) {
	case nil:
		if s.Type == "array" && !s.Nullable {
			return []string{at}
		}
	case map[string]any:
		var out []string
		for k, p := range s.Properties {
			if sub, ok := v[k]; ok {
				out = append(out, nullArrays(reg, p, sub, at+"."+k)...)
			}
		}
		return out
	case []any:
		var out []string
		for i, sub := range v {
			out = append(out, nullArrays(reg, s.Items, sub, at+"["+string(rune('0'+i%10))+"]")...)
		}
		return out
	}
	return nil
}

// TestEmptyListsAreNotNull calls every GET without path parameters on an
// empty instance - the case where a `var out []T` that never sees an append
// would leak null - and holds each answer to the document's arrays.
func TestEmptyListsAreNotNull(t *testing.T) {
	app := newFullApp(t)
	cookie := app.loginAdmin(t)
	api := app.srv.API()
	reg := api.OpenAPI().Components.Schemas
	checked := 0
	for path, item := range api.OpenAPI().Paths {
		if item.Get == nil || strings.Contains(path, "{") {
			continue
		}
		ok := item.Get.Responses["200"]
		if ok == nil || ok.Content["application/json"] == nil {
			continue
		}
		rec := app.get(path, cookie)
		if rec.Code != http.StatusOK {
			continue
		}
		var body any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Errorf("GET %s: %v", path, err)
			continue
		}
		checked++
		for _, at := range nullArrays(reg, ok.Content["application/json"].Schema, body, path) {
			t.Errorf("GET %s: %s is null, the document says array", path, at)
		}
	}
	if checked < 10 {
		t.Fatalf("checked only %d answers; the walk no longer reaches the list operations", checked)
	}
}

// TestNullableEnumsListNull pins nullInEnum on the committed document, which
// holds every operation main registers: a schema that admits null and has an
// enum lists null in it, or a client generated from the document refuses a
// null the API sends.
func TestNullableEnumsListNull(t *testing.T) {
	b, err := os.ReadFile("../../../docs/user/public/openapi.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc any
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	var walk func(v any, at string)
	walk = func(v any, at string) {
		switch v := v.(type) {
		case map[string]any:
			types, _ := v["type"].([]any)
			enum, _ := v["enum"].([]any)
			if slices.Contains(types, any("null")) && len(enum) > 0 && !slices.Contains(enum, nil) {
				t.Errorf("%s admits null but its enum %v does not list it", at, enum)
			}
			for k, sub := range v {
				walk(sub, at+"/"+k)
			}
		case []any:
			for _, sub := range v {
				walk(sub, at)
			}
		}
	}
	walk(doc, "#")
}
