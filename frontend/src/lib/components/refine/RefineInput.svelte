<script lang="ts" module>
	import type { ScanFailure } from '#lib/api/scan.js';
	import { m } from '#lib/paraglide/messages.js';
	import type { RefineSent } from '#lib/recipe/refine.svelte.js';
	import { REASONS } from '#lib/scan/reasons.js';

	/**
	 * What the input says above the field: a failed or empty answer, one of
	 * only unreadable lines, photos that seem to show another recipe, photos
	 * without a note that hold nothing the recipe lacks (`empty-pages`), pages
	 * read as nothing, a full model.
	 */
	export type InputNotice =
		ScanFailure | 'nothing' | 'other-recipe' | 'empty-pages' | 'unreadable' | 'unread-pages';

	/** An answer that changes nothing: the same input would bring it again. */
	export const emptyAnswer = (notice: InputNotice | null) =>
		notice === 'nothing' || notice === 'other-recipe' || notice === 'empty-pages';

	/**
	 * What a send asks, as one string: the note, and on the photo side the
	 * scan mode and the pages with their regions. An empty answer refuses only
	 * the same again.
	 */
	export const sentKey = ({
		side,
		note,
		scanMode,
		pages
	}: Omit<RefineSent, 'pages'> & {
		pages: Pick<RefineSent['pages'][number], 'id' | 'region'>[];
	}) =>
		JSON.stringify(
			side === 'photo' ? [note, scanMode, pages.map((page) => [page.id, page.region])] : [note]
		);

	/** The card over the field: `busy` and `info` are calm, `alert` a failure. */
	export type NoticeCard = { tone: 'busy' | 'info' | 'alert'; title: string; text: string };

	/**
	 * The card for the last try's end, or for a model's room taken now: a
	 * title, one sentence on the way on and one that the input is kept. The
	 * retry is the button's, never the card's. "The photo" is offered only
	 * when an image model is set up. `pages` is how many photos were sent:
	 * one photo is named in the singular. `title` is the recipe's.
	 */
	export function noticeCard(
		notice: InputNotice | null,
		busy: 'refine' | 'scan' | 'other' | null,
		{
			photo,
			local,
			canPhoto,
			pages,
			title
		}: {
			photo: boolean;
			local: boolean;
			canPhoto: boolean;
			pages: number;
			title: string;
		}
	): NoticeCard | null {
		const one = photo && pages === 1;
		const kept = !photo
			? m.refine_kept_note()
			: one
				? m.refine_kept_photo()
				: m.refine_kept_photos();
		const card = (tone: NoticeCard['tone'], title: string, body: string) => ({
			tone,
			title,
			text: `${body} ${kept}`
		});
		if (busy || notice === 'busy')
			return card(
				'busy',
				m.ai_busy(),
				busy === 'refine'
					? m.refine_busy_refine()
					: busy === 'scan'
						? m.refine_busy_scan()
						: m.refine_busy_other()
			);
		switch (notice) {
			case null:
				return null;
			case 'nothing':
				return card('info', m.refine_nothing_title(), m.refine_nothing_text());
			// Their actions say what comes next, and the photos stay: no kept sentence.
			case 'other-recipe':
				return {
					tone: 'info',
					title: m.refine_nothing_taken_title(),
					text: m.refine_other_recipe_text({ title })
				};
			case 'empty-pages':
				return {
					tone: 'info',
					title: m.refine_nothing_taken_title(),
					text: pages === 1 ? m.refine_empty_page_text() : m.refine_empty_pages_text()
				};
			case 'unread-pages':
				return card(
					'alert',
					one ? m.refine_unread_pages_title_one() : m.refine_unread_pages_title(),
					canPhoto ? m.refine_unread_pages() : m.refine_unread_pages_text_only()
				);
			case 'unreadable':
				return card(
					'alert',
					m.refine_unreadable_title(),
					photo ? m.refine_unreadable_photo() : m.refine_unreadable_text()
				);
			default: {
				const [why, how] = REASONS[notice].refine?.({ photo, one, local }) ?? [
					m.refine_start_title(),
					m.refine_start_text()
				];
				return card('alert', why, how);
			}
		}
	}
</script>

