import type { Ingredient } from '#lib/api/recipes.js';
import type { RefineAnswer, RefineFields, RefineIngredient } from '#lib/api/refine.js';
import type { Pick } from '#lib/refine/bulk.js';
import { fieldLabel } from '#lib/refine/applied.js';
import type { Region } from '#lib/scan/region.js';
import {
	isBlank,
	isFilledRow,
	keptRows,
	newId,
	newIngredient,
	parseNumber,
	presentReferences,
	quantityToText,
	rowFields,
	sameTag,
	type FormGroup,
	type FormIngredient,
	type FormStep,
	type RecipeForm
} from './form';
import { dimensionOf } from './measures';
import { roundScaled, scaleQuantity } from './scale';
import { presentPhotos } from './step-photos';
import { presentTimes } from './step-times';

/** The fields an answer may change, in the editor's order. */
export const FIELDS = Object.keys(fieldLabel) as (keyof RefineFields)[];

/**
 * The member's choices on an answer: one pick per proposal, indexed like the
 * answer's lists. `edits` holds the member's own values, keyed by the
 * proposal's id (`field:<name>`, `ingredient:<n>`, `step:<n>`, `tag:<n>`, as
 * `RefineReview` names them); an edit wins over the AI's value.
 */
export type Choices = {
	fields: Partial<Record<keyof RefineFields, Pick>>;
	ingredients: Pick[];
	steps: Pick[];
	tags: Pick[];
	edits: Map<string, RefineIngredient['value'] | string>;
	rescale: boolean;
};

/**
 * What an apply did. `places` names each changed place as a field key of
 * `FieldProblems` (`servings`, `tags`, `name:<rowId>`, `step:<stepId>`), in
 * document order, for `anchorId`; the page goes to the first.
 */
export type Applied = {
	changed: number;
	rescaled: number;
	/** The servings the rescaled amounts are for; set only when some were rescaled. */
	scaledTo?: number;
	/** The names of the rows it removed, in the answer's order. */
	removedRows: string[];
	/** The numbers (from 1) the steps it removed had in the recipe as sent. */
	removedSteps: number[];
	places: string[];
	/** The `places` keys of new rows and steps; every other place was changed. */
	added: string[];
	/** The tags it added and removed, in the answer's order. */
	tags: { tag: string; op: 'add' | 'delete' }[];
	/** The sent pages taken for the recipe's photos, in order (`RefineReview.apply`). */
	photos?: { file: Blob; region: Region | null }[];
};

/**
 * The answer's related adds (`related`) by the delete of the row each may
 * replace: `pairs` maps the delete's index to the add's, `replacing` holds
 * the adds. The service pairs them; an add whose row the answer keeps
 * stays an add.
 */
export function relatedPairs(answer: { ingredients: RefineAnswer['ingredients'] }): {
	pairs: Map<number, number>;
	replacing: Set<number>;
} {
	const pairs = new Map<number, number>();
	answer.ingredients.forEach((c, n) => {
		if (c.op !== 'add' || c.related === undefined) return;
		const d = answer.ingredients.findIndex(
			(r) => r.op === 'delete' && r.group === c.group && r.ingredient === c.related
		);
		if (d >= 0) pairs.set(d, n);
	});
	return { pairs, replacing: new Set(pairs.values()) };
}

/**
 * Where an answer's changes land, by the sent recipe's indices, each as
 * answer indices in answer order: a row's or step's own change or delete
 * (the first naming it), the adds after row `g/i` (`i` -1: the group's
 * start) and after step `i` (-1: before the first), and the new groups
 * after group `g` (-1: before the first) by name. The review, the wait's
 * marked recipe and the apply all read the answer's places through it.
 */
