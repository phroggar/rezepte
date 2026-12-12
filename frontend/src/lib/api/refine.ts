import { api } from './client';
import type { Ingredient, RecipeInput } from './recipes';
import { startFailure, type ScanFailure, type ScanMode } from './scan';

/** The recipe as a refine sends it: `create-recipe`'s body, but the title may be empty. */
export type RefineRecipe = RecipeInput;

/** The fields an answer changes; an absent one stays as it is. */
export type RefineFields = {
	title?: string;
	description?: string;
	servings?: number;
	prepMinutes?: number;
	cookMinutes?: number;
	sourceName?: string;
};

/**
 * One change to an ingredient row, indexing the sent recipe: the row a change
 * or delete names, the row an add goes after (-1: the group's start). An add
 * with `newGroup` goes into a group of that name created after `group` (-1:
 * before the first group).
 */
export type RefineIngredient = {
	op: 'add' | 'change' | 'delete';
	group: number;
	ingredient: number;
	newGroup?: string;
	value?: Ingredient;
	/** The line as the model wrote it, kept when `check` says it split unsure. */
	line?: string;
	check: boolean;
	/**
	 * On an add: the row of its group, by index, it names alike ("Mehl" and
	 * "Weizenmehl") and the answer deletes; the review offers the old row,
	 * the new line or both.
	 */
	related?: number;
};

/** One change to a step, indexing the sent recipe's steps (-1: an add before the first). */
type RefineStep = { op: 'add' | 'change' | 'delete'; step: number; text?: string };

/** A tag added or removed; `asked`, on a delete, says the note named the tag with the removals asked. */
type RefineTag = { op: 'add' | 'delete'; tag: string; asked?: boolean };

export type RefineAnswer = {
	fields: RefineFields;
	ingredients: RefineIngredient[];
	steps: RefineStep[];
	tags: RefineTag[];
	/** Lines of the answer that could not be read. */
	unreadable: number;
	/** What the AI noticed about its own answer; absent when nothing. */
	hints?: AiHint[];
	/** Photos sent without a note renamed this titled recipe to another dish, left out: they seem to show another recipe. */
	otherRecipe?: boolean;
	/** The member asked for the deletes (a note without pages, or pages imported into a near-empty recipe): a row's or step's starts taken. */
	removalsAsked?: boolean;
};

/** A note about an AI answer for the member to check: parts could not be read, amounts were estimated. */
export type AiHint = 'unreadable' | 'estimated';

/** A finished refine's final `refine` event: the recipe as sent and the changes, whose indices address it. */
/** `nothing`: the final answer holds no change, as the service decides; absent on a preview. */
export type RefineResult = { recipe: RefineRecipe; answer: RefineAnswer; nothing?: boolean };

/** A running refine's `refining` event: what its complete changes read as so far, and the words its answer wrote. */
export type RefinePreview = RefineResult & { words: number };

/**
 * What a refine sends: the recipe, and the note in text mode or the pages.
 * `pagesText` is the browser's text of the pages for text mode; the photos
 * go up in both modes, for a failed job to give them back.
 */
export type RefineStart = {
	recipe: RefineRecipe;
	/** The saved recipe, for the way back; absent for a new one. */
	recipeId?: string;
	mode: ScanMode;
	note?: string;
	pagesText?: string;
	/** Each page base64, with its region as `regionParam` spells it. */
	photos?: { data: string; region?: string }[];
	/** Text recognition left part of the pages unread: the answer's hints say so. */
	unreadable?: boolean;
};

/** Starts a background refine, followed as a scan job; a refusal is its reason (`startFailure`). */
export async function startRefine(
	input: RefineStart
): Promise<{ id: string } | { failure: ScanFailure }> {
	try {
		return await api<{ id: string }>('/recipe-drafts/refine', {
			method: 'POST',
			body: JSON.stringify(input)
		});
	} catch (error) {
		return startFailure(error);
	}
}
