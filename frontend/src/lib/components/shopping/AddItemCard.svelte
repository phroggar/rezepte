<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';
	import { onMount } from 'svelte';
	import UnitInput from '#lib/components/editor/UnitInput.svelte';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import LimitEdge from '#lib/components/ui/LimitEdge.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { parseNumber } from '#lib/recipe/form.js';
	import { handKeyboardTo } from '#lib/keyboard.js';
	import type { Refuse } from '#lib/shopping/fail.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import { clampFix } from '#lib/validation/fixes.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { serverProblems } from '#lib/validation/server-errors.js';

	let {
		onadd,
		onai,
		focus = false
	}: {
		/**
		 * Stores the item; resolves to whether it landed, which clears the
		 * fields. A refusal on a field goes to `refuse`, which shows it there.
		 */
		onadd: (
			name: string,
			fields: { quantity?: number; unit?: string },
			refuse: Refuse
		) => Promise<boolean>;
		/**
		 * Given (an AI model is set up), a quiet sparkle in the name field
		 * opens the list's text dialog with the AI on, carrying what was typed.
		 */
		onai?: (text: string) => void;
		/** The name field takes the focus (and a held keyboard) once mounted: a list just created. */
		focus?: boolean;
	} = $props();

	let quantity = $state('');
	let unit = $state('');
	let name = $state('');
	let busy = $state(false);
	let nameField: HTMLInputElement | undefined = $state();
	let quantityField: HTMLInputElement | undefined = $state();

	onMount(() => {
		if (focus && nameField) handKeyboardTo(nameField);
	});

	// The amount as people type it here, "1,5" in any language; the rule then
	// checks the number.
	function quantityProblem(): Problem | null {
		if (quantity.trim() === '') return null;
		const n = parseNumber(quantity);
		if (n === null) return { kind: 'notNumber', severity: 'error' };
		const problem = check(String(n), rules.shopping.quantity, { numeric: true });
		const fix = clampFix(String(n), rules.shopping.quantity, (next) => {
			quantity = next;
			v.input('quantity');
		});
		return problem && { ...problem, fix };
	}

	// In the order a phone stacks them: the name first.
	const v = new FormValidation({
		text: () => check(name, rules.shopping.text),
		quantity: quantityProblem,
		unit: () => check(unit, rules.shopping.unit)
	});
	type Key = 'text' | 'quantity' | 'unit';
	const ids: Record<Key, string> = {
		text: 'list-add-name',
		quantity: 'list-add-quantity',
		unit: 'list-add-unit'
	};
	// A row of fields: its bubble names the one it means.
	const names: Record<Key, () => string> = {
		text: () => m.list_add_name_lead(),
		quantity: () => m.editor_ingredient_quantity(),
		unit: () => m.editor_ingredient_unit()
	};
	const paths: Record<string, Key> = { text: 'text', quantity: 'quantity', unit: 'unit' };

	/** The row's one bubble: the first field with something to say. */
	const shown = $derived(
		(['text', 'quantity', 'unit'] as const)
			.map((k) => ({ key: k, problem: v.problem(k) }))
			.find((p) => p.problem !== null)
	);
	const invalid = (k: Key) => v.problem(k)?.severity === 'error';
	const describedBy = (k: Key) => (shown?.key === k ? `${ids[k]}-error` : undefined);

	// The bubble's arrow points at its field, wherever the layout put it.
	let bubbleRow = $state<HTMLElement>();
	/** Bumped when the row's layout changes (a resize, a turn across `md`): the field moved. */
	let layout = $state(0);
	$effect(() => {
		const grid = bubbleRow?.parentElement;
		if (!grid) return;
		const observer = new ResizeObserver(() => layout++);
		observer.observe(grid);
		return () => observer.disconnect();
	});
	const arrow = $derived.by(() => {
		void layout;
		if (!shown || !bubbleRow) return undefined;
		const field = document.getElementById(ids[shown.key]);
		if (!field) return undefined;
		const left = field.getBoundingClientRect().left - bubbleRow.getBoundingClientRect().left;
		return `${Math.max(left, 0) + 22}px`;
	});

	const refuse: Refuse = (errors) => {
		const problems = serverProblems(errors, (path) => paths[path] ?? null, rules.shopping, {
			text: name,
			quantity,
			unit
		});
		v.server(problems);
		return Object.keys(problems).length > 0;
	};

	/** A field's look, red in focus too while it is wrong: one focus color, never two competing. */
	const fieldClass = (k: Key) =>
		`h-11 w-full min-w-0 rounded-md border bg-surface-elevated px-3 text-input transition placeholder:text-text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
			invalid(k) ? 'field-invalid' : 'border-border'
		}`;

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (busy) return;
		const open = v.submit();
		if (open.length > 0) {
			document.getElementById(ids[open[0]])?.focus();
			return;
		}
		const amount = quantity.trim() === '' ? undefined : (parseNumber(quantity) ?? undefined);
		busy = true;
		try {
			if (await onadd(name.trim(), { quantity: amount, unit: unit.trim() || undefined }, refuse)) {
				quantity = unit = name = '';
				v.reset();
			}
		} finally {
			busy = false;
			// The next item is typed right away, from the row's first field.
			(window.matchMedia('(min-width: 48rem)').matches ? quantityField : nameField)?.focus();
		}
	}
