package ai

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/s-frei/rezepte/service/internal/db"
	"github.com/s-frei/rezepte/service/internal/db/sqlc"
	"github.com/s-frei/rezepte/service/internal/image"
	"github.com/s-frei/rezepte/service/internal/recipe"
	"github.com/s-frei/rezepte/service/internal/recipeimport"
)

// ErrBusy means this person, or the instance, runs as many scans on the
// model as it allows.
var ErrBusy = errors.New("busy")

const (
	maxFinishedPerUser = 4
	jobLifetime        = 7 * 24 * time.Hour
)

// Limits says which model a new scan in mode goes to and how many scans
// may run on it at once, on the whole instance and for one member alike.
// Scans in both modes count on one model when it serves both.
type Limits func(mode Mode) (model Kind, n int)

// DefaultLimits is one scan at a time, each mode on its own model.
func DefaultLimits(mode Mode) (model Kind, n int) {
	if mode == ModeText {
		return KindText, 1
	}
	return KindImage, 1
}

// Room is whether a scan in a mode could start now, as the member sees it.
type Room string

// The answers of Jobs.Room.
const (
	RoomFree Room = "free" // it would start
	RoomOwn  Room = "own"  // the member's own scans fill their limit
	RoomFull Room = "full" // the instance runs as many in the mode as it allows
)

// pushGrace is how long a scan that ended waits before it pushes its
// member: the scan screen marks a job seen (Seen) about a second after it
// showed its draft, or deletes it after an error, so a job still unseen
// was not. A stream that merely stays open proves nothing; a locked phone
// holds one for minutes.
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
// the pages; for a refine also the recipe and the member's request.
type Input struct {
	Mode   Mode
	Model  Model
	Locale string
	Text   string
	Photos []Photo
	Refine *RefineInput
	// KeepLanguage writes a scan in its source's language, not Locale's.
	KeepLanguage bool
	// Unreadable says the device's text recognition left part of the pages
	// unread: the answer's hints carry "unreadable" (withUnreadable).
	Unreadable bool
}

// withUnreadable is hints with "unreadable" added once where in says the
// device could not read part of the pages.
func withUnreadable(hints []string, in Input) []string {
	if !in.Unreadable || slices.Contains(hints, "unreadable") {
		return hints
	}
	return append(slices.Clone(hints), "unreadable")
}

// Outcome is how a run ended: its result (JSON), a scan's draft or a
// refine's result, with its title, or a reason. Nothing marks a refine
// whose answer holds no change.
type Outcome struct {
	Result  json.RawMessage
	Title   string
	Reason  string
	Nothing bool
}

// RunFunc runs one scan on ctx, reporting through preview what the
// model's answer reads as so far: a scan's recipeimport.PreviewAnswer
// whenever a line of it completes, a refine's RefinePreview whenever it
// grows.
type RunFunc func(ctx context.Context, in Input, preview func(any)) Outcome

// ScanJob is a scan as its owner sees it.
type ScanJob struct {
	ID         string                        `json:"id"`
	State      string                        `json:"state" enum:"running,done,failed"`
	Title      string                        `json:"title" doc:"A scan: the title the answer reads as so far while running, the draft's title once done. A refine: the sent title (empty for an untitled recipe), never the proposed one"`
	StartedAt  time.Time                     `json:"startedAt"`
	FinishedAt recipe.OrNull[time.Time]      `json:"finishedAt" doc:"Null while running"`
	Reason     *string                       `json:"reason" enum:"unreachable,refused,timeout,empty,no-recipe-in-text,cut,too-long,internal" nullable:"true" doc:"Why it failed; null otherwise. empty: the model answered nothing; cut: the answer broke off; too-long: it ran past the size the service reads; internal: Rezepte failed, not the model"`
	Photos     int                           `json:"photos" doc:"How many pages it holds, served under photos/{n}"`
	Mode       Mode                          `json:"mode" enum:"photo,text" doc:"What went to the model: the photos or the recognized text"`
	Regions    []recipe.OrNull[image.Region] `json:"regions" nullable:"false" doc:"Each page's framed region, null for the whole page"`
	Text       string                        `json:"text,omitempty" doc:"The member's own text, for a scan of text alone (no photos)"`
	Model      AIModelName                   `json:"model" doc:"The model it runs on, settled at its start"`
	Refine     *RefineJob                    `json:"refine,omitempty" doc:"Set on a refine job, absent on a scan"`
}

