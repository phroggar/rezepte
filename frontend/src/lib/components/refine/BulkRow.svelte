<script lang="ts">
	import { untrack } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		allTaken,
		counts,
		noteHand,
		picks,
		takeAll,
		takeNone,
		tally as sum,
		type Proposal
	} from '#lib/refine/bulk.js';

	let {
		proposals,
		counted = proposals,
		tally = false
	}: {
		/** The review's proposals, part of the caller's `$state`: the buttons set their picks. */
		proposals: Proposal[];
		/** What the tally counts, where it knows more than the picks (the list's merges). */
		counted?: Proposal[];
		/** The tally under the count (the refine's; the list's dialog has no room for it). */
		tally?: boolean;
	} = $props();

	const id = $props.id();
	const count = $derived(counts(counted));
	/** Every removal, kept ones too, summed as the wait's tally sums them. */
	const removals = $derived(sum(counted).removed);
	/** What gets in (strong, a removal destructive), then what stays. */
	const parts = $derived(
		[
			count.added && { text: m.refine_review_sum_added({ count: count.added }), tone: 'strong' },
			count.merged && {
				text: m.refine_review_sum_merged({ count: count.merged }),
				tone: 'strong'
			},
			count.changed && {
				text: m.refine_review_sum_changed({ count: count.changed }),
				tone: 'strong'
			},
			// Every removal under the wait's label; kept, it reads muted, as the hint says.
			removals && {
				text: m.refine_review_sum_removed({ count: removals }),
				tone: count.removed ? 'removed' : ''
			},
			count.left && {
				text:
					count.left === 1
						? m.refine_review_sum_left_one()
						: m.refine_review_sum_left({ count: count.left }),
				tone: ''
			},
			count.unchosen && {
				text:
					count.unchosen === 1
						? m.refine_review_sum_unchosen_one()
						: m.refine_review_sum_unchosen({ count: count.unchosen }),
				tone: ''
			}
		].filter((part) => !!part)
	);
	/** The tally only says something when the proposals besides removals are of
	 * more than one kind; known from the start, so a tap never adds or drops its line. */
	const mixed = $derived(
		new Set(counted.filter((p) => p.kind !== 'delete').map((p) => p.kind)).size > 1
	);
	const all = $derived(allTaken(proposals));
	const deletions = $derived(proposals.some((p) => p.kind === 'delete'));
	/** The tally under the count, where it says something. */
	const shown = $derived(tally && mixed ? parts : []);
	/** Something the button would take: neither button touches a deletion. */
	const bulk = $derived(proposals.some((p) => p.kind !== 'delete'));
	/** What "Take all" changed, so "None" can put back exactly that. */
	let undo = new Map<string, Proposal['pick']>();
	/** The picks as the buttons last left them; any other change is the member's hand. */
	let seen = untrack(() => picks(proposals));

	// A choice made by hand after "Take all" stays when "None" is pressed.
	// It watches the picks and writes only the two plain maps, no state.
	$effect(() => {
		noteHand(proposals, undo, seen);
	});

	/** "Take all" was the last bulk action, so "None" answers it. */
	let afterAll = false;

	function toggle() {
		if (!all) {
			undo = takeAll(proposals);
			afterAll = true;
		} else if (afterAll) {
			// Only what "Take all" changed and no hand has chosen on since.
			takeNone(proposals, undo);
			afterAll = false;
		} else {
			// Everything was taken by hand: "None" leaves every safe proposal out.
			for (const p of proposals) {
				if (p.kind === 'add') p.pick = 'off';
				else if (p.kind === 'change' || p.kind === 'related') p.pick = 'old';
			}
		}
		seen = picks(proposals);
	}
</script>

<!-- The count and one button on one row, at every count, so the header
     keeps its shape. Under it the tally when the proposals are of more than
     one kind (else it repeats the count), then, when there are deletions, a line
     of its own saying that neither button touches them. With only deletions
     there is no button, and the hint alone says how to choose. -->
<div class="border-b border-border text-body-sm text-text-muted md:mt-2">
	<div class="flex min-h-11 items-center justify-between gap-x-3 md:min-h-10">
		<span aria-live="polite" class="whitespace-nowrap"
			><b class="font-semibold text-text">{count.taken}</b>
			{m.refine_review_taken_of({ total: count.total })}</span
		>
		{#if bulk}<Button
				variant="text"
				onclick={toggle}
				aria-describedby={deletions ? `${id}-hint` : undefined}
				class="shrink-0"
			>
				{all ? m.refine_review_take_none() : m.refine_review_take_all()}
			</Button>{/if}
	</div>
	<!-- The tally breaks only between its parts. Each part leads with its
	     dot, in the 12px the row pulls left out of the clip, so a line never
	     starts or ends on one. -->
	{#if shown.length || deletions}
		<div aria-live="polite" class="-mt-1.5 pb-2 text-caption">
			{#if shown.length}
				<p data-tally class="overflow-hidden">
					<span class="-ml-3 flex flex-wrap">
						{#each shown as part (part.text)}<span
								class="whitespace-nowrap {part.tone === 'strong'
									? 'font-semibold text-text'
									: part.tone === 'removed'
										? 'font-semibold text-destructive'
										: ''}"
								><span class="inline-block w-3 text-center font-normal text-text-muted">·</span
								>{part.text}</span
							>{/each}
					</span>
				</p>
			{/if}
			{#if deletions}<p id="{id}-hint">{m.refine_review_deletions_hint()}</p>{/if}
		</div>
	{/if}
</div>
