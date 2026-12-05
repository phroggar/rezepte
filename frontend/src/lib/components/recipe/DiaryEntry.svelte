<script lang="ts">
	import { tick } from 'svelte';
	import { DropdownMenu } from 'bits-ui';
	import MenuContent from '#lib/components/ui/MenuContent.svelte';
	import MenuItem from '#lib/components/ui/MenuItem.svelte';
	import MenuSeparator from '#lib/components/ui/MenuSeparator.svelte';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { toast } from 'svelte-sonner';
	import { commentImageUrl, type Comment } from '#lib/api/comments.js';
	import Button from '#lib/components/ui/Button.svelte';
	import SaveButton from '#lib/components/ui/SaveButton.svelte';
	import { Save } from '#lib/ui/save.svelte.js';
	import PersonMark from '#lib/components/ui/PersonMark.svelte';
	import { uploadErrorMessage } from '#lib/images/pick.js';
	import { bodyProblem, entryTime, photosRefused, sendable } from '#lib/recipe/diary.js';
	import { stagePhotos, unstage, type PendingPhoto } from '#lib/recipe/photos.js';
	import { userColorClasses } from '#lib/user/color.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { m } from '#lib/paraglide/messages.js';
	import DiaryField from './DiaryField.svelte';
	import DiaryPhotos from './DiaryPhotos.svelte';
	import PhotoCollage from './PhotoCollage.svelte';

	let {
		entry,
		recipeId,
		title,
		onsave,
		ondelete,
		onopenphoto
	}: {
		/** `canEdit` means the signed-in member wrote it: right-aligned, in their own color. */
		entry: Comment;
		recipeId: string;
		/** The recipe's title, for the lightbox. */
		title: string;
		/** Saves a new body and the full set of photos; rejects when the save failed. */
		onsave: (body: string, imageIds: string[]) => Promise<void>;
		ondelete: () => void;
		/** Opens the lightbox on this entry's photo `index`. */
		onopenphoto: (index: number) => void;
	} = $props();

	const mine = $derived(entry.canEdit);
	// Every entry on its writer's paper, like notes from different people
	// in the kitchen; a former member's stays plain.
	const paper = $derived(
		entry.author ? userColorClasses(entry.author.color) : 'bg-surface-elevated'
	);

	// Editing swaps this bubble for the composer, prefilled, in place.
	let editing = $state(false);
	let draft = $state('');
	// The server's refusal of the text sent; gone once the text changes.
	let refusal = $state<{ body: string; problem: Problem } | null>(null);
	let photos = $state<PendingPhoto[]>([]);
	const saving = new Save();
	const busy = $derived(saving.status !== 'idle');
	let progress = $state<{ n: number; count: number } | null>(null);
	let field = $state<HTMLTextAreaElement>();
	let trigger = $state<HTMLButtonElement | null>(null);
	// Set when "Edit" closes the menu, so the menu does not hand focus
	// back to its trigger - the trigger is about to go, the field takes it.
	let editChosen = false;

	function startEdit() {
		editChosen = true;
		draft = entry.body;
		refusal = null;
		saving.reset();
		photos = entry.images.map((image) => ({
			key: image.id,
			preview: commentImageUrl(recipeId, image.id, 'thumb'),
			width: image.width,
			height: image.height,
			progress: 1,
			staged: image
		}));
		editing = true;
	}

	async function closeMenu(event: Event) {
		if (!editChosen) return;
		editChosen = false;
		event.preventDefault();
		await tick();
		field?.focus();
	}

	async function stopEdit() {
		editing = false;
		await tick();
		trigger?.focus();
	}

	/** Save, and the retry of a failed photo: uploads what is not up yet, then saves. */
	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (busy || !sendable(draft)) return;
		const sent = draft;
		try {
			await saving.run(async () => {
				const ids = await stagePhotos(recipeId, photos, (n, count) => (progress = { n, count }));
				progress = null;
				await onsave(sent, ids);
			});
			await stopEdit();
		} catch (error) {
			// A failed save has been toasted by the caller; the draft stays for another try.
			const refused = progress ? null : bodyProblem(error, sent);
			if (progress) toast.error(uploadErrorMessage(error));
			// The text: said on the field.
			else if (refused) refusal = { body: sent, problem: refused };
			// A picked photo's staged copy is gone; the next Save uploads them again.
			else if (photosRefused(error)) unstage(photos);
		} finally {
			progress = null;
		}
	}
</script>

