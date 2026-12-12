import { watchScan, type ScanEvent } from '#lib/api/scan.js';

/** Watching again after a lost connection: 2, 5, then every 15 s. */
const BACKOFF_MS = [2000, 5000, 15000];

/**
 * Follows an AI job, scan or refine, until its final event or the abort. A
 * lost watch (`connection-lost`) is never reported: it is watched again
 * after each step of `BACKOFF_MS`, and at once when the page becomes
 * visible. Every other event reaches `onEvent`, `gone` too, which ends it;
 * a 401 ends it without a word (the sign-in is the answer).
 */
export function followJob(id: string, signal: AbortSignal, onEvent: (e: ScanEvent) => void): void {
	let attempts = 0;
	let again: ReturnType<typeof setTimeout> | undefined;
	const end = () => {
		clearTimeout(again);
		again = undefined;
		document.removeEventListener('visibilitychange', visible);
		signal.removeEventListener('abort', end);
	};
	const visible = () => {
		if (document.visibilityState === 'visible' && again !== undefined) watch();
	};
	function watch() {
		clearTimeout(again);
		again = undefined;
		void watchScan(
			id,
			(event) => {
				if (signal.aborted) return;
				if (event.kind === 'error' && event.reason === 'connection-lost') {
					again = setTimeout(watch, BACKOFF_MS[Math.min(attempts++, BACKOFF_MS.length - 1)]);
					return;
				}
				if (event.kind === 'preview' || event.kind === 'refining' || event.kind === 'alive')
					attempts = 0;
				else end();
				onEvent(event);
			},
			signal
		).then(() => {
			// Neither watched again nor ended by an event: a 401 or the abort.
			if (again === undefined) end();
		});
	}
	if (signal.aborted) return;
	signal.addEventListener('abort', end, { once: true });
	document.addEventListener('visibilitychange', visible);
	watch();
}
