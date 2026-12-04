package ai_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// script drives one fake run step by step.
type script struct {
	ctx  context.Context
	step chan step
}

type step struct {
	text  string
	end   *ai.Outcome
	panic bool
	done  chan struct{}
}

// say makes the run report the preview of text, the answer so far, and
// returns once it has.
func (s *script) say(text string) {
	done := make(chan struct{})
	s.step <- step{text: text, done: done}
	<-done
}

func (s *script) end(o ai.Outcome) { s.step <- step{end: &o} }

// fakeRuns hands each started run's script to the test, in start order.
type fakeRuns struct{ started chan *script }

func (f *fakeRuns) run(ctx context.Context, _ ai.Input, preview func(recipeimport.PreviewAnswer)) ai.Outcome {
	s := &script{ctx: ctx, step: make(chan step)}
	f.started <- s
	for {
		select {
		case st := <-s.step:
			switch {
			case st.panic:
				panic("boom")
			case st.end != nil:
				return *st.end
			}
			preview(recipeimport.Preview(st.text, nil))
			close(st.done)
		case <-ctx.Done():
			return ai.Outcome{Reason: "unreachable"}
		}
	}
}

type done struct {
	user string
	job  ai.ScanJob
}

type jobsEnv struct {
	*ai.Jobs
	f      *fakeRuns
	cancel context.CancelFunc
	dones  chan done
}

func newJobs(t *testing.T) *jobsEnv {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	f := &fakeRuns{started: make(chan *script)}
	e := &jobsEnv{Jobs: ai.NewJobs(ctx, f.run), f: f, cancel: cancel, dones: make(chan done, 16)}
	e.OnDone(func(user string, j ai.ScanJob) { e.dones <- done{user, j} })
	e.SetPushAfter(func(push func()) { push() })
	t.Cleanup(func() { cancel(); e.Wait() })
	return e
}

func (e *jobsEnv) start(t *testing.T, user string) (string, *script) {
	t.Helper()
	id, err := e.Start(user, ai.Input{Photos: []ai.Photo{{Data: []byte("p"), MIME: "image/png"}}})
	if err != nil {
		t.Fatalf("start for %s: %v", user, err)
	}
	return id, <-e.f.started
}

// watch follows a job in the background; frames get every frame and the
// channel closes when Watch returns.
func (e *jobsEnv) watch(ctx context.Context, user, id string) <-chan string {
	frames := make(chan string, 64)
	go func() {
		defer close(frames)
		e.Watch(ctx, user, id, func(s string) bool { frames <- s; return true })
	}()
	return frames
}

func next(t *testing.T, frames <-chan string) string {
	t.Helper()
	select {
	case f, ok := <-frames:
		if !ok {
			t.Fatal("watch ended")
		}
		return f
	case <-time.After(5 * time.Second):
		t.Fatal("no frame")
	}
	return ""
}

