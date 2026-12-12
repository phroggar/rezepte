import type { RecipeDraft } from '#lib/api/drafts.js';
import type { RecipeInput } from '#lib/api/recipes.js';
import type { AiHint } from '#lib/api/refine.js';
import {
	listScans,
	scanPhotos,
	scanRoom,
	startScan,
	type ScanFailure,
	type ScanJob,
	type ScanMode
} from '#lib/api/scan.js';
import type { AiModelName, Settings } from '#lib/api/settings.js';
import type { MarkedRecipe } from '#lib/refine/marked.js';
import { ScreenWakeLock } from '#lib/recipe/wake-lock.svelte.js';
import type { Word } from './ocr.js';
import { shape } from './photo.js';
import { keepLanguage, modelFor, type ScanPage } from './pages.svelte.js';
import { ownRunning, runSeconds, scanJobs } from './jobs.svelte.js';
import { readPages } from './recognize.js';
import { afterFailure, worthRetry } from './run.js';
import { followJob } from './watch.js';

export { SWEEP_MS } from './recognize.js';

type Hooks = {
	/**
	 * The finished draft, the photos for the gallery in order, and the job
	 * it came from: whoever takes the draft discards the job.
	 */
	ondraft: (draft: RecipeDraft, photos: File[], job: string | null) => void;
	/** To the text side with the recognized text; reason is null on the path without AI. */
	onfallback: (text: string, reason: ScanFailure | null, photos: File[]) => void;
};

/**
 * What `ScanScreen` draws: a scan's `ScanRun`, or a refine's wait
 * (`RefineWait`), which has no failure of its own to show (its dialog
 * gives the input back) and adds `refine`.
 */
export type ScanView = Pick<
	ScanRun,
	| 'phase'
	| 'mode'
	| 'pages'
	| 'page'
	| 'typed'
	| 'written'
	| 'model'
	| 'elapsed'
	| 'outcome'
	| 'read'
	| 'words'
	| 'texts'
	| 'lockMissing'
	| 'open'
> & { refine?: RefineScan };

/**
 * A refine on the scan screen: the recipe as its answer so far changes it,
 * what the answer wrote, and the refine's own ways on. `open` goes to its
 * review.
 */
export type RefineScan = {
	marked: MarkedRecipe;
	/** The words the answer wrote so far: it writes once it has one. */
	wrote: number;
	/** The changes so far, by kind. */
	changes: { added: number; changed: number; removed: number };
	/** The kind of change that grew last, lit in the tally; null before the first. */
	active: 'added' | 'changed' | 'removed' | null;
	/** The member's note beside photos; on the text side the stage shows it. */
	note: string;
	/** What the AI noticed about its answer, once done. */
	hints?: AiHint[];
	/** Back to the input, the note kept. */
	onback: () => void;
	/** "Discard" on the done step: the review's discard, with its confirm. */
	ondiscard: () => void;
	/** "Let it run": the dialog closes, the job runs on. */
	onleave: () => void;
};

/**
 * One scan on the scan screen: text recognition on the device, then the job
 * on the server, watched until it ends. Closing the dialog only stops
 * watching (`stop`); the job runs on. `cancel` ends the job too.
 */
export class ScanRun {
	phase = $state<'reading' | 'writing' | 'done' | 'failed'>('reading');
	/** The word boxes per page, once that page is read. */
	words = $state<Word[][]>([]);
	/** The page on the stage. */
	page = $state(0);
	/** The pages in order, with their previews, shapes and regions. */
	pages = $state.raw<ScanPage[]>([]);
	/**
	 * Whether recognition has finished. Photo mode starts it only once a
	 * failure may need the text, so there it stays false while the scan runs.
	 */
	read = $state(false);
	/** Each page's lines plausible enough to show, once that page is read. */
	texts = $state<string[][]>([]);
	recognized = $state('');
	/** Text recognition left part of `recognized`'s pages unread: the start says so, and the service hints it. */
	#unreadable = false;
	/**
	 * The recipe as the service reads the answer so far, then the draft's,
	 * and whether it names its servings (the draft's always count); the
	 * draft's hints.
	 */
	written = $state<{ recipe: RecipeInput; servingsRead: boolean; hints?: AiHint[] } | null>(null);
	/** Seconds the model has worked on the job; done, what it took. */
	elapsed = $state(0);
	failure = $state<ScanFailure | null>(null);
	/** What the failed screen offers; the text side takes the rest. */
	outcome = $state<'retry' | 'no-text' | null>(null);
	/** Set on `busy`: the member's own running scan, if it is theirs. */
	busy = $state<{ own: ScanJob | null } | null>(null);
	mode = $state<ScanMode | null>(null);
	/** Null without a mode: the path without AI. A job's own, once resumed. */
	model = $state<AiModelName | null>(null);
	/** Watching a job started elsewhere: no text was recognized here. */
	resumed = $state(false);
	/** A scan of the member's own text: no pages, the text is the page. */
	typed = $state<string | null>(null);
	/** No screen wake lock here: the copy asks to keep the screen on. */
	readonly lockMissing = typeof navigator !== 'undefined' && !('wakeLock' in navigator);

