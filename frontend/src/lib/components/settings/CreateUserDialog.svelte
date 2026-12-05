<script lang="ts">
	import { untrack } from 'svelte';
	import { Dialog, RadioGroup } from 'bits-ui';
	import Languages from '@lucide/svelte/icons/languages';
	import { toast } from 'svelte-sonner';
	import type { Locale } from '#lib/api/auth.js';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import {
		createUser,
		type PersonEntry,
		type SetupLinkInfo,
		type UserAccount,
		type AssignableRole
	} from '#lib/api/users.js';
	import { session } from '#lib/auth.svelte.js';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Details from '#lib/components/ui/Details.svelte';
	import MailNotice from '#lib/components/settings/MailNotice.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { languageOptions } from '#lib/i18n/languages.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { accountProblems } from '#lib/settings/account-problems.js';
	import { newPasswordProblem, repeatProblem } from '#lib/settings/password.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import { focusNext } from '#lib/validation/focus-next.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import { emailUses } from '#lib/user/mail-notice.js';
	import { leastUsedColor, USER_COLORS, type UserColor } from '#lib/user/color.js';
	import ColorPicker from './ColorPicker.svelte';
	import NewPasswordFields from './NewPasswordFields.svelte';

	let {
		open = $bindable(false),
		people,
		mailEnabled = false,
		oncreated
	}: {
		open?: boolean;
		/** Everyone, for the preselected color and the picker's holders line. */
		people: PersonEntry[];
		/** Whether Rezepte sends mail: the setup link then goes to the address given. */
		mailEnabled?: boolean;
		oncreated: (user: UserAccount, setupLink: SetupLinkInfo | null) => void;
	} = $props();

	// "link" sends a one-time setup link and never shows the admin the
	// password; "password" is the old form, for the rare case the admin
	// hands the account over in person. Link first, since not knowing the
	// password is the point.
	let mode = $state<'link' | 'password'>('link');
	let username = $state('');
	let displayName = $state('');
	// Profile, not sign-in: it sits with the person in either mode, and is
	// where the setup link goes once mail is on.
	let email = $state('');
	// Creating mails the address: the setup link, or a confirmation beside a password.
	const mails = $derived(!!mailEnabled && email.trim() !== '');
	let password = $state('');
	// Typed twice, like the reset and the own change: the admin hands this
	// password on, and a typo nobody saw would lock the new member out.
	let repeat = $state('');
	let role = $state<string>('user');
	let color = $state<UserColor>(USER_COLORS[0]);
	// Seeded from the language this admin is reading, not from the instance
	// default: someone setting up an account for the others almost always
	// speaks the language they are working in, whatever the instance was
	// configured with. The new member can change it themselves afterwards -
	// it is the one profile field nobody else may touch once the account
	// exists.
	// Held as a plain string because that is what the select binds; narrowed
	// back to Locale on submit, where the API type demands it.
	let locale = $state<string>(getLocale());
	let saving = $state(false);

	const v = new FormValidation({
		username: () => check(username, rules.users.username),
		displayName: () => check(displayName, rules.users.displayName),
		email: () => check(email, rules.users.email),
		next: () => (mode === 'password' ? newPasswordProblem(password) : null),
		repeat: () => (mode === 'password' ? repeatProblem(password, repeat) : null)
	});
	const ids = {
		username: 'new-user-name',
		displayName: 'new-user-display-name',
		email: 'new-user-email',
		next: 'new-user-password',
		repeat: 'new-user-password-repeat'
	};

	const localeOptions = languageOptions();

	// Only the instance owner hands out the admin role; the API answers 403
	// otherwise, and an option that always fails is worse than no option.
	const roles = $derived<{ value: AssignableRole; label: string; hint: string }[]>([
		{ value: 'user', label: m.users_role_member(), hint: m.users_role_member_hint() },
		...(session.user?.role === 'superadmin'
			? [
					{
						value: 'admin' as AssignableRole,
						label: m.users_role_admin(),
						hint: m.users_role_admin_hint()
					}
				]
			: [])
	]);

	// A fresh form every time the dialog opens.
	$effect(() => {
		if (open) {
			mode = 'link';
			username = '';
			displayName = '';
			email = '';
			password = '';
			repeat = '';
			role = 'user';
			color = leastUsedColor(untrack(() => people));
			locale = getLocale();
			v.reset();
		}
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (saving) return;
		if (v.submit().length > 0) return;
		saving = true;
		const sent = {
			username: username.trim(),
			displayName: displayName.trim(),
			email: email.trim(),
			password
		};
		try {
			const created = await createUser({
				username: sent.username,
				displayName: sent.displayName,
				password: mode === 'password' ? password : undefined,
				role: role as AssignableRole,
				color,
				locale: locale as Locale,
				email: sent.email || undefined
			});
			toast.success(m.users_created({ username: created.username }));
			open = false;
			oncreated(created, created.setupLink ?? null);
		} catch (error) {
			// A taken name (409) and a refused field (422) land on their field.
			const { password: next, ...refused } =
				error instanceof ApiError && (error.status === 409 || error.status === 422)
					? accountProblems(error.errors, sent)
					: {};
			const problems = { ...refused, ...(next ? { next } : {}) };
			if (Object.keys(problems).length > 0) {
				v.server(problems);
			} else if (!isSignedOut(error)) {
				// 401 already redirects to the login page (see #lib/api/client).
				toast.error(m.users_create_error());
			}
		} finally {
			saving = false;
		}
	}
</script>

{#snippet section(title: string)}
	<!-- The people list's group heading (italic display face in primary),
	     run out to the column's edge by the contents sheet's dotted leader,
	     so each heading visibly owns its column. -->
	<div class="flex items-baseline gap-3">
		<h3 class="font-display text-body-lg font-medium text-primary italic">{title}</h3>
		<span aria-hidden="true" class="min-w-6 flex-1 border-b-2 border-dotted border-border"></span>
	</div>
{/snippet}

<!-- Wide, in two columns from md: stacked, its eleven fields outgrow a
     720px-high laptop screen and scroll in a box with room to spare on
     both sides. Who the person is on the left - the same fields Edit
     profile has - and what they may do and how they get in on the right,
     where the password fields grow when that mode is picked. On a phone
     the two stack in that order. -->
{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium">
		{m.users_create_title()}
	</Dialog.Title>
	<Dialog.Description class="sr-only">{m.users_create_description()}</Dialog.Description>
	<div class="mt-5 space-y-4">
		<div class="grid gap-x-6 gap-y-8 md:grid-cols-2">
			<div class="space-y-4">
				{@render section(m.users_create_section_person())}
				<Input
					id="new-user-name"
					label={m.login_username()}
					autocomplete="off"
					required
					rule={rules.users.username}
					bind:value={username}
					oninput={() => v.input('username')}
					onblur={() => v.blur('username')}
					problem={v.problem('username')}
				/>
				<!-- Optional: an empty one means the API keeps the login name, which is
				     exactly what a small instance of first names wants. -->
				<Input
					id="new-user-display-name"
					label={m.users_field_display_name()}
					autocomplete="off"
					rule={rules.users.displayName}
					bind:value={displayName}
					oninput={() => v.input('displayName')}
					problem={v.problem('displayName')}
				/>
				<Input
					id="new-user-email"
					type="email"
					label="{m.users_field_email()} · {m.users_field_optional()}"
					hint={mails ? undefined : m.users_field_email_hint()}
					autocomplete="off"
					rule={rules.users.email}
					bind:value={email}
					oninput={() => v.input('email')}
					onblur={() => v.blur('email')}
					problem={v.problem('email')}
				/>
				<Details class="-mt-2" summary={m.email_details()} items={emailUses()} />
				<ColorPicker bind:value={color} {people} selfId="" label={m.users_field_color()} />
				<div>
					<span class="block text-caption font-semibold">{m.users_field_language()}</span>
					<p class="mt-1.5 mb-3 text-micro text-text-muted">{m.users_field_language_hint()}</p>
					<Select
						bind:value={locale}
						options={localeOptions}
						label={m.users_field_language()}
						class="w-full bg-surface-elevated"
					>
						{#snippet icon()}
							<Languages class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
						{/snippet}
					</Select>
				</div>
			</div>
			<div class="space-y-4">
				{@render section(m.users_create_section_access())}
				<div>
					<span id="new-user-role-label" class="mb-3 block text-caption font-semibold">
						{m.users_field_role()}
					</span>
					<RadioGroup.Root
						bind:value={role}
						aria-labelledby="new-user-role-label"
						class="grid grid-cols-1 overflow-hidden rounded-md border border-border"
					>
						{#each roles as option (option.value)}
							<RadioGroup.Item
								value={option.value}
								class="flex items-start gap-3 border-border bg-surface-elevated px-4 py-3 text-left transition not-first:border-t data-[state=checked]:bg-accent"
							>
								{#snippet children({ checked })}
									<span
										aria-hidden="true"
										class="mt-0.5 size-4 shrink-0 rounded-full {checked
											? 'border-[5px] border-primary bg-surface'
											: 'border-[1.5px] border-text-muted/70 bg-surface-elevated'}"
									></span>
									<span class="flex flex-col">
										<span class="text-body-sm font-semibold">{option.label}</span>
										<span class="text-micro text-text-muted">{option.hint}</span>
									</span>
								{/snippet}
							</RadioGroup.Item>
						{/each}
					</RadioGroup.Root>
				</div>
				<div>
					<span id="new-user-sign-in-label" class="block text-caption font-semibold">
						{m.users_field_sign_in()}
					</span>
					<p class="mt-1.5 mb-3 text-micro text-text-muted">
						{mode === 'link'
							? m.users_create_mode_link_hint()
							: m.users_create_mode_password_hint()}
					</p>
					<RadioGroup.Root
						bind:value={mode}
						aria-labelledby="new-user-sign-in-label"
						class="grid grid-cols-1 overflow-hidden rounded-md border border-border"
					>
						{#each [{ value: 'link' as const, label: m.users_create_mode_link() }, { value: 'password' as const, label: m.users_create_mode_password() }] as option (option.value)}
							<RadioGroup.Item
								value={option.value}
								class="flex items-center gap-2 border-border bg-surface-elevated px-4 py-3 text-left text-body-sm font-semibold transition not-first:border-t data-[state=checked]:bg-accent"
							>
								{#snippet children({ checked })}
									<span
										aria-hidden="true"
										class="size-4 shrink-0 rounded-full {checked
											? 'border-[5px] border-primary bg-surface'
											: 'border-[1.5px] border-text-muted/70 bg-surface-elevated'}"
									></span>
									{option.label}
								{/snippet}
							</RadioGroup.Item>
						{/each}
					</RadioGroup.Root>
				</div>
				{#if mode === 'password'}
					<NewPasswordFields
						id="new-user-password"
						label={m.login_password()}
						required
						bind:password
						bind:repeat
						form={v}
						userInputs={[username, displayName]}
					/>
				{/if}
			</div>
		</div>
		{#if mails}
			<MailNotice
				id="new-user-notice"
				text={mode === 'link'
					? m.users_create_notice_link({ address: '\0' })
					: m.users_create_notice_confirm({ address: '\0' })}
				address={email.trim()}
			/>
		{/if}
	</div>
{/snippet}

{#snippet footer()}
	<Button variant="cancel" onclick={() => (open = false)}>{m.common_cancel()}</Button>
	<Button type="submit" busy={saving} aria-describedby={mails ? 'new-user-notice' : undefined}>
		{!mails
			? m.users_create_submit()
			: mode === 'link'
				? m.users_create_submit_and_send()
				: m.users_create_submit_and_mail()}
	</Button>
{/snippet}

<ResponsiveDialog
	bind:open
	onsubmit={submit}
	wide
	actions="mt-4 pt-2"
	problems={{ count: v.submitted ? v.open : 0, onnext: () => focusNext(v, ids) }}
	{body}
	{footer}
/>
