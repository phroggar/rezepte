import { describe, expect, test } from 'vitest';
import openapi from '../../../../docs/user/public/openapi.json';
import { cropRect } from '#lib/images/focus.js';
import {
	clampView,
	containRect,
	dragEdges,
	frameIn,
	isWhole,
	layout,
	MIN_FRAME,
	MIN_REGION,
	pan,
	pixelRect,
	pushEdges,
	regionOf,
	regionCenter,
	regionParam,
	toggleZoom,
	WHOLE,
	within,
	zoomAt,
	type Region
} from './region';

const stage = { w: 600, h: 800, pad: 24 };
const ratio = 3 / 4;

function near(a: Region, b: Region, digits = 6) {
	for (const k of ['x', 'y', 'w', 'h'] as const) expect(a[k]).toBeCloseTo(b[k], digits);
}

describe('layout and regionOf', () => {
	test('the whole page fits the stage, centered', () => {
		const { view, frame } = layout(WHOLE, ratio, stage);
		// 552 x 752 inside: the page is 552 wide, 736 high.
		expect(view.s).toBeCloseTo(736);
		expect(frame.w).toBeCloseTo(552);
		expect(frame.l).toBeCloseTo(24);
		expect(frame.t).toBeCloseTo(32);
		near(regionOf(view, frame, ratio), WHOLE);
	});

	test('a settled region reads back unchanged', () => {
		const r = { x: 0.1, y: 0.55, w: 0.8, h: 0.4 };
		const { view, frame } = layout(r, ratio, stage);
		near(regionOf(view, frame, ratio), r);
		// The frame takes the stage's width, the photo zoomed to match.
		expect(frame.w).toBeCloseTo(552);
	});
});

