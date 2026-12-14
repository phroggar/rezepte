// Package demo fills an empty Rezepte instance with the sample recipes and
// their photos, so documentation screenshots and manual testing have
// realistic data. A sample set with embedded photos gets those; a set
// without any gets deterministic placeholders instead. It writes only
// through the domain services and only when the recipes table is empty.
package demo

import (
	"bytes"
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/s-frei/rezepte/service/internal/auth"
	"github.com/s-frei/rezepte/service/internal/db"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/ingredient"
	"github.com/s-frei/rezepte/service/internal/mealplan"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/settings"
	"github.com/s-frei/rezepte/service/internal/share"
	"github.com/s-frei/rezepte/service/internal/shopping"
	"github.com/s-frei/rezepte/service/internal/user"
)

// Credentials of the admin --demo creates when REZEPTE_ADMIN_PASSWORD is
// unset and the users table is empty.
const (
	AdminUser     = "demo"
	AdminPassword = "demo1234"
)

// imagedRecipes is how many samples, counted from the top of the list, get
// a placeholder image when their set has no photos. The rest show the
// overview's placeholder tiles.
const imagedRecipes = 9

// photos holds the demo photos as photos/<locale>/<slug>/<n>.jpg, numbered
// from 1 in gallery order. They are derived from the AI-generated originals
// in assets/demo-photos by `mise run demo-photos`; do not edit them here.
//
//go:embed photos
var embedded embed.FS

// photos is what photosFor reads; a variable so tests can seed a set that
// has no photos.
var photos fs.FS = embedded

// Members are the household the demo adds beside its admin, so that what
// one member shows another is on screen from the first start. Each signs in
// with the development-credential password, the username with 1234
// appended.
var Members = []string{"mila", "jonas"}

// MemberPassword is a member's password: the name with 1234 appended, like
// every bootstrapped account (docs/memory conventions/dev-credentials).
func MemberPassword(name string) string { return name + "1234" }

// displayNames names the demo's people after the pantry, per locale, so
// nobody takes them for real accounts and a login name never reads the same
// as the name shown beside it. Each keeps its username's initial, which is
// what the author circles show. A locale without its own set uses English.
var displayNames = map[user.Locale]map[string]string{
	"de": {AdminUser: "Dattel Dill", "mila": "Mila Majoran", "jonas": "Jonas Zimt", Invited: "Noah Nelke"},
	"en": {AdminUser: "Damson Dill", "mila": "Mila Marjoram", "jonas": "Jonas Cinnamon", Invited: "Noah Nutmeg"},
}

// displayName is the name the demo gives username in locale.
func displayName(locale user.Locale, username string) string {
	names, ok := displayNames[locale]
	if !ok {
		names = displayNames["en"]
	}
	return names[username]
}

// Invited is the one household member the demo leaves without a password,
// so the people list shows an account with an open setup link from the
// first start - what an admin sees while somebody has not yet signed in.
const Invited = "noah"

// memberMarks lists, per member, the samples (by index, the overview's order
// from the top) they mark tasty: the top card gets two marks, the rest of
// the first row one, so the count and the tasty order both have something
// to show.
var memberMarks = map[string][]int{
	"mila":  {0, 1, 3},
	"jonas": {0, 2, 5},
}

// memberRecipes lists, per member, the samples (by index, as in
// memberMarks) they wrote, so the admin meets recipes that are not their own:
// ones to mark tasty, and an author's name that is somebody else's. None is
// one its author marks, and none is the first sample or Macaroni Cheese,
// which the documentation photographs as the admin's.
var memberRecipes = map[string][]int{
	"jonas": {1, 8},
	"mila":  {2, 10},
}

// adminFavorites lists the samples (by index, as in memberMarks) the admin
// stars, so every demo shows the favorite's star on the overview: photo
// cards with a short title, a long one and a tall cover, and one text card.
var adminFavorites = []int{1, 4, 7, 10}

// sampleComment is one demo comment on a recipe. author is a
// username (AdminUser for the demo person); ago places it in the past so the
// diary shows "today", "yesterday" and a weekday. Sample 0's two are timed
// for the user docs' frozen 10:30: a weekday and yesterday, both at dinner.
// photo, when not 0, attaches that numbered photo (n.jpg) of the sample.
type sampleComment struct {
	index  int
	author string
	ago    time.Duration
	text   map[user.Locale]string
	photo  int
}

// memberComments are the demo's diary entries. Samples 0 and 3 are the
// admin's own recipes with entries the admin has not seen; on sample 1
// (Jonas's) the admin asked and Jonas answered, so the admin sees the dot as
// a participant; sample 2 (Mila's) is a conversation the admin is not part
// of and shows no dot for them. They are listed oldest first, the order
// seedComments writes them in, so ids follow time.
var memberComments = []sampleComment{
	{0, "mila", 6*24*time.Hour + 14*time.Hour + 50*time.Minute, map[user.Locale]string{
		"de": "Hab es mit Kartoffeln vom Markt gemacht, die mehligen sind hier wirklich besser.",
		"en": "Made it with floury potatoes from the market, they really are better here.",
	}, 0},
	{1, AdminUser, 4*24*time.Hour + 2*time.Hour, map[user.Locale]string{
		"de": "Geht das auch ohne Rotwein?",
		"en": "Does this work without the black pudding?",
	}, 0},
	{1, "jonas", 3*24*time.Hour + 20*time.Hour, map[user.Locale]string{
		"de": "Ja, mit kräftiger Brühe und einem Schuss Essig. Schmeckt anders, aber gut.",
		"en": "Yes, add an extra sausage and some mushrooms. Different, but good.",
	}, 0},
	{2, "jonas", 3 * 24 * time.Hour, map[user.Locale]string{
		"de": "Das Dressing ist mir zu sauer geworden, wie viel Essig nimmst du?",
		"en": "My sauce came out too thin, how long do you reduce it?",
	}, 0},
	{3, "jonas", 2*24*time.Hour + 5*time.Hour, map[user.Locale]string{
		"de": "Doppelte Menge gemacht, nach einem Abend war nichts mehr da.",
		"en": "Made a double batch, nothing was left after one evening.",
	}, 0},
	{2, "mila", 2*24*time.Hour + 4*time.Hour, map[user.Locale]string{
		"de": "Drei Esslöffel, aber mit zwei Löffeln Wasser gestreckt, dann wird es milder.",
		"en": "A good ten minutes, until it coats the spoon.",
	}, 0},
	{0, "jonas", 14*time.Hour + 45*time.Minute, map[user.Locale]string{
		"de": "Ich habe die Kapern erst zum Schluss in die Soße gegeben, das gibt den letzten Pfiff.",
		"en": "Ours needed 10 more minutes in the oven, otherwise the crust stays pale.",
	}, 2},
	{3, "mila", 2 * time.Hour, map[user.Locale]string{
		"de": "Beim nächsten Mal lasse ich ihn einen Tag länger in der Beize, dann wird er noch mürber.",
		"en": "Next time I'll go lighter on the salt, the malt vinegar adds enough already.",
	}, 0},
}

