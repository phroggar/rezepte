import { expect, test, vi } from 'vitest';
import { clampFix, httpsFix, minutesFix } from './fixes';

function applied(make: (set: (v: string) => void) => { apply: () => void } | undefined) {
	const set = vi.fn();
	const fix = make(set);
	fix?.apply();
	return fix ? set.mock.calls[0][0] : undefined;
}

test('minutesFix reads hours and minutes', () => {
	expect(applied((set) => minutesFix('1 Std.', set))).toBe('60');
	expect(applied((set) => minutesFix('1,5 h', set))).toBe('90');
	expect(applied((set) => minutesFix('90 min', set))).toBe('90');
	expect(applied((set) => minutesFix('1h30', set))).toBe('90');
	expect(minutesFix('abc', () => {})).toBeUndefined();
	expect(minutesFix('90', () => {})).toBeUndefined();
});

test('clampFix enters the nearest allowed number', () => {
	expect(applied((set) => clampFix('120', { maximum: 99 }, set))).toBe('99');
	expect(applied((set) => clampFix('0', { minimum: 1 }, set))).toBe('1');
	expect(clampFix('50', { maximum: 99 }, () => {})).toBeUndefined();
});

test('httpsFix adds the scheme only when it is missing', () => {
	expect(applied((set) => httpsFix('chefkoch.de/x', set))).toBe('https://chefkoch.de/x');
	expect(httpsFix('https://a', () => {})).toBeUndefined();
});
