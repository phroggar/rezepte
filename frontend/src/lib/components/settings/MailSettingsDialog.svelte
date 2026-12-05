<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import {
		saveMailSettings,
		type MailConfigInput,
		type MailSecurity,
		type MailSettings
	} from '#lib/api/mail.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import SaveButton from '#lib/components/ui/SaveButton.svelte';
	import { Save } from '#lib/ui/save.svelte.js';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import SegmentedControl from '#lib/components/ui/SegmentedControl.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		fromProblem,
		hostProblem,
		mailFieldProblems,
		mailProblem,
		portProblem
	} from '#lib/settings/mail-problem.js';
	import { focusNext } from '#lib/validation/focus-next.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import type { Problem } from '#lib/validation/rule.js';
	import TestMailRow, { type TestMailResult } from './TestMailRow.svelte';

	let {
		open = $bindable(false),
		current,
		onsaved
	}: { open?: boolean; current: MailSettings; onsaved: (next: MailSettings) => void } = $props();

	let from = $state('');
	let fromName = $state('Rezepte');
	let username = $state('');
	let password = $state('');
	let host = $state('');
	let port = $state('587');
	let security = $state<MailSecurity>('starttls');
	let result = $state<TestMailResult | null>(null);
	const saving = new Save();
	// A password the server asked for: only a save can tell.
	const v = new FormValidation({
		from: () => fromProblem(from),
		password: (): Problem | null => null,
		host: () => hostProblem(host),
		port: () => portProblem(port)
	});
	// The port's bubble points at the port: its left, measured, in the row.
	let rowWidth = $state(0);
	let portWidth = $state(0);
	const ids = {
		from: 'mail-from',
		password: 'mail-password',
		host: 'mail-host',
		port: 'mail-port'
	};

	const securityOptions = $derived<{ value: MailSecurity; label: string }[]>([
		{ value: 'starttls', label: 'STARTTLS' },
		{ value: 'tls', label: 'TLS' },
		{ value: 'none', label: m.settings_mail_security_none() }
	]);

	// Refilled from what is stored every time the dialog opens, so a canceled
	// edit never lingers into the next one.
	$effect(() => {
		if (!open) return;
		from = current.from;
		fromName = current.fromName;
		username = current.username;
		password = '';
		host = current.host;
		port = String(current.port);
		security = current.security;
		result = null;
		v.reset();
		saving.reset();
	});

	function input(): MailConfigInput {
		return {
			host: host.trim(),
			port: Number(port),
			security,
			username: username.trim(),
			from: from.trim(),
			fromName: fromName.trim(),
			// Untouched means "keep": the field is never filled with the stored password.
			...(password || !current.passwordSet ? { password } : {})
		};
	}

	// A test needs a port it can dial; a wrong one says so on its field.
	function testConfig(): MailConfigInput | null {
		if (portProblem(port)) {
			v.blur('port');
			return null;
		}
		return input();
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (!saving.idle || v.submit().length > 0) return;
		try {
			// Handed over after the pause: the refill on `current` would reset the button.
			let next: MailSettings | undefined;
			await saving.run(async () => (next = await saveMailSettings(input())));
			if (next) onsaved(next);
			open = false;
		} catch (error) {
			if (isSignedOut(error)) return;
			// A refused setting goes on its field; one that names no field (the
			// security, or none) where the test result goes, under the test row.
			const refused = mailFieldProblems(error, { from, host, port });
			if (Object.keys(refused).length > 0) {
				v.server(refused);
			} else if (error instanceof ApiError && error.status === 422) {
				result = { ok: false, message: mailProblem(error, m.settings_mail_save_error()) };
			} else {
				toast.error(m.settings_mail_save_error());
			}
		}
	}
</script>

