<script lang="ts">
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import type { ComponentProps } from 'svelte';
	import SavedCheck from '#lib/components/icons/SavedCheck.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { SaveState } from '#lib/ui/save.svelte.js';
	import Button from './Button.svelte';

	let {
		status = 'idle',
		label = m.common_save(),
		savingLabel = m.common_saving(),
		class: className = '',
		...rest
	}: Omit<ComponentProps<typeof Button>, 'variant' | 'busy' | 'children'> & {
		/** From the caller's `Save` (`#lib/ui/save.svelte`). */
		status?: SaveState;
		/** The word at rest, when "Save" needs more ("Save 3 photos"). */
		label?: string;
		/** The word while the request runs, when "Saving…" needs more. */
		savingLabel?: string;
	} = $props();

	// The word at rest is held while a save runs and after it: a caller's
	// label that follows what was saved ("Save 3 photos", "Save and send")
	// changes with the answer, and the button would change width under "Saved".
	let held: string | undefined;
	const restLabel = $derived.by(() => {
		if (status === 'idle') held = label;
		return held ?? label;
	});

	const cells = $derived([
		{ key: 'idle', text: restLabel },
		{ key: 'saving', text: savingLabel },
		{ key: 'saved', text: m.common_saved() }
	] as const);
</script>

<!--
	Every Save in the app: primary at rest, a spinner while the request runs,
	and once the server answered, success green with a check that draws
	itself and "Saved", one ring spreading out of it. The fill switches at
	once, with no `transition`: amber tweened into green passes through
	olive, which reads as dirt. The drawing check and the ring are the motion.

	All three labels share one grid cell, the two not showing as invisible
	stand-ins, so the button is always as wide as the widest and no state
	moves it. A stand-in's words are generated content (`data-label`), not
	text: as text they would be part of the button's name ("Save Saving…").
	A press while saving or saved is the caller's to ignore (`Save.idle`);
	the button stays at full strength and keeps its focus.
-->
<Button
	{...rest}
	variant={status === 'saved' ? 'success' : 'primary'}
	class="{status === 'saved' ? 'transition-none! motion-safe:animate-saved-ring' : ''} {className}"
>
	<span class="grid min-w-0 justify-items-center">
		{#each cells as cell (cell.key)}
			{@const shown = cell.key === status}
			<span
				aria-hidden={shown ? undefined : 'true'}
				class="col-start-1 row-start-1 inline-flex max-w-full min-w-0 items-center gap-2 {shown
					? ''
					: 'invisible'}"
			>
				{#if cell.key !== 'idle'}
					<span class="grid size-4 shrink-0 place-items-center">
						{#if shown && cell.key === 'saving'}
							<LoaderCircle
								class="size-4 animate-spin motion-reduce:animate-none"
								aria-hidden="true"
							/>
						{:else if shown}
							<SavedCheck />
						{/if}
					</span>
				{/if}
				{#if shown}
					<span class="min-w-0 truncate">{cell.text}</span>
				{:else}
					<span data-label={cell.text} class="after:content-[attr(data-label)]"></span>
				{/if}
			</span>
		{/each}
	</span>
</Button>
<!-- The label swap is silent to a screen reader; this says it. Outside the
     button, or "Saved" would join the button's own name. -->
<span class="sr-only" role="status">{status === 'saved' ? m.common_saved() : ''}</span>
