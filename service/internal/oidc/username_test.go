package oidc

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestUsernameCandidate(t *testing.T) {
	long := strings.Repeat("ä", 80)
	for _, tc := range []struct {
		pref, email, name, from string
	}{
		{pref: "lena", name: "lena", from: "preferred_username"},
		{pref: "lena@contoso.com", name: "lena", from: "preferred_username"},
		{pref: "@contoso.com", email: "lena@x", name: "lena", from: "email"},
		{email: "lena.huber@x", name: "lena.huber", from: "email"},
		{pref: "  ", name: "user", from: "fallback"},
		{pref: "a b\tc", name: "abc", from: "preferred_username"},
		{pref: long, name: strings.Repeat("ä", maxCandidate), from: "preferred_username"},
		{pref: "\u0000", email: "lena@x", name: "lena", from: "email"},
		{pref: "an\u200bna", name: "anna", from: "preferred_username"},
		{pref: "an\u202ean\u2066n\u2069a\u200d", name: "ananna", from: "preferred_username"},
	} {
		name, from := usernameCandidate(person{PreferredUsername: tc.pref, Email: tc.email})
		if name != tc.name || from != tc.from {
			t.Errorf("pref %q email %q: %q/%s, want %q/%s", tc.pref, tc.email, name, from, tc.name, tc.from)
		}
		if n := utf8.RuneCountInString(name); n > maxCandidate {
			t.Errorf("pref %q: %d runes", tc.pref, n)
		}
	}
}
