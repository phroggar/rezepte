import { abortable } from '#lib/abort.js';
import type { Word } from './ocr.js';
import type { ScanPage } from './pages.svelte.js';

/** One full pass of the sheen over a page, in ms. */
export const SWEEP_MS = 2600;
/**
 * How long text recognition may take to start, and then for each page. A
 * phone reads a page in seconds; past this the reader hangs, and the scan
 * goes on with what was read rather than wait forever.
 */
export const OCR_STALL_MS = 60_000;

const sleep = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		const timer = setTimeout(resolve, ms);
		signal.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), {
			once: true
		});
	});

/**
 * Where a reading on the scan screen puts what it reads: the page on the
 * stage, and each page's word boxes and lines.
 */
export type Reading = { page: number; words: Word[][]; texts: string[][] };

/**
 * Reads the pages one after another with one reader into `into` and answers
 * their text, the pages apart by a blank line: the one way the import and
 * the refine read for the scan screen, so both pace the stage alike.
 * `paced` is the reading the member watches: only it moves the stage's
 * page, and each page keeps the stage for its sweep. Unpaced it only fetches
 * the text, as fast as it reads. A reader that stalls for `OCR_STALL_MS` is
 * given up, and what was read by then counts; an abort ends it, and the
 * caller checks its signal. `unreadable` says part of a page could not be
 * read, or a page was never read: the service then hints it.
 */
export async function readPages(
	pages: ScanPage[],
	signal: AbortSignal,
	paced: boolean,
	into: Reading
): Promise<{ text: string; unreadable: boolean }> {
	into.words = [];
	into.texts = [];
	const texts: string[] = [];
	let unreadable = false;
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
		const { createReader } = await abortable(import('./ocr.js'), watchdog.signal);
		const reader = await createReader(watchdog.signal);
		try {
			for (const [n, page] of pages.entries()) {
				if (paced) into.page = n;
				const shown = performance.now();
				alive();
				const read = await reader.read(page);
				signal.throwIfAborted();
				into.words = Object.assign([...into.words], { [n]: read.words });
				into.texts = Object.assign([...into.texts], { [n]: read.lines });
				unreadable ||= read.unreadable;
				texts.push(read.text.trim());
				if (!paced) continue;
				// Each page, the last too, shows at least one full sweep over its words.
				clearTimeout(timer);
				await sleep(Math.max(SWEEP_MS, SWEEP_MS * 2 - (performance.now() - shown)), signal);
			}
		} finally {
			void reader.close().catch(() => {});
		}
	} catch (error) {
		// A reader that cannot start or stalls reads nothing more; the AI may still read the photos.
		if (!signal.aborted) console.error('scan recognition', error);
		// The pages not read are hinted: the text sent is only part of them.
		unreadable = true;
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', forward);
	}
	return { text: texts.filter(Boolean).join('\n\n'), unreadable };
}
