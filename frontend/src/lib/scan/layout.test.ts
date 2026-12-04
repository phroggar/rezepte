import { describe, expect, it } from 'vitest';
import {
	BODY,
	CARD_MIN,
	GUTTER,
	huggingWidth,
	PEEK,
	phoneFrameHeight,
	raisedHeight,
	restingHeight,
	scanSteps,
	SIDE,
	sideWidth
} from './layout';

describe('the desktop photo column', () => {
	it('hugs a portrait page at the stage height', () => {
		// (480 - 22) * 0.75 + 22
		expect(huggingWidth({ stageHeight: 480, foot: 0, ratio: 3 / 4, room: 1000 })).toBe(365);
		expect(huggingWidth({ stageHeight: 480, foot: 80, ratio: 3 / 4, room: 1000 })).toBe(305);
	});

	it('leaves the card its width and takes at most 60 % for a wide page', () => {
		expect(huggingWidth({ stageHeight: 480, foot: 0, ratio: 2, room: 1000 })).toBe(600);
		expect(huggingWidth({ stageHeight: 480, foot: 0, ratio: 2, room: 700 })).toBe(
			700 - GUTTER - CARD_MIN
		);
	});

	it('never goes under the side width, and beside the recipe stays within 40 %', () => {
		expect(huggingWidth({ stageHeight: 0, foot: 0, ratio: 3 / 4, room: 0 })).toBe(SIDE);
		expect(sideWidth(600, 1000)).toBe(400);
		expect(sideWidth(300, 1000)).toBe(300);
		expect(sideWidth(600, 500)).toBe(SIDE);
	});
});

describe("the phone's card", () => {
	it('frames the tallest page, the stage height at most', () => {
		expect(phoneFrameHeight(390, 600, 3 / 4)).toBeCloseTo((390 - 22) / 0.75 + 22);
		expect(phoneFrameHeight(390, 300, 3 / 4)).toBe(300);
	});

	it('rests under the photo with room for two lines, else as its head, else not at all', () => {
		expect(restingHeight(BODY, 70, false)).toBe(BODY);
		expect(restingHeight(BODY - 1, 70, false)).toBe(70);
		expect(restingHeight(PEEK - 1, 70, false)).toBe(0);
		// Once the AI works the head shows over the photo's foot.
		expect(restingHeight(PEEK - 1, 70, true)).toBe(70);
	});

	it('rises over seven tenths, on a short stage enough for two lines, never under its rest', () => {
		expect(raisedHeight(600, 100)).toBe(420);
		expect(raisedHeight(180, 64)).toBe(BODY);
		expect(raisedHeight(100, 64)).toBe(100);
		expect(raisedHeight(600, 500)).toBe(500);
	});
});

describe('scanSteps', () => {
	const base = { typed: false, outcome: null, read: false, writes: false } as const;
	const states = (o: Parameters<typeof scanSteps>[0]) =>
		scanSteps(o).map((s) => `${s.kind}:${s.state}`);

	it('photo mode looks, then writes', () => {
		expect(states({ ...base, mode: 'photo', phase: 'writing' })).toEqual([
			'look:now',
			'write:',
			'done:'
		]);
		expect(states({ ...base, mode: 'photo', phase: 'writing', writes: true })).toEqual([
			'look:done',
			'write:now',
			'done:'
		]);
		expect(states({ ...base, mode: 'photo', phase: 'done', writes: true })).toEqual([
			'look:done',
			'write:done',
			'done:done'
		]);
	});

	it('a failed photo scan is stuck where it stood', () => {
		expect(states({ ...base, mode: 'photo', phase: 'failed', outcome: 'retry' })[0]).toBe(
			'look:stuck'
		);
		expect(
			states({ ...base, mode: 'photo', phase: 'failed', outcome: 'retry', writes: true })
		).toEqual(['look:done', 'write:stuck', 'done:']);
	});

	it('text mode reads, then writes; no text is stuck at reading', () => {
		expect(states({ ...base, mode: 'text', phase: 'reading' })).toEqual([
			'read:now',
			'write:',
			'done:'
		]);
		expect(states({ ...base, mode: 'text', phase: 'writing', read: true })).toEqual([
			'read:done',
			'write:now',
			'done:'
		]);
		expect(
			states({ ...base, mode: 'text', phase: 'failed', outcome: 'no-text', read: true })
		).toEqual(['read:stuck', 'write:', 'done:']);
		expect(
			states({ ...base, mode: 'text', phase: 'failed', outcome: 'retry', read: true })
		).toEqual(['read:done', 'write:stuck', 'done:']);
	});

	it("the member's own text is written from the start; without AI the text is only read", () => {
		expect(states({ ...base, mode: 'text', typed: true, phase: 'reading', read: true })).toEqual([
			'write:now',
			'done:'
		]);
		expect(states({ ...base, mode: null, phase: 'reading' })).toEqual(['read:now', 'done:']);
	});
});
