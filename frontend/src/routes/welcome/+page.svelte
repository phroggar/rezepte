<script lang="ts">
	import { refusedWith } from '#lib/validation/server-errors.js';
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import {
		getPasswordReset,
		inspectSetupLink,
		redeemSetupLink,
		type InvitedAccount
	} from '#lib/api/auth.js';
	import { ApiError } from '#lib/api/client.js';
	import { getOidc, type OidcInfo } from '#lib/api/oidc.js';
	import AuthScene from '#lib/components/auth/AuthScene.svelte';
	import ProviderButton from '#lib/components/auth/ProviderButton.svelte';
	import { session } from '#lib/auth.svelte.js';
	import NewPasswordFields from '#lib/components/settings/NewPasswordFields.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import PersonMark from '#lib/components/ui/PersonMark.svelte';
	import { userColorLabel } from '#lib/user/color-label.js';
	import { m } from '#lib/paraglide/messages.js';
	import { announceSession } from '#lib/session-broadcast.js';
	import {
		newPasswordProblem,
		passwordErrorsFromApi,
		repeatProblem
	} from '#lib/settings/password.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';

	// Read once on mount and kept only in memory from then on: the address bar
	// is stripped of the fragment immediately (below), whether or not the
	// form is ever finished, so an abandoned tab leaves no live token behind
	// in the address bar or in history. See auth.SetupPath on the service
	// side for why the token was in the fragment at all - it never reaches a
	// server or proxy log or a Referer header.
	// $state rather than a plain variable because the provider button renders
	// it into its form; it still never reaches the address bar again.
	let token = $state('');
	let oidc = $state<OidcInfo | null>(null);
	let resetAvailable = $state(false);
	// The dead link's hint names the reset when there is one, so that page
	// waits for this answer: a hint swapped in late pushed "Back to sign-in"
	// away under a finger already on it.
	let resetKnown: Promise<void> = Promise.resolve();
	// Set when a provider sign-in came back here. The service redirects
	// without the fragment, so the token is gone and the person has to open
	// the link again.
	const oidcReturn = $derived(page.url.searchParams.get('oidc'));
	let username = $state('');
	let displayName = $state('');
	let purpose = $state<'setup' | 'reset'>('setup');
	let color = $state('');
	let inviter = $state<InvitedAccount['inviter']>();
	const reset = $derived(purpose === 'reset');
	let loading = $state(true);
	let invalid = $state(false);
	// A non-404 inspect failure (offline, 503, ...): the token is still good,
	// only the lookup failed, so this offers a retry rather than declaring
	// the link dead.
	let loadError = $state(false);
	// Whether an invite was ever successfully resolved - what the <title>
	// and the heading key off, so neither shows "Welcome, " with nothing
	// after it while loading or on an error.
	const ready = $derived(!loading && !invalid && !loadError);
	// Never "Welcome,  · Rezepte" with nobody's name in it - the tab title
	// falls back to the plain app name until an invite has actually loaded.
	const pageTitle = $derived(
		ready
			? `${reset ? m.welcome_reset_title({ name: displayName }) : m.welcome_title({ name: displayName })} · ${m.app_name()}`
			: m.app_name()
	);

	let password = $state('');
	let repeat = $state('');
	const v = new FormValidation({
		next: () => newPasswordProblem(password),
		repeat: () => repeatProblem(password, repeat)
	});
	let submitting = $state(false);
	let submitError = $state<string | null>(null);

	async function loadInvite() {
		loading = true;
		invalid = false;
		loadError = false;
		try {
			const info = await inspectSetupLink(token);
			username = info.username;
			displayName = info.displayName;
			purpose = info.purpose;
			color = info.color;
			inviter = info.inviter;
		} catch (e) {
			if (refusedWith(e, 'link_expired')) {
				// Unknown, used or expired - one message for all three, so
				// this page learns nothing a prober could not already tell
				// from the response.
				await resetKnown;
				invalid = true;
			} else {
				loadError = true;
			}
		} finally {
			loading = false;
		}
	}

	onMount(async () => {
		token = window.location.hash.slice(1);
		// SvelteKit's entry is kept: with `null` a back onto this page found
		// no entry of its own and left the previous page on screen.
		window.history.replaceState(window.history.state, '', '/welcome' + window.location.search);
		// The button is an extra, so a failed lookup simply leaves it out.
		const info = getOidc().catch(() => null);
		void info.then((i) => (oidc = i));
		resetKnown = getPasswordReset().then(
			(r) => {
				resetAvailable = r.available;
			},
			() => {}
		);
		if (!token) {
			// Coming back from the provider: wait for its name, so the page
			// does not flash "this link no longer works" first.
			if (oidcReturn) {
				await info;
			}
			await resetKnown;
			invalid = true;
			loading = false;
			return;
		}
		void loadInvite();
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		// Busy, the button still takes a press (`aria-busy`).
		if (submitting) {
			return;
		}
		submitError = null;
		if (v.submit().length > 0) return;
		submitting = true;
		try {
			session.user = await redeemSetupLink(token, password);
			announceSession(session.user.id);
			// A full load, so nothing of a previous person on this device survives;
			// it replaces this entry, whose link is spent now.
			window.location.replace('/');
		} catch (e) {
			if (refusedWith(e, 'link_expired')) {
				// Used by another tab, or simply expired, while this one sat open.
				invalid = true;
			} else if (e instanceof ApiError && e.status === 422) {
				const refused = passwordErrorsFromApi(e.errors, password);
				v.server(refused);
				if (Object.keys(refused).length === 0) {
					submitError = m.login_error_generic();
				}
			} else {
				submitError = m.login_error_generic();
			}
		} finally {
			submitting = false;
		}
	}
</script>

<svelte:head><title>{pageTitle}</title></svelte:head>

<!-- Every state shares the login's scene and card; only the form states
     carry the line under the wordmark. -->
<AuthScene
	frame="sheet"
	lead={ready
		? reset
			? m.welcome_reset_lead()
			: oidc?.enabled
				? m.welcome_lead_choose()
				: m.welcome_lead()
		: ''}
>
	{#if !loading}
		{#if !token && oidc?.enabled && (oidcReturn === 'failed' || oidcReturn === 'taken')}
			<!-- Centered below lg, as the page's other states are. -->
			<div role="alert" class="mx-auto w-fit max-w-full lg:mx-0">
				<FieldBubble
					id="welcome-oidc-error"
					arrow="none"
					problem={{
						kind: 'app',
						severity: 'error',
						why:
							oidcReturn === 'taken'
								? m.oidc_taken({ name: oidc.name })
								: m.oidc_failed({ name: oidc.name }),
						how: m.welcome_reopen()
					}}
				/>
			</div>
		{:else if invalid}
			<div class="space-y-2 text-center lg:text-left">
				<h1 class="font-display text-heading font-medium">{m.welcome_invalid()}</h1>
				<p class="text-body text-text-muted">
					{#if resetAvailable}
						<!-- eslint-disable-next-line design/raw-button-look -- an inline link inside a sentence, sized to the sentence -->
						{m.welcome_invalid_hint_reset_before()}<a
							href={resolve('/forgot-password')}
							class="relative font-semibold text-primary underline after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
							>{m.welcome_invalid_hint_reset_link()}</a
						>{m.welcome_invalid_hint_reset_after()}
					{:else}
						{m.welcome_invalid_hint()}
					{/if}
				</p>
			</div>
			<Button variant="text" size="sm" href={resolve('/login')} class="self-center">
				{m.forgot_back()}
			</Button>
		{:else if loadError}
			<p class="text-center text-body text-text-muted lg:text-left">{m.login_error_generic()}</p>
			<Button variant="secondary" onclick={loadInvite}>{m.common_retry()}</Button>
		{:else}
			<h1 class="font-display text-heading font-medium">
				{reset
					? m.welcome_reset_title({ name: displayName })
					: m.welcome_title({ name: displayName })}
			</h1>
			{#if reset}
				<p class="text-body text-text-muted">{m.welcome_reset_text()}</p>
			{:else}
				{#if inviter}
					<!-- Initial and color only: whoever holds the link has no session. -->
					<p class="-mt-2 flex items-center gap-2 text-caption text-text-muted">
						<PersonMark person={{ id: '', ...inviter }} size="xs" />
						{m.welcome_invited_by({ name: inviter.displayName })}
					</p>
				{/if}
				<section
					aria-labelledby="welcome-seen-as"
					class="flex items-center gap-4 rounded-2xl border border-border p-4"
				>
					<PersonMark person={{ id: '', displayName, color }} size="card" />
					<div class="min-w-0">
						<h2 id="welcome-seen-as" class="text-caption text-text-muted">
							{m.welcome_seen_as()}
						</h2>
						<p class="font-display text-card font-medium break-words">{displayName}</p>
						<p class="mt-0.5 text-caption text-text-muted">
							{m.welcome_your_color({ color: userColorLabel(color) })}
						</p>
					</div>
				</section>
			{/if}
			{#if session.user && session.user.username !== username}
				<!-- Another account is signed in on this browser: the link is
				     still usable, but finishing it signs that account out here. -->
				<p role="status" class="text-body text-text-muted">
					{m.welcome_signed_in_as({ name: session.user.displayName, invited: displayName })}
				</p>
			{/if}
			<!-- A reset link only sets a password; the service refuses it in the
			     provider flow anyway. -->
			{#if oidc?.enabled && !reset}
				<ProviderButton intent="setup" name={oidc.name} setup={token} />
				<div class="flex items-center gap-3 text-caption text-text-muted">
					<span class="h-px flex-1 bg-border"></span>
					{m.login_or()}
					<span class="h-px flex-1 bg-border"></span>
				</div>
			{/if}
			<form onsubmit={submit} class="flex flex-col gap-5">
				<!-- Tells a password manager which account this is: without it the
				     new password is saved as a second, nameless entry. -->
				<input
					type="text"
					name="username"
					autocomplete="username"
					value={username}
					readonly
					hidden
				/>
				<NewPasswordFields
					id="welcome-password"
					required
					floating
					bind:password
					bind:repeat
					form={v}
					userInputs={[username, displayName]}
				/>
				{#if submitError}
					<div role="alert">
						<FieldBubble
							id="welcome-error"
							arrow="none"
							problem={{ kind: 'app', severity: 'error', why: submitError, how: '' }}
						/>
					</div>
				{/if}
				<Button type="submit" size="lg" class="w-full" busy={submitting}>
					{reset ? m.welcome_reset_submit() : m.welcome_submit()}
				</Button>
			</form>
		{/if}
	{/if}
</AuthScene>
