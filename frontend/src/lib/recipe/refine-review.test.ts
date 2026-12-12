import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { RecipeInput } from '#lib/api/recipes.js';
import type { RefineAnswer, RefineResult } from '#lib/api/refine.js';
import type { ScanJob } from '#lib/api/scan.js';
import type { RefineSent } from './refine.svelte';
import type { SentPhoto } from './refine-review';
import { fromRecipe, isDirty, toInput, type RecipeForm } from './form';

const scanPhotos = vi.fn(async (job: ScanJob) =>
	Array.from({ length: job.photos }, (_, n) => new File(['x'], `scan-${n + 1}.jpg`))
);
vi.mock('#lib/api/scan.js', () => ({ scanPhotos: (job: ScanJob) => scanPhotos(job) }));
vi.mock('#lib/scan/photo.js', () => ({
	PhotoError: class extends Error {},
	prepare: async (file: File) => ({ upload: file, width: 10, height: 10, ratio: 1 }),
	galleryFile: (file: File) => file
}));
const { RefineReview } = await import('./refine-review.svelte');
const { buildReview, dropSession, refineSessions, sameInput, sentFromJob } =
	await import('./refine-review');
const { counts, tally } = await import('#lib/refine/bulk.js');
const { appliedCounts } = await import('#lib/refine/applied.js');

/** The `refine` event the Go service wrote for the e2e stub. */
const happy: RefineResult = JSON.parse(
	readFileSync(new URL('../../../e2e/fixtures/refine/happy.sse', import.meta.url), 'utf8')
		.split('event: refine\n')[1]
		.split('\n')[0]
		.slice('data: '.length)
);

const sent = (): RecipeForm => fromRecipe(happy.recipe);
const answer = (over: Partial<RefineAnswer>): RefineAnswer => ({
	fields: {},
	ingredients: [],
	steps: [],
	tags: [],
	unreadable: 0,
	...over
});
const result = (over: Partial<RefineAnswer>, recipe = happy.recipe): RefineResult => ({
	recipe,
	answer: answer(over)
});

describe('sameInput', () => {
	it('is true for the sent form, false after an edit', () => {
		const form = sent();
		const input = toInput(form);
		expect(sameInput(input, happy.recipe)).toBe(true);
		form.ingredientGroups[0].ingredients[1].quantity = '3';
		expect(sameInput(toInput(form), input)).toBe(false);
		const steps = sent();
		steps.steps[1].times = [];
		expect(sameInput(toInput(steps), input)).toBe(false);
	});

	it('treats editPolicy missing vs "" and null vs [] as equal', () => {
		const form = sent();
		form.tags = [];
		const input = toInput(form);
		const loose = structuredClone(input) as unknown as Record<string, unknown>;
		delete loose.editPolicy;
		loose.tags = null;
		const steps = loose.steps as Record<string, unknown>[];
		steps[2].references = null;
		steps[1].photos = [];
		steps[2].times = null;
		expect(sameInput(input, loose as unknown as RecipeInput)).toBe(true);
		expect(sameInput(input, { ...input, editPolicy: '' as never })).toBe(true);
		expect(sameInput(input, { ...input, editPolicy: 'locked' })).toBe(false);
	});
});

