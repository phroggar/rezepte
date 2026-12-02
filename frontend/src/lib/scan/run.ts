import type { RecipeInput } from '#lib/api/recipes.js';
import type { ScanFailure } from '#lib/api/scan.js';
import type { ScanMode } from './pages.svelte.js';

/** A model that is only slow, busy or still loading: worth another try, whatever was recognized. */
export const worthRetry = (reason: ScanFailure): boolean =>
	reason === 'timeout' || reason === 'unreachable' || reason === 'busy';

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
export type ReadWord = { text: string; confidence: number; x0: number; x1: number };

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
