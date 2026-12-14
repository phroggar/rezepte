import type { ErrorDetail } from '#lib/api/client.js';
import type { DraftReview } from '#lib/api/drafts.js';
import type {
	EditPolicy,
	Ingredient,
	IngredientGroup,
	IngredientRef,
	RecipeInput,
	StepTime
} from '#lib/api/recipes.js';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { check, checkCount, parseNumber as parseTyped } from '#lib/validation/check.js';
import { rules } from '#lib/validation/fields.js';
import { clampFix, httpsFix, minutesFix } from '#lib/validation/fixes.js';
import type { Problem, Rule } from '#lib/validation/rule.js';
import { hasCode, serverProblems } from '#lib/validation/server-errors.js';
import { wordPattern } from './references';
import { photoBlocker, presentPhotos, resolvePhotos } from './step-photos';
import { findDuplicates } from './step-references';
import { presentTimes } from './step-times';

/**
 * The editor's form model: the same shape as `RecipeInput`, but every field
 * the user types into is a plain string (so an input can bind to it and stay
 * empty, and so `1,5` survives until it is parsed), and every list entry
 * carries a client-side `id` used as the `{#each}` key and as
 * svelte-dnd-action's item id. `toInput` converts it back into a
 * `RecipeInput`.
 */
export type FormIngredient = {
	id: string;
	/** Raw text, parsed in the reader's locale (see `parseNumber`). */
	quantity: string;
	unit: string;
	name: string;
	note: string;
	/** The line an import could not split with confidence; editor state only, never saved. */
	source?: string;
	/** `source` is an AI's line holding a number the member's text lacks. */
	invented?: true;
};

export type FormGroup = {
	id: string;
	name: string;
	ingredients: FormIngredient[];
};

/**
 * A reference while it is being edited: anchored to the ingredient row, not to
 * the names that row happens to carry right now.
 *
 * This is the middle one of the feature's three anchors - client id in the
 * editor, names on the wire, foreign keys in the database. Holding the wire's
 * names here instead would mean a link is pinned to whatever the group and the
 * row were called at the moment it was made, so renaming either would break
 * every link in the recipe; `toInput` reads the names off the row again
 * instead, at save time.
 */
export type FormRef = {
	word: string;
	/** `FormIngredient.id` of the row this points at, or null when the
	 *  incoming reference named a row this recipe no longer has. */
	ingredientId: string | null;
	/** What the reference named when it arrived. Kept only so an
	 *  unresolved one can still be shown and sent back unchanged. */
	groupName: string | null;
	ingredientName: string;
};

/**
 * A photo link while it is being edited: anchored to the `ImagesSection` tile
 * by its key, which is the image id for a stored photo and a client id for a
 * queued or uploading one, and which stays when the upload lands. `toInput`
 * turns it into the server's image id.
 */
export type FormPhoto = { phrase: string; imageKey: string };

export type FormStep = {
	id: string;
	text: string;
	references: FormRef[];
	times: StepTime[];
	photos: FormPhoto[];
};

export type RecipeForm = {
	title: string;
	description: string;
	servings: string;
	prepMinutes: string;
	cookMinutes: string;
	sourceUrl: string;
	sourceName: string;
	tags: string[];
	ingredientGroups: FormGroup[];
	steps: FormStep[];
	editPolicy: EditPolicy;
};

/**
 * What is wrong with the form, keyed by field: `title`, `servings`, …,
 * `tag:<index>`, `group:<groupId>`, `quantity:<rowId>`, `unit:<rowId>`,
 * `name:<rowId>`, `note:<rowId>` and `step:<stepId>`, plus `tags`,
 * `ingredientGroups` and `steps` for a list as a whole.
 */
export type FieldProblems = Record<string, Problem>;

/** Most tags the API accepts. */
export const MAX_TAGS = rules.recipe.tags.maxItems;

// Monotonic counter rather than `crypto.randomUUID()`: ids only have to be
// unique within the page (dnd and `{#each}` keys), they never leave the
// browser, and a counter keeps tests deterministic.
let idCounter = 0;

/** Returns a fresh client-side id for a group, ingredient row or step. */
export function newId(): string {
	idCounter += 1;
	return `f${idCounter}`;
}

/** A blank ingredient row. */
export function newIngredient(): FormIngredient {
	return { id: newId(), quantity: '', unit: '', name: '', note: '' };
}

/** A blank, unnamed group holding one blank row. */
export function newGroup(): FormGroup {
	return { id: newId(), name: '', ingredients: [newIngredient()] };
}

