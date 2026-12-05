import { describe, expect, it } from 'vitest';
import { Tap } from './tap';

const event = (timeStamp: number, touches: [number, number][] = [], cancelable = true) => ({
	touches: touches.map(([clientX, clientY]) => ({ clientX, clientY })),
	timeStamp,
	cancelable
});

/** Starts a touch at the origin at time 0, runs `between`, and lifts it with `end`. */
function tap(between: (tap: Tap) => void, end = event(100)) {
	const tracker = new Tap();
	tracker.start(event(0, [[0, 0]]));
	between(tracker);
	return tracker.end(end);
}

describe('Tap', () => {
	it('takes a short touch that stayed put', () => {
		expect(tap(() => {})).toBe(true);
		expect(tap((t) => t.move(event(50, [[6, 6]])))).toBe(true);
	});

	it('refuses a touch that moved, lasted, was canceled or can no longer be prevented', () => {
		expect(tap((t) => t.move(event(50, [[8, 8]])))).toBe(false);
		expect(tap(() => {}, event(501))).toBe(false);
		expect(tap((t) => t.cancel())).toBe(false);
		expect(tap(() => {}, event(100, [], false))).toBe(false);
	});

	it('refuses a second finger, and a lift with a finger still down', () => {
		const tracker = new Tap();
		tracker.start(
			event(0, [
				[0, 0],
				[50, 50]
			])
		);
		expect(tracker.end(event(100))).toBe(false);
		expect(tap(() => {}, event(100, [[0, 0]]))).toBe(false);
	});

	it('answers each touch once', () => {
		const tracker = new Tap();
		tracker.start(event(0, [[0, 0]]));
		expect(tracker.end(event(100))).toBe(true);
		expect(tracker.end(event(120))).toBe(false);
	});
});
