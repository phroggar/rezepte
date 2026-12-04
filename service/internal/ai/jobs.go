package ai

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// ErrBusy means a scan of this person runs, or the instance runs as many
// in the mode as it allows.
var ErrBusy = errors.New("busy")

const (
	maxFinishedPerUser = 4
	jobLifetime        = 24 * time.Hour
)

// Limits says how many scans may run at once when a new one goes to mode:
// perUser counts one member's running scans in any mode, total counts
// the instance's running scans in that mode (that is, on its model).
type Limits func(mode Mode) (perUser, total int)

// DefaultLimits is one scan per member and two per model.
func DefaultLimits(Mode) (perUser, total int) { return 1, 2 }

// Room is whether a scan in a mode could start now, as the member sees it.
type Room string

// The answers of Jobs.Room.
const (
	RoomFree Room = "free" // it would start
	RoomOwn  Room = "own"  // the member's own scans fill their limit
	RoomFull Room = "full" // the instance runs as many in the mode as it allows
)

// pushGrace is how long a scan that ended waits before it pushes its
// member: the scan screen deletes a job about a second after it showed its
// draft or error, so a job still there was not seen. A stream that merely
// stays open proves nothing; a locked phone holds one for minutes.
const pushGrace = 10 * time.Second

// pingEvery is how often a watch stream sends a comment while the model is
// silent. A variable so tests can shorten it.
var pingEvery = 5 * time.Second

// Job states.
const (
	StateRunning = "running"
	StateDone    = "done"
	StateFailed  = "failed"
)

// Photo is one uploaded page, kept whole for the gallery. In photo mode the
// model gets Crop, the framed region as a JPEG, where there is one, else Data.
type Photo struct {
	Data   []byte
	MIME   string
	Region *image.Region
	Crop   []byte
}

// Input is what a scan reads: the model it asks, the member's language and
// the pages.
type Input struct {
	Mode   Mode
	Model  Model
	Locale string
	Text   string
	Photos []Photo
}

// Outcome is how a run ended: a draft (JSON) with its title, or a reason.
type Outcome struct {
	Draft  json.RawMessage
	Title  string
	Reason string
}

// RunFunc runs one scan on ctx, reporting through preview the draft the
// model's answer reads as so far, whenever a line of it completes.
type RunFunc func(ctx context.Context, in Input, preview func(recipeimport.PreviewAnswer)) Outcome

// ScanJob is a scan as its owner sees it.
type ScanJob struct {
	ID         string                        `json:"id"`
	State      string                        `json:"state" enum:"running,done,failed"`
	Title      string                        `json:"title" doc:"The title the answer reads as so far while running, the draft's title once done"`
	StartedAt  time.Time                     `json:"startedAt"`
	FinishedAt recipe.OrNull[time.Time]      `json:"finishedAt" doc:"Null while running"`
	Reason     recipe.OrNull[string]         `json:"reason" doc:"Why it failed: unreachable, refused, timeout or no-recipe-in-text; null otherwise"`
	Photos     int                           `json:"photos" doc:"How many pages it holds, served under photos/{n}"`
	Mode       Mode                          `json:"mode" enum:"photo,text" doc:"What went to the model: the photos or the recognized text"`
	Regions    []recipe.OrNull[image.Region] `json:"regions" nullable:"false" doc:"Each page's framed region, null for the whole page"`
	Text       string                        `json:"text,omitempty" doc:"The member's own text, for a scan of text alone (no photos)"`
}

type job struct {
	ScanJob
	user    string
	in      Input
	preview json.RawMessage // the latest preview, as its event sends it
	title   string          // the preview's title
	draft   json.RawMessage
	cancel  context.CancelFunc
	changed chan struct{} // closed and replaced on every change, closed for good once gone
}

// Jobs keeps scans in memory: one mutex over one map.
// ponytail: worst case 5 jobs × 4 photos × 4 MiB per person for 24 h in
// memory; move them into a table if that ever matters.
type Jobs struct {
	ctx    context.Context
	run    RunFunc
	limits Limits
	mu     sync.Mutex
	jobs   map[string]*job
	onDone func(userID string, j ScanJob)
	after  func(f func()) // runs f once pushGrace passed; tests replace it
	closed chan struct{}
	close  sync.Once
	wg     sync.WaitGroup // the runs, so tests can wait for them
}

// NewJobs runs every job on its own child of ctx, never on a request's.
func NewJobs(ctx context.Context, run RunFunc) *Jobs {
	return &Jobs{
		ctx: ctx, run: run, limits: DefaultLimits, jobs: map[string]*job{}, closed: make(chan struct{}),
		after: func(f func()) { time.AfterFunc(pushGrace, f) },
	}
}

