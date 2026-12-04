package shopping_test

import (
	"testing"

	"github.com/s-frei/rezepte/service/internal/shopping"
)

func TestParseFree(t *testing.T) {
	cases := []struct {
		in   string
		q    *float64
		unit *string
		name string
		note *string
	}{
		{"Milch", nil, nil, "Milch", nil},
		{"2 l Milch", new(float64(2)), new("l"), "Milch", nil},
		{"1,5 kg Kartoffeln", new(1.5), new("kg"), "Kartoffeln", nil},
		{"3 Zitronen", new(float64(3)), nil, "Zitronen", nil},
		{"  2 cups flour ", new(float64(2)), new("cups"), "flour", nil},
		{"500g Mehl", new(float64(500)), new("g"), "Mehl", nil},
		{"3Zitronen", new(float64(3)), nil, "Zitronen", nil},
		{"2 Dosen Tomaten", new(float64(2)), new("Dosen"), "Tomaten", nil},
		{"3 Zehen Knoblauch", new(float64(3)), new("Zehen"), "Knoblauch", nil},
		{"3 Gurken", new(float64(3)), nil, "Gurken", nil},
		{"2 cup flour", new(float64(2)), new("cup"), "flour", nil},
		{"1 fl oz rum", new(float64(1)), new("fl oz"), "rum", nil},
		{"Basilikum im Topf, nicht geschnitten – der hält länger", nil, nil, "Basilikum im Topf", new("nicht geschnitten – der hält länger")},
		{"Milch - fettarm", nil, nil, "Milch", new("fettarm")},
		{"500 g Rinderhackfleisch (vom Metzger)", new(float64(500)), new("g"), "Rinderhackfleisch", new("vom Metzger")},
		{"Mehl (Type 405), fein", nil, nil, "Mehl (Type 405)", new("fein")},
		{"Self-raising flour", nil, nil, "Self-raising flour", nil},
		{"(Notiz)", nil, nil, "(Notiz)", nil},
	}
	for _, c := range cases {
		it := shopping.ParseFree(c.in)
		q, u, n, note := it.Quantity, it.Unit, it.Name, it.Note
		if !sameNum(q, c.q) || !sameStr(u, c.unit) || n != c.name || !sameStr(note, c.note) {
			t.Errorf("%q → %v %v %q %v", c.in, q, u, n, note)
		}
	}
}

func sameNum(a, b *float64) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}
func sameStr(a, b *string) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}