type job struct {
	ScanJob
	user    string
	in      Input
	model   Kind            // the model it counts on, settled at its start
	preview json.RawMessage // the latest preview, as its event sends it
	result  json.RawMessage // a scan's draft or a refine's result
	seen    bool            // its result was on the member's screen: no push
	cancel  context.CancelFunc
	changed chan struct{} // closed and replaced on every change, closed for good once gone
}

// Jobs keeps scans in memory: one mutex over one map. With Persist, the
// finished ones are also kept in the database, so a restart loses only
// running scans.
// ponytail: worst case per person four finished jobs for 7 days plus their
// running ones (up to the model's scans at once), each four 4 MiB pages, in
// memory beside the database; serve finished pages from the database if
// that ever matters.
type Jobs struct {
	ctx    context.Context
	run    RunFunc
	limits Limits
	mu     sync.Mutex
	jobs   map[string]*job
	holds  map[*hold]struct{}
	onDone func(userID string, j ScanJob)
	after  func(f func())     // runs f once pushGrace passed; tests replace it
	open   context.Context    // done once Close was called or ctx ended
	shut   context.CancelFunc // Close
	wg     sync.WaitGroup     // the runs, so tests can wait for them
	conn   *sql.DB            // where finished jobs are kept; nil keeps none
	// stirred is closed and replaced whenever a member's room or job list
	// could have changed: WatchScans waits on it.
	stirred chan struct{}
}

// NewJobs runs every job on its own child of ctx, never on a request's.
func NewJobs(ctx context.Context, run RunFunc) *Jobs {
	open, shut := context.WithCancel(ctx)
	return &Jobs{
		ctx: ctx, run: run, limits: DefaultLimits, jobs: map[string]*job{}, holds: map[*hold]struct{}{}, open: open, shut: shut,
		stirred: make(chan struct{}),
		after:   func(f func()) { time.AfterFunc(pushGrace, f) },
	}
}

// OnDone sets fn to be called pushGrace after a run ended by itself, done
// or failed, if the job is still there and unseen: never after Seen,
// Delete, Close or the parent context's end. Set it before the first Start.
func (js *Jobs) OnDone(fn func(userID string, j ScanJob)) { js.onDone = fn }

// SetLimits replaces DefaultLimits; the settings plug in here. Set it
// before the first Start.
func (js *Jobs) SetLimits(fn Limits) { js.limits = fn }

// Stir wakes every WatchScans, for a change outside the jobs that moves
// the room: the owner saved or removed a model.
func (js *Jobs) Stir() {
	js.mu.Lock()
	defer js.mu.Unlock()
	js.stir()
}

// stir wakes every WatchScans; the caller holds the lock.
func (js *Jobs) stir() {
	close(js.stirred)
	js.stirred = make(chan struct{})
}

// hold is a slot taken without a job: a request that asks the model while
// it runs (a list write).
type hold struct {
	user  string
	model Kind
}

// Room says whether userID could start a scan in mode now. Start decides
// again under its lock: this is the answer before any upload.
func (js *Jobs) Room(userID string, mode Mode) Room {
	model, n := js.limits(mode)
	js.mu.Lock()
	defer js.mu.Unlock()
	return js.room(userID, model, n)
}

// room counts the running jobs and holds on model against its n; the
// caller holds the lock and read the limits before taking it, since they
// may come from the database.
func (js *Jobs) room(userID string, model Kind, n int) Room {
	mine, all := 0, 0
	count := func(user string) {
		all++
		if user == userID {
			mine++
		}
	}
	for _, j := range js.jobs {
		if j.State == StateRunning && j.model == model {
			count(j.user)
		}
	}
	for h := range js.holds {
		if h.model == model {
			count(h.user)
		}
	}
	switch {
	case mine >= n:
		return RoomOwn
	case all >= n:
		return RoomFull
	}
	return RoomFree
}

