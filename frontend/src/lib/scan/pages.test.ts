import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./photo.js', () => ({
	PhotoError: class extends Error {},
	prepare: async () => ({ upload: new Blob(['x']), width: 1, height: 1 }),
	galleryFile: (file: File) => file
}));

const stored = new Map<string, string>();
vi.mock('#lib/storage.js', () => ({
	load: (key: string) => stored.get(key) ?? null,
	save: (key: string, value: string) => stored.set(key, value)
}));

const { availableModes, defaultMode, modelFor, rememberMode, ScanPages } =
	await import('./pages.svelte');

const text = { name: 'Qwen', local: true };
const image = { name: 'Gemma', local: true };

afterEach(() => stored.clear());

describe('ScanPages', () => {
	it('drops a photo still being prepared when the pages are cleared', async () => {
		vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL: () => {} });
		const scan = new ScanPages();
		const adding = scan.add([new File(['a'], 'a.jpg'), new File(['b'], 'b.jpg')]);
		scan.clear();
		expect(await adding).toEqual({ refused: 0 });
		expect(scan.pages).toEqual([]);
		expect(scan.pending).toBe(0);
		await scan.add([new File(['c'], 'c.jpg')]);
		expect(scan.pages).toHaveLength(1);
		vi.unstubAllGlobals();
	});
});

describe('scan modes', () => {
	it('offers no mode without AI', () => {
		expect(availableModes({ text: null, image: null })).toEqual([]);
		expect(defaultMode({ text: null, image: null })).toBeNull();
	});

	it('offers only text with only a text model', () => {
		expect(availableModes({ text, image: null })).toEqual(['text']);
		expect(defaultMode({ text, image: null })).toBe('text');
	});

	it('lets the image model serve text mode too', () => {
		expect(availableModes({ text: null, image })).toEqual(['photo', 'text']);
		expect(modelFor({ text: null, image }, 'text')).toBe(image);
		expect(modelFor({ text, image }, 'text')).toBe(text);
	});

	it('defaults to photo and then to the last choice still served', () => {
		expect(defaultMode({ text, image })).toBe('photo');
		rememberMode('text');
		expect(defaultMode({ text, image })).toBe('text');
		rememberMode('photo');
		expect(defaultMode({ text, image: null })).toBe('text');
	});
});