/** A blank step. */
export function newStep(): FormStep {
	return { id: newId(), text: '', references: [], times: [], photos: [] };
}

/** True when a string is empty or only whitespace. */
export function isBlank(value: string): boolean {
	return value.trim().length === 0;
}

/**
 * Parses a user-typed number exactly as `check` does (`parseNumber` in
 * `#lib/validation/check`): `0,5` where the locale writes a decimal comma,
 * `1,000` where a comma groups thousands. So what passes `validate` is what
 * `toInput` sends. Blank input and anything else yield `null` - callers
 * that need to tell those apart check `isBlank` first.
 *
 * Numbers and `null` are accepted as well: a `bind:value` on an `<input
 * type="number">` replaces the form's string with one of those, and this
 * running before validation must not throw when that happens.
 */
export function parseNumber(value: string | number | null): number | null {
	if (value === null) {
		return null;
	}
	if (typeof value === 'number') {
		return Number.isFinite(value) ? value : null;
	}
	return parseTyped(value);
}

// Cached per locale, exactly as `format.ts`'s `decimals()`/`longDate()` and
// `people-groups.ts`'s `nameCollator()` cache theirs - getLocale() only changes
// after Paraglide's setLocale() reloads the page.
let decimalSeparator: string | undefined;
let decimalSeparatorLocale: string | undefined;

/** The locale's own decimal separator (`.` in English, `,` in German). */
function localeDecimalSeparator(): string {
	const locale = getLocale();
	if (decimalSeparator === undefined || decimalSeparatorLocale !== locale) {
		const part = new Intl.NumberFormat(locale).formatToParts(1.1).find((p) => p.type === 'decimal');
		decimalSeparator = part?.value ?? '.';
		decimalSeparatorLocale = locale;
	}
	return decimalSeparator;
}

/**
 * Renders a stored quantity back into editable text, swapping only the
 * decimal separator for the locale's own (`1.5` -> `1.5` in English, `1,5`
 * in German). Deliberately not routed through `formatQuantity`: that
 * function renders fraction glyphs (`1 ½`) for display, which an editable
 * field must not show back to the person who typed a plain decimal, and it
 * rounds to two decimals, which would silently drop precision the cook
 * actually stored (`1.333` must stay `1.333`, not become `1.33`). Past
 * three decimals it rounds: that much is only ever an imported fraction.
 */
export function quantityToText(quantity: number | null): string {
	if (quantity === null) return '';
	// Three decimals keep what a cook types and cut an imported third
	// (stored as 1/3) to 0.333 instead of 0.3333333333333333.
	return String(Math.round(quantity * 1000) / 1000).replace('.', localeDecimalSeparator());
}

/** Trims a typed value; an empty one becomes null, the API's "not set". */
export function blankToNull(value: string): string | null {
	const trimmed = value.trim();
	return trimmed === '' ? null : trimmed;
}

/** An ingredient's or list item's four fields as an editor row holds them: text. */
export type RowFields = Omit<FormIngredient, 'id' | 'source' | 'invented'>;

/** An ingredient as the editor row's text fields. */
export function rowFields(i: Pick<Ingredient, 'quantity' | 'unit' | 'name' | 'note'>): RowFields {
	return {
		quantity: quantityToText(i.quantity),
		unit: i.unit ?? '',
		name: i.name,
		note: i.note ?? ''
	};
}

/** The editor row's text fields as an ingredient, the reader's numbers parsed. */
export function rowIngredient(v: RowFields): Ingredient {
	return {
		quantity: parseNumber(v.quantity),
		unit: blankToNull(v.unit),
		name: v.name.trim(),
		note: blankToNull(v.note)
	};
}

/** True when a row carries any content at all - blank rows are dropped by `toInput`. */
export function isFilledRow(row: FormIngredient): boolean {
	return !isBlank(row.quantity) || !isBlank(row.unit) || !isBlank(row.name) || !isBlank(row.note);
}

/**
 * Builds the form model from a recipe, or from `emptyInput()` for a new one.
 *
 * Empty collections are padded so the editor always has something to type
 * into: at least one group, at least one row per group and at least one
 * step. `toInput` drops those again if they stay blank.
 */
