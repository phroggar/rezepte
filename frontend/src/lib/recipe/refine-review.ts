import type { IngredientRef, RecipeInput } from '#lib/api/recipes.js';
import type { RefineAnswer, RefineRecipe, RefineResult } from '#lib/api/refine.js';
import { scanPhotos, type ScanJob } from '#lib/api/scan.js';
import type { Pick, Proposal } from '#lib/refine/bulk.js';
import { ScanPages } from '#lib/scan/pages.svelte.js';
import type { Region } from '#lib/scan/region.js';
import { blankToNull, type RecipeForm } from './form';
import { firstWordMatch, wordPattern } from './references';
import { FIELDS, placement, relatedPairs, type Choices } from './refine-apply';
import type { RefineSent } from './refine.svelte';

/** A recipe as compared: every optional list a list, every optional value null, the policy named. */
function canonical(r: RecipeInput) {
	return {
		title: r.title,
		description: r.description,
		servings: r.servings,
		prepMinutes: r.prepMinutes ?? null,
		cookMinutes: r.cookMinutes ?? null,
		sourceUrl: r.sourceUrl ?? null,
		sourceName: r.sourceName ?? null,
		tags: r.tags ?? [],
		ingredientGroups: r.ingredientGroups.map((g) => ({
			name: g.name ?? null,
			ingredients: g.ingredients.map((i) => ({
				quantity: i.quantity ?? null,
				unit: i.unit ?? null,
				name: i.name,
				note: i.note ?? null
			}))
		})),
		steps: r.steps.map((s) => ({
			text: s.text,
			references: (s.references ?? []).map((ref) => ({
				word: ref.word,
				groupName: ref.groupName ?? null,
				ingredientName: ref.ingredientName
			})),
			times: (s.times ?? []).map((t) => ({
				phrase: t.phrase,
				seconds: t.seconds,
				maxSeconds: t.maxSeconds ?? null
			})),
			photos: (s.photos ?? []).map((p) => ({ phrase: p.phrase, imageId: p.imageId }))
		})),
		// The service omits an empty policy, and an empty one creates "default".
		editPolicy: r.editPolicy || 'default'
	};
}

/**
 * Whether the form (as `toInput`) is still the recipe a refine was sent
 * with: deep equality after the wire's leniencies (an omitted policy, null
 * for an empty list) are evened out. Decides the review's normal mode.
 */
