<script lang="ts">
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import { Dialog } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import { saveSignInSettings, type SignInConfig, type SignInSettings } from '#lib/api/oidc.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Switch from '#lib/components/ui/Switch.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		connectedWarning,
		issuerLeft,
		providerName,
		secretRequired
	} from '#lib/settings/sign-in.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import { focusNext } from '#lib/validation/focus-next.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { hasCode, serverProblems } from '#lib/validation/server-errors.js';
	import ConnectedAccounts from './ConnectedAccounts.svelte';
	import SwitchRow from './SwitchRow.svelte';
	import UnconnectedAccounts from './UnconnectedAccounts.svelte';

	let {
		open = $bindable(false),
		current,
		onsaved
	}: {
		open?: boolean;
		current: SignInSettings;
		onsaved: (next: SignInSettings) => void;
	} = $props();

	let issuer = $state('');
	let name = $state('');
	let clientId = $state('');
	let secret = $state('');
	let removeSecret = $state(false);
	let saving = $state(false);
	let switchOpen = $state(false);
	let createAccounts = $state(false);
	let allowUnverifiedEmail = $state(false);
	// The issuer field as it was before the last keystroke.
	let lastIssuer = '';

	// Refilled from what is stored every time the dialog opens, so a canceled
	// edit never lingers into the next one.
	$effect(() => {
		if (!open) return;
		issuer = current.issuer;
		name = current.name;
		clientId = current.clientId;
		secret = '';
		removeSecret = false;
		createAccounts = current.createAccounts;
		allowUnverifiedEmail = current.allowUnverifiedEmail;
		lastIssuer = current.issuer;
		v.reset();
	});

	function config(): SignInConfig {
		return {
			issuer: issuer.trim(),
			clientId: clientId.trim(),
			name: name.trim(),
			createAccounts,
			allowUnverifiedEmail,
			// Untouched means "keep": the field is never filled with the stored secret.
			...(secret || removeSecret || !current.secretSet ? { clientSecret: secret } : {})
		};
	}

	const secretMissing: Problem = {
		kind: 'required',
		severity: 'error',
		why: m.settings_sign_in_field_secret_required_why(),
		how: m.settings_sign_in_field_secret_required()
	};
	const v = new FormValidation({
		issuer: () => check(issuer.trim(), rules.oidc.issuer),
		clientId: () => check(clientId.trim(), rules.oidc.clientId),
		// The server would refuse this; said on a save, before the switch warning.
		secret: () =>
			secretRequired(current, {
				issuer: issuer.trim(),
				clientId: clientId.trim(),
				secret,
				removeSecret
			})
				? secretMissing
				: null
	});
	const ids = { issuer: 'sign-in-issuer', clientId: 'sign-in-client-id', secret: 'sign-in-secret' };

	// Another provider is another set of people: what was allowed for the old
	// one switches off once, when the issuer first differs, and the owner may
	// switch it on again before saving.
	function issuerInput(value: string) {
		v.input('issuer');
		if (current.source === 'settings' && issuerLeft(current.issuer, lastIssuer, value)) {
			createAccounts = false;
			allowUnverifiedEmail = false;
		}
		lastIssuer = value;
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (v.submit().length > 0) return;
		// Another issuer leaves the connected accounts behind; say so first.
		const switching = current.source === 'settings' && issuer.trim() !== current.issuer;
		if (switching && current.connected > 0) switchOpen = true;
		else void save();
	}

	async function save() {
		if (saving) return;
		saving = true;
		try {
			onsaved(await saveSignInSettings(config()));
			toast.success(m.settings_sign_in_saved());
			open = false;
		} catch (error) {
			if (isSignedOut(error)) return;
			// Every refused field at once; the provider's own answers have their copy.
			const refused =
				error instanceof ApiError && error.status === 422
					? serverProblems(
							error.errors.map((e) =>
								e.location === 'body.clientSecret' ? { ...e, location: 'body.secret' } : e
							),
							(path) =>
								path === 'issuer' || path === 'clientId' || path === 'secret' ? path : null,
							rules.oidc,
							{ issuer: issuer.trim(), clientId: clientId.trim() }
						)
					: {};
			if (hasCode(refused.issuer, 'unreachable')) {
				refused.issuer = {
					kind: 'app',
					severity: 'error',
					why: m.settings_sign_in_field_issuer_unreachable(),
					how: m.settings_sign_in_field_issuer_unreachable_how()
				};
			}
			if (hasCode(refused.secret, 'required')) refused.secret = secretMissing;
			if (Object.keys(refused).length > 0) v.server(refused);
			else toast.error(m.settings_sign_in_save_error());
		} finally {
			saving = false;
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

{#snippet secretState()}
	{#if removeSecret}
		{m.settings_sign_in_field_secret_removed()} ·
		<button
			type="button"
			class="relative text-primary underline after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2"
			onclick={() => (removeSecret = false)}>{m.settings_sign_in_field_secret_keep()}</button
		>
	{:else}
		{m.settings_sign_in_field_secret_set()} ·
		<button
			type="button"
			class="relative text-primary underline after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2"
			onclick={() => ((removeSecret = true), (secret = ''))}
			>{m.settings_sign_in_field_secret_remove()}</button
		>
	{/if}
{/snippet}

<!-- The provider on the left, the client Rezepte is registered as on the
     right; on a phone the two sections stack in that order. -->
{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium"
		>{m.settings_sign_in_dialog_title()}</Dialog.Title
	>
	<Dialog.Description class="mt-2 text-body text-text-muted">
		{m.settings_sign_in_dialog_hint()}
	</Dialog.Description>
	<div class="mt-5 space-y-4">
		<div class="grid gap-x-6 gap-y-8 md:grid-cols-2">
			<div class="space-y-4">
				{@render section(m.settings_sign_in_section_provider())}
				<Input
					id="sign-in-issuer"
					inputmode="url"
					label={m.settings_sign_in_field_issuer()}
					autocomplete="off"
					required
					hint={m.settings_sign_in_field_issuer_hint()}
					problem={v.problem('issuer')}
					oninput={(e) => issuerInput(e.currentTarget.value)}
					onblur={() => v.blur('issuer')}
					bind:value={issuer}
				/>
				<Input
					id="sign-in-name"
					label={m.settings_sign_in_field_name()}
					autocomplete="off"
					placeholder={m.settings_sign_in_default_name()}
					hint={m.settings_sign_in_field_name_preview({
						name: providerName({ ...current, name: name.trim() })
					})}
					bind:value={name}
				/>
			</div>
			<div class="space-y-4">
				{@render section(m.settings_sign_in_section_client())}
				<Input
					id="sign-in-client-id"
					label={m.settings_sign_in_field_client_id()}
					autocomplete="off"
					required
					problem={v.problem('clientId')}
					oninput={() => v.input('clientId')}
					onblur={() => v.blur('clientId')}
					bind:value={clientId}
				/>
				<Input
					id="sign-in-secret"
					type="password"
					label={m.settings_sign_in_field_secret()}
					autocomplete="new-password"
					aside={current.secretSet ? secretState : undefined}
					hint={current.secretSet
						? m.settings_sign_in_field_secret_hint()
						: m.settings_sign_in_field_secret_hint_none()}
					problem={v.problem('secret')}
					oninput={() => (v.input('secret'), (removeSecret = false))}
					bind:value={secret}
				/>
			</div>
		</div>
		<!-- Full width under both columns; the child switch and, while the
		     parent is on, the warning and the list sit inset on one pair of edges. -->
		<div class="pt-4">
			{@render section(m.settings_sign_in_section_new())}
			<div class="mt-4 rounded-lg border border-border bg-surface-elevated">
				<SwitchRow
					class="px-4 py-3"
					title={m.settings_sign_in_create()}
					hint={m.settings_sign_in_create_hint()}
					checked={createAccounts}
					onchange={(on) => {
						createAccounts = on;
						if (!on) allowUnverifiedEmail = false;
					}}
				/>
				<div class="mx-3 mb-3 rounded-md border border-border bg-surface">
					<div class="flex items-start justify-between gap-4 px-4 py-3">
						<!-- Only the text dims; the disabled switch dims itself. -->
						<div class={['min-w-0', !createAccounts && 'opacity-50']}>
							<p class="text-body">{m.settings_sign_in_unverified()}</p>
							<p id="sign-in-unverified-hint" class="mt-0.5 text-caption text-text-muted">
								{m.settings_sign_in_unverified_hint()}
							</p>
						</div>
						<Switch
							checked={allowUnverifiedEmail}
							label={m.settings_sign_in_unverified()}
							disabled={!createAccounts}
							describedby="sign-in-unverified-hint"
							onchange={(on) => (allowUnverifiedEmail = on)}
						/>
					</div>
				</div>
				{#if createAccounts}
					<!-- SetupLinkDialog's failure block; the border in its own color
					     keeps the edges of the bordered boxes around it. -->
					<div
						class="mx-3 mb-3 flex items-start gap-3 rounded-md border border-destructive-soft bg-destructive-soft px-4 py-3 text-destructive"
					>
						<TriangleAlert aria-hidden="true" class="mt-0.5 size-5 shrink-0" />
						<div class="min-w-0">
							<p class="text-body font-semibold">{m.settings_sign_in_create_warning()}</p>
							<p class="mt-0.5 text-caption">{m.settings_sign_in_create_warning_text()}</p>
							<p class="mt-1.5 text-caption">{m.settings_sign_in_create_warning_delete()}</p>
						</div>
					</div>
					<UnconnectedAccounts class="mx-3 mb-3 rounded-md border border-border bg-surface px-4" />
				{/if}
			</div>
		</div>
	</div>
{/snippet}

{#snippet footer()}
	<Button variant="ghost" onclick={() => (open = false)}>{m.common_cancel()}</Button>
	<Button type="submit" busy={saving}>{m.common_save()}</Button>
{/snippet}

<ResponsiveDialog
	bind:open
	onsubmit={submit}
	wide
	actions="mt-4 border-t border-border pt-4"
	problems={{ count: v.submitted ? v.open : 0, onnext: () => focusNext(v, ids) }}
	{body}
	{footer}
/>

<ConfirmDialog
	bind:open={switchOpen}
	title={m.settings_sign_in_switch_title()}
	text={connectedWarning(current)}
	confirmLabel={m.settings_sign_in_switch_confirm()}
	destructive
	onconfirm={() => void save()}
>
	<ConnectedAccounts />
</ConfirmDialog>