// OnDone sets fn to be called pushGrace after a run ended by itself, done
// or failed, if the job is still there: never after Delete, Close or the
// parent context's end. Set it before the first Start.
func (js *Jobs) OnDone(fn func(userID string, j ScanJob)) { js.onDone = fn }

// SetLimits replaces DefaultLimits; the settings plug in here. Set it
// before the first Start.
func (js *Jobs) SetLimits(fn Limits) { js.limits = fn }

// Room says whether userID could start a scan in mode now. Start decides
// again under its lock: this is the answer before any upload.
func (js *Jobs) Room(userID string, mode Mode) Room {
	js.mu.Lock()
	defer js.mu.Unlock()
	return js.room(userID, mode)
}

// room is Room; the caller holds the lock.
func (js *Jobs) room(userID string, mode Mode) Room {
	perUser, total := js.limits(mode)
	mine, all := 0, 0
	for _, j := range js.jobs {
		if j.State != StateRunning {
			continue
		}
		if j.user == userID {
			mine++
		}
		if j.in.Mode == mode {
			all++
		}
	}
	switch {
	case mine >= perUser:
		return RoomOwn
	case all >= total:
		return RoomFull
	}
	return RoomFree
}

// Start runs in as userID's job and returns its id, or ErrBusy.
func (js *Jobs) Start(userID string, in Input) (string, error) {
	js.mu.Lock()
	defer js.mu.Unlock()
	if js.room(userID, in.Mode) != RoomFree {
		return "", ErrBusy
	}
	ctx, cancel := context.WithCancel(js.ctx)
	j := &job{
		ScanJob: ScanJob{ID: rand.Text(), State: StateRunning, StartedAt: time.Now().UTC(), Photos: len(in.Photos), Mode: in.Mode, Regions: regions(in.Photos), Text: ownText(in)},
		user:    userID, in: in, cancel: cancel, changed: make(chan struct{}),
	}
	js.jobs[j.ID] = j
	js.wg.Go(func() { js.exec(ctx, j) })
	return j.ID, nil
}

func (js *Jobs) exec(ctx context.Context, j *job) {
	out := Outcome{Reason: "unreachable"} // a panic is ours, never the provider's: worth a retry
	func() {
		defer func() {
			if r := recover(); r != nil {
				slog.Error("ai: scan panicked", "panic", r)
			}
		}()
		out = js.run(ctx, j.in, func(d recipeimport.PreviewAnswer) {
			b, err := json.Marshal(d)
			if err != nil {
				panic(fmt.Errorf("encode preview: %w", err)) // a draft always encodes
			}
			js.mu.Lock()
			defer js.mu.Unlock()
			// A removed job's channel is closed for good; a line that
			// changed nothing (a blank one, the fence) is not news.
			if js.jobs[j.ID] == j && !bytes.Equal(b, j.preview) {
				j.preview, j.title = b, d.Recipe.Title
				j.notify()
			}
		})
	}()
	js.finish(j, out)
}

// notify wakes the job's watchers; the caller holds the lock.
func (j *job) notify() {
	close(j.changed)
	j.changed = make(chan struct{})
}

func (js *Jobs) finish(j *job, out Outcome) {
	js.mu.Lock()
	j.cancel()
	if js.jobs[j.ID] != j {
		js.mu.Unlock() // deleted or dropped already
		return
	}
	if js.ctx.Err() != nil {
		// The parent ended: the process stops, nobody is told.
		js.remove(j)
		js.mu.Unlock()
		return
	}
	now := time.Now().UTC()
	j.FinishedAt = recipe.OrNull[time.Time]{V: &now}
	if out.Reason != "" {
		j.State, j.Reason = StateFailed, recipe.OrNull[string]{V: &out.Reason}
	} else {
		j.State, j.draft, j.Title = StateDone, out.Draft, out.Title
	}
	snap := j.ScanJob
	j.notify()
	js.dropOverflow(j)
	onDone := js.onDone
	js.mu.Unlock()
	if onDone == nil {
		return
	}
	js.after(func() {
		js.mu.Lock()
		live := js.jobs[j.ID] == j && js.ctx.Err() == nil
		js.mu.Unlock()
		select {
		case <-js.closed:
			live = false
		default:
		}
		if live {
			onDone(j.user, snap)
		}
	})
}

// dropOverflow keeps maxFinishedPerUser finished jobs of j's owner,
// dropping the oldest, failed ones first, never j itself.
func (js *Jobs) dropOverflow(j *job) {
	var done []*job
	for _, o := range js.jobs {
		if o.user == j.user && o.State != StateRunning {
			done = append(done, o)
		}
	}
	slices.SortFunc(done, func(a, b *job) int {
		if (a.State == StateFailed) != (b.State == StateFailed) {
			if a.State == StateFailed {
				return -1
			}
			return 1
		}
		return a.FinishedAt.V.Compare(*b.FinishedAt.V)
	})
	for i := 0; len(done) > maxFinishedPerUser && i < len(done); {
		if done[i] == j {
			i++
			continue
		}
		js.remove(done[i])
		done = slices.Delete(done, i, i+1)
	}
}