export function fromRecipe(recipe: RecipeInput): RecipeForm {
	const groups = recipe.ingredientGroups.map((group) => ({
		id: newId(),
		name: group.name ?? '',
		ingredients:
			group.ingredients.length > 0
				? group.ingredients.map((ingredient) => ({ id: newId(), ...rowFields(ingredient) }))
				: [newIngredient()]
	}));
	const steps = recipe.steps.map((step) => ({
		id: newId(),
		text: step.text,
		references: step.references.map((ref) => ({
			word: ref.word,
			ingredientId: rowFor(groups, ref),
			groupName: ref.groupName,
			ingredientName: ref.ingredientName
		})),
		// Copied, not shared: an imported draft arrives as reactive state,
		// which `structuredClone` in the editor cannot clone.
		times: step.times.map((time) => ({ ...time })),
		// A stored photo's tile is keyed by its image id.
		photos: (step.photos ?? []).map((photo) => ({ phrase: photo.phrase, imageKey: photo.imageId }))
	}));

	return {
		title: recipe.title,
		description: recipe.description,
		servings: String(recipe.servings),
		prepMinutes: recipe.prepMinutes === null ? '' : String(recipe.prepMinutes),
		cookMinutes: recipe.cookMinutes === null ? '' : String(recipe.cookMinutes),
		sourceUrl: recipe.sourceUrl ?? '',
		sourceName: recipe.sourceName ?? '',
		tags: [...recipe.tags],
		ingredientGroups: groups.length > 0 ? groups : [newGroup()],
		steps: steps.length > 0 ? steps : [newStep()],
		editPolicy: recipe.editPolicy ?? 'default'
	};
}

/**
 * The client id of the row a stored reference names, or null when it names no
 * row this recipe still has.
 *
 * The rule is the server's (`findGroup`/`findIngredient` in
 * `service/internal/recipe/references.go`): the group whose trimmed name
 * equals the reference's, with null and a blank name both meaning the group
 * without a name, then the ingredient in that group whose trimmed name
 * matches.
 *
 * Taking the first match where the server refuses an ambiguous one is safe
 * because the ambiguity cannot be in the data: `resolveRefs` runs on every
 * write path, before the transaction, and refuses a document in which a
 * reference's group name or ingredient name occurs twice. So a stored
 * reference that resolves here resolves to exactly one row - the database
 * cannot hold the state in which "first" and "only" differ. The recipes this
 * sees are the ones the server handed out, and nothing else reaches
 * `fromRecipe`.
 */
function rowFor(groups: FormGroup[], ref: IngredientRef): string | null {
	const wanted = blankToNull(ref.groupName ?? '');
	const group = groups.find((candidate) => blankToNull(candidate.name) === wanted);
	const row = group?.ingredients.find(
		(candidate) => candidate.name.trim() === ref.ingredientName.trim()
	);
	return row?.id ?? null;
}

/**
 * The group and the row carrying `id`, or null when no row does any more.
 *
 * A row whose name has been cleared counts as gone: `toInput` drops it, or
 * `validate` refuses it, so a link to it has nothing to name. It comes back
 * the moment the row is given a name again, because the id never changed.
 */
function rowById(
	groups: FormGroup[],
	id: string
): { group: FormGroup; row: FormIngredient } | null {
	for (const group of groups) {
		for (const row of group.ingredients) {
			if (row.id === id) {
				return isBlank(row.name) ? null : { group, row };
			}
		}
	}
	return null;
}

/**
 * True for a reference that pointed at a row when the recipe was loaded and
 * whose row has since been deleted, or emptied of its name.
 *
 * This is NOT the same state as a reference that never resolved, and the two
 * must never share a fallback. The names a deleted row's reference remembers
 * are known-stale: delete the group `Vanillesoße` and rename `Grütze` to
 * `Vanillesoße`, and those names now describe a DIFFERENT row. Sending them
 * would have the server resolve the link happily onto 100 g where the author
 * linked 50 g - a wrong quantity in somebody's kitchen, the one failure this
 * feature exists to rule out. `validate` refuses the save instead.
 */
function pointsAtDeletedRow(groups: FormGroup[], ref: FormRef): boolean {
	return ref.ingredientId !== null && rowById(groups, ref.ingredientId) === null;
}

/**
 * The references whose word still stands in `text`.
 *
 * The step editor already drops a link with its word (`dropAbsent` in
 * `step-doc.ts`, in the same undo step), so this is a guard: whatever reaches
 * the chips, `validate` and the payload names a word the API can find.
 */
export function presentReferences(refs: FormRef[], text: string): FormRef[] {
	return refs.filter((ref) => wordPattern(ref.word).test(text));
}

