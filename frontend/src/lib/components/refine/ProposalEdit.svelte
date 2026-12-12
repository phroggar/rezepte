<script lang="ts" module>
	import type { RowFields } from '#lib/recipe/form.js';

	/** What a key does in the edit: Enter in a field is "Done", Escape "Cancel". */
	export function keyAction(event: {
		key: string;
		isComposing?: boolean;
		defaultPrevented?: boolean;
		target?: EventTarget | null;
	}): 'done' | 'cancel' | null {
		// A key the unit list took (a pick, closing the list) is not the row's.
		if (event.defaultPrevented || event.isComposing) return null;
		if (event.key === 'Escape') return 'cancel';
		const field = (event.target as HTMLElement | null)?.tagName === 'INPUT';
		return event.key === 'Enter' && field ? 'done' : null;
	}

	const keys = ['name', 'quantity', 'unit', 'note'] as const;

	/** The two values read differently: the same string, or the same four fields. */
	export function differs(a: RowFields | string, b: RowFields | string): boolean {
		if (typeof a === 'string' || typeof b === 'string') return a !== b;
		return keys.some((key) => a[key] !== b[key]);
	}
</script>

<script lang="ts">
	import { tick, untrack, type Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import Button from '#lib/components/ui/Button.svelte';
	import FieldBox, { fieldControl } from '#lib/components/editor/FieldBox.svelte';
	import { wideFields, wideFieldsLead } from '#lib/components/editor/IngredientRow.svelte';
	import NoteToggle from '#lib/components/editor/NoteToggle.svelte';
	import UnitInput from '#lib/components/editor/UnitInput.svelte';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import type { Problem } from '#lib/validation/rule.js';
	import { closeOnBack } from '#lib/ui/close-on-back.svelte.js';

	let {
		fields,
		nameLabel,
		value = $bindable(),
		original,
		inputmode = 'text',
		multiline = false,
		suffix,
		lead,
		nameProblem = null,
		quantityProblem = null,
		hint,
		ondraft,
		ondone,
		oncancel
	}: {
		/** The ingredient row's fields, or one field (servings, a time, the title, a tag). */
		fields: 'ingredient' | 'single';
		/** The name field's label ("Ingredient", "Item"), or the single field's. */
		nameLabel: string;
		/**
		 * The member's version of "New", following the fields as typed: the
		 * caller takes it on "Done", or before anything that would drop it.
		 */
		value: RowFields | string;
		/** The AI's proposal, which "Reset" brings back. */
		original: RowFields | string;
		/** The single field's keyboard. */
		inputmode?: 'text' | 'numeric';
		/** The single field holds text to read (a description, a step): a growing text area. */
		multiline?: boolean;
		/** The single field's unit after the value ("Min"), as the editor's field has it. */
		suffix?: string;
		/** An add row's checkbox, kept in the row's first column. */
		lead?: Snippet;
		/** What the name as last taken lacks (a list item without one), as a bubble under the name. */
		nameProblem?: Problem | null;
		/** What the amount as last taken lacks (one Save would refuse), as a bubble under the fields. */
		quantityProblem?: Problem | null;
		/** A line under the fields that follows them as they are typed (what adding does). */
		hint?: Snippet;
		/** The fields as they are typed, before "Done" takes them. */
		ondraft?: (draft: RowFields) => void;
		ondone: () => void;
		oncancel: () => void;
	} = $props();

	const id = $props.id();

	// The fields hold a draft, which "Cancel" (or Escape) drops.
	const start = untrack(() => $state.snapshot(value));
	let ingredient = $state<RowFields>(
		typeof start === 'string' ? { name: '', quantity: '', unit: '', note: '' } : { ...start }
	);
	let text = $state(typeof start === 'string' ? start : '');
	const draft = $derived(fields === 'single' ? text : ingredient);
	const changed = $derived(differs(draft, original));

	let noteOpen = $state(false);
	const hasNote = $derived(ingredient.note.trim() !== '');
	const showNote = $derived(noteOpen || hasNote);
	$effect(() => {
		value = fields === 'single' ? text : { ...ingredient };
		if (fields === 'ingredient') ondraft?.({ ...ingredient });
	});
	/**
	 * The edit opens with its first field focused and in view: scrolled once
	 * laid out, so its scroll margin keeps it clear of a sticky footer.
	 */
	const autofocus = (node: HTMLElement) => {
		node.focus({ preventScroll: true });
		// The whole edit, its buttons too.
		const edit = node.closest<HTMLElement>('[data-proposal-edit]') ?? node;
		requestAnimationFrame(() => edit.scrollIntoView({ block: 'nearest' }));
	};
	const firstId = $derived(fields === 'single' ? `${id}-value` : `${id}-name`);

	async function openNote() {
		noteOpen = true;
		await tick();
		document.getElementById(`${id}-note`)?.focus();
	}

	function reset() {
		if (typeof original === 'string') text = original;
		else ingredient = { ...original };
		document.getElementById(firstId)?.focus();
	}

	function done() {
		value = draft;
		ondone();
	}

	// Mounted only while open, so the newest layer: Back cancels the edit, not the dialog.
	// A closure: the prop is read at the Back, not captured at mount.
	closeOnBack(
		() => true,
		() => oncancel()
	);

	function onkeydown(event: KeyboardEvent) {
		const action = keyAction(event);
		if (!action) return;
		// Escape closes only the edit, never the dialog around it.
		event.preventDefault();
		event.stopPropagation();
		if (action === 'done') done();
		else oncancel();
	}
</script>

<!-- Edit anatomy A: the row opens in place as the editor's own ingredient
     row - the name across, then a narrow amount, the unit and the note
     toggle, labels in the field border; on one line (an @xl row) the
     editor's columns under a header. A single field is the editor's
     basics field, its label above. -->
<!-- Opened near the dialog's foot, the edit scrolls clear of the sticky footer. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div data-proposal-edit class="@container scroll-mt-12 scroll-mb-36" {onkeydown}>
	{#if fields === 'ingredient'}
		<div
			aria-hidden="true"
			class="hidden gap-x-2 pb-0.75 text-micro font-medium text-field-label @xl:grid {lead
				? wideFieldsLead
				: wideFields}"
		>
			<span class="pl-3.25 {lead ? 'col-2' : ''}">{nameLabel}</span>
			<span class="pl-3.25">{m.editor_ingredient_quantity()}</span>
			<span class="pl-3.25">{m.editor_ingredient_unit()}</span>
			<span class="pl-3.25">{m.editor_ingredient_note()}</span>
		</div>
		<div
			class="grid items-end gap-x-1.5 gap-y-4 @xl:items-start @xl:gap-x-2 @xl:gap-y-1.5 {lead
				? `grid-cols-[1.25rem_minmax(0,1fr)_2.75rem] ${wideFieldsLead}`
				: `grid-cols-[minmax(0,1fr)_2.75rem] ${wideFields}`}"
		>
			{#if lead}
				<div
					class="col-1 row-1 flex h-11 items-center justify-center @xl:col-auto @xl:row-auto @xl:h-9"
				>
					{@render lead()}
				</div>
			{/if}
			<FieldBox
				for="{id}-name"
				label={nameLabel}
				filled={ingredient.name !== ''}
				error={!!nameProblem}
				class="{lead ? 'col-[2/4]' : 'col-[1/3]'} row-1 @xl:col-auto @xl:row-auto"
			>
				<input
					id="{id}-name"
					{@attach autofocus}
					aria-invalid={nameProblem ? 'true' : undefined}
					aria-describedby={nameProblem ? `${id}-name-error` : undefined}
					bind:value={ingredient.name}
					type="text"
					autocomplete="off"
					enterkeyhint="done"
					class={fieldControl()}
				/>
			</FieldBox>
			<!-- The name's bubble right under the name, as the editor's row has
			     it: the amount's line moves down a line. -->
			{#if nameProblem}
				<div
					class="{lead
						? 'col-[2/4] @xl:col-[2/6]'
						: 'col-[1/3] @xl:col-[1/5]'} row-2 -mt-2 @xl:row-2 @xl:mt-0"
				>
					<FieldBubble id="{id}-name-error" problem={nameProblem} name={nameLabel} />
				</div>
			{/if}
			<div
				class="{lead ? 'col-2' : 'col-1'} {nameProblem
					? 'row-3'
					: 'row-2'} grid grid-cols-[4.375rem_minmax(0,1fr)] gap-1.5 @xl:contents"
			>
				<FieldBox
					for="{id}-quantity"
					label={m.editor_ingredient_quantity()}
					filled={ingredient.quantity !== ''}
					error={!!quantityProblem}
					class="@xl:col-auto @xl:row-auto"
				>
					<input
						id="{id}-quantity"
						aria-invalid={quantityProblem ? 'true' : undefined}
						aria-describedby={quantityProblem ? `${id}-quantity-error` : undefined}
						bind:value={ingredient.quantity}
						type="text"
						inputmode="decimal"
						autocomplete="off"
						enterkeyhint="done"
						class="{fieldControl()} font-semibold"
					/>
				</FieldBox>
				<FieldBox
					for="{id}-unit"
					label={m.editor_ingredient_unit()}
					filled={ingredient.unit !== ''}
					data-limit-box
				>
					<UnitInput
						id="{id}-unit"
						bind:value={ingredient.unit}
						class={fieldControl()}
						labeled
						enterkeyhint="done"
					/>
				</FieldBox>
			</div>
			<NoteToggle
				filled={hasNote}
				expanded={showNote}
				controls="{id}-note"
				onclick={openNote}
				class="{lead ? 'col-3' : 'col-2'} {nameProblem ? 'row-3' : 'row-2'} @xl:hidden"
			/>
			<FieldBox
				for="{id}-note"
				label={m.editor_ingredient_note()}
				filled={ingredient.note !== ''}
				class="{lead ? 'col-[2/4]' : 'col-[1/3]'} @xl:col-auto @xl:row-auto {showNote
					? ''
					: '@max-xl:hidden'}"
			>
				<input
					id="{id}-note"
					bind:value={ingredient.note}
					type="text"
					autocomplete="off"
					enterkeyhint="done"
					class={fieldControl('text-text-muted')}
				/>
			</FieldBox>
		</div>
		{#if quantityProblem}
			<div class="mt-2 {lead ? 'pl-6.5 @xl:pl-7' : ''}">
				<FieldBubble
					id="{id}-quantity-error"
					problem={quantityProblem}
					name={m.editor_ingredient_quantity()}
				/>
			</div>
		{/if}
		{#if hint}
			<div class="mt-2 {lead ? 'pl-6.5 @xl:pl-7' : ''}">{@render hint()}</div>
		{/if}
	{:else}
		<!-- One field as the editor's basics have it: the label above. -->
		<div class="grid gap-x-3 {lead ? 'grid-cols-[1.25rem_minmax(0,1fr)]' : 'grid-cols-1'}">
			{#if lead}
				<!-- On the field's first line, under the label's. -->
				<div class="mt-6.5 flex h-11 items-center justify-center self-start">{@render lead()}</div>
			{/if}
			{#if multiline}
				<Textarea
					id="{id}-value"
					label={nameLabel}
					bind:value={text}
					{@attach autofocus}
					rows={2}
					class="field-sizing-content"
				/>
			{:else}
				<Input
					id="{id}-value"
					label={nameLabel}
					bind:value={text}
					{@attach autofocus}
					{inputmode}
					{suffix}
					autocomplete="off"
					enterkeyhint="done"
				/>
			{/if}
		</div>
	{/if}
	<!-- The three fit one line on a 360px phone, small buttons at the phone's
	     44px target height, "Reset"'s text on the fields' edge; narrower, the
	     pair moves under "Reset", still at the end. -->
	<div
		class="mt-3 flex flex-wrap items-center gap-2 {lead
			? fields === 'single'
				? 'pl-8'
				: 'pl-6.5 @xl:pl-7'
			: ''}"
	>
		{#if changed}
			<Button variant="text" onclick={reset} class="mr-auto">
				{m.refine_edit_reset()}
			</Button>
		{/if}
		<div class="ml-auto flex gap-1">
			<Button variant="cancel" onclick={oncancel}>
				{m.common_cancel()}
			</Button>
			<Button onclick={done}>{m.refine_edit_done()}</Button>
		</div>
	</div>
</div>