{#snippet section(title: string)}
	<!-- The add-account dialog's heading: italic display face in primary,
	     run out to the column's edge by a dotted leader. -->
	<div class="flex items-baseline gap-3">
		<h3 class="font-display text-body-lg font-medium text-primary italic">{title}</h3>
		<span aria-hidden="true" class="min-w-6 flex-1 border-b-2 border-dotted border-border"></span>
	</div>
{/snippet}

<!-- Sender and sign-in on the left, the server on the right; on a phone the
     three sections stack in that order. -->
{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium"
		>{m.settings_mail_dialog_title()}</Dialog.Title
	>
	<Dialog.Description class="mt-2 text-body text-text-muted">
		{m.settings_mail_dialog_hint()}
	</Dialog.Description>
	<div class="mt-5 space-y-4">
		<div class="grid gap-x-6 gap-y-8 md:grid-cols-2">
			<div class="space-y-4">
				{@render section(m.settings_mail_section_sender())}
				<Input
					id="mail-from"
					type="email"
					label={m.settings_mail_field_from()}
					autocomplete="off"
					required
					bind:value={from}
					oninput={() => v.input('from')}
					onblur={() => v.blur('from')}
					problem={v.problem('from')}
				/>
				<Input
					id="mail-from-name"
					label={m.settings_mail_field_from_name()}
					autocomplete="off"
					hint={from.trim()
						? m.settings_mail_field_from_name_preview({
								name: fromName.trim() || 'Rezepte',
								address: from.trim()
							})
						: undefined}
					bind:value={fromName}
				/>
				<div class="pt-4">{@render section(m.settings_mail_section_signin())}</div>
				<Input
					id="mail-username"
					label={m.settings_mail_field_username()}
					autocomplete="off"
					bind:value={username}
				/>
				<Input
					id="mail-password"
					type="password"
					label={m.settings_mail_field_password()}
					autocomplete="new-password"
					placeholder={current.passwordSet ? m.settings_mail_field_password_set() : undefined}
					hint={current.passwordSet ? m.settings_mail_field_password_keep() : undefined}
					bind:value={password}
					oninput={() => v.input('password')}
					problem={v.problem('password')}
				/>
			</div>
			<div class="space-y-4">
				{@render section(m.settings_mail_section_server())}
				<div class="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3" bind:offsetWidth={rowWidth}>
					<Input
						id="mail-host"
						label={m.settings_mail_field_host()}
						autocomplete="off"
						required
						bind:value={host}
						oninput={() => v.input('host')}
						onblur={() => v.blur('host')}
						problem={v.problem('host')}
						bubble={false}
					/>
					<div bind:offsetWidth={portWidth}>
						<Input
							id="mail-port"
							label={m.settings_mail_field_port()}
							inputmode="numeric"
							autocomplete="off"
							required
							bind:value={port}
							oninput={() => v.input('port')}
							onblur={() => v.blur('port')}
							problem={v.problem('port')}
							bubble={false}
						/>
					</div>
				</div>
				<!-- Host and port share a row; their problems stand under it, one
				     each, pointing at their field and naming it. The port keeps
				     room for five digits at any width. -->
				{#each ['host', 'port'] as const as key (key)}
					{@const problem = v.problem(key)}
					{#if problem}
						<!-- 14px under the row, as an `Input`'s own bubble under its field. -->
						<div class="-mt-0.5">
							<FieldBubble
								id="{ids[key]}-error"
								{problem}
								name={key === 'host' ? m.settings_mail_field_host() : m.settings_mail_field_port()}
								arrow={key === 'host' ? '22px' : `${rowWidth - portWidth + 22}px`}
							/>
						</div>
					{/if}
				{/each}
				<div class="space-y-1.5">
					<span class="block text-caption font-semibold">
						{m.settings_mail_field_security()}
					</span>
					<SegmentedControl
						bind:value={security}
						options={securityOptions}
						label={m.settings_mail_field_security()}
					/>
					<p class="text-micro text-text-muted">{m.settings_mail_field_security_hint()}</p>
				</div>
			</div>
		</div>
		<div class="pt-2"><TestMailRow config={testConfig} bind:result /></div>
	</div>
{/snippet}

{#snippet footer()}
	<Button variant="cancel" onclick={() => (open = false)}>{m.common_cancel()}</Button>
	<SaveButton type="submit" status={saving.status} />
{/snippet}

<ResponsiveDialog
	bind:open
	onsubmit={save}
	wide
	actions="mt-4 border-t border-border pt-4"
	problems={{ count: v.submitted ? v.open : 0, onnext: () => focusNext(v, ids) }}
	{body}
	{footer}
/>
