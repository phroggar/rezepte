package shopping_test

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	"github.com/s-frei/rezepte/service/internal/shopping"
)

// scaleRow is one vector of testdata/scale.json, which
// frontend/src/lib/recipe/scale.test.ts reads too, so the Go port and the
// browser's scale.ts are held to the same table.
type scaleRow struct {
	Quantity float64 `json:"quantity"`
	From     float64 `json:"from"`
	To       float64 `json:"to"`
	Want     float64 `json:"want"`
}

func scaleVectors(t *testing.T) (v struct{ Scale, Round, Scaled []scaleRow }) {
	t.Helper()
	b, err := os.ReadFile("testdata/scale.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Scale) == 0 || len(v.Round) == 0 || len(v.Scaled) == 0 {
		t.Fatal("testdata/scale.json lost a table")
	}
	return v
}

func TestScaleVectors(t *testing.T) {
	v := scaleVectors(t)
	for _, r := range v.Scale {
		if got := shopping.ScaleQuantity(r.Quantity, r.From, r.To); math.Abs(got-r.Want) > 1e-9 {
			t.Errorf("ScaleQuantity(%v, %v→%v) = %v, want %v", r.Quantity, r.From, r.To, got, r.Want)
		}
	}
	for _, r := range v.Round {
		if got := shopping.RoundScaled(r.Quantity); math.Abs(got-r.Want) > 1e-9 {
			t.Errorf("RoundScaled(%v) = %v, want %v", r.Quantity, got, r.Want)
		}
	}
	for _, r := range v.Scaled {
		if got := shopping.Scaled(r.Quantity, r.From, r.To); math.Abs(got-r.Want) > 1e-9 {
			t.Errorf("Scaled(%v, %v→%v) = %v, want %v", r.Quantity, r.From, r.To, got, r.Want)
		}
	}
}

func TestBaselineKeepsTypedQuantity(t *testing.T) {
	// Exact, not within a tolerance: at the recipe's own servings nothing
	// may round or multiply what the author typed.
	for _, q := range []float64{1.1, 12.5, 0.125, 1.33} {
		if got := shopping.Scaled(q, 4, 4); got != q {
			t.Errorf("Scaled(%v, 4→4) = %v", q, got)
		}
	}
}
