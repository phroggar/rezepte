import type { RecipeDraft } from '#lib/api/drafts.js';
import type { RecipeInput } from '#lib/api/recipes.js';
import {
	listScans,
	scanPhotos,
	scanRoom,
	startScan,
	watchScan,
	type ScanFailure,
	type ScanJob
} from '#lib/api/scan.js';
import type { AiModelName, Settings } from '#lib/api/settings.js';
import { ScreenWakeLock } from '#lib/recipe/wake-lock.svelte.js';
import type { Word } from './ocr.js';
import { shape } from './photo.js';
import { modelFor, type ScanMode, type ScanPage } from './pages.svelte.js';
import { ownRunning, scanJobs } from './jobs.svelte.js';
import { afterFailure, worthRetry } from './run.js';

/** One full pass of the sheen over a page, in ms. */
export const SWEEP_MS = 2600;
/** Watching again after a lost connection: 2, 5, then every 15 s. */
const BACKOFF_MS = [2000, 5000, 15000];
/**
 * How long text recognition may take to start, and then for each page. A
 * phone reads a page in seconds; past this the reader hangs, and the scan
 * goes on with what was read rather than wait forever.
 */
const OCR_STALL_MS = 60_000;

type Hooks = {
	/**
	 * The finished draft, the photos for the gallery in order, and the job
	 * it came from: whoever takes the draft discards the job.
	 */
	ondraft: (draft: RecipeDraft, photos: File[], job: string | null) => void;
	/** To the text side with the recognized text; reason is null on the path without AI. */
	onfallback: (text: string, reason: ScanFailure | null, photos: File[]) => void;
};

/** Rejects with the abort reason once signal aborts: the other side of a race. */
const aborted = (signal: AbortSignal) =>
	new Promise<never>((_, reject) => {
		if (signal.aborted) return reject(signal.reason);
		signal.addEventListener('abort', () => reject(signal.reason), { once: true });
	});

const sleep = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		const timer = setTimeout(resolve, ms);
		signal.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), {
			once: true
		});
	});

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
	/**
	 * The recipe as the service reads the answer so far, then the draft's,
	 * and whether it names its servings (the draft's always count).
	 */
	written = $state<{ recipe: RecipeInput; servingsRead: boolean } | null>(null);
	/** Seconds since the job started. */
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
	#again: ReturnType<typeof setTimeout> | undefined;
	#attempts = 0;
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
		this.#attempts = 0;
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
	 * Reads the pages one after another. `paced` is the reading the member
	 * watches: each page takes the stage and keeps it for its sweep. Unpaced
	 * (after a photo scan failed) it only fetches the text, as fast as it
	 * reads. A reader that stalls for `OCR_STALL_MS` is given up, and what
	 * was read by then counts.
	 */
	async #recognize(signal: AbortSignal, paced: boolean) {
		const texts: string[] = [];
		this.words = [];
		this.texts = [];
		const watchdog = new AbortController();
		const forward = () => watchdog.abort(signal.reason);
		signal.addEventListener('abort', forward, { once: true });
		let timer: ReturnType<typeof setTimeout> | undefined;
		const alive = () => {
			clearTimeout(timer);
			timer = setTimeout(() => watchdog.abort(new Error('text recognition stalled')), OCR_STALL_MS);
		};
		try {
			alive();
			// Loaded only now: tesseract.js stays out of the app's first load.
			const { createReader } = await Promise.race([import('./ocr.js'), aborted(watchdog.signal)]);
			const reader = await createReader(watchdog.signal);
			try {
				for (const [n, page] of this.pages.entries()) {
					if (paced) this.page = n;
					const shown = performance.now();
					alive();
					const { text, words, lines } = await reader.read(page);
					this.words[n] = words;
					this.texts[n] = lines;
					texts.push(text.trim());
					if (!paced) continue;
					// Each page, the last too, shows at least one full sweep over its words.
					clearTimeout(timer);
					await sleep(Math.max(SWEEP_MS, SWEEP_MS * 2 - (performance.now() - shown)), signal);
				}
			} finally {
				void reader.close().catch(() => {});
			}
		} catch (error) {
			if (signal.aborted) return;
			// A reader that cannot start or stalls reads nothing more; the AI may still read the photos.
			console.error('scan recognition', error);
		} finally {
			clearTimeout(timer);
			signal.removeEventListener('abort', forward);
		}
		this.recognized = texts.filter(Boolean).join('\n\n');
		this.read = true;
	}

	async #scan(signal: AbortSignal) {
		let started: { id: string } | { failure: ScanFailure };
		try {
			started = await startScan({
				mode: this.mode ?? 'text',
				text: this.mode === 'text' ? this.recognized : '',
				photos: this.pages.map((p) => p.prepared),
				regions: this.pages.map((p) => p.region)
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
		const tick = () => (this.elapsed = Math.max(0, Math.floor((Date.now() - at) / 1000)));
		tick();
		this.#ticker = setInterval(tick, 1000);
	}

	#follow() {
		const id = this.#job;
		if (!id) return;
		clearTimeout(this.#again);
		this.#again = undefined;
		this.#watch.abort();
		const watch = (this.#watch = new AbortController());
		void watchScan(
			id,
			(event) => {
				if (watch.signal.aborted) return;
				if (event.kind === 'preview') {
					// Each preview is the whole recipe so far: it replaces what the card holds.
					this.written = { recipe: event.draft.recipe, servingsRead: event.draft.servingsRead };
					this.#attempts = 0;
				} else if (event.kind === 'alive') {
					this.#attempts = 0;
				} else if (event.kind === 'draft') {
					this.#done(event.draft);
				} else if (event.reason === 'connection-lost') {
					const delay = BACKOFF_MS[Math.min(this.#attempts++, BACKOFF_MS.length - 1)];
					this.#again = setTimeout(() => this.#follow(), delay);
				} else {
					// The service forgot a gone job: nothing to discard.
					if (event.reason === 'gone') this.#job = null;
					void this.#fail(event.reason);
				}
			},
			watch.signal
		);
	}

	#visible = () => {
		if (document.visibilityState !== 'visible') return;
		if (this.phase === 'reading' || this.phase === 'writing') void this.#lock.acquire();
		if (this.#again !== undefined) this.#follow();
	};

	/**
	 * Done is the end: the result stays on the screen until the member opens
	 * it, and the job stays on the service until then, so a reload or a
	 * discarded tab finds it in the capsule. No text recognition runs by now
	 * (text mode read before the job, photo mode reads only after a failure),
	 * and a resumed job's photos still on their way keep coming.
	 */
	#done(draft: RecipeDraft) {
		this.#draft = draft;
		this.written = { recipe: draft.recipe, servingsRead: true };
		this.phase = 'done';
		this.read = true;
		this.#quiet();
		this.#seen();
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
		clearTimeout(this.#again);
		this.#again = undefined;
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
