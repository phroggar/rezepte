import type { RecipeDraft } from '#lib/api/drafts.js';
import type { RecipeInput } from '#lib/api/recipes.js';
import {
	listScans,
	scanPhotos,
	startScan,
	watchScan,
	type ScanFailure,
	type ScanJob
} from '#lib/api/scan.js';
import type { Settings } from '#lib/api/settings.js';
import { ScreenWakeLock } from '#lib/recipe/wake-lock.svelte.js';
import { createReader, type Word } from './ocr.js';
import { shape } from './photo.js';
import type { Region } from './region.js';
import { modelFor, type AiModel, type ScanMode, type ScanPage } from './pages.svelte.js';
import { scanJobs } from './jobs.svelte.js';
import { afterFailure, worthRetry } from './run.js';

/** One full pass of the sheen over a page, in ms. */
export const SWEEP_MS = 2600;
/** Watching again after a lost connection: 2, 5, then every 15 s. */
const BACKOFF_MS = [2000, 5000, 15000];

type Hooks = {
	/** The finished draft and the photos for the gallery, in order. */
	ondraft: (draft: RecipeDraft, photos: File[]) => void;
	/** To the text side with the recognized text; reason is null on the path without AI. */
	onfallback: (text: string, reason: ScanFailure | null, photos: File[]) => void;
};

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
	previews = $state<string[]>([]);
	/** Each page's width over its height, known up front. */
	ratios = $state<number[]>([]);
	/** Each page's region; null for the whole page. */
	regions = $state<(Region | null)[]>([]);
	/** Whether recognition has finished (it runs on beside the AI in photo mode, until done). */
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
	/** Null without a mode: the path without AI. */
	model = $state<AiModel | null>(null);
	/** Watching a job started elsewhere: no text was recognized here. */
	resumed = $state(false);
	/** A scan of the member's own text: no pages, the text is the page. */
	typed = $state<string | null>(null);
	/** No screen wake lock here: the copy asks to keep the screen on. */
	readonly lockMissing = typeof navigator !== 'undefined' && !('wakeLock' in navigator);

	#hooks: Hooks;
	#ai: Settings['ai'] = { text: null, image: null };
	#pages: ScanPage[] = [];
	#own: string[] = [];
	#ocr: Promise<void> = Promise.resolve();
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
		this.#pages = pages;
		this.previews = pages.map((p) => p.preview);
		this.ratios = pages.map((p) => p.ratio);
		this.regions = pages.map((p) => p.region);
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
	 * and the model its mode went to. A run made only for it (the capsule,
	 * the push) takes the dialog's models.
	 */
	async resume(job: ScanJob, ai?: Settings['ai']): Promise<void> {
		if (ai) this.#ai = ai;
		this.#end();
		this.#run = new AbortController();
		this.#reset();
		this.resumed = true;
		this.#setMode(job.mode);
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
		const signal = this.#run.signal;
		let files: File[];
		try {
			files = await scanPhotos(job);
		} catch {
			// The job may run on fine: the watch says whether it is gone, and
			// the editor takes a draft without its photos.
			files = [];
		}
		const ratios = await Promise.all(files.map(shape));
		if (signal.aborted) return;
		this.#revoke();
		this.#own = files.map((file) => URL.createObjectURL(file));
		this.previews = this.#own;
		this.ratios = ratios;
		this.regions = files.map((_, n) => job.regions?.[n] ?? null);
		this.#pages = files.map((file, n) => ({
			id: `job-${job.id}-${n}`,
			prepared: file,
			ratio: ratios[n],
			preview: this.#own[n],
			gallery: file,
			region: this.regions[n]
		}));
		this.#follow();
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
		this.#seen();
		this.stop();
	}

	/**
	 * Stops watching and recognition; a started job runs on. A finished
	 * draft still on the screen goes to the editor: its job is gone already.
	 */
	stop(): void {
		if (!this.#canceled) this.open();
		this.#end();
		this.#revoke();
		document.removeEventListener('visibilitychange', this.#visible);
	}

	#setMode(mode: ScanMode | null) {
		this.mode = mode;
		this.model = mode ? modelFor(this.#ai, mode) : null;
	}

	#reset() {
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
		this.#run = new AbortController();
		const signal = this.#run.signal;
		this.#reset();
		if (this.resumed) {
			// The job's photos are read here first, in the job's mode; its
			// own text is there already.
			this.resumed = false;
			this.read = this.typed !== null;
		}
		this.phase = 'reading';
		void this.#lock.acquire();
		if (!this.read) this.#ocr = this.#recognize(signal);
		if (this.mode === 'photo') return this.#scan(signal);
		await this.#ocr;
		if (signal.aborted) return;
		if (!this.recognized) return this.#failed('no-text');
		if (!this.mode) {
			this.#end();
			return this.#hooks.onfallback(this.recognized, null, this.#photos());
		}
		await this.#scan(signal);
	}

	async #recognize(signal: AbortSignal) {
		const texts: string[] = [];
		this.words = [];
		this.texts = [];
		try {
			const reader = await createReader(signal);
			try {
				for (const [n, page] of this.#pages.entries()) {
					this.page = n;
					const shown = performance.now();
					const { text, words, lines } = await reader.read(page.prepared, page.region);
					this.words[n] = words;
					this.texts[n] = lines;
					texts.push(text.trim());
					// Each page, the last too, shows at least one full sweep over its words.
					await sleep(Math.max(SWEEP_MS, SWEEP_MS * 2 - (performance.now() - shown)), signal);
				}
			} finally {
				void reader.close().catch(() => {});
			}
		} catch (error) {
			if (signal.aborted) return;
			// A reader that cannot start reads nothing; the AI may still read the photos.
			console.error('scan recognition', error);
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
				photos: this.#pages.map((p) => p.prepared),
				regions: this.#pages.map((p) => p.region)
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
	 * it. Text recognition still reading beside a photo scan stops too
	 * (`#end`), since nothing needs its text now, and the pages are free to
	 * browse. A failure keeps it reading: the text model's offer waits for it.
	 */
	#done(draft: RecipeDraft) {
		this.#draft = draft;
		this.written = { recipe: draft.recipe, servingsRead: true };
		this.phase = 'done';
		this.read = true;
		this.#end();
		this.#seen();
	}

	/** Hands the finished draft to the editor. */
	open(): void {
		const draft = this.#draft;
		if (!draft) return;
		this.#draft = null;
		this.#hooks.ondraft(draft, this.#photos());
	}

	/**
	 * The result or the error is on the screen: the job is discarded now,
	 * so the service pushes nothing to a member who watches. A dialog
	 * closed before leaves it for the capsule.
	 */
	#seen() {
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
			return this.#hooks.onfallback(this.recognized, reason, this.#photos());
		}
		if (reason === 'busy') {
			const jobs = await listScans().catch(() => []);
			if (signal.aborted) return;
			this.busy = { own: jobs.find((job) => job.state === 'running') ?? null };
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
		return this.#pages.map((p) => p.gallery);
	}

	#revoke() {
		for (const url of this.#own) URL.revokeObjectURL(url);
		this.#own = [];
	}
}
