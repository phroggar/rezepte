import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settleHeight } from './settle-height';

// A box around a list, with a ResizeObserver the test fires by hand: the
// list's height changes, the observer reports it, the box answers.
let report = () => {};
class FakeResizeObserver {
	constructor(callback: () => void) {
		report = callback;
	}
	observe() {}
	disconnect() {}
}

function setup(start = 300) {
	const list = { offsetHeight: start };
	const box = { firstElementChild: list, style: { height: '' } } as unknown as HTMLElement;
	const state = { pending: false, text: 'zq' };
	const detach = settleHeight(
		() => state.pending,
		() => state.text
	)(box);
	const resize = (px: number) => {
		list.offsetHeight = px;
		report();
	};
	return { box, state, resize, detach };
}

describe('settleHeight', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal('ResizeObserver', FakeResizeObserver);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('takes the list height when attached', () => {
		expect(setup(300).box.style.height).toBe('300px');
	});

	it('grows with the list at once', () => {
		const { box, state, resize } = setup(100);
		state.text = 'zqx';
		resize(300);
		expect(box.style.height).toBe('300px');
	});

	it('shrinks only once the list kept its height for 180ms with no answer out', () => {
		const { box, resize } = setup(300);
		resize(40);
		vi.advanceTimersByTime(179);
		expect(box.style.height).toBe('300px');
		vi.advanceTimersByTime(1);
		expect(box.style.height).toBe('40px');
	});

	it('moves nothing when the names come back within a keystroke', () => {
		const { box, resize } = setup(300);
		resize(40);
		vi.advanceTimersByTime(100);
		resize(300);
		vi.advanceTimersByTime(1000);
		expect(box.style.height).toBe('300px');
	});

	it('waits for a pending answer before it settles', () => {
		const { box, state, resize } = setup(300);
		state.pending = true;
		resize(300);
		state.pending = false;
		resize(40);
		state.pending = true;
		vi.advanceTimersByTime(180 * 3);
		expect(box.style.height).toBe('300px');
		state.pending = false;
		vi.advanceTimersByTime(180);
		expect(box.style.height).toBe('40px');
	});

	it('drops rows that stopped matching after 400ms, whatever is pending', () => {
		const { box, state, resize } = setup(300);
		state.pending = true;
		resize(200);
		vi.advanceTimersByTime(399);
		expect(box.style.height).toBe('300px');
		vi.advanceTimersByTime(1);
		expect(box.style.height).toBe('200px');
	});

	it('waits like a shrink when an answer for a shorter text would grow it', () => {
		const { box, state, resize } = setup(100);
		state.text = 'z';
		resize(300);
		expect(box.style.height).toBe('100px');
		vi.advanceTimersByTime(180);
		expect(box.style.height).toBe('300px');
	});

	it('stops when detached', () => {
		const { box, resize, detach } = setup(300);
		resize(40);
		detach();
		vi.advanceTimersByTime(1000);
		expect(box.style.height).toBe('300px');
	});
});
