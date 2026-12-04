import { describe, expect, it } from 'vitest';
import { rovingRadio } from './roving-radio';

function press(key: string, index: number, count = 3) {
	let picked: number | null = null;
	let prevented = false;
	// The unit tests run without a DOM: just the two members the helper uses.
	const event = { key, preventDefault: () => (prevented = true) } as unknown as KeyboardEvent;
	rovingRadio(event, index, count, (next) => (picked = next));
	return { picked, prevented };
}

describe('rovingRadio', () => {
	it('steps by the arrow keys in their direction and wraps', () => {
		expect(press('ArrowRight', 1).picked).toBe(2);
		expect(press('ArrowDown', 2).picked).toBe(0);
		expect(press('ArrowLeft', 1).picked).toBe(0);
		expect(press('ArrowUp', 0).picked).toBe(2);
	});

	it('jumps to the ends with Home and End', () => {
		expect(press('Home', 2).picked).toBe(0);
		expect(press('End', 0).picked).toBe(2);
	});

	it('leaves other keys alone', () => {
		expect(press('Tab', 1)).toEqual({ picked: null, prevented: false });
	});
});
