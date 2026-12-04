import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { formatQuantityFor, formatScaled, roundScaled, scaleQuantity } from './scale';

// formatScaled/formatQuantityFor call through to format.ts's formatQuantity,
// which is locale-aware; pin the locale explicitly rather than relying on
// Paraglide's baseLocale default, so this file states its assumption instead
// of inheriting it.
vi.mock('#lib/paraglide/runtime.js', () => ({
	getLocale: () => 'en',
	experimentalStaticLocale: undefined
}));

// The rows the service's Go port (service/internal/shopping/scale.go) is
// tested against too, so the two cannot drift apart.
const vectors: {
	round: { quantity: number; want: number }[];
	scale: { quantity: number; from: number; to: number; want: number }[];
	scaled: { quantity: number; from: number; to: number; want: number }[];
} = JSON.parse(
	readFileSync(
		new URL('../../../../service/internal/shopping/testdata/scale.json', import.meta.url),
		'utf8'
	)
);

describe('scaleQuantity', () => {
	it.each(vectors.scale)(
		'scales $quantity from $from to $to servings',
		({ quantity, from, to, want }) => {
			expect(scaleQuantity(quantity, from, to)).toBeCloseTo(want, 10);
		}
	);
});

describe('scaled, as a list reads an item', () => {
	// The stored value as typed at the base servings, rounded once they change.
	it.each(vectors.scaled)(
		'$quantity from $from to $to servings is $want',
		({ quantity, from, to, want }) => {
			const got = from === to ? quantity : roundScaled(scaleQuantity(quantity, from, to));
			expect(got).toBeCloseTo(want, 10);
		}
	);
});

describe('roundScaled', () => {
	// The rules: below 1 snap within 0.04 to 0, ¼, ⅓, ½, ⅔, ¾, 1, else one
	// decimal; 1 to 10 thirds within 0.04 first, else the nearest quarter;
	// from 10 whole numbers.
	it.each(vectors.round)('rounds $quantity to $want', ({ quantity, want }) => {
		expect(roundScaled(quantity)).toBeCloseTo(want, 10);
	});
});

describe('formatScaled', () => {
	it.each([
		[0.25, '¼'],
		[0.29, '¼'],
		[1 / 3, '⅓'],
		[0.4, '0.4'],
		[0.17, '0.2'],
		[2.5, '2 ½'],
		[1.33, '1 ⅓'],
		[2.66, '2 ⅔'],
		[1.15, '1 ¼'],
		[12.5, '13'],
		[1250, '1250'],
		[400, '400']
	])('formats %f as %s', (input, expected) => {
		expect(formatScaled(input)).toBe(expected);
	});
});

describe('formatQuantityFor', () => {
	it('renders null as an empty string', () => {
		expect(formatQuantityFor(null, 4, 8)).toBe('');
	});

	it('renders the exact stored value at the baseline, without rounding', () => {
		expect(formatQuantityFor(1.33, 3, 3)).toBe('1 ⅓');
		expect(formatQuantityFor(1.45, 4, 4)).toBe('1.45');
	});

	it.each([
		[200, 4, 8, '400'],
		[1.33, 3, 6, '2 ⅔'],
		[1, 4, 6, '1 ½'],
		[2, 4, 3, '1 ½'],
		[1, 4, 3, '¾'],
		[150, 4, 3, '113'],
		[1, 4, 1, '¼']
	])('scales %s from %d to %d as %s', (quantity, from, to, expected) => {
		expect(formatQuantityFor(quantity, from, to)).toBe(expected);
	});
});