	#hooks: Hooks;
	#ai: Settings['ai'] = { text: null, image: null };
	#own: string[] = [];
	/** Recognition under way or finished in this try; null before it started. */
	#ocr: Promise<void> | null = null;
	/** A resumed job's photos on their way from the service, and their download. */
	#gallery: Promise<File[]> | null = null;
	#download = new AbortController();
	/** The resumed job's photos have become the stage's pages, or never will. */
	#shown: Promise<void> = Promise.resolve();
	#stopped = false;
	#run = new AbortController();
	#watch = new AbortController();
	#job: string | null = null;
	#ticker: ReturnType<typeof setInterval> | undefined;
	/** When the job started, on this device's clock: the clock counts from it until the job finished. */
	#since = 0;
	#canceled = false;
	#lock = new ScreenWakeLock();
	#draft: RecipeDraft | null = null;

	constructor(hooks: Hooks) {
		this.#hooks = hooks;
		document.addEventListener('visibilitychange', this.#visible);
	}

	start(pages: ScanPage[], mode: ScanMode | null, ai: Settings['ai']): void {
		this.#ai = ai;
		this.pages = pages;
		this.#setMode(mode);
		void this.#begin();
	}

	/** The member's own text to the text model: no pages, nothing to recognize. */
	write(text: string, ai: Settings['ai']): void {
		this.#ai = ai;
		this.typed = this.recognized = text;
		this.#unreadable = false;
		this.read = true;
		this.#setMode('text');
		void this.#begin();
	}

	/**
	 * Watches a job started elsewhere or earlier: its photos, no word boxes,
	 * and the model it runs on. A run made only for it (the capsule, the
	 * push) takes the dialog's models for a later try. The watch starts at
	 * once and the photos come beside it: they only dress the stage, and
	 * "Open recipe" waits for them (`open`).
	 */
	resume(job: ScanJob, ai?: Settings['ai']): void {
		if (ai) this.#ai = ai;
		this.#end();
		this.#download.abort();
		this.#drop();
		this.#run = new AbortController();
		this.#reset();
		this.resumed = true;
		this.mode = job.mode;
		this.model = job.model;
		this.read = true;
		this.typed = job.text ?? null;
		this.recognized = job.text ?? '';
		this.#unreadable = false;
		this.words = [];
		this.texts = [];
		this.page = 0;
		this.#job = job.id;
		this.#begun(Date.parse(job.startedAt));
		this.phase = 'writing';
		void this.#lock.acquire();
		this.#download = new AbortController();
		// The job may run on fine without them: the watch says whether it is
		// gone, and the editor takes a draft without its photos.
		const gallery = (this.#gallery = scanPhotos(job, this.#download.signal).catch(() => []));
		this.#shown = this.#show(job, gallery, this.#download.signal);
		this.#follow();
	}

	/** The resumed job's photos as the stage's pages, once they are here. */
	async #show(job: ScanJob, gallery: Promise<File[]>, signal: AbortSignal) {
		const files = await gallery;
		const sizes = await Promise.all(files.map(shape));
		// A stopped run draws nothing more: its previews would never be revoked.
		if (signal.aborted || this.#stopped) return;
		this.#revoke();
		this.#own = files.map((file) => URL.createObjectURL(file));
		this.pages = files.map((file, n) => ({
			id: `job-${job.id}-${n}`,
			prepared: file,
			...sizes[n],
			preview: this.#own[n],
			gallery: file,
			region: job.regions?.[n] ?? null
		}));
	}

	retry(): void {
		// No text may mean a reader that failed to start: read again.
		if (this.outcome === 'no-text') this.read = false;
		void this.#begin();
	}

	/** The no-text screen's offer: the photos themselves to the image model. */
	sendPhotos(): void {
		this.#setMode('photo');
		void this.#begin();
	}

	/** A failed photo scan's offer: the recognized text to the text model, the photos kept. */
	sendText(): void {
		this.#setMode('text');
		void this.#begin();
	}

	/** Stops recognition and the job; nothing arrives afterwards. */
	cancel(): void {
		this.#canceled = true;
		this.#download.abort();
		this.#drop();
		this.stop();
	}

	/**
	 * Stops watching and recognition; a started job runs on. A finished
	 * draft still on the screen goes to the editor, and a failure shown
	 * is done with.
	 */
	stop(): void {
		// Photos still on their way are dropped, unless a draft waits for them.
		const opening = !this.#canceled && this.open();
		if (!opening) this.#download.abort();
		this.#stopped = true;
		if (this.phase === 'failed') this.#drop();
		this.#end();
		this.#revoke();
		document.removeEventListener('visibilitychange', this.#visible);
	}

	/** A new try goes to the mode's model as the settings name it now. */
	#setMode(mode: ScanMode | null) {
		this.mode = mode;
		this.model = mode ? modelFor(this.#ai, mode) : null;
	}

	#reset() {
		this.#ocr = null;
		this.#draft = null;
		this.failure = null;
		this.outcome = null;
		this.busy = null;
		this.written = null;
		this.elapsed = 0;
	}

	async #begin() {
		this.#end();
		// A try again leaves the failed job behind.
		this.#drop();
		this.#run = new AbortController();
		const signal = this.#run.signal;
		this.#reset();
		this.phase = 'reading';
		void this.#lock.acquire();
		if (this.resumed) {
			// The job's photos are read here first, in the job's mode; its
			// own text is there already. They go up again with the new job,
			// so any still on their way are waited for.
			this.resumed = false;
			this.read = this.typed !== null;
			await this.#shown;
			if (signal.aborted) return;
			this.#gallery = null;
		}
		// The AI reads the photos themselves: the text is recognized only if
		// a failure needs it (`#fail`), so a scan that works never loads the reader.
		if (this.mode === 'photo') return this.#scan(signal);
		if (!this.read) this.#ocr = this.#recognize(signal, true);
		await this.#ocr;
		if (signal.aborted) return;
		if (!this.recognized) return this.#failed('no-text');
		if (!this.mode) {
			this.#end();
			return this.#hooks.onfallback(this.recognized, null, this.#photos());
		}
		await this.#scan(signal);
	}

	/**
	 * Reads the pages (`readPages`), each page's word boxes and lines as it
	 * is read. `paced` is the reading the member watches: each page takes
	 * the stage. Unpaced (after a photo scan failed) it only fetches the text.
	 */
	async #recognize(signal: AbortSignal, paced: boolean) {
		const { text, unreadable } = await readPages(this.pages, signal, paced, this);
		if (signal.aborted) return;
		this.recognized = text;
		this.#unreadable = unreadable;
		this.read = true;
	}

