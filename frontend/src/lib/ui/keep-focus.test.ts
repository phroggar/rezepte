import { describe, expect, it } from 'vitest';
import { keepFocus } from './keep-focus';

function press(node: EventTarget, type: string) {
	const event = new Event(type, { cancelable: true });
	node.dispatchEvent(event);
	return event.defaultPrevented;
}

describe('keepFocus', () => {
	it('cancels the pointer press and the mouse press iOS Safari moves the focus on', () => {
		const node = new EventTarget() as HTMLElement;
		keepFocus()(node);
		expect(press(node, 'pointerdown')).toBe(true);
		expect(press(node, 'mousedown')).toBe(true);
	});

	it('leaves other events alone', () => {
		const node = new EventTarget() as HTMLElement;
		keepFocus()(node);
		expect(press(node, 'click')).toBe(false);
		expect(press(node, 'touchstart')).toBe(false);
	});

	it('asks `when` on each press', () => {
		const node = new EventTarget() as HTMLElement;
		let typing = false;
		keepFocus(() => typing)(node);
		expect(press(node, 'mousedown')).toBe(false);
		typing = true;
		expect(press(node, 'mousedown')).toBe(true);
		expect(press(node, 'pointerdown')).toBe(true);
	});

	it('stops once detached', () => {
		const node = new EventTarget() as HTMLElement;
		const detach = keepFocus()(node);
		detach();
		expect(press(node, 'pointerdown')).toBe(false);
		expect(press(node, 'mousedown')).toBe(false);
	});
});
