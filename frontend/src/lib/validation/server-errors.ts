import { ApiError, type ErrorDetail } from '#lib/api/client.js';
import type { ErrorCode } from '#lib/api/limits.gen.js';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { check } from './check';
import { describe } from './messages';
import type { Problem, Rule } from './rule';

/**
 * How a code reads on a field: as one of the problem kinds the fields share
 * (`describe` words those, with the limit), or in words of its own.
 */
type Reading =
	| Pick<Problem, 'kind' | 'exclusive'>
	| { why: (e: ErrorDetail) => string; how: (e: ErrorDetail) => string }
	| { says: () => string };

/**
 * The general "This does not fit here", for a code that never reaches a
 * field: one no control of the app can be sent for something a person
 * did, or a refusal of the whole request, which its page words itself.
 * Each use in `readings` says which beside it; a code a field can be sent
 * never reads so.
 */
export const generic = { kind: 'pattern' } as const;

const n = (x = 0) => x.toLocaleString(getLocale());

/**
 * What a model's own failure says, for any request that waits on one. Apart
 * from `readings`, so that such a request can ask whether a refusal is one
 * of them.
 */
export const aiReadings = {
	ai_refused: {
		why: () => m.validation_ai_refused_why(),
		how: () => m.validation_ai_refused_how()
	},
	ai_timeout: {
		why: () => m.validation_ai_timeout_why(),
		how: () => m.validation_ai_timeout_how()
	},
	ai_cut: { why: () => m.validation_ai_cut_why(), how: () => m.validation_ai_cut_how() }
} satisfies Record<string, Reading>;

/**
 * What each of the server's codes says. The type makes the table complete:
 * a code added to the API fails `svelte-check` until it is given a reading
 * here, on purpose. A form may still say it better for its own field or
 * moment, asking `hasCode` or `refusedWith`. An array below its minimum
 * reads as missing: every minItems in the API is 1 (`limits.test.ts`
 * checks). No test can tell a reading that is wrong but not generic (a
 * hostname worded as an email address); that is for whoever adds the code.
 */
export const readings: Record<ErrorCode, Reading> = {
	// The refusal with no better name: a malformed body, a query value of the wrong type.
	invalid: generic,
	required: { kind: 'required' },
	blank: { kind: 'blank' },
	too_short: { kind: 'tooShort' },
	too_long: { kind: 'tooLong' },
	below_min: { kind: 'belowMin' },
	not_above_min: { kind: 'belowMin', exclusive: true },
	above_max: { kind: 'aboveMax' },
	too_few: { kind: 'required' },
	too_many: { kind: 'tooMany' },
	not_unique: { kind: 'notUnique' },
	// Every enum in the app is a select, a switch or a set of buttons.
	not_one_of: generic,
	not_email: { kind: 'format' },
	not_url: { why: () => m.validation_not_url_why(), how: () => m.validation_not_url_how() },
	// Days come from date pickers and the app's own date arithmetic.
	not_date: generic,
	not_number: { kind: 'notNumber' },
	// The app builds its own request bodies, with the schema's types
	wrong_type: generic,
	// and property names.
	unknown_field: generic,
	taken: { kind: 'taken' },
	wrong_password: {
		why: () => m.settings_password_current_wrong(),
		how: () => m.settings_password_current_wrong_how()
	},
	invalid_characters: {
		why: () => m.validation_invalid_characters_why(),
		how: () => m.validation_invalid_characters_how()
	},
	unreachable: {
		why: () => m.validation_unreachable_why(),
		how: () => m.validation_unreachable_how()
	},
	no_recipe: {
		why: () => m.validation_no_recipe_why(),
		how: () => m.validation_no_recipe_how()
	},
	no_recipe_in_text: {
		why: () => m.validation_no_recipe_in_text_why(),
		how: () => m.validation_no_recipe_in_text_how()
	},
	no_items: {
		why: () => m.list_import_no_items_why(),
		how: () => m.list_import_no_items_how()
	},
	line_too_long: {
		why: (e) => m.list_import_line_too_long_why({ line: e.line ?? 1 }),
		how: () => m.list_import_line_too_long_how()
	},
	image_too_small: {
		why: () => m.validation_image_too_small_why(),
		how: (e) => m.validation_image_too_small_how({ min: n(e.limit) })
	},
	image_too_large: {
		why: () => m.validation_image_too_large_why(),
		how: () => m.validation_image_too_large_how()
	},
	file_too_large: {
		why: () => m.validation_file_too_large_why(),
		how: (e) => m.validation_file_too_large_how({ max: n(Math.floor((e.limit ?? 0) / 2 ** 20)) })
	},
	unsupported_type: {
		why: () => m.validation_unsupported_type_why(),
		how: () => m.validation_unsupported_type_how()
	},
	unreadable_file: {
		why: () => m.validation_unreadable_file_why(),
		how: () => m.validation_unreadable_file_how()
	},
	// The codes of a refusal of the request as a whole. No field shows them:
	// the page that can meet one says it in its own words, asking
	// `refusedWith`, or handles it without a word (the redirect to sign in,
	// a list that reloads). The general words are never shown for them.
	unauthenticated: generic,
	forbidden: generic,
	not_found: generic,
	conflict: generic,
	gone: generic,
	request_too_large: {
		why: () => m.validation_request_too_large_why(),
		how: () => m.validation_request_too_large_how()
	},
	rate_limited: generic,
	not_allowed: { says: () => m.validation_not_allowed_why() },
	// The app sends a change only when something changed.
	nothing_to_change: generic,
	// Where the API takes one of several things, a form sends exactly one.
	needs_exactly_one: generic,
	// The app computes the weeks it asks for; the one dialog that can
	range_reversed: generic,
	// be refused a range (`ToListDialog`) says so in its own words.
	range_too_long: generic,
	stale_link: {
		why: () => m.editor_validation_step_links(),
		how: () => m.editor_validation_step_links_how()
	},
	unknown_photo: {
		why: () => m.validation_unknown_photo_why(),
		how: () => m.validation_unknown_photo_how()
	},
	order_mismatch: {
		why: () => m.validation_order_mismatch_why(),
		how: () => m.validation_order_mismatch_how()
	},
	bad_crop: {
		why: () => m.validation_bad_crop_why(),
		how: () => m.validation_bad_crop_how()
	},
	needs_tls: {
		why: () => m.validation_needs_tls_why(),
		how: () => m.validation_needs_tls_how()
	},
	// Refusals of the request as a whole too, each worded by its one page:
	// the sign-in, the user page, the share panel, the editor, the link pages.
	bad_credentials: generic,
	// An API token's refusals: the app signs in with a session.
	token_required: generic,
	session_only: generic,
	scope_missing: generic,
	role_required: generic,
	// The app is served from the origin it writes to.
	origin_not_allowed: generic,
	link_expired: generic,
	locked: generic,
	not_author: generic,
	// The app offers this only on other people's recipes.
	own_recipe: generic,
	sharing_off: generic,
	sharing_not_allowed: generic,
	already_shared: generic,
	already_added: generic,
	owner_protected: generic,
	cannot_delete_self: generic,
	// The app sends one's own address through its own operation.
	own_address: generic,
	no_pending_address: generic,
	mail_off: generic,
	// The scan's own failure screen words it.
	ai_off: generic,
	...aiReadings,
	needs_password: generic,
	env_locked: generic,
	// A setting of the server, shown where it matters instead of offered.
	public_url_missing: generic,
	session_ended: generic,
	// The app signs the active account out through its own operation.
	active_account: generic
};

