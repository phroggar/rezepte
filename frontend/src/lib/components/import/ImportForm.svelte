<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import { onDestroy, tick, untrack } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fade, slide } from 'svelte/transition';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import {
		createDraft,
		draftFailure,
		fetchDraftPhoto,
		type DraftFailure,
		type RecipeDraft
	} from '#lib/api/drafts.js';
	import { TOGGLE } from '#lib/components/editor/link-list.js';
	import AiInstruction from '#lib/components/import/AiInstruction.svelte';
	import PasteForm from '#lib/components/import/PasteForm.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { importDialog } from '#lib/import.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { putDraft } from '#lib/recipe/draft.js';
	import { detectInput } from '#lib/recipe/import-input.js';
	import { codePoints, sentLength } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { serverProblems } from '#lib/validation/server-errors.js';

	let {
		ondone,
		admin
	}: {
		ondone: () => void;
		admin: boolean;
	} = $props();

	let raw = $state('');
	let reading = $state(false);
	let failure = $state<DraftFailure | null>(null);
	/** Set when a page had no recipe: the text pasted next keeps it as source. */
	let fallback = $state<{ url: string; host: string } | null>(null);
	let duplicate = $state<RecipeDraft | null>(null);
	// A link or text the server refused by its schema (too long, say), on
	// the field until the field changes.
	let refusal = $state<{ raw: string; problem: Problem } | null>(null);
	const refused = $derived(refusal?.raw === raw ? refusal.problem : null);

	const input = $derived(detectInput(raw));
	const rule = $derived(input.kind === 'link' ? rules.recipeImport.url : rules.recipeImport.text);
	const overLimit = $derived(sentLength(raw) > (rule.maxLength ?? Infinity));
	// The example shows whole in the empty field, as the list import's does,
	// and text keeps that height; a link needs three lines.
	const placeholder = $derived(`${m.import_field_placeholder()}\n\n${m.import_example()}`);
	const fieldRows = $derived(input.kind === 'link' ? 3 : placeholder.split('\n').length);
	const readingHost = $derived(input.kind === 'link' ? input.host : null);
	// The example sits behind its toggle only while text is in: the empty
	// field shows it as placeholder, and a link needs none. Writable, and
	// closed again whenever the field starts or stops holding text: an
	// assignment holds until isText changes, which re-runs the derivation.
	const isText = $derived(input.kind === 'text');
	let exampleOpen = $derived.by(() => {
		void isText;
		return false;
	});

	// Closing the dialog while it reads cancels the reading: no draft, no
	// navigation, no error toast. At once, not when the form unmounts after
	// the dialog's fade-out, so an answer in between is dropped too. One
	// controller per read: a dialog reopened during the fade-out keeps this
	// form, and its next read must not start out aborted.
	let reads = new AbortController();
	function startRead(): AbortSignal {
		reads.abort();
		reads = new AbortController();
		return reads.signal;
	}
	$effect(() => {
		if (!importDialog.open) reads.abort();
	});
	onDestroy(() => reads.abort());

	async function focusField() {
		// Re-enabled only now: a disabled field drops its focus.
		await tick();
		document.getElementById('import-field')?.focus();
	}

	// A shared link arrives in the field and waits there for the member to
	// press the button, whether the form mounts for it or is already open,
	// even mid-read: that read gives way to the new link.
	$effect(() => {
		const shared = importDialog.prefill;
		if (!shared) return;
		untrack(() => {
			importDialog.prefill = '';
			reads.abort();
			duplicate = null;
			failure = null;
			fallback = null;
			raw = shared;
			reading = false;
			void focusField();
		});
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		await read();
	}

	async function read() {
		// Over its limit the field says so already; nothing is sent.
		if (input.kind === 'empty' || reading || overLimit) return;
		reading = true;
		failure = null;
		// A new link is a new source; the old one stays only for text.
		if (input.kind === 'link') fallback = null;
		const signal = startRead();
		try {
			const draft = await createDraft(
				input.kind === 'link' ? { url: input.url } : { text: input.text },
				signal
			);
			// The service drops a source over its limit; so does the import.
			if (
				input.kind === 'text' &&
				fallback &&
				codePoints(fallback.url) <= (rules.recipe.sourceUrl.maxLength ?? Infinity)
			) {
				draft.recipe.sourceUrl = fallback.url;
			}
			if (draft.duplicate) {
				duplicate = draft;
				return;
			}
			await open(draft, signal);
			return;
		} catch (error) {
			if (signal.aborted) return;
			const reason = draftFailure(error);
			const problem = reason ? null : schemaProblem(error);
			if (problem) {
				refusal = { raw, problem };
			} else if (!reason) {
				// 401 already redirects to the login page (see #lib/api/client).
				if (!isSignedOut(error)) toast.error(m.import_error());
			} else {
				failure = reason;
				if (reason === 'no_recipe' && input.kind === 'link') {
					fallback = { url: input.url, host: input.host };
					raw = '';
				}
			}
		} finally {
			// Not when a newer read (a share into the open dialog) took over.
			if (reads.signal === signal) reading = false;
		}
		await focusField();
	}

	/** A 422 by the schema on what was sent: the length of the link or the text. */
	function schemaProblem(error: unknown): Problem | null {
		if (!(error instanceof ApiError) || error.status !== 422 || input.kind === 'empty') return null;
		const sent = input.kind === 'link' ? input.url : input.text;
		return (
			serverProblems(
				error.errors,
				(path) => (path === 'url' || path === 'text' ? 'field' : null),
				{ field: rule },
				{ field: sent }
			).field ?? null
		);
	}

	async function open(draft: RecipeDraft, signal: AbortSignal) {
		let photos: File[] = [];
		let photoFailed = false;
		if (draft.photo) {
			try {
				photos = [await fetchDraftPhoto(draft.photo.href, signal)];
			} catch {
				photoFailed = true;
			}
		}
		if (signal.aborted || !importDialog.open) return;
		// Also from /recipes/new itself: the navigation lets an editor with
		// unsaved changes ask first (RecipeForm's leave guard), and its
		// "Keep editing" drops the draft again.
		putDraft({ draft, photos, photoFailed });
		ondone();
		await goto(resolve('/recipes/new'));
	}

	async function importAnyway() {
		if (!duplicate || reading) return;
		reading = true;
		const signal = startRead();
		try {
			await open(duplicate, signal);
		} finally {
			// A share may have started a newer read meanwhile; it owns the flag.
			if (reads.signal === signal) reading = false;
		}
	}

	async function backToField() {
		duplicate = null;
		await focusField();
	}

	const DURATION = $derived(prefersReducedMotion.current ? 0 : 180);
	const failureText = $derived(
		failure === 'no_recipe'
			? m.import_failed_no_recipe({ host: fallback?.host ?? '' })
			: failure === 'unreachable'
				? m.import_failed_unreachable()
				: failure
					? m.import_failed_no_recipe_in_text()
					: null
	);

	const chip = 'rounded-pill bg-accent px-2.5 py-0.5 font-semibold text-accent-foreground';
</script>

{#snippet readingLine()}
	<LoaderCircle class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
	{readingHost ? m.import_reading({ host: readingHost }) : m.import_reading_text()}
{/snippet}

<PasteForm
	bind:value={raw}
	onsubmit={submit}
	title={m.import_title()}
	lead={m.import_lead()}
	error={failureText}
	{rule}
	problem={refused}
	fieldId="import-field"
	fieldLabel={m.import_field_label()}
	{placeholder}
	rows={fieldRows}
	disabled={reading}
	cancelLabel={m.import_cancel()}
	oncancel={ondone}
	submitLabel={m.import_submit()}
	canSubmit={input.kind !== 'empty' && !reading}
	actions={!duplicate?.duplicate}
>
	{#snippet children(field, row)}
		<!-- Each side of the swap fades in as a whole; the one it replaces goes
	     at once, so the two never stand in the sheet together. -->
		{#if duplicate?.duplicate}
			{@const found = duplicate.duplicate}
			<div in:fade={{ duration: DURATION }}>
				<div class="mt-4 rounded-md bg-accent px-3 py-2.5 text-body-sm text-accent-foreground">
					<p>
						{m.import_duplicate()}
						<strong>{found.title}</strong> · {m.import_duplicate_by({
							name: found.createdBy.displayName
						})}
					</p>
				</div>
				<p class="mt-2 flex min-h-6 items-center gap-1.5 text-caption text-text-muted">
					{#if reading}
						{@render readingLine()}
					{/if}
				</p>
				<!-- On a phone the buttons stack full width, Import anyway on top. -->
				<div class="mt-2 flex justify-end gap-2 max-md:flex-col-reverse">
					<Button
						variant="ghost"
						onclick={backToField}
						disabled={reading}
						class="max-md:h-12 max-md:w-full md:mr-auto"
					>
						{m.import_duplicate_back()}
					</Button>
					<Button
						variant="secondary"
						href={resolve('/recipes/[slug]', { slug: found.slug })}
						onclick={ondone}
						class="max-md:h-12 max-md:w-full"
					>
						{m.import_duplicate_view()}
					</Button>
					<Button
						variant="primary"
						onclick={importAnyway}
						disabled={reading}
						class="max-md:h-12 max-md:w-full"
					>
						{m.import_duplicate_anyway()}
					</Button>
				</div>
			</div>
		{:else}
			<div in:fade={{ duration: DURATION }}>
				{@render field()}
				<div class="mt-2 flex flex-wrap items-center gap-x-3">
					<p class="flex min-h-6 flex-wrap items-center gap-1.5 text-caption text-text-muted">
						{#if reading}
							{@render readingLine()}
						{:else}
							{#if input.kind === 'link'}
								<span class={chip}>{m.import_detected_link()}</span>
								{m.import_detected_link_host({ host: input.host })}
							{:else if input.kind === 'text'}
								<span class={chip}>{m.import_detected_text()}</span>
							{/if}
							{#if fallback && input.kind !== 'link'}
								<span class={input.kind === 'empty' ? '' : 'ml-2'}>{m.import_source()}</span>
								<span class={chip}>{fallback.host}</span>
							{/if}
						{/if}
					</p>
					<!-- Opens like the editor's suggestion lines. -->
					{#if isText}
						<button
							type="button"
							aria-expanded={exampleOpen}
							aria-controls="import-example"
							onclick={() => (exampleOpen = !exampleOpen)}
							class="ml-auto {TOGGLE}"
						>
							{m.import_example_toggle()}
							<ChevronDown
								class="size-3.5 transition-transform motion-reduce:transition-none {exampleOpen
									? 'rotate-180'
									: ''}"
								aria-hidden="true"
							/>
						</button>
					{/if}
				</div>
				{#if exampleOpen}
					<div
						transition:slide={{ duration: DURATION, easing: cubicOut }}
						id="import-example"
						class="mt-1 border-t border-dashed border-border pt-2.5 text-caption text-text-muted"
					>
						<p class="mb-1.5 text-label font-bold uppercase">{m.import_example_label()}</p>
						<p
							class="rounded-md border border-border bg-surface-elevated px-3 py-2.5 whitespace-pre-line text-text"
						>
							{m.import_example()}
						</p>
						<p class="mt-1.5">{m.import_example_note()}</p>
					</div>
				{/if}
				<div class="mt-2">
					<AiInstruction kind="recipe" />
				</div>
				{@render row()}
			</div>
		{/if}

		{#if admin}
			<div
				class="mt-4 flex items-start justify-between gap-2 border-t border-border pt-3 text-caption text-text-muted"
			>
				<p>
					{m.import_zip_hint()}
					<!-- Resolved; the rule only loses track of it once `#import` follows. -->
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a
						href={`${resolve('/settings/transfer')}#import`}
						onclick={ondone}
						class="font-semibold whitespace-nowrap text-primary">{m.import_zip_link()}</a
					>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</p>
				<span
					class="shrink-0 rounded-pill bg-accent px-2 text-label font-bold text-accent-foreground uppercase"
					>{m.import_admin_tag()}</span
				>
			</div>
		{/if}
	{/snippet}
</PasteForm>
