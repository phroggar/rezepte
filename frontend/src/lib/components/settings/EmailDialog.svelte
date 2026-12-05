<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import type { MailWindow } from '#lib/api/auth.js';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import SaveButton from '#lib/components/ui/SaveButton.svelte';
	import Details from '#lib/components/ui/Details.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import MailNotice from '#lib/components/settings/MailNotice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { accountProblems } from '#lib/settings/account-problems.js';
	import { emailUses, mailNotice, mailWentOut } from '#lib/user/mail-notice.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { Save } from '#lib/ui/save.svelte.js';

	let {
		open = $bindable(false),
		email,
		sentAt,
		name,
		mailOn,
		save,
		onerror
	}: {
		open?: boolean;
		/** The address on the account; empty when none. */
		email: string;
		/** When the account's confirmation went out, if one did: tells a new send apart. */
		sentAt?: string;
		/** The person's first name on someone else's account; absent on one's own. */
		name?: string;
		/** Whether Rezepte sends mail, as the page read it; null until known, so no note says the wrong thing. */
		mailOn: boolean | null;
		/** Stores the trimmed address and answers the saved account. */
		save: (email: string) => Promise<{ emailConfirmation?: MailWindow }>;
		/** Toasts a failure the field does not show; by default "could not be saved". */
		onerror?: (error: unknown) => void;
	} = $props();

	const uid = $props.id();

	let address = $state('');
	let problem = $state<Problem | null>(null);
	const saving = new Save();

	const typed = $derived(address.trim());
	const changed = $derived(typed !== email);
	const notice = $derived(mailOn === null ? null : mailNotice(email, address, mailOn));

	// A fresh form every time the dialog opens. Only `open` is tracked, so a
	// session refresh while typing does not wipe the field.
	$effect(() => {
		if (open) {
			untrack(() => {
				address = email;
				problem = null;
				saving.reset();
			});
		}
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!saving.idle) return;
		if (!changed) {
			open = false;
			return;
		}
		// Over the limit the field already says so.
		if (check(typed, rules.settings.email)) return;
		problem = null;
		try {
			// Read before saving: the caller updates the account, and with it
			// this prop, before the save resolves.
			const before = sentAt;
			let sent = false;
			// An empty address clears it.
			await saving.run(async () => {
				sent = mailWentOut(before, (await save(typed)).emailConfirmation);
			});
			// The button says it was saved; only a mail that went out needs
			// saying, with the address it went to.
			if (sent) toast.success(m.profile_email_saved_sent({ address: typed }));
			open = false;
		} catch (failure) {
			const refused =
				failure instanceof ApiError && failure.status === 422
					? accountProblems(failure.errors, { email: typed }).email
					: undefined;
			if (refused) {
				problem = refused;
			} else if (onerror) {
				onerror(failure);
			} else if (!isSignedOut(failure)) {
				// 401 already redirects to the login page (see #lib/api/client).
				toast.error(m.settings_profile_error());
			}
		}
	}
</script>

{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium"
		>{m.profile_email_title()}</Dialog.Title
	>
	<Dialog.Description class="mt-2 text-body text-text-muted">
		{m.settings_profile_email_hint()}
	</Dialog.Description>
	<Details class="mt-1" summary={m.email_details()} items={emailUses()} />
	<div class="mt-5 space-y-4">
		<div class="space-y-1.5">
			<Input
				id="{uid}-email"
				label={m.settings_profile_email_label()}
				type="email"
				autocomplete="email"
				rule={rules.settings.email}
				bind:value={address}
				oninput={() => (problem = null)}
				{problem}
			/>
		</div>
		{#if notice === 'send'}
			<MailNotice
				id="{uid}-notice"
				text={name
					? m.email_notice_save({ address: '\0', name })
					: m.email_notice_save_own({ address: '\0' })}
				address={typed}
			/>
		{:else if notice === 'mail-off'}
			<MailNotice id="{uid}-notice" text={m.email_notice_mail_off()} />
		{/if}
	</div>
{/snippet}

{#snippet footer()}
	<Button variant="cancel" onclick={() => (open = false)}>{m.common_cancel()}</Button>
	<SaveButton
		type="submit"
		status={saving.status}
		label={notice === 'send' ? m.email_save_and_send() : m.common_save()}
		aria-describedby={notice ? `${uid}-notice` : undefined}
	/>
{/snippet}

<ResponsiveDialog bind:open onsubmit={submit} actions="mt-4 pt-2" {body} {footer} />