<script lang="ts">
	import { tick } from 'svelte';
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import Clock from '@lucide/svelte/icons/clock';
	import Info from '@lucide/svelte/icons/info';
	import PencilLine from '@lucide/svelte/icons/pencil-line';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import ScanLine from '@lucide/svelte/icons/scan-line';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import type { ScanMode } from '#lib/api/scan.js';
	import ImportForm from '#lib/components/import/ImportForm.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import Textarea from '#lib/components/ui/Textarea.svelte';
	import { focusFieldOrDialog } from '#lib/components/import/PasteForm.svelte';
	import type { AiModels } from '#lib/scan/models.svelte.js';
	import { modelFor, type ScanPages } from '#lib/scan/pages.svelte.js';
	import { narrow } from '#lib/ui/narrow.js';
	import { check } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';

	// The refine dialog's input: the import's own form (`ImportForm`), its
	// text side the note, its photo side the pages with an optional note,
	// without the link, the AI switch and the duplicate check. A failed
	// answer, an empty one or a full model is said in a card over the field,
	// which keeps what was sent.
	let {
		side = $bindable(),
		text = $bindable(),
		photoNote = $bindable(),
		scanMode = $bindable(),
		scan,
		models,
		notice,
		stale = null,
		busy,
		saveFirst,
		title,
		onsubmit,
		onimport,
		ondiscard,
		oncancel
	}: {
		side: 'text' | 'photo';
		text: string;
		photoNote: string;
		scanMode: ScanMode | null;
		scan: ScanPages;
		models: AiModels;
		/** Over the field: what the last try ended in. */
		notice: InputNotice | null;
		/** What an empty answer came back for (`sentKey`): the submit waits for another. */
		stale?: string | null;
		/** The model's room is taken: by a refine or a scan of the member's, or by others. */
		busy: 'refine' | 'scan' | 'other' | null;
		/** A draft with queued photos is saved before the AI starts. */
		saveFirst: boolean;
		/** The recipe's title, as the card names it. */
		title: string;
		onsubmit: () => void;
		/** Scans the photos as a new recipe; absent when the input holds none. */
		onimport?: () => void;
		/** Lets go of an answer kept for its card, the card with it; absent when none is kept. */
		ondiscard?: () => void;
		oncancel: () => void;
	} = $props();

	const photo = $derived(side === 'photo');
	const mode = $derived<ScanMode>(photo ? (scanMode ?? 'photo') : 'text');
	const model = $derived(models.ai ? modelFor(models.ai, mode) : null);

	const note = $derived((photo ? photoNote : text).trim());
	// The same input brings the same empty answer: only a changed note, scan
	// mode or page is sent.
	const unchanged = $derived(
		emptyAnswer(notice) &&
			stale !== null &&
			sentKey({ side, note, scanMode: mode, pages: scan.pages }) === stale
	);
	const overLimit = $derived(
		!!check(photo ? photoNote : text, rules.refineNote) && (photo ? photoNote : text) !== ''
	);
	const canSubmit = $derived(
		busy === null &&
			!overLimit &&
			!!model &&
			!unchanged &&
			(photo ? scan.pages.length > 0 && !scan.pending : text.trim() !== '')
	);
	// Pages read as nothing in text mode: one tap tries again with "The photo".
	const toPhoto = $derived(
		notice === 'unread-pages' && photo && mode === 'text' && !!models.ai?.image
	);
	// After a failure the submit tries again; after an empty answer it waits for a new note.
	const retry = $derived(!saveFirst && !!notice && !emptyAnswer(notice));
	const submitLabel = $derived(
		saveFirst
			? m.refine_input_save_first()
			: toPhoto
				? m.refine_input_retry_photo()
				: retry
					? m.refine_input_retry()
					: m.refine_input_submit()
	);
	const shownCard = $derived(
		noticeCard(notice, busy, {
			photo,
			local: !!model?.local,
			canPhoto: !!models.ai?.image,
			pages: scan.pages.length,
			title
		})
	);

	// On the text side the field is right below the card, and has the focus;
	// after "nothing" the note already has it: no button to it.
	const toAddNote = $derived(
		photo && (notice === 'other-recipe' || notice === 'empty-pages') && shownCard?.tone === 'info'
	);

	/**
	 * The way on is a note: the field takes the focus, its text kept. Unless
	 * `tapped` for, a touch screen focuses `instead` or the dialog (`focusFieldOrDialog`).
	 */
	async function toNote(tapped = false, instead?: HTMLElement | null) {
		await tick();
		const id = photo ? 'refine-photo-note' : 'refine-field';
		// Back from the wait the photo side mounts its parts lazily (`ImportForm`'s
		// `side`): its note comes a few frames later.
		// ponytail: polls 30 frames, an attachment on the note if that ever falls short.
		for (let i = 0; i < 30 && !document.getElementById(id); i++)
			await new Promise((done) => requestAnimationFrame(done));
		const field = document.getElementById(id);
		if (!(field instanceof HTMLTextAreaElement)) return;
		if (tapped) field.focus();
		else if (!focusFieldOrDialog(id, instead)) return;
		field.setSelectionRange(field.value.length, field.value.length);
	}

	// A card that comes up is read first: the sheet goes to its top, where
	// the card is, and the card's title takes the focus. After "nothing" the
	// note takes it instead, once it is back, since a new note is the way on;
	// on a touch screen, whose keyboard would cover the card, still the title.
	// A room that fills meanwhile only shows its card.
	$effect(() => {
		if (!notice) return;
		if (notice === 'nothing') {
			if (stale !== null) void toNote(false, document.getElementById('refine-card-title'));
			return;
		}
		void tick().then(() => {
			const title = document.getElementById('refine-card-title');
			title?.closest('[data-sheet-body]')?.scrollTo({ top: 0 });
			title?.focus({ preventScroll: true });
		});
	});

	const icons = { busy: Clock, info: Info, alert: CircleAlert };
