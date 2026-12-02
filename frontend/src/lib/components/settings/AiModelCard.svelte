<script lang="ts">
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { prefersReducedMotion } from 'svelte/motion';
	import { toast } from 'svelte-sonner';
	import { isSignedOut } from '#lib/api/client.js';
	import { clearAiModel, type AiKind, type AiModel } from '#lib/api/ai.js';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import AiModelDialog from './AiModelDialog.svelte';
	import AiTestRow, { type AiTestOutcome } from './AiTestRow.svelte';
	import Letterhead, { type LetterheadLine } from './Letterhead.svelte';
	import SettingsCard from './SettingsCard.svelte';

	let {
		kind,
		current,
		other,
		onchange
	}: {
		kind: AiKind;
		current: AiModel;
		/** The other card's model: while this one is off, what happens depends on it. */
		other: AiModel;
		/** After a save or a removal, so the page reads both back. */
		onchange: () => void;
	} = $props();

	let editOpen = $state(false);
	// Remove asks in place, saying what the instance loses; the stored key
	// cannot be read back.
	let asking = $state(false);
	const id = $props.id();
	let result = $state<AiTestOutcome | null>(null);

	const title = $derived(
		kind === 'text' ? m.settings_ai_text_title() : m.settings_ai_image_title()
	);
	const blank = $derived(!current.baseUrl || !current.model);
	const otherSet = $derived(!!other.baseUrl && !!other.model);
	const offHint = $derived(
		kind === 'image'
			? otherSet
				? m.settings_ai_image_off_hint()
				: m.settings_ai_image_off_hint_alone()
			: otherSet
				? m.settings_ai_text_off_hint_image()
				: m.settings_ai_text_off_hint()
	);
	const lines = $derived<LetterheadLine[]>(
		blank
			? [m.settings_ai_line_model(), m.settings_ai_line_address()].map((key) => ({
					key,
					main: '—'
				}))
			: [
					{
						key: m.settings_ai_line_model(),
						main: current.name || current.model,
						sub: current.name ? current.model : ''
					},
					{
						key: m.settings_ai_line_address(),
						main: current.baseUrl,
						// Where it runs and whether it has a key: what members see as the
						// chip's "local" or "cloud", in the owner's words.
						// Breaks only at the dot.
						sub: [
							current.local ? m.settings_ai_line_local() : m.settings_ai_line_cloud(),
							current.keySet ? m.settings_ai_line_key_set() : m.settings_ai_line_no_key()
						]
							.map((part) => part.replaceAll(' ', '\u00a0'))
							.join(' · '),
						url: true
					}
				]
	);

	function edit() {
		// An answer from before the edit no longer speaks for the model.
		result = null;
		editOpen = true;
	}

	function cancelRemove() {
		asking = false;
		document.getElementById(`${id}-remove`)?.focus();
	}

	async function remove() {
		try {
			await clearAiModel(kind);
			result = null;
			asking = false;
			onchange();
			toast.success(m.settings_ai_removed({ model: title }));
		} catch (error) {
			if (!isSignedOut(error)) toast.error(m.settings_ai_save_error());
		}
	}
</script>

<SettingsCard
	{title}
	intro={kind === 'text' ? m.settings_ai_text_intro() : m.settings_ai_image_intro()}
>
	<Letterhead
		{lines}
		{blank}
		stamp={{
			label: blank ? m.settings_ai_stamp_off() : m.settings_ai_stamp_on(),
			on: !blank
		}}
	/>
	{#if blank}
		<p class="mt-3 text-body-sm text-text-muted">
			{offHint}
		</p>
		<div class="mt-4">
			<Button onclick={edit}>{m.settings_ai_set_up()}</Button>
		</div>
	{:else}
		<!-- As on the mail card: Edit and Remove on one line, the test its
		     own section under a hairline, its answer in it. -->
		<!-- One line down to the narrowest phone, where the bin gives way. -->
		<div class="@container mt-4">
			<div class="flex items-center justify-between gap-3">
				<Button variant="secondary" onclick={edit}>{m.settings_ai_edit()}</Button>
				<Button
					id="{id}-remove"
					variant="destructive-quiet"
					disabled={asking}
					onclick={() => (asking = true)}
				>
					<Trash2 aria-hidden="true" class="size-4 @max-[15rem]:hidden" />
					{m.settings_ai_remove()}
				</Button>
			</div>
			{#if asking}
				<div
					role="group"
					aria-labelledby="{id}-ask"
					tabindex="-1"
					{@attach (el) => {
						// Centered, so a phone's tab bar cannot cover it.
						el.focus({ preventScroll: true });
						el.scrollIntoView({
							block: 'center',
							behavior: prefersReducedMotion.current ? 'auto' : 'smooth'
						});
					}}
					class="mt-3 grid gap-3 rounded-lg bg-destructive-soft px-3.5 py-3 outline-none"
				>
					<p id="{id}-ask" class="text-body-sm text-pretty text-text">
						<b class="font-semibold text-destructive"
							>{m.settings_ai_remove_title({ model: title })}</b
						>
						{m.settings_ai_remove_text()}
						{offHint}
					</p>
					<!-- On a phone the two stack full width, Remove on top. -->
					<div class="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
						<Button variant="ghost" class="max-md:w-full" onclick={cancelRemove}
							>{m.common_cancel()}</Button
						>
						<Button variant="destructive" class="max-md:w-full" onclick={() => void remove()}
							>{m.settings_ai_remove()}</Button
						>
					</div>
				</div>
			{/if}
		</div>
		<div class="mt-5 border-t border-border pt-5">
			<AiTestRow
				{kind}
				config={() => ({ baseUrl: current.baseUrl, model: current.model })}
				name={() => current.name}
				local={current.local}
				bind:result
			/>
		</div>
	{/if}
</SettingsCard>

<AiModelDialog
	bind:open={editOpen}
	{kind}
	{title}
	{current}
	onsaved={() => ((result = null), onchange())}
/>
