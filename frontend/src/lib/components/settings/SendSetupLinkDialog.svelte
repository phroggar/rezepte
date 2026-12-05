<script lang="ts">
	import MailQuestionMark from '@lucide/svelte/icons/mail-question-mark';
	import { Dialog, RadioGroup } from 'bits-ui';
	import { ApiError } from '#lib/api/client.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { accountProblems } from '#lib/settings/account-problems.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';

	// The row action's step before a setup link goes out, shown only while
	// mail is on: by mail to an address, or the link alone to pass on. The
	// same choice as Add account's sign-in mode, so the two read alike.
	let {
		open = $bindable(false),
		displayName,
		email,
		emailVerified,
		onsend,
		onshowonly
	}: {
		open?: boolean;
		displayName: string;
		email: string;
		/** Whether `email` is confirmed; the step says so when it is not. */
		emailVerified: boolean;
		onsend: (address: string) => Promise<void>;
		onshowonly: () => Promise<void>;
	} = $props();

	let mode = $state<'mail' | 'self'>('mail');
	let address = $state('');
	let busy = $state(false);
	let problem = $state<Problem | null>(null);

	$effect(() => {
		if (open) {
			mode = 'mail';
			address = email;
			problem = null;
		}
	});

	async function run(action: () => Promise<void>) {
		if (busy) return;
		busy = true;
		problem = null;
		try {
			await action();
			open = false;
		} catch (e) {
			// The caller toasts everything but a refused address, which
			// belongs under the field it came from.
			const refused =
				e instanceof ApiError && e.status === 422
					? accountProblems(e.errors, { email: address.trim() }).email
					: undefined;
			if (refused) {
				problem = refused;
			} else {
				open = false;
			}
		} finally {
			busy = false;
		}
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		// Over the limit the field already says so.
		if (mode === 'mail' && check(address.trim(), rules.settings.email)) return;
		void run(mode === 'mail' ? () => onsend(address.trim()) : onshowonly);
	}
</script>

{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium">
		{m.setup_link_dialog_title({ name: displayName })}
	</Dialog.Title>
	<Dialog.Description class="mt-2 text-body text-text-muted">
		{m.setup_link_send_hint()}
	</Dialog.Description>
	<div class="mt-5">
		<!-- Add account's sign-in group, with the address inside the mail
		     option while it is picked: a field cannot sit in the radio button
		     itself, so it follows it on the same tint. -->
		<RadioGroup.Root
			bind:value={mode}
			aria-label={m.setup_link_choice_label()}
			class="grid grid-cols-1 overflow-hidden rounded-md border border-border"
		>
			{@render option('mail', m.setup_link_choice_mail())}
			{#if mode === 'mail'}
				<!-- The count notches through to the tint the field sits on. -->
				<div class="bg-accent px-4 pb-4" style:--limit-ring="var(--color-accent)">
					<Input
						id="send-link-email"
						type="email"
						required
						autocomplete="off"
						rule={rules.settings.email}
						label={m.users_field_email()}
						hint={m.setup_link_send_email_hint({ name: displayName })}
						bind:value={address}
						oninput={() => (problem = null)}
						{problem}
					/>
					{#if email && !emailVerified && address.trim() === email}
						<p class="mt-1.5 flex items-center gap-1 text-micro text-text-muted">
							<MailQuestionMark class="size-3.5 shrink-0" aria-hidden="true" />
							{m.setup_link_send_unconfirmed()}
						</p>
					{/if}
				</div>
			{/if}
			{@render option('self', m.setup_link_choice_self())}
		</RadioGroup.Root>
	</div>
{/snippet}

{#snippet footer()}
	<Button variant="cancel" disabled={busy} onclick={() => (open = false)}>
		{m.common_cancel()}
	</Button>
	<Button type="submit" {busy} disabled={mode === 'mail' && !address.trim()}>
		{mode === 'mail' ? m.setup_link_send() : m.setup_link_show()}
	</Button>
{/snippet}

<ResponsiveDialog
	bind:open
	onsubmit={submit}
	actions="mt-6 border-t border-border pt-4"
	{body}
	{footer}
/>

{#snippet option(value: 'mail' | 'self', label: string)}
	<RadioGroup.Item
		{value}
		class="flex items-center gap-2 border-border bg-surface-elevated px-4 py-3 text-left text-body-sm font-semibold transition not-first:border-t data-[state=checked]:bg-accent"
	>
		{#snippet children({ checked })}
			<span
				aria-hidden="true"
				class="size-4 shrink-0 rounded-full border {checked
					? 'border-[5px] border-primary bg-surface'
					: 'border-border bg-surface-elevated'}"
			></span>
			{label}
		{/snippet}
	</RadioGroup.Item>
{/snippet}
