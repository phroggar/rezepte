import { describe, expect, it } from 'vitest';
import type { PreviewItem, ShoppingItem, ShoppingList } from '#lib/api/shopping.js';
import { commitText, mergeCaption, previewRows } from './preview';
import { rowsOf } from './rows';

const item = (over: Partial<ShoppingItem> & { id: string }): ShoppingItem => ({
	entryId: null,
	name: 'Zwiebeln',
	nameKey: 'zwiebel',
	quantity: null,
	unit: null,
	note: null,
	group: null,
	department: 'produce',
	addedBy: null,
	checked: false,
	checkedBy: null,
	...over
});

const list = (items: ShoppingItem[]): ShoppingList => ({
	id: 'l',
	name: 'Woche',
	createdBy: 'u',
	createdAt: '',
	updatedAt: '',
	revision: 0,
	openCount: 0,
	doneCount: 0,
	entries: [],
	items,
	owner: { id: 'u', displayName: 'U', color: 'clay', avatarId: null },
	members: [],
	pending: []
});

const preview = (over: Partial<PreviewItem>): PreviewItem => ({
	name: 'Zwiebeln',
	nameKey: 'zwiebel',
	quantity: null,
	unit: null,
	note: null,
	department: 'produce',
	...over
});

/** Four onions on the list, two by two. */
const onions = list([
	item({ id: 'a', quantity: 2, unit: 'Stück' }),
	item({ id: 'b', quantity: 2, unit: 'Stück' })
]);

/** The list after the import read `commitText` back: one free item per ticked row. */
const committed = (l: ShoppingList, items: PreviewItem[]) =>
	list([...l.items, ...items.map((p, i) => item({ ...p, id: `new${i}` }))]);

describe('mergeCaption', () => {
	it('sums onto an open row', () => {
		const [row] = previewRows([preview({ quantity: 2, unit: 'Stück' })]);
		expect(mergeCaption(onions, row, [row])).toEqual({
			kind: 'sum',
			add: '2 Stück',
			have: '4 Stück',
			total: '6 Stück'
		});
	});

	it('makes every row new for a list not made yet', () => {
		const [row] = previewRows([preview({ quantity: 2, unit: 'Stück' })]);
		expect(mergeCaption(null, row, [row]).kind).toBe('new');
	});

	it('reopens a ticked row', () => {
		const milk = list([
			item({ id: 'm', name: 'Milch', nameKey: 'milch', quantity: 1, unit: 'l', checked: true })
		]);
		const [row] = previewRows([
			preview({ name: 'Milch', nameKey: 'milch', quantity: 1, unit: 'l' })
		]);
		expect(mergeCaption(milk, row, [row])).toEqual({ kind: 'reopen', add: '1 l', have: '1 l' });
	});

	it('unit mismatch has no total', () => {
		const [row] = previewRows([preview({ quantity: 200, unit: 'g' })]);
		const caption = mergeCaption(onions, row, [row]);
		expect(caption).toEqual({ kind: 'mixed', add: '200 g', have: '4 Stück' });
		expect(caption.total).toBeUndefined();
	});

	it('a ticked row in another unit leaves a row that sums its total', () => {
		const rows = previewRows([
			preview({ quantity: 1, unit: 'Stück' }),
			preview({ quantity: 200, unit: 'g' })
		]);
		expect(mergeCaption(onions, rows[0], rows).kind).toBe('sum');
		expect(mergeCaption(onions, rows[1], rows).kind).toBe('mixed');
	});

	it('no amount has no total', () => {
		const [row] = previewRows([preview({})]);
		expect(mergeCaption(onions, row, [row])).toEqual({ kind: 'none', add: '', have: '4 Stück' });
	});

	it('different key is its own line', () => {
		const [row] = previewRows([
			preview({ name: 'rote Zwiebeln', nameKey: 'rote zwiebel', quantity: 2 })
		]);
		expect(mergeCaption(onions, row, [row])).toEqual({
			kind: 'own-line',
			add: '2',
			department: 'produce',
			other: 'Zwiebeln'
		});
	});

	it('new row names its department', () => {
		const [row] = previewRows([
			preview({ name: 'Brot', nameKey: 'brot', quantity: 1, unit: 'Laib', department: 'bakery' })
		]);
		expect(mergeCaption(onions, row, [row])).toEqual({
			kind: 'new',
			add: '1 Laib',
			department: 'bakery'
		});
	});

	it('totals equal rowsOf after commit', () => {
		const rows = previewRows([
			preview({ quantity: 2, unit: 'Stück' }),
			preview({ quantity: 1, unit: 'Stück' }),
			preview({ name: 'Mehl', nameKey: 'mehl', quantity: 1, unit: 'kg', department: 'pantry' }),
			preview({ quantity: 100, unit: 'g' })
		]);
		rows[3].pick = 'off';
		const base = list([
			...onions.items,
			item({
				id: 'f',
				name: 'Mehl',
				nameKey: 'mehl',
				quantity: 500,
				unit: 'g',
				department: 'pantry'
			})
		]);
		const after = committed(
			base,
			rows.filter((r) => r.pick === 'on')
		);
		for (const row of rows.filter((r) => r.pick === 'on')) {
			const caption = mergeCaption(base, row, rows);
			const [shown] = rowsOf(
				after,
				after.items.filter((i) => i.nameKey === row.nameKey)
			);
			expect(caption.total).toBe(shown.total);
		}
		expect(mergeCaption(base, rows[0], rows).total).toBe('7 Stück');
		expect(mergeCaption(base, rows[2], rows).total).toBe('1 ½ kg');
	});
});

describe('commitText', () => {
	it('commitText skips unticked and nameless', () => {
		const rows = previewRows([
			preview({ quantity: 2, unit: 'Stück' }),
			preview({
				name: 'Petersilie',
				nameKey: 'petersilie',
				quantity: 1,
				unit: 'Bund',
				note: 'glatt'
			}),
			preview({ name: 'Milch', nameKey: 'milch' }),
			preview({ name: 'Brot', nameKey: 'brot' })
		]);
		rows[2].pick = 'off';
		rows[3].name = ' ';
		expect(commitText(rows)).toBe('2 Stück Zwiebeln\n1 Bund Petersilie, glatt');
	});
});
