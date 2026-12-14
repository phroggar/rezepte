import { describe, expect, it } from 'vitest';
import { focusPosition, isCentered, liftPhoto, MAX_LIFT_ZOOM, tileRatio } from './focus';

/** The two percentages of an `object-position`. */
const parts = (pos: string) => pos.split(' ').map((p) => parseFloat(p));

describe('focusPosition', () => {
	it('puts a portrait point at the center of a wider box', () => {
		const [x, y] = parts(focusPosition({ x: 0.5, y: 0.66 }, 0.75, 4 / 3));
		expect(x).toBe(50);
		// Visible 0.5625: (0.66 - 0.28125) / 0.4375 = 0.8657.
		expect(y).toBeCloseTo(86.6, 1);
	});

	it('stops at the edge', () => {
		expect(focusPosition({ x: 0.5, y: 0.95 }, 0.75, 4 / 3)).toBe('50% 100%');
		expect(focusPosition({ x: 0.36, y: 0.5 }, 1.339, 1)).toBe('0% 50%');
	});

	it('centers a centered point, an uncropped box and a missing focus', () => {
		expect(focusPosition({ x: 0.5, y: 0.5 }, 0.75, 4 / 3)).toBe('50% 50%');
		expect(focusPosition({ x: 0.2, y: 0.9 }, 1.5, 1.5)).toBe('50% 50%');
		expect(focusPosition(null, 0.75, 4 / 3)).toBe('50% 50%');
		expect(focusPosition(undefined, 0.75, 4 / 3)).toBe('50% 50%');
	});
});

describe('tileRatio', () => {
	it('gives the tile no flatter shape than 8:7', () => {
		expect(tileRatio(16 / 9)).toBe(8 / 7);
		expect(tileRatio(0.5)).toBe(0.8);
	});
});

describe('isCentered', () => {
	it('takes a rounding step as the center, a percent off as not', () => {
		expect(isCentered({ x: 0.5, y: 0.504 })).toBe(true);
		expect(isCentered({ x: 0.5, y: 0.51 })).toBe(false);
		expect(isCentered({ x: 0.49, y: 0.5 })).toBe(false);
	});
});

describe('liftPhoto', () => {
	// The zoomed box must still cover the card: object-fit clips the photo to
	// the box before the transform scales it, so an origin outside the box
	// left an uncovered strip.
	it('keeps the zoomed photo over the whole box', () => {
		for (const ratio of [0.56, 0.8, 1, 1.33, 1.78])
			for (const x of [0, 0.3, 0.5, 1])
				for (const y of [0, 0.3, 0.5, 0.7, 1])
					for (const [w, h] of [
						[170, 170],
						[170, 213],
						[170, 150],
						[420, 368]
					])
						for (const top of [h / 2, h / 3, h / 5]) {
							const { transform, origin, rect } = liftPhoto(
								{ x, y },
								ratio,
								w,
								h,
								top,
								MAX_LIFT_ZOOM
							);
							// What the box shows lies within the photo.
							expect(rect.x).toBeGreaterThanOrEqual(-1e-9);
							expect(rect.y).toBeGreaterThanOrEqual(-1e-9);
							expect(rect.x + rect.w).toBeLessThanOrEqual(1 + 1e-9);
							expect(rect.y + rect.h).toBeLessThanOrEqual(1 + 1e-9);
							if (!transform) continue;
							const scale = parseFloat(transform.slice('scale('.length));
							const [ox, oy] = origin.split(' ').map(parseFloat);
							expect(scale).toBeLessThanOrEqual(MAX_LIFT_ZOOM);
							expect(ox).toBeGreaterThanOrEqual(-0.01);
							expect(ox).toBeLessThanOrEqual(w + 0.01);
							expect(oy).toBeGreaterThanOrEqual(-0.01);
							expect(oy).toBeLessThanOrEqual(h + 0.01);
						}
	});

	it('does not zoom when the focus stays in the middle', () => {
		expect(liftPhoto({ x: 0.5, y: 0.5 }, 4 / 3, 170, 170, 85, 1.3).transform).toBe('');
		expect(liftPhoto({ x: 0.5, y: 0.8 }, 1, 170, 170, 85, 1).transform).toBe('');
	});
});
