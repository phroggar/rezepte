<script lang="ts">
	import { backOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { scale } from 'svelte/transition';
	import { verbGlyph, verbTint } from '#lib/components/refine/ProposalVerb.svelte';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import type { SectionCounts } from '#lib/refine/applied.js';
	import type { Applied } from '#lib/recipe/refine-apply.js';
	import { m } from '#lib/paraglide/messages.js';

	let {
		applied,
		sections,
		onjump,
		onundo
	}: {
		/** The unsaved apply. */
		applied: Applied;
		/** Each section the apply changed, in the editor's order, with its counts (`appliedCounts`). */
		sections: ({ id: string; label: string } & SectionCounts)[];
		/** Goes to the section `id`. */
		onjump: (id: string) => void;
		/** Takes the whole apply back; absent once the form moved since. */
		onundo?: () => void;
	} = $props();

	const duration = $derived(prefersReducedMotion.current ? 0 : 160);

	/** The lines under the count: unsaved, then the servings the amounts were rescaled to. */
	const status = $derived(
		applied.scaledTo === undefined
			? [m.refine_applied_unsaved()]
			: [
					m.refine_applied_unsaved(),
					applied.scaledTo === 1
						? m.refine_applied_rescaled_one()
						: m.refine_applied_rescaled({ servings: applied.scaledTo })
				]
	);
	const said = {
		change: m.refine_applied_changed,
		add: m.refine_applied_added,
		delete: m.refine_applied_removed
	};
	const kinds = ['change', 'add', 'delete'] as const;
</script>

<!--
	What an apply did, in the rail on a computer and at the head of the
	contents sheet on a phone: the count, then a line saying it is unsaved
	and the servings the amounts were rescaled to (no count of its own, so its
	number never reads as the count's), then one row per section it changed
	with the review's →, + and - counts, which goes to the section; nothing
	names an item, so nothing is cut. The form marks each changed field
	itself (`data-changed`). Undo names how many it takes back.
-->
<div class="rounded-md border border-border bg-surface-elevated p-2.5 text-caption text-text-muted">
	<div class="flex items-center gap-1.5">
		<!-- Where the focus lands after the apply (`RecipeForm`), as the review's title takes it. -->
		<span
			data-applied-status
			tabindex="-1"
			class="font-semibold text-accent-foreground outline-none dark:text-primary"
			>{m.refine_applied_marker({ count: applied.changed })}</span
		>
		<span in:scale={{ duration, easing: backOut }} class="grid size-3">
			<AiSparkle class="size-3" />
		</span>
	</div>
	<!-- One line, broken only between its parts: each leads with its dot in
	     the 12px pulled left out of the clip, so no line starts or ends on one. -->
	<div class="overflow-hidden">
		<div class="-ml-3 flex flex-wrap">
			{#each status as part (part)}<span class="whitespace-nowrap"
					><span class="inline-block w-3 text-center">·</span>{part}</span
				>{/each}
		</div>
	</div>
	{#if sections.length}
		<div class="mt-2.5 border-t border-dashed border-border pt-1.5">
			<ul class="-mx-1.5">
				{#each sections as section (section.id)}
					<li>
						<!-- eslint-disable-next-line design/raw-button-look -- a row that goes to its section, as the rail's nav above -->
						<button
							type="button"
							data-applied-section={section.id}
							onclick={() => onjump(section.id)}
							class="flex w-full items-center justify-between gap-2 rounded-md hover-tint px-1.5 py-2 text-left text-body-sm font-medium text-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary max-md:min-h-11"
						>
							{section.label}
							<span class="flex items-center gap-1.5 text-caption text-text-muted tabular-nums">
								{#each kinds as kind (kind)}
									{#if section[kind]}
										{@const Icon = verbGlyph[kind]}
										<span class="flex items-center gap-0.5">
											<Icon class="size-3 {verbTint[kind]}" strokeWidth={3} aria-hidden="true" />
											<span aria-hidden="true">{section[kind]}</span>
											<span class="sr-only">{said[kind]({ count: section[kind] })}</span>
										</span>
									{/if}
								{/each}
							</span>
						</button>
					</li>
				{/each}
			</ul>
		</div>
	{/if}
	{#if onundo}
		<div class="mt-1.5 border-t border-border pt-1.5">
			<Button variant="text" size="sm" onclick={onundo}
				>{applied.changed === 1
					? m.common_undo()
					: m.refine_applied_undo_all({ count: applied.changed })}</Button
			>
		</div>
	{/if}
</div>