/**
 * A reference as the API takes it, or null when it must not be sent at all.
 *
 * Three states, and they are deliberately not one:
 *
 * - The row is still there: its CURRENT group and ingredient names go out, so
 *   a rename carries the link with it.
 * - The reference never found a row when the recipe was loaded
 *   (`ingredientId` is null): the names it arrived with are all there is, so
 *   they go out unchanged. The editor has already drawn it broken and the API
 *   refuses it with a 422 naming it - louder, and more honest, than a save
 *   that quietly drops a link the author can still see.
 * - The row was deleted while the recipe was open: null, because the names it
 *   remembers may now belong to another row (see `pointsAtDeletedRow`).
 *   `validate` stops the save before this is reached, so nothing is lost this
 *   way; the drop is the belt to that braces, and it degrades to "no
 *   reference" rather than to "wrong reference".
 */
function refToInput(groups: FormGroup[], ref: FormRef): IngredientRef | null {
	if (ref.ingredientId === null) {
		return { word: ref.word, groupName: ref.groupName, ingredientName: ref.ingredientName };
	}
	const found = rowById(groups, ref.ingredientId);
	if (found === null) {
		return null;
	}
	return {
		word: ref.word,
		groupName: blankToNull(found.group.name),
		ingredientName: found.row.name.trim()
	};
}

/**
 * The groups, rows and steps `toInput` sends, in order: blank rows, blank
 * steps and unnamed empty groups are left out. A refine answer indexes the
 * sent recipe, so its `[g][i]` is `rows[g][i]` here and reaches the form's
 * own row. With no group kept, the one empty group `toInput` sends anyway is
 * the form's first (or a new one when the form has none).
 */
export function keptRows(form: RecipeForm): {
	groups: FormGroup[];
	rows: FormIngredient[][];
	steps: FormStep[];
} {
	const groups: FormGroup[] = [];
	const rows: FormIngredient[][] = [];
	for (const group of form.ingredientGroups) {
		const filled = group.ingredients.filter(isFilledRow);
		// A group with neither a name nor any content is just an empty editor
		// row; a named but empty group is something the user typed, so it stays.
		if (isBlank(group.name) && filled.length === 0) continue;
		groups.push(group);
		rows.push(filled);
	}
	if (groups.length === 0) {
		// The API requires at least one group (`minItems:"1"`).
		groups.push(form.ingredientGroups[0] ?? { id: newId(), name: '', ingredients: [] });
		rows.push([]);
	}
	return { groups, rows, steps: form.steps.filter((step) => !isBlank(step.text)) };
}

/**
 * Converts the form back into the API payload: strips the client-side ids,
 * drops what `keptRows` leaves out, trims every string and turns the ones
 * that stay empty into `null`. A photo link's tile key becomes its image id
 * through `photoIds` (`resolvePhotos`).
 *
 * Assumes `validate` passed - a blank `servings` becomes `0`, which the API
 * rejects, rather than being silently replaced with a made-up default.
 */
export function toInput(form: RecipeForm, photoIds?: Map<string, string>): RecipeInput {
	const servings = parseNumber(form.servings);
	const kept = keptRows(form);
	const groups: IngredientGroup[] = kept.groups.map((group, g) => ({
		name: blankToNull(group.name),
		ingredients: kept.rows[g].map(rowIngredient)
	}));

	return {
		title: form.title.trim(),
		description: form.description.trim(),
		servings: servings === null ? 0 : Math.trunc(servings),
		prepMinutes: minutesOrNull(form.prepMinutes),
		cookMinutes: minutesOrNull(form.cookMinutes),
		sourceUrl: blankToNull(form.sourceUrl),
		sourceName: blankToNull(form.sourceName),
		tags: form.tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0),
		ingredientGroups: groups,
		steps: kept.steps.map((step) => ({
			text: step.text.trim(),
			references: presentReferences(step.references, step.text).flatMap(
				(ref) => refToInput(form.ingredientGroups, ref) ?? []
			),
			times: presentTimes(step.times, step.text),
			...resolvePhotos(
				{
					photos: presentPhotos(step.photos, step.text).map((photo) => ({
						phrase: photo.phrase,
						imageId: photo.imageKey
					}))
				},
				photoIds
			)
		})),
		editPolicy: form.editPolicy
	};
}

/**
 * The steps whose photo links overlap a stored time or each other, keyed
 * `step:<id>`, counting only the links and times `toInput` will send with
 * `photoIds`, and the steps linking a photo in `failed` (an upload that
 * failed or has not finished). "Link photo" refuses an overlap, but only
 * against the marks that show: link a phrase over one whose photo is
 * removed, undo the removal, and both are back. The server would refuse the
 * save in English; this says so under the step first.
 */
