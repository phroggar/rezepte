<script lang="ts">
	import { Popover } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import type { AiModelName } from '#lib/api/settings.js';
	import AiModelChip from '#lib/components/scan/AiModelChip.svelte';
	import { narrow } from '#lib/ui/narrow.js';

	// The model on the photo's corner, saying where it runs; a tap says where
	// the photos or the text go and what leaving does. The chip says where the
	// model runs in a word; an icon takes the word's place only where the name
	// would be cut. On a phone the popover spans the content's edges, like the
	// photo and the card.
	let {
		model,
		label,
		room,
		children
	}: {
		model: AiModelName;
		/** What the popover tells, for a screen reader. */
		label: string;
		/** The stage's width: whether the chip's word fits. */
		room: number;
		children: Snippet;
	} = $props();

	let chipWidth = $state(0);
	const icon = $derived(chipWidth > room - 20);
</script>

<Popover.Root>
	<!-- The chip itself is the trigger, its hit area grown to a fingertip. -->
	<Popover.Trigger
		class="absolute top-2.5 left-2.5 z-10 flex max-w-[calc(100%-1.25rem)] min-w-0 rounded-pill shadow-lift before:absolute before:-inset-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
	>
		<span class="sr-only">{label}:</span>
		<AiModelChip name={model.name} local={model.local} {icon} />
	</Popover.Trigger>
	<!-- The chip with its word, unseen: whether the name would be cut. -->
	<span class="invisible absolute top-0 left-0 w-0 overflow-hidden" aria-hidden="true">
		<span class="flex w-max" bind:clientWidth={chipWidth}>
			<AiModelChip name={model.name} local={model.local} />
		</span>
	</span>
	<Popover.Portal>
		<Popover.Content
			side="bottom"
			align="start"
			sideOffset={6}
			collisionPadding={20}
			class="z-50 grid {narrow.current
				? 'w-[calc(100vw-2.5rem)]'
				: 'max-w-[min(20rem,calc(100vw-2rem))]'} gap-2.5 rounded-2xl border border-popover-border bg-popover p-4 shadow-dialog"
		>
			{@render children()}
		</Popover.Content>
	</Popover.Portal>
</Popover.Root>