<!-- The list item is the diary's, which moves it in and out. -->
<div class="flex items-end gap-2.5 {mine ? 'flex-row-reverse' : ''}">
	{#if entry.author}
		<PersonMark person={entry.author} size="sm" />
	{:else}
		<!-- A former member: an empty circle drawn in the leader's dots. -->
		<span
			aria-hidden="true"
			class="size-7 shrink-0 rounded-full border-2 border-dotted border-handle"
		></span>
	{/if}
	{#if editing}
		<form class="flex min-w-0 flex-1 flex-wrap items-end gap-2" onsubmit={save}>
			<DiaryField
				bind:value={draft}
				bind:element={field}
				label={m.diary_edit_label()}
				problem={refusal?.body === draft ? refusal.problem : null}
				readonly={busy}
				oncancel={busy ? undefined : stopEdit}
			/>
			<!-- Cancel drops the picked files; after a failed Save some may be up
			     already, and the sweep takes those. While a save runs it waits. -->
			<DiaryPhotos bind:photos {busy} {title} />
			<div class="ml-auto flex gap-2">
				<Button variant="cancel" disabled={busy} onclick={stopEdit}>{m.common_cancel()}</Button>
				<SaveButton
					type="submit"
					status={saving.status}
					savingLabel={progress
						? m.diary_sending_photo({ n: progress.n, count: progress.count })
						: undefined}
					disabled={saving.idle && !sendable(draft)}
					class="whitespace-nowrap"
				/>
			</div>
		</form>
	{:else}
		<div
			class="max-w-[82%] min-w-0 rounded-2xl diary-paper px-4 pt-1.5 pb-2 shadow-card {paper} {entry
				.images.length
				? 'w-full md:w-auto'
				: ''}"
		>
			<div
				class="flex flex-wrap items-center gap-x-1.5 text-micro leading-[26px] {entry.author
					? ''
					: 'text-text-muted'}"
			>
				{#if !mine}
					<span class="font-semibold {entry.author ? '' : 'text-text'}"
						>{entry.author?.displayName ?? m.diary_former_member()}</span
					>
					<span aria-hidden="true">·</span>
				{/if}
				<time datetime={entry.createdAt}>{entryTime(entry.createdAt)}</time>
				{#if entry.editedAt}<span>· {m.diary_edited()}</span>{/if}
				{#if entry.new}
					<span class="size-2 rounded-full bg-primary" aria-hidden="true"></span>
					<span class="sr-only">{m.diary_new()}</span>
				{/if}
				{#if entry.canEdit || entry.canDelete}
					<DropdownMenu.Root>
						<DropdownMenu.Trigger
							bind:ref={trigger}
							aria-label={m.diary_entry_menu()}
							class="relative -my-1 -mr-2 ml-auto rounded-full p-1 after:absolute after:-inset-y-2.5 after:right-0 after:-left-5 focus-visible:outline-2 focus-visible:outline-primary"
						>
							<Ellipsis class="size-4" aria-hidden="true" />
						</DropdownMenu.Trigger>
						<MenuContent sideOffset={4} align="end" onCloseAutoFocus={closeMenu} class="w-44">
							{#if entry.canEdit}
								<MenuItem onSelect={startEdit}>
									<Pencil class="size-4" aria-hidden="true" />
									{m.diary_edit()}
								</MenuItem>
							{/if}
							{#if entry.canDelete}
								{#if entry.canEdit}<MenuSeparator />{/if}
								<MenuItem onSelect={ondelete} variant="destructive">
									<Trash2 class="size-4" aria-hidden="true" />
									{m.common_delete()}
								</MenuItem>
							{/if}
						</MenuContent>
					</DropdownMenu.Root>
				{/if}
			</div>
			<!-- 26px lines: the rule spacing of `diary-paper`. -->
			<p
				class="font-display text-card-sm leading-[26px] wrap-anywhere hyphens-auto whitespace-pre-wrap italic"
			>
				{entry.body}
			</p>
			{#if entry.images.length}
				{@const count = entry.images.length}
				<!-- The collage fills the bubble on phones and is 24rem from md up, where the
				     bubble grows with its text. The large cell of one or three gets the detail. -->
				<div class="mt-1.5 mb-0.5">
					<PhotoCollage
						photos={entry.images.map((image, index) => ({
							key: image.id,
							src: commentImageUrl(
								recipeId,
								image.id,
								count === 1 || (count === 3 && index === 0) ? 'detail' : 'thumb'
							),
							width: image.width,
							height: image.height
						}))}
						onopen={onopenphoto}
					/>
				</div>
			{/if}
		</div>
	{/if}
</div>
