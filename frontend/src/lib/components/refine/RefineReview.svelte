<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Unlink from '@lucide/svelte/icons/unlink';
	import type { Snippet } from 'svelte';
	import { imageUrl } from '#lib/api/recipes.js';
	import type { RefineFields, RefineIngredient } from '#lib/api/refine.js';
	import BulkRow from '#lib/components/refine/BulkRow.svelte';
	import IngredientLine from '#lib/components/refine/IngredientLine.svelte';
	import ProposalAdd from '#lib/components/refine/ProposalAdd.svelte';
	import ProposalEdit, { differs } from '#lib/components/refine/ProposalEdit.svelte';
	import ProposalPair from '#lib/components/refine/ProposalPair.svelte';
	import ProposalVerb from '#lib/components/refine/ProposalVerb.svelte';
	import ReviewFooter from '#lib/components/refine/ReviewFooter.svelte';
	import ReviewFrame from '#lib/components/refine/ReviewFrame.svelte';
	import ReviewNotice from '#lib/components/refine/ReviewNotice.svelte';
	import AiHints from '#lib/components/scan/AiHints.svelte';
	import WordDiff from '#lib/components/refine/WordDiff.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import CheckMark from '#lib/components/ui/CheckMark.svelte';
	import DialogActions from '#lib/components/ui/DialogActions.svelte';
	import SectionCard from '#lib/components/ui/SectionCard.svelte';
	import Switch from '#lib/components/ui/Switch.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { Proposal } from '#lib/refine/bulk.js';
	import { fieldLabel } from '#lib/refine/applied.js';
	import { cut, MARK } from '#lib/i18n/mark.js';
	import { wordDiff } from '#lib/refine/word-diff.js';
	import {
		rowFields,
		rowIngredient,
		rowProblems,
		toInput,
		type RecipeForm,
		type RowFields
	} from '#lib/recipe/form.js';
	import { sameInput } from '#lib/recipe/refine-review.js';
	import { rescales } from '#lib/recipe/refine-apply.js';
	import type { RefineReview } from '#lib/recipe/refine-review.svelte.js';
	import type { Block, LostLink } from '#lib/recipe/refine-review.js';
	import { joinNames } from '#lib/user/holders.js';

	// The review of a refine's answer: one block per change in the recipe's
	// order, each chosen on its own, under the bulk row at every count. A form changed since sending gets the changed mode: no
	// choices, only "Discard" and "Ask again".
	let {
		review,
		form,
		recipeId,
		onapply,
		ondiscard,
		onback,
		onask,
		asked
	}: {
		review: RefineReview;
		/** The editor's form, which the rescaled amounts are read from. */
		form: RecipeForm;
		/** The saved recipe, for a lost photo link's thumbnail. */
		recipeId?: string;
		onapply: () => void;
		/** "Discard", which asks first. */
		ondiscard: () => void;
		/** Back to the finished wait, the choices kept. */
		onback: () => void;
		/** "Ask again": the same input, a new job on the form as it is now. */
		onask: () => void;
		/** What was sent, for the changed callout's "with the same note, photos"; unknown says both. */
		asked?: { note: boolean; photos: boolean };
	} = $props();

	const changedNote = $derived(
		!asked || (asked.note && asked.photos)
			? m.refine_review_changed_both()
			: asked.photos
				? m.refine_review_changed_photos()
				: m.refine_review_changed_note()
	);
	// Checked wherever it renders: a review reopened over a form edited since shows changed.
	const changed = $derived(
		review.mode === 'changed' || !sameInput(toInput(form), review.result.recipe)
	);
	const recipe = $derived(review.result.recipe);
	const answer = $derived(review.result.answer);

	/** The answer's index a proposal id (`step:2`) names. */
	const at = (id: string) => Number(id.split(':')[1]);

	const sectionName = {
		basics: m.editor_section_basics,
		photos: m.editor_section_images,
		ingredients: m.recipe_ingredients,
		steps: m.editor_section_steps
	};

	/** A proposal's value as the member left it: the edit, else the AI's. */
	function valueOf<T extends RowFields | string>(p: Proposal, original: T): T {
		const edit = review.edits.get(p.id);
		if (edit === undefined) return original;
		return (typeof edit === 'string' ? edit : rowFields(edit)) as T;
	}

	// One edit open at a time; its fields hold a draft until "Done".
	let editing = $state<string | null>(null);
	let draft = $state<RowFields | string>('');
	/** The open edit's proposal and the AI's value, for `commitEdit`. */
	let opened: { p: Proposal; original: RowFields | string } | null = null;
	/** What "Done" refused in an ingredient's edit: an empty name, an amount Save would refuse. */
	let editProblems = $state.raw<ReturnType<typeof rowProblems> | null>(null);
	function openEdit(p: Proposal, original: RowFields | string) {
		if (!commitEdit()) return;
		draft = valueOf(p, original);
		editProblems = null;
		editing = p.id;
		opened = { p, original };
	}
	/**
	 * The open edit's "Done", before anything that would drop its draft: Apply,
	 * another pencil, Back, closing. An untouched draft just closes, picking
	 * nothing. False when "Done" refused: the edit stays open.
	 */
	export function commitEdit(): boolean {
		if (editing === null || !opened) return true;
		const { p, original } = opened;
		if (differs(draft, valueOf(p, original))) return done(p, original);
		editing = null;
		return true;
	}
	/** "Done": the member's value, unless it is the AI's again; an edit picks "New" or ticks the add. */
	function done(p: Proposal, original: RowFields | string): boolean {
		if (typeof draft !== 'string') {
			const problems = rowProblems(draft);
			// The edit row has no "Delete row" to offer: an empty name is plainly required.
			if (problems.name?.kind === 'required')
				problems.name = { kind: 'required', severity: 'error' };
			editProblems = problems.name || problems.quantity ? problems : null;
			if (editProblems) return false;
		}
		if (!differs(draft, original)) review.edits.delete(p.id);
		else review.edits.set(p.id, typeof draft === 'string' ? draft.trim() : rowIngredient(draft));
		// A replace kept on "Both" stays there: the edit adjusts the new line only.
		p.pick = p.kind === 'add' ? 'on' : p.pick === 'both' ? 'both' : 'new';
		p.touched = true;
		editing = null;
		return true;
	}

	// What rescaling would change with servings on "New": the switch shows only when that is something.
	const scalable = $derived(
		!changed && review.choices.fields.servings === 'new'
			? rescales(form, answer, { ...review.choices, rescale: true })
			: []
	);
	const scaled = $derived(review.rescale ? scalable : []);
	/** The servings the amounts are rescaled to: the member's edit, else the AI's. */
	const scaleTo = $derived(
		review.edits.get('field:servings') ?? String(answer.fields.servings ?? '')
	);
	let scaleOpen = $state(false);

	// The sent photos' thumbnails, object URLs of their own while the review shows.
	const photoUrls = $derived(review.photos.map((photo) => URL.createObjectURL(photo.file)));
	$effect(() => {
		const urls = photoUrls;
		return () => {
			for (const url of urls) URL.revokeObjectURL(url);
		};
	});
	/** Photo proposal `p`'s page index. */
	const pageOf = (p: Proposal) => Number(p.id.slice('photo:'.length));
	/** The title image, else the page it adds. */
	const photoName = (p: Proposal) =>
		review.cover && pageOf(p) === 0
			? m.refine_review_cover()
			: m.scan_page({ number: pageOf(p) + 1 });

	/** A context line's text: the unchanged rows by name, or the steps by number. */
	function contextText(block: Block, names: string[]) {
		if (block.section !== 'steps') return m.refine_review_unchanged({ names: names.join(', ') });
		return names.length === 1
			? m.refine_review_step_unchanged({ number: names[0] })
			: m.refine_review_steps_unchanged({ numbers: joinNames(names) });
	}

	/**
	 * The unchanged neighbors a context line names: an add that follows one
	 * names it already ("New ingredient after X", a step's quote), so it drops.
	 */
	const contextNames = (block: Block) =>
		block.verb === 'add' && block.anchor
			? (block.context?.names.slice(0, -1) ?? [])
			: (block.context?.names ?? []);

	/** A step add after an unchanged step, folded into its context: the step is quoted above it. */
	const quoted = (block: Block) =>
		block.section === 'steps' &&
		block.verb === 'add' &&
		!!block.anchor &&
		block.context?.names.at(-1) === block.anchor;

	/** An add block's label: what it adds, and after what. */
	function addLabel(block: Block) {
		const n = block.proposals.length;
		if (block.verb === 'new-field')
			return n === 1
				? m.refine_review_verb_add({ name: fieldLabel[block.anchor as keyof RefineFields]() })
				: m.refine_review_new_fields({ count: n });
		if (block.section === 'photos')
			return m.refine_review_verb_add({
				name: n === 1 ? photoName(block.proposals[0]) : m.editor_section_images()
			});
		if (block.verb === 'new-tag') return m.refine_review_new_tag();
		if (block.verb === 'new-group')
			return block.anchor
				? m.refine_review_new_group_after({ name: block.group ?? '', after: block.anchor })
				: m.refine_review_new_group({ name: block.group ?? '' });
		if (block.section === 'steps') {
			if (!block.anchor)
				return n === 1 ? m.refine_review_new_step() : m.refine_review_new_steps({ count: n });
			return n === 1
				? m.refine_review_new_step_after({ number: block.anchor })
				: m.refine_review_new_steps_after({ count: n, number: block.anchor });
		}
		if (!block.anchor)
			return n === 1
				? m.refine_review_new_ingredient()
				: m.refine_review_new_ingredients({ count: n });
		return n === 1
			? m.refine_review_new_ingredient_after({ name: block.anchor })
			: m.refine_review_new_ingredients_after({ count: n, name: block.anchor });
	}

	/** What a lost link's line says, by what loses it. */
	function lostText(link: LostLink, change: boolean) {
		if (link.steps)
			return link.steps.length === 1
				? m.refine_link_lost_steps_one({ steps: link.steps[0] })
				: m.refine_link_lost_steps({
						count: link.steps.length,
						steps: joinNames(link.steps.map(String))
					});
		if (link.removed) return m.refine_link_removed({ name: link.removed });
		if (link.kind === 'time') return m.refine_link_lost_time({ phrase: link.phrase });
		if (link.kind === 'photo')
			return change
				? m.refine_link_lost_photo_change({ phrase: link.phrase })
				: m.refine_link_lost_photo_remove({ phrase: link.phrase });
		return m.refine_link_lost_ref({ phrase: link.phrase });
	}

	/** The photo a step's lost photo link shows, once the recipe is saved. */
	function photoOf(step: number, phrase: string) {
		const id = recipe.steps[step]?.photos?.find((p) => p.phrase === phrase)?.imageId;
		return id && recipeId ? imageUrl(recipeId, id, 'thumb') : null;
	}

	/** The line the AI split unsurely, until the member edits it. */
	function unsure(c: RefineIngredient, p: Proposal) {
		if (!c.check || !c.line || review.edits.has(p.id)) return undefined;
		return c.line;
	}

	/** The step and the ingredient a deletion's pointer line names. */
	function pointerText(p: Proposal, pointer: string) {
		const c = answer.ingredients[at(p.id)];
		return m.refine_link_pointer({
			number: answer.steps[at(pointer)].step + 1,
			name: recipe.ingredientGroups[c.group].ingredients[c.ingredient].name
		});
	}

	/** Where a block opens a section, and where a named group's chip goes. */
	const heads = $derived(
		review.blocks.map((block, n) => {
			const prev = review.blocks[n - 1];
			return {
				section: prev?.section !== block.section,
				chip:
					block.section === 'ingredients' &&
					block.verb !== 'new-group' &&
					!!block.group &&
					(prev?.section !== 'ingredients' || prev.group !== block.group)
			};
		})
	);
	const isAdd = (block: Block) =>
		block.verb === 'add' ||
		block.verb === 'new-tag' ||
		block.verb === 'new-group' ||
		block.verb === 'new-field';
	const unitOf = (name: keyof RefineFields) =>
		name === 'prepMinutes' || name === 'cookMinutes' ? ` ${m.editor_minutes_suffix()}` : '';
	/** Each section's blocks with their index, in one card. */
	const sections = $derived(
		review.blocks.reduce<{ block: Block; n: number }[][]>((all, block, n) => {
			if (heads[n].section) all.push([]);
			all.at(-1)!.push({ block, n });
			return all;
		}, [])
	);
	/** A card's last dashed rule goes: its padding closes it. */
	const lastRule = '[&>:last-child]:border-b-0';
	const chip =
		'inline-flex rounded-pill bg-accent px-3 py-0.5 text-caption font-semibold text-accent-foreground';