</script>

<!--
	Laid out like an ingredient row in the recipe editor: on a desktop one row,
	amount, unit, name and the + button; on a phone the name comes first on a
	line of its own (`order-first`), amount, unit and + below it.
-->
<form
	onsubmit={submit}
	novalidate
	class="rounded-2xl bg-surface p-3 pb-4.5 shadow-card md:p-3.5 md:pb-4.5"
	aria-label={m.list_add_title()}
>
	<div
		class="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_44px] gap-x-2 gap-y-4.5 md:grid-cols-[88px_120px_minmax(0,1fr)_44px]"
	>
		<input
			id={ids.quantity}
			bind:this={quantityField}
			bind:value={quantity}
			oninput={() => v.input('quantity')}
			onblur={() => v.blur('quantity')}
			type="text"
			inputmode="decimal"
			autocomplete="off"
			enterkeyhint="done"
			aria-label={m.editor_ingredient_quantity()}
			aria-invalid={invalid('quantity') ? 'true' : undefined}
			aria-describedby={describedBy('quantity')}
			placeholder={m.editor_ingredient_quantity()}
			class="{fieldClass('quantity')} font-semibold"
		/>
		<div class="relative mb-0 min-w-0" data-limit-box>
			<UnitInput
				id={ids.unit}
				bind:value={unit}
				oninput={() => v.input('unit')}
				aria-invalid={invalid('unit') ? 'true' : undefined}
				aria-describedby={describedBy('unit')}
				class={fieldClass('unit')}
			/>
			<LimitEdge value={unit} rule={rules.shopping.unit} id={ids.unit} />
		</div>
		<div
			class="relative order-first col-span-3 mb-0 min-w-0 md:order-none md:col-span-1"
			data-limit-box
		>
			<input
				id={ids.text}
				bind:this={nameField}
				bind:value={name}
				oninput={() => v.input('text')}
				aria-label={m.list_add_name()}
				aria-invalid={invalid('text') ? 'true' : undefined}
				aria-describedby={describedBy('text')}
				placeholder={m.list_add_name()}
				autocomplete="off"
				enterkeyhint="done"
				class="{fieldClass('text')} {onai ? 'pr-11' : ''}"
			/>
			{#if onai}
				<button
					type="button"
					onclick={() => {
						onai(name);
						name = '';
						v.reset();
					}}
					aria-label={m.list_add_ai_from_text()}
					title={m.list_add_ai_from_text()}
					class="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-r-md hover-tint transition focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
				>
					<AiSparkle class="size-4.5" />
				</button>
			{/if}
			<LimitEdge value={name} rule={rules.shopping.text} id={ids.text} />
		</div>
		<button
			type="submit"
			aria-label={m.list_add()}
			class="inline-flex size-11 items-center justify-center rounded-full bg-primary hover-tint text-primary-foreground transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:scale-[.98]"
		>
			<Plus class="size-5" aria-hidden="true" />
		</button>
		<!-- One bubble for the row, under the field it is about: on a phone the
		     name has a line of its own, so its bubble follows it there. It
		     spans the whole row, the + button included, at every width. -->
		{#if shown?.problem}
			<div
				bind:this={bubbleRow}
				class={['col-span-full', shown.key === 'text' ? 'order-first md:order-last' : 'order-last']}
			>
				<FieldBubble
					id="{ids[shown.key]}-error"
					problem={shown.problem}
					name={names[shown.key]()}
					{arrow}
				/>
			</div>
		{/if}
	</div>
</form>
