import { describe, expect, it } from 'vitest';
import { fitFoot } from './foot-fit';

describe('fitFoot', () => {
	it('gives one list its own bar when its name fits', () => {
		expect(fitFoot([80], 145, 1)).toBe('each');
	});
	it('sums up a list whose name would be cut', () => {
		expect(fitFoot([160], 145, 1)).toBe('summary');
	});
	it('sums up more lists than the foot holds', () => {
		expect(fitFoot([60, 60], 145, 1)).toBe('summary');
		expect(fitFoot([60, 60, 60], 240, 2)).toBe('summary');
	});
	it('gives a row two bars when both fit', () => {
		expect(fitFoot([60, 70], 240, 2)).toBe('each');
	});
	it('sums up when one of two would be cut', () => {
		expect(fitFoot([60, 250], 240, 2)).toBe('summary');
	});
});
