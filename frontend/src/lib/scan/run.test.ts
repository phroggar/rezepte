import { describe, expect, it } from 'vitest';
import type { ScanFailure } from '#lib/api/scan.js';
import type { RecipeInput } from '#lib/api/recipes.js';
import { afterFailure, lineText, plausibleWords, writingPart } from './run';

describe('afterFailure', () => {
	const retried: ScanFailure[] = ['timeout', 'unreachable', 'busy'];
	const others: ScanFailure[] = ['refused', 'no-recipe-in-text', 'gone', 'no-ai', 'bad-input'];

	it.each(others)('%s with recognized text goes to the text side', (reason) => {
		expect(afterFailure(reason, 'Apfelkuchen', 'photo')).toBe('text-side');
		expect(afterFailure(reason, 'Apfelkuchen', 'text')).toBe('text-side');
	});

	it.each(retried)('%s is retried, with or without text', (reason) => {
		for (const text of ['Apfelkuchen', ''])
			for (const mode of ['photo', 'text'] as const)
				expect(afterFailure(reason, text, mode)).toBe('retry');
	});

	it.each(others)('%s without text retries in photo mode, has no text in text mode', (reason) => {
		expect(afterFailure(reason, '  \n', 'photo')).toBe('retry');
		expect(afterFailure(reason, '', 'text')).toBe('no-text');
	});
});

describe('writingPart', () => {
	const recipe = (over: Partial<RecipeInput>): RecipeInput => ({
		title: '',
		description: '',
		servings: 4,
		prepMinutes: null,
		cookMinutes: null,
		sourceUrl: null,
		sourceName: null,
		tags: [],
		ingredientGroups: [{ name: null, ingredients: [] }],
		steps: [],
		...over
	});
	const ei = { quantity: 1, unit: null, name: 'Ei', note: null };

	it('is the last part of the preview with anything in it', () => {
		expect(writingPart(undefined)).toBe('none');
		expect(writingPart(recipe({}))).toBe('none');
		expect(writingPart(recipe({ title: 'Kuchen' }))).toBe('title');
		expect(
			writingPart(
				recipe({ title: 'Kuchen', ingredientGroups: [{ name: 'Für den Teig', ingredients: [] }] })
			)
		).toBe('ingredients');
		expect(writingPart(recipe({ ingredientGroups: [{ name: null, ingredients: [ei] }] }))).toBe(
			'ingredients'
		);
		expect(
			writingPart(recipe({ steps: [{ text: 'Rühren.', references: [], times: [], photos: [] }] }))
		).toBe('steps');
	});
});

describe('plausibleWords', () => {
	// A line as tesseract gives it: each word with its confidence and edges, in px.
	const line = (...words: [string, number, number, number?][]) =>
		words.map(([text, x0, x1, confidence = 90]) => ({ text, x0, x1, confidence }));
	const shown = (words: ReturnType<typeof line>) => lineText(plausibleWords(words));

	it("drops what the page's edge puts far before a line", () => {
		expect(shown(line(['4', 40, 52, 85], ['Omas', 300, 380], ['Apfelkuchen', 395, 560]))).toBe(
			'Omas Apfelkuchen'
		);
		expect(
			shown(
				line(
					['Pe', 10, 30, 65],
					['rühren.', 120, 200],
					['Die', 214, 240],
					['Eier', 254, 290],
					['einzeln', 304, 370],
					['unterrühren.', 384, 500]
				)
			)
		).toBe('rühren. Die Eier einzeln unterrühren.');
		expect(
			shown(line(['q', 4, 12, 70], ['E', 20, 30, 75], ['Zutaten', 300, 400], [':', 408, 412]))
		).toBe('Zutaten:');
	});

	it('drops unsure words and keeps lines with even gaps whole', () => {
		expect(
			shown(
				line(
					['ei', 20, 38, 70],
					['2', 210, 222],
					['TL', 236, 262],
					['Backpulver', 276, 400],
					['as', 520, 540, 40]
				)
			)
		).toBe('2 TL Backpulver');
		expect(
			shown(
				line(
					['1.', 0, 14],
					['Butter,', 28, 90],
					['Zucker', 104, 160],
					['und', 174, 200],
					['Vanillezucker', 214, 330],
					['schaumig', 344, 420]
				)
			)
		).toBe('1. Butter, Zucker und Vanillezucker schaumig');
		expect(shown(line(['Zutaten', 300, 400], [':', 408, 412]))).toBe('Zutaten:');
		expect(shown(line(['4', 0, 10], ['Eier', 24, 60]))).toBe('4 Eier');
	});

	it('shows nothing of the noise of a plate', () => {
		expect(plausibleWords(line(['=z', 10, 30], ['r', 40, 50]))).toEqual([]);
		expect(
			plausibleWords(
				line(['ee', 0, 20], ['=', 30, 36], ['=', 46, 52], ['=', 62, 68], ['-.', 78, 90])
			)
		).toEqual([]);
		expect(plausibleWords(line(['Omas', 0, 80, 40], ['Apfelkuchen', 95, 260, 45]))).toEqual([]);
	});
});
