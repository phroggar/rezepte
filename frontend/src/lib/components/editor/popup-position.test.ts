import { describe, expect, it } from 'vitest';
import { cardPlacement, pickerPlacement, pickerSide, type Area } from './popup-position';

/** A 400×800 window with a 60px bar pinned at the top. */
const area: Area = { width: 400, height: 800, top: 60, bottom: 800 };
const at = (top: number, left = 20) => ({ left, top, bottom: top + 20 });

describe('pickerSide', () => {
	it('opens below while the tallest list fits there, and towards the larger room otherwise', () => {
		expect(pickerSide(at(100), area)).toBe('below');
		expect(pickerSide(at(600), area)).toBe('above');
		// Too little room either way: below, where there is more of it.
		expect(pickerSide(at(200), { ...area, bottom: 400 })).toBe('below');
	});
});

describe('pickerPlacement', () => {
	it('pins the edge facing the caret and scrolls within the room on that side', () => {
		expect(pickerPlacement(at(100), area, 'below', 288)).toEqual({
			left: 20,
			top: 124,
			bottom: null,
			maxHeight: 800 - 120 - 12
		});
		expect(pickerPlacement(at(600), area, 'above', 288)).toEqual({
			left: 20,
			top: null,
			bottom: 800 - 600 + 4,
			maxHeight: 600 - 60 - 12
		});
	});

	it('keeps the popup inside the window and below the pinned bar', () => {
		const placed = pickerPlacement(at(30, 300), area, 'below', 288);
		expect(placed.left).toBe(400 - 288 - 8);
		expect(placed.top).toBe(68);
	});
});

describe('cardPlacement', () => {
	it('goes under the word where it fits, over it where only that fits', () => {
		expect(cardPlacement(at(100), area, 256, 150)).toEqual({
			left: 20,
			top: 124,
			bottom: null,
			maxHeight: null
		});
		expect(cardPlacement(at(700), area, 256, 150)).toEqual({
			left: 20,
			top: null,
			bottom: 104,
			maxHeight: null
		});
	});

	it('scrolls on the roomier side when it fits on neither', () => {
		expect(cardPlacement(at(300), area, 256, 600)).toEqual({
			left: 20,
			top: 324,
			bottom: null,
			maxHeight: 800 - 320 - 12
		});
	});
});
