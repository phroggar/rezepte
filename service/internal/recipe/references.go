package recipe

import (
	"fmt"
	"strings"

	"github.com/s-frei/rezepte/service/internal/wholeword"
)

// IngredientRef ties one word of a step's text to one ingredient of the recipe.
//
// The anchor is deliberately made of names rather than indices. Ingredients have
// no stable identity - writeChildren mints a fresh UUIDv7 for every one of them
// on every save - and a positional anchor would silently point at a neighbor
// once anything above it is deleted. A name that no longer resolves leaves the
// word as the word the author wrote, so every failure mode is "no reference"
// rather than "wrong reference".
//
// Word and Ingredient are separate so a sentence can say "Fleisch" while the
// list says "Rinderbraten". Group breaks the tie between two entries of the same
// name; nil means the group without a name.
type IngredientRef struct {
	Word           string  `json:"word" minLength:"1" maxLength:"120" doc:"The word in the step's text that names the ingredient"`
	GroupName      *string `json:"groupName" maxLength:"60" nullable:"true" doc:"Name of the ingredient group, null for the unnamed group"`
	IngredientName string  `json:"ingredientName" minLength:"1" maxLength:"120" doc:"Name of the ingredient this word points at"`
}

// Step is one preparation step and the ingredients its text points at.
type Step struct {
	Text       string          `json:"text" minLength:"1" maxLength:"2000" pattern:"\\S"`
	References []IngredientRef `json:"references" maxItems:"30" required:"false" doc:"Ingredient words of this step. A save rewrites the step: leaving this out or null removes its references, so send back what GET returned"`
	Times      []StepTime      `json:"times" maxItems:"20" required:"false" doc:"Timed phrases of this step. A save rewrites the step: leaving this out or null removes its times, so send back what GET returned"`
	Photos     []StepPhoto     `json:"photos" maxItems:"20" required:"false" doc:"Photo links of this step. A save rewrites the step: leaving this out or null removes its links, so send back what GET returned"`
}

// RefError says which reference could not be resolved and why. The handler turns
// it into a 422 whose location names the exact JSON path.
type RefError struct {
	List  string // "references", "times" or "photos"
	Step  int
	Ref   int
	Field string
	Msg   string
}

func (e *RefError) Error() string {
	return fmt.Sprintf("steps[%d].%s[%d].%s: %s", e.Step, e.List, e.Ref, e.Field, e.Msg)
}

// Location is the RFC 9457 pointer huma expects.
func (e *RefError) Location() string {
	return fmt.Sprintf("body.steps[%d].%s[%d].%s", e.Step, e.List, e.Ref, e.Field)
}

// refTarget is where a reference landed, as positions within the submitted
// document. writeChildren turns these into the ids it has just minted.
type refTarget struct {
	Group      int
	Ingredient int
}

// ResolveRefs checks that every step reference resolves and every step time
// is valid, as Create does before it writes; the import checks a whole file before creating anything.
// The error is a *RefError.
func ResolveRefs(groups []IngredientGroup, steps []Step) error {
	_, err := resolveRefs(groups, steps)
	return err
}

// resolveRefs maps every reference onto the ingredient it names.
//
// Ambiguity is refused rather than resolved: two groups sharing a name, two
// unnamed groups, or the same ingredient name twice within one group all yield
// a RefError. Taking the first match would show a quantity that is not the one
// the author meant, and a wrong quantity is worse than none.
func resolveRefs(groups []IngredientGroup, steps []Step) (map[[2]int]refTarget, error) {
	out := make(map[[2]int]refTarget)
	for si, step := range steps {
		seen := make(map[string]struct{}, len(step.References))
		for ri, ref := range step.References {
			word := strings.TrimSpace(ref.Word)
			if word == "" {
				return nil, &RefError{List: "references", Step: si, Ref: ri, Field: "word", Msg: "must not be empty"}
			}
			if _, dup := seen[word]; dup {
				return nil, &RefError{List: "references", Step: si, Ref: ri, Field: "word", Msg: fmt.Sprintf("%q is referenced twice in this step", word)}
			}
			seen[word] = struct{}{}
			if !wholeword.Contains(step.Text, word) {
				return nil, &RefError{List: "references", Step: si, Ref: ri, Field: "word", Msg: fmt.Sprintf("%q does not occur in the step's text", word)}
			}

			gi, err := findGroup(groups, ref.GroupName)
			if err != nil {
				return nil, &RefError{List: "references", Step: si, Ref: ri, Field: "groupName", Msg: err.Error()}
			}
			ii, err := findIngredient(groups[gi], strings.TrimSpace(ref.IngredientName))
			if err != nil {
				return nil, &RefError{List: "references", Step: si, Ref: ri, Field: "ingredientName", Msg: err.Error()}
			}
			out[[2]int{si, ri}] = refTarget{Group: gi, Ingredient: ii}
		}
	}
	if err := validateTimes(steps); err != nil {
		return nil, err
	}
	return out, nil
}

func findGroup(groups []IngredientGroup, name *string) (int, error) {
	want := ""
	if name != nil {
		want = strings.TrimSpace(*name)
	}
	found := -1
	for i, g := range groups {
		have := ""
		if g.Name != nil {
			have = strings.TrimSpace(*g.Name)
		}
		if have != want {
			continue
		}
		if found >= 0 {
			if want == "" {
				return 0, fmt.Errorf("the recipe has more than one unnamed group, so this reference is not unique")
			}
			return 0, fmt.Errorf("more than one group is called %q", want)
		}
		found = i
	}
	if found < 0 {
		if want == "" {
			return 0, fmt.Errorf("the recipe has no unnamed group")
		}
		return 0, fmt.Errorf("no group called %q", want)
	}
	return found, nil
}

func findIngredient(group IngredientGroup, name string) (int, error) {
	found := -1
	for i, ing := range group.Ingredients {
		if strings.TrimSpace(ing.Name) != name {
			continue
		}
		if found >= 0 {
			return 0, fmt.Errorf("%q appears more than once in this group, so this reference is not unique", name)
		}
		found = i
	}
	if found < 0 {
		return 0, fmt.Errorf("no ingredient %q in this group", name)
	}
	return found, nil
}
