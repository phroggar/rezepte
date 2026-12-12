import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScanJob, ScanState } from '#lib/api/scan.js';
import type { ScanPage } from '#lib/scan/pages.svelte.js';

vi.mock('#lib/api/scan.js', () => ({
	discardScan: vi.fn(async () => {}),
	listScans: vi.fn(async () => []),
	scansEventsUrl: '/api/v1/recipe-drafts/scans/events',
	seeScan: vi.fn(async () => {})
}));
vi.mock('#lib/auth.svelte.js', () => ({ onSignIn: () => {}, session: { user: { id: 'u1' } } }));
const dialog = { open: true };
vi.mock('#lib/import.svelte.js', () => ({ importDialog: dialog }));

const { scanJobs, secondsBetween, runSeconds } = await import('./jobs.svelte');
const { refineDialog } = await import('#lib/recipe/refine-dialog.svelte.js');
const { listScans } = await import('#lib/api/scan.js');
const { refineSessions } = await import('#lib/recipe/refine-review.js');

/** The one EventSource `follow` opened, which a test fires events on. */
class FakeSource extends EventTarget {
	static last: FakeSource;
	closed = false;
	constructor(public url: string) {
		super();
		FakeSource.last = this;
	}
	close() {
		this.closed = true;
	}
	send(state: ScanState) {
		this.dispatchEvent(new MessageEvent('scans', { data: JSON.stringify(state) }));
	}
}

describe('ScanJobs', () => {
	beforeEach(() => {
		vi.stubGlobal('location', { pathname: '/' });
		vi.stubGlobal('EventSource', FakeSource);
		dialog.open = true;
	});
	afterEach(() => {
		scanJobs.clear();
		vi.unstubAllGlobals();
	});

	it('takes the room and the list from every event of the stream, and forgets the room once it stops', () => {
		const stop = scanJobs.follow();
		const source = FakeSource.last;
		expect(source.url).toBe('/api/v1/recipe-drafts/scans/events');
		source.send({ room: { photo: 'full', text: 'free' }, jobs: [] });
		expect(scanJobs.room).toEqual({ photo: 'full', text: 'free' });
		source.send({
			room: { photo: 'free', text: 'free' },
			jobs: [{ id: 'j1', state: 'running' } as ScanJob]
		});
		expect(scanJobs.room).toEqual({ photo: 'free', text: 'free' });
		expect(scanJobs.jobs.map((j) => j.id)).toEqual(['j1']);
		stop();
		expect(source.closed).toBe(true);
		expect(scanJobs.room).toBeNull();
	});

	it('keeps a job it discarded out of a later event', async () => {
		const stop = scanJobs.follow();
		await scanJobs.discard('gone');
		FakeSource.last.send({
			room: { photo: 'free', text: 'free' },
			jobs: [{ id: 'gone', state: 'done' } as ScanJob]
		});
		expect(scanJobs.jobs).toEqual([]);
		stop();
	});

	it('lets go of a refine session with its job, and of every session on clear', async () => {
		const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		const session = (id: string) => ({
			input: {
				side: 'photo' as const,
				note: '',
				scanMode: 'photo' as const,
				pages: [{ preview: `blob:${id}` } as ScanPage]
			}
		});
		for (const id of ['taken', 'undo', 'other']) refineSessions.set(id, session(id));
		await scanJobs.discard('taken');
		await scanJobs.discard('undo', true);
		expect([...refineSessions.keys()]).toEqual(['undo', 'other']);
		scanJobs.clear();
		expect(refineSessions.size).toBe(0);
		expect(revoke.mock.calls.map(([url]) => url).sort()).toEqual([
			'blob:other',
			'blob:taken',
			'blob:undo'
		]);
		revoke.mockRestore();
	});

	it('hides the capsule while the refine dialog is open', async () => {
		dialog.open = false;
		refineDialog.open = true;
		try {
			vi.mocked(listScans).mockResolvedValueOnce([{ id: 'j1', state: 'running' } as ScanJob]);
			await scanJobs.refresh();
			expect(scanJobs.jobs).toHaveLength(1);
			expect(scanJobs.shown).toBeNull();
		} finally {
			refineDialog.open = false;
		}
		expect(scanJobs.shown?.id).toBe('j1');
	});

	it('shows no capsule for the review the open editor holds, nor an older job instead', async () => {
		dialog.open = false;
		const job = (id: string, state: ScanJob['state'], finishedAt?: string) =>
			({ id, state, finishedAt }) as ScanJob;
		vi.mocked(listScans).mockResolvedValueOnce([
			job('old', 'done', '2026-01-01T10:00:00Z'),
			job('held', 'done', '2026-01-01T11:00:00Z')
		]);
		await scanJobs.refresh();
		refineDialog.held = 'held';
		try {
			expect(scanJobs.shown).toBeNull();
			// A running job still shows: it is not the held review.
			scanJobs.jobs = [...scanJobs.jobs, job('scan', 'running')];
			expect(scanJobs.shown?.id).toBe('scan');
		} finally {
			refineDialog.held = null;
		}
		scanJobs.jobs = scanJobs.jobs.filter((j) => j.state !== 'running');
		expect(scanJobs.shown?.id).toBe('held');
	});
});

describe('secondsBetween', () => {
	const start = '2026-12-07T10:00:00Z';
	it('counts to now while the job runs', () => {
		expect(secondsBetween(start, null, Date.parse(start) + 41_900)).toBe(41);
	});
	it('holds at the end once the job finished, whatever the time', () => {
		expect(secondsBetween(start, '2026-12-07T10:00:13Z', Date.parse(start) + 600_000)).toBe(13);
	});
	it('never goes below 0 against a clock behind the service', () => {
		expect(secondsBetween(start, null, Date.parse(start) - 5_000)).toBe(0);
	});
	it('takes epoch milliseconds too', () => {
		expect(secondsBetween(1_000, 61_000)).toBe(60);
	});
});

describe('runSeconds', () => {
	const since = Date.parse('2026-12-07T10:00:00Z');
	// The service's clock runs 30 s ahead of this device's.
	const job = { startedAt: '2026-12-07T10:00:31Z', finishedAt: null };
	it('counts on this device from the start, whether or not the list names the job yet', () => {
		expect(runSeconds(since, undefined, since + 5_000)).toBe(5);
		expect(runSeconds(since, job, since + 6_000)).toBe(6);
	});
	it('holds at the time the job took on the service once it finished', () => {
		expect(runSeconds(since, { ...job, finishedAt: '2026-12-07T10:00:43Z' }, since + 600_000)).toBe(
			12
		);
	});
});
