<script lang="ts">
	import { Dialog } from 'bits-ui';
	import CopyIcon from '#lib/components/icons/CopyIcon.svelte';
	import CircleCheckIcon from '#lib/components/icons/CircleCheckIcon.svelte';
	import Mail from '@lucide/svelte/icons/mail';
	import { copyText } from '#lib/clipboard.js';
	import { setupLinkUrl, type SetupLinkInfo } from '#lib/api/users.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatDate } from '#lib/recipe/format.js';

	let {
		open = $bindable(false),
		link,
		displayName
	}: {
		open?: boolean;
		link: SetupLinkInfo | null;
		displayName: string;
	} = $props();

	// mailedTo names the address on a failed send too; mailError tells them apart.
	const sent = $derived(!!link?.mailedTo && !link.mailError);

	const url = $derived(link ? setupLinkUrl(link) : '');
	// The people row's formatter, so the date reads the same in both places.
	const expiry = $derived(link ? formatDate(link.expiresAt) : '');

	async function copy() {
		if (await copyText(url, m.setup_link_copied())) copyIcon?.play();
	}

	let copyIcon = $state<CopyIcon>();
</script>

<!-- Follows TokenRevealDialog's shape: a title, a hint, a read-only value
     block with its own copy button. Unlike that dialog the link is not shown
     once only - it stays valid until used, revoked or replaced - so this
     stays dismissible (Escape, outside click), where the token reveal is not. -->
{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium">
		{m.setup_link_dialog_title({ name: displayName })}
	</Dialog.Title>
	<!-- Mailed, the link below is only the fallback, so the success block
	     takes the hint's place and names the expiry itself. -->
	{#if sent}
		<div
			role="status"
			class="mt-4 flex items-start gap-3 rounded-lg bg-success-soft px-4 py-3.5 text-success-foreground"
		>
			<CircleCheckIcon class="mt-0.5 size-5 shrink-0" />
			<div class="min-w-0">
				<Dialog.Description class="text-body font-semibold break-words">
					{m.setup_link_sent({ address: link?.mailedTo ?? '' })}
				</Dialog.Description>
				<p class="text-caption">{m.setup_link_sent_detail({ date: expiry })}</p>
			</div>
		</div>
		<p class="mt-4 text-caption text-text-muted">{m.setup_link_sent_fallback()}</p>
	{:else if link?.mailError}
		<!-- The failure block says to pass the link on; the hint would say it twice. -->
		<div
			role="alert"
			class="mt-4 flex items-start gap-3 rounded-lg bg-destructive-soft px-4 py-3.5 text-destructive"
		>
			<Mail aria-hidden="true" class="mt-0.5 size-5 shrink-0" />
			<div class="min-w-0">
				<Dialog.Description class="text-body font-semibold break-words">
					{m.setup_link_send_failed({ address: link.mailedTo ?? '' })}
				</Dialog.Description>
				<p class="text-caption">{m.setup_link_send_failed_detail()}</p>
			</div>
		</div>
	{:else}
		<Dialog.Description class="mt-2 text-body text-text-muted">
			{m.setup_link_dialog_hint()}
		</Dialog.Description>
	{/if}
	<div
		class="{sent
			? 'mt-2'
			: 'mt-5'} flex flex-wrap items-start gap-2 rounded-md bg-surface-elevated p-3"
	>
		<!-- A textarea, not a single-line input: the URL is longer than the
		     dialog is wide, and wrapping it beats a field that scrolls its
		     content out of view - the same reason TokenRevealDialog's token
		     sits in a wrapped <code> block. readonly rather than disabled, so
		     it still gets an accessible name and can be selected by hand.
		     Where the row cannot hold both (200% text on a phone), the copy
		     button goes under the link instead of squeezing it to nothing and
		     breaking its own label. -->
		<textarea
			readonly
			rows="4"
			value={url}
			aria-label={m.setup_link_dialog_title({ name: displayName })}
			class="[field-sizing:content] min-w-0 flex-1 basis-32 resize-none bg-transparent font-mono text-body-sm break-all outline-none"
			onclick={(event) => event.currentTarget.select()}></textarea>
		<Button variant="secondary" class="shrink-0 whitespace-nowrap" onclick={() => void copy()}>
			<CopyIcon bind:this={copyIcon} class="size-4" />
			{m.tokens_reveal_copy()}
		</Button>
	</div>
	{#if !sent}
		<p class="mt-3 text-caption text-text-muted">
			{m.setup_link_dialog_expiry({ date: expiry })}
		</p>
	{/if}
{/snippet}

<ResponsiveDialog bind:open bodyClass="pb-8" {body} />
