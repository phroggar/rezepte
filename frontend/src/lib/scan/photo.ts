/**
 * A scanned page's photo, made ready for OCR and upload: turned upright by
 * its EXIF orientation and scaled to at most 1600 px on the long edge, as a
 * JPEG of quality 0.85.
 */

const LONG_EDGE = 1600;
const QUALITY = 0.85;
/** The gallery's own cap, `image.MaxUploadBytes` in the service. */
const GALLERY_MAX_BYTES = 10 * 1024 * 1024;
const GALLERY_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** unreadable: the browser cannot decode the file; too-large: it cannot scale it down. */
export class PhotoError extends Error {
	constructor(readonly reason: 'unreadable' | 'too-large') {
		super(`photo ${reason}`);
		this.name = 'PhotoError';
	}
}

export async function prepare(
	file: File
): Promise<{ upload: Blob; width: number; height: number }> {
	let bitmap: ImageBitmap;
	try {
		bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
	} catch {
		throw new PhotoError('unreadable');
	}
	try {
		const scale = Math.min(1, LONG_EDGE / Math.max(bitmap.width, bitmap.height));
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const upload = await encode(bitmap, width, height);
		return { upload, width, height };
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
	if (GALLERY_TYPES.includes(file.type) && file.size <= GALLERY_MAX_BYTES) return file;
	const name = file.name.replace(/\.[^.]*$/, '') + '.jpg';
	return new File([prepared], name, { type: 'image/jpeg' });
}
