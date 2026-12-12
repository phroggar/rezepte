<script lang="ts">
	import { Label } from 'bits-ui';
	import type { HTMLTextareaAttributes } from 'svelte/elements';
	import { excessStart, shownProblem } from '#lib/validation/check.js';
	import type { FieldCopy } from '#lib/validation/messages.js';
	import type { Problem, Rule } from '#lib/validation/rule.js';
	import ExcessTwin from './ExcessTwin.svelte';
	import FieldBubble from './FieldBubble.svelte';
	import { scrollFades } from '#lib/ui/scroll-fades.svelte.js';
	import LimitEdge from './LimitEdge.svelte';

	let {
		id,
		label,
		rule,
		problem,
		copy,
		arrow,
		bubble = true,
		changed = false,
		value = $bindable(''),
		class: className = '',
		...rest
	}: {
		id: string;
		label: string;
		/** The field's schema rule; a `maxLength` draws the line and count and marks the excess. */
		rule?: Rule;
		/** What the form shows on this field now (`FormValidation.problem`). */
		problem?: Problem | null;
		/** The field's own "how" line, where it knows a better fix. */
		copy?: FieldCopy;
		/** CSS `left` of the bubble's arrow (see `FieldBubble`). */
		arrow?: string;
		/** Draws the bubble under the field; false when the caller renders `FieldBubble` with `<id>-error` itself. */
		bubble?: boolean;
		/** The value differs from the saved one: the box wears the changed frame (`data-changed`, app.css). */
		changed?: boolean;
		value?: string;
		class?: string;
	} & Omit<HTMLTextareaAttributes, 'id' | 'value' | 'class'> = $props();

	const shown = $derived(shownProblem(problem, rule, value));
	const invalid = $derived(shown?.severity === 'error');

	const marked = $derived(excessStart(value, rule) !== null);

	let area = $state<HTMLTextAreaElement>();
</script>

<div class="space-y-1.5">
	<Label.Root for={id} class="block text-caption font-semibold">{label}</Label.Root>
	<!-- The text scrolls inside an inset: off the top and right edge, so the
	     thumb never runs into a rounded corner, and short of the bottom, so
	     it ends above the fill line and the count. -->
	<!-- The changed frame sits on a wrapper: `scroll-fades` owns the box's own `::before`. -->
	<div class="relative" data-changed={changed || undefined}>
		<div
			data-limit-box
			class={[
				'scroll-fades relative rounded-md border bg-surface-elevated pt-1 pr-1 pb-3 transition has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2',
				invalid ? 'field-invalid outline-destructive' : 'border-border outline-primary'
			]}
			style:--limit-border={invalid ? '1.5px' : '1px'}
			style:--fade-top="4px"
			style:--fade-bottom="12px"
		>
			<div class="relative">
				<!-- The excess marked behind the text. -->
				<ExcessTwin
					{value}
					{rule}
					{area}
					class="rounded-t-sm pt-1.5 pr-3 pb-2.5 pl-4 text-input wrap-break-word"
				/>
				<textarea
					{id}
					bind:this={area}
					bind:value
					{@attach scrollFades(() => value)}
					aria-invalid={invalid ? 'true' : undefined}
					aria-describedby={shown ? `${id}-error` : undefined}
					class="relative block min-h-11 w-full resize-y rounded-t-sm bg-transparent pt-1.5 pr-3 pb-2.5 pl-4 text-input text-text outline-none placeholder:text-text-muted {className}"
					{...rest}></textarea>
			</div>
			{#if rule?.maxLength !== undefined}
				<LimitEdge {value} {rule} {id} />
			{/if}
		</div>
	</div>
	{#if shown && bubble}
		<div class="pt-2">
			<FieldBubble id="{id}-error" problem={shown} field={label} {arrow} {copy} {marked} />
		</div>
	{/if}
</div>

<style>
	/* The twin keeps the text area's scrollbar room, so both wrap alike. */
	textarea {
		scrollbar-gutter: stable;
	}
</style>
