/**
 * The scan screen's layout and step math, apart from its component so it
 * can be tested: every function is pure, and `ScanScreen.svelte` only
 * measures and draws.
 */

/** The side column's narrowest width once the recipe has the room. */
export const SIDE = 248;
/**
 * The side column under a refine's four-cell tally (its words and three
 * kinds of change): the widest labels, English or German, fit at `px-2.5`.
 */
export const WIDE_SIDE = 268;
/** The frame's mat and rim on both sides together. */
const EDGES = 22;
/** The card never narrower than its head's line, on a tablet too. */
export const CARD_MIN = 320;
export const GUTTER = 20;
/** The phone card's head: two lines of what to expect, later the tally. */
export const PEEK = 64;
/** The phone card with its 60 px head and two full lines of its body (70 px with its padding). */
export const BODY = 142;

/**
 * The desktop photo column hugging the page on the stage: as wide as the
 * page at the stage's height (less the foot under it), at most 60 % of the
 * room and leaving the card `CARD_MIN`, never under `SIDE`.
 */
export function huggingWidth(o: {
	stageHeight: number;
	/** The pages and the tally under the frame; 0 without them. */
	foot: number;
	/** The shown page's width over its height. */
	ratio: number;
	room: number;
}): number {
	return Math.floor(
		Math.max(
			SIDE,
			Math.min(
				(o.stageHeight - o.foot - EDGES) * o.ratio + EDGES,
				o.room * 0.6,
				o.room - GUTTER - CARD_MIN
			)
		)
	);
}

/** The column beside the recipe: hugging still, within `SIDE` and 40 % of the room. */
export const sideWidth = (hugging: number, room: number): number =>
	Math.floor(Math.max(SIDE, Math.min(hugging, room * 0.4)));

/** The phone's frame around the tallest page: the stage's height at most. */
export const phoneFrameHeight = (width: number, height: number, tallest: number): number =>
	Math.min(height, (width - EDGES) / tallest + EDGES);

/**
 * The phone card at rest: under the photo where the room holds its head and
 * two lines (`BODY`); else its head alone (`peek`), where that fits or once
 * the AI works; else nothing.
 */
export const restingHeight = (under: number, peek: number, writing: boolean): number =>
	under >= BODY ? under : under >= PEEK || writing ? peek : 0;

/**
 * The phone card risen over the photo: seven tenths of the stage, and on a
 * short stage enough for two lines of its body, never under its rest.
 */
export const raisedHeight = (height: number, resting: number): number =>
	Math.max(resting, Math.min(height, Math.max(BODY, Math.round(height * 0.7))));

export type StepState = '' | 'now' | 'done' | 'stuck';
/** A step of the scan: what it is (`look` and `write` are the AI's) and how it stands. */
type ScanStep = { kind: 'look' | 'read' | 'write' | 'done'; state: StepState };

/**
 * The connected steps for a run: photo mode looks and writes; text mode
 * reads, then writes; the member's own text is only written; without a
 * mode the text is only read. Each ends in done.
 */
export function scanSteps(o: {
	mode: 'photo' | 'text' | null;
	typed: boolean;
	phase: 'reading' | 'writing' | 'done' | 'failed';
	outcome: 'retry' | 'no-text' | null;
	/** Text recognition has finished. */
	read: boolean;
	/** The AI has begun to write. */
	writes: boolean;
}): ScanStep[] {
	const done = o.phase === 'done';
	const failed = o.phase === 'failed';
	const end: ScanStep = { kind: 'done', state: done ? 'done' : '' };
	if (o.mode === 'photo') {
		return [
			{ kind: 'look', state: o.writes || done ? 'done' : failed ? 'stuck' : 'now' },
			{
				kind: 'write',
				state: done ? 'done' : failed && o.writes ? 'stuck' : o.writes ? 'now' : ''
			},
			end
		];
	}
	const write: ScanStep = {
		kind: 'write',
		state: done
			? 'done'
			: failed && o.outcome === 'retry'
				? 'stuck'
				: o.phase === 'writing' || (o.typed && !failed)
					? 'now'
					: ''
	};
	// The member's own text needs no reading: the AI writes from the start.
	if (o.typed) return [write, end];
	const read: ScanStep = {
		kind: 'read',
		state: o.outcome === 'no-text' ? 'stuck' : o.read ? 'done' : 'now'
	};
	if (!o.mode) return [read, end];
	return [read, write, end];
}
