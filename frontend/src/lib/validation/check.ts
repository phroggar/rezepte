import { getLocale } from '#lib/paraglide/runtime.js';
import type { Problem, ProblemKind, Rule } from './rule';

/** Length as the server counts it: code points, so an emoji is one. */
export const codePoints = (s: string): number => [...s].length;

/**
 * A field's length as it is sent: every form trims its text before it
 * sends it (the API layer trims a comment and a pasted list), so the
 * surrounding whitespace never counts. Not for a password, which is sent
 * as typed.
 */
export const sentLength = (s: string): number => codePoints(s.trim());

/** A value's length as its field sends it: trimmed, unless the rule says `trim: false`. */
export const ruleLength = (s: string, rule: Rule | undefined): number =>
	rule?.trim === false ? codePoints(s) : sentLength(s);

/**
 * Where a text runs past its rule's `maxLength`: the code-point offset of the
 * first character over the limit, counted as `ruleLength` counts (after the
 * leading whitespace a trimmed send drops), or null while it fits. What every
 * counted field marks.
 */
export function excessStart(value: string, rule: Rule | undefined): number | null {
	const max = rule?.maxLength;
	if (max === undefined || ruleLength(value, rule) <= max) return null;
	return rule?.trim === false ? max : max + codePoints(value) - codePoints(value.trimStart());
}

const error = (kind: ProblemKind, limit?: number, actual?: number): Problem => ({
	kind,
	severity: 'error',
	limit,
	actual
});

// The glyphs the recipe import reads (`fractions` in
// service/internal/recipeimport/ingredient.go).
const glyphs: Record<string, number> = {
	'½': 1 / 2,
	'⅓': 1 / 3,
	'⅔': 2 / 3,
	'¼': 1 / 4,
	'¾': 3 / 4,
	'⅕': 1 / 5,
	'⅛': 1 / 8,
	'⅜': 3 / 8,
	'⅝': 5 / 8,
	'⅞': 7 / 8
};
const slashFraction = /^(?:(\d+)\s+)?(\d+)\/(\d+)$/;
const glyphFraction = /^(\d+)?\s*([½⅓⅔¼¾⅕⅛⅜⅝⅞])$/;

/** `1/2`, `1 1/2`, `½` or `1½` as a number; null for anything else or a zero denominator. */
function parseFraction(t: string): number | null {
	const slash = slashFraction.exec(t);
	if (slash) {
		const den = Number(slash[3]);
		return den === 0 ? null : Number(slash[1] ?? 0) + Number(slash[2]) / den;
	}
	const glyph = glyphFraction.exec(t);
	return glyph ? Number(glyph[1] ?? 0) + glyphs[glyph[2]] : null;
}

/**
 * A number as people type it: `2`, `0.5` or `0,5`, and unless `integer` a
 * kitchen fraction as the recipe import reads one (`1/2`, `1 1/2`, `½`,
 * `1½`; service/internal/recipeimport/testdata/quantities.json holds both
 * to the same table). A comma is a decimal separator in every locale,
 * except where the locale writes a dot and the whole value is validly
 * grouped (`1,000`, `12,345.5`): there it groups thousands. `0,500` stays a
 * half.
 */
export function parseNumber(value: string, integer = false): number | null {
	const decimalComma = (0.5).toLocaleString(getLocale()).includes(',');
	const trimmed = value.trim();
	const fraction = integer ? null : parseFraction(trimmed);
	if (fraction !== null) return fraction;
	const grouped = !decimalComma && /^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(trimmed);
	const t = grouped ? trimmed.replaceAll(',', '') : trimmed.replace(',', '.');
	return (integer ? /^-?\d+$/ : /^-?(\d+\.?\d*|\.\d+)$/).test(t) ? Number(t) : null;
}

/**
 * The first problem of `value` against `rule`, or null. An empty value is
 * only ever `required`, like the browser's own minlength. A rule with a
 * numeric bound checks the value as a number unless told otherwise.
 */
export function check(
	value: string,
	rule: Rule,
	opts: { numeric?: boolean; integer?: boolean } = {}
): Problem | null {
	if (value === '') return rule.required ? error('required') : null;
	const numeric =
		opts.numeric ??
		(rule.integer || (rule.minimum ?? rule.maximum ?? rule.exclusiveMinimum) !== undefined);
	if (numeric) {
		const n = parseNumber(value, opts.integer ?? rule.integer);
		if (n === null) return error('notNumber');
		if (rule.minimum !== undefined && n < rule.minimum) return error('belowMin', rule.minimum, n);
		if (rule.exclusiveMinimum !== undefined && n <= rule.exclusiveMinimum)
			return { ...error('belowMin', rule.exclusiveMinimum, n), exclusive: true };
		if (rule.maximum !== undefined && n > rule.maximum) return error('aboveMax', rule.maximum, n);
		return null;
	}
	if (rule.pattern === '\\S' && value.trim() === '') return error('blank');
	const length = ruleLength(value, rule);
	if (rule.minLength !== undefined && length < rule.minLength)
		return error('tooShort', rule.minLength, length);
	if (rule.maxLength !== undefined && length > rule.maxLength)
		return error('tooLong', rule.maxLength, length);
	if (rule.pattern && !new RegExp(rule.pattern, 'u').test(value)) return error('pattern');
	if (rule.format === 'email' && !/^[^\s@]+@[^\s@]+$/.test(value)) return error('format');
	if (rule.format === 'uri' && !URL.canParse(value)) return error('pattern');
	if (rule.format === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return error('pattern');
	if (rule.enum && !rule.enum.map(String).includes(value)) return error('pattern');
	return null;
}

/** A list's length: `info` once it is full, `error` past the limit. */
export function checkCount(n: number, rule: Rule): Problem | null {
	if (rule.maxItems === undefined || n < rule.maxItems) return null;
	return {
		kind: 'tooMany',
		severity: n > rule.maxItems ? 'error' : 'info',
		limit: rule.maxItems,
		actual: n
	};
}

/**
 * What a field shows: the form's problem, else the value's own length
 * problem, which shows at once whatever the form says.
 */
export function shownProblem(
	problem: Problem | null | undefined,
	rule: Rule | undefined,
	value: string
): Problem | null {
	if (problem) return problem;
	return rule?.maxLength === undefined
		? null
		: check(value, { maxLength: rule.maxLength, trim: rule.trim });
}