/** Whether a refusal, or the problem made from it, carries the server's `code`. */
export const hasCode = (x: { code?: string } | null | undefined, code: ErrorCode): boolean =>
	x?.code === code;

/** The codes a refused upload answers with; each says in one sentence what to do. */
const uploadCodes: readonly ErrorCode[] = [
	'image_too_small',
	'image_too_large',
	'file_too_large',
	'request_too_large',
	'unsupported_type',
	'unreadable_file',
	'bad_crop'
];

/** What a refused upload says, by its code; null when the failure is no such refusal. */
export function uploadRefusal(e: ErrorDetail | undefined): string | null {
	return e && uploadCodes.some((code) => hasCode(e, code)) ? refusalSentence(e) : null;
}

/**
 * Where a server refusal points and what it says, by its code alone. The
 * path drops `body.` but keeps `query.`, matching the generated keys;
 * indices stay. A code this build does not know (a newer server) gives no
 * problem.
 */
export function parseServerError(e: ErrorDetail): { path: string; problem: Problem | null } {
	const path = e.location.replace(/^body\.?/, '');
	const reading = Object.hasOwn(readings, e.code) ? readings[e.code as ErrorCode] : null;
	if (!reading) return { path, problem: null };
	if ('says' in reading) {
		const why = reading.says();
		return { path, problem: { kind: 'app', severity: 'error', code: e.code, why, how: '' } };
	}
	if ('why' in reading) {
		const own = { why: reading.why(e), how: reading.how(e) };
		return { path, problem: { kind: 'app', severity: 'error', code: e.code, ...own } };
	}
	const problem: Problem = { ...reading, severity: 'error', code: e.code };
	if (e.limit !== undefined) problem.limit = e.limit;
	return { path, problem };
}

/**
 * A refusal as one sentence, for a place with no field to stand under (a
 * toast after an upload); null for a code this build does not know.
 */
export function refusalSentence(e: ErrorDetail | undefined): string | null {
	const problem = e && parseServerError(e).problem;
	if (!problem) return null;
	const { why, how } = describe(problem);
	return how ? m.validation_sentence({ why, how }) : why;
}

/** Whether a code reads as the general "does not fit". */
export const isGeneric = (code: string): boolean =>
	Object.hasOwn(readings, code) && readings[code as ErrorCode] === generic;

/** Whether a failed call was refused with one of `codes`. */
export const refusedWith = (error: unknown, ...codes: ErrorCode[]): boolean =>
	error instanceof ApiError && error.errors.some((e) => codes.some((code) => hasCode(e, code)));

/**
 * The server's refusals as one problem per form field. A code this build
 * does not know still lands on its field: the field's rule is checked
 * against its value, and failing that it reads as `pattern`, the general
 * "does not fit". A refusal of the same kind as the local check takes the
 * local one, which knows the actual length, and keeps the server's code.
 */
export function serverProblems<K extends string>(
	errors: ErrorDetail[],
	fieldOf: (path: string) => K | null,
	rules?: Partial<Record<K, Rule>>,
	values?: Partial<Record<K, string>>
): Partial<Record<K, Problem>> {
	const out: Partial<Record<K, Problem>> = {};
	for (const e of errors) {
		const { path, problem } = parseServerError(e);
		const field = fieldOf(path);
		if (field === null) {
			if (import.meta.env.DEV) console.warn('server error on no field', e);
			continue;
		}
		if (out[field]) continue;
		const rule = rules?.[field];
		const value = values?.[field];
		const local = rule && value !== undefined ? check(value, rule) : null;
		if (!problem && import.meta.env.DEV) console.warn('server error with an unknown code', e);
		out[field] =
			problem === null
				? (local ?? { kind: 'pattern', severity: 'error', code: e.code })
				: local?.kind === problem.kind
					? { ...local, code: e.code }
					: problem;
	}
	return out;
}
