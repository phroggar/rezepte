import {
	discardScan,
	listScans,
	scanRoom,
	seeScan,
	type ScanJob,
	type ScanMode,
	type ScanRoom
} from '#lib/api/scan.js';
import { onSignIn, session } from '#lib/auth.svelte.js';
import { importDialog } from '#lib/import.svelte.js';

/** How often the list is read again while a scan runs or a full model is waited for. */
const POLL_MS = 15_000;

/**
 * The signed-in member's scans, for the capsule on every page: read on app
 * start, when the tab comes back or the window gets the focus, and every
 * POLL_MS while one runs or the open import dialog waits for a full model.
 * Never without a session or on a public share (`api()` sends a 401 to the
 * login page, the cook-timer trap).
 */
class ScanJobs {
	jobs = $state<ScanJob[]>([]);
	/**
	 * Whether a scan would start, read with the list while the import
	 * dialog is open (it opens with a read), null otherwise or until known.
	 */
	room = $state<ScanRoom | null>(null);
	#poll: ReturnType<typeof setInterval> | undefined;
	/** Taken or discarded here: a list read before its DELETE landed must not bring it back. */
	#gone: string[] = [];
	/** The latest read: an older answer arriving after it is not the truth. */
	#asked = 0;

	/**
	 * The one the capsule shows: the running scan, else the latest to end.
	 * None while the import dialog is open, which shows its own.
	 */
	get shown(): ScanJob | null {
		if (importDialog.open) return null;
		const running = this.jobs.find((j) => j.state === 'running');
		if (running) return running;
		const ended = (j: ScanJob) => j.finishedAt ?? '';
		return this.jobs.toSorted((a, b) => ended(b).localeCompare(ended(a)))[0] ?? null;
	}

	async refresh(): Promise<void> {
		const who = session.user?.id;
		if (!who || location.pathname.startsWith('/s/')) return this.#stop();
		const asked = ++this.#asked;
		const open = importDialog.open;
		if (!open) this.room = null;
		let jobs: ScanJob[];
		let room: ScanRoom | null;
		try {
			[jobs, room] = await Promise.all([listScans(), open ? scanRoom() : null]);
		} catch {
			return;
		}
		// A newer read is on its way, or another account signed in meanwhile.
		if (asked !== this.#asked || session.user?.id !== who) return;
		this.jobs = jobs.filter((j) => !this.#gone.includes(j.id));
		this.room = room;
		// Also while the open dialog waits for a model other members fill:
		// its Scan button stays disabled, so no 429 would ever say it freed
		// up. The first read after the dialog closed stops it.
		const running = this.jobs.some((j) => j.state === 'running');
		const waiting = open && room !== null && (room.photo === 'full' || room.text === 'full');
		if ((running || waiting) && !this.#poll)
			this.#poll = setInterval(() => void this.refresh(), POLL_MS);
		if (!running && !waiting) this.#stop();
	}

	/** The job's result is on the member's screen: it stays, but pushes nothing. */
	see(id: string): void {
		void seeScan(id).catch(() => {});
	}

	/** The member took the job's result, or canceled it: gone here and on the service. */
	discard(id: string): void {
		this.#gone.push(id);
		this.jobs = this.jobs.filter((j) => j.id !== id);
		// Room follows once the DELETE landed: a canceled scan frees it.
		void discardScan(id)
			.catch(() => {})
			.then(() => this.refresh());
	}

	clear(): void {
		this.#stop();
		this.#asked++;
		this.jobs = [];
		this.room = null;
	}

	#stop() {
		clearInterval(this.#poll);
		this.#poll = undefined;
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
