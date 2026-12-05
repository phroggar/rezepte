<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import {
		createToken,
		type CreatedApiToken,
		type TokenExpiry,
		type TokenScope
	} from '#lib/api/tokens.js';
	import AccessLadder from '#lib/components/ui/AccessLadder.svelte';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import FieldBubble from '#lib/components/ui/FieldBubble.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';
	import { serverProblems } from '#lib/validation/server-errors.js';

	let {
		open = $bindable(false),
		oncreated
	}: { open?: boolean; oncreated: (token: CreatedApiToken) => void } = $props();

	/** One row of the scope picker. Each level carries every level below it. */
	type Access = 'none' | 'read' | 'write' | 'full';
	type UserAccess = Exclude<Access, 'full'>;

	let name = $state('');
	let recipes = $state<Access>('read');
	let users = $state<UserAccess>('none');
	let lists = $state<UserAccess>('none');
	let plan = $state<UserAccess>('none');
	let expiry = $state('90');
	let saving = $state(false);
	const v = new FormValidation({ name: () => check(name, rules.tokens.name) });

	const accessOptions: { value: UserAccess; label: string }[] = [
		{ value: 'none', label: m.tokens_access_none() },
		{ value: 'read', label: m.tokens_access_read() },
		{ value: 'write', label: m.tokens_access_write() }
	];

	// Only recipes can be deleted through a token; users:write already covers
	// removing an account, so the Accounts ladder stops at write.
	const recipeAccessOptions = [
		...accessOptions,
		{ value: 'full' as const, label: m.tokens_access_delete() }
	];

	const recipeAccessText: Record<Access, () => string> = {
		none: m.tokens_access_recipes_none,
		read: m.tokens_access_recipes_read,
		write: m.tokens_access_recipes_write,
		full: m.tokens_access_recipes_delete
	};

	const userAccessText: Record<UserAccess, () => string> = {
		none: m.tokens_access_users_none,
		read: m.tokens_access_users_read,
		write: m.tokens_access_users_write
	};

	const listsAccessText: Record<UserAccess, () => string> = {
		none: m.tokens_access_lists_none,
		read: m.tokens_access_lists_read,
		write: m.tokens_access_lists_write
	};

	const planAccessText: Record<UserAccess, () => string> = {
		none: m.tokens_access_plan_none,
		read: m.tokens_access_plan_read,
		write: m.tokens_access_plan_write
	};

	const expiryOptions = [
		{ value: '30', label: m.tokens_expiry_30() },
		{ value: '90', label: m.tokens_expiry_90() },
		{ value: '365', label: m.tokens_expiry_365() },
		{ value: 'never', label: m.tokens_expiry_never() }
	];

	// Each level sends every scope below it, so the server compares plain
	// lists instead of applying an implication rule.
	function scopesOf(area: 'recipes' | 'users' | 'lists' | 'plan', access: Access): TokenScope[] {
		const ladder = [`${area}:read`, `${area}:write`, `${area}:delete`] as TokenScope[];
		const depth = { none: 0, read: 1, write: 2, full: 3 }[access];
		return ladder.slice(0, depth);
	}

	const scopes = $derived([
		...scopesOf('recipes', recipes),
		...scopesOf('users', users),
		...scopesOf('lists', lists),
		...scopesOf('plan', plan)
	]);

	// A token with no scope could do nothing, and the server refuses one.
	// Said the moment all ladders reach None rather than on submit, so
	// nobody fills in the rest of the form before finding out.
	const noAccess = $derived(scopes.length === 0);

	// A fresh form every time the dialog opens.
	$effect(() => {
		if (open) {
			name = '';
			recipes = 'read';
			users = 'none';
			lists = 'none';
			plan = 'none';
			expiry = '90';
			v.reset();
		}
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (saving) return;
		if (v.submit().length > 0 || noAccess) return;
		saving = true;
		try {
			const expiresInDays: TokenExpiry =
				expiry === 'never' ? null : (Number(expiry) as 30 | 90 | 365);
			const created = await createToken({ name: name.trim(), scopes, expiresInDays });
			toast.success(m.tokens_created({ name: created.name }));
			open = false;
			oncreated(created);
		} catch (error) {
			const refused =
				error instanceof ApiError && error.status === 422
					? serverProblems(
							error.errors,
							(path) => (path === 'name' ? 'name' : null),
							rules.tokens,
							{ name: name.trim() }
						)
					: {};
			if (refused.name) {
				v.server(refused);
			} else if (!isSignedOut(error)) {
				// 401 already redirects to the login page (see #lib/api/client).
				toast.error(m.tokens_create_error());
			}
		} finally {
			saving = false;
		}
	}
</script>

{#snippet body()}
	<Dialog.Title class="font-display text-heading font-medium">
		{m.tokens_create_title()}
	</Dialog.Title>
	<Dialog.Description class="sr-only">{m.tokens_create_description()}</Dialog.Description>
	<div class="mt-5 space-y-4">
		<Input
			id="new-token-name"
			label={m.tokens_field_name()}
			hint={m.tokens_field_name_hint()}
			autocomplete="off"
			required
			rule={rules.tokens.name}
			bind:value={name}
			oninput={() => v.input('name')}
			problem={v.problem('name')}
		/>
		<div class="space-y-3">
			<div class="flex flex-col gap-1.5">
				<span class="text-body-sm font-semibold">{m.tokens_access_recipes()}</span>
				<AccessLadder
					bind:value={recipes}
					options={recipeAccessOptions}
					label={m.tokens_access_recipes()}
					description={recipeAccessText[recipes]()}
				/>
			</div>
			<div class="flex flex-col gap-1.5">
				<span class="text-body-sm font-semibold">{m.tokens_access_users()}</span>
				<AccessLadder
					bind:value={users}
					options={accessOptions}
					label={m.tokens_access_users()}
					description={userAccessText[users]()}
				/>
			</div>
			<div class="flex flex-col gap-1.5">
				<span class="text-body-sm font-semibold">{m.tokens_access_lists()}</span>
				<AccessLadder
					bind:value={lists}
					options={accessOptions}
					label={m.tokens_access_lists()}
					description={listsAccessText[lists]()}
				/>
			</div>
			<div class="flex flex-col gap-1.5">
				<span class="text-body-sm font-semibold">{m.tokens_access_plan()}</span>
				<AccessLadder
					bind:value={plan}
					options={accessOptions}
					label={m.tokens_access_plan()}
					description={planAccessText[plan]()}
				/>
			</div>
			{#if noAccess}
				<div role="alert">
					<FieldBubble
						id="new-token-scopes-error"
						arrow="none"
						problem={{
							kind: 'app',
							severity: 'error',
							why: m.tokens_validation_scopes(),
							how: m.tokens_validation_scopes_how()
						}}
					/>
				</div>
			{/if}
		</div>
		<div class="flex flex-col gap-1.5">
			<span class="text-body-sm font-semibold">{m.tokens_field_expiry()}</span>
			<Select
				bind:value={expiry}
				options={expiryOptions}
				label={m.tokens_field_expiry()}
				class="w-full bg-surface-elevated"
			/>
		</div>
	</div>
{/snippet}

{#snippet footer()}
	<Button variant="cancel" onclick={() => (open = false)}>{m.common_cancel()}</Button>
	<Button type="submit" busy={saving}>{m.tokens_create_submit()}</Button>
{/snippet}

<ResponsiveDialog bind:open onsubmit={submit} actions="mt-4 pt-2" {body} {footer} />
