<script lang="ts">
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { isSignedOut } from '#lib/api/client.js';
	import { clearMailSettings, getMailSettings, type MailSettings } from '#lib/api/mail.js';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import Skeleton from '#lib/components/ui/Skeleton.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import SettingsCard from './SettingsCard.svelte';
	import Letterhead, { type LetterheadLine } from './Letterhead.svelte';
	import MailOutbox from './MailOutbox.svelte';
	import MailSettingsDialog from './MailSettingsDialog.svelte';
	import TestMailRow, { type TestMailResult } from './TestMailRow.svelte';

	let current = $state<MailSettings | null>(null);
	let loadFailed = $state(false);
	let editOpen = $state(false);
	let turnOffOpen = $state(false);
	let result = $state<TestMailResult | null>(null);

	onMount(async () => {
		try {
			current = await getMailSettings();
		} catch (error) {
			loadFailed = !isSignedOut(error);
		}
	});

	// A letterhead: the same three lines whether set up or not, so the card
	// keeps its shape when mail is turned on and only the lines fill in. Each
	// value is a main part and a smaller line under it.
	const blank = $derived(!current || current.source === 'none');
	const lines = $derived<LetterheadLine[]>(
		current && !blank
			? [
					{
						key: m.settings_mail_line_sender(),
						main: current.fromName || current.from,
						sub: current.fromName ? current.from : '',
						address: true
					},
					{
						key: m.settings_mail_line_via(),
						main: `${current.host}:${current.port}`,
						sub:
							current.security === 'none'
								? m.settings_mail_security_none()
								: current.security.toUpperCase()
					},
					{
						key: m.settings_mail_line_signin(),
						main: current.username || '—',
						sub: current.passwordSet ? m.settings_mail_line_password_set() : '',
						address: true
					}
				]
			: [
					m.settings_mail_line_sender(),
					m.settings_mail_line_via(),
					m.settings_mail_line_signin()
				].map((key) => ({
					key,
					main: '—',
					sub: ''
				}))
	);

	async function turnOff() {
		try {
			await clearMailSettings();
			current = await getMailSettings();
			result = null;
			toast.success(m.settings_mail_turned_off());
		} catch (error) {
			if (!isSignedOut(error)) toast.error(m.settings_mail_save_error());
		}
	}

	function saved(next: MailSettings) {
		current = next;
		result = null;
	}
</script>

<SettingsCard title={m.settings_nav_mail()} intro={m.settings_mail_intro()}>
	{#if loadFailed}
		<p class="text-body-sm text-text-muted">{m.settings_mail_load_error()}</p>
	{:else if !current}
		<Skeleton class="mt-6 h-32 rounded-lg" />
	{:else}
		{#if current.publicUrlMissing}
			<p class="max-w-[60ch] text-body-sm text-text-muted">
				{m.settings_mail_public_url_missing()}
			</p>
		{:else}
			<Letterhead
				{lines}
				{blank}
				stamp={{
					label:
						current.source === 'settings'
							? m.settings_mail_stamp_on()
							: current.source === 'env'
								? m.settings_mail_stamp_env()
								: m.settings_mail_stamp_off(),
					on: current.source === 'settings'
				}}
			/>
			{#if current.source === 'env'}
				<p class="mt-3 text-caption text-text-muted">{m.settings_mail_env_hint()}</p>
			{/if}
			<!-- The AI cards' rule: actions at the end of their row, the main one
			     last; on a phone as wide as the card, stacked, the main one on top. -->
			{#if current.source === 'none'}
				<div class="mt-3 flex flex-col gap-3 md:flex-row md:items-center md:gap-4">
					<p class="min-w-0 flex-1 text-body-sm text-text-muted">{m.settings_mail_off_hint()}</p>
					<Button class="max-md:w-full md:shrink-0" onclick={() => (editOpen = true)}
						>{m.settings_mail_set_up()}</Button
					>
				</div>
			{:else if current.source === 'settings'}
				<div class="mt-4 flex flex-col-reverse gap-2 md:flex-row md:justify-end">
					<Button
						variant="destructive-quiet"
						class="max-md:w-full"
						onclick={() => (turnOffOpen = true)}>{m.settings_mail_turn_off()}</Button
					>
					<Button variant="secondary" class="max-md:w-full" onclick={() => (editOpen = true)}
						>{m.settings_mail_edit()}</Button
					>
				</div>
			{/if}
			{#if current.source !== 'none'}
				<div class="mt-5 border-t border-border pt-5"><TestMailRow bind:result /></div>
			{/if}
			<!-- Below the settings, what they sent; a test mail shows up at once. -->
			<MailOutbox refresh={result} quietWhenEmpty={current.source === 'none'} />
		{/if}
	{/if}
</SettingsCard>

{#if current}
	<MailSettingsDialog bind:open={editOpen} {current} onsaved={saved} />
{/if}
<!-- Turning off also drops the stored password, which cannot be read back. -->
<ConfirmDialog
	bind:open={turnOffOpen}
	title={m.settings_mail_turn_off_title()}
	text={m.settings_mail_turn_off_text()}
	confirmLabel={m.settings_mail_turn_off()}
	destructive
	onconfirm={() => void turnOff()}
/>