	async #scan(signal: AbortSignal) {
		let started: { id: string } | { failure: ScanFailure };
		try {
			started = await startScan({
				mode: this.mode ?? 'text',
				text: this.mode === 'text' ? this.recognized : '',
				photos: this.pages.map((p) => p.prepared),
				regions: this.pages.map((p) => p.region),
				keepLanguage: keepLanguage.on,
				unreadable: this.mode === 'text' && this.#unreadable
			});
		} catch {
			started = { failure: 'unreachable' };
		}
		if (signal.aborted) {
			// Canceled while starting: the job must not run on unseen. Closed
			// instead, it runs on and the capsule, which looked before it
			// existed, looks again.
			if ('id' in started) {
				if (this.#canceled) scanJobs.discard(started.id);
				else void scanJobs.refresh();
			}
			return;
		}
		if ('failure' in started) return this.#fail(started.failure);
		this.#job = started.id;
		this.#begun(Date.now());
		this.phase = 'writing';
		this.#follow();
	}

	#begun(at: number) {
		clearInterval(this.#ticker);
		this.#since = at;
		this.#tick();
		this.#ticker = setInterval(this.#tick, 1000);
	}

	/**
	 * The clock from `#since` while the job runs, then from the job's own
	 * times, so done it holds what the model took, never when the screen
	 * learned of it.
	 */
	#tick = () => {
		const job = scanJobs.jobs.find((j) => j.id === this.#job);
		if (this.phase === 'done' && !job?.finishedAt) return;
		this.elapsed = runSeconds(this.#since, job);
	};

	#follow() {
		const id = this.#job;
		if (!id) return;
		this.#watch.abort();
		const watch = (this.#watch = new AbortController());
		followJob(id, watch.signal, (event) => {
			if (event.kind === 'preview') {
				// Each preview is the whole recipe so far: it replaces what the card holds.
				this.written = { recipe: event.draft.recipe, servingsRead: event.draft.servingsRead };
			} else if (event.kind === 'draft') {
				this.#done(event.draft);
			} else if (event.kind === 'error') {
				// The service forgot a gone job: nothing to discard.
				if (event.reason === 'gone') this.#job = null;
				void this.#fail(event.reason);
			}
			// A refine's end never reaches a scan's run: `RefineRun` follows those.
		});
	}

	#visible = () => {
		if (document.visibilityState !== 'visible') return;
		if (this.phase === 'reading' || this.phase === 'writing') void this.#lock.acquire();
	};

