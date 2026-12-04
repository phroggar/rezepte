package httpserver_test

import (
	"reflect"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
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
// scalar).
func TestResponseNullsAreDocumented(t *testing.T) {
	api := newFullApp(t).srv.API()
	reg := api.OpenAPI().Components.Schemas
	responses, _ := contractSchemas(api)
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
		if typ != nil && typ.Kind() == reflect.Struct {
			for _, f := range reflect.VisibleFields(typ) {
				field, opts, _ := strings.Cut(f.Tag.Get("json"), ",")
				prop := s.Properties[field]
				if f.Anonymous || !f.IsExported() || prop == nil || f.Type.Kind() != reflect.Pointer ||
					strings.Contains(opts, "omit") || f.Type.Implements(provider) {
					continue
				}
				if !prop.Nullable {
					t.Errorf("%s.%s is a pointer the document calls never null; use recipe.OrNull or nullable:\"true\"", name, field)
				}
			}
		}
	}
}