// Hold takes userID a slot on the model a scan in mode would go to, for a
// request that asks the model without a job: until release it counts as a
// running scan of theirs. ErrBusy when Start would refuse.
func (js *Jobs) Hold(userID string, mode Mode) (release func(), err error) {
	model, n := js.limits(mode)
	js.mu.Lock()
	defer js.mu.Unlock()
	if js.room(userID, model, n) != RoomFree {
		return nil, ErrBusy
	}
	h := &hold{user: userID, model: model}
	js.holds[h] = struct{}{}
	js.stir()
	return func() {
		js.mu.Lock()
		defer js.mu.Unlock()
		delete(js.holds, h)
		js.stir()
	}, nil
}

// Start runs in as userID's job and returns its id, or ErrBusy.
func (js *Jobs) Start(userID string, in Input) (string, error) {
	model, n := js.limits(in.Mode)
	js.mu.Lock()
	defer js.mu.Unlock()
	if js.room(userID, model, n) != RoomFree {
		return "", ErrBusy
	}
	ctx, cancel := context.WithCancel(js.ctx)
	j := &job{
		ID: rand.Text(), State: StateRunning, StartedAt: time.Now().UTC(), Photos: len(in.Photos), Mode: in.Mode, Regions: regions(in.Photos), Text: ownText(in), Model: in.Model.Named(), Refine: refineJob(in),
		user: userID, in: in, model: model, cancel: cancel, changed: make(chan struct{}),
	}
	if in.Refine != nil {
		j.Title = in.Refine.Recipe.Title
	}
	js.jobs[j.ID] = j
	js.stir()
	js.wg.Go(func() { js.exec(ctx, j) })
	return j.ID, nil
}

