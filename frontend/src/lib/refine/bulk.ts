/**
 * The review's bulk rule, shared by the recipe refine and the list preview:
 * one button takes every safe proposal, and its counterpart puts back only
 * what that button changed.
 */

/**
 * An add is 'on' or 'off', a change 'old' or 'new', a delete 'keep' or
 * 'remove'; a related add with the row it may replace is 'old', 'new'
 * (the add instead of the row) or 'both'.
 */
export type Pick = 'old' | 'new' | 'keep' | 'remove' | 'on' | 'off' | 'both';

export type Proposal = {
	id: string;
	kind: 'add' | 'change' | 'delete' | 'related';
	pick: Pick;
	/** The member chose on this pair by hand. */
	touched: boolean;
	/** False for an add that cannot be taken as it stands (a list item without a name). */
	valid?: boolean;
	/** An add that sums onto a row already there (the list's merge): counted as merged, not new. */
	merges?: boolean;
};

/** What `takeAll` changed, each to its value before. */
export type Undo = Map<string, Pick>;

/**
 * The pick "Take all" sets; a deletion has none, and a related add is
 * taken without its row's removal: "Both", or "New" where it already is.
 */
const taken = (p: Proposal): Pick | null => {
	if (p.kind === 'related') return p.pick === 'new' ? 'new' : 'both';
	return p.kind === 'add' ? 'on' : p.kind === 'change' ? 'new' : null;
};

/** Ticks every add and picks "New" on every change; never a deletion, never marks touched. */
export function takeAll(ps: Proposal[]): Undo {
	const undo: Undo = new Map();
	for (const p of ps) {
		const to = taken(p);
		if (to && p.pick !== to) {
			undo.set(p.id, p.pick);
			p.pick = to;
		}
	}
	return undo;
}

/**
 * Puts back what `takeAll` changed and the member has not chosen on since
 * (`noteHand` drops those from `undo`; a pick that moved away is kept too).
 */
export function takeNone(ps: Proposal[], undo: Undo): void {
	for (const p of ps) {
		const before = undo.get(p.id);
		if (before !== undefined && p.pick === taken(p)) p.pick = before;
	}
	undo.clear();
}

/** Each proposal's pick now, to tell later which ones the member changed. */
export function picks(ps: Proposal[]): Map<string, Pick> {
	return new Map(ps.map((p) => [p.id, p.pick]));
}

/**
 * Notes the member's own choices since `seen`: a proposal picked by hand
 * after "Take all" leaves `undo`, so "None" keeps it, even when the hand
 * put it back on what "Take all" had set. Brings `seen` up to date.
 */
export function noteHand(ps: Proposal[], undo: Undo, seen: Map<string, Pick>): void {
	for (const p of ps) {
		if (seen.get(p.id) !== p.pick) undo.delete(p.id);
		seen.set(p.id, p.pick);
	}
}

/** Every safe proposal is taken, so the bulk button offers "None". */
export function allTaken(ps: Proposal[]): boolean {
	return ps.every((p) => {
		const to = taken(p);
		return to === null || p.pick === to;
	});
}

/**
 * The review's summary: what is taken by kind, and what stays; a delete
 * left kept counts as `kept`. A related add counts as a change on "New",
 * which replaces the row, and as an add on "Both".
 */
export function counts(ps: Proposal[]) {
	let added = 0;
	let merged = 0;
	let changed = 0;
	let removed = 0;
	let kept = 0;
	let left = 0;
	let unchosen = 0;
	for (const p of ps) {
		if (p.kind === 'add') {
			if (p.valid === false) continue;
			if (p.pick === 'on') {
				if (p.merges) merged++;
				else added++;
			} else left++;
		} else if (p.pick === 'both') {
			added++;
		} else if (p.pick === 'new' || p.pick === 'remove') {
			if (p.kind !== 'delete') changed++;
			else removed++;
		} else if (p.kind === 'delete') {
			kept++;
		} else if (!p.touched) {
			unchosen++;
		}
	}
	return {
		taken: added + merged + changed + removed,
		total: ps.length,
		added,
		merged,
		changed,
		removed,
		kept,
		left,
		unchosen
	};
}

/**
 * The proposals by kind as the review's tally first names them: what is
 * taken new or changed, and every removal, kept ones too. The refine's wait
 * counts the same, so its done step announces what the review shows.
 */
export function tally(ps: Proposal[]) {
	const c = counts(ps);
	return { added: c.added + c.merged, changed: c.changed, removed: c.removed + c.kept };
}