describe('a related add', () => {
	// "Mehl" typed, the page's "Weizenmehl" and "Zucker": the service puts both adds after the row, in the page's order, and relates the first to the row it deletes.
	const typed: RecipeInput = {
		...happy.recipe,
		steps: [],
		ingredientGroups: [
			{ name: null, ingredients: [{ quantity: 2, unit: 'EL', name: 'Mehl', note: null }] }
		]
	};
	const pageAnswer = (asked: boolean) =>
		result(
			{
				ingredients: [
					{
						op: 'add',
						group: 0,
						ingredient: 0,
						value: { quantity: 250, unit: 'g', name: 'Weizenmehl', note: null },
						check: false,
						related: 0
					},
					{
						op: 'add',
						group: 0,
						ingredient: 0,
						value: { quantity: 80, unit: 'g', name: 'Zucker', note: null },
						check: false
					},
					{ op: 'delete', group: 0, ingredient: 0, check: false }
				],
				removalsAsked: asked
			},
			typed
		);

	it("is one proposal with the row's delete, in the row's place, on New when the removal was asked", () => {
		const review = new RefineReview(pageAnswer(true), fromRecipe(typed));
		expect(review.proposals.map((p) => [p.id, p.kind, p.pick])).toEqual([
			['ingredient:0', 'related', 'new'],
			['ingredient:1', 'add', 'on']
		]);
		expect(review.blocks.map((b) => [b.verb, b.anchor, b.proposals.map((p) => p.id)])).toEqual([
			['replace', 'Mehl', ['ingredient:0']],
			['add', 'Mehl', ['ingredient:1']]
		]);
		expect(new RefineReview(pageAnswer(false), fromRecipe(typed)).proposals[0].pick).toBe('both');
	});

	it('applies each pick to the add and the delete: New replaces, Both adds, Before keeps', () => {
		const names = (pick: 'new' | 'both' | 'old') => {
			const form = fromRecipe(typed);
			const review = new RefineReview(pageAnswer(true), form);
			review.proposals.find((p) => p.kind === 'related')!.pick = pick;
			expect(review.choices.ingredients).toEqual(
				{ new: ['on', 'on', 'remove'], both: ['on', 'on', 'keep'], old: ['off', 'on', 'keep'] }[
					pick
				]
			);
			// The editor counts the pick as the review does: "New" is one change.
			expect(review.apply(form)!.changed).toBe(counts(review.proposals).taken);
			return form.ingredientGroups[0].ingredients.map((r) => `${r.name} ${r.quantity} ${r.unit}`);
		};
		// The page's order: the related line, then the line it lists after it.
		expect(names('new')).toEqual(['Weizenmehl 250 g', 'Zucker 80 g']);
		expect(names('both')).toEqual(['Mehl 2 EL', 'Weizenmehl 250 g', 'Zucker 80 g']);
		expect(names('old')).toEqual(['Mehl 2 EL', 'Zucker 80 g']);
	});

	it('counts New as a change and Both as an add, and Take all leaves the row alone', () => {
		const review = new RefineReview(pageAnswer(true), fromRecipe(typed));
		const related = review.proposals[0];
		expect(counts(review.proposals)).toMatchObject({ taken: 2, added: 1, changed: 1, removed: 0 });
		related.pick = 'both';
		expect(counts(review.proposals)).toMatchObject({ taken: 2, added: 2, changed: 0 });
		related.pick = 'old';
		expect(counts(review.proposals)).toMatchObject({ taken: 1, added: 1, unchosen: 1 });
		expect(tally(review.proposals)).toEqual({ added: 1, changed: 0, removed: 0 });
	});

	it('the editor counts what the review counts, for each pick of a related pair', () => {
		// Three typed rows each with a related add, one per pick, beside a plain change, add and delete.
		const row = (name: string) => ({ quantity: 1, unit: 'EL', name, note: null });
		const recipe: RecipeInput = {
			...happy.recipe,
			steps: [],
			ingredientGroups: [
				{ name: null, ingredients: ['Mehl', 'Zucker', 'Salz', 'Öl', 'Ei'].map(row) }
			]
		};
		const add = (ingredient: number, name: string, related?: number) => ({
			op: 'add' as const,
			group: 0,
			ingredient,
			value: { quantity: 2, unit: 'g', name, note: null },
			check: false,
			...(related !== undefined && { related })
		});
		const del = (ingredient: number) => ({
			op: 'delete' as const,
			group: 0,
			ingredient,
			check: false
		});
		const mixed = result(
			{
				ingredients: [
					add(0, 'Weizenmehl', 0),
					del(0),
					add(1, 'Puderzucker', 1),
					del(1),
					add(2, 'Meersalz', 2),
					del(2),
					{ op: 'change', group: 0, ingredient: 3, value: row('Rapsöl'), check: false },
					add(4, 'Milch'),
					del(4)
				],
				removalsAsked: true
			},
			recipe
		);
		const form = fromRecipe(recipe);
		const review = new RefineReview(mixed, form);
		const related = review.proposals.filter((p) => p.kind === 'related');
		expect(related).toHaveLength(3);
		related.forEach((p, i) => (p.pick = (['new', 'both', 'old'] as const)[i]));
		for (const p of review.proposals) if (p.kind === 'delete') p.pick = 'remove';
		const taken = counts(review.proposals);
		const applied = review.apply(form)!;
		expect(applied.changed).toBe(taken.taken);
		const section = appliedCounts(applied).get('editor-section-ingredients')!;
		// New replaces Mehl (→), plus the change (→); Both and the plain add (+); the delete (-).
		expect(section).toEqual({ change: 2, add: 2, delete: 1 });
		expect(section.change + section.add + section.delete).toBe(taken.taken);
		expect([taken.changed, taken.added, taken.removed]).toEqual([2, 2, 1]);
	});
});

