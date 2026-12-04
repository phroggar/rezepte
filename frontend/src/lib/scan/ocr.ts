/**
 * Text recognition on the device: one tesseract.js worker reading German and
 * English from files Rezepte serves itself. Traps and the measured size:
 * docs/memory/content/features/photo-scan.mdx.
 */
import { createWorker, OEM } from 'tesseract.js';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import deuPath from './tessdata/deu.traineddata.gz?url';
import engPath from './tessdata/eng.traineddata.gz?url';
import { pixelRect, type Region } from './region.js';
import { lineText, plausibleWords } from './run.js';

/**
 * A recognized word; position and size are fractions (0-1) of the page.
 * `shown` when its line is plausible enough to show and the word is in it.
 */
export type Word = { text: string; x: number; y: number; w: number; h: number; shown: boolean };

/** What a read needs of a page: its JPEG, its size in pixels and its region. */
type ReadPage = { prepared: Blob; width: number; height: number; region: Region | null };

/** The page's text, its word boxes and the lines plausible enough to show. */
type PageText = { text: string; words: Word[]; lines: string[] };

async function lang(code: string, path: string, signal: AbortSignal) {
	const res = await fetch(path, { signal });
	if (!res.ok) throw new Error(`load ${code} language data: ${res.status}`);
	return { code, data: new Uint8Array(await res.arrayBuffer()) };
}

/** Settles like p, or rejects with the abort reason once signal aborts. */
function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		if (signal.aborted) return onAbort();
		signal.addEventListener('abort', onAbort, { once: true });
		p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
	});
}

export async function createReader(signal: AbortSignal) {
	const langs = await Promise.all([lang('deu', deuPath, signal), lang('eng', engPath, signal)]);
	const created = createWorker(langs, OEM.LSTM_ONLY, {
		workerPath,
		corePath,
		workerBlobURL: false,
		cacheMethod: 'none'
	});
	// Also ends a worker that finishes starting after the abort.
	const onAbort = () =>
		void created.then(
			(w) => w.terminate(),
			() => {}
		);
	signal.addEventListener('abort', onAbort, { once: true });
	const worker = await abortable(created, signal).catch((err) => {
		signal.removeEventListener('abort', onAbort);
		throw err;
	});

	return {
		/**
		 * Reads the page, or only its region. tesseract answers a region in
		 * the page's coordinates, so the word boxes fit the whole photo
		 * (`ocr-rectangle.test.ts`).
		 */
		async read(page: ReadPage): Promise<PageText> {
			const { prepared, region, width, height } = page;
			const options = region ? { rectangle: pixelRect(region, width, height) } : {};
			const { data } = await abortable(
				worker.recognize(prepared, options, { text: true, blocks: true }),
				signal
			);
			const words: Word[] = [];
			const lines: string[] = [];
			for (const block of data.blocks ?? [])
				for (const paragraph of block.paragraphs)
					for (const line of paragraph.lines) {
						const read = line.words.map(({ text, confidence, bbox }) => ({
							text,
							confidence,
							x0: bbox.x0,
							x1: bbox.x1,
							bbox
						}));
						const kept = new Set(plausibleWords(read));
						if (kept.size) lines.push(lineText([...kept]));
						for (const word of read)
							words.push({
								text: word.text,
								x: word.bbox.x0 / width,
								y: word.bbox.y0 / height,
								w: (word.bbox.x1 - word.bbox.x0) / width,
								h: (word.bbox.y1 - word.bbox.y0) / height,
								shown: kept.has(word)
							});
					}
			return { text: data.text, words, lines };
		},
		async close() {
			signal.removeEventListener('abort', onAbort);
			await worker.terminate();
		}
	};
}
