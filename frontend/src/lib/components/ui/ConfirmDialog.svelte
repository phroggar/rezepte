<script lang="ts">
	import { Dialog } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import Button from './Button.svelte';
	import ResponsiveDialog from './ResponsiveDialog.svelte';

	let {
		open = $bindable(false),
		title,
		text,
		confirmLabel,
		cancelLabel = m.common_cancel(),
		destructive = false,
		onconfirm,
		children
	}: {
		open?: boolean;
		title: string;
		text: string;
		confirmLabel: string;
		cancelLabel?: string;
		destructive?: boolean;
		onconfirm: () => void;
		/** Shown under the text: what the confirmation is about, in detail. */
		children?: Snippet;
	} = $props();

	function confirm() {
		open = false;
		onconfirm();
	}
</script>

{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium">{title}</Dialog.Title>
	<Dialog.Description class="mt-2 text-body text-text-muted">{text}</Dialog.Description>
	{@render children?.()}
{/snippet}

{#snippet footer()}
	<Button variant="cancel" onclick={() => (open = false)}>{cancelLabel}</Button>
	<Button variant={destructive ? 'destructive' : 'primary'} onclick={confirm}>
		{confirmLabel}
	</Button>
{/snippet}

<!-- A sheet on the phone, the small centered dialog from `md`. -->
<ResponsiveDialog bind:open actions="mt-6" {body} {footer} />