describe('RefineReview', () => {
	it('is in changed mode when the form moved since sending', () => {
		expect(new RefineReview(happy, sent()).mode).toBe('normal');
		const form = sent();
		form.title = 'Rouladen';
		expect(new RefineReview(happy, form).mode).toBe('changed');
	});

	it('rechecks at apply and switches to changed mode instead of applying', () => {
		const form = sent();
		const review = new RefineReview(happy, form);
		form.steps[0].text += ' Fertig.';
		const before = structuredClone(form);
		expect(review.apply(form)).toBeNull();
		expect(review.mode).toBe('changed');
		expect(isDirty(form, before)).toBe(false);

		// A form that moved after the review opened is caught by apply itself.
		const other = sent();
		const late = new RefineReview(happy, other);
		other.servings = '2';
		expect(late.apply(other)).toBeNull();
		expect(late.mode).toBe('changed');
		expect(other.servings).toBe('2');
	});

	it('applies the choices in normal mode and keeps what Undo needs', () => {
		const form = sent();
		const review = new RefineReview(happy, form);
		const before = structuredClone(form);
		const applied = review.apply(form);
		// Everything is preselected: the note asked for the removal too (`removalsAsked`).
		expect(applied?.changed).toBe(7);
		expect(applied?.photos).toBeUndefined();
		expect(review.undo).not.toBeNull();
		expect(review.canUndo(form)).toBe(true);
		review.restore(form);
		expect(isDirty(form, before)).toBe(false);
		// Undone, the same review opens again on the same form.
		expect(review.mode).toBe('normal');
		expect(review.undo).toBeNull();

		review.apply(form);
		form.title = 'Anders';
		expect(review.canUndo(form)).toBe(false);
	});

	it('preselects new for changes, keep for deletes, on for adds and empty fields', () => {
		const untitled = { ...happy.recipe, title: '', prepMinutes: null };
		const r = result(
			{
				fields: { title: 'Rouladen', prepMinutes: 20, servings: 6 },
				ingredients: happy.answer.ingredients,
				steps: happy.answer.steps,
				tags: [{ op: 'delete', tag: 'Sonntag' }, ...happy.answer.tags]
			},
			untitled
		);
		const review = new RefineReview(r, fromRecipe(untitled));
		expect(Object.fromEntries(review.proposals.map((p) => [p.id, p.pick]))).toEqual({
			'field:title': 'on',
			'field:servings': 'new',
			'field:prepMinutes': 'on',
			'tag:0': 'keep',
			'tag:1': 'on',
			'ingredient:0': 'new',
			'ingredient:1': 'keep',
			'ingredient:2': 'on',
			'step:0': 'on',
			'step:1': 'new'
		});
		expect(review.proposals.every((p) => !p.touched)).toBe(true);
		// The member asked for the removals (a note, an import): each row's deletion starts on
		// "Remove", untouched; a tag's stays on "Keep", since an incomplete tag list deletes it unasked.
		const noted = new RefineReview(
			{ ...r, answer: { ...r.answer, removalsAsked: true } },
			fromRecipe(untitled)
		);
		expect(noted.proposals.filter((p) => p.kind === 'delete').map((p) => p.pick)).toEqual([
			'keep',
			'remove'
		]);
		// Unless the service marks it asked: the note named the tag.
		const named = new RefineReview(
			{
				...r,
				answer: {
					...r.answer,
					removalsAsked: true,
					tags: r.answer.tags.map((t) => (t.op === 'delete' ? { ...t, asked: true } : t))
				}
			},
			fromRecipe(untitled)
		);
		expect(named.proposals.find((p) => p.id === 'tag:0')?.pick).toBe('remove');
		expect(noted.proposals.every((p) => !p.touched)).toBe(true);
		// An empty field filled is a change on "New" for the apply.
		expect(review.choices).toMatchObject({
			fields: { title: 'new', servings: 'new', prepMinutes: 'new' },
			ingredients: ['new', 'keep', 'on'],
			steps: ['on', 'new'],
			tags: ['keep', 'on'],
			rescale: true
		});
		// Each empty field is an add of its own block where a real change stands between them.
		expect(review.blocks.slice(0, 3).map((b) => [b.verb, b.proposals.map((p) => p.id)])).toEqual([
			['new-field', ['field:title']],
			['change', ['field:servings']],
			['new-field', ['field:prepMinutes']]
		]);
		review.proposals[0].pick = 'off';
		expect(review.choices.fields.title).toBe('old');
	});

	it('groups consecutive empty fields and counts the servings of a recipe without rows as empty', () => {
		const empty = {
			...happy.recipe,
			title: '',
			description: '',
			prepMinutes: null,
			ingredientGroups: [{ name: null, ingredients: [] }],
			steps: []
		};
		const r = result(
			{
				fields: {
					title: 'Apfelkuchen',
					description: 'Für 12 Stücke.',
					servings: 12,
					prepMinutes: 30
				}
			},
			empty
		);
		const review = new RefineReview(r, fromRecipe(empty));
		expect(review.blocks.map((b) => [b.verb, b.anchor, b.proposals.map((p) => p.id)])).toEqual([
			[
				'new-field',
				'title',
				['field:title', 'field:description', 'field:servings', 'field:prepMinutes']
			]
		]);
		expect(review.proposals.every((p) => p.kind === 'add' && p.pick === 'on')).toBe(true);
		const form = fromRecipe(empty);
		review.apply(form);
		expect(form.servings).toBe('12');
		expect(form.title).toBe('Apfelkuchen');
	});

	it('offers every sent page for the photos, the first ticked as the title image, after the basics', () => {
		const page = (n: number) => ({ file: new Blob([String(n)]), region: null });
		const photos = [
			{ file: new Blob(['0']), region: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } },
			page(1),
			page(2)
		];
		const form = sent();
		const review = new RefineReview(happy, form, undefined, photos, true);
		const at = review.blocks.findIndex((b) => b.section === 'photos');
		expect(review.blocks[at]).toMatchObject({ verb: 'add' });
		expect(review.blocks[at].proposals).toEqual([
			{ id: 'photo:0', kind: 'add', pick: 'on', touched: false },
			{ id: 'photo:1', kind: 'add', pick: 'off', touched: false },
			{ id: 'photo:2', kind: 'add', pick: 'off', touched: false }
		]);
		expect(review.blocks[at - 1].section).toBe('basics');
		expect(review.blocks[at + 1].section).toBe('ingredients');
		// The bulk button leaves the unticked pages alone: they are often cookbook pages.
		expect(review.bulk.map((p) => p.id)).not.toContain('photo:1');
		expect(review.bulk.map((p) => p.id)).toContain('photo:0');
		review.proposals.find((p) => p.id === 'photo:1')!.pick = 'on';
		const applied = review.apply(form);
		expect(applied?.photos).toEqual([photos[0], photos[1]]);
		expect(applied?.changed).toBe(9);

		const left = new RefineReview(happy, sent(), undefined, photos, true);
		left.proposals.find((p) => p.id === 'photo:0')!.pick = 'off';
		expect(left.apply(sent())?.photos).toBeUndefined();
		// Without sent pages there is no such proposal.
		expect(new RefineReview(happy, sent()).blocks.some((b) => b.section === 'photos')).toBe(false);
	});

	it('offers every page unticked to a recipe that has photos', () => {
		const photos = [0, 1].map((n) => ({ file: new Blob([String(n)]), region: null }));
		const review = new RefineReview(happy, sent(), undefined, photos, false);
		const offered = review.proposals.filter((p) => p.id.startsWith('photo:'));
		expect(offered.map((p) => [p.id, p.pick])).toEqual([
			['photo:0', 'off'],
			['photo:1', 'off']
		]);
		expect(review.bulk.some((p) => p.id.startsWith('photo:'))).toBe(false);
		expect(review.apply(sent())?.photos).toBeUndefined();
	});

	it('builds blocks in document order and skips empty sections', () => {
		const review = new RefineReview(happy, sent());
		expect(
			review.blocks.map((b) => [b.section, b.verb, b.group, b.anchor, b.proposals.map((p) => p.id)])
		).toEqual([
			['basics', 'change', undefined, 'servings', ['field:servings']],
			['basics', 'new-tag', undefined, undefined, ['tag:0']],
			['ingredients', 'change', undefined, 'Senf', ['ingredient:0']],
			['ingredients', 'remove', undefined, 'Gewürzgurken', ['ingredient:1']],
			['ingredients', 'new-group', 'Zum Servieren', 'Für die Soße', ['ingredient:2']],
			['steps', 'add', undefined, undefined, ['step:0']],
			['steps', 'change', undefined, '3', ['step:1']]
		]);
		// The proposals are the review's own, in document order.
		expect(review.proposals.map((p) => p.id)).toEqual(
			review.blocks.flatMap((b) => b.proposals.map((p) => p.id))
		);

		const steps = new RefineReview(result({ steps: happy.answer.steps }), sent());
		expect(steps.blocks.map((b) => b.section)).toEqual(['steps', 'steps']);
	});

	it('shows a new group at the section start before a named first group', () => {
		const dip = { quantity: 200, unit: 'g', name: 'Joghurt', note: null };
		// The service sends -1 only for a named first group, which keeps its heading.
		const named = {
			...happy.recipe,
			ingredientGroups: happy.recipe.ingredientGroups.map((g, i) =>
				i === 0 ? { ...g, name: 'Für die Rouladen' } : g
			)
		};
		const review = new RefineReview(
			result(
				{
					ingredients: [
						{
							op: 'change',
							group: 0,
							ingredient: 1,
							value: { ...dip, name: 'Senf' },
							check: false
						},
						{ op: 'add', group: -1, ingredient: -1, newGroup: 'Dip', value: dip, check: false }
					]
				},
				named
			),
			fromRecipe(named)
		);
		expect(review.blocks.map((b) => [b.verb, b.group, b.anchor])).toEqual([
			['new-group', 'Dip', undefined],
			['change', 'Für die Rouladen', 'Senf']
		]);
	});

	it('counts unchanged neighbors in one context line', () => {
		const r = result({
			ingredients: [
				{
					op: 'add',
					group: 0,
					ingredient: 2,
					value: { quantity: 1, unit: null, name: 'Zwiebel', note: null },
					check: false
				},
				{
					op: 'add',
					group: 0,
					ingredient: 2,
					value: { quantity: 1, unit: null, name: 'Möhre', note: null },
					check: false
				},
				{ op: 'delete', group: 0, ingredient: 4, check: false }
			],
			steps: [{ op: 'change', step: 2, text: 'Abschmecken.' }]
		});
		const review = new RefineReview(r, sent());
		const [adds, remove, step] = review.blocks;
		expect(adds).toMatchObject({
			verb: 'add',
			anchor: 'Speck',
			context: { names: ['Rinderrouladen', 'Senf', 'Speck'] }
		});
		expect(adds.proposals).toHaveLength(2);
		expect(remove).toMatchObject({
			verb: 'remove',
			anchor: 'Salz',
			context: { names: ['Gewürzgurken'] }
		});
		expect(remove.after).toBeUndefined();
		expect(step).toMatchObject({ context: { names: ['1', '2'] } });

		const head = new RefineReview(
			result({ steps: [{ op: 'change', step: 0, text: 'Rouladen belegen.' }] }),
			sent()
		);
		expect(head.blocks[0].context).toBeUndefined();
		expect(head.blocks[0].after).toEqual({ names: ['2', '3'] });
	});

	it('lists the links a deleted ingredient takes, per step', () => {
		const recipe = structuredClone(happy.recipe);
		recipe.steps[2].references.push({ word: 'Speck', groupName: null, ingredientName: 'Speck' });
		const review = new RefineReview(
			result({ ingredients: [{ op: 'delete', group: 0, ingredient: 2, check: false }] }, recipe),
			fromRecipe(recipe)
		);
		expect(review.lostFor('ingredient:0')).toEqual([
			{ kind: 'ref', phrase: 'Speck', steps: [1, 3] }
		]);
		expect(review.pointers.size).toBe(0);
	});

	it('lists the links a changed or deleted step loses', () => {
		const recipe = structuredClone(happy.recipe);
		recipe.steps[1].photos = [{ phrase: 'anbraten', imageId: 'img1' }];
		const review = new RefineReview(
			result(
				{
					steps: [
						{ op: 'change', step: 1, text: 'Mit Rotwein schmoren.' },
						{ op: 'delete', step: 0 }
					]
				},
				recipe
			),
			fromRecipe(recipe)
		);
		expect(review.lostFor('step:0')).toEqual([
			{ kind: 'time', phrase: '90 Minuten' },
			{ kind: 'photo', phrase: 'anbraten' }
		]);
		const del = new RefineReview(
			result({ steps: [{ op: 'delete', step: 1 }] }, recipe),
			fromRecipe(recipe)
		);
		expect(del.lostFor('step:0')).toEqual([{ kind: 'photo', phrase: 'anbraten' }]);
	});

	it('names a repeated phrase once, and each step once', () => {
		const recipe = structuredClone(happy.recipe);
		const speck = { word: 'Speck', groupName: null, ingredientName: 'Speck' };
		recipe.steps[2].references.push(speck, speck);
		recipe.steps[1].times = [...recipe.steps[1].times, ...recipe.steps[1].times];
		const review = new RefineReview(
			result(
				{
					ingredients: [{ op: 'delete', group: 0, ingredient: 2, check: false }],
					steps: [{ op: 'change', step: 1, text: 'Mit Rotwein schmoren.' }]
				},
				recipe
			),
			fromRecipe(recipe)
		);
		expect(review.lostFor('ingredient:0')).toEqual([
			{ kind: 'ref', phrase: 'Speck', steps: [1, 3] }
		]);
		expect(review.lostFor('step:0')).toEqual([{ kind: 'time', phrase: '90 Minuten' }]);
	});

	it('points a deletion at the changed step that still names its ingredient', () => {
		const review = new RefineReview(
			result({
				ingredients: [{ op: 'delete', group: 0, ingredient: 2, check: false }],
				steps: [{ op: 'change', step: 0, text: 'Rouladen mit Senf und Speck belegen.' }]
			}),
			sent()
		);
		expect(review.pointers.get('ingredient:0')).toBe('step:0');
		expect(review.lostFor('ingredient:0')).toEqual([]);
	});

	it('marks a changed step’s lost link to an ingredient the review also removes', () => {
		const review = new RefineReview(
			result({
				ingredients: [{ op: 'delete', group: 0, ingredient: 2, check: false }],
				steps: [{ op: 'change', step: 0, text: 'Rouladen mit Senf bestreichen.' }]
			}),
			sent()
		);
		expect(review.lostFor('step:0')).toContainEqual({
			kind: 'ref',
			phrase: 'Speck',
			removed: 'Speck'
		});
	});

	it('round-trips choices, edits and rescale through its memory', () => {
		const review = new RefineReview(happy, sent());
		review.proposals[0].pick = 'old';
		review.proposals[0].touched = true;
		review.edits.set('field:servings', '8');
		review.edits.set('ingredient:2', {
			quantity: 2,
			unit: 'Bund',
			name: 'Petersilie',
			note: null
		});
		review.rescale = false;
		const memory = review.memory();
		refineSessions.set('j1', {
			input: { side: 'text', note: 'mehr', pages: [], scanMode: 'text' },
			review: memory
		});

		const back = new RefineReview(happy, sent(), refineSessions.get('j1')!.review);
		expect(back.choices).toEqual(review.choices);
		expect(back.proposals[0]).toMatchObject({ pick: 'old', touched: true });
		expect(back.proposals[1]).toMatchObject({ pick: 'on', touched: false });
		expect(back.edits.get('field:servings')).toBe('8');
		expect(back.rescale).toBe(false);
		// The memory is a copy: later picks do not reach it.
		review.proposals[0].pick = 'new';
		expect(memory.picks.get('field:servings')).toBe('old');
	});

	it('knows whether the member chose anything, a pick put back included', () => {
		const review = new RefineReview(happy, sent());
		expect(review.chosen).toBe(false);
		const start = review.proposals[0].pick;
		review.proposals[0].pick = 'old';
		expect(review.chosen).toBe(true);
		review.proposals[0].pick = start;
		expect(review.chosen).toBe(false);
		review.edits.set('field:servings', '8');
		expect(review.chosen).toBe(true);
	});

	it('counts the rescale switch only while the servings are on New', () => {
		const review = new RefineReview(happy, sent());
		expect(review.choices.fields.servings).toBe('new');
		review.rescale = false;
		expect(review.chosen).toBe(true);
		review.rescale = true;
		expect(review.chosen).toBe(false);
		// Without a servings change the switch never shows.
		const fields = { ...happy.answer.fields, servings: undefined };
		const other = new RefineReview({ ...happy, answer: { ...happy.answer, fields } }, sent());
		other.rescale = false;
		expect(other.chosen).toBe(false);
	});
});

