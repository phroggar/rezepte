import { describe, expect, it } from 'vitest';
import { decodeFailure, galleryFile } from './photo';

const MiB = 1024 * 1024;
const prepared = new Blob(['prepared'], { type: 'image/jpeg' });

function photo(name: string, type: string, size: number) {
	return new File([new Uint8Array(size)], name, { type });
}

describe('galleryFile', () => {
	it('keeps a 3 MiB JPEG', () => {
		const file = photo('page.jpeg', 'image/jpeg', 3 * MiB);
		expect(galleryFile(file, prepared)).toBe(file);
	});

	it('replaces a 12 MiB JPEG with the prepared one', async () => {
		const file = galleryFile(photo('page.jpeg', 'image/jpeg', 12 * MiB), prepared);
		expect(file.name).toBe('page.jpg');
		expect(file.type).toBe('image/jpeg');
		expect(await file.text()).toBe('prepared');
	});

	it('replaces a HEIC photo with the prepared JPEG', async () => {
		const file = galleryFile(photo('IMG_0042.HEIC', 'image/heic', MiB), prepared);
		expect(file.name).toBe('IMG_0042.jpg');
		expect(file.type).toBe('image/jpeg');
		expect(await file.text()).toBe('prepared');
	});
});

describe('decodeFailure', () => {
	it('calls a 48 MP photo too large', () => {
		expect(decodeFailure({ width: 8064, height: 6048 }, 4 * MiB)).toBe('too-large');
	});

	it('calls a 12 MP photo that fails unreadable', () => {
		expect(decodeFailure({ width: 4032, height: 3024 }, 4 * MiB)).toBe('unreadable');
	});

	it('judges by the file size when the size is unknown', () => {
		expect(decodeFailure(null, 30 * MiB)).toBe('too-large');
		expect(decodeFailure(null, MiB)).toBe('unreadable');
	});
});
