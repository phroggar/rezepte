<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { ResolvedPathname } from '$app/types';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Checkbox from '#lib/components/ui/Checkbox.svelte';
	import { objectFocus, type ImageFocus } from '#lib/images/focus.js';

	let {
		checked = $bindable(false),
		disabled = false,
		title,
		tags,
		thumb,
		crop = {},
		href,
		hrefLabel,
		note = null,
		trailing
	}: {
		checked?: boolean;
		disabled?: boolean;
		title: string;
		tags: string[];
		thumb: string | null;
		/** The thumb's focus and pixel size; centered without them. */
		crop?: { focus?: ImageFocus | null; width?: number | null; height?: number | null };
		/** Opens a recipe in a new tab; null leaves the row without the button. */
		href: ResolvedPathname | null;
		hrefLabel: string;
		/** Shown in place of the tags when set: a message that must be read whole. */
		note?: string | null;
		/** What the dotted leader points at: a photo count, a state, a pill. */
		trailing: Snippet;
	} = $props();

	let brokenThumb = $state<string | null>(null);
</script>

<!--
	One entry of a register, the way a cookbook index reads: title, a dotted
	leader, the number at the end. The label spans everything but the link,
	so a click anywhere on the row ticks it.
-->
<li
	class="@container flex items-center gap-3 py-2 [&+&]:border-t [&+&]:border-dashed [&+&]:border-border"
>
	<label class="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
		<Checkbox bind:checked {disabled} label={title} />
		<!-- A cover a file carries may not decode; the plain tile stands in
		     rather than the browser's broken-image icon. -->
		{#if thumb && brokenThumb !== thumb}
			<img
				src={thumb}
				alt=""
				{@attach objectFocus(() => crop)}
				class="size-9 shrink-0 rounded-sm object-cover md:size-11"
				loading="lazy"
				onerror={() => (brokenThumb = thumb)}
			/>
		{:else}
			<span class="size-9 shrink-0 rounded-sm bg-accent md:size-11" aria-hidden="true"></span>
		{/if}
		<!-- On a row of 32rem and up, two lines at any title length: title,
		     leader, count, then the tags. A container query, not `md:`: at 768
		     the settings sidebar leaves the card too narrow for a leader.
		     A grid rather than a wrapping flex row, so a long
		     title shrinks and ends in an ellipsis instead of pushing the count
		     onto a line of its own. Narrower, the title takes up to two
		     lines, and the tags and the count share the next one until the
		     count - a pill, a state - needs the room; then it wraps below
		     rather than squeezing the tags to a letter. A note - why an import
		     failed - replaces the tags, since it must be read whole. -->
		<span
			class="min-w-0 flex-1 @lg:grid @lg:grid-cols-[minmax(0,max-content)_minmax(1.25rem,1fr)_auto] @lg:items-baseline @lg:gap-x-2 @lg:[grid-template-areas:'title_leader_trail'_'tags_tags_tags']"
		>
			<span
				class="line-clamp-2 font-display text-body break-words @lg:block @lg:truncate @lg:[grid-area:title]"
				{title}>{title}</span
			>
			<span
				class="hidden -translate-y-1 border-b-[1.5px] border-dotted border-border @lg:block @lg:[grid-area:leader]"
				aria-hidden="true"
			></span>
			<span class="flex flex-wrap items-baseline gap-x-2 @lg:contents">
				{#if note}
					<span
						class="line-clamp-2 min-w-16 flex-1 text-micro break-words text-destructive @lg:[grid-area:tags]"
						>{note}</span
					>
				{:else}
					<span class="min-w-16 flex-1 truncate text-micro text-text-muted @lg:[grid-area:tags]"
						>{tags.join(' · ')}</span
					>
				{/if}
				<span
					class="ml-auto max-w-full truncate text-right tabular-nums @lg:ml-0 @lg:max-w-56 @lg:[grid-area:trail]"
					>{@render trailing()}</span
				>
			</span>
		</span>
	</label>
	{#if href}
		<!-- eslint-disable-next-line design/raw-button-look -- a small icon link at a row end, not a labeled pill -->
		<a
			{href}
			target="_blank"
			rel="noopener"
			aria-label={hrefLabel}
			class="relative flex size-8 shrink-0 items-center justify-center rounded-full hover-tint text-text-muted transition after:absolute after:-inset-1.5 hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
		>
			<ArrowUpRight class="size-4" aria-hidden="true" />
		</a>
	{/if}
</li>
