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

/** A recognized word; position and size are fractions (0-1) of the page. */
export type Word = { text: string; x: number; y: number; w: number; h: number };

export type PageText = { text: string; words: Word[] };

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
		async read(page: Blob): Promise<PageText> {
			const bitmap = await createImageBitmap(page);
			const { width, height } = bitmap;
			bitmap.close();
			const { data } = await abortable(
				worker.recognize(page, {}, { text: true, blocks: true }),
				signal
			);
			const words: Word[] = [];
			for (const block of data.blocks ?? [])
				for (const paragraph of block.paragraphs)
					for (const line of paragraph.lines)
						for (const { text, bbox } of line.words)
							words.push({
								text,
								x: bbox.x0 / width,
								y: bbox.y0 / height,
								w: (bbox.x1 - bbox.x0) / width,
								h: (bbox.y1 - bbox.y0) / height
							});
			return { text: data.text, words };
		},
		async close() {
			signal.removeEventListener('abort', onAbort);
			await worker.terminate();
		}
	};
}
