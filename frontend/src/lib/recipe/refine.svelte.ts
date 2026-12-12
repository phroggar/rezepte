import {
	startRefine,
	type RefinePreview,
	type RefineRecipe,
	type RefineResult
} from '#lib/api/refine.js';
import type { ScanFailure, ScanJob, ScanMode } from '#lib/api/scan.js';
import { scanJobs } from '#lib/scan/jobs.svelte.js';
import type { ScanPage } from '#lib/scan/pages.svelte.js';
import type { Word } from '#lib/scan/ocr.js';
import { readPages } from '#lib/scan/recognize.js';
import { regionParam } from '#lib/scan/region.js';
import { followJob } from '#lib/scan/watch.js';

/**
 * What the member sent: the note, and on the photo side the pages in the
 * scan mode chosen there. The text side always goes in mode `text`.
 */
export type RefineSent = {
	side: 'text' | 'photo';
	note: string;
	pages: ScanPage[];
	scanMode: ScanMode;
};

/** The abort reason of `cancel`, which a job still starting must not outlive. */
const CANCELED = 'canceled';

/** A blob as base64, the way the refine's JSON body carries a page. */
function base64(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () =>
			resolve((reader.result as string).slice((reader.result as string).indexOf(',') + 1));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}

/**
 * One editor's recipe refine: sent as a background job, then followed
 * until it ends. Closing the dialog only stops following (`stop`); the job
 * runs on for the capsule and the push. `cancel` ends the job, and `take`
 * lets go of a finished one: both send its `DELETE`. No wake lock: the job
 * runs on the server, a locked phone does not stop it.
 */
export class RefineRun {
	phase = $state<'idle' | 'sending' | 'waiting' | 'done' | 'failed'>('idle');
	/** The job's id from the moment it started. */
	id = $state<string | null>(null);
	/** The job a resume was handed, until the list names it. */
	#given = $state.raw<ScanJob | null>(null);
	/** The job's list entry (its clock, model, note), read from the list so a later read updates it. */
	get job(): ScanJob | null {
		if (!this.id) return null;
		return (
			scanJobs.jobs.find((j) => j.id === this.id) ??
			(this.#given?.id === this.id ? this.#given : null)
		);
	}
	result = $state.raw<RefineResult | null>(null);
	/** The answer so far, while the job runs. */
	preview = $state.raw<RefinePreview | null>(null);
	/** Text recognition reads the pages before sending (text mode). */
	recognizing = $state(false);
	/** `unread-pages`: the pages read as nothing and there is no note, so no AI was asked. */
	reason = $state<ScanFailure | 'unread-pages' | null>(null);
	/** A `gone` job's id, which `id` no longer holds: its input may still be given back. */
	lost = $state<string | null>(null);
	/** Each page's word boxes and lines from text mode's reading, for the wait's stage; none after a reload. */
	words = $state.raw<Word[][]>([]);
	texts = $state.raw<string[][]>([]);
	/** The page on the wait's stage. */
	page = $state(0);

	#run = new AbortController();

	/** Sends the recipe; the photo side in text mode reads its pages first. */
	async start(recipe: RefineRecipe, recipeId: string | undefined, sent: RefineSent): Promise<void> {
		const signal = this.#again();
		this.phase = 'sending';
		const mode = sent.side === 'text' ? 'text' : sent.scanMode;
		const pages = sent.side === 'photo' ? sent.pages : [];
		[this.words, this.texts, this.page] = [[], [], 0];
		let started: { id: string } | { failure: ScanFailure };
		try {
			this.recognizing = mode === 'text' && pages.length > 0;
			// The import's own paced reading: the answer waits for the stage's sweep.
			const read = this.recognizing
				? await readPages(pages, signal, true, this)
				: { text: '', unreadable: false };
			const pagesText = read.text;
			this.recognizing = false;
			if (signal.aborted) return;
			// Pages that read as nothing, and no note: nothing to ask, so no request.
			if (mode === 'text' && pages.length && !pagesText.trim() && !sent.note) {
				this.reason = 'unread-pages';
				this.phase = 'failed';
				return;
			}
			// The photos go up in both modes: a failed job gives them back.
			const photos = await Promise.all(
				pages.map(async ({ prepared, region }) => ({
					data: await base64(prepared),
					...(region && { region: regionParam(region) })
				}))
			);
			started = await startRefine({
				recipe,
				recipeId,
				mode,
				...(sent.note && { note: sent.note }),
				...(pages.length && { pagesText: pagesText || undefined, photos }),
				...(read.unreadable && { unreadable: true })
			});
		} catch {
			this.recognizing = false;
			started = { failure: 'unreachable' };
		}
		if (signal.aborted) {
			// Canceled while starting: the job must not run on unseen. Closed
			// instead, it runs on, and the capsule looks again.
			if ('id' in started) {
				if (signal.reason === CANCELED) void scanJobs.discard(started.id);
				else void scanJobs.refresh();
			}
			return;
		}
		if ('failure' in started) {
			this.reason = started.failure;
			this.phase = 'failed';
			return;
		}
		this.id = started.id;
		this.phase = 'waiting';
		this.#follow(started.id, signal);
		// The list names its clock and model, and the capsule learns of it.
		await scanJobs.refresh();
	}

	/** Follows a job started earlier or elsewhere: the capsule, the push, a reload. */
	resume(job: ScanJob): void {
		const signal = this.#again();
		if (job.id !== this.id) [this.words, this.texts, this.page] = [[], [], 0];
		this.id = job.id;
		this.#given = job;
		this.phase = 'waiting';
		this.#follow(job.id, signal);
	}

	/** Ends the job, on the screen and on the service. */
	async cancel(): Promise<void> {
		this.#run.abort(CANCELED);
		await this.take();
	}

	/** Stops following; the job runs on. */
	stop(): void {
		this.#run.abort();
	}

	/**
	 * The result is applied or discarded, or the input wanted back: the job
	 * goes, and its refine session unless `keepSession` (an apply's Undo).
	 */
	async take(keepSession = false): Promise<void> {
		const id = this.id;
		this.stop();
		this.#reset();
		// A gone job has no id left: nothing to discard.
		if (id) await scanJobs.discard(id, keepSession);
	}

	/** A new job's follow, the last one stopped. */
	#again(): AbortSignal {
		this.stop();
		this.#reset();
		this.#run = new AbortController();
		return this.#run.signal;
	}

	#reset() {
		this.phase = 'idle';
		this.id = null;
		this.#given = null;
		this.result = null;
		this.preview = null;
		this.recognizing = false;
		this.reason = null;
		this.lost = null;
	}

	/**
	 * A final event on the screen marks the job seen, which spares the
	 * member its push; the job stays until it is taken.
	 */
	#follow(id: string, signal: AbortSignal) {
		followJob(id, signal, (event) => {
			if (event.kind === 'refining') this.preview = event.preview;
			else if (event.kind === 'refine') {
				this.result = event.result;
				this.phase = 'done';
				scanJobs.see(id);
				// The list read now names when the job finished, for the wait's clock.
				void scanJobs.refresh();
			} else if (event.kind === 'error') {
				// The service forgot a gone job: nothing to see or discard.
				if (event.reason === 'gone') [this.lost, this.id] = [id, null];
				else scanJobs.see(id);
				this.reason = event.reason;
				this.phase = 'failed';
			}
		});
	}
}
