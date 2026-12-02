import { describe, expect, it } from 'vitest';
import { galleryFile } from './photo';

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