// sampleAge is how long before Summary.Now the samples were written: older
// than the oldest entry in memberComments, so no entry predates its recipe.
const sampleAge = 7 * 24 * time.Hour

// lockedSample is the one of Mila's samples she locked, so the lock line
// shows under a recipe and the editor offers the policy another member
// cannot change.
const lockedSample = 2

// sharedSample is one public link the demo creates: the sample (by index,
// as in memberMarks) and the link's lifetime in days.
type sharedSample struct {
	index, days int
}

// Demo sharing: the admin and each member hold public links of their own, so
// Shared links, its filters and a recipe's marker have something to show,
// but public sharing itself is off, as on every instance until its owner
// turns it on - the links are paused, and turning sharing on is part of what
// one tries out. New links default to a week and run at most a month.
// Nothing touches the first sample: the documentation photographs it, and
// the admin's own link would put its marker into those pictures.
const (
	shareDefaultDays = 7
	shareMaxDays     = 30
)

var (
	adminShares  = []sharedSample{{4, 30}}
	memberShares = map[string][]sharedSample{
		"mila":  {{1, 7}, {3, 30}},
		"jonas": {{2, 7}, {5, 30}},
	}
)

// sampleToken is one API token the demo issues to its admin: what it may
// do, when it was issued and expires (days relative to the seed, an expiry
// of 0 meaning none) and when it was last used (0 for never).
type sampleToken struct {
	names                       map[user.Locale]string
	scopes                      []string
	issued, expires, lastUsedAt int
}

// Demo API tokens: one running and recently used, one without an expiry,
// one expired - the three shapes the API page's key tags draw, so the list
// shows its lifetime bars and its stamp instead of the empty placeholder.
var sampleTokens = []sampleToken{
	{
		names:  map[user.Locale]string{"en": "Claude Code on the laptop", "de": "Claude Code am Laptop"},
		scopes: []string{"recipes:read", "recipes:write", "lists:read", "lists:write", "plan:read", "plan:write"},
		issued: -45, expires: 45, lastUsedAt: -1,
	},
	{
		names:  map[user.Locale]string{"en": "Shopping list shortcut", "de": "Einkaufsliste-Kurzbefehl"},
		scopes: []string{"recipes:read"},
		issued: -120, lastUsedAt: -10,
	},
	{
		names:  map[user.Locale]string{"en": "Backup script", "de": "Backup-Skript"},
		scopes: []string{"recipes:read", "recipes:write", "recipes:delete", "users:read"},
		issued: -100, expires: -70,
	},
}

// foreignOwners names, per sample set, the member who owns it when it is
// seeded beside the instance's own set (otherSet), so a demo shows both
// languages: the German demo gives the English recipes to jonas, the English
// one the German recipes to mila. That member's account reads the language
// of the recipes they own.
var foreignOwners = map[user.Locale]string{"en": "jonas", "de": "mila"}

// otherSet is the sample set seeded below locale's own: English beside
// German, German beside every other language.
func otherSet(locale user.Locale) user.Locale {
	if locale == "de" {
		return user.BaseLocale
	}
	return "de"
}

// ErrNoUsers is returned when no user exists to own the sample recipes.
var ErrNoUsers = errors.New("demo: no user to own the sample recipes")

// Summary reports what Seed did.
type Summary struct {
	Recipes int
	Images  int
	// RecipeIDs are the created recipes of locale's own set in sample
	// order, the overview's order from the top, for SeedMembers to mark;
	// the other set's recipes are not among them.
	RecipeIDs []string
	// Members are the members AddMembers created, for SeedMembers to mark
	// and share as.
	Members []user.User
	// Skipped is true when the recipes table was not empty; nothing was written.
	Skipped bool
	// Now is the instant the samples were stamped at; SeedMembers dates the
	// diary entries and the admin's API tokens from it.
	Now time.Time
	// ImageDir is where Seed wrote the images; SeedMembers adds comment
	// photos below it.
	ImageDir string
}

// Seed creates the sample recipes in locale's language, owned by the user
// named owner (or the first user by name when no such user exists) except
// for those memberRecipes gives to one of members, then the otherSet's
// recipes, untranslated and older, owned by its foreignOwners member when
// that is one of members (else by owner), and uploads their images below
// imageDir. When any sample of the set has
// embedded photos, every sample gets its own photos, the first as cover, and
// a sample without photos stays without an image. A set with no photos at
// all gets a placeholder for each of its first imagedRecipes samples. It is
// idempotent: a database that already holds recipes is left untouched.
// The samples are stamped sampleAge before now, a minute apart, so the
// overview's order and the dates a recipe page prints follow now rather than
// the seeding run.
func Seed(ctx context.Context, conn *sql.DB, imageDir, owner string, members []user.User, locale user.Locale, now time.Time, logger *slog.Logger) (Summary, error) {
	recipes := recipe.NewService(conn, imageDir)
	n, err := recipes.Count(ctx)
	if err != nil {
		return Summary{}, err
	}
	if n > 0 {
		logger.Info("demo: recipes present, not seeding", "count", n)
		return Summary{Skipped: true}, nil
	}
	o, err := findOwner(ctx, user.NewService(conn, ""), owner)
	if err != nil {
		return Summary{}, err
	}
	samples, err := recipe.Samples(locale)
	if err != nil {
		return Summary{}, err
	}
	native := len(samples)
	foreign, err := recipe.Samples(otherSet(locale))
	if err != nil {
		return Summary{}, err
	}
	samples = append(samples, foreign...)
	sets := make([][][]byte, len(samples))
	withPhotos := false
	for i, s := range samples {
		if sets[i], err = photosFor(recipe.Slugify(s.Title)); err != nil {
			return Summary{}, err
		}
		withPhotos = withPhotos || len(sets[i]) > 0
	}
	authors := make([]user.User, len(samples))
	for i := range authors {
		authors[i] = o
	}
	for _, m := range members {
		for _, i := range memberRecipes[m.Username] {
			if i < native {
				authors[i] = m
			}
		}
		if m.Username == foreignOwners[otherSet(locale)] {
			for i := native; i < len(authors); i++ {
				authors[i] = m
			}
		}
	}
	if lockedSample < len(samples) && authors[lockedSample].Username == "mila" {
		samples[lockedSample].EditPolicy = recipe.PolicyLocked
	}
	images := image.NewService(conn, imageDir)
	sum := Summary{RecipeIDs: make([]string, native), Members: members, Now: now, ImageDir: imageDir}
	// The overview sorts by updated_at desc: seeding back to front puts the
	// first sample on top and the other set below the own.
	for i := len(samples) - 1; i >= 0; i-- {
		a := authors[i]
		stamp := now.Add(-sampleAge - time.Duration(i)*time.Minute)
		clock := func() time.Time { return stamp }
		recipes.SetClock(clock)
		images.SetClock(clock)
		r, err := recipes.Create(ctx, a.ID, samples[i])
		if err != nil {
			return sum, fmt.Errorf("create sample %q: %w", samples[i].Title, err)
		}
		sum.Recipes++
		if i < native {
			sum.RecipeIDs[i] = r.ID
		}
		if withPhotos {
			var uploaded []recipe.Image
			for n, data := range sets[i] {
				img, err := images.Upload(ctx, r.ID, a, bytes.NewReader(data))
				if err != nil {
					return sum, fmt.Errorf("upload photo %d for %q: %w", n+1, r.Title, err)
				}
				uploaded = append(uploaded, img)
				sum.Images++
			}
			if err := linkSamplePhoto(ctx, recipes, a, r, uploaded); err != nil {
				return sum, err
			}
			if f, ok := sampleFocus[r.Slug]; ok {
				if _, err := images.SetFocus(ctx, r.ID, uploaded[0].ID, a, f); err != nil {
					return sum, fmt.Errorf("set cover focus of %q: %w", r.Title, err)
				}
			}
		} else if i < imagedRecipes {
			data, err := Placeholder(i, r.Title)
			if err != nil {
				return sum, err
			}
			if _, err := images.Upload(ctx, r.ID, a, bytes.NewReader(data)); err != nil {
				return sum, fmt.Errorf("upload placeholder for %q: %w", r.Title, err)
			}
			sum.Images++
		}
	}
	logger.Info("demo: sample data seeded", "recipes", sum.Recipes, "images", sum.Images)
	return sum, nil
}

