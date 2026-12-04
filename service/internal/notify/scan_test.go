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
// the member's own text is never called a scan; a draft without a title
// still says what is ready.
func TestScanFinishedPushesItsOwner(t *testing.T) {
	const own = "Omas Apfelkuchen, 200 g Butter"
	for name, tc := range map[string]struct {
		job         ai.ScanJob
		title, body string
	}{
		"done":            {scanJob(ai.StateDone, "Omas Apfelkuchen", ""), "Rezept fertig", "„Omas Apfelkuchen“ ist fertig gelesen"},
		"done untitled":   {scanJob(ai.StateDone, " ", ""), "Rezept fertig", "Dein gescanntes Rezept ist fertig gelesen"},
		"failed":          {scanJob(ai.StateFailed, "", ""), "Rezept nicht erkannt", "Sieh dir die Fotos an und versuch es nochmal"},
		"own text done":   {scanJob(ai.StateDone, "Omas Apfelkuchen", own), "Rezept fertig", "„Omas Apfelkuchen“ ist fertig geschrieben"},
		"own text failed": {scanJob(ai.StateFailed, "", own), "Rezept nicht geschrieben", "Dein Text ist noch da, versuch es nochmal"},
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
