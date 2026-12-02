import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorker, OEM } from 'tesseract.js';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

// `read` hands tesseract a page's region as `rectangle` and draws the word
// boxes it gets back onto the whole page: that only works while tesseract
// answers in the page's coordinates, not the rectangle's.

const page = readFileSync(join(import.meta.dirname, '../../../e2e/fixtures/scan/page.jpg'));
const deu = readFileSync(join(import.meta.dirname, 'tessdata/deu.traineddata.gz'));

type Box = { text: string; x0: number; y0: number; x1: number; y1: number };

describe('tesseract rectangle', () => {
	let worker: Awaited<ReturnType<typeof createWorker>>;
	beforeAll(async () => {
		worker = await createWorker(
			[{ code: 'deu', data: new Uint8Array(deu) }] as never,
			OEM.LSTM_ONLY,
			{
				cacheMethod: 'none'
			}
		);
	}, 60_000);
	afterAll(() => worker?.terminate());

	async function words(rectangle?: { left: number; top: number; width: number; height: number }) {
		const { data } = await worker.recognize(page, rectangle ? { rectangle } : {}, {
			text: true,
			blocks: true
		});
		const out: Box[] = [];
		for (const block of data.blocks ?? [])
			for (const paragraph of block.paragraphs)
				for (const line of paragraph.lines)
					for (const word of line.words)
						if (word.confidence > 60 && word.text.length > 3)
							out.push({ text: word.text, ...word.bbox });
		return out;
	}

	test('answers in the page coordinates', async () => {
		const whole = await words();
		const ys = whole.map((w) => w.y0).sort((a, b) => a - b);
		const top = ys[Math.floor(ys.length / 2)];
		const width = Math.max(...whole.map((w) => w.x1)) + 10;
		const height = Math.max(...whole.map((w) => w.y1)) + 10;
		const rectangle = { left: 0, top, width, height: height - top };
		const part = await words(rectangle);

		expect(part.length).toBeGreaterThan(3);
		// Nothing above the rectangle is read.
		for (const w of part) expect(w.y0).toBeGreaterThanOrEqual(top - 4);
		// A word read in both places sits at the same spot.
		const shared = part.filter((w) => whole.some((v) => v.text === w.text));
		expect(shared.length).toBeGreaterThan(0);
		for (const w of shared) {
			const v = whole
				.filter((v) => v.text === w.text)
				.sort((a, b) => Math.abs(a.y0 - w.y0) - Math.abs(b.y0 - w.y0))[0];
			expect(Math.abs(v.x0 - w.x0)).toBeLessThan(6);
			expect(Math.abs(v.y0 - w.y0)).toBeLessThan(6);
		}
	}, 120_000);
});
