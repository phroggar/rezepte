<script lang="ts">
	import { cubicOut } from 'svelte/easing';
	import Button from '#lib/components/ui/Button.svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { slide } from 'svelte/transition';
	import { ApiError } from '#lib/api/client.js';
	import {
		checkListText,
		importIntoShoppingList,
		importShoppingList,
		pastedLine,
		previewShoppingItems,
		previewShoppingList,
		type ShoppingList
	} from '#lib/api/shopping.js';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import Clock from '@lucide/svelte/icons/clock';
	import Info from '@lucide/svelte/icons/info';
	import ListChecks from '@lucide/svelte/icons/list-checks';
	import { tick, untrack } from 'svelte';
	import { AiText } from '#lib/components/import/ai-text.svelte.js';
	import PasteForm, {
		focusField,
		focusFieldOrDialog
	} from '#lib/components/import/PasteForm.svelte';
	import NoteWait from '#lib/components/scan/NoteWait.svelte';
	import PrivacyNote from '#lib/components/scan/PrivacyNote.svelte';
	import { narrow } from '#lib/ui/narrow.js';
	import ListPreview from '#lib/components/shopping/ListPreview.svelte';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import Input from '#lib/components/ui/Input.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { session } from '#lib/auth.svelte.js';
	import { load, save } from '#lib/storage.js';
	import { AiModels } from '#lib/scan/models.svelte.js';
	import { modelFor } from '#lib/scan/pages.svelte.js';
	import { addedIds } from '#lib/shopping/added.js';
	import { commitText, previewRows, type PreviewRow } from '#lib/shopping/preview.js';
	import { elapsedSince } from '#lib/scan/jobs.svelte.js';
	import { lateAfter } from '#lib/scan/run.js';
	import { failList, refusalAt } from '#lib/shopping/fail.js';
	import {
		aiReadings,
		hasCode,
		parseServerError,
		refusedWith
	} from '#lib/validation/server-errors.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';

	// One dialog for both ways text reaches a list: a new list from the
	// overview, or more items for the open list from its menu or the add
	// field's sparkle. More items, and a new list the AI writes, go through
	// a preview first (`ListPreview`); a pasted new list is its own preview.
	let {
		open = $bindable(false),
		mode,
		withAi = $bindable(null),
		ondone
	}: {
		open?: boolean;
		mode: { kind: 'new' } | { kind: 'add'; list: ShoppingList };
		/**
		 * Opened from the add field's sparkle: its text (may be empty), which
		 * the dialog takes on opening with the AI switched on.
		 */
		withAi?: string | null;
		/** The list as the server answered, and the ids of the items this paste added. */
		ondone: (list: ShoppingList, addedIds: string[]) => void;
	} = $props();

	/** The storage key of the AI choice adding last sent. */
	const AI_CHOICE = 'rezepte:list-add-ai';
	const DURATION = $derived(prefersReducedMotion.current ? 0 : 180);

	let text = $state('');
	let name = $state('');
	// The name is an override: the paste's "List:" line or the default name
	// fits most lists, so its field waits behind a toggle, and a name left in
	// it after closing the toggle again does not count.
	let naming = $state(false);
	async function openNaming() {
		naming = !naming;
		if (!naming) return;
		await tick();
		document.getElementById('list-import-name')?.focus();
	}
	let sending = $state(false);
	/** The text, the AI reading it, or its items to check. */
	let step = $state<'input' | 'wait' | 'preview'>('input');
	let rows = $state<PreviewRow[]>([]);
	/**
	 * What the preview was read from, the text and whether the AI read it,
	 * and the name its `List:` line gives a new list. Back on the text, the
	 * same text and switch return to these rows without asking again.
	 */
	let read = $state({ text: '', ai: false, name: '' });
	let adding = $state(false);
	let confirming = $state(false);
	/** Seconds the AI has been reading, for the wait's clock: from when the step turned to wait. */
	const waitStart = $derived(step === 'wait' ? Date.now() : null);
	const elapsed = elapsedSince(() => waitStart);
	/** What the AI took for the preview on show; null when it was not read by the AI. */
	let took = $state<number | null>(null);
	/** The model is writing as much as it can at once (`rate_limited`): calm, the text stays. */
	let full = $state(false);
	/** The text the AI found nothing in: calm too, as the model did its job. */
	let nothing = $state<string | null>(null);
	/**
	 * The AI failed on this text (no answer, an unreadable one, its own
	 * refusal): the same quiet box, never the field's error, since the text
	 * is fine and stays.
	 */
	let failed = $state<{ text: string; why: string; how: string } | null>(null);

	// The owner's models, read once the dialog first opens: with one, the
	// switch offers the AI, as on the recipe import's text side. A failed
	// read leaves the import as it was, and the next opening reads again.
	const models = new AiModels();
	$effect(() => {
		if (open) untrack(() => models.want(true));
	});
	// The sparkle's text carries over, and the AI reads it. A close with an
	// empty field lets go of that switch; the head's "Add several" opens an
	// empty field with the AI choice this device last sent (on until then).
	$effect(() => {
		if (!open) {
			untrack(() => {
				if (!text.trim()) ai.hand = null;
			});
			return;
		}
		if (withAi === null) {
			untrack(() => {
				if (mode.kind === 'add' && !text.trim()) ai.hand = load(AI_CHOICE) !== 'off';
			});
			return;
		}
		untrack(() => {
			if (withAi?.trim()) text = withAi;
			ai.hand = true;
			withAi = null;
		});
	});
	const ai = new AiText({
		model: () => (models.ai ? modelFor(models.ai, 'text') : null),
		text: () => text,
		judge: () => !check(text, pasteRule),
		check: checkListText
	});
	/** The preview still answers the text and switch: the submit goes back to it. */
	const kept = $derived(rows.length > 0 && text === read.text && ai.on === read.ai);
	// The text's rule is the endpoint's it goes to: the paste's, or the AI's.
	const pasteRule = $derived(mode.kind === 'add' ? rules.shopping.pasteInto : rules.shopping.paste);
	const textRule = $derived(mode.kind === 'add' || ai.on ? rules.shopping.preview : pasteRule);
	/** The service's refusal of a paste or a name, with the value it refused: a change clears it. */
	let refusal = $state<{
		text: string;
		name: string;
		on: 'text' | 'name';
		problem: Problem;
	} | null>(null);
	const textProblem = $derived(
		refusal?.on === 'text' && refusal.text === text ? refusal.problem : null
	);
	const nameProblem = $derived(
		refusal?.on === 'name' && refusal.name === name ? refusal.problem : null
	);

	// Closed, a new list forgets the paste, as the recipe import does: its
	// dialog lives in the layout for the whole visit. More items for a list
	// keep their text for the visit of the list page; the preview goes.
	// An answer still on its way (a model writes for a while) then belongs
	// to no opening: it must neither show its preview unasked nor its error
	// in the next one. The request is aborted too, so the model stops.
	let sent = 0;
	let request: AbortController | undefined;
	$effect(() => {
		if (open) return;
		sent++;
		request?.abort();
		sending = false;
		step = 'input';
		rows = [];
		confirming = false;
		if (mode.kind === 'new') text = '';
		name = '';
		naming = false;
		refusal = null;
		full = false;
		nothing = null;
		failed = null;
	});

	const app = (why: string, how: string): Problem => ({ kind: 'app', severity: 'error', why, how });

	/** The AI's failure on the text, in its words: the model's, never the member's text. */
	function aiFailure(err: unknown): { why: string; how: string } | null {
		if (!(err instanceof ApiError)) return null;
		// The model did not answer, by the service's code; a proxy that gave
		// up on a slow model answers 504 with none. The service's own 504
		// (`ai_timeout`) carries its code and is worded below.
		if (refusedWith(err, 'unreachable') || (err.status === 504 && !err.errors.length))
			return {
				why: m.ai_unreachable(),
				how: mode.kind === 'add' ? m.list_preview_failed_how() : m.list_import_ai_failed_how()
			};
		// The model's own failure (refused, timed out, cut off), in its words.
		const model = err.errors.find((e) => Object.hasOwn(aiReadings, e.code));
		const said = model ? parseServerError(model).problem : null;
		if (said?.why) return { why: said.why, how: said.how ?? '' };
		// The AI's answer held no list to read (prose, a table, too many or
		// too long lines): unreadable, never the member's text without items.
		if (err.status === 422 && hasCode(err.errors[0], 'no_items'))
			return { why: m.list_preview_unreadable_why(), how: m.list_preview_unreadable_how() };
		return null;
	}

	/** The service refuses a paste with a code at `body.text`; the catalog words it. */
	function refused(err: unknown): Pick<NonNullable<typeof refusal>, 'on' | 'problem'> | null {
		if (!(err instanceof ApiError) || err.status !== 422) return null;
		const first = err.errors[0];
		if (hasCode(first, 'too_many'))
			return {
				on: 'text',
				problem: app(m.list_import_too_many_why(), m.list_import_too_many_how())
			};
		if (hasCode(first, 'no_items'))
			return {
				on: 'text',
				problem: app(m.list_import_no_items_why(), m.list_import_no_items_how())
			};
		if (hasCode(first, 'line_too_long'))
			return {
				on: 'text',
				problem: app(
					m.list_import_line_too_long_why({ line: pastedLine(first.line ?? 1, text) }),
					m.list_import_line_too_long_how()
				)
			};
		// The schema's own limits, as every field shows them.
		const long = refusalAt(err, 'text', textRule, text);
		if (long) return { on: 'text', problem: { ...long, how: m.list_import_too_long_how() } };
		const named = refusalAt(err, 'name', rules.shopping.pasteName, name);
		return named && { on: 'name', problem: named };
	}

	/** The way back from the wait to the text, the request ended. */
	function stopReading() {
		sent++;
		request?.abort();
		sending = false;
		step = 'input';
		focusText();
	}

	/**
	 * Back on the text: the field by a fine pointer; on a touch screen, whose
	 * keyboard would cover the sheet, the dialog, or the notice's title with `notice`.
	 */
	async function focusText(notice = false) {
		await tick();
		focusFieldOrDialog('list-import-field', notice ? document.getElementById(NOTICE) : null);
	}
	const NOTICE = 'list-import-notice-title';

	/** Shows a refusal at the text, scrolled into view in the phone's sheet. */
	async function refuse(found: Pick<NonNullable<typeof refusal>, 'on' | 'problem'>) {
		refusal = { ...found, text, name };
		// In the phone's sheet a long paste pushes the bubble out of sight.
		await tick();
		document
			.getElementById(found.on === 'text' ? 'list-import-field-error' : 'list-import-name-error')
			?.scrollIntoView({ block: 'nearest' });
	}

	/**
	 * The service reads the text (the AI first, with the switch on) as items
	 * for `list`, or for a new list without one; nothing is added or created yet.
	 */
	async function preview(list: ShoppingList | null) {
		const written = ai.on;
		if (list && ai.model) save(AI_CHOICE, written ? 'on' : 'off');
		const mine = ++sent;
		request = new AbortController();
		if (written) step = 'wait';
		try {
			const answer = list
				? { name: '', items: await previewShoppingItems(list.id, text, written, request.signal) }
				: await previewShoppingList(text, written, request.signal);
			if (mine !== sent) return;
			if (answer.items.length === 0) {
				step = 'input';
				nothing = text;
				focusText(true);
				return;
			}
			rows = previewRows(answer.items);
			read = { text, ai: written, name: answer.name };
			took = written ? elapsed.current : null;
			step = 'preview';
			await tick();
			document.getElementById('list-preview-back')?.focus();
		} catch (err) {
			if (mine !== sent) return;
			step = 'input';
			if (written && refusedWith(err, 'rate_limited')) {
				full = true;
				focusText(true);
				return;
			}
			const said = written ? aiFailure(err) : null;
			if (said) {
				failed = { text, ...said };
				focusText(true);
				return;
			}
			const found = refused(err);
			if (found) await refuse(found);
			else failList(err, m.list_action_error());
		} finally {
			if (mine === sent) sending = false;
		}
	}

	/** A new list of the checked items, named as a paste names it, through the list import. */
	async function create() {
		if (adding) return;
		adding = true;
		// Closed meanwhile (Escape, then Discard): the list may exist, but the
		// dismissed dialog neither opens it nor says anything.
		const mine = sent;
		try {
			const list = await importShoppingList(
				commitText(rows),
				(naming && name.trim()) || read.name || undefined,
				m.list_import_default_name()
			);
			if (mine !== sent) return;
			open = false;
			ondone(list, []);
		} catch (err) {
			if (mine === sent) failList(err, m.lists_create_error());
		} finally {
			adding = false;
		}
	}

	/** Adds the checked items through the list import, so "Undo" takes back exactly them. */
	async function add(list: ShoppingList) {
		if (adding) return;
		adding = true;
		// Before the await: a live refetch must not hide what the import added.
		const before = { ...list, items: [...list.items] };
		const mine = sent; // closed meanwhile: as in `create`
		try {
			const answer = await importIntoShoppingList(list.id, commitText(rows));
			if (mine !== sent) return;
			open = false;
			text = '';
			ondone(answer, addedIds(before, answer, session.user?.id));
		} catch (err) {
			if (mine === sent) failList(err, m.list_action_error());
		} finally {
			adding = false;
		}
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (sending) return;
		// The verdict on the text decides where it goes: a submit before it waits.
		if (ai.pending) {
			sending = true;
			while (ai.pending) await ai.pending;
			sending = false;
			// Closed meanwhile: nothing is sent.
			if (!open) return;
		}
		// Over a limit the field says so already; nothing is sent.
		const over = check(text, textRule) || (naming && check(name, rules.shopping.pasteName));
		if (!text.trim() || sending || over) return;
		// Back from the preview with the text as it was read: its rows, picks
		// and edits are still the answer, so nothing is asked again.
		if (kept) {
			step = 'preview';
			await tick();
			document.getElementById('list-preview-back')?.focus();
			return;
		}
		sending = true;
		refusal = null;
		full = false;
		nothing = null;
		failed = null;
		// More items, and a list the owner's model writes, are checked first.
		if (mode.kind === 'add' || ai.on) return preview(mode.kind === 'add' ? mode.list : null);
		const mine = ++sent;
		request = new AbortController();
		try {
			const list = await importShoppingList(
				text,
				(naming && name.trim()) || undefined,
				m.list_import_default_name(),
				request.signal
			);
			if (mine !== sent) return;
			open = false;
			ondone(list, []);
		} catch (err) {
			if (mine !== sent) return;
			const found = refused(err);
			if (found) await refuse(found);
			else failList(err, m.lists_create_error());
		} finally {
			if (mine === sent) sending = false;
		}
	}