// samplePhotoLinks ties a step's phrase to the n-th photo (0-based) of the
// samples that show a technique, by slug. The photos are uploaded after the
// create, so the link is written by one Update under the same clock: like the
// photos it is part of writing the sample, not an edit of it.
var samplePhotoLinks = map[string]struct {
	step   int
	phrase string
	photo  int
}{
	"koenigsberger-klopse":                             {2, "gar ziehen lassen", 2},
	"ackersalat-mit-kracherle":                         {2, "in Butter rundum goldbraun und knusprig rösten", 2},
	"sauerbraten":                                      {2, "mit der kalten Beize ganz bedecken", 2},
	"kaesespaetzle":                                    {1, "vom Brett ins kochende Salzwasser schaben", 2},
	"schweineschnitzel-mit-bratkartoffeln":             {2, "von beiden Seiten goldbraun braten", 1},
	"spargel-mit-kratzete-und-schinken":                {3, "mit zwei Gabeln in mundgerechte Stücke reißen", 2},
	"kuerbissuppe":                                     {0, "mit der Schale in grobe Würfel schneiden", 1},
	"flammkuchen":                                      {3, "mit dem Speck auf dem Belag verteilen", 2},
	"saure-bohnen-mit-salzkartoffeln-und-rauchfleisch": {4, "das Mehl darin unter Rühren dunkelbraun rösten", 1},
	"rote-gruetze-mit-vanillesosse":                    {0, "Beeren zugeben und kurz mitkochen", 1},
	"zwetschgenkuchen-vom-blech":                       {3, "dachziegelartig dicht an dicht auf den Teig setzen", 1},
	"shepherd-s-pie":                                   {4, "top with the mash", 1},
	"full-english-breakfast":                           {2, "fry the tomatoes and eggs alongside", 1},
	"oven-fish-and-chips":                              {3, "Dip the fish fillets in the batter", 1},
	"macaroni-cheese":                                  {2, "stir in the cheddar and mustard powder", 1},
	"ploughman-s-lunch":                                {3, "pack everything into a basket", 1},
	"pea-and-mint-soup":                                {1, "stir in the mint leaves", 1},
	"sausage-rolls":                                    {3, "brush the tops", 2},
	"lemon-drizzle-cake":                               {4, "pour over the drizzle", 1},
	"eton-mess":                                        {1, "Whip the cream to soft peaks", 1},
}

// sampleFocus is the cover focus of every photo sample, by slug, set by
// hand in the focus editor so the dish shows above the title, on the
// recipe page's cover and in the plan's squares. Set under the same clock
// as the uploads, it is part of writing the sample.
var sampleFocus = map[string]recipe.ImageFocus{
	"eton-mess":                     {X: 0.46, Y: 0.64},
	"lemon-drizzle-cake":            {X: 0.42, Y: 0.62},
	"sausage-rolls":                 {X: 0.49, Y: 0.57},
	"pea-and-mint-soup":             {X: 0.5, Y: 0.64},
	"ploughman-s-lunch":             {X: 0.55, Y: 0.58},
	"macaroni-cheese":               {X: 0.48, Y: 0.54},
	"beef-and-ale-stew":             {X: 0.44, Y: 0.5},
	"shepherd-s-pie":                {X: 0.48, Y: 0.62},
	"oven-fish-and-chips":           {X: 0.47, Y: 0.6},
	"full-english-breakfast":        {X: 0.5, Y: 0.6},
	"maultaschen-in-der-bruehe":     {X: 0.51, Y: 0.48},
	"rote-gruetze-mit-vanillesosse": {X: 0.45, Y: 0.61},
	"saure-bohnen-mit-salzkartoffeln-und-rauchfleisch": {X: 0.49, Y: 0.62},
	"zwetschgenkuchen-vom-blech":                       {X: 0.5, Y: 0.58},
	"flammkuchen":                                      {X: 0.44, Y: 0.45},
	"kuerbissuppe":                                     {X: 0.51, Y: 0.59},
	"kaesespaetzle":                                    {X: 0.5, Y: 0.51},
	"schweineschnitzel-mit-bratkartoffeln":             {X: 0.35, Y: 0.63},
	"spargel-mit-kratzete-und-schinken":                {X: 0.5, Y: 0.57},
	"schwaebischer-wurstsalat-mit-knauzenwecken":       {X: 0.45, Y: 0.49},
	"sauerbraten":                                      {X: 0.44, Y: 0.59},
	"ackersalat-mit-kracherle":                         {X: 0.51, Y: 0.58},
	"rinderrouladen":                                   {X: 0.51, Y: 0.45},
	"koenigsberger-klopse":                             {X: 0.5, Y: 0.62},
}

