import type {
	Department,
	ListPerson,
	PlanRef,
	ShoppingEntry,
	ShoppingItem,
	ShoppingList
} from '#lib/api/shopping.js';
import { getLocalTimeZone, today } from '@internationalized/date';
import { dayNames, mondayOf } from '#lib/mealplan/week.js';
import { getLocale, type Locale } from '#lib/paraglide/runtime.js';
import { formatQuantity } from '#lib/recipe/format.js';
import { dimensionOf, fromBase, toBase } from '#lib/recipe/measures.js';
import { holderNames } from '#lib/user/holders.js';
import { DEPARTMENTS } from './departments';
import type { ListView } from './view.svelte';

export type Source = {
	itemId: string;
	/** Formatted quantity and unit; '' if none. */
	amount: string;
	/** Title of the entry the item came from; null for a free item. */
	recipe: string | null;
	/** The plan the recipe came from: a department row marks it with the plan's icon and names it to a screen reader. */
	plan: PlanRef | null;
	/** Who typed a free item in, so the row can show their mark and the page say "by you". */
	addedBy: ListPerson | null;
	/**
	 * `addedBy` the way the people on the list call them: the first name, the full
	 * name when two people on the list share it (`holderNames`).
	 */
	addedByName: string | null;
	note: string | null;
	/** A free item whose adder's account is gone. */
	formerMember: boolean;
	/** Its items are ticked though the row is not (ticked by recipe): shown struck through, left out of `total`. */
	checked: boolean;
};

export type Row = {
	key: string;
	name: string;
	itemIds: string[];
	/** One per recipe (or per person who typed it in) and unit, amounts added up. */
	sources: Source[];
	/**
	 * What is still to buy, added up per unit ("3 Stück", "2 Stück + 200 g");
	 * '' when nothing has an amount, or when an item without one would hide in the sum.
	 */
	total: string;
	/** All items checked. */
	checked: boolean;
	/** Another device just ticked all of it (`ListState.shown`): shown ticked in its place a moment. */
	lingering: boolean;
	/** Who ticked its items, each person once. */
	checkedBy: ListPerson[];
};

/** What a planned day is read against: the reader's language and today. */
export type Now = { locale: Locale; today: string };

const now = (): Now => ({ locale: getLocale(), today: today(getLocalTimeZone()).toString() });

/**
 * The day a planned entry is for: "Mi" / "Wed" in this week, with the date
 * beyond it ("Mi 25." / "Wed 25"); null for one added by hand or from the tray.
 */
export function plannedDay(entry: ShoppingEntry, at: Now = now()): string | null {
	if (!entry.planDay) return null;
	const names = dayNames(entry.planDay, at.locale);
	return mondayOf(entry.planDay) === mondayOf(at.today)
		? names.weekday
		: `${names.weekday} ${names.number}`;
}

/** "Mi · Curry": an entry's title after its planned day, when it has one. */
export function entryTitle(entry: ShoppingEntry, at: Now = now()): string {
	const day = plannedDay(entry, at);
	return day ? `${day} · ${entry.title}` : entry.title;
}

/** "2 Stück", "500 g", "2"; '' without an amount or unit. */
export const amountText = (quantity: number | null, unit: string) =>
	[formatQuantity(quantity), unit].filter(Boolean).join(' ');

/** The amounts of `items` summed by unit ("2 Stück + 200 g"); those without one left out. */
export const amountsText = (items: { quantity: number | null; unit: string | null }[]) =>
	sumByUnit(items.filter((i) => i.quantity !== null))
		.map((sum) => amountText(sum.quantity, sum.unit))
		.filter(Boolean)
		.join(' + ');

/** One line of list text: the amount, the name, then the notes after a comma. */
const textLine = (amount: string, name: string, notes: string) => {
	const line = [amount, name].filter(Boolean).join(' ');
	return notes ? `${line}, ${notes}` : line;
};

/**
 * One item as a line of list text ("1 Bund Petersilie, glatt"), the line
 * `listText` writes for a row, which the list import reads back as this item.
 */
export const itemLine = (item: {
	quantity: number | null;
	unit: string | null;
	name: string;
	note: string | null;
}): string => textLine(amountText(item.quantity, item.unit ?? ''), item.name, item.note ?? '');

/**
 * The key amounts add up under: a weight with a weight and a volume with a
 * volume whatever their unit, pieces with pieces (a bare number counts
 * pieces), anything else when spelled alike, case ignored. An item without
 * an amount never joins one with ("Eier" + "2 Eier" stay apart).
 */
