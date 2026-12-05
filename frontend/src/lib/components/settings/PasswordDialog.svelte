<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import { changePassword } from '#lib/api/auth.js';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import { session } from '#lib/auth.svelte.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import SaveButton from '#lib/components/ui/SaveButton.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		newPasswordProblem,
		passwordErrorsFromApi,
		repeatProblem
	} from '#lib/settings/password.js';
	import { focusNext } from '#lib/validation/focus-next.js';
	import { refusedWith } from '#lib/validation/server-errors.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import { Save } from '#lib/ui/save.svelte.js';
	import NewPasswordFields from './NewPasswordFields.svelte';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	// Read once per opening: setting a first password flips it, and the
	// title must not change under the closing dialog.
	let hadPassword = $state(true);

	let current = $state('');
	let next = $state('');
	let repeat = $state('');
	const saving = new Save();

	// An account with no password yet has nothing to confirm - the session
	// itself is the proof, same as the profile write.
	const hasPassword = $derived(!!session.user?.hasPassword);

	const v = new FormValidation({
		current: () =>
			hasPassword && current === ''
				? {
						kind: 'required',
						severity: 'error',
						why: m.settings_password_current_required(),
						how: m.settings_password_current_required_how()
					}
				: null,
		next: () => newPasswordProblem(next),
		repeat: () => repeatProblem(next, repeat)
	});
	const ids = { current: 'current-password', next: 'new-password', repeat: 'new-password-repeat' };

	$effect(() => {
		if (open) {
			hadPassword = !!session.user?.hasPassword;
			v.reset();
			saving.reset();
		}
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!saving.idle) return;
		if (v.submit().length > 0) return;
		try {
			await saving.run(() => changePassword(hasPassword ? current : undefined, next));
			if (session.user) {
				session.user = { ...session.user, hasPassword: true };
			}
			current = '';
			next = '';
			repeat = '';
			open = false;
		} catch (error) {
			if (error instanceof ApiError && error.status === 422) {
				const refused = passwordErrorsFromApi(error.errors, next);
				v.server(refused);
				if (Object.keys(refused).length === 0) {
					toast.error(m.settings_password_error());
				}
			} else if (refusedWith(error, 'rate_limited')) {
				// Wrong current passwords count toward the login's lock, and a
				// lock from either path refuses both: the login's own words.
				toast.error(m.login_throttled());
			} else if (!isSignedOut(error)) {
				// 401 already redirects to the login page (see #lib/api/client).
				toast.error(m.settings_password_error());
			}
		}
	}
</script>

{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium">
		{hadPassword ? m.settings_password_title() : m.settings_password_set_title()}
	</Dialog.Title>
	<Dialog.Description class="sr-only">
		{hadPassword ? m.settings_password_title() : m.settings_password_set_hint()}
	</Dialog.Description>
	<div class="mt-5 space-y-4">
		<!-- Tells a password manager which account the new password belongs to;
			     without it the change is saved as a second, nameless entry. -->
		<input
			type="text"
			name="username"
			autocomplete="username"
			value={session.user?.username ?? ''}
			readonly
			hidden
		/>
		{#if hasPassword}
			<Input
				id="current-password"
				label={m.settings_password_current()}
				type="password"
				autocomplete="current-password"
				bind:value={current}
				oninput={() => v.input('current')}
				problem={v.problem('current')}
			/>
		{:else}
			<p class="text-caption text-text-muted">{m.settings_password_set_hint()}</p>
		{/if}
		<NewPasswordFields
			id="new-password"
			bind:password={next}
			bind:repeat
			form={v}
			userInputs={[session.user?.username ?? '', session.user?.displayName ?? '']}
		/>
	</div>
{/snippet}

{#snippet footer()}
	<!-- The dialog's title already names the password, and a longer label
	     would wrap beside the cancel button on a phone. -->
	<Button variant="cancel" onclick={() => (open = false)}>{m.common_cancel()}</Button>
	<SaveButton type="submit" status={saving.status} />
{/snippet}

<ResponsiveDialog
	bind:open
	onsubmit={submit}
	actions="mt-4 pt-2"
	problems={{ count: v.submitted ? v.open : 0, onnext: () => focusNext(v, ids) }}
	{body}
	{footer}
/>
