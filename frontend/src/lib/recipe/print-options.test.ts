import { beforeEach, describe, expect, it, vi } from 'vitest';
import { printOptions, readPrintOptions, setPrintOption } from './print-options.svelte';

const store = new Map<string, string>();
vi.mock('#lib/storage.js', () => ({
	load: (k: string) => store.get(k) ?? null,
	save: (k: string, v: string | null) => (v === null ? store.delete(k) : store.set(k, v))
}));

// `vi.mock` is hoisted above the import. A load is `readPrintOptions`, so no
// case re-imports the module: a fresh module graph per case timed out under load.
const defaults = { format: 'a4', photo: true, footer: true, bundle: 'book', servings: null };

beforeEach(() => store.clear());

describe('printOptions', () => {
	it('uses defaults for empty, garbage and invalid storage', () => {
		expect(readPrintOptions()).toEqual(defaults);
		store.set('rezepte-print', 'not json');
		expect(readPrintOptions()).toEqual(defaults);
		store.set(
			'rezepte-print',
			JSON.stringify({ format: 'a3', photo: 'x', bundle: 1, servings: -2 })
		);
		expect(readPrintOptions()).toEqual(defaults);
	});

	it('persists a change across loads', () => {
		setPrintOption('format', 'a5');
		setPrintOption('servings', 6);
		setPrintOption('bundle', 'zip');
		expect(printOptions.format).toBe('a5');
		expect(readPrintOptions()).toEqual({
			...defaults,
			format: 'a5',
			servings: 6,
			bundle: 'zip'
		});
	});
});
