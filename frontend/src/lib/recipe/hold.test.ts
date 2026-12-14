import { describe, expect, it } from 'vitest';
import { QUIET_FRAMES, holdPlace } from './hold';

/** A frame scheduler the test steps by hand; `cancel` drops only its handle. */
function scheduler() {
	const queue = new Map<number, () => void>();
	let asked = 0;
	return {
		frames: {
			request: (callback: () => void) => {
				queue.set(++asked, callback);
				return asked;
			},
			cancel: (handle: number) => queue.delete(handle)
		},
		/** Runs every frame asked for so far, as the browser does per frame. */
		step() {
			const due = [...queue.values()];
			queue.clear();
			for (const callback of due) callback();
		},
		get pending() {
			return queue.size;
		},
		get asked() {
			return asked;
		}
	};
}

describe('holdPlace', () => {
	it('stops asking for frames once the card stands still', () => {
		const s = scheduler();
		const hold = holdPlace(
			() => 100,
			() => {},
			s.frames
		);
		hold.wake();
		for (let i = 0; i < QUIET_FRAMES * 3; i++) s.step();
		expect(s.pending).toBe(0);
		expect(s.asked).toBe(QUIET_FRAMES);
	});

	it('scrolls by every move and keeps watching while the card moves', () => {
		const s = scheduler();
		let y = 100;
		const scrolled: number[] = [];
		const hold = holdPlace(
			() => y,
			(dy) => scrolled.push(dy),
			s.frames
		);
		hold.wake();
		for (let i = 0; i < QUIET_FRAMES - 1; i++) s.step();
		y = 130;
		s.step();
		expect(scrolled).toEqual([30]);
		// The move started the quiet count over.
		for (let i = 0; i < QUIET_FRAMES - 1; i++) s.step();
		expect(s.pending).toBe(1);
		s.step();
		expect(s.pending).toBe(0);
	});

	it('wakes again after it went quiet, and stop cancels the frame', () => {
		const s = scheduler();
		const hold = holdPlace(
			() => 0,
			() => {},
			s.frames
		);
		hold.wake();
		hold.wake();
		expect(s.pending).toBe(1);
		for (let i = 0; i < QUIET_FRAMES; i++) s.step();
		expect(s.pending).toBe(0);
		hold.wake();
		expect(s.pending).toBe(1);
		hold.stop();
		expect(s.pending).toBe(0);
	});

	it('checks once without a frame, and skips a card that is gone', () => {
		const s = scheduler();
		let y: number | null = 10;
		const scrolled: number[] = [];
		const hold = holdPlace(
			() => y,
			(dy) => scrolled.push(dy),
			s.frames
		);
		y = null;
		hold.check();
		y = 50;
		hold.check();
		y = 40;
		hold.check();
		expect(scrolled).toEqual([-10]);
		expect(s.asked).toBe(0);
	});
});
