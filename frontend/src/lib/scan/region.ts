/**
 * The part of a scanned page that OCR and the AI read: a frame over the
 * photo, as in a phone's photo crop. The photo zooms and pans under the
 * frame, the frame's edges move, and the region is what lies inside the
 * frame, as fractions of the upright page whatever the zoom.
 *
 * The page is measured in units of its own height: it is `ratio` wide and
 * 1 high, so a view's `s` is the photo's height on the stage in px.
 */
import type { Rect } from '#lib/images/focus.js';

/** x and y place the top-left corner, w and h the size, as fractions of the page. */
export type Region = Rect;

/** The least width and height of a region: the service's `image.MinRegion` (held to it by a test). */
export const MIN_REGION = 0.1;
/** How far the photo zooms in past fitting the stage. */
export const MAX_ZOOM = 6;
/** The frame's least side on the stage, in px, so its handles stay apart. */
export const MIN_FRAME = 64;

/** The stage in px, and the room kept around the frame for its handles. */
export type Stage = { w: number; h: number; pad: number };
/** Where the photo sits: its height `s` and its top-left corner, in stage px. */
export type View = { s: number; x: number; y: number };
/** The frame in stage px. */
export type Box = { l: number; t: number; w: number; h: number };
export type Edges = { left?: boolean; right?: boolean; top?: boolean; bottom?: boolean };

