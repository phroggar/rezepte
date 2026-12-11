package wholeword

import "testing"

func TestContainsRespectsUnicodeBoundaries(t *testing.T) {
	cases := []struct {
		text, word string
		want       bool
	}{
		{"Fleisch in Öl anbraten.", "Öl", true},
		{"Äpfel schälen.", "Äpfel", true},
		{"Kartoffeln in Salzwasser kochen.", "Salz", false},
		{"Zwiebel- und Gurkenstreifen belegen.", "Zwiebel", true},
		{"Brötchen einweichen.", "Ei", false},
		{"Zwiebelöl kalt pressen.", "Zwiebel", false},                 // ö abuts the word on the right
		{"Röstzwiebel darüberstreuen.", "zwiebel", false},             // case-sensitive AND 'st' prefix abuts on the left
		{"Kartoffelöl für Salzwasser verwenden.", "Kartoffel", false}, // ö abuts on the right, strengthens first discriminator
		{"1½ Stunden backen.", "1", false},                            // ½ is \p{N}, as in the frontend's wordPattern
		{"Zucker und Vanillin-Zucker verrühren.", "Vanillin-Zucker", true},
		{"Vanillin-Zucker verrühren.", "Zucker", false},   // a hyphen between letters joins them
		{"Vanillin-Zucker verrühren.", "Vanillin", false}, // on either side
		{"1-2 Stunden ruhen lassen.", "2 Stunden", true},  // digits keep the hyphen a boundary
		{"Eier-Milch-Mischung gießen.", "Milch", false},
		{"Zucker- und Salz mischen.", "Zucker", true}, // a trailing hyphen ends the word
		{"Type-405 Mehl sieben.", "405", true},        // a digit beside the hyphen keeps it a boundary
		{"a-\U0001D400 b", "\U0001D400", false},       // a letter outside the BMP joins like any other
	}
	for _, c := range cases {
		if got := Contains(c.text, c.word); got != c.want {
			t.Errorf("Contains(%q, %q) = %v, want %v", c.text, c.word, got, c.want)
		}
	}
}
