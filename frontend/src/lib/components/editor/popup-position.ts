import { coveredTop } from '#lib/components/ui/BottomSheet.svelte';

/**
 * Where the step editor's popups sit: the ingredient picker and the card at a
 * marked word, both `position: fixed` against the caret or the word, and the
 * "Mark as time" popover, which Bits UI places with the same gap and margin.
 */

/** Gap between the caret and the popup, and between the popup and the window. */
export const POPUP_GAP = 4;
export const POPUP_MARGIN = 8;

/**
 * The picker's own size, which has to be known before it exists: the side it
 * opens on is decided when it opens, and measuring an element that has not
 * been rendered yet is not possible. Keep these two in step with the `w-72`
 * and `max-h-64` on `IngredientPicker`.
 *
 * The manual picker's query field sits on top of that list, so its box is a
 * row taller than this. The side is still decided from the list alone: the
 * number only has to be close enough to keep the popup from opening into
 * the smaller half of the screen, and one that changed with the mode would
 * make the same caret open the popup on different sides.
 */
export const PICKER_WIDTH = 288;
export const PICKER_MAX_HEIGHT = 256;

/**
 * The card at a marked word, sized the same way and for the same reason:
 * keep this in step with its `w-64` in `StepRefCard`.
 */
export const CARD_WIDTH = 256;

/** The part of the window a popup may use, as `visibleArea` measures it. */
export type Area = { width: number; height: number; top: number; bottom: number };

/** What placing reads of the caret's or the word's rectangle. */
export type Rect = Pick<DOMRect, 'left' | 'top' | 'bottom'>;

/**
 * Where a popup sits. One of `top` and `bottom` is set, never both. Opening
 * upwards pins the popup's BOTTOM edge to the caret, so a shrinking list
 * changes the box's height and nothing else - pinning the top would move the
 * whole popup on every keystroke.
 */
export type Placement<Max = number> = {
	left: number;
	top: number | null;
	bottom: number | null;
	/** The room on the chosen side, which the popup scrolls within. */
	maxHeight: Max;
};

/**
 * The part of the window a popup may use, in the coordinates of
 * `position: fixed`: the client area without its scrollbars (`innerWidth`
 * counts a classic scrollbar, and a card clamped against it slid under
 * it), from below the pinned bars at the top down to the on-screen
 * keyboard, which shrinks only the visual viewport.
 */
export function visibleArea(): Area {
	const width = document.documentElement.clientWidth;
	const height = document.documentElement.clientHeight;
	const viewport = window.visualViewport;
	return {
		width,
		height,
		top: Math.max(coveredTop(), viewport?.offsetTop ?? 0),
		bottom: viewport ? Math.min(height, viewport.offsetTop + viewport.height) : height
	};
}

/**
 * A popup's width as drawn, or before its first draw the design width in
 * the reader's text size: the widths are `rem`, so a larger default font
 * widens the popup, and a 256px guess put a 384px card past the edge.
 */
export function drawnWidth(box: HTMLElement | null, designed: number): number {
	if (box) return box.offsetWidth;
	return (designed * parseFloat(getComputedStyle(document.documentElement).fontSize)) / 16;
}

/**
 * Runs `fn` whenever the page moves under a popup: a scroll anywhere, a
 * resize, and the visual viewport's own, which the on-screen keyboard
 * resizes and iOS pans while it is up. Returns the effect's cleanup.
 */
export function follow(fn: () => void) {
	const viewport = window.visualViewport;
	window.addEventListener('scroll', fn, true);
	window.addEventListener('resize', fn);
	viewport?.addEventListener('resize', fn);
	viewport?.addEventListener('scroll', fn);
	return () => {
		window.removeEventListener('scroll', fn, true);
		window.removeEventListener('resize', fn);
		viewport?.removeEventListener('resize', fn);
		viewport?.removeEventListener('scroll', fn);
	};
}

/** Runs `reveal` now, and once more when the on-screen keyboard has gone. */
export function revealSoon(reveal: () => void) {
	reveal();
	const viewport = window.visualViewport;
	if (!viewport) return;
	const again = () => {
		viewport.removeEventListener('resize', again);
		reveal();
	};
	viewport.addEventListener('resize', again);
	setTimeout(() => viewport.removeEventListener('resize', again), 1000);
}

/** The left edge that keeps a popup `width` wide inside the window. */
function clampLeft(left: number, area: Area, width: number): number {
	return Math.max(POPUP_MARGIN, Math.min(left, area.width - width - POPUP_MARGIN));
}

/**
 * The side the picker opens on, decided once when it opens: below the caret
 * unless there is not enough room there and more room above. It is chosen
 * against `PICKER_MAX_HEIGHT` rather than the list's height, so the answer
 * does not depend on how many rows the first query happens to match.
 */
export function pickerSide(caret: Rect, area: Area): 'above' | 'below' {
	const below = area.bottom - caret.bottom;
	const above = caret.top - area.top;
	const fits = below >= PICKER_MAX_HEIGHT + POPUP_GAP + POPUP_MARGIN;
	return fits || below >= above ? 'below' : 'above';
}

/**
 * Puts the picker at the caret, on the side `pickerSide` chose. Nothing
 * here measures the popup's height, which is what keeps it still: the maths
 * is the caret's rectangle and two constants, so narrowing the list cannot
 * move it.
 */
export function pickerPlacement(
	caret: Rect,
	area: Area,
	side: 'above' | 'below',
	width: number
): Placement {
	const left = clampLeft(caret.left, area, width);
	const room = (space: number) => Math.max(0, space - POPUP_GAP - POPUP_MARGIN);
	return side === 'above'
		? {
				left,
				top: null,
				bottom: area.height - caret.top + POPUP_GAP,
				maxHeight: room(caret.top - area.top)
			}
		: // Floored, for the moment a caret sits under the sticky bar and
			// the browser has not scrolled it into view yet: a popup with a
			// negative top would be a list nobody can see.
			{
				left,
				top: Math.max(area.top + POPUP_MARGIN, caret.bottom + POPUP_GAP),
				bottom: null,
				maxHeight: room(area.bottom - Math.max(area.top, caret.bottom))
			};
}

/**
 * Puts the desktop card under the word, or over it where the room below is
 * too small for its `height`. Where it fits on neither side it goes to the
 * roomier one and scrolls within `maxHeight`; otherwise `maxHeight` is null.
 */
export function cardPlacement(
	word: Rect,
	area: Area,
	width: number,
	height: number
): Placement<number | null> {
	const left = clampLeft(word.left, area, width);
	const below = area.bottom - word.bottom - POPUP_GAP - POPUP_MARGIN;
	const above = word.top - area.top - POPUP_GAP - POPUP_MARGIN;
	const fits = height <= below || height <= above;
	const down = height <= below || (!fits && below >= above);
	const maxHeight = fits ? null : Math.max(below, above);
	return down
		? { left, top: word.bottom + POPUP_GAP, bottom: null, maxHeight }
		: { left, top: null, bottom: area.height - word.top + POPUP_GAP, maxHeight };
}
