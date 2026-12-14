import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, test, vi } from 'vitest';

// The decimal separator follows the locale, so this file sets it itself.
const locale = vi.hoisted(() => ({ current: 'en' }));
vi.mock('#lib/paraglide/runtime.js', () => ({ getLocale: () => locale.current }));
import {
	check,
	checkCount,
	codePoints,
	excessStart,
	parseNumber,
	ruleLength,
	sentLength,
	shownProblem
} from './check';
import { rules } from './fields';

describe('parseNumber by locale', () => {
	afterAll(() => (locale.current = 'en'));

	test('en reads a comma as a decimal unless the whole value is validly grouped', () => {
		locale.current = 'en';
		expect(parseNumber('1,000')).toBe(1000);
		expect(parseNumber('1,000.5')).toBe(1000.5);
		expect(parseNumber('12,345')).toBe(12345);
		expect(parseNumber('1,5')).toBe(1.5);
		expect(parseNumber('1,25')).toBe(1.25);
		expect(parseNumber('1,5,5')).toBeNull();
		expect(parseNumber('0,500')).toBe(0.5);
		expect(parseNumber('0,250')).toBe(0.25);
		expect(parseNumber('1234,567')).toBe(1234.567);
		expect(parseNumber('1,000,000')).toBe(1000000);
		expect(parseNumber('12,345.5')).toBe(12345.5);
		expect(parseNumber('0,500.5')).toBeNull();
		expect(parseNumber(',5')).toBe(0.5);
		expect(parseNumber('-1,5')).toBe(-1.5);
		expect(parseNumber('1,0000')).toBe(1);
		expect(parseNumber('0.5')).toBe(0.5);
	});

	test('de reads a comma as the decimal separator', () => {
		locale.current = 'de';
		expect(parseNumber('1,5')).toBe(1.5);
		expect(parseNumber('1,000')).toBe(1);
		expect(parseNumber('0.5')).toBe(0.5);
		expect(check('1,5', { maximum: 1 })).toMatchObject({ kind: 'aboveMax', actual: 1.5 });
	});
});

// The rows the recipe import's amount reading is tested against too
// (TestReadAmountVectors in service/internal/recipeimport), so a fraction
// the import understands is one the editor takes.
const amounts: { text: string; want: number | null }[] = JSON.parse(
	readFileSync(
		new URL('../../../../service/internal/recipeimport/testdata/quantities.json', import.meta.url),
		'utf8'
	)
).amounts;

describe('an ingredient amount reads as the import reads it', () => {
	test.each(amounts)('$text -> $want', ({ text, want }) => {
		locale.current = 'en';
		const got = check(text, rules.recipe.quantity) === null ? parseNumber(text) : null;
		if (want === null) expect(got).toBeNull();
		else expect(got).toBeCloseTo(want, 9);
	});

	test('a whole number field takes no fraction', () => {
		expect(parseNumber('1/2', true)).toBeNull();
		expect(parseNumber('½', true)).toBeNull();
	});
});

describe('check', () => {
	test('counts code points, not UTF-16 units', () => {
		expect(codePoints('a😀')).toBe(2);
		expect(check('a'.repeat(199) + '😀', { maxLength: 200 })).toBeNull();
		expect(check('a'.repeat(199) + '😀😀', { maxLength: 200 })).toMatchObject({
			kind: 'tooLong',
			severity: 'error',
			limit: 200,
			actual: 201
		});
	});

	test('tells blank from missing', () => {
		expect(check('   ', { pattern: '\\S' })).toMatchObject({ kind: 'blank' });
		expect(check('', { required: true, pattern: '\\S' })).toMatchObject({ kind: 'required' });
		expect(check('', { minLength: 1 })).toBeNull();
	});

	test('checks numbers', () => {
		expect(check('120', { maximum: 99 }, { numeric: true })).toMatchObject({
			kind: 'aboveMax',
			limit: 99,
			actual: 120
		});
		expect(check('1 Std.', {}, { numeric: true })).toMatchObject({ kind: 'notNumber' });
		expect(check('0.5', { minimum: 0 }, { numeric: true })).toBeNull();
		expect(check('1.5', {}, { numeric: true, integer: true })).toMatchObject({ kind: 'notNumber' });
		expect(check('0', { exclusiveMinimum: 0 }, { numeric: true })).toMatchObject({
			kind: 'belowMin',
			limit: 0,
			exclusive: true
		});
		expect(check('0', { minimum: 1 })).not.toHaveProperty('exclusive');
		expect(check('1.5', { integer: true, minimum: 1 })).toMatchObject({ kind: 'notNumber' });
	});

	test('checks patterns and formats', () => {
		expect(check('chefkoch.de', { pattern: '^https?://' })).toMatchObject({ kind: 'pattern' });
		expect(check('https://chefkoch.de', { pattern: '^https?://', format: 'uri' })).toBeNull();
		expect(check('nobody', { format: 'email' })).toMatchObject({ kind: 'format' });
		expect(check('a@b.de', { format: 'email' })).toBeNull();
	});
});

test('a length counts what is sent: the text without surrounding whitespace', () => {
	expect(check('abc \n', { maxLength: 3 })).toBeNull();
	expect(check(' abcd ', { maxLength: 3 })).toMatchObject({ kind: 'tooLong', actual: 4 });
	expect(sentLength('\u00a0é😀 ')).toBe(2);
});

test('a space after a title at its limit does not count, as the save trims it', () => {
	const title = rules.recipe.title;
	const max = title.maxLength!;
	expect(check(`${'x'.repeat(max)} `, title)).toBeNull();
	expect(ruleLength(`${'x'.repeat(max)} `, title)).toBe(max);
	expect(check(`${'x'.repeat(max + 1)} `, title)).toMatchObject({ kind: 'tooLong' });
});

test('checkCount warns at the limit and refuses past it', () => {
	expect(checkCount(19, { maxItems: 20 })).toBeNull();
	expect(checkCount(20, { maxItems: 20 })).toMatchObject({
		kind: 'tooMany',
		severity: 'info',
		limit: 20
	});
	expect(checkCount(21, { maxItems: 20 })).toMatchObject({ kind: 'tooMany', severity: 'error' });
});

test('shownProblem prefers the form, then the length', () => {
	const taken = { kind: 'taken', severity: 'error' } as const;
	expect(shownProblem(taken, { maxLength: 1 }, 'abc')).toBe(taken);
	expect(shownProblem(null, { maxLength: 1 }, 'a😀')).toMatchObject({
		kind: 'tooLong',
		actual: 2
	});
	expect(shownProblem(undefined, { maxLength: 2 }, 'a😀')).toBeNull();
	expect(shownProblem(undefined, undefined, 'abc')).toBeNull();
});

test('excessStart marks past the limit, after the leading whitespace the send trims', () => {
	const three = { maxLength: 3 };
	expect(excessStart('abc', three)).toBeNull();
	expect(excessStart('abcd  ', three)).toBe(3);
	expect(excessStart('\n\n😀bcd', three)).toBe(5);
	expect(excessStart('abcd', undefined)).toBeNull();
});

test('a field sent as typed counts its spaces too', () => {
	const typed = { maxLength: 3, trim: false } as const;
	expect(check(' ab ', typed)).toMatchObject({ kind: 'tooLong', actual: 4 });
	expect(check(' ab ', { maxLength: 3 })).toBeNull();
	expect(excessStart(' abc', typed)).toBe(3);
	expect(shownProblem(null, typed, 'ab  ')).toMatchObject({ kind: 'tooLong' });
});
