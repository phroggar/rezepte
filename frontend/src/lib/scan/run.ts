import type { RecipeInput } from '#lib/api/recipes.js';
import type { ScanFailure } from '#lib/api/scan.js';
import type { ScanMode } from '#lib/api/scan.js';

/** A model that is only slow, busy, still loading, broke off or sent nothing, or Rezepte's own fault: worth another try, whatever was recognized. */
export const worthRetry = (reason: ScanFailure): boolean =>
	['timeout', 'unreachable', 'busy', 'cut', 'empty', 'internal'].includes(reason);

/**
 * Where a failed scan goes on. With text recognized on the device the text
 * side takes it, except for a model that is only slow, busy or still loading,
 * which is worth another try. Without text, photo mode can only try again,
 * and text mode has nothing to send.
 */
export function afterFailure(
	reason: ScanFailure,
	recognized: string,
	mode: ScanMode
): 'text-side' | 'retry' | 'no-text' {
	if (worthRetry(reason)) return 'retry';
	if (recognized.trim()) return 'text-side';
	return mode === 'photo' ? 'retry' : 'no-text';
}

/** A word as text recognition reads it: its confidence and its left and right edge. */
type ReadWord = { text: string; confidence: number; x0: number; x1: number };

/**
 * The words of a recognized line worth showing while the page is read, or
 * none: noise from a plate or a table reads as stray signs, and a page's
 * edge or spine puts a sign or two far before a line. What stands before
 * the line's first gap wider than twice its usual one goes (at most two
 * words), then every word under 60 confidence; what is left needs at least
 * 3 letters and letters for half its signs. Only the display filters: the
 * AI gets every word.
 */
export function plausibleWords<W extends ReadWord>(words: W[]): W[] {
	const gaps = words.slice(1).map((word, n) => word.x0 - words[n].x1);
	const usual = Math.max(
		1,
		[...gaps].sort((a, b) => a - b)[Math.floor((gaps.length - 1) / 2)] ?? 0
	);
	const cut = gaps.findIndex((gap) => gap > 2 * usual);
	const kept = words
		.slice(cut >= 0 && cut < 2 && gaps.length > 1 ? cut + 1 : 0)
		.filter((word) => word.confidence >= 60);
	const text = lineText(kept);
	const letters = text.match(/\p{L}/gu)?.length ?? 0;
	return letters >= 3 && letters * 2 >= text.replace(/\s/g, '').length ? kept : [];
}

/** A recognized word with its box, in the page's pixels. */
type BoxWord = ReadWord & { y0: number; y1: number };

/** How near a page's edge, as a share of its size, a word counts as cut off. */
const EDGE = 0.02;

/**
 * Whether part of the page could not be read, from text recognition alone,
 * never from the AI: a word of a line worth showing (`plausibleWords`)
 * touching an edge of `bounds` (the page or its region) that lies on the
 * page's edge, so the text runs on past the photo; a region's edge inside
 * the page is where the member drew it, tight around the text, and cuts
 * nothing off. Or two or more lines in a row that read as nothing
 * between lines that read well, a smudge. A page where under 60 % of the
 * lines read well (handwriting, a photo of a dish) is the AI's to read and
 * says nothing. Calibrated on the eval pages: the cut-off page's last line
 * sits at 1.1 % of the edge, every whole page at 5.9 % or more.
 */
export function unreadablePage(
	lines: BoxWord[][],
	bounds: { left: number; top: number; width: number; height: number },
	page: { width: number; height: number }
): boolean {
	const good = lines.map((line) => plausibleWords(line).length > 0);
	const { left, top, width, height } = bounds;
	// Each edge of bounds counts only where it lies on the page's.
	const near = (gap: number, size: number) => gap <= EDGE * size;
	const atEdge = (w: BoxWord) =>
		(near(left, page.width) && near(w.x0 - left, width)) ||
		(near(page.width - left - width, page.width) && near(left + width - w.x1, width)) ||
		(near(top, page.height) && near(w.y0 - top, height)) ||
		(near(page.height - top - height, page.height) && near(top + height - w.y1, height));
	const letters = (text: string) => text.match(/\p{L}/gu)?.length ?? 0;
	if (
		lines.some(
			(line, n) =>
				good[n] && line.some((w) => w.confidence >= 60 && letters(w.text) >= 3 && atEdge(w))
		)
	)
		return true;
	if (good.filter(Boolean).length < 0.6 * lines.length) return false;
	let run = 0;
	for (let n = good.indexOf(true) + 1; n < good.lastIndexOf(true); n++) {
		run = good[n] ? 0 : run + 1;
		if (run >= 2) return true;
	}
	return false;
}

/** The words of a line as one line of text, a colon kept at its word. */
export const lineText = (words: { text: string }[]): string =>
	words
		.map((word) => word.text)
		.join(' ')
		.replace(/\s+:/g, ':');

/** The part of the recipe the model is writing now. */
export type WritingPart = 'none' | 'title' | 'ingredients' | 'steps';

/**
 * What the model is writing, from the service's preview of its answer: the
 * last part that has anything in it. The service parses; this only looks.
 */
export function writingPart(recipe: RecipeInput | undefined): WritingPart {
	if (!recipe) return 'none';
	if (recipe.steps.length) return 'steps';
	if (recipe.ingredientGroups.some((group) => group.ingredients.length || group.name))
		return 'ingredients';
	return recipe.title ? 'title' : 'none';
}

/**
 * Seconds of a silent model after which the scan says it takes longer than
 * usual: a local model often needs minutes for its first line, a cloud model
 * seconds. Past it the scan says it runs on without the member watching.
 */
export const lateAfter = (local: boolean): number => (local ? 300 : 30);