</script>

<!-- What the last try ended in, or the full model: the input stays below it. -->
{#snippet cards()}
	{#if shownCard}
		{@const actions = toAddNote || (!!ondiscard && shownCard.tone !== 'busy')}
		<Notice
			role={shownCard.tone === 'alert' ? 'alert' : 'status'}
			data-refine-busy={shownCard.tone === 'busy' || undefined}
			data-refine-notice={shownCard.tone === 'busy' ? undefined : notice}
			class="mt-4"
			icon={icons[shownCard.tone]}
			alert={shownCard.tone === 'alert'}
			title={shownCard.title}
			titleId="refine-card-title"
			text={shownCard.text}
			actions={actions ? cardActions : undefined}
		/>
	{/if}
{/snippet}

<!-- One pill height. The import is the one way forward, so the primary:
     last from md, on top below it, where all fill their line and Discard,
     which lets a kept answer's job go, comes last. The dialog's submit is
     disabled meanwhile. -->
{#snippet cardActions()}
	{#if ondiscard}
		<Button
			variant="destructive-quiet"
			size="sm"
			class="max-md:w-full"
			onclick={() => {
				ondiscard?.();
				void toNote();
			}}>{m.refine_review_discard()}</Button
		>
	{/if}
	{#if toAddNote}
		<Button variant="secondary" size="sm" class="max-md:w-full" onclick={() => toNote(true)}>
			<PencilLine class="size-4" aria-hidden="true" />{m.refine_add_note()}
		</Button>
	{/if}
	{#if onimport && notice === 'other-recipe'}
		<Button size="sm" class="max-md:w-full" onclick={onimport}>
			<ScanLine class="size-4" aria-hidden="true" />{m.refine_other_recipe_import()}
		</Button>
	{/if}
{/snippet}

{#snippet hint()}
	<p class="text-caption text-text-muted">{m.refine_input_save_first_hint()}</p>
{/snippet}

<!-- The refine's own part of the photo side: what the AI should do with the pages. -->
{#snippet pagesNote()}
	<div class="mt-4">
		<Textarea
			id="refine-photo-note"
			label={m.refine_input_note_label()}
			rule={rules.refineNote}
			placeholder={m.refine_input_note_placeholder()}
			rows={2}
			bind:value={photoNote}
		/>
		{#if saveFirst && !narrow.current}<div class="mt-3">{@render hint()}</div>{/if}
	</div>
{/snippet}

<ImportForm
	admin={false}
	ondone={oncancel}
	refine={{
		get side() {
			return side;
		},
		set side(next) {
			side = next;
		},
		get text() {
			return text;
		},
		set text(next) {
			text = next;
		},
		get mode() {
			return scanMode;
		},
		set mode(next) {
			scanMode = next;
		},
		scan,
		models,
		submitLabel,
		submitIcon: retry ? RotateCcw : Sparkles,
		canSubmit,
		onsubmit: () => {
			if (toPhoto) scanMode = 'photo';
			onsubmit();
		},
		cards,
		photoNote: pagesNote,
		hint: saveFirst ? hint : undefined
	}}
/>
