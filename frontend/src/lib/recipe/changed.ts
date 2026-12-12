import { parseNumber, type RecipeForm } from './form';
import { scaledAmount } from './refine-apply';

const FIELDS = [
	'title',
	'description',
	'servings',
	'prepMinutes',
	'cookMinutes',
	'sourceName',
	'sourceUrl'
] as const;

/**
 * The fields of `form` whose value differs from `saved`, the recipe as last
 * saved, as `FieldProblems` keys: `title` … `sourceUrl`, `tags`,
 * `group:<id>`, `name:<rowId>`, `quantity:<rowId>`, `unit:<rowId>`,
 * `note:<rowId>`, `step:<stepId>`. Groups, rows and steps pair by id, so a
 * new one is compared with nothing and marks each field it fills; a
 * removed one marks nothing. An amount the servings' rescale alone changed
 * (the saved amount scaled to the form's servings, as a refine rescales)
 * is not a change: the servings field carries it.
 */
export function changedFields(form: RecipeForm, saved: RecipeForm): Set<string> {
	const changed = new Set<string>(FIELDS.filter((key) => form[key] !== saved[key]));
	if (JSON.stringify(form.tags) !== JSON.stringify(saved.tags)) changed.add('tags');

	const from = parseNumber(saved.servings);
	const to = parseNumber(form.servings);
	const groups = new Map(saved.ingredientGroups.map((g) => [g.id, g]));
	const rows = new Map(saved.ingredientGroups.flatMap((g) => g.ingredients).map((r) => [r.id, r]));
	for (const group of form.ingredientGroups) {
		if (group.name !== (groups.get(group.id)?.name ?? '')) changed.add(`group:${group.id}`);
		for (const row of group.ingredients) {
			const was = rows.get(row.id) ?? { quantity: '', unit: '', name: '', note: '' };
			for (const key of ['name', 'unit', 'note'] as const)
				if (row[key] !== was[key]) changed.add(`${key}:${row.id}`);
			const rescaled =
				from && to && from !== to ? scaledAmount(was.quantity, was.unit, from, to) : was.quantity;
			if (row.quantity !== was.quantity && row.quantity !== rescaled)
				changed.add(`quantity:${row.id}`);
		}
	}

	const steps = new Map(saved.steps.map((s) => [s.id, s.text]));
	for (const step of form.steps)
		if (step.text !== (steps.get(step.id) ?? '')) changed.add(`step:${step.id}`);
	return changed;
}
