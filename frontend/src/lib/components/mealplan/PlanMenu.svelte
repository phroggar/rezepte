<script lang="ts">
	import CalendarSync from '@lucide/svelte/icons/calendar-sync';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import House from '@lucide/svelte/icons/house';
	import LogOut from '@lucide/svelte/icons/log-out';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Share2 from '@lucide/svelte/icons/share-2';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { Dialog, DropdownMenu } from 'bits-ui';
	import MenuContent from '#lib/components/ui/MenuContent.svelte';
	import MenuItem from '#lib/components/ui/MenuItem.svelte';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import { iconCircle } from '#lib/components/ui/IconButton.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import CalendarFeedDialog from './CalendarFeedDialog.svelte';
	import StaplesDialog from './StaplesDialog.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { refuseOn, type Refuse } from '#lib/shopping/fail.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';

	/**
	 * A plan's ⋯. Every plan offers its staples ("Haben wir immer") and the
	 * calendar, one feed over all plans the reader is in. A named plan's, as a list's: everyone renames; the creator
	 * shares and deletes, a member leaves. The personal plan has only the calendar.
	 */
	let {
		planId,
		personal = false,
		name,
		owner,
		onrename,
		onshare,
		ondelete,
		onleave
	}: {
		planId: string;
		personal?: boolean;
		name: string;
		owner: boolean;
		/**
		 * Resolves to whether the new name was stored, which closes the dialog;
		 * a refusal on the name goes to `refuse`, which shows it on the field.
		 */
		onrename: (name: string, refuse: Refuse) => Promise<boolean>;
		onshare: () => void;
		ondelete: () => void;
		onleave: () => void;
	} = $props();

	let renameOpen = $state(false);
	let calendarOpen = $state(false);
	let staplesOpen = $state(false);
	let confirmOpen = $state(false);
	let draft = $state('');
	let saving = $state(false);
	const rule = rules.plan.renamePlan;
	const v = new FormValidation({ name: () => check(draft, rule) });

	function openRename() {
		draft = name;
		v.reset();
		renameOpen = true;
	}

	async function rename(event: SubmitEvent) {
		event.preventDefault();
		// Over the limit Enter only points at the bubble; the dialog stays open.
		if (v.submit().length > 0 || saving) return;
		const trimmed = draft.trim();
		if (trimmed === name) {
			renameOpen = false;
			return;
		}
		saving = true;
		try {
			if (
				await onrename(
					trimmed,
					refuseOn(v, 'name', 'name', rule, () => draft)
				)
			)
				renameOpen = false;
		} finally {
			saving = false;
		}
	}

	// The name is what the dialog is for: its field takes the focus on the
	// phone's sheet too, which would otherwise focus itself.
	function focusName(event: Event) {
		event.preventDefault();
		document.getElementById('rename-plan-name')?.focus();
	}
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger
		aria-label={m.detail_menu()}
		class="{iconCircle} bg-surface text-text max-md:size-11"
	>
		<Ellipsis class="size-5" aria-hidden="true" />
	</DropdownMenu.Trigger>
	<MenuContent sideOffset={8} align="end" class="w-60">
		{#if !personal}
			<MenuItem onSelect={openRename}>
				<Pencil class="size-4" aria-hidden="true" />
				{m.plan_rename()}
			</MenuItem>
			{#if owner}
				<MenuItem onSelect={onshare}>
					<Share2 class="size-4" aria-hidden="true" />
					{m.plan_share()}
				</MenuItem>
			{/if}
		{/if}
		<MenuItem onSelect={() => (staplesOpen = true)}>
			<House class="size-4" aria-hidden="true" />
			{m.plan_staple()}
		</MenuItem>
		<MenuItem onSelect={() => (calendarOpen = true)}>
			<CalendarSync class="size-4" aria-hidden="true" />
			{m.plan_calendar()}
		</MenuItem>
		{#if !personal}
			<DropdownMenu.Separator class="mx-1 my-1.5 h-px bg-popover-border" />
			<MenuItem onSelect={() => (confirmOpen = true)} variant="destructive">
				{#if owner}
					<Trash2 class="size-4" aria-hidden="true" />
					{m.plan_delete()}
				{:else}
					<LogOut class="size-4" aria-hidden="true" />
					{m.plan_leave()}
				{/if}
			</MenuItem>
		{/if}
	</MenuContent>
</DropdownMenu.Root>

<StaplesDialog bind:open={staplesOpen} {planId} />

<CalendarFeedDialog bind:open={calendarOpen} />

{#snippet renameBody()}
	<Dialog.Title class="font-display text-heading font-medium">{m.plan_rename()}</Dialog.Title>
	<div class="mt-4">
		<Input
			id="rename-plan-name"
			label={m.plan_name_label()}
			autocomplete="off"
			{rule}
			problem={v.problem('name')}
			oninput={() => v.input('name')}
			bind:value={draft}
		/>
	</div>
{/snippet}

{#snippet renameFooter()}
	<Button variant="ghost" onclick={() => (renameOpen = false)}>{m.common_cancel()}</Button>
	<Button type="submit" busy={saving} disabled={!draft.trim()}>{m.common_save()}</Button>
{/snippet}

<ResponsiveDialog
	bind:open={renameOpen}
	onsubmit={rename}
	onOpenAutoFocus={focusName}
	actions="mt-5"
	body={renameBody}
	footer={renameFooter}
/>

<ConfirmDialog
	bind:open={confirmOpen}
	title={owner ? m.plan_delete_confirm_title({ name }) : m.plan_leave_confirm_title({ name })}
	text={owner ? m.plan_delete_confirm_text() : m.plan_leave_confirm_text()}
	confirmLabel={owner ? m.common_delete() : m.plan_leave()}
	destructive
	onconfirm={owner ? ondelete : onleave}
/>