export const WHOLE: Region = { x: 0, y: 0, w: 1, h: 1 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Whether `r` is the whole page, give or take the browser's rounding. */
export function isWhole(r: Region | null | undefined): boolean {
	return !r || (r.x < 0.002 && r.y < 0.002 && r.w > 0.998 && r.h > 0.998);
}

function inner(stage: Stage) {
	return { w: Math.max(1, stage.w - 2 * stage.pad), h: Math.max(1, stage.h - 2 * stage.pad) };
}

/** The photo's height when the whole page fits the stage. */
function fitScale(ratio: number, stage: Stage): number {
	const room = inner(stage);
	return Math.min(room.w / ratio, room.h);
}

/**
 * The settled layout of `region`: the frame as large as the stage allows,
 * centered, and the photo zoomed to match.
 */
export function layout(region: Region, ratio: number, stage: Stage): { view: View; frame: Box } {
	const room = inner(stage);
	const rw = region.w * ratio;
	const s = Math.min(room.w / rw, room.h / region.h, fitScale(ratio, stage) * MAX_ZOOM);
	const w = rw * s;
	const h = region.h * s;
	const l = (stage.w - w) / 2;
	const t = (stage.h - h) / 2;
	return { frame: { l, t, w, h }, view: { s, x: l - region.x * ratio * s, y: t - region.y * s } };
}

/** What lies inside the frame, as fractions of the page. */
export function regionOf(view: View, frame: Box, ratio: number): Region {
	const pw = ratio * view.s;
	const x = clamp((frame.l - view.x) / pw, 0, 1);
	const y = clamp((frame.t - view.y) / view.s, 0, 1);
	return { x, y, w: Math.min(1 - x, frame.w / pw), h: Math.min(1 - y, frame.h / view.s) };
}

/**
 * How far the photo may zoom under `frame`: out until it just covers the
 * frame, in until the region would be smaller than `MIN_REGION` or the
 * photo past `MAX_ZOOM`.
 */
function scales(frame: Box, ratio: number, stage: Stage) {
	const lo = Math.max(frame.w / ratio, frame.h);
	const hi = Math.min(
		fitScale(ratio, stage) * MAX_ZOOM,
		frame.w / (ratio * MIN_REGION),
		frame.h / MIN_REGION
	);
	return { lo, hi: Math.max(lo, hi) };
}

/** `view` zoomed within its bounds and pushed back so the photo covers the frame. */
export function clampView(view: View, frame: Box, ratio: number, stage: Stage): View {
	const { lo, hi } = scales(frame, ratio, stage);
	const s = clamp(view.s, lo, hi);
	return {
		s,
		x: clamp(view.x, frame.l + frame.w - ratio * s, frame.l),
		y: clamp(view.y, frame.t + frame.h - s, frame.t)
	};
}

/** Zooms by `factor`, keeping the photo's point under stage point (px, py) in place. */
export function zoomAt(
	view: View,
	frame: Box,
	ratio: number,
	stage: Stage,
	factor: number,
	px: number,
	py: number
): View {
	const { lo, hi } = scales(frame, ratio, stage);
	const s = clamp(view.s * factor, lo, hi);
	const k = s / view.s;
	return clampView(
		{ s, x: px - (px - view.x) * k, y: py - (py - view.y) * k },
		frame,
		ratio,
		stage
	);
}

export function pan(
	view: View,
	frame: Box,
	ratio: number,
	stage: Stage,
	dx: number,
	dy: number
): View {
	return clampView({ ...view, x: view.x + dx, y: view.y + dy }, frame, ratio, stage);
}

/** A double tap: zoomed in, back out to just covering the frame; else in to twice that, at (px, py). */
export function toggleZoom(
	view: View,
	frame: Box,
	ratio: number,
	stage: Stage,
	px: number,
	py: number
): View {
	const { lo } = scales(frame, ratio, stage);
	const to = view.s > lo * 1.05 ? lo : lo * 2;
	return zoomAt(view, frame, ratio, stage, to / view.s, px, py);
}

/**
 * The frame `from` with `edges` moved by (dx, dy): kept on the stage and on
 * the photo, and at least `MIN_FRAME` px and `MIN_REGION` of the page.
 */
export function dragEdges(
	from: Box,
	view: View,
	ratio: number,
	stage: Stage,
	edges: Edges,
	dx: number,
	dy: number
): Box {
	const pw = ratio * view.s;
	const minW = Math.max(MIN_FRAME, MIN_REGION * pw);
	const minH = Math.max(MIN_FRAME, MIN_REGION * view.s);
	const x0 = Math.max(stage.pad, view.x);
	const x1 = Math.min(stage.w - stage.pad, view.x + pw);
	const y0 = Math.max(stage.pad, view.y);
	const y1 = Math.min(stage.h - stage.pad, view.y + view.s);
	let l = from.l;
	let r = from.l + from.w;
	let t = from.t;
	let b = from.t + from.h;
	if (edges.left) l = Math.min(r - minW, Math.max(x0, l + dx));
	if (edges.right) r = Math.max(l + minW, Math.min(x1, r + dx));
	if (edges.top) t = Math.min(b - minH, Math.max(y0, t + dy));
	if (edges.bottom) b = Math.max(t + minH, Math.min(y1, b + dy));
	return { l, t, w: r - l, h: b - t };
}

/**
 * An edge drag that may zoom out, as in a phone's photo crop: `edges` of
 * the frame `from` moved by (dx, dy) over the photo at `view`, both as the
 * drag began. Where a zoomed photo runs on past the stage, an edge pushed
 * into the stage's pad zooms the photo out about the opposite side, so the
 * edge reaches further along the page: across the pad, from where it was
 * to the photo's own edge. Every region can so reach every edge of the page.
 */
export function pushEdges(
	from: Box,
	view: View,
	ratio: number,
	stage: Stage,
	edges: Edges,
	dx: number,
	dy: number
): { frame: Box; view: View } {
	const { pad } = stage;
	let v = view;
	// Zooms by k about (ax, ay): the anchor stays where it is.
	const zoom = (k: number, ax: number, ay: number) => {
		v = { s: v.s * k, x: ax - (ax - v.x) * k, y: ay - (ay - v.y) * k };
	};
	// How far into the pad `past` reaches, 0 to 1, and the k that brings the
	// photo's point at `at` from `toward` (its edge) `room` px in, to the pad.
	const into = (past: number) => Math.min(1, Math.max(0, past / pad));
	const cx = from.l + from.w / 2;
	const cy = from.t + from.h / 2;
	const r = from.l + from.w;
	const b = from.t + from.h;
	const pw = () => ratio * v.s;
	if (edges.left && from.l + dx < pad && v.x < pad) {
		const c = (pad - v.x) * (1 - into(pad - from.l - dx));
		zoom((r - pad) / (r - v.x - c), r, cy);
	}
	if (edges.right && r + dx > stage.w - pad && v.x + pw() > stage.w - pad) {
		const edge = stage.w - pad;
		const c = (v.x + pw() - edge) * (1 - into(r + dx - edge));
		zoom((edge - from.l) / (v.x + pw() - c - from.l), from.l, cy);
	}
	if (edges.top && from.t + dy < pad && v.y < pad) {
		const c = (pad - v.y) * (1 - into(pad - from.t - dy));
		zoom((b - pad) / (b - v.y - c), cx, b);
	}
	if (edges.bottom && b + dy > stage.h - pad && v.y + v.s > stage.h - pad) {
		const edge = stage.h - pad;
		const c = (v.y + v.s - edge) * (1 - into(b + dy - edge));
		zoom((edge - from.t) / (v.y + v.s - c - from.t), cx, from.t);
	}
	v = clampView(v, from, ratio, stage);
	return { view: v, frame: dragEdges(from, v, ratio, stage, edges, dx, dy) };
}

/**
 * The part of the photo an `object-fit: cover` box of `boxRatio` shows, at
 * `object-position` (px, py) given as fractions.
 */
export function coverRect(imageRatio: number, boxRatio: number, px = 0.5, py = 0.5): Rect {
	if (imageRatio > boxRatio) {
		const w = boxRatio / imageRatio;
		return { x: (1 - w) * px, y: 0, w, h: 1 };
	}
	const h = imageRatio / boxRatio;
	return { x: 0, y: (1 - h) * py, w: 1, h };
}

/**
 * The part of the page an `object-fit: contain` box of `boxRatio` shows:
 * the whole page and the room beside it, so it reaches past the page.
 */
export function containRect(imageRatio: number, boxRatio: number): Rect {
	if (imageRatio > boxRatio) {
		const h = imageRatio / boxRatio;
		return { x: 0, y: (1 - h) / 2, w: 1, h };
	}
	const w = boxRatio / imageRatio;
	return { x: (1 - w) / 2, y: 0, w, h: 1 };
}

/** `region` as fractions of `shown`, a part of the same page. */
export function within(region: Region, shown: Rect): Rect {
	return {
		x: (region.x - shown.x) / shown.w,
		y: (region.y - shown.y) / shown.h,
		w: region.w / shown.w,
		h: region.h / shown.h
	};
}

/** An `object-position` that keeps the region's middle in a cropped box: the box always shows that point. */
export function regionFocus(r: Region): string {
	return `${(r.x + r.w / 2) * 100}% ${(r.y + r.h / 2) * 100}%`;
}

/** A region drawn on a box showing `shown` of the page: cut to the box, with the sides it reaches. */
export type Frame = Rect & { top: boolean; right: boolean; bottom: boolean; left: boolean };

/**
 * `region` as fractions of a box that shows `shown` of the page, cut to the
 * box; a side within half a percent of the box's edge lies on it, so no
 * hairline floats beside the edge. Null when no part of it shows.
 */
export function frameIn(region: Region, shown: Rect): Frame | null {
	const r = within(region, shown);
	const snap = 0.005;
	const x0 = r.x <= snap ? 0 : r.x;
	const y0 = r.y <= snap ? 0 : r.y;
	const x1 = r.x + r.w >= 1 - snap ? 1 : r.x + r.w;
	const y1 = r.y + r.h >= 1 - snap ? 1 : r.y + r.h;
	if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
	return {
		x: x0,
		y: y0,
		w: x1 - x0,
		h: y1 - y0,
		top: y0 === 0,
		right: x1 === 1,
		bottom: y1 === 1,
		left: x0 === 0
	};
}

/** The form value the service reads: "x,y,w,h", "0,0,1,1" for the whole page. */
export function regionParam(r: Region | null | undefined): string {
	if (isWhole(r) || !r) return '0,0,1,1';
	return [r.x, r.y, r.w, r.h].map((v) => Math.round(v * 10000) / 10000).join(',');
}

/** The pixel rectangle tesseract reads of a `width`×`height` page. */
export function pixelRect(r: Region, width: number, height: number) {
	const left = Math.round(r.x * width);
	const top = Math.round(r.y * height);
	return {
		left,
		top,
		width: Math.max(1, Math.min(width - left, Math.round(r.w * width))),
		height: Math.max(1, Math.min(height - top, Math.round(r.h * height)))
	};
}