func linkSamplePhoto(ctx context.Context, recipes *recipe.Service, actor user.User, r recipe.Recipe, uploaded []recipe.Image) error {
	l, ok := samplePhotoLinks[r.Slug]
	if !ok {
		return nil
	}
	in := r.Input
	in.Steps = slices.Clone(in.Steps)
	in.Steps[l.step].Photos = []recipe.StepPhoto{{Phrase: l.phrase, ImageID: uploaded[l.photo].ID}}
	if _, err := recipes.Update(ctx, r.ID, actor, in); err != nil {
		return fmt.Errorf("link photo of %q: %w", r.Title, err)
	}
	return nil
}

// photosFor returns the embedded photos of the sample whose slug is slug,
// 1.jpg first, stopping at the first missing number; nil when it has none.
// The slug alone identifies the sample: sample sets are different dishes,
// and a language falling back to another's set finds that set's photos.
func photosFor(slug string) ([][]byte, error) {
	dirs, err := fs.Glob(photos, path.Join("photos", "*", slug))
	if err != nil || len(dirs) == 0 {
		return nil, err
	}
	var set [][]byte
	for n := 1; ; n++ {
		data, err := fs.ReadFile(photos, path.Join(dirs[0], fmt.Sprintf("%d.jpg", n)))
		if errors.Is(err, fs.ErrNotExist) {
			return set, nil
		}
		if err != nil {
			return nil, fmt.Errorf("read photo %d of %s: %w", n, slug, err)
		}
		set = append(set, data)
	}
}

// findOwner resolves the user named username, falling back to the first
// user (List orders by username) so seeding works whatever the instance
// owner is called. The recipes it creates are that user's own, so the edit
// rule lets them add the placeholder images whatever their role.
func findOwner(ctx context.Context, users *user.Service, username string) (user.User, error) {
	list, err := users.List(ctx)
	if err != nil {
		return user.User{}, err
	}
	if len(list) == 0 {
		return user.User{}, ErrNoUsers
	}
	for _, u := range list {
		if u.Username == username {
			return u, nil
		}
	}
	return list[0], nil
}

// AddMembers creates Members, plus Invited, in locale's language (the
// foreignOwners member in the otherSet's), before Seed, so the samples in
// memberRecipes and the other set can be theirs, and gives the admin
// its demo display name. The admin and every member get a confirmed sample
// email (name@example.com), so forgot password works in the demo; changing
// it in the profile shows the unconfirmed state, and Mailpit catches the
// confirmation mail. The admin's prefills the test mail. Invited gets
// neither an email nor a password, so it signs in only through a setup link
// or an identity provider - SeedMembers issues that link, and sending it
// asks for the address. Like the seed it writes nothing to an instance that
// already holds recipes, since the members belong to the sample data rather
// than to an instance in use, and a name somebody already holds is left to
// them: that account gets no recipes, marks, links or email from the demo.
//
// The members' passwords are public, so only a demo that runs on the
// published demo credentials may call it; an operator who set their own
// admin password gets no accounts they did not ask for.
func AddMembers(ctx context.Context, conn *sql.DB, locale user.Locale, logger *slog.Logger) ([]user.User, error) {
	n, err := recipe.NewService(conn, "").Count(ctx)
	if err != nil || n > 0 {
		return nil, err
	}
	users := user.NewService(conn, "")
	if err := nameAdmin(ctx, users, locale); err != nil {
		return nil, err
	}
	var members []user.User
	add := func(name, password string) error {
		lang := locale
		if name == foreignOwners[otherSet(locale)] {
			lang = otherSet(locale)
		}
		m, err := users.Create(ctx, user.CreateParams{
			Username:    name,
			Password:    password,
			Role:        user.RoleUser,
			DisplayName: displayName(locale, name),
			Locale:      lang,
		})
		if errors.Is(err, user.ErrUsernameTaken) {
			logger.Info("demo: member name taken, not seeding it", "user", name)
			return nil
		}
		if err != nil {
			return fmt.Errorf("create member %s: %w", name, err)
		}
		if name != Invited {
			addr := name + "@example.com"
			if m, err = users.SetProfile(ctx, m.ID, user.ProfileUpdate{Email: &addr}); err != nil {
				return fmt.Errorf("set email for %s: %w", name, err)
			}
			if _, err := users.MarkEmailVerified(ctx, m.ID, addr); err != nil {
				return fmt.Errorf("confirm email for %s: %w", name, err)
			}
			if m, err = users.ByID(ctx, m.ID); err != nil {
				return fmt.Errorf("reload %s: %w", name, err)
			}
		}
		members = append(members, m)
		return nil
	}
	for _, name := range Members {
		if err := add(name, MemberPassword(name)); err != nil {
			return nil, err
		}
	}
	if err := add(Invited, ""); err != nil {
		return nil, err
	}
	logger.Info("demo: members added", "users", strings.Join(Members, ", "))
	return members, nil
}

// nameAdmin gives AdminUser its demo display name and sample email;
// EnsureSuperadmin created it with the username as its name.
func nameAdmin(ctx context.Context, users *user.Service, locale user.Locale) error {
	list, err := users.List(ctx)
	if err != nil {
		return fmt.Errorf("list users: %w", err)
	}
	for _, u := range list {
		if u.Username != AdminUser {
			continue
		}
		name := displayName(locale, AdminUser)
		addr := AdminUser + "@example.com"
		named, err := users.SetProfile(ctx, u.ID, user.ProfileUpdate{DisplayName: &name, Email: &addr})
		if err != nil {
			return fmt.Errorf("name %s: %w", AdminUser, err)
		}
		if _, err := users.MarkEmailVerified(ctx, named.ID, addr); err != nil {
			return fmt.Errorf("confirm %s's email: %w", AdminUser, err)
		}
	}
	return nil
}

