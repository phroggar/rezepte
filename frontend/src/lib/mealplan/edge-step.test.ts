import { describe, expect, it } from 'vitest';
import { edgeStepper } from './edge-step';

/** The frames' steps from `from` to `to` ms, a frame every 16 ms, the pointer at `side`. */
function steps(
	stepper: ReturnType<typeof edgeStepper>,
	from: number,
	to: number,
	side: -1 | 0 | 1
) {
	const made: number[] = [];
	for (let now = from; now <= to; now += 16) if (stepper(side, now)) made.push(now - from);
	return made;
}

describe('edgeStepper', () => {
	it('passing the edge steps nothing', () => {
		expect(steps(edgeStepper(), 1000, 1330, 1)).toEqual([]);
	});

	it('steps a day at a time: about two days in a second and a half', () => {
		expect(steps(edgeStepper(), 1000, 2500, 1)).toHaveLength(2);
	});

	it('quickens after three days', () => {
		const at = steps(edgeStepper(), 1000, 3500, -1);
		expect(at).toHaveLength(5);
		const gaps = at.slice(1).map((t, i) => t - at[i]);
		expect(gaps.slice(0, 2).every((gap) => gap >= 700 && gap < 720)).toBe(true);
		expect(gaps.slice(2).every((gap) => gap >= 350 && gap < 370)).toBe(true);
	});

	it('steps toward the edge it is held at', () => {
		const stepper = edgeStepper();
		const by: number[] = [];
		for (let now = 1000; now <= 1400; now += 16) by.push(stepper(-1, now));
		expect(by.filter(Boolean)).toEqual([-1]);
	});

	it('starts over once the pointer leaves the edge', () => {
		const stepper = edgeStepper();
		expect(steps(stepper, 1000, 4000, 1).length).toBeGreaterThan(3);
		steps(stepper, 4016, 4100, 0);
		// Back in the edge: a third of a second first, and the slow beat again.
		const again = steps(stepper, 4116, 5600, 1);
		expect(again).toHaveLength(2);
		expect(again[0]).toBeGreaterThanOrEqual(350);
		expect(again[1] - again[0]).toBeGreaterThanOrEqual(700);
	});
});