describe("the wait's tally", () => {
	it('counts what the review shows: a filled time is new, the page an add', () => {
		// The demo's "Brot" refined by the photo of a printed Apfelkuchen page:
		// the tally said 11 New / 4 Changed, the review 14 New / 2 Changed.
		const ingredient = (name: string) => ({ quantity: null, unit: null, name, note: null });
		const brot: RecipeInput = {
			title: 'Brot',
			description: '',
			servings: 4,
			prepMinutes: null,
			cookMinutes: null,
			sourceUrl: null,
			sourceName: null,
			tags: [],
			ingredientGroups: [{ name: null, ingredients: [ingredient('Test')] }],
			steps: []
		};
		const row = (name: string) =>
			({ op: 'add', group: 0, ingredient: 0, value: ingredient(name), check: false }) as const;
		const apfelkuchen = result(
			{
				fields: { title: 'Omas Apfelkuchen', servings: 12, prepMinutes: 20, cookMinutes: 60 },
				ingredients: ['Mehl', 'Zucker', 'Butter', 'Eier', 'Backpulver', 'Milch', 'Äpfel'].map(row),
				steps: ['Teig rühren.', 'Äpfel schälen.', 'Belegen.', 'Backen.'].map((text) => ({
					op: 'add' as const,
					step: -1,
					text
				}))
			},
			brot
		);
		const page: SentPhoto = { file: new File(['x'], 'page.jpg'), region: null };
		const review = new RefineReview(apfelkuchen, fromRecipe(brot), undefined, [page], true);
		const shown = counts(review.proposals);
		expect({ added: shown.added, changed: shown.changed }).toEqual({ added: 14, changed: 2 });
		expect(tally(buildReview(apfelkuchen, 1, true).proposals)).toEqual({
			added: shown.added,
			changed: shown.changed,
			removed: shown.removed + shown.kept
		});
	});
});

