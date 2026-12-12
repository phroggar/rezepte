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

const { m } = await import('#lib/paraglide/messages.js');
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
		await adding;
		expect(scan.error).toBeNull();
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

	// The service names the image model for text when no text model is set.
	it("takes each mode's model as the service names it", () => {
		expect(availableModes({ text: image, image })).toEqual(['photo', 'text']);
		expect(modelFor({ text: image, image }, 'text')).toBe(image);
		expect(modelFor({ text, image }, 'text')).toBe(text);
		expect(modelFor({ text, image }, 'photo')).toBe(image);
	});

	it('leaves out the files past the page limit', async () => {
		vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL: () => {} });
		const scan = new ScanPages();
		const files = Array.from({ length: 6 }, (_, n) => new File([String(n)], `${n}.jpg`));
		await scan.add(files);
		expect(scan.error).toBe(m.scan_too_many({ count: 4 }));
		expect(scan.pages).toHaveLength(4);
		vi.unstubAllGlobals();
	});

	it('defaults to photo and then to the last choice still served', () => {
		expect(defaultMode({ text, image })).toBe('photo');
		rememberMode('text');
		expect(defaultMode({ text, image })).toBe('text');
		rememberMode('photo');
		expect(defaultMode({ text, image: null })).toBe('text');
	});
});
