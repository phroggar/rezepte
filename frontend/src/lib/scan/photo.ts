/**
 * A scanned page's photo, made ready for OCR and upload: turned upright by
 * its EXIF orientation and scaled to at most 1600 px on the long edge, as a
 * JPEG of quality 0.85.
 */

import { ACCEPTED_IMAGE_TYPES, MAX_IMAGE_BYTES } from '#lib/api/recipes.js';

const LONG_EDGE = 1600;
const QUALITY = 0.85;

/** unreadable: the browser cannot decode the file; too-large: it cannot scale it down. */
export class PhotoError extends Error {
	constructor(readonly reason: 'unreadable' | 'too-large') {
		super(`photo ${reason}`);
		this.name = 'PhotoError';
	}
}

/** iOS's canvas limit; a photo past it (48 MP) is big, not broken. */
const BIG_PIXELS = 16 * 1024 * 1024;

/** Why a photo could not be decoded: a big one is too large, anything else unreadable. */
export function decodeFailure(
	size: { width: number; height: number } | null,
	bytes: number
): PhotoError['reason'] {
	const big = size ? size.width * size.height > BIG_PIXELS : bytes > MAX_IMAGE_BYTES;
	return big ? 'too-large' : 'unreadable';
}

/** A page's size in pixels and its width over its height, read once. */
export type PageSize = { width: number; height: number; ratio: number };

/** The photo's upright size, the one way it is read. */
async function probe(photo: Blob): Promise<{ width: number; height: number } | null> {
	const url = URL.createObjectURL(photo);
	try {
		const img = new Image();
		img.src = url;
		// The load event, not decode(): a 48 MP photo's header is enough, and
		// iOS fails to decode one whole.
		await new Promise((resolve, reject) => {
			img.onload = resolve;
			img.onerror = reject;
		});
		return img.naturalWidth ? { width: img.naturalWidth, height: img.naturalHeight } : null;
	} catch {
		return null;
	} finally {
		URL.revokeObjectURL(url);
	}
}

/** The size of a photo read back from a job; a 3:4 page if unreadable. */
export async function shape(photo: Blob): Promise<PageSize> {
	const size = (await probe(photo)) ?? { width: 3, height: 4 };
	return { ...size, ratio: size.width / size.height };
}

export async function prepare(file: File): Promise<{ upload: Blob } & PageSize> {
	// Decoding a 48 MP photo at full size fails on iOS: decode it straight
	// at the size the upload keeps.
	const size = await probe(file);
	const options: ImageBitmapOptions = { imageOrientation: 'from-image' };
	if (size) {
		const scale = Math.min(1, LONG_EDGE / Math.max(size.width, size.height));
		if (scale < 1) {
			options.resizeWidth = Math.max(1, Math.round(size.width * scale));
			options.resizeHeight = Math.max(1, Math.round(size.height * scale));
			options.resizeQuality = 'high';
		}
	}
	let bitmap: ImageBitmap;
	try {
		bitmap = await createImageBitmap(file, options);
	} catch {
		throw new PhotoError(decodeFailure(size, file.size));
	}
	try {
		// The probe may have failed (a format only createImageBitmap reads): scale here then.
		const scale = Math.min(1, LONG_EDGE / Math.max(bitmap.width, bitmap.height));
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const upload = await encode(bitmap, width, height);
		return { upload, width, height, ratio: width / height };
	} catch {
		// A canvas over the device's limits (a 48 MP photo on iOS) fails here.
		throw new PhotoError('too-large');
	} finally {
		bitmap.close();
	}
}

async function encode(bitmap: ImageBitmap, width: number, height: number): Promise<Blob> {
	if (typeof OffscreenCanvas !== 'undefined') {
		const canvas = new OffscreenCanvas(width, height);
		draw(canvas.getContext('2d'), bitmap, width, height);
		return canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY });
	}
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	draw(canvas.getContext('2d'), bitmap, width, height);
	const blob = await new Promise<Blob | null>((resolve) =>
		canvas.toBlob(resolve, 'image/jpeg', QUALITY)
	);
	// Release the canvas memory at once; Safari holds it until collection.
	canvas.width = canvas.height = 0;
	if (!blob) throw new Error('canvas gave no blob');
	return blob;
}

function draw(
	ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null,
	bitmap: ImageBitmap,
	width: number,
	height: number
) {
	if (!ctx) throw new Error('no 2d context');
	ctx.imageSmoothingQuality = 'high';
	ctx.drawImage(bitmap, 0, 0, width, height);
}

/**
 * What the recipe's gallery keeps of a scanned page: the original when the
 * gallery takes it as it is, otherwise the prepared JPEG, so the page is
 * never lost.
 */
export function galleryFile(file: File, prepared: Blob): File {
	if (ACCEPTED_IMAGE_TYPES.includes(file.type) && file.size <= MAX_IMAGE_BYTES) return file;
	const name = file.name.replace(/\.[^.]*$/, '') + '.jpg';
	return new File([prepared], name, { type: 'image/jpeg' });
}