export function placement(answer: {
	ingredients: RefineAnswer['ingredients'];
	steps: RefineAnswer['steps'];
}) {
	const rowOwn = new Map<string, number>();
	const rowAdds = new Map<string, number[]>();
	const groupAdds = new Map<number, Map<string, number[]>>();
	answer.ingredients.forEach((c, n) => {
		const key = `${c.group}/${c.ingredient}`;
		if (c.op !== 'add') {
			if (!rowOwn.has(key)) rowOwn.set(key, n);
		} else if (c.newGroup === undefined) rowAdds.set(key, [...(rowAdds.get(key) ?? []), n]);
		else {
			const named = groupAdds.get(c.group) ?? new Map<string, number[]>();
			named.set(c.newGroup, [...(named.get(c.newGroup) ?? []), n]);
			groupAdds.set(c.group, named);
		}
	});
	const stepOwn = new Map<number, number>();
	const stepAdds = new Map<number, number[]>();
	answer.steps.forEach((c, n) => {
		if (c.op === 'add') stepAdds.set(c.step, [...(stepAdds.get(c.step) ?? []), n]);
		else if (!stepOwn.has(c.step)) stepOwn.set(c.step, n);
	});
	return {
		rowOwn: (g: number, i: number) => rowOwn.get(`${g}/${i}`),
		rowAdds: (g: number, i: number) => rowAdds.get(`${g}/${i}`) ?? [],
		newGroups: (g: number) => [...(groupAdds.get(g) ?? [])],
		stepOwn: (i: number) => stepOwn.get(i),
		stepAdds: (i: number) => stepAdds.get(i) ?? [],
		...relatedPairs(answer)
	};
}

/** Drops every step's link to the row `rowId`. */
function dropRefsTo(form: RecipeForm, rowId: string) {
	for (const step of form.steps) {
		const kept = step.references.filter((ref) => ref.ingredientId !== rowId);
		if (kept.length !== step.references.length) step.references = kept;
	}
}

/** A row's value as chosen: the member's edit, else the AI's. */
function rowValue(choices: Choices, n: number, c: RefineIngredient) {
	const edit = choices.edits.get(`ingredient:${n}`);
	return edit && typeof edit !== 'string' ? edit : c.value;
}

/** A step's text as chosen: the member's edit, else the AI's. */
function stepText(choices: Choices, n: number, text: string): string {
	const edit = choices.edits.get(`step:${n}`);
	return typeof edit === 'string' ? edit : text;
}

/** The servings "New" sets, or null when the amounts are not to be rescaled. */
function rescaleTo(answer: RefineAnswer, choices: Choices): number | null {
	if (choices.fields.servings !== 'new' || !choices.rescale) return null;
	const edit = choices.edits.get('field:servings');
	return typeof edit === 'string' ? parseNumber(edit) : (answer.fields.servings ?? null);
}

/**
 * What each kept row will hold once applied: the edited value of a change on
 * "New", else the AI's, else its own; a row a chosen delete removes is absent.
 */
function chosenRows(
	form: RecipeForm,
	answer: RefineAnswer,
	choices: Choices
): Map<FormIngredient, { amount: string; unit: string; name: string }> {
	const { rows } = keptRows(form);
	const chosen = new Map(
		rows.flat().map((row) => [row, { amount: row.quantity, unit: row.unit, name: row.name.trim() }])
	);
	answer.ingredients.forEach((c, n) => {
		const row = c.op === 'add' ? undefined : rows[c.group]?.[c.ingredient];
		// A form moved since sending (a group removed) has no such row.
		if (!row) return;
		const pick = choices.ingredients[n];
		const value = rowValue(choices, n, c);
		if (c.op === 'delete' && pick === 'remove') chosen.delete(row);
		else if (c.op === 'change' && pick === 'new' && value)
			chosen.set(row, {
				amount: quantityToText(value.quantity),
				unit: value.unit ?? '',
				name: value.name
			});
	});
	return chosen;
}

/**
 * The amounts "Rescale amounts too" changes, from → to as the field shows
 * them: the amount each kept row will hold (its own on "Old", the AI's or
 * the member's on "New"), scaled by the chosen servings over the form's and
 * rounded like the servings control; a whole count of pieces ("1 Ei", "2
 * Stück") stays whole, as a cook counts them. The prompt has the model never rescale,
 * so a changed amount is written for the old servings too. Adds come with
 * amounts for the new servings and are left alone, as are removed rows.
 */
export function rescales(
	form: RecipeForm,
	answer: RefineAnswer,
	choices: Choices
): { id: string; name: string; unit: string; from: string; to: string }[] {
	const to = rescaleTo(answer, choices);
	const from = parseNumber(form.servings);
	if (!to || !from || to === from) return [];
	return [...chosenRows(form, answer, choices)].flatMap(([row, { amount, unit, name }]) => {
		const scaled = scaledAmount(amount, unit, from, to);
		return scaled === amount ? [] : [{ id: row.id, name, unit, from: amount, to: scaled }];
	});
}

/**
 * An amount as the field shows it, scaled from `from` to `to` servings and
 * rounded like the servings control; a whole count of pieces stays whole.
 * An amount that is no number stays as it is.
 */