	/**
	 * Done is the end: the result stays on the screen until the member opens
	 * it, and the job stays on the service until then, so a reload or a
	 * discarded tab finds it in the capsule. No text recognition runs by now
	 * (text mode read before the job, photo mode reads only after a failure),
	 * and a resumed job's photos still on their way keep coming.
	 */
	#done(done: RecipeDraft) {
		this.#draft = done;
		this.written = { recipe: done.recipe, servingsRead: true, hints: done.hints };
		this.phase = 'done';
		this.read = true;
		this.#quiet();
		this.#seen();
		// The list read now names when the job finished.
		const id = this.#job;
		void scanJobs.refresh().then(() => id === this.#job && this.#tick());
	}

	/**
	 * Hands the finished draft on with its job, which this run lets go of
	 * without discarding it: the editor does that once it has the draft, so
	 * an editor that keeps its unsaved recipe instead leaves the scan in the
	 * capsule. A resumed job's photos still on their way are waited for.
	 * Whether there was a draft to hand on.
	 */
	open(): boolean {
		const draft = this.#draft;
		if (!draft) return false;
		this.#draft = null;
		const job = this.#job;
		this.#job = null;
		if (this.#gallery) void this.#gallery.then((photos) => this.#hooks.ondraft(draft, photos, job));
		else this.#hooks.ondraft(draft, this.#photos(), job);
		return true;
	}

	/**
	 * The result or the error is on the screen: the service pushes nothing
	 * to a member who watches. A dialog closed before leaves it unseen, for
	 * the capsule and its push.
	 */
	#seen() {
		if (this.#job) scanJobs.see(this.#job);
	}

	/** The job is canceled, failed on the screen or tried again: gone here and on the service. */
	#drop() {
		const job = this.#job;
		this.#job = null;
		if (job) scanJobs.discard(job);
	}

	/**
	 * A failure waits for recognition, whose text it may fall back to, with
	 * the clock stopped at once where the text cannot help. The job goes
	 * only once the failure is on the screen: a dialog closed while it
	 * waits leaves it for the capsule and its push.
	 */
	async #fail(reason: ScanFailure) {
		const signal = this.#run.signal;
		// A photo scan reads the text only now, for the text side or the
		// text model's offer; a resumed one has no pages of its own to read.
		if (!this.read) this.#ocr ??= this.#recognize(signal, false);
		if (worthRetry(reason)) this.#quiet();
		else await this.#ocr;
		if (signal.aborted) return;
		this.#seen();
		this.failure = reason;
		// A resumed job has no recognized text: it can only retry.
		const next = afterFailure(
			reason,
			this.recognized,
			this.resumed ? 'photo' : (this.mode ?? 'text')
		);
		if (next === 'text-side') {
			this.#end();
			// The text side takes it from here: the failed job is done with,
			// or the capsule would show it as a failed scan for a day.
			this.#drop();
			return this.#hooks.onfallback(this.recognized, reason, this.#photos());
		}
		if (reason === 'busy') {
			// The service says whether the member's own scans fill the model.
			const mode = this.mode ?? 'text';
			const [jobs, room] = await Promise.all([listScans(), scanRoom()]).catch(
				(): [ScanJob[], null] => [[], null]
			);
			if (signal.aborted) return;
			this.busy = { own: room?.[mode] === 'own' ? ownRunning(jobs, mode) : null };
		}
		this.#failed(next);
	}

	#failed(outcome: 'retry' | 'no-text') {
		this.outcome = outcome;
		this.phase = 'failed';
		this.#quiet();
	}

	/** The scan no longer runs here: no clock, no wake lock, no watch. */
	#quiet() {
		clearInterval(this.#ticker);
		this.#watch.abort();
		void this.#lock.release();
	}

	#end() {
		this.#run.abort();
		this.#quiet();
	}

	#photos(): File[] {
		return this.pages.map((p) => p.gallery);
	}

	#revoke() {
		for (const url of this.#own) URL.revokeObjectURL(url);
		this.#own = [];
	}
}
