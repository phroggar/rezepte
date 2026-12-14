import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScanPage } from './pages.svelte.js';
import type { Word } from './ocr.js';
import type { Reading } from './recognize.js';

type Read = { text: string; words: Word[]; lines: string[]; unreadable: boolean };
const read = vi.fn<(page: ScanPage) => Promise<Read>>();
const close = vi.fn(async () => {});
/** The signal the reader was made under: the real one's reads end with it. */
let made: AbortSignal;
vi.mock('./ocr.js', () => ({
	createReader: async (signal: AbortSignal) => ((made = signal), { read, close })
}));
const { readPages, OCR_STALL_MS, SWEEP_MS } = await import('./recognize');

const pages = [{ id: 'a' }, { id: 'b' }] as ScanPage[];
const word: Word = { text: 'Ei', x: 0, y: 0, w: 1, h: 1, shown: true };

describe('readPages', () => {
	beforeEach(() => {
		read.mockReset();
		close.mockClear();
	});
	afterEach(() => vi.useRealTimers());

	it("puts each page's words and lines into the reading, in order", async () => {
		read.mockImplementation(async (p) => ({
			text: ` ${p.id} `,
			words: [word],
			lines: [p.id],
			unreadable: p.id === 'b'
		}));
		const into: Reading = { page: -1, words: [], texts: [] };
		const text = await readPages(pages, new AbortController().signal, false, into);
		// Unpaced, the stage's page stays where it was.
		expect(into).toEqual({ page: -1, words: [[word], [word]], texts: [['a'], ['b']] });
		// One page part of which could not be read flags the whole reading.
		expect(text).toEqual({ text: 'a\n\nb', unreadable: true });
		expect(close).toHaveBeenCalledOnce();
	});

	it('gives a stalled page up after OCR_STALL_MS and keeps what was read', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'error').mockImplementation(() => {});
		read.mockResolvedValueOnce({ text: 'a', words: [], lines: ['a'], unreadable: false });
		read.mockImplementationOnce(
			() => new Promise((_, reject) => made.addEventListener('abort', () => reject(made.reason)))
		);
		const pending = readPages(pages, new AbortController().signal, false, {
			page: 0,
			words: [],
			texts: []
		});
		let done = false;
		void pending.then(() => (done = true));
		await vi.advanceTimersByTimeAsync(OCR_STALL_MS - 1);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		// The stalled page was never read: the reading says so.
		expect(await pending).toEqual({ text: 'a', unreadable: true });
	});

	it('paced, each page keeps the stage for a whole sweep over its words, the last too', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		// Each page takes two sweeps to read: its own sweep starts at its words.
		read.mockImplementation(
			(p) =>
				new Promise((resolve) =>
					setTimeout(
						() => resolve({ text: p.id, words: [word], lines: [p.id], unreadable: false }),
						2 * SWEEP_MS
					)
				)
		);
		const into: Reading = { page: -1, words: [], texts: [] };
		let done = false;
		void readPages(pages, new AbortController().signal, true, into).then(() => (done = true));
		await vi.advanceTimersByTimeAsync(2 * SWEEP_MS);
		expect(into.page).toBe(0);
		expect(into.words).toEqual([[word]]);
		await vi.advanceTimersByTimeAsync(SWEEP_MS - 1);
		expect(into.page).toBe(0);
		await vi.advanceTimersByTimeAsync(1);
		expect(into.page).toBe(1);
		// The last page's words, then its sweep before the reading ends.
		await vi.advanceTimersByTimeAsync(2 * SWEEP_MS);
		expect(into.words).toEqual([[word], [word]]);
		await vi.advanceTimersByTimeAsync(SWEEP_MS - 1);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toBe(true);
	});

	it('stops on an aborted signal', async () => {
		const ac = new AbortController();
		read.mockImplementation(async () => {
			ac.abort();
			return { text: 'a', words: [], lines: [], unreadable: false };
		});
		const into: Reading = { page: 0, words: [], texts: [] };
		await readPages(pages, ac.signal, false, into);
		expect(read).toHaveBeenCalledOnce();
		expect(into.words).toEqual([]);
	});
});
