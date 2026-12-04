<script lang="ts">
	import { iconCircle } from '#lib/components/ui/IconButton.svelte';
	import Copy from '@lucide/svelte/icons/copy';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import ListPlus from '@lucide/svelte/icons/list-plus';
	import LogOut from '@lucide/svelte/icons/log-out';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Share2 from '@lucide/svelte/icons/share-2';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { Dialog, DropdownMenu } from 'bits-ui';
	import MenuContent from '#lib/components/ui/MenuContent.svelte';
	import MenuItem from '#lib/components/ui/MenuItem.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { refuseOn, type Refuse } from '#lib/shopping/fail.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import { FormValidation } from '#lib/validation/form-state.svelte.js';

	let {
		name,
		owner,
		onrename,
		onshare,
		onaddtext,
		oncopy,
		ondelete,
		onleave
	}: {
		name: string;
		/** The creator may share and delete; a member may leave instead. */
		owner: boolean;
		onshare: () => void;
		/**
		 * Resolves to whether the new name was stored, which closes the dialog;
		 * a refusal on the name goes to `refuse`, which shows it on the field.
		 */
		onrename: (name: string, refuse: Refuse) => Promise<boolean>;
		/** Opens the dialog that adds pasted text to the list. */
		onaddtext: () => void;
		oncopy: () => void;
		ondelete: () => void;
		onleave: () => void;
	} = $props();

	let renameOpen = $state(false);
	let deleteOpen = $state(false);
	let leaveOpen = $state(false);
	let draft = $state('');
	let saving = $state(false);
	const rule = rules.shopping.renameList;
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
		document.getElementById('rename-list-name')?.focus();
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
		<MenuItem onSelect={openRename}>
			<Pencil class="size-4" aria-hidden="true" />
			{m.list_rename()}
		</MenuItem>
		{#if owner}
			<MenuItem onSelect={onshare}>
				<Share2 class="size-4" aria-hidden="true" />
				{m.list_share()}
			</MenuItem>
		{/if}
		<MenuItem onSelect={onaddtext}>
			<ListPlus class="size-4" aria-hidden="true" />
			{m.list_add_text()}
		</MenuItem>
		<MenuItem onSelect={oncopy}>
			<Copy class="size-4" aria-hidden="true" />
			{m.list_copy_text()}
		</MenuItem>
		<DropdownMenu.Separator class="mx-1 my-1.5 h-px bg-popover-border" />
		<MenuItem
			onSelect={() => (owner ? (deleteOpen = true) : (leaveOpen = true))}
			variant="destructive"
		>
			{#if owner}
				<Trash2 class="size-4" aria-hidden="true" />
				{m.list_delete()}
			{:else}
				<LogOut class="size-4" aria-hidden="true" />
				{m.list_leave()}
			{/if}
		</MenuItem>
	</MenuContent>
</DropdownMenu.Root>

{#snippet renameBody()}
	<Dialog.Title class="font-display text-heading font-medium">{m.list_rename()}</Dialog.Title>
	<div class="mt-4">
		<Input
			id="rename-list-name"
			label={m.lists_new_name_label()}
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
	bind:open={deleteOpen}
	title={m.list_delete_confirm_title({ name })}
	text={m.list_delete_confirm_text()}
	confirmLabel={m.common_delete()}
	destructive
	onconfirm={ondelete}
/>

<ConfirmDialog
	bind:open={leaveOpen}
	title={m.list_leave_confirm_title({ name })}
	text={m.list_leave_confirm_text()}
	confirmLabel={m.list_leave()}
	destructive
	onconfirm={onleave}
/>