describe('zoom and pan', () => {
	const { view, frame } = layout(WHOLE, ratio, stage);

	test('zooming in at the middle frames the middle of the page', () => {
		const z = zoomAt(view, frame, ratio, stage, 2, 300, 400);
		near(regionOf(z, frame, ratio), { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
	});

	test('a pan moves the region and never past the page', () => {
		const z = zoomAt(view, frame, ratio, stage, 2, 300, 400);
		// The photo moves up by a quarter of its height: the region moves down.
		const down = pan(z, frame, ratio, stage, 0, -z.s / 4);
		near(regionOf(down, frame, ratio), { x: 0.25, y: 0.5, w: 0.5, h: 0.5 });
		const far = pan(z, frame, ratio, stage, -5000, -5000);
		near(regionOf(far, frame, ratio), { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
	});

	test('the photo never zooms out of the frame, nor in under the least region', () => {
		const out = zoomAt(view, frame, ratio, stage, 0.2, 300, 400);
		near(regionOf(out, frame, ratio), WHOLE);
		const deep = zoomAt(view, frame, ratio, stage, 100, 300, 400);
		const r = regionOf(deep, frame, ratio);
		expect(r.w).toBeGreaterThanOrEqual(MIN_REGION - 1e-9);
		expect(r.h).toBeGreaterThanOrEqual(MIN_REGION - 1e-9);
	});

	test('a double tap zooms in twice at the point, the next one back out', () => {
		const inside = toggleZoom(view, frame, ratio, stage, 24, 32);
		near(regionOf(inside, frame, ratio), { x: 0, y: 0, w: 0.5, h: 0.5 });
		near(regionOf(toggleZoom(inside, frame, ratio, stage, 100, 100), frame, ratio), WHOLE);
	});

	test('clampView pulls a stray photo back over the frame', () => {
		const v = clampView({ s: view.s, x: 400, y: 0 }, frame, ratio, stage);
		expect(v.x).toBeCloseTo(frame.l);
		expect(v.y).toBeCloseTo(frame.t);
	});
});

describe('dragEdges', () => {
	const { view, frame } = layout(WHOLE, ratio, stage);

	test('the top edge dragged halfway down frames the lower half', () => {
		const f = dragEdges(frame, view, ratio, stage, { top: true }, 0, view.s / 2);
		near(regionOf(view, f, ratio), { x: 0, y: 0.5, w: 1, h: 0.5 });
		// Settling keeps the region and grows the frame.
		const settled = layout(regionOf(view, f, ratio), ratio, stage);
		near(regionOf(settled.view, settled.frame, ratio), { x: 0, y: 0.5, w: 1, h: 0.5 });
		expect(settled.frame.w).toBeCloseTo(552);
	});

	test('a corner moves two edges, never past the photo or under the least size', () => {
		const f = dragEdges(frame, view, ratio, stage, { right: true, bottom: true }, -5000, -5000);
		expect(f.w).toBeCloseTo(Math.max(MIN_FRAME, MIN_REGION * ratio * view.s));
		expect(f.h).toBeCloseTo(Math.max(MIN_FRAME, MIN_REGION * view.s));
		const out = dragEdges(frame, view, ratio, stage, { left: true, top: true }, -500, -500);
		expect(out.l).toBeCloseTo(frame.l);
		expect(out.t).toBeCloseTo(frame.t);
	});
});

describe('helpers', () => {
	test('cropRect around regionCenter and within place a region on a cover tile', () => {
		// A 3:4 page in a 4:3 tile shows a band of 9/16 of its height,
		// centered on the region's middle as far as the page allows.
		const region = { x: 0, y: 0.5, w: 1, h: 0.25 };
		const shown = cropRect(regionCenter(region), ratio, 4 / 3);
		expect(shown.h).toBeCloseTo(9 / 16);
		expect(shown.y).toBeCloseTo(0.625 - 9 / 32);
		const r = within(region, shown);
		expect(r.y + r.h / 2).toBeCloseTo(0.5);
		// Near the page's edge the band stops at it.
		expect(cropRect(regionCenter({ x: 0, y: 0, w: 1, h: 0.2 }), ratio, 4 / 3).y).toBe(0);
	});

	test("MIN_REGION is the service's image.MinRegion", () => {
		const region = openapi.components.schemas.Region.properties;
		expect(region.w.minimum).toBe(MIN_REGION);
		expect(region.h.minimum).toBe(MIN_REGION);
	});

	test('regionParam and isWhole', () => {
		expect(regionParam(null)).toBe('0,0,1,1');
		expect(regionParam(WHOLE)).toBe('0,0,1,1');
		expect(regionParam({ x: 0.123456, y: 0.5, w: 0.876544, h: 0.5 })).toBe('0.1235,0.5,0.8765,0.5');
		expect(isWhole({ x: 0.001, y: 0, w: 0.999, h: 1 })).toBe(true);
		expect(isWhole({ x: 0, y: 0.5, w: 1, h: 0.5 })).toBe(false);
	});

	test('pixelRect stays on the page', () => {
		expect(pixelRect({ x: 0, y: 0.5, w: 1, h: 0.5 }, 1200, 1600)).toEqual({
			left: 0,
			top: 800,
			width: 1200,
			height: 800
		});
		expect(pixelRect({ x: 0.9999, y: 0, w: 0.1, h: 1 }, 100, 100).width).toBe(1);
	});
});

describe('frameIn', () => {
	test('cuts a region the box crops and marks the edges it reaches', () => {
		// A band showing the page from 0.3 to 0.7 high; the region is its lower half.
		const f = frameIn({ x: 0, y: 0.5, w: 1, h: 0.5 }, { x: 0, y: 0.3, w: 1, h: 0.4 })!;
		expect(f.y).toBeCloseTo(0.5);
		expect(f.h).toBeCloseTo(0.5);
		expect([f.top, f.right, f.bottom, f.left]).toEqual([false, true, true, true]);
	});
	test('keeps an inner region inside, on no edge', () => {
		const f = frameIn({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, WHOLE)!;
		for (const k of ['x', 'y'] as const) expect(f[k]).toBeCloseTo(0.2);
		for (const k of ['w', 'h'] as const) expect(f[k]).toBeCloseTo(0.5);
		expect([f.top, f.right, f.bottom, f.left]).toEqual([false, false, false, false]);
	});
	test('snaps a side a rounding off the edge onto it, and is null out of view', () => {
		expect(frameIn({ x: 0.003, y: 0.2, w: 0.995, h: 0.5 }, WHOLE)).toMatchObject({
			x: 0,
			w: 1,
			left: true,
			right: true
		});
		expect(frameIn({ x: 0, y: 0.8, w: 1, h: 0.2 }, { x: 0, y: 0, w: 1, h: 0.5 })).toBeNull();
	});
});

describe('pushEdges', () => {
	const stage = { w: 400, h: 600, pad: 20 };
	const ratio = 0.75;
	// Zoomed in on the page's middle: the photo runs on past the stage.
	const inner = { x: 0.3, y: 0.3, w: 0.4, h: 0.4 };
	const { view, frame } = layout(inner, ratio, stage);

	test('an edge pushed through the pad zooms out until it reaches the page edge', () => {
		expect(view.x).toBeLessThan(stage.pad);
		const left = pushEdges(frame, view, ratio, stage, { left: true }, -frame.l - 40, 0);
		const r = regionOf(left.view, left.frame, ratio);
		expect(r.x).toBeCloseTo(0, 3);
		// The other side holds its place on the page.
		expect(r.x + r.w).toBeCloseTo(0.7, 3);
		const down = pushEdges(frame, view, ratio, stage, { bottom: true }, 0, 400);
		const d = regionOf(down.view, down.frame, ratio);
		expect(d.y + d.h).toBeCloseTo(1, 3);
		expect(d.y).toBeCloseTo(0.3, 3);
	});

	test('halfway into the pad it reaches part of the way; inside the stage it only drags', () => {
		const half = pushEdges(frame, view, ratio, stage, { right: true }, stage.pad / 2, 0);
		const r = regionOf(half.view, half.frame, ratio);
		expect(r.x + r.w).toBeGreaterThan(0.71);
		expect(r.x + r.w).toBeLessThan(0.99);
		const inside = pushEdges(frame, view, ratio, stage, { top: true }, 0, 50);
		expect(inside.view).toEqual(view);
		expect(inside.frame).toEqual(dragEdges(frame, view, ratio, stage, { top: true }, 0, 50));
	});
});

test('containRect: a portrait page in a wide box leaves room on both sides', () => {
	const shown = containRect(0.75, 1.5);
	expect(shown).toEqual({ x: -0.5, y: 0, w: 2, h: 1 });
	// The whole page is the middle half of the box.
	expect(within(WHOLE, shown)).toEqual({ x: 0.25, y: 0, w: 0.5, h: 1 });
});
