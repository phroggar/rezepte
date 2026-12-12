<script lang="ts">
	import { flushSync, tick } from 'svelte';
	import { flip } from 'svelte/animate';
	import { SvelteSet } from 'svelte/reactivity';
	import { prefersReducedMotion } from 'svelte/motion';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { DropdownMenu } from 'bits-ui';
	import MenuContent from '#lib/components/ui/MenuContent.svelte';
	import MenuItem from '#lib/components/ui/MenuItem.svelte';
	import { dragHandleZone, type DndEvent } from 'svelte-dnd-action';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import LimitEdge from '#lib/components/ui/LimitEdge.svelte';
	import { Announcement } from '#lib/announcement.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { applyDrag, isShadow, slotHeight, zoneOptions } from '#lib/recipe/dnd.js';
	import {
		newGroup,
		newIngredient,
		type FormGroup,
		type FormIngredient
	} from '#lib/recipe/form.js';
	import { checkCount } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import { describe } from '#lib/validation/messages.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { findDuplicates } from '#lib/recipe/step-references.js';
	import AddButton from './AddButton.svelte';
	import DropSlot from './DropSlot.svelte';
	import IngredientRow, { wideColumns } from './IngredientRow.svelte';
	import { collapse, fresh, reveal } from './motion';

	let {
		groups = $bindable([]),
		problem,
		changed = () => false
	}: {
		groups?: FormGroup[];
		/** What the form shows on a field now, by its key (`FormValidation.problem`). */
		problem: (key: string) => Problem | null;
		/** Whether a field differs from the saved recipe, by its key (`changedFields`). */
		changed?: (key: string) => boolean;
	} = $props();

	// A full list keeps its add button, disabled, with a note saying why.
	const groupsFull = $derived.by((): Problem | null => {
		const full = checkCount(groups.length, rules.recipe.ingredientGroups);
		return full && { ...full, why: m.editor_groups_limit({ count: full.limit! }) };
	});
	function rowsFull(group: FormGroup): Problem | null {
		const full = checkCount(group.ingredients.length, rules.recipe.ingredients);
		return full && { ...full, why: m.editor_ingredients_limit({ count: full.limit! }) };
	}

	const FLIP_DURATION = $derived(prefersReducedMotion.current ? 0 : 150);

	/** Rows an import asked about that nobody has answered yet. */
	const toCheck = $derived(
		groups.flatMap((g) => g.ingredients).filter((r) => r.source !== undefined).length
	);

	/**
	 * The name field being typed in, with the name it had when it took focus.
	 * A clash is shown only when it holds both with that name and with the
	 * one typed so far: a second group on its way to "Klopse in Soße" passes
	 * through "Klopse" without an error flashing at it, while typing a clash
	 * away clears it at once. Leaving the field settles the name, and so does a
	 * save: its problem (`group:<id>`) shows even with the caret still inside.
	 */
	let editing = $state<{ id: string; name: string } | null>(null);
	/** Each group's tab width, which its name's bubble never exceeds. */
	let tabWidths = $state<Record<string, number>>({});

	/** What clashes right now, the field being typed in included. */
	const now = $derived(findDuplicates(groups));

	const duplicates = $derived.by(() => {
		const held = editing;
		if (held === null) return now;
		const name = (item: { id: string; name: string }) =>
			item.id === held.id ? held.name : item.name;
		const before = findDuplicates(
			groups.map((group) => ({
				...group,
				name: name(group),
				ingredients: group.ingredients.map((row) => ({ ...row, name: name(row) }))
			}))
		);
		return {
			groups: new Map([...now.groups].filter(([id]) => before.groups.has(id))),
			rows: new Set([...now.rows].filter((id) => before.rows.has(id)))
		};
	});

	/** Name fields carry `data-name-of` with the id of their group or row. */
	function startEditing(event: FocusEvent) {
		const field = event.target;
		if (field instanceof HTMLInputElement && field.dataset.nameOf) {
			editing = { id: field.dataset.nameOf, name: field.value };
		}
	}

	/** Focuses a fresh row's first field, the name, at every width. */
	async function focusRow(id: string) {
		await tick();
		document.getElementById(`ingredient-name-${id}`)?.focus();
	}

	async function addRow(group: FormGroup, index = group.ingredients.length) {
		if (rowsFull(group)) return;
		const row = newIngredient();
		fresh.add(row.id);
		group.ingredients.splice(index, 0, row);
		await focusRow(row.id);
		fresh.delete(row.id);
	}

	/** What the live region says. */
	const said = new Announcement();

	/** Rows folding away; focus and neighbors skip them. */
	const removing = new SvelteSet<string>();

	/**
	 * Folds the row shut and takes it out. Focus goes first, to `next`, since
	 * the element that had it is about to go; handed over before the fold, a
	 * second Backspace or Enter lands there, not in the closing row.
	 */
	async function dropRow(group: FormGroup, index: number, next: HTMLElement | null) {
		const row = group.ingredients[index];
		removing.add(row.id);
		next?.focus();
		await collapse(document.getElementById(`ingredient-name-${row.id}`)?.closest('li'));
		removing.delete(row.id);
		const current = group.ingredients.findIndex((r) => r.id === row.id);
		if (current !== -1) group.ingredients.splice(current, 1);
	}

	/**
	 * The x button: focus goes to a neighboring row's x (never a field: a caret
	 * there opens a phone's keyboard under the wrong row). The last remaining
	 * row is replaced rather than dropped, and focus goes to the group's add button.
	 */
	async function removeRow(group: FormGroup, index: number) {
		const row = group.ingredients[index];
		if (removing.has(row.id)) return;
		said.say(
			m.editor_announce_removed({
				label: row.name.trim() || m.editor_ingredient_row_label({ number: index + 1 })
			})
		);
		const staying = group.ingredients.filter((r) => !removing.has(r.id));
		if (staying.length === 1) {
			group.ingredients.splice(index, 1, newIngredient());
			await tick();
			document.getElementById(`ingredient-add-${group.id}`)?.focus();
			return;
		}
		const at = staying.indexOf(row);
		const neighbor = staying[at === staying.length - 1 ? at - 1 : at + 1];
		await dropRow(group, index, document.getElementById(`ingredient-remove-${neighbor.id}`));
	}

	/**
	 * Backspace in an empty row deletes it and keeps the caret typing: in
	 * the row above, or - when the first row goes - the one that moves up
	 * into its place.
	 */
	async function collapseRow(group: FormGroup, index: number) {
		const staying = group.ingredients.filter((r) => !removing.has(r.id));
		const row = group.ingredients[index];
		if (removing.has(row.id) || staying.length === 1) return;
		const at = staying.indexOf(row);
		const neighbor = staying[at === 0 ? 1 : at - 1];
		await dropRow(group, index, document.getElementById(`ingredient-name-${neighbor.id}`));
	}

	async function addGroup() {
		if (groupsFull) return;
		const group = newGroup();
		fresh.add(group.id);
		groups = [...groups, group];
		// Measured before the group's reveal starts at height 0, so the scroll
		// aims at where the whole group will end up: below the fold on a
		// long list, where the button that added it was.
		flushSync();
		document.getElementById(`ingredient-group-${group.id}`)?.scrollIntoView({
			behavior: prefersReducedMotion.current ? 'auto' : 'smooth',
			block: 'nearest'
		});
		// A new group opens being named. Still inside the tap's handler, so
		// a phone opens its keyboard for it.
		document.getElementById(`ingredient-group-name-${group.id}`)?.focus({ preventScroll: true });
		await tick();
		fresh.delete(group.id);
	}

	/**
	 * Focus goes to the next group's menu button, or to "add group" when
	 * the last group went or one group is left (which has no menu). Set
	 * once the group is gone: the menu hands focus back to its trigger as
	 * it closes, and that trigger is in the group being folded.
	 */
	async function removeGroup(index: number) {
		const { id, name } = groups[index];
		said.say(m.editor_announce_removed({ label: name.trim() || m.recipe_ingredients() }));
		await collapse(document.getElementById(`ingredient-group-${id}`));
		groups = groups.filter((group) => group.id !== id);
		if (groups.length === 0) {
			groups = [newGroup()];
		}
		await tick();
		const next = groups.length > 1 ? groups[index] : undefined;
		(
			(next && document.getElementById(`ingredient-group-menu-${next.id}`)) ||
			document.getElementById('ingredient-group-add')
		)?.focus();
	}

	/** The drop slot's height, the dragged row's (see `slotHeight`). */
	let slot = $state(0);

	function reorder(group: FormGroup, event: CustomEvent<DndEvent<FormIngredient>>) {
		slot = slotHeight(event) ?? slot;
		applyDrag(event, group.ingredients, (items) => (group.ingredients = items));
	}
