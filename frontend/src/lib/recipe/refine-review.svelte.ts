import { SvelteMap } from 'svelte/reactivity';
import type { RefineIngredient, RefineResult } from '#lib/api/refine.js';
import { picks, type Pick, type Proposal } from '#lib/refine/bulk.js';
import { isDirty, toInput, type RecipeForm } from './form';
import { applyRefine, type Applied, type Choices } from './refine-apply';
import {
	buildReview,
	choicesOf,
	sameInput,
	type Block,
	type LostLink,
	type ReviewMemory,
	type AppliedUndo,
	type SentPhoto
} from './refine-review';

/**
 * The review of one refine answer against the recipe as sent. Its picks,
 * edits and rescale switch are the member's choices; `apply` writes them
 * into the form, but only while the form is still the sent recipe.
 */
export class RefineReview {
	/** `changed`: the form moved since sending, so nothing may be applied. */
	mode = $state<'normal' | 'changed'>('normal');
	proposals = $state<Proposal[]>([]);
	edits = new SvelteMap<string, RefineIngredient['value'] | string>();
	rescale = $state(true);
	/** Set by `apply`, until `restore` or the next review. */
	undo = $state.raw<AppliedUndo | null>(null);
	readonly blocks: Block[];
	/** The links each proposal (by id) would lose; only proposals that lose any. */
	readonly lostLinks: ReadonlyMap<string, LostLink[]>;
	/** A removed ingredient's proposal id to the changed step's that still names it. */
	readonly pointers: ReadonlyMap<string, string>;
	readonly result: RefineResult;
	/** The sent pages offered for the recipe's photos (proposal `photo:<n>`). */
	readonly photos: SentPhoto[];
	/** The first photo is the title image of a recipe without a photo, and starts ticked. */
	readonly cover: boolean;
	/** What the bulk button takes: all but the photos that start unticked (often cookbook pages). */
	readonly bulk: Proposal[];
	readonly #preset: ReadonlyMap<string, Pick>;

	constructor(
		result: RefineResult,
		form: RecipeForm,
		saved?: ReviewMemory,
		photos: SentPhoto[] = [],
		cover = false
	) {
		this.result = result;
		this.photos = photos;
		this.cover = cover;
		this.mode = sameInput(toInput(form), result.recipe) ? 'normal' : 'changed';
		const built = buildReview(result, photos.length, cover);
		this.#preset = built.preset;
		this.lostLinks = built.lostLinks;
		this.pointers = built.pointers;
		this.proposals = built.proposals;
		// The blocks hold the review's own (reactive) proposals.
		const own = (id: string) => this.proposals.find((p) => p.id === id)!;
		this.blocks = built.blocks.map(({ ids, ...block }) => ({ ...block, proposals: ids.map(own) }));
		this.bulk = this.proposals.filter(
			(p) => !p.id.startsWith('photo:') || this.#preset.get(p.id) === 'on'
		);
		if (saved) {
			for (const p of this.proposals) {
				p.pick = saved.picks.get(p.id) ?? p.pick;
				p.touched = p.pick !== this.#preset.get(p.id);
			}
			for (const [key, value] of saved.edits) this.edits.set(key, value);
			this.rescale = saved.rescale;
			this.undo = saved.undo;
		}
	}

	get choices(): Choices {
		const pick = (id: string) => this.proposals.find((p) => p.id === id)!.pick;
		return choicesOf(this.result.answer, pick, this.edits, this.rescale);
	}

	/**
	 * The member chose or adjusted something: a pick off its start, an edit,
	 * or the rescale switch off while it counts (servings on "New").
	 */
	get chosen(): boolean {
		return (
			this.proposals.some((p) => p.pick !== this.#preset.get(p.id)) ||
			this.edits.size > 0 ||
			(!this.rescale && this.choices.fields.servings === 'new')
		);
	}

	/** The links proposal `id` would lose. */
	lostFor(id: string): LostLink[] {
		return this.lostLinks.get(id) ?? [];
	}

	/** Applies the choices; a form that moved since sending switches to changed mode, writes nothing and returns null. */
	apply(form: RecipeForm): Applied | null {
		if (!sameInput(toInput(form), this.result.recipe)) this.mode = 'changed';
		if (this.mode === 'changed') return null;
		// structuredClone too: a server build (the unit tests) compiles `const x = $state.snapshot(y)` to `const x = y`.
		const before = structuredClone($state.snapshot(form)) as RecipeForm;
		const applied = applyRefine(form, this.result.answer, this.choices);
		const taken = this.photos.filter(
			(_, n) => this.proposals.find((p) => p.id === `photo:${n}`)?.pick === 'on'
		);
		if (taken.length) {
			applied.photos = taken;
			applied.changed += taken.length;
		}
		this.undo = {
			result: this.result,
			before,
			after: structuredClone($state.snapshot(form)) as RecipeForm
		};
		return applied;
	}

	/** Undo is offered only while the form is as the apply left it. */
	canUndo(form: RecipeForm): boolean {
		return this.undo !== null && !isDirty(form, this.undo.after);
	}

	/** Puts the form back as it was before the apply; the review stands as it was. */
	restore(form: RecipeForm): void {
		if (!this.undo) return;
		Object.assign(form, structuredClone(this.undo.before));
		this.undo = null;
		this.mode = 'normal';
	}

	memory(): ReviewMemory {
		const { proposals, edits, rescale, undo } = this;
		return { picks: picks(proposals), edits: new SvelteMap(edits), rescale, undo };
	}
}
