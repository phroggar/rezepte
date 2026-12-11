package mcpserver

import (
	"fmt"
	"reflect"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/jsonschema-go/jsonschema"
)

// inputs holds the tools whose input schema is built here rather than
// inferred by the SDK: tool name to builder. A tool whose inferred schema
// would break the rule below needs an entry; TestToolSchemasFollowTheRule
// fails when one is missing.
//
// The rule: a schema says exactly what the tool takes, so a model can only
// call it correctly. No $ref, which a client may not follow; no "null" where
// a field is simply left out, since a model offered null sends it; and every
// bound in the schema, so the SDK refuses a bad call naming the field.
var inputs = map[string]func(api huma.API) (*jsonschema.Schema, error){}

// input builds In's schema the way the SDK would infer it, without "null"
// on optional fields, then lets tune add the bounds struct tags cannot carry.
func input[In any](tune func(p map[string]*jsonschema.Schema)) func(huma.API) (*jsonschema.Schema, error) {
	return func(huma.API) (*jsonschema.Schema, error) {
		s, err := jsonschema.For[In](nil)
		if err != nil {
			return nil, fmt.Errorf("infer %s: %w", reflect.TypeFor[In](), err)
		}
		dropNull(s)
		if tune != nil {
			tune(s.Properties)
		}
		return s, nil
	}
}

// dropNull turns every ["null", X] type into X. jsonschema-go offers null
// for each slice and pointer, but here an absent field already means unset.
func dropNull(s *jsonschema.Schema) {
	if len(s.Types) == 2 && s.Types[0] == "null" {
		s.Type, s.Types = s.Types[1], nil
	}
	for _, p := range s.Properties {
		dropNull(p)
	}
	if s.Items != nil {
		dropNull(s.Items)
	}
}

// buildInputs builds and resolves every entry of inputs once, so a broken
// schema stops the boot instead of panicking in mcp.AddTool on the first
// request that registers its tool.
func buildInputs(api huma.API) (map[string]*jsonschema.Schema, error) {
	out := make(map[string]*jsonschema.Schema, len(inputs))
	for name, build := range inputs {
		s, err := build(api)
		if err != nil {
			return nil, fmt.Errorf("%s schema: %w", name, err)
		}
		if err := resolveAsAddTool(s); err != nil {
			return nil, fmt.Errorf("resolve %s schema: %w", name, err)
		}
		out[name] = s
	}
	return out, nil
}