</script>

<div class="@container space-y-5" onfocusin={startEditing} onfocusout={() => (editing = null)}>
	{#if toCheck > 0}
		<p class="text-caption text-primary">
			{toCheck === 1
				? m.editor_ingredients_to_check_one()
				: m.editor_ingredients_to_check({ count: toCheck })}
		</p>
	{/if}
	{#each groups as group, groupIndex (group.id)}
		<!-- A save's clash shows with the caret still in the field, but only
		     while the clash is there: fixed anywhere, it goes. -->
		{@const shown = problem(`group:${group.id}`)}
		{@const clash =
			now.groups.has(group.id) && (duplicates.groups.has(group.id) || shown?.kind === 'app')
				? now.groups.get(group.id)
				: undefined}
		{@const groupProblem: Problem | null =
			clash === undefined
				? shown?.kind === 'app'
					? null
					: shown
				: {
						kind: 'app',
						severity: 'error',
						why:
							clash === null
								? m.editor_validation_group_unnamed_twice()
								: m.editor_validation_group_duplicate({ name: clash }),
						how: ''
					}}
		{@const groupError = groupProblem !== null}
		{@const named = group.name.trim() !== ''}
		{@const full = rowsFull(group)}
		{@const filled = group.ingredients.filter((row) => row.name.trim() !== '').length}
		<!--
			Every group is a card, a single unnamed one too, with its name as a
			tab growing out of the card's top-left edge: dashed and quiet while
			unnamed (an empty label waiting to be written on), filled with the
			accent once named, and in the focus color while typed in - card
			included, like a focused field. The tab overlaps the card's top
			border by its own width and sits above it, so its open bottom edge
			merges into the card. Beside it, at the far end, a quiet count of
			the rows that name an ingredient, gone while none does: a new
			group's empty row is not "1 ingredient".
		-->
		<div
			id="ingredient-group-{group.id}"
			in:reveal={{ fresh: fresh.has(group.id) }}
			class="group/card"
		>
			<div class="flex items-end gap-2">
				<!-- The tab is the field: a tap anywhere on it lands in the name. -->
				<label
					data-limit-box
					data-limit-inside
					data-changed={changed(`group:${group.id}`) || undefined}
					bind:offsetWidth={tabWidths[group.id]}
					class="group/tab relative z-10 -mb-[1.5px] flex h-11 max-w-[calc(100%-1.5rem)] min-w-0 cursor-text items-center gap-1.5 rounded-t-sm border-[1.5px] border-b-0 px-3 transition [--changed-bottom:0px] [--limit-border:1.5px] [--limit-radius:var(--radius-sm)_var(--radius-sm)_0_0] focus-within:[--limit-radius:0px] md:h-9 {groupError
						? 'border-destructive bg-surface text-text focus-within:bg-surface-elevated'
						: named
							? 'border-accent bg-accent text-accent-foreground focus-within:border-primary focus-within:bg-surface-elevated focus-within:text-text'
							: 'border-dashed border-handle bg-surface text-text-muted focus-within:border-solid focus-within:border-primary focus-within:bg-surface-elevated focus-within:text-text'}"
				>
					{#if !named}
						<Plus class="size-4 shrink-0 group-focus-within/tab:hidden" aria-hidden="true" />
					{/if}
					<!-- Grows with the name: the invisible copy sizes the cell
					     the field fills, since inputs do not size to their text. The italic's
					     last letter leans 2px past its box; `pr-0.5` keeps it uncut. -->
					<span class="grid min-w-0">
						<span
							aria-hidden="true"
							class="invisible col-1 row-1 overflow-hidden whitespace-pre {named
								? 'pr-0.5 font-display text-body-lg font-medium italic'
								: 'text-body font-medium'}">{group.name || m.editor_group_name_tab()}</span
						>
						<input
							id="ingredient-group-name-{group.id}"
							bind:value={group.name}
							type="text"
							autocomplete="off"
							enterkeyhint="next"
							aria-label={m.editor_ingredient_group_rename()}
							aria-invalid={groupError ? 'true' : undefined}
							aria-describedby={groupError ? `ingredient-group-error-${group.id}` : undefined}
							data-name-of={group.id}
							data-error-key="group:{group.id}"
							placeholder={m.editor_group_name_tab()}
							class="col-1 row-1 w-0 min-w-full bg-transparent font-display text-body-lg font-medium italic outline-none placeholder:font-sans placeholder:text-body placeholder:font-medium placeholder:text-text-muted placeholder:not-italic"
						/>
					</span>
					<LimitEdge
						value={group.name}
						rule={rules.recipe.groupName}
						id="ingredient-group-name-{group.id}"
					/>
					{#if named}
						<Pencil
							class="size-3.5 shrink-0 opacity-60 group-focus-within/tab:hidden"
							aria-hidden="true"
						/>
					{/if}
				</label>
				<!-- A quiet count of named rows, text lowered to share the tab name's
				     baseline. Hidden from screen readers: the list says how many it holds. -->
				{#if filled > 0}
					<span
						aria-hidden="true"
						class="-mb-[1.5px] ml-auto flex h-11 shrink-0 items-center text-caption whitespace-nowrap text-text-muted tabular-nums md:h-9 {named
							? 'pt-1.5'
							: 'pt-1'} {groups.length > 1 ? '' : 'pr-1.5'}"
					>
						{filled === 1
							? m.editor_ingredient_group_summary_one()
							: m.editor_ingredient_group_summary({ count: filled })}
					</span>
				{/if}
				{#if groups.length > 1}
					<!-- The hit area is the tab's box; the smaller circle inside stays
					     clear of the card's top border in every state. The menu sits in
					     the card's corner, 6px inside both its top and its right border:
					     `alignOffset` moves it from the box's right edge to the circle's,
					     which is that 6px in, and `sideOffset` 4.5 adds to the box's 1.5px
					     overlap of the border for the same 6px down. -->
					<DropdownMenu.Root>
						<DropdownMenu.Trigger
							id="ingredient-group-menu-{group.id}"
							aria-label={m.editor_group_menu()}
							class="group/menu -mb-[1.5px] inline-flex size-11 shrink-0 items-center justify-center text-text-muted outline-none hover:text-text data-[state=open]:text-text md:size-9 {filled >
							0
								? ''
								: 'ml-auto'}"
						>
							<span
								class="flex size-8 items-center justify-center rounded-pill transition group-hover/menu:bg-current/14 group-focus-visible/menu:outline-2 group-focus-visible/menu:outline-offset-2 group-focus-visible/menu:outline-primary group-data-[state=open]/menu:bg-current/14 md:size-6"
							>
								<Ellipsis class="size-5 md:size-4" aria-hidden="true" />
							</span>
						</DropdownMenu.Trigger>
						<MenuContent
							sideOffset={4.5}
							align="end"
							alignOffset={6}
							collisionPadding={16}
							class="w-56"
						>
							<MenuItem
								onSelect={() => removeGroup(groupIndex)}
								variant="destructive"
								class="h-11 gap-2 md:h-10"
							>
								<Trash2 class="size-4" aria-hidden="true" />
								{m.editor_group_remove()}
							</MenuItem>
						</MenuContent>
					</DropdownMenu.Root>
				{/if}
			</div>

			<div
				class="rounded-lg rounded-tl-none border-[1.5px] px-1.5 pt-3 pb-2 transition @xl:pt-3.25 @xl:pr-2 {groupError
					? 'border-destructive'
					: named
						? 'border-accent'
						: 'border-dashed border-handle'} {groupError
					? ''
					: 'group-has-[[id^=ingredient-group-name]:focus]/card:border-solid group-has-[[id^=ingredient-group-name]:focus]/card:border-primary'}"
			>
				<!-- Said as it appears: it shows once the field is left, where a
				     description of that field is no longer read. -->
				<p class="sr-only" aria-live="polite">{groupProblem ? describe(groupProblem).why : ''}</p>
				<!-- Inside the card, where its rows start, and never past the tab's
				     right edge (the card's 1.5px border and 6px padding in from the
				     tab's left edge) - unless a short name's tab would leave a text
				     column that breaks words: then 16rem, or the card's width. The
				     arrow at the tab's text. -->
				{#if groupProblem}
					<div
						class="mt-2 mb-3"
						style:max-width="max(min(16rem, 100%), {tabWidths[group.id] ?? 0}px - 7.5px)"
					>
						<FieldBubble
							id="ingredient-group-error-{group.id}"
							problem={groupProblem}
							arrow="12px"
						/>
					</div>
				{/if}

				<!-- On one line the fields carry no labels: this header names the
				     columns on the rows' grid (`wideColumns`), in a container as wide as
				     a row so it switches with them. Outside the dnd zone, so never
				     dragged; hidden from screen readers, each label names its field. -->
				<div class="@container" aria-hidden="true">
					<div
						class="hidden text-micro font-medium text-field-label @xl:grid {wideColumns} @xl:py-0.75"
					>
						<span class="col-2 pl-3.25">{m.editor_ingredient_name()}</span>
						<span class="pl-3.25">{m.editor_ingredient_quantity()}</span>
						<span class="pl-3.25">{m.editor_ingredient_unit()}</span>
						<span class="pl-3.25">{m.editor_ingredient_note()}</span>
					</div>
				</div>

				<!-- The `aria-label`s are what svelte-dnd-action reads out while
				     dragging. A pressed handle picks its row up onto a card
				     (`pickUp`), in front of its neighbors; a placed row lights up
				     (`flashPlaced`) 1px off its edge. The list itself is no Tab stop
				     (`zoneTabIndex`): the handles start a keyboard drag, and while one
				     runs the library makes the other groups' lists tabbable to drop into. -->
				<ul
					use:dragHandleZone={zoneOptions(group.ingredients, 'ingredient', FLIP_DURATION)}
					onconsider={(event) => reorder(group, event)}
					onfinalize={(event) => reorder(group, event)}
					aria-label={group.name.trim() === '' ? m.recipe_ingredients() : group.name}
				>
					{#each group.ingredients as row, rowIndex (row.id)}
						<li
							animate:flip={{ duration: fresh.size > 0 ? 0 : FLIP_DURATION }}
							in:reveal={{ fresh: fresh.has(row.id) }}
							aria-label={row.name.trim() === ''
								? m.editor_ingredient_row_label({ number: rowIndex + 1 })
								: row.name}
							class="list-none outline-none [--flash-offset:1px] data-lift:relative data-lift:z-10"
							data-slot={isShadow(row) ? '' : undefined}
							style:height={isShadow(row) ? `${slot}px` : undefined}
						>
							{#if isShadow(row)}
								<!-- `data-slot` tells the row after it to drop its hairline. -->
								<DropSlot />
							{:else}
								<IngredientRow
									bind:row={group.ingredients[rowIndex]}
									{problem}
									{changed}
									missing={problem('ingredientGroups') !== null &&
										groupIndex === 0 &&
										rowIndex === 0}
									duplicate={duplicates.rows.has(row.id)}
									onenter={() => addRow(group, rowIndex + 1)}
									onbackspace={() => collapseRow(group, rowIndex)}
									onremove={() => removeRow(group, rowIndex)}
								/>
							{/if}
						</li>
					{/each}
				</ul>

				<!-- Aligned with the name field's left edge, past the grip column. Its
				     own container so it switches with the rows; outside the dnd zone. -->
				<div class="@container mt-1.5 @xl:mt-0.75">
					<div class="pl-6.5 @xl:pl-7">
						<AddButton
							id="ingredient-add-{group.id}"
							onclick={() => addRow(group)}
							disabled={full !== null}
							aria-describedby={full ? `ingredient-add-${group.id}-error` : undefined}
							class="h-11 @xl:h-10 @xl:pl-3.25"
						>
							{m.editor_ingredient_add_ghost()}
						</AddButton>
						{#if full}
							<div class="pt-2">
								<FieldBubble id="ingredient-add-{group.id}-error" problem={full} />
							</div>
						{/if}
					</div>
				</div>
			</div>
		</div>
	{/each}

	<!-- As wide as a group's card, one step deeper in tint than the adds
	     inside a card: it adds a whole list, not a row. -->
	<div>
		<AddButton
			id="ingredient-group-add"
			onclick={addGroup}
			disabled={groupsFull !== null}
			aria-describedby={groupsFull ? 'ingredient-group-add-error' : undefined}
			deep
			class="h-11 md:h-10"
		>
			{m.editor_ingredient_add_group()}
		</AddButton>
		{#if groupsFull}
			<div class="pt-2">
				<FieldBubble id="ingredient-group-add-error" problem={groupsFull} />
			</div>
		{/if}
	</div>
	<!-- Last, so the stack's spacing never counts it. -->
	<p class="sr-only" aria-live="polite">{said.text}</p>
</div>