// SeedMembers issues Invited's open setup link, links demoIdentityMember
// (jonas) to an identity at issuer when it is non-empty (the binary's
// -demo-oidc-issuer flag, which mise/tasks/demo.sh sets for Dex or the
// screenshots' stub provider; "" otherwise), marks the samples in
// memberMarks tasty on behalf of the members Seed was given, and creates the
// public links in adminShares and memberShares - the admin's as the user
// named owner, who must be the instance owner, since only the owner
// switches sharing on, which creating a link needs. It is switched off
// again once the links exist, so they start out paused. The diary entries
// in memberComments are dated back from sum.Now, and so are the
// sampleLists; seedPlans plans the week on top of the weekly shop. Last it issues that admin
// the sampleTokens, dated from sum.Now too. After a skipped seed it writes
// nothing.
func SeedMembers(ctx context.Context, conn *sql.DB, sum Summary, owner, issuer string) error {
	if sum.Skipped {
		return nil
	}
	users := user.NewService(conn, "")
	recipes := recipe.NewService(conn, "")
	instance := settings.NewService(conn)
	shares := share.NewService(conn, instance, users)
	admin, err := findOwner(ctx, users, owner)
	if err != nil {
		return err
	}
	for _, m := range sum.Members {
		if m.Username != Invited {
			continue
		}
		// Issued once, by the run that wrote the samples: a later --demo run
		// over the same data directory is a skipped seed and returns above,
		// so the link keeps its first expiry.
		if _, err := auth.NewService(conn, users).IssueSetupLink(ctx, admin, m.ID); err != nil {
			return fmt.Errorf("issue setup link for %s: %w", m.Username, err)
		}
	}
	if issuer != "" {
		for _, m := range sum.Members {
			if m.Username != demoIdentityMember {
				continue
			}
			sub := dexSubject(m.Username, dexConnector)
			if _, err := users.LinkIdentity(ctx, m.ID, issuer, sub); err != nil {
				return fmt.Errorf("link %s's demo identity: %w", m.Username, err)
			}
		}
	}
	sharing := admin.Role.IsSuperadmin()
	if sharing {
		if err := instance.SetPublicShares(ctx, admin, true); err != nil {
			return fmt.Errorf("turn public sharing on: %w", err)
		}
		def, maxDays := shareDefaultDays, shareMaxDays
		if err := instance.SetShareLifetimes(ctx, admin, &def, &maxDays); err != nil {
			return fmt.Errorf("set share lifetimes: %w", err)
		}
		if err := shareSamples(ctx, shares, admin, sum, adminShares); err != nil {
			return err
		}
	}
	for _, m := range sum.Members {
		for _, i := range memberMarks[m.Username] {
			if i >= len(sum.RecipeIDs) {
				continue
			}
			if err := recipes.SetTasty(ctx, m.ID, sum.RecipeIDs[i], true); err != nil {
				return fmt.Errorf("mark sample %d tasty for %s: %w", i, m.Username, err)
			}
		}
		if sharing {
			if err := shareSamples(ctx, shares, m, sum, memberShares[m.Username]); err != nil {
				return err
			}
		}
	}
	for _, i := range adminFavorites {
		if i >= len(sum.RecipeIDs) {
			continue
		}
		if err := recipes.SetFavorite(ctx, admin.ID, sum.RecipeIDs[i], true); err != nil {
			return fmt.Errorf("star sample %d for the admin: %w", i, err)
		}
	}
	if err := seedComments(ctx, conn, sum, admin); err != nil {
		return err
	}
	seeded, err := seedLists(ctx, conn, sum, admin)
	if err != nil {
		return err
	}
	if err := seedPlans(ctx, conn, sum, admin, seeded); err != nil {
		return err
	}
	if sharing {
		if err := instance.SetPublicShares(ctx, admin, false); err != nil {
			return fmt.Errorf("turn public sharing off: %w", err)
		}
	}
	return issueSampleTokens(ctx, auth.NewTokenService(conn, users), admin, sum.Now)
}

// issueSampleTokens issues sampleTokens to admin, each with its clock set to
// when it was issued and, if it was used, authenticated once at that time so
// the token service records the use itself.
func issueSampleTokens(ctx context.Context, tokens *auth.TokenService, admin user.User, now time.Time) error {
	day := func(offset int) time.Time { return now.AddDate(0, 0, offset) }
	defer tokens.SetClock(time.Now)
	for _, sample := range sampleTokens {
		name, ok := sample.names[admin.Locale]
		if !ok {
			name = sample.names["en"]
		}
		var expires *time.Time
		if sample.expires != 0 {
			at := day(sample.expires)
			expires = &at
		}
		tokens.SetClock(func() time.Time { return day(sample.issued) })
		raw, _, err := tokens.Create(ctx, admin.ID, name, sample.scopes, expires)
		if err != nil {
			return fmt.Errorf("issue demo token %q: %w", name, err)
		}
		if sample.lastUsedAt != 0 {
			tokens.SetClock(func() time.Time { return day(sample.lastUsedAt) })
			if _, err := tokens.Authenticate(ctx, raw); err != nil {
				return fmt.Errorf("use demo token %q: %w", name, err)
			}
		}
	}
	return nil
}

// sampleList is one shopping list the demo writes: whose it is (a username,
// AdminUser for the demo person), its name, how long before Summary.Now it
// was last changed, the samples (by index) it holds at listServings, the
// free items typed in, and the names whose rows are already checked off.
// Texts are per locale; a locale without its own uses English.
type sampleList struct {
	owner   string
	ago     time.Duration
	name    map[user.Locale]string
	recipes []int
	free    map[user.Locale][]string
	checked map[user.Locale][]string
	// sharedWith are the people invited to the list; each who accepted
	// adds the extra free items.
	sharedWith []sampleInvite
	extra      map[user.Locale][]string
}

// seededList is a list seedLists wrote, by its English name: its id and
// the time it was written at, which seedPlans keeps for the plan blocks it
// adds so the overview's order stays.
type seededList struct {
	id string
	at time.Time
}

// sampleInvite is one invitation the demo writes: to whom, and whether the
// person has accepted it. Seeding runs with no notifier, so nothing is sent.
type sampleInvite struct {
	to       string
	accepted bool
}

// listServings is how many the demo's lists cook every sample for; an
// English sample written for two shows its amounts doubled.
const listServings = 4

