<script lang="ts">
	import Cloud from '@lucide/svelte/icons/cloud';
	import House from '@lucide/svelte/icons/house';
	import ImageIcon from '@lucide/svelte/icons/image';
	import ScanText from '@lucide/svelte/icons/scan-text';
	import { RadioGroup } from 'bits-ui';
	import { resolve } from '$app/paths';
	import type { Settings } from '#lib/api/settings.js';
	import { session } from '#lib/auth.svelte.js';
	import ScanStrip from '#lib/components/import/ScanStrip.svelte';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';
	import PrivacyNote from '#lib/components/scan/PrivacyNote.svelte';
	import { importDialog } from '#lib/import.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import {
		availableModes,
		modelFor,
		rememberMode,
		type ScanMode,
		type ScanPage
	} from '#lib/scan/pages.svelte.js';

	// What goes to the AI: the ways as stacked cards, each headed by a strip
	// that shows what the AI gets from the first page (the photo itself, or
	// only its lines of text), then how well it reads and, on a line of its
	// own, the model and whether it runs at home or in the cloud.
	// The privacy line stands under the list. One way alone is stated, not
	// offered, with a line on why photos are not (and, for the owner, where
	// to fix it); the caller shows none of this without any AI.
	let {
		ai,
		mode = $bindable(),
		cover
	}: {
		ai: Settings['ai'];
		mode: ScanMode;
		/** The first page, for the strips. */ cover?: ScanPage;
	} = $props();

	const modes = $derived(availableModes(ai));
	// Only the owner can set up a model (Settings → AI is theirs alone).
	const owner = $derived(session.user?.role === 'superadmin');
	// The radio is named by its title alone; the hint and the model describe it.
	const id = $props.id();
	const copy = {
		photo: { title: m.scan_mode_photo, hint: m.scan_mode_photo_hint, icon: ImageIcon },
		text: { title: m.scan_mode_text, hint: m.scan_mode_text_hint, icon: ScanText }
	};
</script>

{#snippet body(option: ScanMode, chosen: boolean)}
	{@const served = modelFor(ai, option)}
	{@const Icon = copy[option].icon}
	<span class="grid min-w-0 flex-1 justify-items-start">
		<span id="{id}-{option}-title" class="flex items-center gap-2 text-body font-semibold text-text"
			><Icon
				aria-hidden="true"
				class="size-[18px] shrink-0 {chosen ? 'text-primary' : 'text-text-muted'}"
			/>{copy[option].title()}</span
		>
		<span id="{id}-{option}-hint" class="text-caption text-pretty text-text-muted"
			>{copy[option].hint()}</span
		>
		{#if served}
			<!-- The model on a line of its own: a long name wraps the badge
			     under the name, never under the sparkle or the hint. -->
			<span
				id="{id}-{option}-model"
				class="mt-2 grid max-w-full grid-cols-[auto_1fr] items-start gap-x-1.5"
			>
				<AiSparkle class="mt-0.5 size-4" />
				<span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<span class="min-w-0 truncate text-body-sm font-semibold text-text">{served.name}</span>
					<span
						class="inline-flex shrink-0 items-center gap-1 rounded-pill px-2 py-0.5 text-micro font-semibold {served.local
							? 'bg-success-soft text-success-foreground'
							: 'bg-time text-time-foreground'}"
					>
						{#if served.local}
							<House aria-hidden="true" class="size-3" strokeWidth={2.4} />
						{:else}
							<Cloud aria-hidden="true" class="size-3" strokeWidth={2.4} />
						{/if}
						{served.local ? m.scan_model_local() : m.scan_model_cloud()}
					</span>
				</span>
			</span>
		{/if}
	</span>
{/snippet}

<div class="grid gap-2">
	<p id="{id}-label" class="text-caption font-semibold">{m.scan_to_ai()}</p>
	{#if modes.length > 1}
		<RadioGroup.Root
			bind:value={
				() => mode,
				(next) => {
					mode = next as ScanMode;
					rememberMode(mode);
				}
			}
			aria-labelledby="{id}-label"
			class="grid gap-2"
		>
			{#each modes as option (option)}
				{@const chosen = mode === option}
				<RadioGroup.Item
					value={option}
					aria-labelledby="{id}-{option}-title"
					aria-describedby="{id}-{option}-hint {id}-{option}-model"
					class="flex w-full flex-col overflow-hidden rounded-md border text-left transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary {chosen
						? 'border-primary bg-accent shadow-[inset_0_0_0_1px_var(--color-primary)]'
						: 'border-border bg-surface-elevated'}"
				>
					<ScanStrip page={cover} mode={option} />
					<span class="flex w-full items-start gap-3.5 px-4 pt-2 pb-2.5">
						{@render body(option, chosen)}
						<span
							aria-hidden="true"
							class="mt-0.5 size-4 shrink-0 rounded-full {chosen
								? 'border-[5px] border-primary bg-surface'
								: 'border-[1.5px] border-text-muted/70 bg-surface-elevated'}"
						></span>
					</span>
				</RadioGroup.Item>
			{/each}
		</RadioGroup.Root>
		<!-- Under the choice, not inside the chosen row: the line would move
		     between the rows and change their heights. The other way's line is
		     laid out unseen, so a switch changes no height at all. On a phone
		     the sheet's Scan bar repeats it, where it shows without scrolling. -->
		{@const other = modes.find((option) => option !== mode)!}
		<div class="px-4 pt-1 max-md:hidden">
			<PrivacyNote
				{mode}
				model={modelFor(ai, mode)!}
				alternate={{ mode: other, model: modelFor(ai, other)! }}
			/>
		</div>
	{:else}
		<div class="overflow-hidden rounded-md border border-border bg-surface-elevated">
			<ScanStrip page={cover} {mode} />
			<div class="flex items-start gap-3.5 px-4 pt-2 pb-2.5">{@render body(mode, true)}</div>
		</div>
		<div class="px-4 pt-1 max-md:hidden">
			<PrivacyNote {mode} model={modelFor(ai, mode)!} />
		</div>
		<p class="px-4 text-caption text-pretty text-text-muted">
			{m.scan_mode_photo_missing()}
			{#if owner}
				<a
					href={resolve('/settings/ai')}
					onclick={() => (importDialog.open = false)}
					class="font-semibold whitespace-nowrap text-primary underline underline-offset-2"
					>{m.scan_mode_set_up()}</a
				>
			{:else}
				{m.scan_mode_ask_owner()}
			{/if}
		</p>
	{/if}
</div>
