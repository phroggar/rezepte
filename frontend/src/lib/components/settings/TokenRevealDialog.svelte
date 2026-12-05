<script lang="ts">
	import DialogActions from '#lib/components/ui/DialogActions.svelte';
	import { Dialog } from 'bits-ui';
	import CopyIcon from '#lib/components/icons/CopyIcon.svelte';
	import { copyText } from '#lib/clipboard.js';
	import type { TokenScope } from '#lib/api/tokens.js';
	import BaseDialog from '#lib/components/ui/BaseDialog.svelte';
	import SegmentedControl from '#lib/components/ui/SegmentedControl.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { claudeCodeSnippet, jsonSnippet, mcpUrl, offersMcp } from '#lib/settings/mcp.js';

	let {
		open = $bindable(false),
		token,
		scopes = []
	}: { open?: boolean; token: string; scopes?: TokenScope[] } = $props();

	let tab = $state<'claude' | 'json'>('claude');

	// Read off the browser for the same reason ApiReferenceCard does: the
	// instance is wherever the reverse proxy in front of it put it.
	const url = $derived(typeof window === 'undefined' ? '/mcp' : mcpUrl(window.location.origin));
	const claudeSnippet = $derived(claudeCodeSnippet(url, token));
	const jsonSnippetText = $derived(jsonSnippet(url, token));

	async function copy() {
		if (await copyText(token, m.tokens_reveal_copied())) tokenIcon?.play();
	}

	async function copySnippet(value: string, icon: CopyIcon | undefined) {
		if (await copyText(value, m.tokens_mcp_copied())) icon?.play();
	}

	let tokenIcon = $state<CopyIcon>();
	let snippetIcon = $state<CopyIcon>();
</script>

<!-- dismissible={false}: the secret is shown once, so only the explicit
	 button may close this. -->
<BaseDialog bind:open dismissible={false}>
	<Dialog.Title class="font-display text-heading font-medium">
		{m.tokens_reveal_title()}
	</Dialog.Title>
	<Dialog.Description class="mt-2 text-body text-text-muted">
		{m.tokens_reveal_warning()}
	</Dialog.Description>
	<div class="mt-5 flex items-center gap-2 rounded-md bg-surface-elevated p-3">
		<code class="min-w-0 flex-1 font-mono text-body-sm break-all">{token}</code>
		<Button variant="secondary" onclick={() => void copy()}>
			<CopyIcon bind:this={tokenIcon} class="size-4" />
			{m.tokens_reveal_copy()}
		</Button>
	</div>

	{#if offersMcp(scopes)}
		<section class="mt-6" aria-labelledby="token-mcp">
			<h3 id="token-mcp" class="text-body-sm font-semibold">{m.tokens_mcp_title()}</h3>
			<p class="mt-1 text-caption text-text-muted">{m.tokens_mcp_intro()}</p>
			<div class="mt-3">
				<SegmentedControl
					bind:value={tab}
					label={m.tokens_mcp_title()}
					size="sm"
					fill
					options={[
						{ value: 'claude', label: m.tokens_mcp_tab_claude() },
						{ value: 'json', label: m.tokens_mcp_tab_json() }
					]}
				/>
				<div class="mt-2 flex items-start gap-2 rounded-md bg-surface-elevated p-3">
					<pre
						class="min-w-0 flex-1 overflow-x-auto font-mono text-caption break-all whitespace-pre-wrap">{tab ===
						'claude'
							? claudeSnippet
							: jsonSnippetText}</pre>
					<Button
						variant="secondary"
						onclick={() =>
							void copySnippet(tab === 'claude' ? claudeSnippet : jsonSnippetText, snippetIcon)}
					>
						<CopyIcon bind:this={snippetIcon} class="size-4" />
						{m.tokens_reveal_copy()}
					</Button>
				</div>
			</div>
		</section>
	{/if}

	<DialogActions class="mt-6">
		<Button onclick={() => (open = false)}>{m.tokens_reveal_done()}</Button>
	</DialogActions>
</BaseDialog>
