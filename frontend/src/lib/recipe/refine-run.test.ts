import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefineRecipe, RefineResult, RefineStart } from '#lib/api/refine.js';
import type { ScanEvent, ScanFailure, ScanJob } from '#lib/api/scan.js';
import type { ScanPage } from '#lib/scan/pages.svelte.js';

const startRefine =
	vi.fn<(input: RefineStart) => Promise<{ id: string } | { failure: ScanFailure }>>();
vi.mock('#lib/api/refine.js', () => ({ startRefine: (i: RefineStart) => startRefine(i) }));
/** The job each follow watches, its signal, and its events. */
let followed: { id: string; signal: AbortSignal; emit: (e: ScanEvent) => void }[] = [];
vi.mock('#lib/scan/watch.js', () => ({
	followJob: (id: string, signal: AbortSignal, emit: (e: ScanEvent) => void) =>
		followed.push({ id, signal, emit })
}));
const jobs = vi.hoisted(() => ({
	jobs: [] as ScanJob[],
	see: vi.fn(),
	discard: vi.fn(async () => {}),
	refresh: vi.fn(async () => {})
}));
vi.mock('#lib/scan/jobs.svelte.js', () => ({ scanJobs: jobs }));
const readPages = vi.fn(async () => ({ text: 'Seite eins', unreadable: false }));
vi.mock('#lib/scan/recognize.js', () => ({ readPages }));
// Node has no FileReader; the browser's reads a blob as a data URL like this.
vi.stubGlobal(
	'FileReader',
	class {
		result: string | null = null;
		onload: (() => void) | null = null;
		readAsDataURL(blob: Blob) {
			void blob.arrayBuffer().then((bytes) => {
				this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`;
				this.onload?.();
			});
		}
	}
);
const { RefineRun } = await import('./refine.svelte');

const recipe = { title: 'Rouladen', servings: 4 } as RefineRecipe;
const result = { recipe, answer: { unreadable: 0 } } as RefineResult;
const job = (over: Partial<ScanJob> = {}): ScanJob =>
	({
		id: 'j1',
		state: 'running',
		title: 'Rouladen',
		startedAt: '',
		photos: 0,
		mode: 'text',
		regions: [],
		refine: { recipeId: 'r1', note: 'mehr' },
		...over
	}) as ScanJob;
const text = {
	side: 'text' as const,
	note: 'Sechs Rouladen.',
	pages: [],
	scanMode: 'photo' as const
};

describe('RefineRun', () => {
	beforeEach(() => {
		followed = [];
		startRefine.mockReset();
		startRefine.mockResolvedValue({ id: 'j1' });
		jobs.jobs = [];
		jobs.see.mockClear();
		jobs.discard.mockClear();
		jobs.refresh.mockClear();
		readPages.mockClear();
	});

	it('start goes sending → waiting → done with the result', async () => {
		jobs.refresh.mockImplementation(async () => void (jobs.jobs = [job()]));
		const run = new RefineRun();
		const started = run.start(recipe, 'r1', text);
		expect(run.phase).toBe('sending');
		await started;
		expect(run.phase).toBe('waiting');
		expect(run.id).toBe('j1');
		expect(startRefine).toHaveBeenCalledWith({
			recipe,
			recipeId: 'r1',
			mode: 'text',
			note: 'Sechs Rouladen.'
		});
		expect(readPages).not.toHaveBeenCalled();
		// The list's entry follows: its clock and model.
		await vi.waitFor(() => expect(run.job?.id).toBe('j1'));
		expect(followed.map((f) => f.id)).toEqual(['j1']);
		followed[0].emit({ kind: 'refine', result });
		expect(run.phase).toBe('done');
		expect(run.result).toBe(result);
	});

	it('the photo side reads the pages for text mode and sends them base64 with their regions', async () => {
		const page = (region: ScanPage['region']) =>
			({ prepared: new Blob(['hi']), region }) as ScanPage;
		const run = new RefineRun();
		await run.start(recipe, undefined, {
			side: 'photo',
			note: '',
			pages: [page({ x: 0, y: 0.5, w: 1, h: 0.5 }), page(null)],
			scanMode: 'text'
		});
		// Paced as the import reads: the answer waits for the stage's sweep.
		expect(readPages).toHaveBeenCalledWith(expect.anything(), expect.anything(), true, run);
		expect(startRefine).toHaveBeenCalledWith({
			recipe,
			recipeId: undefined,
			mode: 'text',
			pagesText: 'Seite eins',
			photos: [{ data: 'aGk=', region: '0,0.5,1,0.5' }, { data: 'aGk=' }]
		});
		// Photo mode sends the photos alone: no reading.
		await run.start(recipe, undefined, {
			side: 'photo',
			note: 'Nur die Sauce',
			pages: [page(null)],
			scanMode: 'photo'
		});
		expect(readPages).toHaveBeenCalledOnce();
		expect(startRefine).toHaveBeenLastCalledWith(
			expect.objectContaining({ mode: 'photo', note: 'Nur die Sauce', pagesText: undefined })
		);
		// A page part of which could not be read: the service hints it.
		readPages.mockResolvedValueOnce({ text: 'Seite eins', unreadable: true });
		await run.start(recipe, undefined, {
			side: 'photo',
			note: '',
			pages: [page(null)],
			scanMode: 'text'
		});
		expect(startRefine).toHaveBeenLastCalledWith(expect.objectContaining({ unreadable: true }));
	});

	it('a refused start fails with its reason', async () => {
		startRefine.mockResolvedValue({ failure: 'busy' });
		const run = new RefineRun();
		await run.start(recipe, 'r1', text);
		expect(run.phase).toBe('failed');
		expect(run.reason).toBe('busy');
		expect(followed).toEqual([]);
	});

	it('cancel deletes and returns to idle', async () => {
		const run = new RefineRun();
		await run.start(recipe, 'r1', text);
		await run.cancel();
		expect(jobs.discard).toHaveBeenCalledWith('j1', false);
		expect(followed[0].signal.aborted).toBe(true);
		expect(run.phase).toBe('idle');
		expect(run.id).toBeNull();
	});

	it('cancel while sending discards the job that starts after all', async () => {
		let answer!: (v: { id: string }) => void;
		startRefine.mockReturnValue(new Promise((r) => (answer = r)));
		const run = new RefineRun();
		const started = run.start(recipe, 'r1', text);
		await run.cancel();
		answer({ id: 'late' });
		await started;
		expect(jobs.discard).toHaveBeenCalledWith('late');
		expect(followed).toEqual([]);
		expect(run.phase).toBe('idle');
	});

	it('stop leaves the job running', async () => {
		const run = new RefineRun();
		await run.start(recipe, 'r1', text);
		run.stop();
		expect(followed[0].signal.aborted).toBe(true);
		expect(jobs.discard).not.toHaveBeenCalled();
	});

	it('take deletes the finished job', async () => {
		const run = new RefineRun();
		run.resume(job({ state: 'done' }));
		followed[0].emit({ kind: 'refine', result });
		await run.take();
		expect(jobs.discard).toHaveBeenCalledWith('j1', false);
		expect(run.phase).toBe('idle');
		expect(run.result).toBeNull();
	});

	it('a final event on screen marks it seen', async () => {
		const run = new RefineRun();
		await run.start(recipe, 'r1', text);
		followed[0].emit({ kind: 'refine', result });
		expect(jobs.see).toHaveBeenCalledWith('j1');
		run.resume(job({ id: 'j2' }));
		followed[1].emit({ kind: 'error', reason: 'timeout' });
		expect(run.phase).toBe('failed');
		expect(run.reason).toBe('timeout');
		expect(jobs.see).toHaveBeenLastCalledWith('j2');
	});

	it('the job is read from the list, so a read after the start still brings its clock', async () => {
		// The start's own refresh came back early: a newer read was in flight.
		jobs.refresh.mockImplementation(async () => {});
		const run = new RefineRun();
		await run.start(recipe, 'r1', text);
		expect(run.job).toBeNull();
		jobs.jobs = [job({ startedAt: '2026-12-06T10:00:00Z' })];
		expect(run.job?.startedAt).toBe('2026-12-06T10:00:00Z');
	});

	it('pages that read as nothing, without a note, fail as unreadable and send nothing', async () => {
		readPages.mockResolvedValueOnce({ text: '  ', unreadable: false });
		const run = new RefineRun();
		await run.start(recipe, 'r1', {
			side: 'photo',
			note: '',
			pages: [{ prepared: new Blob(['hi']), region: null } as ScanPage],
			scanMode: 'text'
		});
		expect(run.phase).toBe('failed');
		expect(run.reason).toBe('unread-pages');
		expect(startRefine).not.toHaveBeenCalled();
	});

	it('resume follows a running job', () => {
		const run = new RefineRun();
		const running = job();
		run.resume(running);
		expect(run.phase).toBe('waiting');
		expect(run.job).toBe(running);
		expect(run.id).toBe('j1');
		expect(followed.map((f) => f.id)).toEqual(['j1']);
	});

	it('a gone job fails with gone, keeps its id as lost and touches nothing', async () => {
		const run = new RefineRun();
		run.resume(job());
		followed[0].emit({ kind: 'error', reason: 'gone' });
		expect(run.phase).toBe('failed');
		expect(run.reason).toBe('gone');
		// Lost, for its input to come back.
		expect(run.id).toBeNull();
		expect(run.lost).toBe('j1');
		expect(run.result).toBeNull();
		await run.take();
		expect(jobs.see).not.toHaveBeenCalled();
		expect(jobs.discard).not.toHaveBeenCalled();
	});
});
