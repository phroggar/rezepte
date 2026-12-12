<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { forgotPassword, getPasswordReset } from '#lib/api/auth.js';
	import { ApiError } from '#lib/api/client.js';
	import AuthScene from '#lib/components/auth/AuthScene.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import { cut, MARK } from '#lib/i18n/mark.js';
	import { m } from '#lib/paraglide/messages.js';

	// Filled in from /login's navigation state, never from the URL.
	let login = $state(page.state.login ?? '');
	// Whether mail is on; null until known. Reached by URL with mail off,
	// the page says so instead of offering a form that mails nothing. A
	// failed lookup shows the form: the request still answers the same.
	let available = $state<boolean | null>(null);
	// The name the answer is about; null until the form was sent.
	let sentFor = $state<string | null>(null);
	let submitting = $state(false);
	let error = $state<string | null>(null);

	// The login sits mid-sentence in either language, so the sentence is cut
	// at a marker the catalog never contains, and the name goes in bold.
	const sentText = $derived(cut(m.forgot_sent_text({ login: MARK })));

	onMount(() => {
		getPasswordReset()
			.then((info) => (available = info.available))
			.catch(() => (available = true));
	});

	// The form is gone once it was sent, so focus goes to the answer.
	const focusOnMount = (node: HTMLElement) => node.focus();

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		// Busy, the button still takes a press (`aria-busy`).
		if (submitting) return;
		error = null;
		submitting = true;
		try {
			await forgotPassword(login.trim());
			sentFor = login.trim();
		} catch (e) {
			// A name the server cannot take (too long) is answered like any
			// unknown one: the page never tells which names exist.
			if (e instanceof ApiError && e.status === 422) sentFor = login.trim();
			else error = m.forgot_error();
		} finally {
			submitting = false;
		}
	}
</script>

<svelte:head><title>{m.forgot_title()} · {m.app_name()}</title></svelte:head>

<AuthScene frame="sheet" lead={m.forgot_lead()}>
	{#if available === false}
		<div class="space-y-2">
			<h1 class="font-display text-heading font-medium">{m.forgot_title()}</h1>
			<p class="text-body text-text-muted">{m.forgot_unavailable()}</p>
		</div>
	{:else if available && sentFor === null}
		<form onsubmit={submit} class="flex flex-col gap-5">
			<div class="space-y-2">
				<h1 class="font-display text-heading font-medium">{m.forgot_title()}</h1>
				<p class="text-body text-text-muted">{m.forgot_intro()}</p>
			</div>
			<Input
				id="forgot-login"
				label={m.forgot_login_label()}
				autocomplete="username"
				required
				floating
				bind:value={login}
				oninput={() => (error = null)}
				problem={error ? { kind: 'app', severity: 'error', why: error, how: '' } : null}
			/>
			<Button type="submit" size="lg" class="w-full" disabled={!login.trim()} busy={submitting}>
				{m.forgot_submit()}
			</Button>
		</form>
	{:else if sentFor !== null}
		<div class="space-y-3" role="status">
			<h1
				{@attach focusOnMount}
				tabindex="-1"
				class="font-display text-heading font-medium outline-none"
			>
				{m.forgot_sent_title()}
			</h1>
			<p class="text-body text-text-muted">
				{sentText[0]}<strong class="font-semibold text-text">{sentFor}</strong>{sentText[1]}
			</p>
			<p class="text-caption text-text-muted">{m.forgot_sent_hint()}</p>
		</div>
	{/if}
	{#if available !== null}
		<Button variant="text" size="sm" href={resolve('/login')} class="self-center">
			{m.forgot_back()}
		</Button>
	{/if}
</AuthScene>
