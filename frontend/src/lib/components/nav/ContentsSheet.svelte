<script lang="ts">
	import { Dialog } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import ErrorDot from '#lib/components/ui/ErrorDot.svelte';
	import BottomSheet from '#lib/components/ui/BottomSheet.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { byGroup, type ContentsAction, type ContentsEntry } from './contents';
	import GroupHeading from './GroupHeading.svelte';

	let {
		open = $bindable(false),
		entries,
		current,
		actions = [],
		lead,
		onselect
	}: {
		open?: boolean;
		entries: ContentsEntry[];
		/** Id of the entry to mark as the current one. */
		current: string;
		/** Rows that are not entries (sign out), under a rule at the foot. */
		actions?: ContentsAction[];
		/** Above the entries under a rule: the editor's applied refine. */
		lead?: Snippet;
		/** Called for an entry without an `href`, after the sheet has closed. */
		onselect?: (id: string) => void;
	} = $props();

	function pick(entry: ContentsEntry) {
		open = false;
		if (entry.href === undefined) {
			onselect?.(entry.id);
		}
	}

	const row =
		'flex min-h-12 w-full items-baseline gap-2 rounded-md px-3 py-3 text-left transition focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary';
</script>

<!--
	The contents page of a cookbook, as a bottom sheet: every entry on its own
	line, its name in the display serif, a dotted leader, and on the right
	what a book would print as the page number - here a count, a title or a
	setting. The one element of the phone's navigation allowed to be
	memorable; the running head that opens it stays quiet. Entries that carry
	a `group` are set in parts, each under a `GroupHeading`.
-->
<BottomSheet bind:open closeLabel={m.nav_contents_close()}>
	<Dialog.Title class="px-5 pb-2 font-display text-heading-lg font-medium italic">
		{m.nav_contents_title()}
	</Dialog.Title>
	<div data-sheet-body class="min-h-0 flex-1 overflow-y-auto px-2 pb-8">
		{#if lead}
			<div class="px-3 pt-1 pb-3">{@render lead()}</div>
			<div class="mx-3 mb-2 h-px bg-border" aria-hidden="true"></div>
		{/if}
		{#each byGroup(entries) as run, i (run.label ?? i)}
			{#if run.label}
				<GroupHeading label={run.label} first={i === 0} class="px-3" />
			{/if}
			<ol aria-label={run.label}>
				{#each run.entries as entry (entry.id)}
					{@const isCurrent = entry.id === current}
					<li>
						{#snippet content()}
							{#if entry.icon}
								{@const Icon = entry.icon}
								<Icon
									class="mr-1 size-5 shrink-0 self-center {isCurrent
										? 'text-accent-foreground'
										: 'text-text-muted'}"
									aria-hidden="true"
								/>
							{/if}
							<span
								class="shrink-0 font-display text-body-lg {isCurrent
									? 'font-semibold text-accent-foreground'
									: 'font-medium text-text'}"
							>
								{entry.label}
							</span>
							{#if entry.error}
								<ErrorDot class="self-center" />
							{/if}
							{#if entry.summary !== undefined}
								<span
									aria-hidden="true"
									class="min-w-6 flex-1 border-b-2 border-dotted {isCurrent
										? 'border-accent-foreground/40'
										: 'border-handle'}"
								></span>
								<span
									class="max-w-[60%] min-w-0 truncate text-body-sm tabular-nums {entry.placeholder
										? 'text-text-muted italic'
										: isCurrent
											? 'font-semibold text-accent-foreground'
											: 'text-text-muted'}"
								>
									{entry.summary}
								</span>
							{/if}
						{/snippet}
						{#if entry.href !== undefined}
							<!-- `href` is a `ResolvedPathname`: the caller resolved it. -->
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a
								href={entry.href}
								aria-current={isCurrent ? 'page' : undefined}
								onclick={() => pick(entry)}
								class="{row} {isCurrent ? 'bg-accent' : 'hover:bg-surface'}"
							>
								{@render content()}
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{:else}
							<button
								type="button"
								aria-current={isCurrent ? 'true' : undefined}
								onclick={() => pick(entry)}
								class="{row} {isCurrent ? 'bg-accent' : 'hover:bg-surface'}"
							>
								{@render content()}
							</button>
						{/if}
					</li>
				{/each}
			</ol>
		{/each}
		{#if actions.length > 0}
			<div class="mx-3 my-2 h-px bg-border" aria-hidden="true"></div>
			{#each actions as action (action.id)}
				<button
					type="button"
					onclick={() => {
						open = false;
						action.onselect();
					}}
					class="{row} hover:bg-surface {action.tone === 'destructive'
						? 'text-destructive'
						: 'text-text'} text-body"
				>
					{#if action.icon}
						{@const Icon = action.icon}
						<Icon class="mr-1 size-5 shrink-0 self-center" aria-hidden="true" />
					{/if}
					{action.label}
				</button>
			{/each}
		{/if}
	</div>
</BottomSheet>