export function scaledAmount(amount: string, unit: string, from: number, to: number): string {
	const quantity = parseNumber(amount);
	if (quantity === null) return amount;
	const exact = scaleQuantity(quantity, from, to);
	const whole = Number.isInteger(quantity) && dimensionOf(unit) === 'count';
	return quantityToText(whole ? Math.max(1, Math.round(exact)) : roundScaled(exact));
}

function setRow(row: FormIngredient, value: Ingredient, source: string | undefined) {
	Object.assign(row, rowFields(value));
	delete row.invented;
	if (source) row.source = source;
	else delete row.source;
}

/**
 * Rebuilds `items` with `removed` left out, `replaced` swapped in, and the
 * adds of `at(i)` after the kept item `i` (`at(-1)` before the first kept
 * one). Items `kept` does not hold (blank rows and steps) stay where they are.
 */
function rebuild<T>(
	items: T[],
	kept: T[],
	removed: Set<T>,
	at: (i: number) => T[],
	replaced = new Map<T, T>()
): T[] {
	const out: T[] = [];
	let started = false;
	for (const item of items) {
		const i = kept.indexOf(item);
		if (i >= 0 && !started) {
			out.push(...at(-1));
			started = true;
		}
		if (!removed.has(item)) out.push(replaced.get(item) ?? item);
		if (i >= 0) out.push(...at(i));
	}
	if (!started) out.unshift(...at(-1));
	return out;
}

/**
 * Writes the chosen changes of `answer` into `form`, which must equal the
 * recipe the answer was made for (`sameInput`): its indices address
 * `keptRows(form)`. A changed row is the same `FormIngredient`, so links
 * keep pointing at it; a changed step is a new `FormStep` (its `StepField`
 * remounts) holding the links whose phrase its text still has; a removed
 * row takes its links along. Nothing else in the form moves.
 */