describe('dropSession', () => {
	it("forgets the session and revokes its sent pages' previews", () => {
		const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		const page = { id: 'p1', preview: 'blob:sent-1' } as RefineSent['pages'][number];
		refineSessions.set('j2', {
			input: { side: 'photo', note: '', pages: [page], scanMode: 'text' }
		});
		dropSession('j2');
		expect(refineSessions.has('j2')).toBe(false);
		expect(revoke).toHaveBeenCalledWith('blob:sent-1');
		revoke.mockRestore();
	});
});

describe('sentFromJob', () => {
	const job = (over: Partial<ScanJob>): ScanJob =>
		({
			id: 'j1',
			state: 'done',
			title: 'Rouladen',
			startedAt: '',
			finishedAt: null,
			reason: null,
			photos: 0,
			mode: 'text',
			model: 'local',
			regions: [],
			refine: { recipeId: 'r1', note: 'mehr Soße' },
			...over
		}) as ScanJob;

	it('rebuilds a text refine from its note', async () => {
		const input = await sentFromJob(job({}));
		expect(input).toEqual({ side: 'text', note: 'mehr Soße', pages: [], scanMode: 'text' });
		expect(scanPhotos).not.toHaveBeenCalled();
	});

	it('rebuilds a photo refine with its pages, regions and mode', async () => {
		const region = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };
		const input = await sentFromJob(job({ photos: 2, mode: 'photo', regions: [region, null] }));
		expect(input.side).toBe('photo');
		expect(input.scanMode).toBe('photo');
		expect(input.note).toBe('mehr Soße');
		expect(input.pages.map((p) => p.region)).toEqual([region, null]);
	});
});