export function photoErrors(
	form: RecipeForm,
	photoIds: Map<string, string>,
	failed = new Set<string>()
): FieldProblems {
	const errors: FieldProblems = {};
	for (const step of form.steps) {
		if (isBlank(step.text)) continue;
		const present = presentPhotos(step.photos, step.text);
		if (present.some((photo) => failed.has(photo.imageKey))) {
			errors[`step:${step.id}`] = app(m.editor_photo_upload_failed());
			continue;
		}
		// The times `toInput` sends: a removal hid a photo's link, its time
		// proposal came back and was accepted, or an edit moved a time's first
		// occurrence into a photo phrase.
		const sent = {
			...step,
			times: presentTimes(step.times, step.text),
			photos: present.filter((photo) => photoIds.has(photo.imageKey))
		};
		const blockers = sent.photos.map((photo) => photoBlocker(sent, photo.phrase));
		if (blockers.includes('time')) {
			errors[`step:${step.id}`] = app(m.editor_photo_in_time(), m.editor_photo_in_time_how());
		} else if (blockers.includes('photo')) {
			errors[`step:${step.id}`] = app(m.editor_photo_overlap(), m.editor_photo_overlap_how());
		}
	}
	return errors;
}

/** A minutes field as the API takes it: a whole number, or null when blank. */
export function minutesOrNull(value: string): number | null {
	const parsed = parseNumber(value);
	return parsed === null ? null : Math.round(parsed);
}

/** A whole number of servings in the API's range. Also drives the field's required mark. */
export function servingsValid(value: string): boolean {
	return check(value, rules.recipe.servings) === null;
}

/**
 * An app rule's problem: the schema cannot say it, so it brings its own
 * words, and a `code` where other code acts on it.
 */
export const app = (why: string, how = '', code?: string): Problem => ({
	kind: 'app',
	severity: 'error',
	why,
	how,
	...(code && { code })
});

type Field = { key: string; value: string; rule?: Rule };

/**
 * Every field of the form in page order (an ingredient row as its DOM reads:
 * name, amount, unit, note), with what it holds and its schema rule. The
 * order is the order a save walks the problems in.
 */
export function fieldsOf(form: RecipeForm): Field[] {
	// Lengths count the trimmed text, which is what `toInput` sends.
	const r = rules.recipe;
	return [
		{ key: 'title', value: form.title.trim(), rule: r.title },
		{ key: 'description', value: form.description.trim(), rule: r.description },
		{ key: 'sourceName', value: form.sourceName.trim(), rule: r.sourceName },
		{ key: 'sourceUrl', value: form.sourceUrl.trim(), rule: r.sourceUrl },
		{ key: 'servings', value: form.servings, rule: r.servings },
		{ key: 'prepMinutes', value: form.prepMinutes, rule: r.prepMinutes },
		{ key: 'cookMinutes', value: form.cookMinutes, rule: r.cookMinutes },
		{ key: 'tags', value: '' },
		...form.tags.map((tag, i) => ({ key: `tag:${i}`, value: tag.trim(), rule: r.tag })),
		{ key: 'ingredientGroups', value: '' },
		...form.ingredientGroups.flatMap((group) => [
			{ key: `group:${group.id}`, value: group.name.trim(), rule: r.groupName },
			...group.ingredients.flatMap((row) => [
				{ key: `name:${row.id}`, value: row.name.trim(), rule: r.name },
				{ key: `quantity:${row.id}`, value: row.quantity, rule: r.quantity },
				{ key: `unit:${row.id}`, value: row.unit.trim(), rule: r.unit },
				{ key: `note:${row.id}`, value: row.note.trim(), rule: r.note }
			])
		]),
		{ key: 'steps', value: '' },
		...form.steps.map((step) => ({
			key: `step:${step.id}`,
			value: step.text.trim(),
			rule: r.stepText
		}))
	];
}

/**
 * Client-side validation: every field against its schema rule, with the
 * editor's own words and fixes where it knows better, then the rules the
 * schema cannot express (a group name twice, an amount without a name, a
 * broken link). Returns an empty record when the form is ready to submit.
 * A fix writes into `form`, which is the editor's live state.
 */
/** A missing title in the editor's words, whether the form or the server found it. */
function titleProblem(p: Problem | null | undefined): Problem | null | undefined {
	return p?.kind === 'required' || p?.kind === 'blank'
		? {
				...p,
				why: m.editor_validation_title_required(),
				how: m.editor_validation_title_required_how()
			}
		: p;
}

