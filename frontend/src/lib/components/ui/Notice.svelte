<script lang="ts">
	import type { Component, Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import { scrollFades } from '#lib/ui/scroll-fades.svelte.js';

	// The one quiet notice for an AI that gave nothing, did not answer or is
	// busy: the accent's sand, an icon, a title, the way on and optional
	// actions. Calm by its look; `alert` turns only the icon red, for a real
	// failure. A `role` goes on the words alone, never the actions; a live
	// region that must exist before its words stays the caller's, around
	// it. `heading` makes the title an `h3`. In a wide container the
	// actions sit beside the text (`@2xl`); narrower they take a row of their
	// own, stacked full width on a phone. `foot` puts them in a foot under a
	// line instead, in the thumb's reach, the body scrolling between fades
	// when the box gets less room than it needs.
	let {
		icon: Icon,
		title,
		titleId,
		heading = false,
		text,
		alert = false,
		head,
		children,
		actions,
		align = 'end',
		foot = false,
		role,
		class: className = '',
		...rest
	}: HTMLAttributes<HTMLDivElement> & {
		icon: Component<{ class?: string; 'aria-hidden'?: 'true' }>;
		title?: string;
		/** Gives the title an id, for a caller that moves the focus to it. */
		titleId?: string;
		heading?: boolean;
		text?: string;
		/** A real failure: the icon in the destructive red. */
		alert?: boolean;
		/** Above the title (a model's chip). */
		head?: Snippet;
		/** More body under the text. */
		children?: Snippet;
		actions?: Snippet;
		/** Where a row of actions aligns from `md`. */
		align?: 'start' | 'end';
		foot?: boolean;
		role?: 'alert' | 'status';
	} = $props();
</script>

{#snippet content()}
	<div {role}>
		{@render head?.()}
		<div class="flex items-start gap-3">
			<Icon class="mt-0.5 size-4 shrink-0 {alert ? 'text-destructive' : ''}" aria-hidden="true" />
			<div class="min-w-0 flex-1 text-pretty">
				{#if title}
					<!-- Focusable only for a caller that moves the focus to it. -->
					<svelte:element
						this={heading ? 'h3' : 'p'}
						id={titleId}
						{...titleId ? { tabindex: -1 } : {}}
						class="font-semibold text-balance outline-none">{title}</svelte:element
					>
				{/if}
				{#if text}<p>{text}</p>{/if}
				{@render children?.()}
			</div>
		</div>
	</div>
{/snippet}

<!-- `data-notice`: the tests find every AI notice by it, one component. -->
<div
	{...rest}
	data-notice
	class="@container flex flex-col rounded-md bg-accent text-body-sm text-accent-foreground {foot
		? 'min-h-0 overflow-hidden'
		: ''} {className}"
>
	{#if foot}
		<div
			class="scroll-fades relative flex min-h-0 flex-1 flex-col [--fade-ground:var(--color-accent)]"
		>
			<div class="min-h-0 flex-1 overflow-y-auto px-3 py-2.5" {@attach scrollFades()}>
				{@render content()}
			</div>
		</div>
		{#if actions}
			<div class="grid gap-2 border-t border-accent-foreground/15 p-3">{@render actions()}</div>
		{/if}
	{:else}
		<div class="px-3 py-2.5 @2xl:flex @2xl:items-center @2xl:gap-4">
			<div class="min-w-0 @2xl:flex-1">{@render content()}</div>
			{#if actions}
				<div
					class="mt-3 flex flex-col-reverse gap-2 md:flex-row md:flex-wrap @2xl:mt-0 @2xl:shrink-0 {align ===
					'end'
						? 'md:justify-end'
						: ''}"
				>
					{@render actions()}
				</div>
			{/if}
		</div>
	{/if}
</div>
