<script lang="ts">
	import Camera from '@lucide/svelte/icons/camera';
	import { DropdownMenu } from 'bits-ui';
	import MenuContent from '#lib/components/ui/MenuContent.svelte';
	import MenuItem from '#lib/components/ui/MenuItem.svelte';
	import MenuSeparator from '#lib/components/ui/MenuSeparator.svelte';
	import { tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import { MAX_IMAGE_BYTES } from '#lib/api/recipes.js';
	import PersonMark from '#lib/components/ui/PersonMark.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { hasCode, uploadRefusal } from '#lib/validation/server-errors.js';
	import type { Crop } from '#lib/user/crop.js';
	import { Save } from '#lib/ui/save.svelte.js';
	import { heldDeletes } from '#lib/ui/undo.js';
	import AvatarCropDialog from './AvatarCropDialog.svelte';

	let {
		person,
		upload,
		remove,
		onchange
	}: {
		person: { id: string; displayName: string; color: string; avatarId: string | null };
		/** Sends the file and crop; resolves to the new avatar id. */
		upload: (file: File, crop: Crop) => Promise<{ avatarId: string }>;
		/** Deletes the photo; `keepalive` when the page unloads. */
		remove: (options?: { keepalive?: boolean }) => Promise<void>;
		onchange: (avatarId: string | null) => void;
	} = $props();

	let input = $state<HTMLInputElement>();
	let file = $state<File | null>(null);
	let cropOpen = $state(false);
	// The crop dialog's Save; a removal waits behind its undo toast instead.
	const saving = new Save();
	const busy = $derived(saving.status === 'saving');
	let badge = $state<HTMLSpanElement>();

	function picked(event: Event) {
		const target = event.currentTarget as HTMLInputElement;
		file = target.files?.[0] ?? null;
		// Cleared so picking the same file again still fires `change`.
		target.value = '';
		if (file && file.size > MAX_IMAGE_BYTES) {
			toast.error(m.avatar_error_too_large());
			file = null;
		}
		if (file) {
			saving.reset();
			cropOpen = true;
		}
	}

	/** By the refusal's code, in the avatar's own words where it has some. */
	function message(error: unknown): string {
		if (error instanceof ApiError) {
			const first = error.errors[0];
			// A 413 with no code at all is a reverse proxy's, not the API's.
			const tooLarge = hasCode(first, 'file_too_large') || hasCode(first, 'request_too_large');
			if (tooLarge || (!first && error.status === 413)) return m.avatar_error_too_large();
			if (hasCode(first, 'unsupported_type')) return m.avatar_error_format();
			if (hasCode(first, 'bad_crop') || hasCode(first, 'image_too_small')) {
				return m.avatar_error_invalid();
			}
			const said = uploadRefusal(first);
			if (said) return said;
		}
		return m.avatar_error();
	}

	// Adding or removing a photo swaps the badge between a plain button and
	// a menu trigger, and focus would fall to the top of the page with the
	// old one. The crop dialog hands focus back after its close transition,
	// to the button that is gone by then, so the save waits that out.
	async function refocus(wait = 0) {
		await tick();
		// ponytail: waits out the dialog's 200ms close; a dialog close event would be exact.
		if (wait) await new Promise((r) => setTimeout(r, wait));
		badge?.querySelector('button')?.focus();
	}

	async function save(crop: Crop) {
		const picked = file;
		if (!picked || !saving.idle) return;
		try {
			await saving.run(async () => {
				// A removal still behind its toast goes first, or it would take the new photo.
				await held.flush('avatar');
				return onchange((await upload(picked, crop)).avatarId);
			});
			cropOpen = false;
			void refocus(300);
		} catch (error) {
			if (!isSignedOut(error)) toast.error(message(error));
		}
	}

	const held = heldDeletes<Promise<void>>();

	/**
	 * The photo goes from the screen at once and from the server when the
	 * undo toast closes; Undo puts it back and sends nothing.
	 */
	function clear() {
		if (busy || !person.avatarId) return;
		const avatarId = person.avatarId;
		onchange(null);
		void refocus();
		held.hold('avatar', m.avatar_removed(), {
			undo: () => {
				onchange(avatarId);
				void refocus();
			},
			commit: async (keepalive) => {
				try {
					await remove({ keepalive });
				} catch (error) {
					if (keepalive) return;
					onchange(avatarId);
					if (!isSignedOut(error)) toast.error(m.avatar_error_remove());
				}
			}
		});
	}
</script>

<!--
	The photo with a camera badge on its edge, 34px drawn and 44px to hit
	(its `::after`). With a photo the badge opens a small menu (change or
	remove); without one there is only one thing to do, so the badge goes
	straight to the file picker.
-->
<div class="relative inline-flex shrink-0">
	<PersonMark {person} size="profile" class="ring-4 ring-surface" />
	<span bind:this={badge} class="absolute -right-0.5 -bottom-0.5">
		{#if person.avatarId}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger
					aria-label={m.avatar_change()}
					title={m.avatar_change()}
					aria-disabled={busy}
					aria-busy={busy}
					class="relative inline-flex size-[34px] items-center justify-center rounded-full bg-surface hover-tint text-text shadow-card ring-1 ring-border transition after:absolute after:-inset-[5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-disabled:opacity-50"
				>
					<Camera class="size-4" aria-hidden="true" />
				</DropdownMenu.Trigger>
				<MenuContent
					sideOffset={8}
					collisionPadding={16}
					align="start"
					class="w-48 max-w-[calc(100vw-2rem)]"
				>
					<MenuItem onSelect={() => !busy && input?.click()}>
						{m.avatar_change()}
					</MenuItem>
					<MenuSeparator />
					<MenuItem onSelect={clear} variant="destructive">
						{m.avatar_remove()}
					</MenuItem>
				</MenuContent>
			</DropdownMenu.Root>
		{:else}
			<button
				type="button"
				aria-label={m.avatar_add()}
				title={m.avatar_add()}
				aria-disabled={busy}
				aria-busy={busy}
				onclick={() => !busy && input?.click()}
				class="relative inline-flex size-[34px] items-center justify-center rounded-full bg-surface hover-tint text-text shadow-card ring-1 ring-border transition after:absolute after:-inset-[5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-disabled:opacity-50"
			>
				<Camera class="size-4" aria-hidden="true" />
			</button>
		{/if}
	</span>
	<input
		bind:this={input}
		type="file"
		accept="image/jpeg,image/png,image/webp"
		class="sr-only"
		tabindex="-1"
		aria-hidden="true"
		onchange={picked}
	/>
</div>
<AvatarCropDialog bind:open={cropOpen} {file} status={saving.status} onconfirm={save} />
