<script lang="ts">
	import type { Snippet } from 'svelte';
	import ExcessTwin from '#lib/components/ui/ExcessTwin.svelte';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import LimitEdge from '#lib/components/ui/LimitEdge.svelte';
	import { diaryCopy } from '#lib/recipe/diary.js';
	import { scrollFades } from '#lib/ui/scroll-fades.svelte.js';
	import { excessStart, shownProblem } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';

	const uid = $props.id();

	let {
		value = $bindable(''),
		element = $bindable(),
		id = uid,
		label,
		describedby,
		problem,
		oncancel,
		readonly = false,
		lead,
		before,
		after,
		boxClass = '',
		bubbleClass = '',
		class: extra = ''
	}: {
		value?: string;
		element?: HTMLTextAreaElement;
		id?: string;
		/** The accessible name, also shown as the placeholder of an empty field. */
		label: string;
		/** The id of a hint that explains the keys. */
		describedby?: string;
		/** The server's refusal of the text sent; the field checks the length itself. */
		problem?: Problem | null;
		/** Escape: leave the edit without saving. */
		oncancel?: () => void;
		/** A send is running: the text sent is the text shown. */
		readonly?: boolean;
		/**
		 * The composer: what stands left of its box (the writer's mark) and
		 * what shares the box before and after the text (photos, Send).
		 * Without `after` the field is the in-place editor, a box of its own.
		 */
		lead?: Snippet;
		before?: Snippet;
		after?: Snippet;
		/** The composer box's padding, which its photos change. */
		boxClass?: string;
		/** Placement of the bubble under the composer, past the mark. */
		bubbleClass?: string;
		/** Placement of the text: in the composer beside its photos, in the editor's box. */
		class?: string;
	} = $props();

	const composer = $derived(after !== undefined);
	const shown = $derived(shownProblem(problem, rules.diary.body, value));
	const invalid = $derived(shown?.severity === 'error');
	// The box's edge and focus ring, the editor's and the composer's alike.
	const edge = $derived(
		invalid ? 'field-invalid outline-destructive' : 'border-border outline-primary'
	);

	// In the composer the count stops short of Send, whatever its width.
	let box = $state<HTMLDivElement>();
	let end = $state<HTMLSpanElement>();
	let tipInset = $state(10);
	$effect(() => {
		if (!box || !end) return;
		const observer = new ResizeObserver(() => {
			if (box && end) tipInset = box.clientWidth - end.offsetLeft + 10;
		});
		observer.observe(box);
		observer.observe(end);
		return () => observer.disconnect();
	});

	function keydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && oncancel) {
			event.preventDefault();
			oncancel();
			return;
		}
		// An IME's Enter only confirms its composition (Safari reports that
		// one as keyCode 229 with isComposing false).
		if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
		// With a keyboard Enter writes and Shift+Enter breaks the line. A
		// touch keyboard has no Shift+Enter, so there Enter breaks the line
		// and the send button writes. Cmd/Ctrl+Enter writes everywhere.
		const touch = matchMedia('(pointer: coarse)').matches;
		if (event.metaKey || event.ctrlKey || (!event.shiftKey && !touch)) {
			event.preventDefault();
			element?.form?.requestSubmit();
		}
	}
</script>

<!--
	The field of the composer for a new entry and the in-place editor of an
	existing one, 26px a line. The editor is ruled like the bubbles - the rule
	spacing of `diary-paper`, so the two must change together. Either box is
	the count's `data-limit-box`, and the text scrolls inside an inset, clear
	of the rounded corners and of the count on the bottom edge, under the
	same fades as `Textarea`.
-->
{#snippet field()}
	<!-- The text runs out under a fade where more is out of sight, short of
	     the scrollbar, rather than being cut by the box. -->
	<!-- In the composer the text ends on the box's thin padding: the text
	     keeps the room the count hangs into, so the scrollbar never runs
	     under it. -->
	<label
		class={['scroll-fades relative block min-w-0 flex-1', composer && 'mb-1', extra]}
		style:--fade-right="10px"
	>
		<span class="sr-only">{label}</span>
		<!-- The excess marked behind the text, its box and lines repeated. -->
		<ExcessTwin
			{value}
			rule={rules.diary.body}
			area={element}
			class="font-display text-card-sm leading-[26px] wrap-anywhere italic {composer
				? 'py-[7px]'
				: 'pt-0.5 pr-3 pl-4'}"
		/>
		<textarea
			{id}
			bind:this={element}
			bind:value
			{@attach scrollFades(() => value)}
			onkeydown={keydown}
			{readonly}
			rows="1"
			placeholder={label}
			aria-describedby={[describedby, shown && `${id}-error`].filter(Boolean).join(' ') ||
				undefined}
			aria-invalid={invalid}
			class="relative block field-sizing-content max-h-[calc(6*26px+14px)] w-full min-w-0 resize-none bg-transparent font-display text-card-sm leading-[26px] wrap-anywhere text-text italic outline-none placeholder:text-text-muted {composer
				? 'py-[7px]'
				: 'diary-paper bg-position-[0_2px] pt-0.5 pr-3 pl-4'} [scrollbar-gutter:stable]"></textarea>
	</label>
{/snippet}

{#if composer}
	<!-- The row, not the box, keeps the count's room below (app.css), so the
	     writer's mark stays level with the box's foot. -->
	<div class="flex items-end gap-2.5 pb-2.5">
		{@render lead?.()}
		<div
			bind:this={box}
			data-limit-box
			class={[
				'relative mb-0 flex min-w-0 flex-1 flex-wrap items-end gap-x-2 gap-y-1 rounded-3xl border bg-surface-elevated transition-colors has-[textarea:focus-visible]:outline-2',
				edge,
				!invalid && 'shadow-card',
				boxClass
			]}
			style:--limit-radius="var(--radius-3xl)"
			style:--limit-border={invalid ? '1.5px' : '1px'}
			style:--limit-tip-inset="{tipInset}px"
		>
			{@render before?.()}
			{@render field()}
			<span bind:this={end} class="flex shrink-0">{@render after?.()}</span>
			<LimitEdge {value} rule={rules.diary.body} {id} />
		</div>
	</div>
{:else}
	<div
		data-limit-box
		class={[
			'relative flex min-h-10 basis-full rounded-2xl border bg-surface-elevated pt-1 pr-1 pb-2.5 has-[:focus-visible]:outline-2',
			edge
		]}
		style:--limit-radius="var(--radius-2xl)"
		style:--limit-border={invalid ? '1.5px' : '1px'}
		style:--limit-tip-inset="22px"
	>
		{@render field()}
		<LimitEdge {value} rule={rules.diary.body} {id} />
	</div>
{/if}
{#if shown}
	<div class={composer ? bubbleClass : 'basis-full'}>
		<FieldBubble
			id="{id}-error"
			problem={shown}
			copy={diaryCopy}
			marked={excessStart(value, rules.diary.body) !== null}
		/>
	</div>
{/if}
