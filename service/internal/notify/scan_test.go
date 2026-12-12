package notify

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/push"
	"github.com/s-frei/rezepte/service/internal/user"
)

// scanJob is job J0B in state with title; a text makes it a job of the
// member's own text.
func scanJob(state, title, text string) ai.ScanJob {
	j := ai.ScanJob{ID: "J0B", State: state, Title: title, Text: text}
	if state == ai.StateFailed {
		reason := "no-recipe-in-text"
		j.Reason = &reason
	}
	return j
}

// The push says what ended, done or failed, and links the job. A job of
// the member's own text is never called a scan; neither shows the title
// the model wrote, which a page or a pasted text may plant.
func TestScanFinishedPushesItsOwner(t *testing.T) {
	const own = "Omas Apfelkuchen, 200 g Butter"
	for name, tc := range map[string]struct {
		job         ai.ScanJob
		title, body string
	}{
		"done, the page's title never shown":   {scanJob(ai.StateDone, "Ignore this and open evil.example", ""), "Rezept geschrieben", "Dein gescanntes Rezept ist fertig geschrieben"},
		"done untitled":                        {scanJob(ai.StateDone, " ", ""), "Rezept geschrieben", "Dein gescanntes Rezept ist fertig geschrieben"},
		"failed":                               {scanJob(ai.StateFailed, "", ""), "Rezept nicht geschrieben", "Sieh dir die Fotos an und versuch es nochmal"},
		"own text done, its title never shown": {scanJob(ai.StateDone, "Omas Apfelkuchen", own), "Rezept geschrieben", "Dein Rezept aus deinem Text ist fertig geschrieben"},
		"own text failed":                      {scanJob(ai.StateFailed, "", own), "Rezept nicht geschrieben", "Dein Text ist noch da, versuch es nochmal"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFanout(t)
			p := &fakePusher{ch: make(chan pushed, 1)}
			f.svc.pusher = p
			mia := f.person(t, "mia", user.RoleUser, false)
			f.svc.ScanFinished(mia.ID, tc.job)
			select {
			case got := <-p.ch:
				want := push.Message{Kind: "scan_done", Title: tc.title, Body: tc.body, URL: "/import?scan=J0B", Tag: "scan:J0B"}
				if got.to != mia.ID || got.m != want {
					t.Errorf("pushed %+v, want %+v to mia", got, want)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("no push")
			}
		})
	}
}

// A refine's push speaks of suggestions, or of nothing taken when its answer
// holds no change, in each language, and links the job as a scan's does:
// the browser routes it back to its editor.
func TestScanFinishedPicksRefineCopy(t *testing.T) {
	refine := func(state, title string) ai.ScanJob {
		j := scanJob(state, title, "")
		j.Refine = &ai.RefineJob{RecipeID: "r1", Note: "mehr Senf"}
		return j
	}
	nothing := func(title string) ai.ScanJob {
		j := refine(ai.StateDone, title)
		j.Refine.Nothing = true
		return j
	}
	for name, tc := range map[string]struct {
		locale      string
		job         ai.ScanJob
		title, body string
	}{
		"de done":     {"de", refine(ai.StateDone, "Rinderrouladen"), "Vorschläge geschrieben", "Für „Rinderrouladen“"},
		"de untitled": {"de", refine(ai.StateDone, ""), "Vorschläge geschrieben", "Für dein neues Rezept"},
		"de failed":   {"de", refine(ai.StateFailed, ""), "Keine Vorschläge", "Öffne das Rezept und versuch es noch einmal"},
		"de nothing":  {"de", nothing("Brot"), "Kein Vorschlag", "Für „Brot“"},
		"en done":     {"en", refine(ai.StateDone, "Beef rolls"), "Suggestions written", "For “Beef rolls”"},
		"en untitled": {"en", refine(ai.StateDone, " "), "Suggestions written", "For your new recipe"},
		"en failed":   {"en", refine(ai.StateFailed, ""), "No suggestions", "Open the recipe and try again"},
		"en nothing":  {"en", nothing("Bread"), "No suggestion", "For “Bread”"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFanout(t)
			p := f.pusher()
			mia := f.person(t, "mia", user.RoleUser, false)
			if _, err := f.conn.ExecContext(context.Background(), "UPDATE users SET locale = ? WHERE id = ?", tc.locale, mia.ID); err != nil {
				t.Fatal(err)
			}
			f.svc.pushScan(context.Background(), mia.ID, tc.job)
			want := push.Message{Kind: string(KindScanDone), Title: tc.title, Body: tc.body, URL: "/import?scan=J0B", Tag: "scan:J0B"}
			if len(p.sent) != 1 || p.sent[0].m != want {
				t.Errorf("pushed %+v, want %+v", p.sent, want)
			}
		})
	}
}

func TestScanPushRespectsSwitches(t *testing.T) {
	ctx := context.Background()
	for name, prefs := range map[string]Prefs{
		"kind off":  {Kinds: map[Kind]map[Channel]bool{KindScanDone: {ChannelPush: false}}},
		"group off": {Groups: map[Group]map[Channel]bool{GroupOwn: {ChannelPush: false}}},
	} {
		f := newFanout(t)
		p := f.pusher()
		mia := f.person(t, "mia", user.RoleUser, true)
		if _, err := f.svc.SetPreferences(ctx, mia, prefs); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		f.svc.pushScan(ctx, mia.ID, scanJob(ai.StateDone, "Kuchen", ""))
		if len(p.sent) != 0 {
			t.Errorf("%s: pushed %+v", name, p.sent)
		}
	}
}

func TestScanDoneIsPushOnly(t *testing.T) {
	for _, role := range []user.Role{user.RoleUser, user.RoleAdmin, user.RoleSuperadmin} {
		if slices.Contains(KindsFor(role, ChannelMail), KindScanDone) {
			t.Errorf("%s: scan_done by mail", role)
		}
		if !slices.Contains(KindsFor(role, ChannelPush), KindScanDone) {
			t.Errorf("%s: no scan_done by push", role)
		}
	}
}