/**
 * A source link that is no web address, in the editor's words. One without
 * its scheme gets the https fix; one the server alone refuses (a stray `%`,
 * which the browser's parser lets through) keeps the words of its code,
 * which say what a web address looks like.
 */
function sourceUrlProblem(
	p: Problem | null | undefined,
	form: RecipeForm
): Problem | null | undefined {
	if (!p || (p.kind !== 'pattern' && !hasCode(p, 'not_url'))) return p;
	const url = form.sourceUrl.trim();
	if (check(url, rules.recipe.sourceUrl) === null) return p;
	return {
		...p,
		why: m.editor_validation_source_url(),
		how: m.editor_validation_source_url_how(),
		fix: httpsFix(url, (value) => (form.sourceUrl = value))
	};
}

export function validate(form: RecipeForm): FieldProblems {
	const r = rules.recipe;
	const problems: FieldProblems = {};
	const add = (key: string, problem: Problem | null | undefined) => {
		if (problem && !problems[key]) problems[key] = problem;
	};

	add('title', titleProblem(check(form.title.trim(), r.title)));
	add('description', check(form.description.trim(), r.description));
	add('sourceName', check(form.sourceName.trim(), r.sourceName));

	add('sourceUrl', sourceUrlProblem(check(form.sourceUrl.trim(), r.sourceUrl), form));

	const servings = check(form.servings, r.servings);
	const setServings = (value: string) => (form.servings = value);
	add(
		'servings',
		servings && {
			...servings,
			how: servings.kind === 'aboveMax' ? m.editor_servings_above_max_how() : undefined,
			fix: clampFix(form.servings, r.servings, setServings)
		}
	);

	for (const key of ['prepMinutes', 'cookMinutes'] as const) {
		const problem = check(form[key], r[key]);
		const set = (value: string) => (form[key] = value);
		if (problem?.kind === 'notNumber') {
			add(key, {
				...problem,
				why: m.editor_minutes_not_number_why(),
				how: m.editor_minutes_not_number_how(),
				fix: minutesFix(form[key], set)
			});
		} else if (problem) {
			add(key, {
				...problem,
				how: problem.kind === 'aboveMax' ? m.editor_minutes_above_max_how() : undefined,
				fix: clampFix(form[key], r[key], set)
			});
		}
	}

	// At the limit the tag field says so itself; only past it is a save stopped.
	const count = checkCount(form.tags.length, r.tags);
	if (count?.severity === 'error') add('tags', count);
	form.tags.forEach((tag, i) => add(`tag:${i}`, check(tag.trim(), r.tag)));

	// Two groups by one name (two unnamed ones included) make every row in
	// them unlinkable, and that is almost always a slip, so it stops the save.
	// The same name twice inside one group does not: an import flattens
	// "for the dough" and "for the crumble" into one group, and the editor
	// only points those rows out.
	const clashes = findDuplicates(form.ingredientGroups).groups;
	const groups = checkCount(form.ingredientGroups.length, r.ingredientGroups);
	if (groups?.severity === 'error') {
		add('ingredientGroups', { ...groups, why: m.editor_groups_limit({ count: groups.limit! }) });
	}
	for (const group of form.ingredientGroups) {
		const clash = clashes.get(group.id);
		if (clash !== undefined) {
			add(
				`group:${group.id}`,
				app(
					clash === null
						? m.editor_validation_group_unnamed_twice()
						: m.editor_validation_group_duplicate({ name: clash })
				)
			);
		}
		add(`group:${group.id}`, check(group.name.trim(), r.groupName));
		const rows = checkCount(group.ingredients.length, r.ingredients);
		if (rows?.severity === 'error') {
			add(`group:${group.id}`, {
				...rows,
				why: m.editor_ingredients_limit({ count: rows.limit! })
			});
		}
		for (const row of group.ingredients) {
			if (!isFilledRow(row)) {
				continue;
			}
			const own = rowProblems(row);
			add(`name:${row.id}`, own.name);
			add(`quantity:${row.id}`, own.quantity);
			add(`unit:${row.id}`, check(row.unit.trim(), r.unit));
			add(`note:${row.id}`, check(row.note.trim(), r.note));
		}
	}

	const steps = stepsFull(form.steps);
	if (steps?.severity === 'error') add('steps', steps);
	for (const step of form.steps) {
		// A blank step is not sent, so nothing in it can stop a save.
		if (!isBlank(step.text)) add(`step:${step.id}`, check(step.text.trim(), r.stepText));
	}
	Object.entries(referenceErrors(form)).forEach(([key, problem]) => add(key, problem));

	return problems;
}

