import { api, ApiError, redirectSignedOut } from './client';
import type { ErrorCode } from './limits.gen';
import type { Person, RecipeInput } from './recipes';
import type { AiHint } from './refine';

/** An ingredient line the parser was not sure about: group and row in `recipe`. */
/** `invented`: the AI's line holds a number the member's text does not. */
export type DraftReview = { group: number; ingredient: number; line: string; invented?: boolean };
export type DraftDuplicate = { id: string; slug: string; title: string; createdBy: Person };
export type RecipeDraft = {
	recipe: RecipeInput;
	review: DraftReview[];
	suggestedTags: string[];
	photo: { href: string } | null;
	duplicate: DraftDuplicate | null;
	truncated: boolean;
	/** The text broke off before its end, as an AI answer that stopped early does. */
	cut: boolean;
	/** What the AI noticed about its answer (`unreadable`, `estimated`); absent when nothing. */
	hints?: AiHint[];
};
const FAILURES = ['no_recipe', 'unreachable', 'no_recipe_in_text'] as const satisfies ErrorCode[];
export type DraftFailure = (typeof FAILURES)[number];

export function createDraft(
	source: { url: string } | { text: string },
	signal?: AbortSignal
): Promise<RecipeDraft> {
	return api<RecipeDraft>('/recipe-drafts', {
		method: 'POST',
		body: JSON.stringify(source),
		signal
	});
}

/** Whether text is laid out as a recipe already (headings, steps), as the import reads it. */
export async function checkRecipeText(text: string, signal?: AbortSignal): Promise<boolean> {
	const { structured } = await api<{ structured: boolean }>('/recipe-drafts/check', {
		method: 'POST',
		body: JSON.stringify({ text }),
		signal
	});
	return structured;
}

/** The import's own reason for a 422 by its code, or null for any other error. */
export function draftFailure(error: unknown): DraftFailure | null {
	if (!(error instanceof ApiError) || error.status !== 422) return null;
	const code = error.errors[0]?.code;
	return FAILURES.find((f) => f === code) ?? null;
}

/** Redeems a draft's photo link; the result goes into the editor's queue. */
export async function fetchDraftPhoto(href: string, signal?: AbortSignal): Promise<File> {
	const response = await fetch(href, { credentials: 'same-origin', signal });
	if (response.status === 401) void redirectSignedOut();
	if (!response.ok) throw new Error(`photo ${response.status}`);
	const blob = await response.blob();
	// The service only hands out JPEG, PNG and WebP.
	if (!blob.type.startsWith('image/')) throw new Error(`photo type ${blob.type}`);
	return new File([blob], `import.${blob.type.split('/')[1]}`, { type: blob.type });
}
