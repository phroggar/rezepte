<script lang="ts">
	import { iconCircle } from '#lib/components/ui/IconButton.svelte';
	import BookOpen from '@lucide/svelte/icons/book-open';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Users from '@lucide/svelte/icons/users';
	import { Dialog, DropdownMenu } from 'bits-ui';
	import MenuContent from '#lib/components/ui/MenuContent.svelte';
	import MenuItem from '#lib/components/ui/MenuItem.svelte';
	import MenuSeparator from '#lib/components/ui/MenuSeparator.svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { ShoppingEntry } from '#lib/api/shopping.js';
	import ServingsStepper from '#lib/components/recipe/ServingsStepper.svelte';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import SaveButton from '#lib/components/ui/SaveButton.svelte';
	import { Save } from '#lib/ui/save.svelte.js';
	import { m } from '#lib/paraglide/messages.js';

	let {
		entry,
		onservings,
		onremove
	}: {
		entry: ShoppingEntry;
		/** Resolves to whether the server took the new servings, which closes the dialog. */
		onservings: (servings: number) => Promise<boolean>;
		onremove: () => void;
	} = $props();

	let servingsOpen = $state(false);
	let servings = $state(0);
	const saving = new Save();

	function openServings() {
		servings = entry.servings;
		saving.reset();
		servingsOpen = true;
	}

	// The dialog stays until the server answered: the check, then it closes.
	// A failure is said by the caller and leaves the dialog open to retry.
	async function save() {
		if (!saving.idle) return;
		if (servings === entry.servings) {
			servingsOpen = false;
			return;
		}
		if (await saving.run(() => onservings(servings))) servingsOpen = false;
	}
</script>

<DropdownMenu.Root>
	<!-- Round and outlined like the list header's ⋯, so it reads as a button where "remove" lives. -->
	<DropdownMenu.Trigger
		aria-label={m.list_entry_menu({ title: entry.title })}
		class="{iconCircle} bg-surface text-text max-md:size-11"
	>
		<Ellipsis class="size-5" aria-hidden="true" />
	</DropdownMenu.Trigger>
	<MenuContent sideOffset={4} align="end" class="w-56">
		{#if entry.recipeSlug}
			{@const slug = entry.recipeSlug}
			<MenuItem onSelect={() => goto(resolve('/recipes/[slug]', { slug }))}>
				<BookOpen class="size-4" aria-hidden="true" />
				{m.list_entry_open()}
			</MenuItem>
		{/if}
		<MenuItem onSelect={openServings}>
			<Users class="size-4" aria-hidden="true" />
			{m.list_entry_servings()}
		</MenuItem>
		<MenuSeparator />
		<MenuItem onSelect={onremove} variant="destructive">
			<Trash2 class="size-4" aria-hidden="true" />
			{m.list_entry_remove()}
		</MenuItem>
	</MenuContent>
</DropdownMenu.Root>

{#snippet servingsBody()}
	<Dialog.Title class="font-display text-heading font-medium"
		>{m.list_entry_servings()}</Dialog.Title
	>
	<Dialog.Description class="mt-1 text-body text-text-muted">{entry.title}</Dialog.Description>
	<div class="mt-5 flex justify-center">
		<ServingsStepper value={servings} onchange={(next) => (servings = next)} />
	</div>
{/snippet}

{#snippet servingsFooter()}
	<Button variant="cancel" onclick={() => (servingsOpen = false)}>{m.common_cancel()}</Button>
	<SaveButton onclick={save} status={saving.status} />
{/snippet}

<ResponsiveDialog
	bind:open={servingsOpen}
	actions="mt-6"
	body={servingsBody}
	footer={servingsFooter}
/>