</script>

{#snippet links(p: Proposal, step?: number)}
	{@const risky = p.pick === 'new' || p.pick === 'remove'}
	{@const pointer = review.pointers.get(p.id)}
	{#each review.lostFor(p.id) as link (link.kind + link.phrase)}
		{@const photo = link.kind === 'photo' && step !== undefined ? photoOf(step, link.phrase) : null}
		<!-- A link the pick would lose, in the editor's warning look, as "Please check". -->
		<p
			data-lost-link
			class="flex items-start gap-1.5 {risky && !link.removed ? 'font-medium text-primary' : ''}"
		>
			<Unlink class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
			<span class="min-w-0 flex-1">{lostText(link, p.kind === 'change')}</span>
			{#if photo}<img src={photo} alt="" class="size-7 shrink-0 rounded-sm object-cover" />{/if}
		</p>
	{/each}
	{#if pointer}<p>{pointerText(p, pointer)}</p>{/if}
{/snippet}

<!-- "Please check" in the editor's warning look; the line it came from stays muted. -->
{#snippet check(line: string)}
	<CheckMark class="text-pretty" tail={m.refine_review_unsure_source({ line })} />
{/snippet}

{#snippet scale()}
	<div class="text-body-sm text-text">
		<div class="flex min-h-11 items-center justify-between gap-3 font-semibold md:min-h-9">
			<span>{m.refine_rescale_label()}</span>
			<Switch
				checked={review.rescale}
				label={m.refine_rescale_label()}
				onchange={(on) => (review.rescale = on)}
			/>
		</div>
		{#if !scaled.length}
			<p class="text-pretty text-text-muted">{m.refine_rescale_off({ servings: form.servings })}</p>
		{:else}
			{@const amounts =
				scaled.length === 1
					? m.refine_rescale_amounts_one()
					: m.refine_rescale_amounts({ count: scaled.length })}
			{@const [head, tail] = cut(m.refine_rescale_line({ amounts: MARK, servings: scaleTo }))}
			<!-- The chevron right after the last word, never on a line of its own;
			     the copy is short enough for one line at 360px. -->
			<button
				type="button"
				aria-expanded={scaleOpen}
				onclick={() => (scaleOpen = !scaleOpen)}
				class="flex min-h-11 items-center rounded-word text-left text-pretty text-text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary md:min-h-8"
			>
				<span
					>{head}<b class="font-semibold text-text">{amounts}</b>{tail}&nbsp;<ChevronDown
						class="ml-0.5 inline size-4 align-[-3px] transition-transform {scaleOpen
							? 'rotate-180'
							: ''}"
						aria-hidden="true"
					/></span
				>
			</button>
			{#if scaleOpen}
				<!-- The old amount muted, never struck: a struck lone "1" reads as a glyph. -->
				<ul class="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
					{#each scaled as row (row.id)}
						{@const unit = row.unit ? ` ${row.unit}` : ''}
						<li
							class="col-span-full grid grid-cols-subgrid border-b border-dashed border-border py-0.75 last:border-b-0"
						>
							<span class="min-w-0 break-words">{row.name}</span>
							<span class="text-right whitespace-nowrap tabular-nums">
								<span class="text-[0.85em] text-text-muted">{row.from}{unit}</span><span
									class="mx-1 text-text-muted"
									aria-hidden="true">→</span
								><b class="font-semibold">{row.to}{unit}</b>
							</span>
						</li>
					{/each}
				</ul>
			{/if}
		{/if}
	</div>
{/snippet}

{#snippet singleEdit(
	p: Proposal,
	label: string,
	original: string,
	numeric: boolean,
	multiline = false,
	lead?: Snippet,
	suffix?: string
)}
	<ProposalEdit
		fields="single"
		nameLabel={label}
		bind:value={draft}
		{original}
		{lead}
		{multiline}
		{suffix}
		inputmode={numeric ? 'numeric' : 'text'}
		ondone={() => done(p, original)}
		oncancel={() => (editing = null)}
	/>
{/snippet}

{#snippet ingredientEdit(p: Proposal, original: RowFields, lead?: Snippet)}
	<ProposalEdit
		fields="ingredient"
		nameLabel={m.editor_ingredient_name()}
		bind:value={draft}
		{original}
		{lead}
		nameProblem={editProblems?.name}
		quantityProblem={editProblems?.quantity}
		ondone={() => done(p, original)}
		oncancel={() => (editing = null)}
	/>
{/snippet}

{#snippet none(name: keyof RefineFields)}
	<span class="text-text-muted">{name === 'title' ? m.refine_review_no_title() : '–'}</span>
{/snippet}

{#snippet fieldPair(p: Proposal)}
	{@const name = p.id.slice('field:'.length) as keyof RefineFields}
	{@const label = fieldLabel[name]()}
	{@const now = recipe[name]}
	{@const original = String(answer.fields[name] ?? '')}
	{@const value = valueOf(p, original)}
	{@const unit = unitOf(name)}
	<ProposalPair
		label={m.refine_review_verb_change({ name: label })}
		bind:pick={p.pick}
		bind:touched={p.touched}
		kind="change"
		long={name === 'description' || name === 'title' || name.startsWith('source')}
		edited={review.edits.has(p.id)}
		editing={editing === p.id}
		onedit={() => openEdit(p, original)}
	>
		{#snippet before()}
			{#if now === null || now === undefined || now === ''}{@render none(
					name
				)}{:else}{now}{unit}{/if}
		{/snippet}
		<!-- A cleared value (a source with only its other part) reads as the empty "Before" does. -->
		{#snippet after()}
			{#if value === ''}{@render none(name)}{:else}<b class="font-semibold">{value}</b>{unit}{/if}
		{/snippet}
		{#snippet edit()}
			{@render singleEdit(
				p,
				label,
				original,
				typeof answer.fields[name] === 'number',
				name === 'description',
				undefined,
				unit.trim() || undefined
			)}
		{/snippet}
		{#if name === 'servings' && p.pick === 'new' && scalable.length}{@render scale()}{/if}
	</ProposalPair>
{/snippet}

{#snippet ingredientPair(p: Proposal)}
	{@const c = answer.ingredients[at(p.id)]}
	{@const row = recipe.ingredientGroups[c.group].ingredients[c.ingredient]}
	{#if c.op === 'delete'}
		<ProposalPair
			label={m.refine_review_verb_remove({ name: row.name })}
			bind:pick={p.pick}
			bind:touched={p.touched}
			kind="delete"
		>
			{#snippet before()}<IngredientLine value={rowFields(row)} />{/snippet}
			<!-- What goes, struck with its amount: "~~Carrot 2~~". -->
			{#snippet after()}<del><IngredientLine value={rowFields(row)} /></del>{/snippet}
			{#if review.lostFor(p.id).length || review.pointers.has(p.id)}{@render links(p)}{/if}
		</ProposalPair>
	{:else if c.value}
		{@const original = rowFields(c.value)}
		{@const value = valueOf(p, original)}
		{@const named = value.name !== row.name}
		<ProposalPair
			label={m.refine_review_verb_change({ name: row.name })}
			bind:pick={p.pick}
			bind:touched={p.touched}
			kind="change"
			edited={review.edits.has(p.id)}
			editing={editing === p.id}
			onedit={() => openEdit(p, original)}
		>
			<!-- The note's words diffed as a step's are. -->
			{#snippet before()}
				<IngredientLine value={rowFields(row)} {named}>
					{#snippet note()}<WordDiff
							parts={wordDiff(row.note ?? '', value.note).before}
							side="before"
							struck={p.pick === 'new'}
						/>{/snippet}
				</IngredientLine>
			{/snippet}
			{#snippet after()}<b class="font-semibold"
					><IngredientLine {value} {named}>
						{#snippet note()}<WordDiff
								parts={wordDiff(row.note ?? '', value.note).after}
								side="after"
							/>{/snippet}
					</IngredientLine></b
				>{/snippet}
			{#snippet edit()}{@render ingredientEdit(p, original)}{/snippet}
			{@const line = unsure(c, p)}
			{#if line}<p>{@render check(line)}</p>{/if}
		</ProposalPair>
	{/if}
{/snippet}

<!-- A related add and the row it may replace (the service's `related`): the
     row, the new line instead, or both. -->
{#snippet replacePair(p: Proposal)}
	{@const c = answer.ingredients[at(p.id)]}
	{@const row = recipe.ingredientGroups[c.group].ingredients[c.related ?? 0]}
	{@const original = rowFields(c.value!)}
	{@const value = valueOf(p, original)}
	<ProposalPair
		label={m.refine_review_verb_replace({ name: row.name })}
		bind:pick={p.pick}
		bind:touched={p.touched}
		kind="change"
		edited={review.edits.has(p.id)}
		editing={editing === p.id}
		onedit={() => openEdit(p, original)}
	>
		{#snippet before()}<IngredientLine value={rowFields(row)} />{/snippet}
		{#snippet after()}<IngredientLine {value} />{/snippet}
		{#snippet both()}<IngredientLine value={rowFields(row)} /> + <IngredientLine
				{value}
			/>{/snippet}
		{#snippet edit()}{@render ingredientEdit(p, original)}{/snippet}
		{@const line = unsure(c, p)}
		{#if line}<p>{@render check(line)}</p>{/if}
	</ProposalPair>
{/snippet}

{#snippet stepPair(p: Proposal)}
	{@const c = answer.steps[at(p.id)]}
	{@const text = recipe.steps[c.step].text}
	{@const number = c.step + 1}
	{@const label = m.refine_review_step({ number })}
	{#if c.op === 'delete'}
		<ProposalPair
			label={m.refine_review_verb_remove({ name: label })}
			bind:pick={p.pick}
			bind:touched={p.touched}
			kind="delete"
			long
			before={text}
			after={text}
		>
			{#if review.lostFor(p.id).length}{@render links(p, c.step)}{/if}
		</ProposalPair>
	{:else}
		{@const original = c.text ?? ''}
		{@const diff = wordDiff(text, valueOf(p, original))}
		<ProposalPair
			label={m.refine_review_verb_change({ name: label })}
			bind:pick={p.pick}
			bind:touched={p.touched}
			kind="change"
			long
			edited={review.edits.has(p.id)}
			editing={editing === p.id}
			onedit={() => openEdit(p, original)}
		>
			{#snippet before()}
				<WordDiff parts={diff.before} side="before" struck={p.pick === 'new'} />
			{/snippet}
			{#snippet after()}<WordDiff parts={diff.after} side="after" />{/snippet}
			{#snippet edit()}{@render singleEdit(p, label, original, false, true)}{/snippet}
			{#if review.lostFor(p.id).length}{@render links(p, c.step)}{/if}
		</ProposalPair>
	{/if}
{/snippet}

{#snippet addRow(block: Block, p: Proposal)}
	{#if block.section === 'photos'}
		{@const page = pageOf(p)}
		<ProposalAdd bind:pick={p.pick} name={photoName(p)} center>
			<span class="flex items-center gap-3">
				{#if photoUrls[page]}<img
						src={photoUrls[page]}
						alt=""
						class="size-14 shrink-0 rounded-md object-cover shadow-card"
					/>{/if}
				<span class="text-pretty"
					>{review.cover && page === 0
						? m.refine_review_cover_caption()
						: m.refine_review_page_photo({ number: page + 1 })}</span
				>
			</span>
		</ProposalAdd>
	{:else if block.section === 'steps'}
		{@const original = answer.steps[at(p.id)].text ?? ''}
		{@const value = valueOf(p, original)}
		{@const label = m.refine_review_new_step()}
		<ProposalAdd
			bind:pick={p.pick}
			name={value}
			edited={review.edits.has(p.id)}
			editing={editing === p.id}
			onedit={() => openEdit(p, original)}
		>
			{value}
			{#snippet edit(box)}{@render singleEdit(p, label, original, false, true, box)}{/snippet}
		</ProposalAdd>
	{:else if block.verb === 'new-field'}
		{@const name = p.id.slice('field:'.length) as keyof RefineFields}
		{@const label = fieldLabel[name]()}
		{@const original = String(answer.fields[name] ?? '')}
		{@const value = valueOf(p, original)}
		<ProposalAdd
			bind:pick={p.pick}
			name={label}
			edited={review.edits.has(p.id)}
			editing={editing === p.id}
			onedit={() => openEdit(p, original)}
		>
			<!-- The caption above the value, as the edit row's label: every value starts at one x. -->
			{#if block.proposals.length > 1}<span class="block text-caption text-field-label"
					>{label}</span
				>{/if}{#if value === ''}{@render none(name)}{:else}<span
					class={name === 'title' ? 'font-semibold' : ''}>{value}{unitOf(name)}</span
				>{/if}
			{#snippet edit(box)}
				{@render singleEdit(
					p,
					label,
					original,
					typeof answer.fields[name] === 'number',
					name === 'description',
					box,
					unitOf(name).trim() || undefined
				)}
			{/snippet}
		</ProposalAdd>
		{#if name === 'servings' && p.pick === 'on' && scalable.length}{@render scale()}{/if}
	{:else if block.section === 'basics'}
		{@const original = answer.tags[at(p.id)].tag}
		{@const value = valueOf(p, original)}
		<ProposalAdd
			bind:pick={p.pick}
			name={value}
			edited={review.edits.has(p.id)}
			editing={editing === p.id}
			onedit={() => openEdit(p, original)}
		>
			<span class={chip}>{value}</span>
			{#snippet edit(box)}
				{@render singleEdit(p, m.refine_edit_tag(), original, false, false, box)}
			{/snippet}
		</ProposalAdd>
	{:else}
		{@const c = answer.ingredients[at(p.id)]}
		{@const original = rowFields(c.value!)}
		{@const value = valueOf(p, original)}
		{@const line = unsure(c, p)}
		{#snippet checkLine()}{@render check(line ?? '')}{/snippet}
		<ProposalAdd
			bind:pick={p.pick}
			name={value.name}
			caption={line ? checkLine : undefined}
			edited={review.edits.has(p.id)}
			editing={editing === p.id}
			onedit={() => openEdit(p, original)}
		>
			<IngredientLine {value} />
			{#snippet edit(box)}{@render ingredientEdit(p, original, box)}{/snippet}
		</ProposalAdd>
	{/if}
{/snippet}

{#snippet context(text: string)}
	<p class="border-b border-dashed border-border py-1.25 text-caption text-text-muted">{text}</p>
{/snippet}

{#snippet blockView(block: Block, n: number)}
	{@const p = block.proposals[0]}
	{#if heads[n].chip}
		<!-- A group in the group voice: serif italic, primary on the dialog's
		     surface, text on the phone sheet's background. -->
		<h4
			data-accent
			class="{heads[n].section
				? 'mt-2'
				: 'mt-3.5'} mb-0.5 font-display text-body-lg font-medium text-primary italic max-md:text-text"
		>
			{block.group}
		</h4>
	{/if}
	{#if contextNames(block).length}{@render context(contextText(block, contextNames(block)))}{/if}
	{#if quoted(block)}
		{@const number = Number(block.anchor)}
		{@const [head] = cut(m.refine_review_step_quote({ number, text: MARK }))}
		<!-- The unchanged step an add follows, so a near copy of it shows. -->
		<p
			data-anchor-quote
			class="line-clamp-3 border-b border-dashed border-border py-1.25 text-caption text-text-muted"
		>
			<b class="font-semibold text-text">{head.trimEnd()}</b>
			{recipe.steps[number - 1]?.text}
		</p>
	{/if}
	<div class="border-b border-dashed border-border">
		{#if isAdd(block)}
			{@const verbId = `refine-verb-${p.id.replace(':', '-')}`}
			<div role="group" aria-labelledby={verbId} class="pt-2 pb-1">
				<ProposalVerb kind="add" text={addLabel(block)} id={verbId} />
				{#each block.proposals as add (add.id)}{@render addRow(block, add)}{/each}
			</div>
		{:else if p.id.startsWith('field:')}
			{@render fieldPair(p)}
		{:else if p.id.startsWith('tag:')}
			<ProposalPair
				label={m.refine_review_verb_remove({ name: block.anchor ?? '' })}
				bind:pick={p.pick}
				bind:touched={p.touched}
				kind="delete"
				after={block.anchor ?? ''}
			>
				{#snippet before()}<span class={chip}>{block.anchor}</span>{/snippet}
			</ProposalPair>
		{:else if block.verb === 'replace'}
			{@render replacePair(p)}
		{:else if p.id.startsWith('ingredient:')}
			{@render ingredientPair(p)}
		{:else}
			{@render stepPair(p)}
		{/if}
	</div>
	{#if block.after}{@render context(contextText(block, block.after.names))}{/if}
{/snippet}

<!-- Each section in the editor's card, its title sticky inside it
     (`SectionCard`). The card is one step lighter than its ground: on the
     dialog's surface `surface-elevated`, on the phone sheet's background
     `surface`, as in the editor. A section's last block ends on the card's
     padding, not on a dashed rule. -->
{#snippet list()}
	<div
		class="mt-4 flex flex-col gap-5 [--ground:var(--color-background)] max-md:-mx-2 md:gap-8 md:[--card:var(--color-surface-elevated)] md:[--ground:var(--color-surface)]"
	>
		{#each sections as items (items[0].block.proposals[0].id)}
			<SectionCard heading="h3" sticky title={sectionName[items[0].block.section]()}>
				<div class={lastRule}>
					{#each items as { block, n } (block.proposals[0].id)}{@render blockView(block, n)}{/each}
				</div>
			</SectionCard>
		{/each}
	</div>
{/snippet}

<ReviewFrame
	backId="refine-review-back"
	titleId="refine-review-title"
	{onback}
	backLabel={m.detail_back()}
>
	<AiHints hints={answer.hints} class="mt-1" />
	{#if changed}
		<ReviewNotice class="mt-4">{changedNote}</ReviewNotice>
		<!-- What the AI proposed stays readable at full contrast, without its
		     choices; only the accents (verbs, group chips, a chosen tile's
		     fill) are dimmed. -->
		<div
			inert
			data-refine-readonly
			class="pt-3 pb-2 [&_[data-accent]]:opacity-60 [&_[data-choice]]:hidden [&_[data-pencil]]:hidden [&_[data-tone=accent]]:bg-accent/60 [&_[data-tone=destructive]]:bg-destructive-soft/60"
		>
			{@render list()}
		</div>
	{:else}
		{#if answer.unreadable > 0}
			<ReviewNotice class="mt-3" data-refine-partial>
				{answer.unreadable === 1
					? m.refine_review_partial_one()
					: m.refine_review_partial({ count: answer.unreadable })}
			</ReviewNotice>
		{/if}
		<BulkRow proposals={review.bulk} counted={review.proposals} tally />
		<!-- Whatever scrolls into view, by focus or by script, lands under the pinned title. -->
		<div class="pb-2 [&_*]:scroll-mt-16">
			{@render list()}
		</div>
	{/if}
	{#snippet footer()}
		{#if changed}
			<DialogActions>
				<Button variant="cancel" onclick={ondiscard} class="max-md:grow-0">
					{m.refine_review_discard()}
				</Button>
				<Button onclick={onask}>{m.refine_review_ask_again()}</Button>
			</DialogActions>
		{:else}
			<ReviewFooter
				proposals={review.proposals}
				submitLabel={(n) =>
					n === 1 ? m.refine_review_apply_one() : m.refine_review_apply({ count: n })}
				onsubmit={() => commitEdit() && onapply()}
				{ondiscard}
			/>
		{/if}
	{/snippet}
</ReviewFrame>