// remove forgets j and ends its watchers; the caller holds the lock.
func (js *Jobs) remove(j *job) {
	delete(js.jobs, j.ID)
	j.cancel()
	close(j.changed)
}

func (js *Jobs) get(userID, id string) *job {
	if j := js.jobs[id]; j != nil && j.user == userID {
		return j
	}
	return nil
}

// List returns userID's jobs, oldest first.
func (js *Jobs) List(userID string) []ScanJob {
	js.mu.Lock()
	defer js.mu.Unlock()
	out := []ScanJob{}
	for _, j := range js.jobs {
		if j.user != userID {
			continue
		}
		s := j.ScanJob
		if s.State == StateRunning {
			s.Title = j.title
		}
		out = append(out, s)
	}
	slices.SortFunc(out, func(a, b ScanJob) int {
		return a.StartedAt.Compare(b.StartedAt)
	})
	return out
}

// Get reports whether userID has job id.
func (js *Jobs) Get(userID, id string) (ScanJob, bool) {
	js.mu.Lock()
	defer js.mu.Unlock()
	if j := js.get(userID, id); j != nil {
		return j.ScanJob, true
	}
	return ScanJob{}, false
}

// Photo returns page n of userID's job id.
func (js *Jobs) Photo(userID, id string, n int) (Photo, bool) {
	js.mu.Lock()
	defer js.mu.Unlock()
	j := js.get(userID, id)
	if j == nil || n < 0 || n >= len(j.in.Photos) {
		return Photo{}, false
	}
	return j.in.Photos[n], true
}

// Delete cancels a running job or discards a finished one.
func (js *Jobs) Delete(userID, id string) bool {
	js.mu.Lock()
	defer js.mu.Unlock()
	j := js.get(userID, id)
	if j != nil {
		js.remove(j)
	}
	return j != nil
}

// Sweep drops jobs finished before now minus a day.
func (js *Jobs) Sweep(now time.Time) {
	js.mu.Lock()
	defer js.mu.Unlock()
	for _, j := range js.jobs {
		if j.FinishedAt.V != nil && now.Sub(*j.FinishedAt.V) > jobLifetime {
			js.remove(j)
		}
	}
}

// Close ends every watch stream, without a final event.
func (js *Jobs) Close() { js.close.Do(func() { close(js.closed) }) }

// Watch writes userID's job id to send as Server-Sent Events: the latest
// preview, then each new one, a ping while nothing comes, and the final
// draft or error. It returns when the job ends or goes, ctx
// ends, Close is called or send fails; only the first stops nothing else.
func (js *Jobs) Watch(ctx context.Context, userID, id string, send func(string) bool) {
	js.mu.Lock()
	j := js.get(userID, id)
	if j == nil {
		js.mu.Unlock()
		return
	}
	js.mu.Unlock()
	ping := time.NewTicker(pingEvery)
	defer ping.Stop()
	var sent json.RawMessage
	for {
		js.mu.Lock()
		gone := js.jobs[id] != j
		preview, state, changed := j.preview, j.State, j.changed
		draft, reason := j.draft, j.Reason.V
		js.mu.Unlock()
		if gone {
			return
		}
		// A finished job's draft is all a late watcher needs.
		if state == StateRunning && preview != nil && !bytes.Equal(preview, sent) {
			sent = preview
			if !send("event: preview\ndata: " + string(preview) + "\n\n") {
				return
			}
		}
		switch state {
		case StateDone:
			send("event: draft\ndata: " + string(draft) + "\n\n")
			return
		case StateFailed:
			send(event("error", map[string]string{"reason": *reason}))
			return
		}
		select {
		case <-changed:
		case <-ping.C:
			if !send(": ping\n\n") {
				return
			}
		case <-ctx.Done():
			return
		case <-js.closed:
			return
		}
	}
}

func event(name string, data any) string {
	b, err := json.Marshal(data)
	if err != nil {
		panic(fmt.Errorf("encode %s event: %w", name, err)) // a map of strings always encodes
	}
	return "event: " + name + "\ndata: " + string(b) + "\n\n"
}

// regions lists each page's region, null for a whole page.
func regions(photos []Photo) []recipe.OrNull[image.Region] {
	out := make([]recipe.OrNull[image.Region], len(photos))
	for i, p := range photos {
		out[i] = recipe.OrNull[image.Region]{V: p.Region}
	}
	return out
}

// ownText is a text-alone scan's text: without its pages to fetch again, a
// watcher elsewhere shows it, and a failed one gives it back.
func ownText(in Input) string {
	if len(in.Photos) > 0 {
		return ""
	}
	return in.Text
}
