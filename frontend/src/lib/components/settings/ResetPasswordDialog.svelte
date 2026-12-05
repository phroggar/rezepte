<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import { updateUser, type PersonEntry } from '#lib/api/users.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		newPasswordProblem,
		passwordErrorsFromApi,
		repeatProblem
	} from '#lib/settings/password.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import NewPasswordFields from './NewPasswordFields.svelte';

	// Takes a nullable user and stays mounted: wrapping the dialog in an
	// `{#if user}` tore it down the moment the page dropped its target, so the
	// close transition never played. The page keeps the target until the next
	// open, which also keeps the title in place while the dialog animates out.
	let {
		open = $bindable(false),
		user,
		onreset
	}: {
		open?: boolean;
		user: PersonEntry | null;
		/** The password is stored; the caller shows that the account has one. */
		onreset: (user: PersonEntry) => void;
	} = $props();

	let password = $state('');
	// Typed twice, like the own password change: the admin passes this one on
	// to someone else, and a typo nobody saw would lock that person out.
	let repeat = $state('');
	let saving = $state(false);

	const v = new FormValidation({
		next: () => newPasswordProblem(password),
		repeat: () => repeatProblem(password, repeat)
	});

	// Fresh fields every time the dialog opens.
	$effect(() => {
		if (open) {
			password = '';
			repeat = '';
			v.reset();
		}
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (saving) return;
		if (!user) {
			return;
		}
		if (v.submit().length > 0) return;
		saving = true;
		try {
			await updateUser(user.id, { password });
			onreset(user);
			toast.success(m.users_password_reset());
			open = false;
		} catch (failure) {
			if (failure instanceof ApiError && failure.status === 422) {
				const refused = passwordErrorsFromApi(failure.errors, password);
				v.server(refused);
				if (!refused.next) toast.error(m.users_update_error());
			} else if (!isSignedOut(failure)) {
				// 401 already redirects to the login page (see #lib/api/client).
				toast.error(m.users_update_error());
			}
		} finally {
			saving = false;
		}
	}
</script>

{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium">
		{m.users_reset_title({ username: user?.username ?? '' })}
	</Dialog.Title>
	<Dialog.Description class="mt-2 text-body text-text-muted">
		{m.users_reset_description()}
	</Dialog.Description>
	<div class="mt-5 space-y-4">
		<NewPasswordFields
			id="reset-password"
			bind:password
			bind:repeat
			form={v}
			userInputs={[user?.username ?? '', user?.displayName ?? '']}
		/>
	</div>
{/snippet}

{#snippet footer()}
	<Button variant="cancel" onclick={() => (open = false)}>{m.common_cancel()}</Button>
	<Button type="submit" busy={saving}>{m.users_reset_submit()}</Button>
{/snippet}

<ResponsiveDialog bind:open onsubmit={submit} actions="mt-4 pt-2" {body} {footer} />
