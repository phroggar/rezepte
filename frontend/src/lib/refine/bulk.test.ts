import { describe, expect, it } from 'vitest';
import { allTaken, counts, noteHand, picks, takeAll, takeNone, type Proposal } from './bulk';

const add = (id: string, pick: 'on' | 'off' = 'on', valid?: boolean): Proposal => ({
	id,
	kind: 'add',
	pick,
	touched: false,
	...(valid === undefined ? {} : { valid })
});
const change = (id: string, pick: 'old' | 'new' = 'old', touched = false): Proposal => ({
	id,
	kind: 'change',
	pick,
	touched
});
const del = (id: string, pick: 'keep' | 'remove' = 'keep', touched = false): Proposal => ({
	id,
	kind: 'delete',
	pick,
	touched
});

describe('takeAll', () => {
	it('ticks adds and picks new, never remove', () => {
		const ps = [add('a', 'off'), change('c'), del('d')];
		takeAll(ps);
		expect(ps.map((p) => p.pick)).toEqual(['on', 'new', 'keep']);
		expect(ps.some((p) => p.touched)).toBe(false);
	});
});

describe('a related add', () => {
	const related = (pick: 'old' | 'new' | 'both'): Proposal => ({
		id: pick,
		kind: 'related',
		pick,
		touched: false
	});

	it('is taken on Both, a New left as it is, and put back by takeNone', () => {
		const ps = [related('old'), related('new'), related('both')];
		const undo = takeAll(ps);
		expect(ps.map((p) => p.pick)).toEqual(['both', 'new', 'both']);
		expect(allTaken(ps)).toBe(true);
		takeNone(ps, undo);
		expect(ps.map((p) => p.pick)).toEqual(['old', 'new', 'both']);
	});
});

describe('takeNone', () => {
	it('restores only what takeAll changed', () => {
		const ps = [add('a', 'off'), add('b'), change('c'), change('e', 'new')];
		const undo = takeAll(ps);
		expect([...undo.keys()]).toEqual(['a', 'c']);
		takeNone(ps, undo);
		expect(ps.map((p) => p.pick)).toEqual(['off', 'on', 'old', 'new']);
	});

	it('a hand choice after takeAll stays on takeNone', () => {
		const ps = [add('a', 'off'), change('c'), change('e')];
		const undo = takeAll(ps);
		ps[1].pick = 'old';
		ps[1].touched = true;
		takeNone(ps, undo);
		expect(ps.map((p) => p.pick)).toEqual(['off', 'old', 'old']);
		expect(ps[1].touched).toBe(true);
	});

	it('a hand flip back after takeAll stays on takeNone', () => {
		const ps = [add('a', 'off'), change('c'), change('e')];
		const undo = takeAll(ps);
		const seen = picks(ps);
		// The member flips "c" to Before and back to New, and unticks and
		// reticks "a": choices made by hand after "Take all".
		ps[1].pick = 'old';
		noteHand(ps, undo, seen);
		ps[1].pick = 'new';
		ps[0].pick = 'off';
		noteHand(ps, undo, seen);
		ps[0].pick = 'on';
		noteHand(ps, undo, seen);
		takeNone(ps, undo);
		expect(ps.map((p) => p.pick)).toEqual(['on', 'new', 'old']);
	});

	it('deletions never touched by either', () => {
		const ps = [del('d'), del('r', 'remove', true), change('c')];
		const undo = takeAll(ps);
		expect(undo.has('d')).toBe(false);
		takeNone(ps, undo);
		expect(ps.map((p) => p.pick)).toEqual(['keep', 'remove', 'old']);
	});
});

describe('allTaken', () => {
	it('reads every add ticked and every change on new, deletions aside', () => {
		expect(allTaken([add('a'), change('c', 'new'), del('d')])).toBe(true);
		expect(allTaken([add('a'), change('c')])).toBe(false);
	});
});

describe('counts', () => {
	it('counts footer', () => {
		const ps = [
			...Array.from({ length: 10 }, (_, i) => add(`a${i}`)),
			add('off', 'off'),
			change('c1', 'new', true),
			change('c2', 'new'),
			change('c3', 'old', true),
			...Array.from({ length: 6 }, (_, i) => change(`u${i}`)),
			del('d1', 'remove', true),
			del('d2')
		];
		expect(counts(ps)).toEqual({
			taken: 13,
			total: 22,
			added: 10,
			changed: 2,
			merged: 0,
			removed: 1,
			kept: 1,
			left: 1,
			unchosen: 6
		});
	});

	it('counts a list add onto an existing row as merged, not new', () => {
		const ps = [add('a'), { ...add('b'), merges: true }, { ...add('c', 'off'), merges: true }];
		expect(counts(ps)).toMatchObject({ taken: 2, added: 1, merged: 1, left: 1 });
	});

	it('nameless add counts in none', () => {
		const c = counts([add('a', 'on', false), add('b', 'off', false), add('c')]);
		expect(c).toMatchObject({ taken: 1, added: 1, left: 0 });
	});
});