function unitKey(item: { quantity: number | null; unit: string | null }) {
	const key = dimensionOf(item.unit) ?? (item.unit ?? '').trim().toLowerCase();
	return `${item.quantity === null ? '?' : ''}${key}`;
}

/**
 * Adds up quantities per `unitKey`, in first-seen order. Weights and volumes
 * read in the unit that suits the sum ("100 ml" + "2 l" is "2.1 l"); pieces
 * round up, since nobody buys a quarter egg; other units stay as written.
 */
export function sumByUnit(parts: { quantity: number | null; unit: string | null }[]) {
	const sums = new Map<string, { quantity: number | null; unit: string }>();
	for (const p of parts) {
		const unit = (p.unit ?? '').trim();
		const base = p.quantity === null ? null : toBase(p.quantity, unit);
		const sum = sums.get(unitKey(p));
		if (!sum) sums.set(unitKey(p), { quantity: base, unit });
		else {
			if (base !== null) sum.quantity = (sum.quantity ?? 0) + base;
			sum.unit ||= unit;
		}
	}
	return [...sums.values()].map(({ quantity, unit }) => {
		const dimension = dimensionOf(unit);
		if (quantity === null || !dimension) return { quantity, unit };
		if (dimension === 'count') return { quantity: Math.ceil(quantity - 1e-9), unit };
		return fromBase(quantity, dimension);
	});
}

/** Each person on the list (and each adder since gone from it) by `holderNames`, keyed by id. */
function namesOf(list: ShoppingList): Map<string, string> {
	const people = new Map<string, ListPerson>();
	for (const p of [list.owner, ...list.members, ...list.items.map((i) => i.addedBy)]) {
		if (p && !people.has(p.id)) people.set(p.id, p);
	}
	const all = [...people.values()];
	const names = holderNames(all);
	return new Map(all.map((p, i) => [p.id, names[i]]));
}

/** The list's rows for `items`, merged by `nameKey` as every view merges them. */
export function rowsOf(list: ShoppingList, items: ShoppingItem[], at: Now = now()): Row[] {
	const names = namesOf(list);
	const titles = new Map(list.entries.map((e) => [e.id, entryTitle(e, at)]));
	const plans = new Map(list.entries.filter((e) => e.planId).map((e) => [e.id, e]));
	// The same recipe added twice is one origin: its lines add up instead of repeating.
	const recipeOf = new Map(list.entries.map((e) => [e.id, e.recipeId ?? e.id]));
	const rows = new Map<string, { row: Row; items: ShoppingItem[] }>();
	for (const it of items) {
		let entry = rows.get(it.nameKey);
		if (!entry) {
			entry = {
				row: {
					key: it.nameKey,
					name: it.name,
					itemIds: [],
					sources: [],
					total: '',
					checked: true,
					lingering: false,
					checkedBy: []
				},
				items: []
			};
			rows.set(it.nameKey, entry);
		}
		const { row } = entry;
		row.itemIds.push(it.id);
		row.checked &&= it.checked;
		const by = it.checkedBy;
		if (by && !row.checkedBy.some((p) => p.id === by.id)) row.checkedBy.push(by);
		entry.items.push(it);
	}
	return [...rows.values()].map(({ row, items }) => {
		// One source per recipe (or adder) and unit: a recipe listing the same
		// ingredient in two groups, or added twice, reads as one amount.
		const origins = new Map<string, ShoppingItem[]>();
		for (const it of items) {
			const origin = it.entryId ? recipeOf.get(it.entryId) : `free:${it.addedBy?.id ?? ''}`;
			const key = `${origin}|${unitKey(it)}`;
			origins.set(key, [...(origins.get(key) ?? []), it]);
		}
		row.sources = [...origins.values()].map((group) => {
			const [first] = group;
			const [sum] = sumByUnit(group);
			const notes = [...new Set(group.map((i) => i.note).filter(Boolean))];
			return {
				itemId: first.id,
				amount: amountText(sum.quantity, sum.unit),
				recipe: first.entryId ? (titles.get(first.entryId) ?? null) : null,
				plan: (first.entryId && plans.get(first.entryId)) || null,
				addedBy: first.addedBy,
				addedByName: first.addedBy ? (names.get(first.addedBy.id) ?? null) : null,
				note: notes.length > 0 ? notes.join(', ') : null,
				formerMember: first.entryId === null && first.addedBy === null,
				checked: !row.checked && group.every((i) => i.checked)
			};
		});
		// An open row adds up what is still open; a done row, what was bought.
		const counted = row.checked ? items : items.filter((i) => !i.checked);
		row.total = counted.some((i) => i.quantity === null) ? '' : amountsText(counted);
		row.lingering = items.some((i) => i.lingering) && items.every((i) => i.checked || i.lingering);
		return row;
	});
}

