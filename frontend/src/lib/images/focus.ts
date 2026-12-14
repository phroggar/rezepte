import type { Attachment } from 'svelte/attachments';

/** A point of the upright photo, as fractions: 0 is the left or top edge, 1 the right or bottom. */
export type ImageFocus = { x: number; y: number };

/** A part of the photo, as fractions of its width and height. */
export type Rect = { x: number; y: number; w: number; h: number };

export const CENTER: ImageFocus = { x: 0.5, y: 0.5 };

/** Whether `focus` is the default, give or take a rounding step. */
export function isCentered(focus: ImageFocus): boolean {
	return Math.abs(focus.x - 0.5) < 0.005 && Math.abs(focus.y - 0.5) < 0.005;
}

/** Whether two points are the same one, apart from float noise. */
export function sameFocus(a: ImageFocus, b: ImageFocus): boolean {
	return Math.abs(a.x - b.x) < 0.0005 && Math.abs(a.y - b.y) < 0.0005;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** A card's photo tile lies no flatter than 8:7, or it read as small beside the tall ones. */
export const TILE_MAX = 8 / 7;

/** The shape of a recipe card's photo tile for a photo of `imageRatio`: its own, between 4:5 and 8:7. */
export const tileRatio = (imageRatio: number) => Math.min(Math.max(imageRatio, 4 / 5), TILE_MAX);

/** How far a card zooms its photo at most to lift the dish above the title (`liftPhoto`). */
export const MAX_LIFT_ZOOM = 1.5;

/**
 * The `object-position` that puts `focus` at the center of a `boxRatio` box as
 * far as the edges allow. A photo is cut on one axis only; there the visible
 * fraction `v` leaves `1 - v` to slide over.
 */
export function focusPosition(
	focus: ImageFocus | null | undefined,
	imageRatio: number,
	boxRatio: number
): string {
	if (!focus) return '50% 50%';
	if (imageRatio > boxRatio) {
		const v = boxRatio / imageRatio;
		return `${clamp((focus.x - v / 2) / (1 - v)) * 100}% 50%`;
	}
	if (imageRatio < boxRatio) {
		const v = imageRatio / boxRatio;
		return `50% ${clamp((focus.y - v / 2) / (1 - v)) * 100}%`;
	}
	return '50% 50%';
}

/** What a `boxRatio` box shows of the photo around `focus`. */
export function cropRect(focus: ImageFocus, imageRatio: number, boxRatio: number): Rect {
	if (imageRatio > boxRatio) {
		const w = boxRatio / imageRatio;
		return { x: Math.min(1 - w, Math.max(0, focus.x - w / 2)), y: 0, w, h: 1 };
	}
	const h = imageRatio / boxRatio;
	return { x: 0, y: Math.min(1 - h, Math.max(0, focus.y - h / 2)), w: 1, h };
}

/** The part of the photo every one of `ratios` shows. */
export function alwaysVisible(focus: ImageFocus, imageRatio: number, ratios: number[]): Rect {
	const rects = ratios.map((r) => cropRect(focus, imageRatio, r));
	const x = Math.max(...rects.map((r) => r.x));
	const y = Math.max(...rects.map((r) => r.y));
	const x1 = Math.min(...rects.map((r) => r.x + r.w));
	const y1 = Math.min(...rects.map((r) => r.y + r.h));
	return { x, y, w: Math.max(0, x1 - x), h: Math.max(0, y1 - y) };
}

/**
 * Keeps an `<img class="object-cover">` on its photo's focus in whatever box
 * it gets, measuring the box as it resizes. Leaves the image centered
 * without the photo's size.
 */
export function objectFocus(
	get: () => { focus?: ImageFocus | null; width?: number | null; height?: number | null }
): Attachment<HTMLImageElement> {
	return (img) => {
		const { focus, width, height } = get();
		if (!width || !height) {
			img.style.objectPosition = '';
			return;
		}
		const place = () => {
			if (!img.clientWidth || !img.clientHeight) return;
			img.style.objectPosition = focusPosition(
				focus,
				width / height,
				img.clientWidth / img.clientHeight
			);
		};
		place();
		const observer = new ResizeObserver(place);
		observer.observe(img);
		return () => observer.disconnect();
	};
}

/**
 * Where an `object-cover` photo of `imageRatio` in a `w`×`h` box goes so its
 * focus sits `top` px from the box's top: zoomed by the least that gets it
 * there and by `max` at most, then held to the box's edges. Returns the
 * `object-position` and the `transform` (with its origin) to set.
 */
export function liftPhoto(
	focus: ImageFocus,
	imageRatio: number,
	w: number,
	h: number,
	top: number,
	max: number
): { position: string; transform: string; origin: string; rect: Rect } {
	const [pw, ph] = imageRatio > w / h ? [h * imageRatio, h] : [w, w / imageRatio];
	const fit = (v: number, size: number, box: number) => Math.min(0, Math.max(box - size, v));
	const scale = Math.min(max, Math.max(1, (h - top) / (Math.max(0.01, 1 - focus.y) * ph)));
	const x = fit(w / 2 - focus.x * pw * scale, pw * scale, w);
	const y = fit(top - focus.y * ph * scale, ph * scale, h);
	// The part of the photo the box shows, as fractions of the photo.
	const rect = {
		x: -x / (pw * scale),
		y: -y / (ph * scale),
		w: w / (pw * scale),
		h: h / (ph * scale)
	};
	if (scale === 1) return { position: `${x}px ${y}px`, transform: '', origin: '', rect };
	// object-fit clips the photo to the box before the transform scales the
	// box, so the origin must stay inside the box or the scaled box leaves a
	// strip uncovered: the unscaled offset that keeps it there is the one
	// nearest x / scale.
	const x0 = Math.min(0, Math.max(x / scale, w - pw));
	const y0 = Math.min(0, Math.max(y / scale, h - ph));
	return {
		position: `${x0}px ${y0}px`,
		transform: `scale(${scale})`,
		origin: `${(x - scale * x0) / (1 - scale)}px ${(y - scale * y0) / (1 - scale)}px`,
		rect
	};
}
