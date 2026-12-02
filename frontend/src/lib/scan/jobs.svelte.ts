import { discardScan, listScans, type ScanJob } from '#lib/api/scan.js';
import { onSignIn, session } from '#lib/auth.svelte.js';
import { importDialog } from '#lib/import.svelte.js';

/** How often the list is read again while a scan runs. */
export const POLL_MS = 15_000;

/**
 * The signed-in member's scans, for the capsule on every page: read on app
 * start, when the tab comes back or the window gets the focus, and every
 * POLL_MS while one runs. Never without a session or on a public share
 * (`api()` sends a 401 to the login page, the cook-timer trap).
 */
export class ScanJobs {
	jobs = $state<ScanJob[]>([]);
	#poll: ReturnType<typeof setInterval> | undefined;
	/** Taken or discarded here: a list read before its DELETE landed must not bring it back. */
	#gone: string[] = [];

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
		let jobs: ScanJob[];
		try {
			jobs = await listScans();
		} catch {
			return;
		}
		// Another account signed in meanwhile: this answer is not theirs.
		if (session.user?.id !== who) return;
		this.jobs = jobs.filter((j) => !this.#gone.includes(j.id));
		const running = this.jobs.some((j) => j.state === 'running');
		if (running && !this.#poll) this.#poll = setInterval(() => void this.refresh(), POLL_MS);
		if (!running) this.#stop();
	}

	/** The job's result reached the member, or they canceled it: gone here and on the service. */
	discard(id: string): void {
		this.#gone.push(id);
		this.jobs = this.jobs.filter((j) => j.id !== id);
		void discardScan(id).catch(() => {});
	}

	clear(): void {
		this.#stop();
		this.jobs = [];
	}

	#stop() {
		clearInterval(this.#poll);
		this.#poll = undefined;
	}
}

export const scanJobs = new ScanJobs();

// Another account's scans are not this one's; the capsule reads anew.
onSignIn(() => scanJobs.clear());