export function sameInput(a: RecipeInput, b: RefineRecipe): boolean {
	return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** Unchanged neighbors folded into one line: row names, or step numbers. */
export type Context = { names: string[] };

/**
 * One block of the review, in document order. `anchor` is what its verb
 * names: the field (`servings`), the row's name, the step's number, the
 * removed tag, or for an add the row or step it follows (none: at the
 * start). A `replace` block is a removed row with the related add that may
 * replace it, in the row's place. A `new-field` block holds consecutive fields the sent recipe
 * left empty, each an add; `anchor` names the first. A new group's block has the new name as `group` and the group it
 * follows as `anchor`. `context` folds the unchanged neighbors before the
 * block, `after` those after the last block of its group or of the steps.
 */
export type Block = {
	section: 'basics' | 'photos' | 'ingredients' | 'steps';
	group?: string;
	verb: 'change' | 'remove' | 'replace' | 'add' | 'new-group' | 'new-tag' | 'new-field';
	anchor?: string;
	proposals: Proposal[];
	context?: Context;
	after?: Context;
};

/**
 * A link a proposal would lose; `steps` (1-based, each once) for a removed
 * ingredient's, `removed` the ingredient's name where the review also
 * proposes removing the ingredient the link names.
 */
export type LostLink = {
	kind: 'ref' | 'time' | 'photo';
	phrase: string;
	steps?: number[];
	removed?: string;
};

/** A sent page, offered for the recipe's photos: the whole page, with the region the AI read. */
export type SentPhoto = { file: Blob; region: Region | null };

/** What Undo after an apply needs: the answer and the form before and after. */
export type AppliedUndo = { result: RefineResult; before: RecipeForm; after: RecipeForm };

/** A closed review's state, kept for the editor session. */
export type ReviewMemory = {
	picks: Map<string, Pick>;
	edits: Choices['edits'];
	rescale: boolean;
	undo: AppliedUndo | null;
};

/**
 * Per job id, what the member sent and their review so far, and whether
 * they left it for the wait (`atWait`). The editor session only: a reload
 * forgets it, and `sentFromJob` rebuilds the input.
 */
export const refineSessions = new Map<
	string,
	{ input?: RefineSent; review?: ReviewMemory; atWait?: boolean }
>();

/** Lets go of what was sent as `sent`: its pages' own previews. */
export function releaseSent(sent: RefineSent | undefined) {
	for (const page of sent?.pages ?? []) URL.revokeObjectURL(page.preview);
}

/** Forgets job `id`'s session, and with it the previews its sent pages own. */
export function dropSession(id: string) {
	releaseSent(refineSessions.get(id)?.input);
	refineSessions.delete(id);
}

/** The input of a job no session remembers (a reload, another device): its note, photos and mode. */
export async function sentFromJob(job: ScanJob): Promise<RefineSent> {
	const pages = new ScanPages();
	if (job.photos > 0) {
		await pages.add(await scanPhotos(job));
		// Each page keeps its region, unless a page was refused and they shifted.
		if (pages.pages.length === job.photos)
			pages.pages.forEach((page, n) => pages.frame(page.id, job.regions[n] ?? null));
	}
	return {
		side: job.photos > 0 ? 'photo' : 'text',
		note: job.refine?.note ?? '',
		pages: pages.pages,
		scanMode: job.mode
	};
}

/** The row of the sent recipe a reference names, as `fromRecipe` resolves it. */
function refRow(recipe: RefineRecipe, ref: IngredientRef): string | null {
	const wanted = blankToNull(ref.groupName ?? '');
	const g = recipe.ingredientGroups.findIndex((group) => blankToNull(group.name ?? '') === wanted);
	const i =
		g < 0
			? -1
			: recipe.ingredientGroups[g].ingredients.findIndex(
					(row) => row.name.trim() === ref.ingredientName.trim()
				);
	return i < 0 ? null : `${g}/${i}`;
}

/**
 * Every proposal starts taken, since the member asked the AI for them; a
 * deletion only when the member asked for the removals (the answer's
 * `removalsAsked`), and a related add then on "New", else on "Both". A
 * tag's deletion starts on "Remove" only when the service marks it
 * `asked` (the note names the tag), else on "Keep": the model writes the
 * whole tag list, and one it leaves a tag out of deletes it unasked.
 */
const preset = (asked: boolean) =>
	({
		add: 'on',
		change: 'new',
		delete: asked ? 'remove' : 'keep',
		related: asked ? 'new' : 'both'
	}) as const;

/** A block before the review's own proposals stand in it: their ids. */
type RawBlock = Omit<Block, 'proposals'> & { ids: string[] };

/**
 * Whether field `name` of the sent recipe counts as empty: no value, or the
 * servings of a recipe without a named ingredient, which are the new
 * recipe's default rather than the member's.
 */
function emptyField(recipe: RefineRecipe, name: (typeof FIELDS)[number]): boolean {
	const now = recipe[name];
	if (now === null || now === undefined || now === '') return true;
	if (name !== 'servings') return false;
	return (
		now === 0 || !recipe.ingredientGroups.some((g) => g.ingredients.some((r) => r.name.trim()))
	);
}

/**
 * The proposals of an answer, preselected and in document order, its
 * blocks, and the links each would lose (see `RefineReview`). `photos`
 * sent pages add one proposal each (`photo:<n>`), in a block of their own
 * after the basics; with `cover` the first is the title image and starts
 * ticked, every other starts unticked (often a cookbook page).
 */
export function buildReview(result: RefineResult, photos = 0, cover = false) {
	const { recipe, answer } = result;
	const presets = new Map<string, Pick>();
	const raw: RawBlock[] = [];
	const list: Proposal[] = [];
	const start = preset(!!answer.removalsAsked);
	const propose = (id: string, kind: Proposal['kind'], pick: Pick = start[kind]) => {
		presets.set(id, pick);
		list.push({ id, kind, pick, touched: false });
		return id;
	};

	for (const name of FIELDS) {
		if (answer.fields[name] === undefined) continue;
		// An empty field is filled, not changed: an add, grouped with the empty fields before it.
		if (emptyField(recipe, name)) {
			const id = propose(`field:${name}`, 'add');
			const last = raw.at(-1);
			if (last?.verb === 'new-field') last.ids.push(id);
			else raw.push({ section: 'basics', verb: 'new-field', anchor: name, ids: [id] });
			continue;
		}
		const id = propose(`field:${name}`, 'change');
		raw.push({ section: 'basics', verb: 'change', anchor: name, ids: [id] });
	}
	answer.tags.forEach((c, n) => {
		const id = propose(`tag:${n}`, c.op, c.op === 'delete' && !c.asked ? 'keep' : undefined);
		const last = raw.at(-1);
		if (c.op === 'delete')
			raw.push({ section: 'basics', verb: 'remove', anchor: c.tag, ids: [id] });
		else if (last?.verb === 'new-tag') last.ids.push(id);
		else raw.push({ section: 'basics', verb: 'new-tag', ids: [id] });
	});
	if (photos > 0)
		raw.push({
			section: 'photos',
			verb: 'add',
			ids: Array.from({ length: photos }, (_, n) =>
				propose(`photo:${n}`, 'add', cover && n === 0 ? 'on' : 'off')
			)
		});

	/**
	 * The blocks of one list (a group's rows, the steps): each item's own
	 * proposal, then the adds after it; the unchanged items in between
	 * fold into the next block's `context`, the last ones into `after`.
	 */
	const walk = (
		section: 'ingredients' | 'steps',
		group: string | undefined,
		names: string[],
		own: (i: number) => [string, 'change' | 'remove' | 'replace'] | undefined,
		adds: (i: number) => string[]
	) => {
		const start = raw.length;
		let gap: string[] = [];
		const push = (block: Omit<RawBlock, 'section' | 'group'>) => {
			raw.push({
				section,
				...(group !== undefined && { group }),
				...block,
				...(gap.length && { context: { names: gap } })
			});
			gap = [];
		};
		for (let i = -1; i < names.length; i++) {
			const self = i >= 0 ? own(i) : undefined;
			if (self) push({ verb: self[1], anchor: names[i], ids: [self[0]] });
			else if (i >= 0) gap.push(names[i]);
			const after = adds(i);
			if (after.length)
				push({
					verb: 'add',
					...(i >= 0 && { anchor: names[i] }),
					ids: after
				});
		}
		if (raw.length > start && gap.length) raw[raw.length - 1].after = { names: gap };
	};

	const verbOf = (op: string): 'change' | 'remove' => (op === 'change' ? 'change' : 'remove');
	// A related add and the delete of its row are one proposal, the add's,
	// in the row's place.
	const place = placement(answer);
	const { pairs, replacing } = place;
	const ingredientIds = answer.ingredients.map((c, n) =>
		pairs.has(n) ? '' : propose(`ingredient:${n}`, replacing.has(n) ? 'related' : c.op)
	);
	for (const [d, n] of pairs) ingredientIds[d] = ingredientIds[n];
	/** The new groups created after group `g` (-1: before the first), each one block. */
	const newGroupBlocks = (g: number, anchor: string | null | undefined) => {
		for (const [name, ns] of place.newGroups(g))
			raw.push({
				section: 'ingredients',
				group: name,
				verb: 'new-group',
				...(anchor && { anchor }),
				ids: ns.map((n) => ingredientIds[n])
			});
	};
	newGroupBlocks(-1, null);
	recipe.ingredientGroups.forEach((group, g) => {
		walk(
			'ingredients',
			group.name ?? undefined,
			group.ingredients.map((row) => row.name),
			(i) => {
				const n = place.rowOwn(g, i);
				if (n === undefined) return undefined;
				return [ingredientIds[n], pairs.has(n) ? 'replace' : verbOf(answer.ingredients[n].op)];
			},
			(i) =>
				place
					.rowAdds(g, i)
					.filter((n) => !replacing.has(n))
					.map((n) => ingredientIds[n])
		);
		newGroupBlocks(g, group.name);
	});

	const stepIds = answer.steps.map((c, n) => propose(`step:${n}`, c.op));
	walk(
		'steps',
		undefined,
		recipe.steps.map((_, i) => String(i + 1)),
		(i) => {
			const n = place.stepOwn(i);
			return n === undefined ? undefined : [stepIds[n], verbOf(answer.steps[n].op)];
		},
		(i) => place.stepAdds(i).map((n) => stepIds[n])
	);

	// The review's proposals in the blocks' order, which the bulk row and the footer count.
	const byId = new Map(list.map((p) => [p.id, p]));
	const proposals = raw.flatMap((b) => b.ids.map((id) => byId.get(id)!));
	return { proposals, blocks: raw, preset: presets, ...lostLinks(result, stepIds, ingredientIds) };
}

function lostLinks(result: RefineResult, stepIds: string[], ingredientIds: string[]) {
	const { recipe, answer } = result;
	const lost = new Map<string, LostLink[]>();
	const pointers = new Map<string, string>();
	// The rows the review proposes removing, by `group/ingredient`, with their names.
	const deleted = new Map<string, string>();
	for (const c of answer.ingredients)
		if (c.op === 'delete')
			deleted.set(
				`${c.group}/${c.ingredient}`,
				recipe.ingredientGroups[c.group].ingredients[c.ingredient].name
			);
	// A phrase linked twice is lost once.
	const lose = (id: string, link: LostLink) => {
		const links = lost.get(id) ?? [];
		if (!links.some((l) => l.kind === link.kind && l.phrase === link.phrase))
			lost.set(id, [...links, link]);
	};
	answer.steps.forEach((c, n) => {
		if (c.op === 'add') return;
		const step = recipe.steps[c.step];
		const text = c.op === 'change' ? (c.text ?? '') : '';
		const gone = (phrase: string) => firstWordMatch(text, phrase) === null;
		if (c.op === 'change') {
			for (const ref of step.references ?? [])
				if (gone(ref.word)) {
					const removed = deleted.get(refRow(recipe, ref) ?? '');
					lose(stepIds[n], { kind: 'ref', phrase: ref.word, ...(removed && { removed }) });
				}
			for (const time of step.times ?? [])
				if (gone(time.phrase)) lose(stepIds[n], { kind: 'time', phrase: time.phrase });
		}
		for (const photo of step.photos ?? [])
			if (gone(photo.phrase)) lose(stepIds[n], { kind: 'photo', phrase: photo.phrase });
	});
	answer.ingredients.forEach((c, n) => {
		if (c.op !== 'delete') return;
		const name = recipe.ingredientGroups[c.group].ingredients[c.ingredient].name;
		const named = answer.steps.findIndex(
			(s) => s.op === 'change' && wordPattern(name).test(s.text ?? '')
		);
		if (named >= 0) {
			pointers.set(ingredientIds[n], stepIds[named]);
			return;
		}
		const steps = recipe.steps.flatMap((step, s) =>
			(step.references ?? []).some((ref) => refRow(recipe, ref) === `${c.group}/${c.ingredient}`)
				? [s + 1]
				: []
		);
		if (steps.length) lose(ingredientIds[n], { kind: 'ref', phrase: name, steps });
	});
	return { lostLinks: lost, pointers };
}

/**
 * The choices on `answer` as `applyRefine` takes them; `edits` copied. A
 * field filled as an add ('on' or 'off') is a change on "New" or "Before".
 * A related add's pick decides the add and its row's delete: "New" takes
 * the add and removes the row, "Both" takes the add, "Before" neither.
 */
export function choicesOf(
	answer: RefineAnswer,
	pick: (id: string) => Pick,
	edits: Choices['edits'],
	rescale: boolean
): Choices {
	const { pairs, replacing } = relatedPairs(answer);
	return {
		fields: Object.fromEntries(
			FIELDS.filter((name) => answer.fields[name] !== undefined).map((name) => {
				const p = pick(`field:${name}`);
				return [name, p === 'on' ? 'new' : p === 'off' ? 'old' : p];
			})
		),
		ingredients: answer.ingredients.map((_, n) => {
			const add = pairs.get(n);
			if (add !== undefined) return pick(`ingredient:${add}`) === 'new' ? 'remove' : 'keep';
			const p = pick(`ingredient:${n}`);
			if (replacing.has(n)) return p === 'old' ? 'off' : 'on';
			return p;
		}),
		steps: answer.steps.map((_, n) => pick(`step:${n}`)),
		tags: answer.tags.map((_, n) => pick(`tag:${n}`)),
		edits: new Map(edits),
		rescale
	};
}
