import type { ScanFailure } from '#lib/api/scan.js';
import { m } from '#lib/paraglide/messages.js';

/**
 * What each place says about one failure. A place without its entry says
 * its generic line: the scan screen "couldn't start", the import's banner
 * "didn't answer", the refine's card "couldn't start".
 */
type Copy = {
	/** A few words: a failed refine's capsule line and the owner's model card. */
	words?: () => string;
	/** The scan screen's title (a busy room's names whose job holds it: `ScanFailure`). */
	scan?: () => string;
	/** The scan screen's line under it, and one more for a local model. */
	hint?: () => string;
	localHint?: () => string;
	/** The import's banner when a scan hands the recognized text back. */
	fallback?: () => string;
	/** The refine's card: its title and the way on, for photos sent, one of them, to a local model. */
	refine?: (sent: {
		photo: boolean;
		one: boolean;
		local: boolean;
	}) => [title: string, text: string];
};

const unreachable: Copy = {
	words: m.refine_failed_unreachable,
	scan: m.ai_unreachable,
	localHint: m.scan_failed_local_hint,
	refine: ({ local }) => [
		m.ai_unreachable(),
		local ? m.refine_unreachable_local() : m.refine_unreachable_cloud()
	]
};

/** Every failure's copy, one row each, so the places that name one cannot drift. */
export const REASONS: Record<ScanFailure, Copy> = {
	'no-ai': { fallback: m.scan_fallback_no_ai },
	'bad-input': { fallback: m.scan_fallback_bad_input },
	// Fewer pages, or an area, can help; one page can only be framed. A note
	// alone has no pages to cut, so it gets the generic card.
	'too-large': {
		fallback: m.scan_fallback_bad_input,
		refine: ({ photo, one }) => [
			m.refine_start_title(),
			!photo
				? m.refine_start_text()
				: one
					? m.refine_start_too_large_one()
					: m.refine_start_too_large()
		]
	},
	busy: { words: m.refine_failed_busy, localHint: m.scan_busy_local },
	unreachable,
	// A reason this client does not know: unreachable in a few words and on
	// the scan screen, the generic card in a refine.
	unknown: { words: unreachable.words, scan: unreachable.scan },
	'connection-lost': {
		words: m.refine_failed_unreachable,
		refine: () => [m.ai_unreachable(), m.refine_connection_lost()]
	},
	timeout: {
		words: m.refine_failed_timeout,
		scan: m.ai_timeout,
		localHint: m.scan_failed_timeout_hint,
		refine: () => [m.ai_timeout(), m.refine_timeout_text()]
	},
	refused: {
		words: m.refine_failed_refused,
		scan: m.ai_refused,
		fallback: m.scan_fallback_refused,
		refine: () => [m.ai_refused(), m.validation_ai_refused_how()]
	},
	empty: { words: m.refine_failed_empty, scan: m.scan_failed_empty },
	// The recipe exists already: on the text side it is the note the AI did
	// not get, never "no recipe".
	'no-recipe-in-text': {
		words: m.refine_failed_no_recipe,
		scan: m.refine_no_recipe_title,
		fallback: m.scan_fallback_no_recipe,
		refine: ({ photo, one }) =>
			!photo
				? [m.refine_no_recipe_title_note(), m.refine_no_recipe_text()]
				: [
						m.refine_no_recipe_title(),
						one ? m.refine_no_recipe_photo_one() : m.refine_no_recipe_photo()
					]
	},
	// Broken off, never "no recipe": the same input is worth a second try.
	cut: {
		words: m.refine_failed_cut,
		scan: m.validation_ai_cut_why,
		refine: () => [m.validation_ai_cut_why(), m.validation_ai_cut_how()]
	},
	// A runaway repeats on a retry: a shorter request, or the owner.
	'too-long': {
		words: m.refine_failed_too_long,
		scan: m.refine_too_long_title,
		hint: m.scan_failed_too_long_hint,
		fallback: m.scan_fallback_too_long,
		refine: () => [m.refine_too_long_title(), m.refine_too_long_text()]
	},
	internal: {
		words: m.refine_failed_internal,
		scan: m.refine_internal_title,
		hint: m.scan_failed_internal_hint,
		refine: () => [m.refine_internal_title(), m.refine_internal_text()]
	},
	gone: { scan: m.scan_failed_gone, fallback: m.scan_fallback_gone }
};