func ended(t *testing.T, frames <-chan string) {
	t.Helper()
	select {
	case f, ok := <-frames:
		if ok {
			t.Fatalf("frame %q, want the watch ended", f)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("watch did not end")
	}
}

func (e *jobsEnv) startIn(t *testing.T, user string, mode ai.Mode) {
	t.Helper()
	if _, err := e.Start(user, ai.Input{Mode: mode}); err != nil {
		t.Fatalf("start for %s in %s: %v", user, mode, err)
	}
	<-e.f.started
}

func TestJobsLimitRunningScansPerMemberAndPerMode(t *testing.T) {
	e := newJobs(t)
	e.startIn(t, "ann", ai.ModeText)
	if _, err := e.Start("ann", ai.Input{Mode: ai.ModePhoto}); !errors.Is(err, ai.ErrBusy) {
		t.Fatalf("second start of ann, other mode: %v, want ErrBusy", err)
	}
	if r := e.Room("ann", ai.ModePhoto); r != ai.RoomOwn {
		t.Fatalf("ann's room %q, want own", r)
	}
	e.startIn(t, "bob", ai.ModeText)
	if _, err := e.Start("cid", ai.Input{Mode: ai.ModeText}); !errors.Is(err, ai.ErrBusy) {
		t.Fatalf("third text scan: %v, want ErrBusy", err)
	}
	if r := e.Room("cid", ai.ModeText); r != ai.RoomFull {
		t.Fatalf("cid's text room %q, want full", r)
	}
	// The image model runs none yet: the text model's two do not count.
	if r := e.Room("cid", ai.ModePhoto); r != ai.RoomFree {
		t.Fatalf("cid's photo room %q, want free", r)
	}
	e.startIn(t, "cid", ai.ModePhoto)
}

func TestJobsTakeTheirLimitsFromTheSeam(t *testing.T) {
	e := newJobs(t)
	e.SetLimits(func(m ai.Mode) (int, int) {
		if m == ai.ModePhoto {
			return 2, 1
		}
		return 2, 3
	})
	e.startIn(t, "ann", ai.ModeText)
	e.startIn(t, "ann", ai.ModePhoto)
	if r := e.Room("bob", ai.ModePhoto); r != ai.RoomFull {
		t.Fatalf("bob's photo room %q, want full at one", r)
	}
	e.startIn(t, "bob", ai.ModeText)
}

// previewFrame is the event that sends the preview of text.
func previewFrame(t *testing.T, text string) string {
	t.Helper()
	b, err := json.Marshal(recipeimport.Preview(text, nil))
	if err != nil {
		t.Fatal(err)
	}
	return "event: preview\ndata: " + string(b) + "\n\n"
}

func TestJobsLateWatcherGetsThePreviewSoFar(t *testing.T) {
	e := newJobs(t)
	id, s := e.start(t, "ann")
	s.say("Cake\n")
	s.say("Cake\nZutaten\n1 Ei\n")
	frames := e.watch(context.Background(), "ann", id)
	if f := next(t, frames); f != previewFrame(t, "Cake\nZutaten\n1 Ei\n") {
		t.Fatalf("first frame %q", f)
	}
	// A line that reads as nothing new is no event.
	s.say("Cake\nZutaten\n1 Ei\n\n")
	s.say("Cake\nZutaten\n1 Ei\n0.5 Beutel Anis\n")
	if f := next(t, frames); f != previewFrame(t, "Cake\nZutaten\n1 Ei\n0.5 Beutel Anis\n") {
		t.Fatalf("second frame %q", f)
	}
	if got := e.List("ann")[0].Title; got != "Cake" {
		t.Fatalf("title while running %q", got)
	}
	s.end(ai.Outcome{Draft: []byte(`{"x":1}`), Title: "T"})
	if f := next(t, frames); f != "event: draft\ndata: {\"x\":1}\n\n" {
		t.Fatalf("final frame %q", f)
	}
	ended(t, frames)
	// A finished job answers its draft at once, without a preview.
	frames = e.watch(context.Background(), "ann", id)
	if f := next(t, frames); f != "event: draft\ndata: {\"x\":1}\n\n" {
		t.Fatalf("late final frame %q", f)
	}
	ended(t, frames)
}

func TestJobsEveryWatcherGetsTheEnd(t *testing.T) {
	e := newJobs(t)
	id, s := e.start(t, "ann")
	s.say("x")
	a, b := e.watch(context.Background(), "ann", id), e.watch(context.Background(), "ann", id)
	next(t, a)
	next(t, b)
	s.end(ai.Outcome{Reason: "timeout"})
	for _, w := range []<-chan string{a, b} {
		if f := next(t, w); f != "event: error\ndata: {\"reason\":\"timeout\"}\n\n" {
			t.Fatalf("final frame %q", f)
		}
		ended(t, w)
	}
}

func TestJobsOthersSeeNothing(t *testing.T) {
	e := newJobs(t)
	id, _ := e.start(t, "ann")
	if _, ok := e.Get("bob", id); ok {
		t.Error("bob gets ann's job")
	}
	if _, ok := e.Photo("bob", id, 0); ok {
		t.Error("bob gets ann's photo")
	}
	if e.Delete("bob", id) {
		t.Error("bob deletes ann's job")
	}
	if len(e.List("bob")) != 0 {
		t.Error("bob lists ann's job")
	}
	ended(t, e.watch(context.Background(), "bob", id))
}

func TestJobsOutliveTheRequest(t *testing.T) {
	e := newJobs(t)
	req, cancel := context.WithCancel(context.Background())
	id, s := e.start(t, "ann")
	frames := e.watch(req, "ann", id)
	cancel()
	ended(t, frames)
	if s.ctx.Err() != nil {
		t.Fatal("the run ended with its watcher")
	}
	s.end(ai.Outcome{Draft: []byte(`{}`)})
	if d := <-e.dones; d.job.State != ai.StateDone {
		t.Fatalf("state %s, want done", d.job.State)
	}
}

func TestJobsSweepDropsOldFinished(t *testing.T) {
	e := newJobs(t)
	old, s := e.start(t, "ann")
	s.end(ai.Outcome{Draft: []byte(`{}`)})
	<-e.dones
	running, _ := e.start(t, "ann")
	e.Sweep(time.Now().Add(23 * time.Hour))
	if n := len(e.List("ann")); n != 2 {
		t.Fatalf("%d jobs after 23 h, want 2", n)
	}
	e.Sweep(time.Now().Add(25 * time.Hour))
	got := e.List("ann")
	if len(got) != 1 || got[0].ID != running {
		t.Fatalf("after 25 h %v, want only the running %s (old %s)", got, running, old)
	}
}

func TestJobsKeepFourFinishedFailedGoFirst(t *testing.T) {
	e := newJobs(t)
	var ids []string
	for _, reason := range []string{"", "refused", "", "timeout", ""} {
		id, s := e.start(t, "ann")
		s.end(ai.Outcome{Draft: []byte(`{}`), Reason: reason})
		<-e.dones
		ids = append(ids, id)
	}
	got := map[string]bool{}
	for _, j := range e.List("ann") {
		got[j.ID] = true
	}
	// The oldest failed one went, not the oldest one.
	if len(got) != 4 || got[ids[1]] || !got[ids[0]] {
		t.Fatalf("kept %v of %v", got, ids)
	}
}

func TestJobsOnDone(t *testing.T) {
	e := newJobs(t)
	_, s := e.start(t, "ann")
	s.end(ai.Outcome{Draft: []byte(`{}`), Title: "Cake"})
	if d := <-e.dones; d.user != "ann" || d.job.State != ai.StateDone || d.job.Title != "Cake" {
		t.Fatalf("done %+v", d)
	}

	id, s := e.start(t, "ann")
	s.say("x")
	frames := e.watch(context.Background(), "ann", id)
	next(t, frames)
	s.end(ai.Outcome{Reason: "refused"})
	if d := <-e.dones; d.job.State != ai.StateFailed || *d.job.Reason.V != "refused" {
		t.Fatalf("failed %+v", d)
	}

	id, _ = e.start(t, "bob")
	e.Delete("bob", id)
	e.start(t, "cid")
	e.cancel()
	e.Wait()
	select {
	case d := <-e.dones:
		t.Fatalf("OnDone after delete or shutdown: %+v", d)
	default:
	}
	if n := len(e.List("cid")); n != 0 {
		t.Fatalf("a job canceled by the parent stays: %d", n)
	}
}

// The push waits out the grace and goes only to a job nobody took: an
// open watch stream proves nothing, a DELETE does, shutdown stops it.
func TestJobsPushOnlyWhatWasNotTaken(t *testing.T) {
	for name, tc := range map[string]struct {
		between func(e *jobsEnv, id string)
		push    bool
	}{
		"half-open watcher": {func(*jobsEnv, string) {}, true},
		"consumed":          {func(e *jobsEnv, id string) { e.Delete("ann", id) }, false},
		"closed":            {func(e *jobsEnv, _ string) { e.Close() }, false},
		"shutdown":          {func(e *jobsEnv, _ string) { e.cancel() }, false},
	} {
		t.Run(name, func(t *testing.T) {
			e := newJobs(t)
			pending := make(chan func(), 1)
			e.SetPushAfter(func(push func()) { pending <- push })
			id, s := e.start(t, "ann")
			s.say("x")
			frames := e.watch(context.Background(), "ann", id)
			next(t, frames)
			s.end(ai.Outcome{Draft: []byte(`{}`), Title: "Cake"})
			push := <-pending
			tc.between(e, id)
			push()
			select {
			case d := <-e.dones:
				if !tc.push || d.job.ID != id {
					t.Fatalf("pushed %+v", d)
				}
			default:
				if tc.push {
					t.Fatal("no push")
				}
			}
		})
	}
}

func TestJobsPanickingRunFails(t *testing.T) {
	e := newJobs(t)
	_, s := e.start(t, "ann")
	s.step <- step{panic: true}
	if d := <-e.dones; d.job.State != ai.StateFailed || *d.job.Reason.V != "unreachable" {
		t.Fatalf("job %+v, want failed as unreachable", d.job)
	}
	e.start(t, "ann")
}

func TestJobsSayTheirMode(t *testing.T) {
	e := newJobs(t)
	if _, err := e.Start("ann", ai.Input{Mode: ai.ModeText, Text: "t"}); err != nil {
		t.Fatal(err)
	}
	<-e.f.started
	if got := e.List("ann")[0].Mode; got != ai.ModeText {
		t.Fatalf("mode %q, want text", got)
	}
}

func TestJobsTitleWhileRunning(t *testing.T) {
	raw, err := os.ReadFile("../recipeimport/testdata/ai-answers/chatter.txt")
	if err != nil {
		t.Fatal(err)
	}
	e := newJobs(t)
	_, s := e.start(t, "ann")
	text := string(raw)
	cut := len("Here is the recipe from your photo:\n\n```text\nLemon drizzle cake\nA moi")
	s.say(text[:cut])
	if got := e.List("ann")[0].Title; got != "Lemon drizzle cake" {
		t.Fatalf("title %q", got)
	}
}

func TestJobsCloseEndsWatches(t *testing.T) {
	e := newJobs(t)
	id, s := e.start(t, "ann")
	s.say("x")
	frames := e.watch(context.Background(), "ann", id)
	next(t, frames)
	e.Close()
	ended(t, frames)
	if s.ctx.Err() != nil {
		t.Fatal("Close canceled the run")
	}
}