/**
 * The step list at or past its limit: `info` once full (the add button
 * says so), `error` past it. Only steps with text count, as only they are
 * sent, so a blank trailing step never tips a full recipe over.
 */
export function stepsFull(steps: FormStep[]): Problem | null {
	const count = checkCount(steps.filter((step) => !isBlank(step.text)).length, rules.recipe.steps);
	return count && { ...count, why: m.editor_steps_limit({ count: count.limit! }) };
}

/** A row's name and amount as Save checks them; the refine's edit row refuses "Done" on them too. */
export function rowProblems(row: RowFields): { name: Problem | null; quantity: Problem | null } {
	const r = rules.recipe;
	return {
		name: isBlank(row.name) ? nameMissing(row) : check(row.name.trim(), r.name),
		quantity: check(row.quantity, r.quantity)
	};
}

/**
 * A row with content but no name. It names what it holds when that is an
 * amount; the row offers "Delete row" itself (`IngredientRow`), since the
 * fix is its own remove.
 */
function nameMissing(row: RowFields): Problem {
	const amount = [row.quantity.trim(), row.unit.trim()].filter(Boolean).join(' ');
	return amount === ''
		? { kind: 'required', severity: 'error' }
		: {
				kind: 'required',
				severity: 'error',
				why: m.editor_validation_ingredient_name(),
				how: m.editor_validation_ingredient_name_how({ amount })
			};
}

/**
 * The step errors `validate` raises over links, keyed `step:<id>`.
 */
function referenceErrors(form: RecipeForm): FieldProblems {
	// A link whose row was deleted while the recipe was open is the one case
	// that must stop a save rather than degrade. Its remembered names may since
	// have come to describe another row, so sending them could re-point the
	// link at a different quantity, and dropping it would take the author's
	// work away without a word. The chip is already drawn broken; this says so
	// where the save can see it, keyed to the step so the editor scrolls there,
	// and leaves removing the link to the author.
	//
	// Blank steps are skipped for the same reason `toInput` drops them: they
	// are not submitted, so an error under one would block a save over
	// something nobody is saving.
	//
	// A link into a row whose name its group now holds twice is caught the
	// same way: the server could not tell the two apart and would refuse the
	// whole save.
	const errors: FieldProblems = {};
	const repeated = findDuplicates(form.ingredientGroups).rows;
	for (const step of form.steps) {
		if (isBlank(step.text)) {
			continue;
		}
		const present = presentReferences(step.references, step.text);
		const deleted = (ref: FormRef) => pointsAtDeletedRow(form.ingredientGroups, ref);
		if (present.some(deleted)) {
			errors[`step:${step.id}`] = {
				...app(
					m.editor_validation_reference_deleted(),
					m.editor_validation_reference_deleted_how(),
					'referenceDeleted'
				),
				// What "Remove link" does in the step's own list, for every such link at once.
				fix: {
					label: m.editor_fix_remove_link(),
					apply: () => (step.references = step.references.filter((ref) => !deleted(ref)))
				}
			};
		} else if (present.some((ref) => ref.ingredientId !== null && repeated.has(ref.ingredientId))) {
			errors[`step:${step.id}`] = app(
				m.editor_validation_reference_duplicate(),
				m.editor_validation_reference_duplicate_how()
			);
		}
	}

	return errors;
}

/**
 * The form field a server refusal at `location` points at, or null when it
 * names none. Huma reports exact paths (`body.ingredientGroups[1].ingredients[2].unit`),
 * indexed against the payload `toInput` built: blank rows, groups that are
 * neither named nor filled, blank tags and blank steps were never sent, so
 * they are skipped here with the same predicates. An index the form no
 * longer has falls back to the list it was in.
 */