</script>

<!-- Where the text goes, in the foot as in every AI flow: the field's
     own mark says only "local". -->
{#snippet privacy()}
	{#if ai.on && ai.model && !kept}<PrivacyNote mode="text" model={ai.model} alone />{/if}
{/snippet}

<!-- Closing the preview (Cancel, Escape, the handle, the backdrop) asks
     first: no job keeps it. Closing the wait goes back to the text, as its
     "Cancel" does. -->
<ResponsiveDialog
	bind:open={
		() => open,
		(next) => {
			if (next || step === 'input') open = next;
			else if (step === 'wait') stopReading();
			else confirming = true;
		}
	}
	onOpenAutoFocus={focusField('list-import-field', { touch: false })}
>
	{#if step === 'preview'}
		{@const list = mode.kind === 'add' ? mode.list : null}
		<ListPreview
			{list}
			bind:rows
			ai={read.ai}
			{took}
			model={ai.model}
			text={read.text}
			busy={adding}
			onback={() => {
				step = 'input';
				focusText();
			}}
			oncancel={() => (confirming = true)}
			onadd={() => (list ? add(list) : create())}
		/>
	{:else}
		{@const waiting = step === 'wait'}
		<PasteForm
			bind:value={text}
			onsubmit={submit}
			title={mode.kind === 'add'
				? m.list_add_text_title({ name: mode.list.name })
				: m.list_import_title()}
			lead={waiting
				? m.list_preview_wait_lead()
				: mode.kind === 'new'
					? m.list_import_lead()
					: ai.on
						? m.list_add_text_lead_ai()
						: m.list_add_text_lead()}
			error={null}
			rule={textRule}
			problem={textProblem}
			copy={{ tooLong: m.list_import_too_long_how() }}
			fieldId="list-import-field"
			fieldLabel={m.list_import_field_label()}
			placeholder={mode.kind === 'add' ? m.list_add_text_example() : m.list_import_example()}
			rows={6}
			disabled={sending}
			cancelLabel={m.common_cancel()}
			oncancel={() => (waiting ? stopReading() : (open = false))}
			submitLabel={kept
				? m.refine_review_title()
				: mode.kind === 'add'
					? m.list_add_text_submit()
					: m.import_submit()}
			aiSubmitLabel={kept ? m.refine_review_title() : undefined}
			submitIcon={kept ? ListChecks : undefined}
			canSubmit={!!text.trim() && !sending}
			busy={sending}
			kind={mode.kind === 'add' ? 'list-add' : 'list'}
			{ai}
			actions={!waiting}
			note={ai.on && ai.model && !kept ? privacy : undefined}
		>
			{#snippet children(field, row, help)}
				<!-- Calm, not an error, as the scan's full model: the text is fine
				     and stays, whatever the AI did with it. The status region is
				     there before its words, so they are announced. -->
				{@const shown = full || nothing === text || failed?.text === text}
				<div
					role="status"
					data-list-busy={full || undefined}
					data-list-nothing={(!full && nothing === text) || undefined}
					data-list-failed={(shown && !full && nothing !== text) || undefined}
					class={shown ? 'mt-3' : undefined}
				>
					{#if full}
						<!-- No "reading another recipe": the slot is the instance's,
						     and a member's scan or another list may hold it. -->
						<Notice
							icon={Clock}
							title={m.ai_busy()}
							titleId={NOTICE}
							text="{ai.model?.local
								? `${m.list_preview_busy_local()} `
								: ''}{m.list_preview_busy_kept()}"
						/>
					{:else if nothing === text}
						<Notice
							icon={Info}
							title={m.list_preview_nothing_why()}
							titleId={NOTICE}
							text={mode.kind === 'add'
								? m.list_preview_nothing_how()
								: m.list_import_nothing_how()}
						/>
					{:else if shown && failed}
						<Notice
							icon={CircleAlert}
							alert
							title={failed.why}
							titleId={NOTICE}
							text={failed.how}
						/>
					{/if}
				</div>
				{#if waiting}
					<!-- The refine's wait for a note; set in on a computer for the halo's room. -->
					<NoteWait
						text={text.trim()}
						status={mode.kind === 'add'
							? m.list_preview_wait_status()
							: m.list_import_wait_status()}
						seconds={elapsed.current}
						model={ai.model}
						class="mt-4 md:mx-3"
					>
						<div class="space-y-2 text-body-sm text-pretty text-text-muted">
							<p aria-live="polite">
								{#if ai.model && elapsed.current >= lateAfter(ai.model.local)}
									{ai.model.local
										? m.list_preview_wait_late_local()
										: m.list_preview_wait_late_cloud()}
								{:else}
									{ai.model?.local ? m.scan_wait_local() : m.list_preview_wait_cloud()}
								{/if}
							</p>
							<p>{m.list_preview_wait_after()}</p>
						</div>
					</NoteWait>
				{:else}
					{@render field()}
				{/if}
				{#if mode.kind === 'new' && !waiting}
					<div class="mt-2 flex justify-end">
						<Button
							aria-expanded={naming}
							aria-controls="list-import-naming"
							onclick={openNaming}
							variant="text"
							size="sm"
						>
							{m.list_import_name_toggle()}
							<ChevronDown
								class="size-3.5 transition-transform motion-reduce:transition-none {naming
									? 'rotate-180'
									: ''}"
								aria-hidden="true"
							/>
						</Button>
					</div>
					{#if naming}
						<div
							id="list-import-naming"
							transition:slide={{ duration: DURATION, easing: cubicOut }}
							class="pt-1"
						>
							<Input
								id="list-import-name"
								label={m.list_import_name_label()}
								autocomplete="off"
								rule={rules.shopping.pasteName}
								problem={nameProblem}
								bind:value={name}
							/>
						</div>
					{/if}
				{/if}
				<!-- The tip stays out of a wait and of a refusal's way. -->
				{#if !waiting && (mode.kind === 'new' || !(textProblem || full || nothing === text || failed?.text === text))}
					<div class="mt-4">{@render help()}</div>
				{/if}
				{#if waiting}
					<!-- The refine's wait foot without its "Let it run": a list write
					     cannot go on behind a closed dialog. Where the text goes is the
					     chip's on the quote, as on every wait: no line. -->
					<div class="mt-auto flex items-center justify-end pt-3 max-md:pb-1 md:mx-3 md:pt-5">
						<Button variant="cancel" onclick={stopReading} class="max-md:flex-1"
							>{m.common_cancel()}</Button
						>
					</div>
				{:else}
					{#if !narrow.current}<div class="mt-4">{@render privacy()}</div>{/if}
					{@render row()}
				{/if}
			{/snippet}
		</PasteForm>
	{/if}
</ResponsiveDialog>

<ConfirmDialog
	bind:open={confirming}
	title={m.refine_confirm_title()}
	text={m.refine_confirm_text()}
	confirmLabel={m.refine_review_discard()}
	cancelLabel={m.refine_confirm_keep()}
	destructive
	onconfirm={() => (open = false)}
/>
