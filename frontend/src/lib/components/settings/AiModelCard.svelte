<script lang="ts">
	import Link2 from '@lucide/svelte/icons/link-2';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { toast } from 'svelte-sonner';
	import { isSignedOut } from '#lib/api/client.js';
	import {
		clearAiModel,
		sameConnection,
		type AiKind,
		type AiModel,
		type AiSettings
	} from '#lib/api/ai.js';
	import AiModelChip from '#lib/components/scan/AiModelChip.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { REASONS } from '#lib/scan/reasons.js';
	import { relativeTime } from '#lib/shopping/relative.js';
	import AiModelDialog from './AiModelDialog.svelte';
	import AiTestRow, { type AiTestOutcome } from './AiTestRow.svelte';
	import Letterhead, { type LetterheadLine } from './Letterhead.svelte';
	import SettingsCard from './SettingsCard.svelte';

	let {
		kind,
		current,
		other,
		textFrom,
		onchange
	}: {
		kind: AiKind;
		current: AiModel;
		/** The other card's model: while this one is off, what happens depends on it. */
		other: AiModel;
		/** The model text mode goes to, as the service decides it. */
		textFrom: AiSettings['textFrom'];
		/** After a save or a removal, so the page reads both back. */
		onchange: () => void;
	} = $props();

	let editOpen = $state(false);
	// Remove asks first, saying what the instance loses; the stored key
	// cannot be read back.
	let asking = $state(false);
	let result = $state<AiTestOutcome | null>(null);

	const title = $derived(
		kind === 'text' ? m.settings_ai_text_title() : m.settings_ai_image_title()
	);
	const blank = $derived(!current.set);
	const otherSet = $derived(other.set);
	// Without a text model the image model reads the text too: the card says
	// so, as members see it, rather than looking switched off.
	const inherits = $derived(kind === 'text' && textFrom === 'image');
	// A text model that is the image model over again adds nothing.
	const same = $derived(kind === 'text' && !blank && sameConnection(current, other));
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
						main: current.displayName,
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
							current.keySet ? m.settings_ai_line_key_set() : m.settings_ai_line_no_key(),
							current.scansAtOnce === 1
								? m.settings_ai_line_scans_one()
								: m.settings_ai_line_scans({ count: current.scansAtOnce })
						]
							.map((part) => part.replaceAll(' ', '\u00a0'))
							.join(' · '),
						url: true
					}
				]
	);

	const failure = $derived.by(() => {
		const f = current.lastFailure;
		if (!f) return '';
		const args = { when: relativeTime(f.at), reason: REASONS[f.reason]?.words?.() ?? '' };
		return f.status
			? m.settings_ai_last_failure_status({ ...args, status: f.status })
			: m.settings_ai_last_failure(args);
	});

	function edit() {
		// An answer from before the edit no longer speaks for the model.
		result = null;
		editOpen = true;
	}

	async function remove() {
		try {
			await clearAiModel(kind);
			result = null;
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
	{#if inherits}
		<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
			<p class="text-body font-semibold">{m.settings_ai_text_inherits()}</p>
			<AiModelChip name={other.displayName} local={other.local} />
		</div>
	{:else}
		<Letterhead
			{lines}
			{blank}
			stamp={{
				label: blank ? m.settings_ai_stamp_off() : m.settings_ai_stamp_on(),
				on: !blank
			}}
		/>
	{/if}
	<!-- One rule for every action on the page: at the end of its row, the
	     main one last; on a phone the width of the card, stacked, the main
	     one on top. -->
	{#if inherits}
		<div class="mt-3 flex flex-col gap-3 md:flex-row md:items-center md:gap-4">
			<p class="min-w-0 flex-1 text-body-sm text-text-muted">
				{m.settings_ai_text_inherits_hint()}
			</p>
			<Button variant="secondary" class="max-md:w-full md:shrink-0" onclick={edit}
				>{m.settings_ai_set_up()}</Button
			>
		</div>
	{:else if blank}
		<div class="mt-4 flex flex-col gap-3 md:flex-row md:items-center md:gap-4">
			<!-- An empty text card says a text model alone is a whole setup. -->
			<p class="min-w-0 flex-1 text-body-sm text-text-muted">
				{kind === 'text' ? m.settings_ai_text_alone_hint() : offHint}
			</p>
			<Button class="max-md:w-full md:shrink-0" onclick={edit}>{m.settings_ai_set_up()}</Button>
		</div>
	{:else}
		<!-- The one refused field that changes an answer: a refine without its
		     schema reads worse. The others pass unseen. -->
		{#if current.refused.includes('response_format')}
			<p class="mt-4 text-body-sm text-text-muted">{m.settings_ai_no_schema()}</p>
		{/if}
		<!-- The last task that failed on it, in the words its member saw, so
		     the owner learns of a failing model without asking around. -->
		{#if failure}
			<p class="mt-4 text-body-sm text-text-muted">{failure}</p>
		{/if}
		<!-- The way out is a text action on its own line of explanation, so it
		     never stacks as a second pill over the red Remove. -->
		{#if same}
			<p class="mt-4 flex min-w-0 items-start gap-2 text-body-sm text-text-muted">
				<Link2 aria-hidden="true" class="mt-0.5 size-4 shrink-0" />
				<span
					>{m.settings_ai_same()}
					<Button variant="text" size="md" onclick={() => void remove()}
						>{m.settings_ai_same_drop()}</Button
					></span
				>
			</p>
		{/if}
		<div class="mt-4">
			<div class="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
				<Button variant="destructive-quiet" class="max-md:w-full" onclick={() => (asking = true)}>
					<Trash2 aria-hidden="true" class="size-4" />
					{m.settings_ai_remove()}
				</Button>
				<Button variant="secondary" class="max-md:w-full" onclick={edit}
					>{m.settings_ai_edit()}</Button
				>
			</div>
		</div>
	{/if}
	<!-- Inherited, the text card tests the image model the way text mode
	     uses it: the joke, sent with the image model's stored key. -->
	{#if !blank || inherits}
		{@const model = inherits ? other : current}
		<div class="mt-5 border-t border-border pt-5">
			<AiTestRow
				{kind}
				config={() => ({
					baseUrl: model.baseUrl,
					model: model.model,
					keyFrom: inherits ? 'image' : undefined
				})}
				name={() => model.displayName}
				local={model.local}
				bind:result
			/>
		</div>
	{/if}
</SettingsCard>

<ConfirmDialog
	bind:open={asking}
	title={m.settings_ai_remove_title({ model: title })}
	text="{m.settings_ai_remove_text()} {offHint}"
	confirmLabel={m.settings_ai_remove()}
	destructive
	onconfirm={() => void remove()}
/>

<AiModelDialog
	bind:open={editOpen}
	{kind}
	{title}
	{current}
	{other}
	onsaved={() => ((result = null), onchange())}
/>
