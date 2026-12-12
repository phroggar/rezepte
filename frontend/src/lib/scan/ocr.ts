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
import { abortable } from '#lib/abort.js';
import { pixelRect, type Region } from './region.js';
import { lineText, plausibleWords, unreadablePage } from './run.js';

/**
 * A recognized word; position and size are fractions (0-1) of the page.
 * `shown` when its line is plausible enough to show and the word is in it.
 */
export type Word = { text: string; x: number; y: number; w: number; h: number; shown: boolean };

/** What a read needs of a page: its JPEG, its size in pixels and its region. */
type ReadPage = { prepared: Blob; width: number; height: number; region: Region | null };

/**
 * The page's text, its word boxes, the lines plausible enough to show and
 * whether part of it could not be read (`unreadablePage`).
 */
type PageText = { text: string; words: Word[]; lines: string[]; unreadable: boolean };

async function lang(code: string, path: string, signal: AbortSignal) {
	const res = await fetch(path, { signal });
	if (!res.ok) throw new Error(`load ${code} language data: ${res.status}`);
	return { code, data: new Uint8Array(await res.arrayBuffer()) };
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
			const rectangle = region ? pixelRect(region, width, height) : null;
			const options = rectangle ? { rectangle } : {};
			const { data } = await abortable(
				worker.recognize(prepared, options, { text: true, blocks: true }),
				signal
			);
			const words: Word[] = [];
			const lines: string[] = [];
			const read: Parameters<typeof unreadablePage>[0] = [];
			for (const block of data.blocks ?? [])
				for (const paragraph of block.paragraphs)
					for (const line of paragraph.lines) {
						const boxes = line.words.map(({ text, confidence, bbox }) => ({
							text,
							confidence,
							x0: bbox.x0,
							x1: bbox.x1,
							y0: bbox.y0,
							y1: bbox.y1
						}));
						read.push(boxes);
						const kept = new Set(plausibleWords(boxes));
						if (kept.size) lines.push(lineText([...kept]));
						for (const word of boxes)
							words.push({
								text: word.text,
								x: word.x0 / width,
								y: word.y0 / height,
								w: (word.x1 - word.x0) / width,
								h: (word.y1 - word.y0) / height,
								shown: kept.has(word)
							});
					}
			const bounds = rectangle ?? { left: 0, top: 0, width, height };
			return {
				text: data.text,
				words,
				lines,
				unreadable: unreadablePage(read, bounds, { width, height })
			};
		},
		async close() {
			signal.removeEventListener('abort', onAbort);
			await worker.terminate();
		}
	};
}