// sampleLists give the lists overview, the list page in both views and the
// add-to-list dialog something to show: the admin's weekly shop with one
// sample, typed-in items and ticked rows, the admin's market list of typed-in
// items only, one list of Mila's shared with the admin, and Jonas's barbecue
// list with an invitation still pending for the admin. The weekly shop is
// shared with Mila, who added an item.
var sampleLists = []sampleList{
	{
		owner: AdminUser, ago: 2 * 24 * time.Hour,
		name: map[user.Locale]string{"de": "Markt Samstag", "en": "Saturday market"},
		free: map[user.Locale][]string{
			"de": {"1 kg Äpfel", "6 Eier", "Blumenkohl", "Bergkäse"},
			"en": {"1 kg apples", "6 eggs", "cauliflower", "sourdough loaf"},
		},
	},
	{
		owner: "mila", ago: 26 * time.Hour,
		name:    map[user.Locale]string{"de": "Sonntagsessen", "en": "Sunday dinner"},
		recipes: []int{2},
		free: map[user.Locale][]string{
			"de": {"Kerzen"},
			"en": {"candles"},
		},
		sharedWith: []sampleInvite{{AdminUser, true}},
	},
	{
		owner: "jonas", ago: 5 * time.Hour,
		name: map[user.Locale]string{"de": "Grillfest", "en": "Barbecue"},
		free: map[user.Locale][]string{
			"de": {"Grillkohle", "6 Würstchen", "Maiskolben"},
			"en": {"charcoal", "6 sausages", "corn on the cob"},
		},
		sharedWith: []sampleInvite{{AdminUser, false}},
	},
	{
		owner: AdminUser, ago: 3 * time.Hour,
		name:    map[user.Locale]string{"de": "Wocheneinkauf", "en": "Weekly shop"},
		recipes: []int{11},
		free: map[user.Locale][]string{
			"de": {"2 l Milch", "Kaffee"},
			"en": {"2 l milk", "coffee"},
		},
		checked: map[user.Locale][]string{
			"de": {"Salz", "Mehl", "Öl"},
			"en": {"butter", "eggs", "self-raising flour"},
		},
		sharedWith: []sampleInvite{{"mila", true}},
		extra: map[user.Locale][]string{
			"de": {"Haferflocken"},
			"en": {"oats"},
		},
	},
}

// seedLists writes sampleLists in the admin's locale through the shopping
// service, its clock set to each list's time, so the overview's order and
// the lists' dates follow sum.Now.
func seedLists(ctx context.Context, conn *sql.DB, sum Summary, admin user.User) (map[string]seededList, error) {
	seeded := map[string]seededList{}
	people := map[string]user.User{AdminUser: admin}
	for _, m := range sum.Members {
		people[m.Username] = m
	}
	in := func(texts map[user.Locale][]string) []string {
		if t, ok := texts[admin.Locale]; ok {
			return t
		}
		return texts["en"]
	}
	lists := shopping.NewService(conn)
	defer lists.SetClock(time.Now)
	recipes := recipe.NewService(conn, "")
	for _, sl := range sampleLists {
		owner, ok := people[sl.owner]
		if !ok {
			continue
		}
		at := sum.Now.Add(-sl.ago)
		lists.SetClock(func() time.Time { return at })
		name, ok := sl.name[admin.Locale]
		if !ok {
			name = sl.name["en"]
		}
		l, err := lists.Create(ctx, owner.ID, name)
		if err != nil {
			return nil, fmt.Errorf("create demo list %q: %w", name, err)
		}
		seeded[sl.name["en"]] = seededList{id: l.ID, at: at}
		for _, i := range sl.recipes {
			if i >= len(sum.RecipeIDs) {
				continue
			}
			r, err := recipes.ByID(ctx, sum.RecipeIDs[i])
			if err != nil {
				return nil, fmt.Errorf("get sample %d: %w", i, err)
			}
			var all []shopping.IngredientPick
			for g, group := range r.IngredientGroups {
				for n := range group.Ingredients {
					all = append(all, shopping.IngredientPick{Group: g, Index: n})
				}
			}
			if l, err = lists.AddRecipe(ctx, owner.ID, l.ID, r.ID, listServings, all); err != nil {
				return nil, fmt.Errorf("add sample %d to %q: %w", i, name, err)
			}
		}
		for _, text := range in(sl.free) {
			if l, err = lists.AddFree(ctx, owner.ID, l.ID, text); err != nil {
				return nil, fmt.Errorf("add %q to %q: %w", text, name, err)
			}
		}
		keys := map[string]bool{}
		for _, n := range in(sl.checked) {
			keys[ingredient.Key(n)] = true
		}
		var ids []string
		for _, item := range l.Items {
			if keys[item.NameKey] {
				ids = append(ids, item.ID)
			}
		}
		if _, err := lists.SetChecked(ctx, owner.ID, l.ID, ids, true); err != nil {
			return nil, fmt.Errorf("check items on %q: %w", name, err)
		}
		memberTicked := false
		for _, inv := range sl.sharedWith {
			who, ok := people[inv.to]
			if !ok {
				continue
			}
			if _, err := lists.Invite(ctx, owner.ID, l.ID, who.ID); err != nil {
				return nil, fmt.Errorf("invite %s to %q: %w", inv.to, name, err)
			}
			if !inv.accepted {
				continue
			}
			if _, err := lists.Accept(ctx, who.ID, l.ID); err != nil {
				return nil, fmt.Errorf("accept %q as %s: %w", name, inv.to, err)
			}
			// The first member ticked every other done item, so "Done" shows two people.
			if !memberTicked {
				memberTicked = true
				var theirs []string
				for i := 0; i < len(ids); i += 2 {
					theirs = append(theirs, ids[i])
				}
				if _, err := lists.SetChecked(ctx, who.ID, l.ID, theirs, true); err != nil {
					return nil, fmt.Errorf("check items on %q as %s: %w", name, inv.to, err)
				}
			}
			for _, text := range in(sl.extra) {
				if _, err := lists.AddFree(ctx, who.ID, l.ID, text); err != nil {
					return nil, fmt.Errorf("add %q to %q as %s: %w", text, name, inv.to, err)
				}
			}
		}
	}
	return seeded, nil
}

// plannedMeal is one entry of a sample plan: a sample (by index) or, when
// free is set, a typed-in text per locale, on a day counted from Monday of
// the week it belongs to (week 0 is the demo's, -1 the one before); day -1 is
// the tray.
type plannedMeal struct {
	week, day int
	recipe    int
	free      map[user.Locale]string
}

// householdPlan is what the shared plan holds: a week with one empty day
// (Wednesday), leftovers and a takeaway as free texts, a day of three
// recipes (Saturday) and two recipes on the tray, and the week before.
var householdPlan = []plannedMeal{
	{0, 0, 2, nil}, {0, 0, -1, map[user.Locale]string{"de": "Reste vom Sonntag", "en": "Leftovers"}},
	{0, 1, 3, nil}, {0, 3, 4, nil},
	{0, 4, -1, map[user.Locale]string{"de": "Pizza bestellen", "en": "Order pizza"}},
	{0, 5, 5, nil}, {0, 5, 6, nil}, {0, 5, 7, nil}, {0, 6, 8, nil},
	{0, -1, 9, nil}, {0, -1, 10, nil},
	{-1, 0, 11, nil}, {-1, 2, 0, nil}, {-1, 4, 1, nil},
}

// ownPlans are the entries of the people's personal plans.
var ownPlans = map[string][]plannedMeal{
	AdminUser: {{0, 1, 0, nil}, {0, 3, 1, nil}},
	"jonas":   {{0, 5, 8, nil}},
	"mila":    {{0, 6, 10, nil}},
}

