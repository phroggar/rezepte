import type { RecipeInput } from '#lib/api/recipes.js';
import type { RefineAnswer } from '#lib/api/refine.js';
import { m } from '#lib/paraglide/messages.js';
import { sameTag } from '#lib/recipe/form.js';
import { formatMinutes } from '#lib/recipe/format.js';
import { ingredientText } from '#lib/recipe/ingredient-text.js';
import { placement } from '#lib/recipe/refine-apply.js';

/** What a refine does to a line: adds it, changes it (from `before`) or removes it. */
export type MarkedLine =
	{ text: string; mark?: 'add' | 'remove' } | { text: string; mark: 'change'; before: string };

/** A recipe as `ScanCard` shows it, each line marked with what an answer does to it. */
export type MarkedRecipe = {
	title: MarkedLine | null;
	/** Only a changed description shows: the card has no room for one. */
	description: MarkedLine | null;
	/** The servings, the time and the tags. */
	chips: MarkedLine[];
	groups: { name: string | null; lines: MarkedLine[] }[];
	steps: MarkedLine[];
};

const line = (text: string, before?: string | null): MarkedLine =>
	before === undefined
		? { text }
		: before
			? before === text
				? { text }
				: { text, mark: 'change', before }
			: { text, mark: 'add' };

const servingsText = (n: number) =>
	n === 1 ? m.scan_servings_one() : m.scan_servings({ count: n });

/**
 * `recipe` with `answer` applied to it, every change marked: a changed line
 * reads as its new text, a removed one stays in place to be struck, an add
 * stands where the review's apply puts it. Without an answer, the recipe as
 * it is; `servings` says whether to show its servings at all.
 */
export function markedRecipe(
	recipe: RecipeInput,
	answer?: RefineAnswer,
	servings = true
): MarkedRecipe {
	const fields = answer?.fields ?? {};
	const minutes = (r: Pick<RecipeInput, 'prepMinutes' | 'cookMinutes'>) =>
		(r.prepMinutes ?? 0) + (r.cookMinutes ?? 0);
	const time = minutes({
		prepMinutes: fields.prepMinutes ?? recipe.prepMinutes,
		cookMinutes: fields.cookMinutes ?? recipe.cookMinutes
	});
	const tags = answer?.tags ?? [];
	const chips: MarkedLine[] = [
		...(servings || fields.servings !== undefined
			? [
					line(
						servingsText(fields.servings ?? recipe.servings),
						fields.servings === undefined ? undefined : servingsText(recipe.servings)
					)
				]
			: []),
		...(time
			? [
					line(
						formatMinutes(time),
						time === minutes(recipe) ? undefined : formatMinutes(minutes(recipe)) || null
					)
				]
			: []),
		...recipe.tags.map((t): MarkedLine =>
			tags.some((d) => d.op === 'delete' && sameTag(d.tag, t))
				? { text: t, mark: 'remove' }
				: { text: t }
		),
		// A tag the recipe has already is no add, as the apply skips it.
		...tags
			.filter((t) => t.op === 'add' && !recipe.tags.some((r) => sameTag(r, t.tag)))
			.map((t): MarkedLine => ({ text: t.tag, mark: 'add' }))
	];

	// Each group's rows with their adds after them; new groups after the group they follow.
	const changes = answer?.ingredients ?? [];
	const stepChanges = answer?.steps ?? [];
	const place = placement({ ingredients: changes, steps: stepChanges });
	const value = (n: number) => {
		const c = changes[n];
		return c.value ? ingredientText(c.value) : (c.line ?? '');
	};
	const added = (n: number): MarkedLine => ({ text: value(n), mark: 'add' });
	const newGroups = (g: number) =>
		place.newGroups(g).map(([name, ns]) => ({ name, lines: ns.map(added) }));
	const groups: MarkedRecipe['groups'] = [...newGroups(-1)];
	recipe.ingredientGroups.forEach((group, g) => {
		const lines = place.rowAdds(g, -1).map(added);
		group.ingredients.forEach((row, i) => {
			const own = place.rowOwn(g, i);
			const text = ingredientText(row);
			lines.push(
				own === undefined
					? { text }
					: changes[own].op === 'delete'
						? { text, mark: 'remove' }
						: line(value(own), text),
				...place.rowAdds(g, i).map(added)
			);
		});
		if (group.name || lines.length) groups.push({ name: group.name, lines });
		groups.push(...newGroups(g));
	});

	const stepAdds = (i: number) =>
		place.stepAdds(i).map((n): MarkedLine => ({ text: stepChanges[n].text ?? '', mark: 'add' }));
	const steps = [...stepAdds(-1)];
	recipe.steps.forEach((step, i) => {
		const own = place.stepOwn(i);
		const c = own === undefined ? undefined : stepChanges[own];
		steps.push(
			c?.op === 'delete'
				? { text: step.text, mark: 'remove' }
				: c
					? line(c.text ?? '', step.text)
					: { text: step.text },
			...stepAdds(i)
		);
	});

	const title = fields.title ?? recipe.title;
	return {
		title: title
			? line(title, fields.title === undefined ? undefined : recipe.title || null)
			: null,
		description:
			fields.description === undefined
				? null
				: line(fields.description, recipe.description || null),
		chips,
		groups,
		steps
	};
}