/**
 * The plans the reader is in that the list's items named `key` came from,
 * each once, whichever view the row was tapped in: "Haben wir immer" on a
 * list item acts on these only. "Mein Plan" first, then by name.
 */
export function stapleOrigins(list: ShoppingList, key: string): PlanRef[] {
	const entries = new Map(list.entries.map((e) => [e.id, e]));
	const out = new Map<string, PlanRef>();
	for (const it of list.items) {
		const e = it.nameKey === key && it.entryId ? entries.get(it.entryId) : undefined;
		if (e?.planId && e.planMember && !out.has(e.planId)) out.set(e.planId, e);
	}
	return [...out.values()].sort(
		(a, b) =>
			Number(b.planPersonal) - Number(a.planPersonal) ||
			(a.planName ?? '').localeCompare(b.planName ?? '', getLocale())
	);
}

/** Open rows by department, in aisle order; empty departments are omitted. */
export function groupByDepartment(
	list: ShoppingList,
	at: Now = now()
): { department: Department; rows: Row[] }[] {
	return DEPARTMENTS.map((department) => ({
		department,
		rows: rowsOf(
			list,
			list.items.filter((i) => i.department === department),
			at
		).filter((r) => !r.checked)
	})).filter((g) => g.rows.length > 0);
}

export function checkedRows(list: ShoppingList, at: Now = now()): Row[] {
	return rowsOf(list, list.items, at).filter((r) => r.checked);
}

/**
 * Every ticked item, merged by name - the recipe view's "Done", where each
 * item shows its own tick, so a half-ticked name still lists its ticked part.
 */
export function tickedItemRows(list: ShoppingList, at: Now = now()): Row[] {
	return rowsOf(
		list,
		list.items.filter((i) => i.checked),
		at
	);
}

/**
 * One group per entry in list order, with its planned day (`plannedDay`), free
 * items last under `entry: null` (omitted when none).
 */
export function groupByRecipe(
	list: ShoppingList,
	at: Now = now()
): { entry: ShoppingEntry | null; day: string | null; rows: Row[] }[] {
	const groups: { entry: ShoppingEntry | null; day: string | null; rows: Row[] }[] =
		list.entries.map((entry) => ({
			entry,
			day: plannedDay(entry, at),
			rows: rowsOf(
				list,
				list.items.filter((i) => i.entryId === entry.id),
				at
			)
		}));
	const free = rowsOf(
		list,
		list.items.filter((i) => i.entryId === null),
		at
	);
	// Every entry stays, even without items, so it can still be rescaled or removed.
	if (free.length > 0) groups.push({ entry: null, day: null, rows: free });
	return groups;
}

/**
 * The open rows as plain text, one row per line in aisle order: amounts, the
 * name, then the notes of the open items after a comma ("5 Stück Zwiebeln",
 * "2 Stück + 200 g Zwiebeln", "1 Bund Petersilie, glatt"), the shape
 * `shoppingList` copies from a recipe, so to-do apps turn each line into one
 * item and the list import reads it back. A row mixing items with and without
 * an amount has no `total`; the amounts that exist stand in for it.
 */
export function listText(list: ShoppingList): string {
	return groupByDepartment(list)
		.flatMap((g) => g.rows)
		.map((row) => {
			const open = list.items.filter((i) => row.itemIds.includes(i.id) && !i.checked);
			const amount = row.total || amountsText(open);
			const notes = [...new Set(open.map((i) => i.note).filter(Boolean))].join(', ');
			return textLine(amount, row.name, notes);
		})
		.join('\n');
}

/**
 * What both list pages show of a list: the department groups, the recipe
 * groups, "Done" for the current view (the recipe view shows each item's own
 * tick, so its "Done" holds every ticked item) and the counts of the
 * department view's rows, so "n open · m done" agrees with "Done · m" and the
 * overview card.
 */
export function listViews(list: ShoppingList, view: ListView, at: Now = now()) {
	const departments = groupByDepartment(list, at);
	const doneRows = checkedRows(list, at);
	return {
		departments,
		recipes: groupByRecipe(list, at),
		done: view === 'department' ? doneRows : tickedItemRows(list, at),
		openRows: departments.reduce((n, g) => n + g.rows.length, 0),
		doneRows: doneRows.length
	};
}