func (js *Jobs) exec(ctx context.Context, j *job) {
	out := Outcome{Reason: "internal"} // a panic is ours, never the provider's: worth a retry
	func() {
		defer func() {
			if r := recover(); r != nil {
				slog.Error("ai: scan panicked", "panic", r)
			}
		}()
		out = js.run(ctx, j.in, func(d any) {
			b, err := json.Marshal(d)
			if err != nil {
				panic(fmt.Errorf("encode preview: %w", err)) // a draft always encodes
			}
			js.mu.Lock()
			defer js.mu.Unlock()
			// A removed job's channel is closed for good; a line that
			// changed nothing (a blank one, the fence) is not news.
			if js.jobs[j.ID] == j && !bytes.Equal(b, j.preview) {
				j.preview = b
				if d, ok := d.(recipeimport.PreviewAnswer); ok && d.Recipe.Title != j.Title {
					j.Title = d.Recipe.Title // a refine's stays the sent one while it runs
					js.stir()
				}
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
	// A finished job keeps only what it shows: its pages, never the crops
	// the model read or the model's key.
	for i := range j.in.Photos {
		j.in.Photos[i].Crop = nil
	}
	j.in.Model.Key = ""
	if out.Reason != "" {
		j.State, j.Reason, j.Title = StateFailed, &out.Reason, ""
	} else {
		j.State, j.result, j.Title = StateDone, out.Result, out.Title
		if j.Refine != nil {
			// A copy: List and Get hand out the pointer, read outside the lock.
			r := *j.Refine
			r.Nothing = out.Nothing
			j.Refine = &r
		}
	}
	snap := j.ScanJob
	j.notify()
	js.stir()
	if db.IsForeignKeyViolation(js.keep(j)) {
		// The account went while the job ran (Start after DropUser): the
		// scans of a deleted account are gone, here too.
		js.remove(j)
		js.mu.Unlock()
		return
	}
	js.dropOverflow(j)
	onDone := js.onDone
	js.mu.Unlock()
	if onDone == nil {
		return
	}
	js.after(func() {
		js.mu.Lock()
		live := js.jobs[j.ID] == j && !j.seen && js.open.Err() == nil
		js.mu.Unlock()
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
	js.stir()
	if j.State != StateRunning {
		_ = js.store("forget", func(ctx context.Context, q *sqlc.Queries) error { return q.DeleteAIScan(ctx, j.ID) })
	}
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
		out = append(out, j.ScanJob)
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

// Seen marks userID's finished job id as shown to them: it stays to be
// taken, and pushes nothing.
func (js *Jobs) Seen(userID, id string) bool {
	js.mu.Lock()
	defer js.mu.Unlock()
	j := js.get(userID, id)
	if j != nil {
		j.seen = true
		if j.State != StateRunning {
			_ = js.store("mark seen", func(ctx context.Context, q *sqlc.Queries) error { return q.SetAIScanSeen(ctx, id) })
		}
	}
	return j != nil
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

// DropUser forgets every job of userID, canceling the running ones: the
// account is gone. Its kept rows went with it through ON DELETE CASCADE.
func (js *Jobs) DropUser(userID string) {
	js.mu.Lock()
	defer js.mu.Unlock()
	for _, j := range js.jobs {
		if j.user == userID {
			js.remove(j)
		}
	}
}

// Sweep drops jobs finished before now minus jobLifetime, in memory and
// in the database.
func (js *Jobs) Sweep(now time.Time) {
	js.mu.Lock()
	defer js.mu.Unlock()
	for _, j := range js.jobs {
		if j.FinishedAt.V != nil && now.Sub(*j.FinishedAt.V) > jobLifetime {
			js.remove(j)
		}
	}
	_ = js.store("prune", func(ctx context.Context, q *sqlc.Queries) error {
		return q.DeleteAIScansFinishedBefore(ctx, db.FormatTime(now.Add(-jobLifetime)))
	})
}

// Persist keeps every job that finishes from now on in conn, and loads the
// ones kept there that finished within jobLifetime: a restart loses only
// running scans. Call it before the first Start.
func (js *Jobs) Persist(ctx context.Context, conn *sql.DB) error {
	js.mu.Lock()
	defer js.mu.Unlock()
	js.conn = conn
	q := sqlc.New(conn)
	if err := q.DeleteAIScansFinishedBefore(ctx, db.FormatTime(time.Now().Add(-jobLifetime))); err != nil {
		return fmt.Errorf("prune kept scans: %w", err)
	}
	rows, err := q.ListAIScans(ctx)
	if err != nil {
		return fmt.Errorf("list kept scans: %w", err)
	}
	pages, err := q.ListAIScanPhotos(ctx)
	if err != nil {
		return fmt.Errorf("list kept scan photos: %w", err)
	}
	photos := map[string][]Photo{}
	for _, p := range pages {
		photos[p.ScanID] = append(photos[p.ScanID], Photo{Data: p.Data, MIME: p.Mime})
	}
	for _, r := range rows {
		j := &job{user: r.UserID, seen: r.Seen != 0, cancel: func() {}, changed: make(chan struct{})}
		if err := json.Unmarshal([]byte(r.Job), &j.ScanJob); err != nil || j.FinishedAt.V == nil {
			slog.Warn("ai: kept scan unreadable", "id", r.ID, "err", err)
			continue
		}
		if r.Result != "" {
			j.result = json.RawMessage(r.Result)
		}
		j.in = Input{Mode: j.Mode, Photos: photos[r.ID]}
		for i := range j.in.Photos {
			if i < len(j.Regions) {
				j.in.Photos[i].Region = j.Regions[i].V
			}
		}
		js.jobs[j.ID] = j
	}
	return nil
}

// keep writes finished job j to the database; the caller holds the lock.
func (js *Jobs) keep(j *job) error {
	data, err := json.Marshal(j.ScanJob)
	if err != nil {
		panic(fmt.Errorf("encode scan job: %w", err)) // a ScanJob always encodes
	}
	seen := int64(0)
	if j.seen {
		seen = 1
	}
	return js.store("keep", func(ctx context.Context, q *sqlc.Queries) error {
		if err := q.InsertAIScan(ctx, sqlc.InsertAIScanParams{
			ID: j.ID, UserID: j.user, Job: string(data), Result: string(j.result), Seen: seen, FinishedAt: db.FormatTime(*j.FinishedAt.V),
		}); err != nil {
			return err
		}
		for n, p := range j.in.Photos {
			if err := q.InsertAIScanPhoto(ctx, sqlc.InsertAIScanPhotoParams{ScanID: j.ID, N: int64(n), Mime: p.MIME, Data: p.Data}); err != nil {
				return err
			}
		}
		return nil
	})
}

// store runs fn in a transaction when Persist set a database; a failure is
// logged and returned. A busy database keeps the job in memory, never drops
// it; only finish drops one, when its account is gone. The caller holds the
// lock, so the database follows the map's order of events.
// ponytail: writes up to four pages under the jobs' lock; take them out of
// it if a busy database ever stalls the watch streams.
func (js *Jobs) store(what string, fn func(ctx context.Context, q *sqlc.Queries) error) error {
	if js.conn == nil {
		return nil
	}
	// A job ends on shutdown too: the write must not end with it.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(js.ctx), 30*time.Second)
	defer cancel()
	if err := db.Tx(ctx, js.conn, func(q *sqlc.Queries) error { return fn(ctx, q) }); err != nil {
		slog.Warn("ai: store scan failed", "op", what, "err", err)
		return err
	}
	return nil
}

// Close ends every watch stream, without a final event.
func (js *Jobs) Close() { js.shut() }

// Watch writes userID's job id to send as Server-Sent Events: the latest
// preview, then each new one, a ping while nothing comes, and the final
// result (event refine for a refine, draft for a scan) or error. It
// returns when the job ends or goes, ctx ends, Close is called or send
// fails; only the first stops nothing else.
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
		result, reason, refine := j.result, j.Reason, j.Refine != nil
		js.mu.Unlock()
		if gone {
			return
		}
		// A finished job's result is all a late watcher needs.
		if state == StateRunning && preview != nil && !bytes.Equal(preview, sent) {
			sent = preview
			event := "preview"
			if refine {
				event = "refining"
			}
			if !send("event: " + event + "\ndata: " + string(preview) + "\n\n") {
				return
			}
		}
		switch state {
		case StateDone:
			event := "draft"
			if refine {
				event = "refine"
			}
			send("event: " + event + "\ndata: " + string(result) + "\n\n")
			return
		case StateFailed:
			send(fmt.Sprintf("event: error\ndata: {\"reason\":%q}\n\n", *reason))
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
		case <-js.open.Done():
			return
		}
	}
}

// WatchScans writes userID's room and jobs to send as Server-Sent Events:
// one event scans now and another whenever either changed, a ping while
// nothing does. It returns when ctx ends, Close is called or send fails.
func (js *Jobs) WatchScans(ctx context.Context, userID string, send func(string) bool) {
	ping := time.NewTicker(pingEvery)
	defer ping.Stop()
	var sent []byte
	for {
		// Taken before the read: a change after it closes this one.
		js.mu.Lock()
		stirred := js.stirred
		js.mu.Unlock()
		b, err := json.Marshal(ScanState{
			Room: ScanRoom{Photo: js.Room(userID, ModePhoto), Text: js.Room(userID, ModeText)},
			Jobs: js.List(userID),
		})
		if err != nil {
			panic(fmt.Errorf("encode scan state: %w", err)) // it always encodes
		}
		if !bytes.Equal(b, sent) {
			sent = b
			if !send("event: scans\ndata: " + string(b) + "\n\n") {
				return
			}
		}
		select {
		case <-stirred:
		case <-ping.C:
			if !send(": ping\n\n") {
				return
			}
		case <-ctx.Done():
			return
		case <-js.open.Done():
			return
		}
	}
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
// watcher elsewhere shows it, and a failed one gives it back. A refine has
// none: its text is the photos' recognized text.
func ownText(in Input) string {
	if len(in.Photos) > 0 || in.Refine != nil {
		return ""
	}
	return in.Text
}