// planNames and planStaples are per locale; a locale without its own uses
// English.
var (
	householdName = map[user.Locale]string{"de": "Haushalt", "en": "Household"}
	planStaples   = map[user.Locale][]string{"de": {"Salz", "Öl", "Pfeffer"}, "en": {"salt", "oil", "pepper"}}
)

// otherPlan is one more named plan for the plans overview: whose it is, the
// people it is shared with (accepted unless pending) and its meals.
type otherPlan struct {
	owner   string
	name    map[user.Locale]string
	members []sampleInvite
	meals   []plannedMeal
}

// otherPlans give the overview its other cards: Mila's holiday plan shared
// with the admin, with meals on no list; the admin's office lunch with
// nothing this week (a compact card); Jonas's barbecue plan the admin is
// still invited to.
var otherPlans = []otherPlan{
	{
		owner: "mila", name: map[user.Locale]string{"de": "Ferien im Tessin", "en": "Holiday cabin"},
		members: []sampleInvite{{AdminUser, true}},
		meals:   []plannedMeal{{0, 4, 9, nil}, {0, 5, 3, nil}},
	},
	{
		owner: AdminUser, name: map[user.Locale]string{"de": "Büro-Mittag", "en": "Office lunch"},
		meals: []plannedMeal{{-1, 1, 6, nil}},
	},
	{
		owner: "jonas", name: map[user.Locale]string{"de": "Grillsaison", "en": "Barbecue season"},
		members: []sampleInvite{{AdminUser, false}},
		meals:   []plannedMeal{{0, 5, 7, nil}},
	},
}

// planListing puts days of a plan (counted from Monday) onto a
// list (by English name) as who, the way the app does: alsoListed for one
// meal's "Auf eine Liste…", without it as the bulk "Auf die Liste".
type planListing struct {
	who, plan, list string
	alsoListed      bool
	days            []int
}

// planListings show the link between plans and lists: the weekly shop is
// fed by the admin's own plan and the household (Mila puts that on last,
// so she stays the list's last change) beside a recipe added by hand; the
// household also feeds the market list, with Thursday's meal on both, and
// Mila's Sunday dinner, which her personal plan feeds too, so the admin
// reads "Geplant von Mila" there. plan is "" for who's personal plan.
var planListings = []planListing{
	{AdminUser, "", "Weekly shop", false, []int{0, 1, 2, 3}},
	{"mila", "Household", "Weekly shop", false, []int{0, 1, 2, 3}},
	{AdminUser, "Household", "Saturday market", true, []int{3, 5}},
	{"mila", "Household", "Sunday dinner", false, []int{6}},
	{"mila", "", "Sunday dinner", false, []int{6}},
}

// seedPlans writes the personal plans, the shared household plan and
// otherPlans through the meal plan service (with no notifier, so nothing is
// sent), dated from sum.Now with Monday-based weeks: Mila accepted the
// household, Jonas is invited and keeps a plan of his own. Then it puts
// planListings on the lists, minus the staples.
func seedPlans(ctx context.Context, conn *sql.DB, sum Summary, admin user.User, seeded map[string]seededList) error {
	people := map[string]user.User{AdminUser: admin}
	for _, m := range sum.Members {
		people[m.Username] = m
	}
	text := func(m map[user.Locale]string) string {
		if t, ok := m[admin.Locale]; ok {
			return t
		}
		return m["en"]
	}
	// The plan is written as the weekly shop was last changed, so the lists
	// overview keeps its order and Mila stays the last to touch the list.
	at := sum.Now.Add(-3 * time.Hour)
	lists := shopping.NewService(conn)
	lists.SetClock(func() time.Time { return at })
	plans := mealplan.NewService(conn, lists)
	plans.SetClock(func() time.Time { return at })
	monday := sum.Now.AddDate(0, 0, -((int(sum.Now.Weekday()) + 6) % 7))
	from, to := monday.AddDate(0, 0, -7).Format(time.DateOnly), monday.AddDate(0, 0, 6).Format(time.DateOnly)
	put := func(planID string, who user.User, entries []plannedMeal) error {
		for _, e := range entries {
			in := mealplan.AddEntry{}
			if e.day >= 0 {
				d := monday.AddDate(0, 0, 7*e.week+e.day).Format(time.DateOnly)
				in.Day = &d
			}
			switch {
			case e.free != nil:
				t := text(e.free)
				in.Title = &t
			case e.recipe < len(sum.RecipeIDs):
				in.RecipeID = &sum.RecipeIDs[e.recipe]
			default:
				continue
			}
			if _, err := plans.Add(ctx, who.ID, planID, from, to, in); err != nil {
				return fmt.Errorf("plan sample %d for %s: %w", e.recipe, who.Username, err)
			}
		}
		return nil
	}
	personal := func(who user.User) (string, error) {
		mine, _, err := plans.Plans(ctx, who.ID)
		if err != nil {
			return "", fmt.Errorf("list %s's plans: %w", who.Username, err)
		}
		for _, p := range mine {
			if p.Personal {
				return p.ID, nil
			}
		}
		return "", fmt.Errorf("%s has no personal plan", who.Username)
	}
	for name, entries := range ownPlans {
		who, ok := people[name]
		if !ok {
			continue
		}
		id, err := personal(who)
		if err != nil {
			return err
		}
		if err := put(id, who, entries); err != nil {
			return err
		}
	}
	house, err := plans.Create(ctx, admin.ID, text(householdName))
	if err != nil {
		return fmt.Errorf("create the household plan: %w", err)
	}
	if err := put(house.ID, admin, householdPlan); err != nil {
		return err
	}
	for _, n := range planStaples[admin.Locale] {
		if _, err := plans.SetStaple(ctx, admin.ID, house.ID, n, true); err != nil {
			return fmt.Errorf("set staple %q: %w", n, err)
		}
	}
	if mila, ok := people["mila"]; ok {
		if _, err := plans.Invite(ctx, admin.ID, house.ID, mila.ID); err != nil {
			return fmt.Errorf("invite mila to the household: %w", err)
		}
		if _, err := plans.Accept(ctx, mila.ID, house.ID); err != nil {
			return fmt.Errorf("accept the household as mila: %w", err)
		}
	}
	if jonas, ok := people["jonas"]; ok {
		if _, err := plans.Invite(ctx, admin.ID, house.ID, jonas.ID); err != nil {
			return fmt.Errorf("invite jonas to the household: %w", err)
		}
	}
	for _, op := range otherPlans {
		owner, ok := people[op.owner]
		if !ok {
			continue
		}
		p, err := plans.Create(ctx, owner.ID, text(op.name))
		if err != nil {
			return fmt.Errorf("create plan %q: %w", text(op.name), err)
		}
		if err := put(p.ID, owner, op.meals); err != nil {
			return err
		}
		for _, inv := range op.members {
			who, ok := people[inv.to]
			if !ok {
				continue
			}
			if _, err := plans.Invite(ctx, owner.ID, p.ID, who.ID); err != nil {
				return fmt.Errorf("invite %s to %q: %w", inv.to, text(op.name), err)
			}
			if inv.accepted {
				if _, err := plans.Accept(ctx, who.ID, p.ID); err != nil {
					return fmt.Errorf("accept %q as %s: %w", text(op.name), inv.to, err)
				}
			}
		}
	}
	named := map[string]string{"Household": house.ID}
	for _, pl := range planListings {
		who, ok := people[pl.who]
		l, listed := seeded[pl.list]
		if !ok || !listed {
			continue
		}
		planID, ok := named[pl.plan]
		if pl.plan == "" {
			var err error
			if planID, err = personal(who); err != nil {
				return err
			}
		} else if !ok {
			continue
		}
		// The list keeps the time it was written at, so the overview's order stays.
		lists.SetClock(func() time.Time { return l.at })
		if err := onList(ctx, plans, monday, who, planID, l.id, pl); err != nil {
			return err
		}
	}
	return nil
}

