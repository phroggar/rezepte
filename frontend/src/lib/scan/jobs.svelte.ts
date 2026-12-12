import {
	discardScan,
	listScans,
	scansEventsUrl,
	seeScan,
	type ScanJob,
	type ScanMode,
	type ScanRoom,
	type ScanState
} from '#lib/api/scan.js';
import { onSignIn, session } from '#lib/auth.svelte.js';
import { importDialog } from '#lib/import.svelte.js';
import { refineDialog } from '#lib/recipe/refine-dialog.svelte.js';
import { dropSession, refineSessions } from '#lib/recipe/refine-review.js';

/** Whole seconds from `start` to `end`, else to `now` (ISO times or epoch ms), never below 0. */
export function secondsBetween(
	start: string | number,
	end: string | number | null,
	now = Date.now()
): number {
	const ms = (at: string | number) => (typeof at === 'number' ? at : Date.parse(at));
	return Math.max(0, Math.floor(((end === null ? now : ms(end)) - ms(start)) / 1000));
}

/**
 * A run's clock: on this device from `since`, its own start, while the job
 * runs, so the list naming the job's `startedAt` never jumps it by the
 * clocks' skew; finished, what the job took on the service.
 */
export function runSeconds(
	since: number,
	job?: Pick<ScanJob, 'startedAt' | 'finishedAt'>,
	now = Date.now()
): number {
	return job?.finishedAt
		? secondsBetween(job.startedAt, job.finishedAt)
		: secondsBetween(since, null, now);
}

/**
 * Whole seconds since `start()` (an ISO time or epoch ms), ticking each
 * second while it gives one and `end()` gives none, then held at `end()`;
 * 0 while `start()` gives null: an AI wait's clock, which a job's own
 * `startedAt` and `finishedAt` keep across a reload. Call it while a
 * component sets up.
 */
export function elapsedSince(
	start: () => string | number | null,
	end: () => string | number | null = () => null
) {
	let now = $state(Date.now());
	$effect(() => {
		if (start() === null || end() !== null) return;
		now = Date.now();
		const tick = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(tick);
	});
	const seconds = $derived.by(() => {
		const at = start();
		return at === null ? 0 : secondsBetween(at, end(), now);
	});
	return {
		get current() {
			return seconds;
		}
	};
}

/**
 * The signed-in member's scans, for the capsule on every page: pushed by the
 * scans stream while `follow` holds it open, and read on app start, when the
 * tab comes back or the window gets the focus, and after the member's own
 * start or discard. Never without a session or on a public share (`api()`
 * sends a 401 to the login page, the cook-timer trap).
 */
class ScanJobs {
	jobs = $state<ScanJob[]>([]);
	/** Whether a scan would start, pushed by the stream; null while it is closed or until known. */
	room = $state<ScanRoom | null>(null);
	/** Taken or discarded here: a list read before its DELETE landed must not bring it back. */
	#gone: string[] = [];
	/** The latest read: an older answer arriving after it is not the truth. */
	#asked = 0;

	/**
	 * The one the capsule shows: the running scan, else the latest to end.
	 * None while the import or the refine dialog is open, which shows its own,
	 * and none for the ended refine whose review the open editor holds: its
	 * rail and marker lead back to it. No older job stands in for it.
	 */
	get shown(): ScanJob | null {
		if (importDialog.open || refineDialog.open) return null;
		const running = this.jobs.find((j) => j.state === 'running');
		if (running) return running;
		const ended = (j: ScanJob) => j.finishedAt ?? '';
		const latest = this.jobs.toSorted((a, b) => ended(b).localeCompare(ended(a)))[0] ?? null;
		return latest?.id === refineDialog.held ? null : latest;
	}

	async refresh(): Promise<void> {
		const who = session.user?.id;
		if (!who || location.pathname.startsWith('/s/')) return;
		const asked = ++this.#asked;
		let jobs: ScanJob[];
		try {
			jobs = await listScans();
		} catch {
			return;
		}
		// A newer read is on its way, or another account signed in meanwhile.
		if (asked !== this.#asked || session.user?.id !== who) return;
		this.jobs = jobs.filter((j) => !this.#gone.includes(j.id));
	}

	/**
	 * Follows the scans stream: the room and the list on every (re)connection
	 * and after every change, a job of anyone's that starts or ends included.
	 * The browser reconnects on its own. Returns a function that stops it.
	 */
	follow(): () => void {
		const source = new EventSource(scansEventsUrl, { withCredentials: true });
		source.addEventListener('scans', (event) => {
			let state: ScanState;
			try {
				state = JSON.parse((event as MessageEvent<string>).data);
			} catch {
				return;
			}
			// Newer than any read still on its way.
			this.#asked++;
			this.jobs = state.jobs.filter((j) => !this.#gone.includes(j.id));
			this.room = state.room;
		});
		return () => {
			source.close();
			this.room = null;
		};
	}

	/** The job's result is on the member's screen: it stays, but pushes nothing. */
	see(id: string): void {
		void seeScan(id).catch(() => {});
	}

	/**
	 * The member took the job's result, or canceled it: gone here and on the
	 * service, with its refine session unless an applied refine's Undo still
	 * needs it (`keepSession`). Settles once the list is read again; the
	 * stream brings the room.
	 */
	discard(id: string, keepSession = false): Promise<void> {
		if (!keepSession) dropSession(id);
		this.#gone.push(id);
		this.jobs = this.jobs.filter((j) => j.id !== id);
		return discardScan(id)
			.catch(() => {})
			.then(() => this.refresh());
	}

	/** Another account, or none: the list, the room and every refine session go. */
	clear(): void {
		for (const id of refineSessions.keys()) dropSession(id);
		this.#asked++;
		this.jobs = [];
		this.room = null;
	}
}

export const scanJobs = new ScanJobs();

/**
 * The member's running scan that fills a mode's room (`own`): the one in
 * that mode, else one on the same model, the image model reading text too.
 */
export function ownRunning(jobs: ScanJob[], mode: ScanMode): ScanJob | null {
	const running = jobs.filter((job) => job.state === 'running');
	return running.find((job) => job.mode === mode) ?? running[0] ?? null;
}

// Another account's scans are not this one's; the capsule reads anew.
onSignIn(() => scanJobs.clear());
