<script lang="ts" module>
	/** The pencil that opens a proposal's edit, at a row's or a tile's end. */
	export const pencilClass =
		'flex size-11 shrink-0 items-center justify-center rounded-sm text-text-muted hover-tint transition focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary md:size-10';

	/**
	 * An attachment for a proposal's block: closing its edit hands the focus
	 * back to the pencil (`data-pencil`) that opened it.
	 */
	export function focusReturn(editing: () => boolean) {
		let was = false;
		return (node: HTMLElement) => {
			const now = editing();
			if (was && !now) node.querySelector<HTMLElement>('[data-pencil]')?.focus();
			was = now;
		};
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import Pencil from '@lucide/svelte/icons/pencil';
	import { m } from '#lib/paraglide/messages.js';
	import type { Pick } from '#lib/refine/bulk.js';
	import Checkbox from '#lib/components/ui/Checkbox.svelte';

	let {
		pick = $bindable(),
		name,
		caption,
		edited = false,
		center = false,
		editing = false,
		onedit,
		edit,
		children
	}: {
		/** 'on' while the add is ticked, 'off' once the member leaves it out. */
		pick: Pick;
		/** What the row adds, for the checkbox's and the pencil's names. */
		name: string;
		/** A line under the row: the list's merge, a department, a source line. */
		caption?: Snippet | string;
		/** The member adjusted the proposal ("· adjusted"). */
		edited?: boolean;
		/** One fixed-height content (a thumbnail): the checkbox centers against it. */
		center?: boolean;
		/** The edit is open in place of the row. */
		editing?: boolean;
		/** Given, a pencil opens the edit. */
		onedit?: () => void;
		/** The open edit, handed the row's checkbox to keep in its column. */
		edit?: Snippet<[Snippet]>;
		/** The proposal as it reads. */
		children: Snippet;
	} = $props();

	const on = $derived(pick === 'on');

	const returnFocus = focusReturn(() => editing);
</script>

{#snippet box()}
	<Checkbox
		bind:checked={() => pick === 'on', (checked) => (pick = checked ? 'on' : 'off')}
		label={m.refine_review_take({ name })}
	/>
{/snippet}

<div class="border-t border-dashed border-border first-of-type:border-t-0" {@attach returnFocus}>
	{#if editing && edit}
		<div class="pt-2.5 pb-3">{@render edit(box)}</div>
	{:else}
		<div class="flex items-start">
			<!-- The whole row is the checkbox's target. -->
			<label
				class="flex min-h-11 min-w-0 flex-1 cursor-pointer gap-3 py-2.5 md:min-h-10 md:py-2 {center
					? 'items-center'
					: 'items-start'}"
			>
				<span data-choice class="flex {center ? '' : 'mt-0.5'}">{@render box()}</span>
				<span class="min-w-0 flex-1 leading-6 break-words {on ? 'text-text' : 'text-text-muted'}">
					{@render children()}
					{#if edited}<span class="text-text-muted">{m.refine_edit_adjusted()}</span>{/if}
					{#if caption}
						<span class="mt-0.5 block text-caption leading-normal text-pretty text-text-muted">
							{#if typeof caption === 'string'}{caption}{:else}{@render caption()}{/if}
						</span>
					{/if}
				</span>
			</label>
			{#if onedit}
				<!-- The glyph's right edge on the content's edge, as the bulk button's text. -->
				<button
					data-pencil
					type="button"
					onclick={onedit}
					aria-label={m.refine_edit_name({ name })}
					title={m.refine_edit_name({ name })}
					class="{pencilClass} -mr-3 md:-mr-2.5"
				>
					<Pencil class="size-4.25" aria-hidden="true" />
				</button>
			{/if}
		</div>
	{/if}
</div>
