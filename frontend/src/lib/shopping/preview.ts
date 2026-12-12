import type { Department, PreviewItem, ShoppingItem, ShoppingList } from '#lib/api/shopping.js';
import type { Proposal } from '#lib/refine/bulk.js';
import { amountText, amountsText, itemLine, rowsOf, sumByUnit } from './rows';

/**
 * One item of the list preview: the service's reading of a line, as a
 * proposal to add (`pick` 'on' while ticked), with what it was before the
 * member's edit (`original`).
 */
export type PreviewRow = PreviewItem &
	Proposal & { kind: 'add'; edited: boolean; original: PreviewItem };

/** The rows of a preview answer, every one ticked. */
export const previewRows = (items: PreviewItem[]): PreviewRow[] =>
	items.map((item, i) => ({
		...item,
		id: `p${i}`,
		kind: 'add',
		pick: 'on',
		touched: false,
		valid: true,
		edited: false,
		original: { ...item }
	}));

/**
 * What adding a row does to the list, by the list's own rules (`rowsOf`):
 * - `sum`: it adds up with the open row of its key, `total` after;
 * - `reopen`: that row is ticked off, and the item sets it open again;
 * - `mixed`: the row keeps its amounts beside the new one, no total;
 * - `none`: the item has no amount, so the row loses its total;
 * - `own-line`: no row of its key, but one whose name it ends in (`other`);
 * - `new`: a row of its own under `department`.
 *
 * `add` is the item's amount, `have` what the row holds now. `rows` are
 * all of the preview's rows: the ticked ones of the same key add up together.
 */
type MergeCaption = {
	kind: 'sum' | 'reopen' | 'mixed' | 'none' | 'own-line' | 'new';
	add: string;
	have?: string;
	total?: string;
	department?: Department;
	other?: string;
};

/** A preview row as the list item the import would make of it. */
const asItem = (row: PreviewItem, id: string): ShoppingItem => ({
	id,
	entryId: null,
	name: row.name,
	nameKey: row.nameKey,
	quantity: row.quantity,
	unit: row.unit,
	note: row.note,
	group: null,
	department: row.department,
	addedBy: null,
	checked: false,
	checkedBy: null
});

/** `list` is null for a list not made yet: every row is new. */
export function mergeCaption(
	list: ShoppingList | null,
	row: PreviewRow,
	rows: PreviewRow[]
): MergeCaption {
	const add = amountText(row.quantity, row.unit ?? '');
	const have = list?.items.filter((i) => i.nameKey === row.nameKey) ?? [];
	if (!list || have.length === 0) {
		const near =
			list && rowsOf(list, list.items).find((r) => !r.checked && row.nameKey.endsWith(` ${r.key}`));
		return near
			? { kind: 'own-line', add, department: row.department, other: near.name }
			: { kind: 'new', add, department: row.department };
	}
	const open = have.filter((i) => !i.checked);
	if (open.length === 0) return { kind: 'reopen', add, have: amountsText(have) };
	if (row.quantity === null) return { kind: 'none', add, have: amountsText(open) };
	const mine = rows.filter(
		(r) => r === row || (r.pick === 'on' && r.valid !== false && r.nameKey === row.nameKey)
	);
	const added = mine.map((r, i) => asItem(r, `preview-${i}`));
	const [after] = rowsOf(list, [...have, ...added]);
	// A unit the row has no amount in stands beside its amounts, not in its
	// sum; an item of the row without an amount leaves it no total at all.
	const apart = sumByUnit([...open, asItem(row, 'preview')]).length > sumByUnit(open).length;
	if (!after.total || apart) return { kind: 'mixed', add, have: amountsText(open) };
	return { kind: 'sum', add, have: amountsText(open), total: after.total };
}

/** The ticked, named rows as list text for `import-into-shopping-list`, one line each. */
export const commitText = (rows: PreviewRow[]): string =>
	rows
		.filter((r) => r.pick === 'on' && r.name.trim() !== '')
		.map(itemLine)
		.join('\n');
