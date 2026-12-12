package ai_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/s-frei/rezepte/service/internal/ai"
	"github.com/s-frei/rezepte/service/internal/db/dbtest"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
	"github.com/s-frei/rezepte/service/internal/user"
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

func (f *fakeRuns) run(ctx context.Context, _ ai.Input, preview func(any)) ai.Outcome {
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

// watch follows ann's job in the background; frames get every frame and
// the channel closes when Watch returns.
func (e *jobsEnv) watch(ctx context.Context, id string) <-chan string {
	frames := make(chan string, 64)
	go func() {
		defer close(frames)
		e.Watch(ctx, "ann", id, func(s string) bool { frames <- s; return true })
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

// A model runs its n scans at once: a member who runs n sees "own", anyone
// else "full"; the other model counts its own.
func TestJobsLimitRunningScansPerModel(t *testing.T) {
	e := newJobs(t)
	e.SetLimits(func(mode ai.Mode) (ai.Kind, int) {
		model, _ := ai.DefaultLimits(mode)
		return model, 2
	})
	e.startIn(t, "ann", ai.ModeText)
	if r := e.Room("ann", ai.ModeText); r != ai.RoomFree {
		t.Fatalf("ann's text room with one of two %q, want free", r)
	}
	e.startIn(t, "ann", ai.ModeText)
	if _, err := e.Start("ann", ai.Input{Mode: ai.ModeText}); !errors.Is(err, ai.ErrBusy) {
		t.Fatalf("third text start of ann: %v, want ErrBusy", err)
	}
	if r := e.Room("ann", ai.ModeText); r != ai.RoomOwn {
		t.Fatalf("ann's text room %q, want own", r)
	}
	if _, err := e.Start("bob", ai.Input{Mode: ai.ModeText}); !errors.Is(err, ai.ErrBusy) {
		t.Fatalf("bob's text scan: %v, want ErrBusy", err)
	}
	if r := e.Room("bob", ai.ModeText); r != ai.RoomFull {
		t.Fatalf("bob's text room %q, want full", r)
	}
	// The image model runs none: the text model's two do not count.
	if r := e.Room("bob", ai.ModePhoto); r != ai.RoomFree {
		t.Fatalf("bob's photo room %q, want free", r)
	}
	e.startIn(t, "bob", ai.ModePhoto)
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
	frames := e.watch(context.Background(), id)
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
	s.end(ai.Outcome{Result: []byte(`{"x":1}`), Title: "T"})
	if f := next(t, frames); f != "event: draft\ndata: {\"x\":1}\n\n" {
		t.Fatalf("final frame %q", f)
	}
	ended(t, frames)
	// A finished job answers its draft at once, without a preview.
	frames = e.watch(context.Background(), id)
	if f := next(t, frames); f != "event: draft\ndata: {\"x\":1}\n\n" {
		t.Fatalf("late final frame %q", f)
	}
	ended(t, frames)
}

func TestJobsEveryWatcherGetsTheEnd(t *testing.T) {
	e := newJobs(t)
	id, s := e.start(t, "ann")
	s.say("x")
	a, b := e.watch(context.Background(), id), e.watch(context.Background(), id)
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

func TestJobsSweepDropsOldFinished(t *testing.T) {
	e := newJobs(t)
	old, s := e.start(t, "ann")
	s.end(ai.Outcome{Result: []byte(`{}`)})
	<-e.dones
	running, _ := e.start(t, "ann")
	e.Sweep(time.Now().Add(7*24*time.Hour - time.Hour))
	if n := len(e.List("ann")); n != 2 {
		t.Fatalf("%d jobs after 7 days less an hour, want 2", n)
	}
	e.Sweep(time.Now().Add(7*24*time.Hour + time.Hour))
	got := e.List("ann")
	if len(got) != 1 || got[0].ID != running {
		t.Fatalf("after 7 days %v, want only the running %s (old %s)", got, running, old)
	}
}

func TestJobsKeepFourFinishedFailedGoFirst(t *testing.T) {
	e := newJobs(t)
	var ids []string
	for _, reason := range []string{"", "refused", "", "timeout", ""} {
		id, s := e.start(t, "ann")
		s.end(ai.Outcome{Result: []byte(`{}`), Reason: reason})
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
	s.end(ai.Outcome{Result: []byte(`{}`), Title: "Cake"})
	if d := <-e.dones; d.user != "ann" || d.job.State != ai.StateDone || d.job.Title != "Cake" {
		t.Fatalf("done %+v", d)
	}

	id, s := e.start(t, "ann")
	s.say("x")
	frames := e.watch(context.Background(), id)
	next(t, frames)
	s.end(ai.Outcome{Reason: "refused"})
	if d := <-e.dones; d.job.State != ai.StateFailed || *d.job.Reason != "refused" {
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

// The push waits out the grace and goes only to a job nobody took or saw:
// an open watch stream proves nothing, a DELETE or a seen does, shutdown
// stops it.
func TestJobsPushOnlyWhatWasNotTaken(t *testing.T) {
	for name, tc := range map[string]struct {
		between func(e *jobsEnv, id string)
		push    bool
	}{
		"half-open watcher": {func(*jobsEnv, string) {}, true},
		"consumed":          {func(e *jobsEnv, id string) { e.Delete("ann", id) }, false},
		"seen":              {func(e *jobsEnv, id string) { e.Seen("ann", id) }, false},
		"closed":            {func(e *jobsEnv, _ string) { e.Close() }, false},
		"shutdown":          {func(e *jobsEnv, _ string) { e.cancel() }, false},
	} {
		t.Run(name, func(t *testing.T) {
			e := newJobs(t)
			pending := make(chan func(), 1)
			e.SetPushAfter(func(push func()) { pending <- push })
			id, s := e.start(t, "ann")
			s.say("x")
			frames := e.watch(context.Background(), id)
			next(t, frames)
			s.end(ai.Outcome{Result: []byte(`{}`), Title: "Cake"})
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
	if d := <-e.dones; d.job.State != ai.StateFailed || *d.job.Reason != "internal" {
		t.Fatalf("job %+v, want failed as internal", d.job)
	}
	e.start(t, "ann")
}

func TestJobsCloseEndsWatches(t *testing.T) {
	e := newJobs(t)
	id, s := e.start(t, "ann")
	s.say("x")
	frames := e.watch(context.Background(), id)
	next(t, frames)
	e.Close()
	ended(t, frames)
	if s.ctx.Err() != nil {
		t.Fatal("Close canceled the run")
	}
}

func TestJobsTakeEachModelsScansAtOnceFromTheSettings(t *testing.T) {
	ctx := context.Background()
	settings := newService(t)
	save := func(scans int) {
		t.Helper()
		m := ai.Model{BaseURL: "https://api.example.com/v1", ModelID: "vision", Scans: scans}
		if err := settings.Save(ctx, ai.KindImage, m, nil, ""); err != nil {
			t.Fatal(err)
		}
	}
	e := newJobs(t)
	e.SetLimits(settings.Limits(ctx))

	// Set to one, the image model refuses a second scan, a text scan going to
	// it too while there is no text model.
	save(1)
	e.startIn(t, "ann", ai.ModePhoto)
	if _, err := e.Start("bob", ai.Input{Mode: ai.ModePhoto}); !errors.Is(err, ai.ErrBusy) {
		t.Fatalf("second scan at one: %v, want ErrBusy", err)
	}
	// A text scan without a text model goes to the image model and counts
	// on its one.
	if _, err := e.Start("bob", ai.Input{Mode: ai.ModeText}); !errors.Is(err, ai.ErrBusy) {
		t.Fatalf("text scan on the busy image model: %v, want ErrBusy", err)
	}
	if r := e.Room("bob", ai.ModeText); r != ai.RoomFull {
		t.Fatalf("text room without a text model %q, want full at the image model's one", r)
	}

	// Set to three, without a restart, it takes three, one member's included.
	save(3)
	e.startIn(t, "ann", ai.ModePhoto)
	e.startIn(t, "cid", ai.ModePhoto)
	if _, err := e.Start("dan", ai.Input{Mode: ai.ModePhoto}); !errors.Is(err, ai.ErrBusy) {
		t.Fatalf("fourth scan at three: %v, want ErrBusy", err)
	}
}

// A list write holds a slot on the model as a scan does: on a model that
// runs one at a time, either blocks the other until it ends.
func TestJobsHoldCountsAsARunningScan(t *testing.T) {
	e := newJobs(t)
	e.SetLimits(func(ai.Mode) (ai.Kind, int) { return ai.KindText, 1 })
	release, err := e.Hold("ann", ai.ModeText)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.Start("bob", ai.Input{Mode: ai.ModeText}); !errors.Is(err, ai.ErrBusy) {
		t.Fatalf("scan beside a held slot: %v, want ErrBusy", err)
	}
	if r := e.Room("ann", ai.ModeText); r != ai.RoomOwn {
		t.Fatalf("ann's room while she holds %q, want own", r)
	}
	release()
	e.startIn(t, "bob", ai.ModeText)
	if _, err := e.Hold("ann", ai.ModeText); !errors.Is(err, ai.ErrBusy) {
		t.Fatalf("hold beside a running scan: %v, want ErrBusy", err)
	}
}

// A finished job keeps its pages for the gallery, never the crops the
// model read or the model's key.
func TestJobsFinishedKeepNoCropOrKey(t *testing.T) {
	js := ai.NewJobs(t.Context(), func(context.Context, ai.Input, func(any)) ai.Outcome {
		return ai.Outcome{Reason: "refused"}
	})
	id, err := js.Start("ann", ai.Input{Mode: ai.ModePhoto, Model: ai.Model{Key: "sk"}, Photos: []ai.Photo{{Data: []byte{1}, Crop: []byte{2}}}})
	if err != nil {
		t.Fatal(err)
	}
	js.Wait()
	if p, ok := js.Photo("ann", id, 0); !ok || p.Data == nil || p.Crop != nil || js.ModelKey(id) != "" {
		t.Fatalf("photo %+v, key %q", p, js.ModelKey(id))
	}
}

// Finished jobs outlive a restart: a new Jobs on the same database lists
// them with their pages, regions and draft, until they are taken or a week
// has passed. Running ones are simply gone.
func TestJobsPersistFinishedAcrossARestart(t *testing.T) {
	ctx := t.Context()
	conn := dbtest.Open(t)
	ann, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "ann", Password: "pw", Role: user.RoleUser})
	if err != nil {
		t.Fatal(err)
	}
	restart := func(run ai.RunFunc) *ai.Jobs {
		js := ai.NewJobs(ctx, run)
		if err := js.Persist(ctx, conn); err != nil {
			t.Fatal(err)
		}
		return js
	}
	done := func(context.Context, ai.Input, func(any)) ai.Outcome {
		return ai.Outcome{Result: []byte(`{"recipe":{"title":"Kuchen"}}`), Title: "Kuchen"}
	}
	js := restart(done)
	region := &image.Region{X: 0, Y: 0.5, W: 1, H: 0.5}
	in := ai.Input{Mode: ai.ModePhoto, Photos: []ai.Photo{{Data: []byte("page"), MIME: "image/png", Region: region}}}
	kept, err := js.Start(ann.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	js.Wait()
	taken, _ := js.Start(ann.ID, in)
	js.Wait()
	js.Delete(ann.ID, taken)
	js.SetLimits(func(ai.Mode) (ai.Kind, int) { return ai.KindImage, 2 })
	release := make(chan struct{})
	defer close(release)
	js2 := restart(func(ctx context.Context, _ ai.Input, _ func(any)) ai.Outcome {
		select {
		case <-release:
		case <-ctx.Done():
		}
		return ai.Outcome{}
	})
	if _, err := js2.Start(ann.ID, in); err != nil { // running: never kept
		t.Fatal(err)
	}

	js3 := restart(done)
	got := js3.List(ann.ID)
	if len(got) != 1 || got[0].ID != kept || got[0].State != ai.StateDone || got[0].Title != "Kuchen" || got[0].Regions[0].V == nil {
		t.Fatalf("after a restart %+v, want only %s done", got, kept)
	}
	if p, ok := js3.Photo(ann.ID, kept, 0); !ok || string(p.Data) != "page" || p.MIME != "image/png" || *p.Region != *region {
		t.Fatalf("photo %+v", p)
	}
	var frames []string
	js3.Watch(ctx, ann.ID, kept, func(s string) bool { frames = append(frames, s); return true })
	if len(frames) != 1 || frames[0] != "event: draft\ndata: {\"recipe\":{\"title\":\"Kuchen\"}}\n\n" {
		t.Fatalf("watch %q", frames)
	}

	js3.Sweep(time.Now().Add(8 * 24 * time.Hour))
	if got := restart(done).List(ann.ID); len(got) != 0 {
		t.Fatalf("after a week %+v, want none", got)
	}
}

// A deleted account's scans go: the finished one from memory and the
// database, the running one canceled and never kept when it ends, and it
// no longer counts on its model. Another member's stay.
func TestJobsDropUser(t *testing.T) {
	ctx := t.Context()
	conn := dbtest.Open(t)
	users := user.NewService(conn, "")
	var ids []string
	for _, name := range []string{"ann", "bob"} {
		u, err := users.Create(ctx, user.CreateParams{Username: name, Password: "pw", Role: user.RoleUser})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, u.ID)
	}
	ann, bob := ids[0], ids[1]
	// A text scan waits for its end; a photo scan is done at once.
	run := func(ctx context.Context, in ai.Input, _ func(any)) ai.Outcome {
		if in.Mode == ai.ModeText {
			<-ctx.Done()
		}
		return ai.Outcome{Result: []byte(`{}`), Title: "Kuchen"}
	}
	restart := func() *ai.Jobs {
		js := ai.NewJobs(ctx, run)
		if err := js.Persist(ctx, conn); err != nil {
			t.Fatal(err)
		}
		js.SetLimits(func(ai.Mode) (ai.Kind, int) { return ai.KindImage, 2 })
		return js
	}
	js := restart()
	if _, err := js.Start(ann, ai.Input{Mode: ai.ModePhoto}); err != nil {
		t.Fatal(err)
	}
	js.Wait()
	if _, err := js.Start(ann, ai.Input{Mode: ai.ModeText, Text: "x"}); err != nil {
		t.Fatal(err)
	}
	bobs, err := js.Start(bob, ai.Input{Mode: ai.ModeText, Text: "x"})
	if err != nil {
		t.Fatal(err)
	}
	if r := js.Room(bob, ai.ModeText); r != ai.RoomFull {
		t.Fatalf("room before %q, want full", r)
	}

	js.DropUser(ann)
	if got := js.List(ann); len(got) != 0 {
		t.Fatalf("ann's jobs after the drop %+v", got)
	}
	if got := js.List(bob); len(got) != 1 {
		t.Fatalf("bob's jobs after the drop %+v, want his running one", got)
	}
	if r := js.Room(bob, ai.ModeText); r != ai.RoomFree {
		t.Fatalf("room after %q, want free: ann's running scan still counts", r)
	}
	// Every run ended: ann's dropped one wrote nothing on its way out.
	js.Delete(bob, bobs)
	js.Wait()
	if got := restart().List(ann); len(got) != 0 {
		t.Fatalf("ann's kept jobs after a restart %+v", got)
	}
}

// A scan that started while its account was being deleted, after
// DropUser ran, cannot be kept once it ends: it leaves memory too, instead
// of staying there until the sweep.
func TestJobsFinishedForADeletedAccountGoes(t *testing.T) {
	ctx := t.Context()
	conn := dbtest.Open(t)
	ann, err := user.NewService(conn, "").Create(ctx, user.CreateParams{Username: "ann", Password: "pw", Role: user.RoleUser})
	if err != nil {
		t.Fatal(err)
	}
	release := make(chan struct{})
	js := ai.NewJobs(ctx, func(context.Context, ai.Input, func(any)) ai.Outcome {
		<-release
		return ai.Outcome{Result: []byte(`{}`), Title: "Kuchen"}
	})
	if err := js.Persist(ctx, conn); err != nil {
		t.Fatal(err)
	}
	if _, err := js.Start(ann.ID, ai.Input{Mode: ai.ModePhoto, Photos: []ai.Photo{{Data: []byte("page"), MIME: "image/png"}}}); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, ann.ID); err != nil {
		t.Fatal(err)
	}
	close(release)
	js.Wait()
	if got := js.List(ann.ID); len(got) != 0 {
		t.Fatalf("jobs of a deleted account %+v, want none", got)
	}
}

// scansFrame reads the next frame of a WatchScans, skipping pings.
func scansFrame(t *testing.T, frames <-chan string) ai.ScanState {
	t.Helper()
	for {
		f := next(t, frames)
		if f == ": ping\n\n" {
			continue
		}
		data, ok := strings.CutPrefix(f, "event: scans\ndata: ")
		if !ok {
			t.Fatalf("frame %q, want event scans", f)
		}
		var s ai.ScanState
		if err := json.Unmarshal([]byte(data), &s); err != nil {
			t.Fatal(err)
		}
		return s
	}
}

// A member's stream sends their room and jobs at once, then whenever a
// job of anyone's starts or ends, or a slot is held or given back.
func TestJobsWatchScansFollowsRoomAndJobs(t *testing.T) {
	e := newJobs(t)
	e.SetLimits(func(ai.Mode) (ai.Kind, int) { return ai.KindText, 1 })
	follow := func(user string) <-chan string {
		frames := make(chan string, 64)
		go e.WatchScans(t.Context(), user, func(s string) bool { frames <- s; return true })
		return frames
	}
	bob, ann := follow("bob"), follow("ann")
	free := ai.ScanRoom{Photo: ai.RoomFree, Text: ai.RoomFree}
	if s := scansFrame(t, bob); s.Room != free || len(s.Jobs) != 0 {
		t.Fatalf("bob on connecting: %+v", s)
	}
	scansFrame(t, ann)

	_, run := e.start(t, "ann")
	if s := scansFrame(t, bob); s.Room.Photo != ai.RoomFull || len(s.Jobs) != 0 {
		t.Fatalf("bob while ann scans: %+v", s)
	}
	if s := scansFrame(t, ann); s.Room.Photo != ai.RoomOwn || len(s.Jobs) != 1 || s.Jobs[0].State != ai.StateRunning {
		t.Fatalf("ann while she scans: %+v", s)
	}
	run.end(ai.Outcome{Reason: "refused"})
	if s := scansFrame(t, bob); s.Room != free {
		t.Fatalf("bob after ann's scan ended: %+v", s)
	}
	if s := scansFrame(t, ann); s.Room != free || len(s.Jobs) != 1 || s.Jobs[0].State != ai.StateFailed {
		t.Fatalf("ann after her scan ended: %+v", s)
	}

	release, err := e.Hold("ann", ai.ModeText)
	if err != nil {
		t.Fatal(err)
	}
	if s := scansFrame(t, bob); s.Room.Text != ai.RoomFull {
		t.Fatalf("bob while ann holds: %+v", s)
	}
	release()
	if s := scansFrame(t, bob); s.Room != free {
		t.Fatalf("bob after ann gave it back: %+v", s)
	}
}