// onList puts the recipes on pl's days of a plan onto listID as who, all
// ingredients but the staples, as the app's dialog would.
func onList(ctx context.Context, plans *mealplan.Service, monday time.Time, who user.User, planID, listID string, pl planListing) error {
	from, to := monday.Format(time.DateOnly), monday.AddDate(0, 0, 6).Format(time.DateOnly)
	wanted := map[string]bool{}
	for _, d := range pl.days {
		wanted[monday.AddDate(0, 0, d).Format(time.DateOnly)] = true
	}
	preview, err := plans.Preview(ctx, who.ID, planID, from, to, false)
	if err != nil {
		return fmt.Errorf("preview plan %s: %w", planID, err)
	}
	t := mealplan.ToList{ListID: &listID, AlsoListed: pl.alsoListed}
	for _, e := range preview {
		if e.Day == nil || !wanted[*e.Day] {
			continue
		}
		pick := mealplan.ToListPick{EntryID: e.EntryID}
		for _, ing := range e.Ingredients {
			if !ing.Staple {
				pick.Include = append(pick.Include, shopping.IngredientPick{Group: ing.Group, Index: ing.Index})
			}
		}
		if len(pick.Include) > 0 {
			t.Picks = append(t.Picks, pick)
		}
	}
	if len(t.Picks) == 0 {
		return nil
	}
	if _, _, err := plans.ToList(ctx, who.ID, planID, from, to, t); err != nil {
		return fmt.Errorf("put plan %s on %q as %s: %w", planID, pl.list, who.Username, err)
	}
	return nil
}

// shareSamples creates a public link to each of links' samples as actor.
func shareSamples(ctx context.Context, shares *share.Service, actor user.User, sum Summary, links []sharedSample) error {
	for _, l := range links {
		if l.index >= len(sum.RecipeIDs) {
			continue
		}
		days := l.days
		if _, err := shares.Create(ctx, actor, sum.RecipeIDs[l.index], &days); err != nil {
			return fmt.Errorf("share sample %d as %s: %w", l.index, actor.Username, err)
		}
	}
	return nil
}

// seedComments writes memberComments in the admin's locale, oldest first so
// ids follow time, and raises the author's watermark after each entry as if
// they had the recipe page open while writing, so a member signing in finds
// only the entries after their own new.
func seedComments(ctx context.Context, conn *sql.DB, sum Summary, admin user.User) error {
	ids := map[string]string{admin.Username: admin.ID}
	members := map[string]user.User{admin.Username: admin}
	for _, m := range sum.Members {
		ids[m.Username] = m.ID
		members[m.Username] = m
	}
	q := sqlc.New(conn)
	for _, c := range memberComments {
		author := c.author
		if author == AdminUser {
			author = admin.Username
		}
		authorID, ok := ids[author]
		if !ok || c.index >= len(sum.RecipeIDs) {
			continue
		}
		text, ok := c.text[admin.Locale]
		if !ok {
			text = c.text["en"]
		}
		recipeID := sum.RecipeIDs[c.index]
		id, err := q.InsertComment(ctx, sqlc.InsertCommentParams{
			RecipeID: recipeID, AuthorID: &authorID, Body: text, CreatedAt: db.FormatTime(sum.Now.Add(-c.ago)),
		})
		if err != nil {
			return fmt.Errorf("seed comment on sample %d: %w", c.index, err)
		}
		if c.photo > 0 {
			if err := attachSamplePhoto(ctx, conn, sum, c, id, members[author]); err != nil {
				return err
			}
		}
		if err := q.RaiseCommentWatermark(ctx, sqlc.RaiseCommentWatermarkParams{
			UserID: authorID, RecipeID: recipeID, LastSeen: id,
		}); err != nil {
			return fmt.Errorf("seed comment watermark: %w", err)
		}
	}
	return nil
}

// attachSamplePhoto stages photo c.photo of the sample c is on as author and
// attaches it to comment id. It writes the comment's rows directly, as
// seedComments does: no TouchRecipe, so the recipe keeps its stamp, and no
// mail. A sample without that photo gets none.
func attachSamplePhoto(ctx context.Context, conn *sql.DB, sum Summary, c sampleComment, id int64, author user.User) error {
	recipeID := sum.RecipeIDs[c.index]
	q := sqlc.New(conn)
	r, err := q.GetRecipe(ctx, recipeID)
	if err != nil {
		return fmt.Errorf("get sample %d: %w", c.index, err)
	}
	set, err := photosFor(r.Slug)
	if err != nil || c.photo > len(set) {
		return err
	}
	at := sum.Now.Add(-c.ago)
	images := image.NewService(conn, sum.ImageDir)
	images.SetClock(func() time.Time { return at })
	staged, err := images.StageCommentImage(ctx, recipeID, author, bytes.NewReader(set[c.photo-1]))
	if err != nil {
		return fmt.Errorf("stage comment photo on sample %d: %w", c.index, err)
	}
	n, err := q.AttachCommentImages(ctx, sqlc.AttachCommentImagesParams{
		CommentID: &id, Ids: `["` + staged.ID + `"]`, RecipeID: recipeID, UploaderID: &author.ID,
	})
	if err != nil {
		return fmt.Errorf("attach comment photo on sample %d: %w", c.index, err)
	}
	if n != 1 {
		return fmt.Errorf("attach comment photo on sample %d: %d rows, want 1", c.index, n)
	}
	return nil
}
