import { m } from '#lib/paraglide/messages.js';
import type { RefineFields } from '#lib/api/refine.js';
import type { Applied } from '#lib/recipe/refine-apply.js';

// How the editor names an applied refine: the bar's marker, the card and the status line.

/** What the editor and the review call each field a refine may change. */
export const fieldLabel: Record<keyof RefineFields, () => string> = {
	title: m.editor_field_title,
	description: m.editor_field_description,
	servings: m.recipe_servings,
	prepMinutes: m.recipe_prep_time,
	cookMinutes: m.recipe_cook_time,
	sourceName: m.recipe_source
};

/** "6 changes applied", as the rail, the phone's sheet and the status line name an apply; the bar's marker says only "6 applied", to fit 360px. */
export const appliedCount = (n: number) =>
	n === 1 ? m.refine_applied_count_one() : m.refine_applied_count({ count: n });

/** What an apply did in one editor section, by the review's verbs. */
export type SectionCounts = { change: number; add: number; delete: number };

/**
 * What an apply did per editor section (`editor-section-<name>`), counted
 * from its picks: the basics' fields and tags, the photos it took, the rows
 * and steps it changed, added and removed. A section it left alone is absent.
 */
export function appliedCounts(a: Applied): Map<string, SectionCounts> {
	const counts = new Map<string, SectionCounts>();
	const add = (section: string, kind: keyof SectionCounts, n = 1) => {
		if (n === 0) return;
		const id = `editor-section-${section}`;
		const c = counts.get(id) ?? { change: 0, add: 0, delete: 0 };
		c[kind] += n;
		counts.set(id, c);
	};
	for (const key of a.places) {
		const [type] = key.split(':', 1);
		const kind = a.added.includes(key) ? 'add' : 'change';
		if (type === 'name') add('ingredients', kind);
		else if (type === 'step') add('steps', kind);
		else if (type !== 'tags') add('basics', 'change');
	}
	for (const t of a.tags) add('basics', t.op);
	add('images', 'add', a.photos?.length ?? 0);
	add('ingredients', 'delete', a.removedRows.length);
	add('steps', 'delete', a.removedSteps.length);
	return counts;
}