export function applyRefine(form: RecipeForm, answer: RefineAnswer, choices: Choices): Applied {
	const kept = keptRows(form);
	const scaled = rescales(form, answer, choices);
	const applied: Applied = {
		changed: 0,
		rescaled: scaled.length,
		removedRows: [],
		removedSteps: [],
		places: [],
		added: [],
		tags: []
	};
	if (scaled.length) applied.scaledTo = rescaleTo(answer, choices) ?? undefined;
	const marked = new Set<string>();

	for (const name of FIELDS) {
		const value = answer.fields[name];
		if (value === undefined || choices.fields[name] !== 'new') continue;
		const edit = choices.edits.get(`field:${name}`);
		form[name] = typeof edit === 'string' ? edit : String(value);
		applied.changed++;
		applied.places.push(name);
	}

	let tags = form.tags;
	answer.tags.forEach((c, n) => {
		const pick = choices.tags[n];
		if (c.op === 'add' && pick === 'on') {
			const edit = choices.edits.get(`tag:${n}`);
			const tag = typeof edit === 'string' ? edit : c.tag;
			if (tags.some((t) => sameTag(t, tag))) return;
			tags = [...tags, tag];
			applied.tags.push({ tag, op: 'add' });
		} else if (c.op === 'delete' && pick === 'remove') {
			tags = tags.filter((t) => !sameTag(t, c.tag));
			applied.tags.push({ tag: c.tag, op: 'delete' });
		} else return;
		applied.changed++;
	});
	if (tags !== form.tags) {
		form.tags = tags;
		applied.places.push('tags');
	}

	const place = placement(answer);
	// A related add taken in its row's place ("New") is one change, as the
	// review counts it: its row's delete counts nothing, the add is no add.
	const replacing = new Map<number, number>();
	for (const [d, n] of place.pairs)
		if (choices.ingredients[d] === 'remove' && choices.ingredients[n] === 'on') replacing.set(n, d);
	const replacedDeletes = new Set(replacing.values());
	const removedRows = new Set<FormIngredient>();
	/** The taken adds' new rows, by answer index. */
	const rowAdds = new Map<number, FormIngredient>();
	answer.ingredients.forEach((c, n) => {
		const pick = choices.ingredients[n];
		const value = rowValue(choices, n, c);
		const source = c.check && !choices.edits.has(`ingredient:${n}`) ? c.line : undefined;
		if (c.op === 'delete') {
			if (pick !== 'remove') return;
			const row = kept.rows[c.group][c.ingredient];
			removedRows.add(row);
			if (replacedDeletes.has(n)) return;
			applied.removedRows.push(row.name.trim());
		} else if (c.op === 'change') {
			if (pick !== 'new' || !value) return;
			const row = kept.rows[c.group][c.ingredient];
			setRow(row, value, source);
			marked.add(row.id);
		} else {
			if (pick !== 'on' || !value) return;
			const row = newIngredient();
			setRow(row, value, source);
			marked.add(row.id);
			if (!replacing.has(n)) applied.added.push(`name:${row.id}`);
			rowAdds.set(n, row);
		}
		applied.changed++;
	});
	const taken = (ns: number[]) => ns.flatMap((n) => rowAdds.get(n) ?? []);
	// The anchor row of a new group's add says nothing: the group goes after its group, or first.
	const newGroups = (g: number): FormGroup[] =>
		place.newGroups(g).flatMap(([name, ns]) => {
			const rows = taken(ns);
			return rows.length ? [{ id: newId(), name, ingredients: rows }] : [];
		});

	// With no group kept, `toInput` sent one empty group the form may lack.
	const first = kept.groups[0];
	const adds = answer.ingredients.some((c, n) => c.group === 0 && rowAdds.has(n));
	if (!form.ingredientGroups.includes(first) && adds) form.ingredientGroups.push(first);
	// A new group at the section's start (`group` -1) goes before the first.
	const groups: FormGroup[] = newGroups(-1);
	for (const group of form.ingredientGroups) {
		groups.push(group);
		const g = kept.groups.indexOf(group);
		if (g < 0) continue;
		const rows = rebuild(group.ingredients, kept.rows[g], removedRows, (i) =>
			taken(place.rowAdds(g, i))
		);
		if (rows.length !== group.ingredients.length || rows.some((r, i) => r !== group.ingredients[i]))
			group.ingredients = rows.length > 0 ? rows : [newIngredient()];
		groups.push(...newGroups(g));
	}
	if (groups.length !== form.ingredientGroups.length) form.ingredientGroups = groups;

	const removedSteps = new Set<FormStep>();
	const replaced = new Map<FormStep, FormStep>();
	/** The taken adds' new steps, by answer index. */
	const stepAdds = new Map<number, FormStep>();
	answer.steps.forEach((c, n) => {
		const pick = choices.steps[n];
		if (c.op === 'delete') {
			if (pick !== 'remove') return;
			removedSteps.add(kept.steps[c.step]);
			applied.removedSteps.push(c.step + 1);
		} else if (c.op === 'change') {
			if (pick !== 'new' || c.text === undefined) return;
			const old = kept.steps[c.step];
			const text = stepText(choices, n, c.text);
			const step = {
				id: newId(),
				text,
				references: presentReferences(old.references, text),
				times: presentTimes(old.times, text),
				photos: presentPhotos(old.photos, text)
			};
			replaced.set(old, step);
			marked.add(step.id);
		} else {
			if (pick !== 'on' || c.text === undefined) return;
			const step = {
				id: newId(),
				text: stepText(choices, n, c.text),
				references: [],
				times: [],
				photos: []
			};
			stepAdds.set(n, step);
			marked.add(step.id);
			applied.added.push(`step:${step.id}`);
		}
		applied.changed++;
	});
	if (removedSteps.size || replaced.size || stepAdds.size)
		form.steps = rebuild(
			form.steps,
			kept.steps,
			removedSteps,
			(i) => place.stepAdds(i).flatMap((n) => stepAdds.get(n) ?? []),
			replaced
		);

	// An empty form's blank row and step have nothing to stand for once adds filled it.
	if (rowAdds.size) {
		const filled = form.ingredientGroups.filter(
			(group) => !isBlank(group.name) || group.ingredients.some(isFilledRow)
		);
		for (const group of filled) {
			const rows = group.ingredients.filter(isFilledRow);
			if (rows.length && rows.length !== group.ingredients.length) group.ingredients = rows;
		}
		if (filled.length && filled.length !== form.ingredientGroups.length)
			form.ingredientGroups = filled;
	}
	if (stepAdds.size) {
		const filled = form.steps.filter((step) => !isBlank(step.text));
		if (filled.length && filled.length !== form.steps.length) form.steps = filled;
	}

	for (const row of removedRows) dropRefsTo(form, row.id);
	for (const { id, to } of scaled) {
		const row = kept.rows.flat().find((r) => r.id === id);
		if (row) row.quantity = to;
	}

	for (const group of form.ingredientGroups)
		for (const row of group.ingredients)
			if (marked.has(row.id)) applied.places.push(`name:${row.id}`);
	for (const step of form.steps) if (marked.has(step.id)) applied.places.push(`step:${step.id}`);
	return applied;
}
