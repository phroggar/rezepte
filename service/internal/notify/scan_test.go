package notify

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/push"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/user"
)

func scanJob(state, title string) ai.ScanJob {
	j := ai.ScanJob{ID: "J0B", State: state, Title: title}
	if state == ai.StateFailed {
		reason := "no-recipe-in-text"
		j.Reason = recipe.OrNull[string]{V: &reason}
	}
	return j
}

func TestScanDonePushesItsOwner(t *testing.T) {
	f := newFanout(t)
	p := &fakePusher{ch: make(chan pushed, 1)}
	f.svc.pusher = p
	mia := f.person(t, "mia", user.RoleUser, false)
	f.svc.ScanFinished(mia.ID, scanJob(ai.StateDone, "Omas Apfelkuchen"))
	select {
	case got := <-p.ch:
		want := push.Message{Kind: "scan_done", Title: "Rezept fertig", Body: "„Omas Apfelkuchen“ ist fertig gelesen", URL: "/import?scan=J0B", Tag: "scan:J0B"}
		if got.to != mia.ID || got.m != want {
			t.Errorf("pushed %+v, want %+v to mia", got, want)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no push")
	}
}

// A draft without a title still says what is ready.
func TestScanDoneUntitled(t *testing.T) {
	f := newFanout(t)
	p := f.pusher()
	mia := f.person(t, "mia", user.RoleUser, true)
	f.svc.pushScan(context.Background(), mia.ID, scanJob(ai.StateDone, " "))
	if len(p.sent) != 1 || p.sent[0].m.Body != "Dein gescanntes Rezept ist fertig gelesen" {
		t.Errorf("pushed %+v", p.sent)
	}
}

func TestScanFailedPushes(t *testing.T) {
	f := newFanout(t)
	p := f.pusher()
	mia := f.person(t, "mia", user.RoleUser, true)
	f.svc.pushScan(context.Background(), mia.ID, scanJob(ai.StateFailed, ""))
	if len(p.sent) != 1 || p.sent[0].m.Title != "Rezept nicht erkannt" || p.sent[0].m.URL != "/import?scan=J0B" || p.sent[0].m.Tag != "scan:J0B" {
		t.Errorf("pushed %+v", p.sent)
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
		f.svc.pushScan(ctx, mia.ID, scanJob(ai.StateDone, "Kuchen"))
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

// A job of the member's own text is never called a scan.
func TestScanOfOwnTextSpeaksOfWriting(t *testing.T) {
	f := newFanout(t)
	p := f.pusher()
	mia := f.person(t, "mia", user.RoleUser, true)
	done := scanJob(ai.StateDone, "Omas Apfelkuchen")
	done.Text = "Omas Apfelkuchen, 200 g Butter"
	failed := scanJob(ai.StateFailed, "")
	failed.Text = done.Text
	f.svc.pushScan(context.Background(), mia.ID, done)
	f.svc.pushScan(context.Background(), mia.ID, failed)
	if len(p.sent) != 2 || p.sent[0].m.Body != "„Omas Apfelkuchen“ ist fertig geschrieben" || p.sent[1].m.Title != "Rezept nicht geschrieben" || p.sent[1].m.Body != "Dein Text ist noch da, versuch es nochmal" {
		t.Errorf("pushed %+v", p.sent)
	}
}