export function serverFieldKey(location: string, form: RecipeForm): string | null {
	const path = location.replace(/^body\.?/, '');
	let match = /^tags\[(\d+)\]/.exec(path);
	if (match) {
		const sent = form.tags.flatMap((tag, i) => (tag.trim() === '' ? [] : [i]));
		const index = sent[Number(match[1])];
		return index === undefined ? 'tags' : `tag:${index}`;
	}
	match = /^ingredientGroups\[(\d+)\](?:\.ingredients\[(\d+)\](?:\.(\w+))?)?/.exec(path);
	if (match) {
		const group = form.ingredientGroups
			.map((g) => ({ ...g, ingredients: g.ingredients.filter(isFilledRow) }))
			.filter((g) => !isBlank(g.name) || g.ingredients.length > 0)[Number(match[1])];
		if (!group) return 'ingredientGroups';
		if (match[2] === undefined) return `group:${group.id}`;
		const row = group.ingredients[Number(match[2])];
		if (!row) return `group:${group.id}`;
		const field = ['quantity', 'unit', 'name', 'note'].includes(match[3]) ? match[3] : 'name';
		return `${field}:${row.id}`;
	}
	match = /^steps\[(\d+)\]/.exec(path);
	if (match) {
		const step = form.steps.filter((s) => !isBlank(s.text))[Number(match[1])];
		return step ? `step:${step.id}` : 'steps';
	}
	const head = path.split(/[.[]/, 1)[0];
	return TOP_FIELDS.includes(head) ? head : null;
}

const TOP_FIELDS = [
	'title',
	'description',
	'sourceName',
	'sourceUrl',
	'servings',
	'prepMinutes',
	'cookMinutes',
	'tags',
	'ingredientGroups',
	'steps'
];

/**
 * The API's RFC 9457 field errors as problems on the exact fields they name
 * (`serverFieldKey`), in the words the editor's own check would use. The
 * server's message is English and never shown; a step whose links, times
 * or photos no longer fit its text says so by its code, `stale_link`.
 */
export function applyServerErrors(errors: ErrorDetail[], form: RecipeForm): FieldProblems {
	const fields = fieldsOf(form);
	const keyOf = (location: string) => serverFieldKey(location, form);
	const problems = serverProblems(
		errors,
		keyOf,
		Object.fromEntries(fields.map((f) => [f.key, f.rule])),
		Object.fromEntries(fields.map((f) => [f.key, f.value]))
	) as FieldProblems;
	// The fields with words of their own keep them for a server refusal.
	if (problems.title) problems.title = titleProblem(problems.title)!;
	if (problems.sourceUrl) problems.sourceUrl = sourceUrlProblem(problems.sourceUrl, form)!;
	return problems;
}

export type EditorSection = 'basics' | 'images' | 'ingredients' | 'steps' | 'editing';

/** The editor section a field lives in. */
export function sectionOfError(field: string): 'basics' | 'ingredients' | 'steps' {
	if (field === 'steps' || field.startsWith('step:')) return 'steps';
	if (field === 'ingredientGroups' || /^(group|quantity|unit|name|note):/.test(field)) {
		return 'ingredients';
	}
	return 'basics';
}

export function sectionsWithErrors(fields: string[]): Set<EditorSection> {
	return new Set(fields.map(sectionOfError));
}

/** Distinct anchor ids of `fields`, in their order. */
export function errorAnchors(fields: string[]): string[] {
	return [...new Set(fields.map(anchorId))];
}

/** The id of the element to focus/scroll to for a given field. */
export function anchorId(field: string): string {
	const [kind, id] = field.split(':', 2);
	switch (kind) {
		case 'group':
			return `ingredient-group-name-${id}`;
		case 'quantity':
		case 'unit':
		case 'name':
		case 'note':
			return `ingredient-${kind}-${id}`;
		case 'step':
			return `step-${id}`;
		case 'tag':
		case 'tags':
			return 'editor-tags';
		case 'ingredientGroups':
			return 'editor-section-ingredients';
		case 'steps':
			return 'editor-section-steps';
	}
	return `editor-${field}`;
}

/** Normalizes a typed tag: trimmed and lower-cased, so `Dessert` and
 * ` dessert ` are the same tag. */
export function normalizeTag(tag: string): string {
	return tag.trim().toLowerCase();
}

/** Whether two tags are one, as the tag filter matches them. */
export const sameTag = (a: string, b: string) => normalizeTag(a) === normalizeTag(b);

/** Marks the rows an import was unsure about, so the editor can ask. */
export function applyReview(form: RecipeForm, review: DraftReview[]): RecipeForm {
	for (const { group, ingredient, line, invented } of review) {
		const row = form.ingredientGroups[group]?.ingredients[ingredient];
		if (!row) continue;
		row.source = line;
		if (invented) row.invented = true;
	}
	return form;
}

/** True when the form differs from the snapshot it started out as. */
export function isDirty(form: RecipeForm, initial: RecipeForm): boolean {
	return JSON.stringify(form) !== JSON.stringify(initial);
}
