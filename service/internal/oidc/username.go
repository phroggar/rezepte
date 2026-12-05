package oidc

import (
	"strings"
	"unicode"

	"github.com/s-frei/rezepte/service/internal/user"
)

// maxCandidate leaves room for CreateFromIdentity's longest suffix, "-" and
// six characters, within user.MaxDisplayName: the username doubles as the
// display name when the provider sends none.
const maxCandidate = user.MaxDisplayName - len("-") - 6

// usernameCandidate picks the base username and where it came from:
// preferred_username (cut at its first "@"), else the email's local part,
// else "user"; whitespace and anything not printable dropped (control and
// format characters: zero-width and bidi marks would make look-alikes), cut
// to maxCandidate runes.
func usernameCandidate(per person) (name, from string) {
	pref, _, _ := strings.Cut(per.PreferredUsername, "@")
	if n := cleanUsername(pref); n != "" {
		return n, "preferred_username"
	}
	local, _, _ := strings.Cut(per.Email, "@")
	if n := cleanUsername(local); n != "" {
		return n, "email"
	}
	return "user", "fallback"
}

// stripUnprintable drops control and format characters (zero-width and bidi
// marks make look-alikes); printable spaces stay.
func stripUnprintable(s string) string {
	return strings.Map(func(r rune) rune {
		if !unicode.IsPrint(r) {
			return -1
		}
		return r
	}, s)
}

func cleanUsername(s string) string {
	s = stripUnprintable(strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		return r
	}, s))
	if r := []rune(s); len(r) > maxCandidate {
		s = string(r[:maxCandidate])
	}
	return s
}
