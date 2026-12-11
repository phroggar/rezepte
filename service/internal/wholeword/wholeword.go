// Package wholeword finds a word in a step's text where it stands as a whole
// word, by the rule wordPattern in frontend/src/lib/recipe/references.ts
// draws. Links, times and photo phrases are anchored this way.
package wholeword

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// Contains reports whether word occurs in text as a whole word.
//
// Go's regexp \b is ASCII-only, which would break on "Öl" and "Äpfel" - not an
// edge case in a German recipe book - so the boundaries are checked against
// unicode.IsLetter and IsNumber instead. IsNumber is \p{N}, the class
// wordPattern in frontend/src/lib/recipe/references.ts draws its boundaries
// with, so both sides agree next to "½" too: a time "1" in "1½ Stunden" is
// refused here because the frontend could never draw it.
// A hyphen between two letters joins them, so "Zucker" is not found in
// "Vanillin-Zucker"; "Zwiebel- und" and "1-2" keep it a boundary.
func Contains(text, word string) bool { return Index(text, word) >= 0 }

// Index is the byte offset of the first whole-word occurrence of word in
// text, or -1.
func Index(text, word string) int {
	if word == "" {
		return -1
	}
	for off := 0; off <= len(text)-len(word); {
		i := strings.Index(text[off:], word)
		if i < 0 {
			return -1
		}
		i += off
		if !alnumBefore(text, i) && !alnumAt(text, i+len(word)) {
			return i
		}
		off = i + 1
	}
	return -1
}

// alnumBefore reports whether the word starting at byte i continues to its
// left: a letter or digit there, or a hyphen joining a letter to the word's
// own first letter ("Vanillin-Zucker" is one word), the rule wordPattern
// draws boundaries by.
func alnumBefore(s string, i int) bool {
	if i <= 0 {
		return false
	}
	r, n := utf8.DecodeLastRuneInString(s[:i])
	if r == '-' {
		prev, _ := utf8.DecodeLastRuneInString(s[:i-n])
		first, _ := utf8.DecodeRuneInString(s[i:])
		return unicode.IsLetter(prev) && unicode.IsLetter(first)
	}
	return isWordRune(r)
}

// alnumAt reports whether the word ending at byte i continues to its right,
// by the same rule as alnumBefore.
func alnumAt(s string, i int) bool {
	if i >= len(s) {
		return false
	}
	r, n := utf8.DecodeRuneInString(s[i:])
	if r == '-' {
		next, _ := utf8.DecodeRuneInString(s[i+n:])
		last, _ := utf8.DecodeLastRuneInString(s[:i])
		return unicode.IsLetter(last) && unicode.IsLetter(next)
	}
	return isWordRune(r)
}

func isWordRune(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }
