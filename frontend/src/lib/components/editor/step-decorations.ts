import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { StepTime } from '#lib/api/recipes.js';
import type { FormRef } from '#lib/recipe/form.js';
import { firstWordMatch, laterWordMatches } from '#lib/recipe/references.js';
import { isResolved, type PickerEntry } from '#lib/recipe/step-references.js';
import { excessStart } from '#lib/validation/check.js';
import { rules } from '#lib/validation/fields.js';

/** A marked word and the class it is drawn in. */
export type Mark = { word: string; cls: string };

/**
 * Each marked word and the class it is drawn in, the first claim on a word
 * winning: links (confirmed, or broken where their ingredient is gone), then
 * proposals, then stored and proposed times.
 */
export function stepMarks(
	links: FormRef[],
	entries: PickerEntry[],
	proposed: string[],
	times: StepTime[],
	pendingTimes: StepTime[]
): Mark[] {
	const marked = links.map((ref) => ({
		word: ref.word,
		cls: isResolved(ref, entries) ? 'ref-confirmed' : 'ref-broken'
	}));
	const add = (word: string, cls: string) => {
		if (!marked.some((entry) => entry.word === word)) marked.push({ word, cls });
	};
	for (const word of proposed) add(word, 'ref-suggestion');
	for (const time of times) add(time.phrase, 'time-link');
	for (const time of pendingTimes) add(time.phrase, 'time-proposal');
	return marked;
}

/** What `decorate` draws besides the step's limit. */
export type Decorated = {
	marks: Mark[];
	/** The photo phrases; one may hold a linked word, so it is drawn on its own, around it. */
	photos: string[];
	/** The phrase the photo picker is open for, framed as a sheet's word is. */
	picking: string | null;
	/** The occurrence a phone's sheet is about, by the position where it ends. */
	active: number | null;
};

/**
 * Marks the referenced and the proposed words, the stored and proposed
 * times, the photo phrases, the phrase the photo picker is open for, and the
 * text past the step's limit.
 *
 * Decorations are ProseMirror's way of styling a document WITHOUT changing
 * it: nothing here writes into the doc, so opening a recipe leaves the
 * author's text byte for byte as they wrote it. Anything that inserted
 * markup instead would be saved back as literal text.
 *
 * Only the first occurrence of each word is marked, the same one
 * `segmentStep` annotates on the detail page, so the author sees exactly
 * where the quantity will appear.
 */
export function decorate(
	doc: ProseMirrorNode,
	{ marks, photos, picking, active }: Decorated
): DecorationSet {
	const lit = (end: number) => (end === active ? ' ref-active' : '');
	const seen: string[] = [];
	const decorations: Decoration[] = [];
	doc.descendants((node, pos) => {
		const text = node.text;
		if (!node.isText || text === undefined) return;
		const pick = picking === null ? null : firstWordMatch(text, picking);
		if (pick !== null && !seen.includes('picking')) {
			seen.push('picking');
			decorations.push(
				Decoration.inline(pos + pick.from, pos + pick.to, {
					class: 'ref-active',
					'data-photo-picking': ''
				})
			);
		}
		for (const phrase of photos) {
			const hit = firstWordMatch(text, phrase);
			if (hit === null || seen.includes(`photo:${phrase}`)) continue;
			seen.push(`photo:${phrase}`);
			decorations.push(Decoration.inline(pos + hit.from, pos + hit.to, { class: 'photo-link' }));
		}
		for (const { word, cls } of marks) {
			const hit = firstWordMatch(text, word);
			if (hit === null) continue;
			// A link's or proposal's later occurrences are drawn faintly:
			// known, but carrying no quantity of their own. Times are not.
			const repeats = cls.startsWith('ref-')
				? seen.includes(word)
					? [hit, ...laterWordMatches(text, word)]
					: laterWordMatches(text, word)
				: [];
			for (const later of repeats) {
				decorations.push(
					Decoration.inline(pos + later.from, pos + later.to, {
						class: `ref-repeat${lit(pos + later.to)}`,
						'data-repeat-word': word
					})
				);
			}
			if (seen.includes(word)) continue;
			seen.push(word);
			decorations.push(
				Decoration.inline(pos + hit.from, pos + hit.to, {
					class: `${cls}${lit(pos + hit.to)}`,
					'data-ref-word': word
				})
			);
		}
	});
	decorations.push(...excess(doc));
	return DecorationSet.create(doc, decorations);
}

/**
 * The text past the step's limit, marked as `Textarea` marks it: from the
 * first character over, as `excessStart` counts the text sent, to the end.
 * One paragraph is one line of the text (`stepText`).
 */
export function excess(doc: ProseMirrorNode): Decoration[] {
	const text = doc.textBetween(0, doc.content.size, '\n');
	const cut = excessStart(text, rules.recipe.stepText);
	if (cut === null) return [];
	// Code points to the UTF-16 offsets positions count in.
	const from = [...text].slice(0, cut).join('').length;
	const marks: Decoration[] = [];
	let offset = 0;
	doc.forEach((paragraph, pos) => {
		const length = paragraph.textContent.length;
		if (offset + length > from) {
			marks.push(
				Decoration.inline(pos + 1 + Math.max(0, from - offset), pos + 1 + length, {
					class: 'limit-excess'
				})
			);
		}
		offset += length + 1;
	});
	return marks;
}
