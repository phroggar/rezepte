<script lang="ts" module>
	import type { Component, Snippet } from 'svelte';
	import type { ScanMode as Mode } from '#lib/api/scan.js';
	import type { AiModels as Models } from '#lib/scan/models.svelte.js';
	import type { ScanPages as Pages } from '#lib/scan/pages.svelte.js';

	/**
	 * The refine's use of this form: its own input, models and pages (kept
	 * with the editor), its copy, its submit and its cards. Without the link,
	 * the AI switch, the duplicate check and the scan run. `side`, `text` and
	 * `mode` are read and written through, so pass getters and setters.
	 */
	export type RefineUse = {
		side: 'text' | 'photo';
		text: string;
		mode: Mode | null;
		scan: Pages;
		models: Models;
		submitLabel: string;
		submitIcon: Component<{ class?: string; 'aria-hidden'?: 'true' }>;
		canSubmit: boolean;
		onsubmit: () => void;
		/** Over the field: what the last try ended in. */
		cards: Snippet;
		/** On the photo side, before the mode choice: the note for the pages. */
		photoNote: Snippet;
		/** Beside the submit: what happens before the AI starts. */
		hint?: Snippet;
	};
</script>

<script lang="ts">
	import Camera from '@lucide/svelte/icons/camera';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Clock from '@lucide/svelte/icons/clock';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import { onDestroy, tick, untrack } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { MediaQuery } from 'svelte/reactivity';
	import { fade, slide } from 'svelte/transition';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { ApiError, isSignedOut } from '#lib/api/client.js';
	import {
		checkRecipeText,
		createDraft,
		draftFailure,
		fetchDraftPhoto,
		type DraftFailure,
		type RecipeDraft
	} from '#lib/api/drafts.js';
	import type { Settings } from '#lib/api/settings.js';
	import { AiText } from '#lib/components/import/ai-text.svelte.js';
	import KeepLanguage from '#lib/components/import/KeepLanguage.svelte';
	import PasteForm, { focusFieldOrDialog } from '#lib/components/import/PasteForm.svelte';
	import PrivacyNote from '#lib/components/scan/PrivacyNote.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Notice from '#lib/components/ui/Notice.svelte';
	import SegmentedControl from '#lib/components/ui/SegmentedControl.svelte';
	import { importDialog, openScan } from '#lib/import.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { putDraft } from '#lib/recipe/draft.js';
	import { detectInput } from '#lib/recipe/import-input.js';
	import { narrow } from '#lib/ui/narrow.js';
	import { defaultMode, modelFor, ScanPages, type ScanPage } from '#lib/scan/pages.svelte.js';
	import { codePoints, sentLength } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { hasCode, serverProblems } from '#lib/validation/server-errors.js';
	import { AiModels } from '#lib/scan/models.svelte.js';
	import type { ScanRun } from '#lib/scan/run.svelte.js';
	import { scanPhotos, type ScanFailure, type ScanJob, type ScanMode } from '#lib/api/scan.js';
	import { ownRunning, scanJobs } from '#lib/scan/jobs.svelte.js';
	import { REASONS } from '#lib/scan/reasons.js';

	let {
		ondone,
		admin,
		refine
	}: {
		ondone: () => void;
		admin: boolean;
		/** Set only by the refine dialog; the import passes nothing. */
		refine?: RefineUse;
	} = $props();

	// The photo side: pages first, then what goes to the AI. The models are
	// read once the dialog opens: the text side offers its AI action by them.
	// Until they are known the scan cannot start, and a failed read offers a
	// retry on the photo side: either would otherwise pass for "no AI".
	const scan = untrack(() => refine?.scan) ?? new ScanPages();
	// With two pages the lead says how to sort them, the way a finger or a
	// mouse does; a refine's pages make no cover, so its lead names none.
	const coarse = new MediaQuery('pointer: coarse');
	const scanLead = $derived(
		scan.pages.length < 2
			? refine
				? m.refine_scan_lead()
				: m.scan_lead()
			: coarse.current
				? refine
					? m.refine_scan_lead_sort_touch()
					: m.scan_lead_sort_touch()
				: refine
					? m.refine_scan_lead_sort_mouse()
					: m.scan_lead_sort_mouse()
	);
	let ownMode = $state<ScanMode | null>(null);
	const mode = $derived(refine ? refine.mode : ownMode);
	const setMode = (next: ScanMode | null) => (refine ? (refine.mode = next) : (ownMode = next));
	const models = untrack(() => refine?.models) ?? new AiModels((ai) => (ownMode = defaultMode(ai)));
	const photo = $derived((refine ? refine.side : importDialog.side) === 'photo');
	const setSide = (next: 'text' | 'photo') =>
		refine ? (refine.side = next) : (importDialog.side = next);
	const collecting = $derived(photo && scan.pages.length + scan.pending > 0);
	// The chosen mode's model, for the privacy line over the phone's Scan bar.
	const served = $derived(models.ai && mode ? modelFor(models.ai, mode) : null);
	// The other way's model, whose line the privacy line keeps room for.
	const other = $derived.by(() => {
		if (!models.ai || !mode) return undefined;
		const next: ScanMode = mode === 'photo' ? 'text' : 'photo';
		const model = modelFor(models.ai, next);
		return model ? { mode: next, model } : undefined;
	});
	// The dialog's shape: the scan screen and the pages want it wide.
	$effect(() => {
		if (refine) return;
		importDialog.layout = run ? 'scanning' : collecting ? 'collecting' : 'form';
		return () => (importDialog.layout = 'form');
	});

	$effect(() => {
		if (!refine && importDialog.open) untrack(() => models.want());
	});
	// Whether a scan would start is known before any page goes up: the scans
	// stream pushes the room (AppShell); opening reads the list again. The
	// service's 429 stays for a race.
	$effect(() => {
		if (!refine && importDialog.open) untrack(() => void scanJobs.refresh());
	});
	// The refine's pages outlive its dialog.
	onDestroy(() => refine || scan.clear());

	// The scan screen, the photo side's components and the scan run are a
	// chunk of their own, so no page pays for them up front; it loads when
	// the form mounts (the dialog opened), before a photo can be picked. A
	// failed load says so and keeps to the text side; choosing the photo side
	// or the AI again tries again.
	let side = $state<typeof import('./scan-side.js') | null>(null);
	let loadingSide: Promise<typeof side> | null = null;
	function loadSide(): Promise<typeof side> {
		if (side) return Promise.resolve(side);
		return (loadingSide ??= import('./scan-side.js').then(
			(loaded) => (side = loaded),
			() => {
				loadingSide = null;
				toast.error(m.import_error());
				setSide('text');
				return null;
			}
		));
	}
	/** The chunk for a submit: a failed load tries again, the form busy meanwhile. */
	async function sideNow() {
		if (side) return side;
		reading = true;
		try {
			return await loadSide();
		} finally {
			reading = false;
		}
	}
	loadSide();
	$effect(() => {
		if (photo || run || ai.on) untrack(loadSide);
	});

	function backToPicker() {
		scan.clear();
	}

	// While a scan runs the photo side is gone (`PhotoSide` takes drops):
	// a drop is still swallowed, so it never opens the photo in the tab.
	function swallow(event: DragEvent) {
		if (run && photo && importDialog.open && event.dataTransfer?.types.includes('Files'))
			event.preventDefault();
	}

	let raw = $state('');
	let reading = $state(false);
	let failure = $state<DraftFailure | null>(null);
	/**
	 * Set when a page had no recipe: the text imported next keeps it as
	 * source. `text` is the page's own, as the service read it, for the AI;
	 * `page` once it is in the field.
	 */
	let fallback = $state<{ url: string; host: string; text: string; page: boolean } | null>(null);
	let duplicate = $state<RecipeDraft | null>(null);
	// A link or text the server refused by its schema (too long, say), on
	// the field until the field changes.
	let refusal = $state<{ raw: string; problem: Problem } | null>(null);
	const refused = $derived(refusal?.raw === raw ? refusal.problem : null);

	const input = $derived(detectInput(raw));
	// The model the member's own text goes to: the text model, else the image
	// model, as in a scan's text mode. Without one the text side is as before.
	const writer = $derived(models.ai ? modelFor(models.ai, 'text') : null);
	// One submit, two ways: the switch in the field's foot sends the text to
	// the AI instead of the instant parse (`AiText`). A link always imports.
	const ai = new AiText({
		model: () => writer,
		text: () => (input.kind === 'link' ? null : input.kind === 'text' ? input.text : ''),
		judge: () => sentLength(raw) <= (rules.recipeImport.text.maxLength ?? Infinity),
		check: checkRecipeText
	});
	// The room of what the submit would start: the photo side's chosen mode,
	// or with the AI on the text's own scan; the instant parse needs none.
	const roomMode = $derived<ScanMode | null>(photo ? mode : ai.on ? 'text' : null);
	const room = $derived(models.ai && roomMode ? (scanJobs.room?.[roomMode] ?? 'free') : 'free');
	// A refine says a full room in its own card.
	const blocked = $derived(!refine && (room === 'own' || room === 'full'));
	const ownScan = $derived(room === 'own' && roomMode ? ownRunning(scanJobs.jobs, roomMode) : null);
	// Under the photo picker the text side stays laid out, its AI parts
	// with it, switched off: the submit there is the scan's.
	const aiOff = $derived({ model: ai.model, on: false, offered: false, hand: null });
	// The rule of the endpoint the text goes to: the import's, or the AI's scan.
	const rule = $derived(
		input.kind === 'link'
			? rules.recipeImport.url
			: ai.on
				? rules.recipeImport.aiText
				: rules.recipeImport.text
	);
	const overLimit = $derived(sentLength(raw) > (rule.maxLength ?? Infinity));
	// The example shows whole in the empty field, as the list import's does,
	// and text keeps that height; a link needs three lines.
	const fieldRows = $derived(input.kind === 'link' ? 3 : 6);
	const readingHost = $derived(input.kind === 'link' ? input.host : null);
	// How the text should look, and the instruction for another AI, behind
	// one toggle under the field; a link needs neither.
	let exampleOpen = $state(false);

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
	// Closing stops watching a scan; its job runs on.
	$effect(() => {
		if (!refine && !importDialog.open) {
			reads.abort();
			importDialog.resume = null;
			untrack(endScan);
		}
	});
	onDestroy(() => {
		reads.abort();
		run?.stop();
	});

	/** Back to the field: a tap's own (`tapped`), else without the touch keyboard. */
	async function focusField(tapped = false) {
		// Re-enabled only now: a disabled field drops its focus.
		await tick();
		if (tapped) document.getElementById('import-field')?.focus();
		else focusFieldOrDialog('import-field');
	}

	// A shared link arrives in the field and waits there for the member to
	// press the button, whether the form mounts for it or is already open,
	// even mid-read: that read gives way to the new link.
	$effect(() => {
		const shared = importDialog.prefill;
		if (!shared || refine) return;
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
		if (photo) {
			if (scan.pages.length && !scan.pending) await startScan(scan.pages, mode);
			return;
		}
		if (reading) return;
		// The verdict on the text decides where it goes: a submit before it waits.
		if (ai.pending) {
			// Closing the dialog meanwhile cancels the submit, as it cancels a read.
			const signal = startRead();
			reading = true;
			while (ai.pending) await ai.pending;
			reading = false;
			if (signal.aborted) return;
		}
		if (ai.on) await writeWithAi();
		else await read();
	}

	// The scan screen. Its photos ride along with the draft; in the fallback
	// and the path without AI they stay attached while the field holds text.
	let run = $state<ScanRun | null>(null);
	/** A failed background scan's pages are on their way to the tray. */
	let taking = $state(false);
	// False holds the picker back: pages are on their way from elsewhere.
	const pickerShown = $derived(!!refine || (!importDialog.resume && !taking));
	let attached = $state<File[] | null>(null);
	/** The job behind the scan's draft, discarded by whoever takes or refuses the draft. */
	let scanJob: string | null = null;
	let scanBanner = $state<string | null>(null);
	/** The duplicate panel came from a scan: back returns to its pages. */
	let scanDuplicate = $state(false);

	/** A new run on the scan screen, in place of any before it. */
	function newRun(loaded: NonNullable<typeof side>): ScanRun {
		run?.stop();
		run = new loaded.ScanRun({ ondraft: scanned, onfallback: fellBack });
		return run;
	}

	async function startScan(pages: ScanPage[], chosen: ScanMode | null) {
		if (!models.ai || reading) return;
		const loaded = await sideNow();
		if (!loaded || !models.ai) return;
		newRun(loaded).start([...pages], chosen, models.ai);
	}

	// A background scan from the capsule or a push. A failed one gives its
	// pages back as tiles, to try again or in the other mode; a running or
	// done one opens on the scan screen once the models are known, for a
	// later try in the other mode. A failed read of them holds nothing
	// back: the job names its own model, and its result must not wait
	// behind a settings read.
	$effect(() => {
		const job = importDialog.resume;
		if (refine) return;
		if (job?.state === 'failed') {
			untrack(() => {
				importDialog.resume = null;
				void takeOver(job);
			});
			return;
		}
		if (!job || !side || (!models.ai && models.state !== 'failed')) return;
		const loaded = side;
		const ai = models.ai ?? undefined;
		untrack(() => {
			importDialog.resume = null;
			// A finished recipe on the screen is not replaced: closing it
			// would open it in the editor unasked. The other job stays in the
			// capsule.
			if (run?.phase === 'done') return;
			duplicate = null;
			void newRun(loaded).resume(job, ai);
		});
	});

	// Photos handed over (`scanPages`) replace the tray and scan at once. Only a
	// refine's card hands them over, and it is the busy card while their room is full.
	$effect(() => {
		const handed = importDialog.pages;
		if (refine || !handed || !side || !models.ai) return;
		untrack(() => {
			importDialog.pages = null;
			endScan();
			duplicate = null;
			scan.clear();
			scan.pages = handed.pages;
			ownMode = handed.mode;
			void startScan(scan.pages, handed.mode);
		});
	});

	/**
	 * The failed job's pages become tiles; only then is the job discarded.
	 * A text of the member's own goes back into the field instead.
	 */
	async function takeOver(job: ScanJob) {
		if (job.text) {
			// Not what the field held: a source left there is not this text's.
			fallback = null;
			fellBack(job.text, job.reason, []);
			scanJobs.discard(job.id);
			return;
		}
		endScan();
		duplicate = null;
		scan.clear();
		taking = true;
		let files: File[];
		try {
			files = await scanPhotos(job);
		} catch (error) {
			if (!isSignedOut(error)) scan.error = m.scan_capsule_gone();
			return;
		} finally {
			taking = false;
		}
		if (!importDialog.open) return;
		await scan.add(files);
		// Each page keeps its region, unless a page was refused and they shifted.
		if (scan.pages.length === files.length)
			scan.pages.forEach((page, n) => scan.frame(page.id, job.regions?.[n] ?? null));
		scanJobs.discard(job.id);
	}

	function endScan() {
		run?.stop();
		run = null;
	}

	async function scanned(draft: RecipeDraft, photos: File[], job: string | null) {
		endScan();
		// No photos: the AI wrote it from the field's text, a page's perhaps.
		if (!photos.length) keepSource(draft);
		// Closed while the recipe was on the screen: the editor takes it,
		// and a duplicate reopens the dialog on its question.
		if (!importDialog.open) {
			if (!draft.duplicate) {
				putDraft({ draft, photos, photoFailed: false, scan: job ?? undefined });
				await goto(resolve('/recipes/new'));
				return;
			}
			importDialog.open = true;
		}
		attached = photos;
		if (draft.duplicate) {
			importDialog.side = 'text';
			scanDuplicate = true;
			scanJob = job;
			duplicate = draft;
			return;
		}
		await open(draft, startRead(), job);
	}

	/** The member turned the scan's duplicate down: its job is done with. */
	function refuseScan() {
		if (scanJob) scanJobs.discard(scanJob);
		scanJob = null;
	}

	function fellBack(text: string, reason: ScanFailure | null, photos: File[]) {
		// A scan always hands its photos back: none means the member's own text.
		const typed = !photos.length;
		endScan();
		raw = text;
		attached = typed ? null : photos;
		// Recognized text the AI just failed on imports as it is.
		if (!typed) ai.hand = false;
		failure = null;
		// The member's own text comes back as it was, the link it came with
		// still its source: no recognized text to check.
		if (!typed) fallback = null;
		scanBanner = !reason
			? null
			: typed
				? m.import_ai_fallback()
				: (REASONS[reason].fallback ?? m.scan_fallback_other)();
		importDialog.side = 'text';
		void showFallback();
	}

	// The banner says why, so the field starts at its top and the sheet
	// with the banner in view; the phone keeps its keyboard down.
	async function showFallback() {
		await tick();
		const field = document.getElementById('import-field') as HTMLTextAreaElement | null;
		if (!field) return;
		if (!narrow.current) {
			field.focus({ preventScroll: true });
			field.setSelectionRange(0, 0);
		}
		field.scrollTop = 0;
		field.closest('[data-sheet-body]')?.scrollTo(0, 0);
	}

	/** "Write recipe": the field's text runs as a scan of text alone. */
	async function writeWithAi() {
		if (!models.ai || input.kind !== 'text' || overLimit || reading) return;
		const text = input.text;
		const loaded = await sideNow();
		if (!loaded || !models.ai) return;
		failure = null;
		scanBanner = null;
		attached = null;
		newRun(loaded).write(text, models.ai);
	}

	function cancelScan() {
		run?.cancel();
		endScan();
	}

	function newPhoto() {
		cancelScan();
		backToPicker();
	}

	async function read() {
		// Over its limit the field says so already; nothing is sent.
		if (input.kind === 'empty' || reading || overLimit) return;
		reading = true;
		failure = null;
		scanBanner = null;
		// A new link is a new source; the old one stays only for text, and
		// so do the scanned photos.
		if (input.kind === 'link') {
			fallback = null;
			attached = null;
		}
		const signal = startRead();
		try {
			const draft = await createDraft(
				input.kind === 'link' ? { url: input.url } : { text: input.text },
				signal
			);
			if (input.kind === 'text') keepSource(draft);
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
					// The service read the page: its text waits for the AI
					// (`placePageText`). The field empties for typing meanwhile.
					const text =
						error instanceof ApiError
							? (error.errors.find((e) => hasCode(e, 'no_recipe'))?.pageText ?? '')
							: '';
					// Before the field changes: `input` follows it.
					fallback = { url: input.url, host: input.host, text, page: false };
					raw = '';
				}
			}
		} finally {
			// Not when a newer read (a share into the open dialog) took over.
			if (reads.signal === signal) reading = false;
		}
		// A page's text starts at its top, under the line that says what it is.
		if (placePageText()) await showFallback();
		else await focusField();
	}

	/**
	 * A page's text goes into the field only for an AI to write the recipe
	 * from: the plain reader cannot make one of a whole page. Also when the
	 * models arrive after the answer, but never over what the member typed.
	 */
	function placePageText(): boolean {
		if (!writer || failure !== 'no_recipe' || !fallback?.text || fallback.page || raw.trim())
			return false;
		raw = fallback.text;
		fallback.page = true;
		return true;
	}

	$effect(() => {
		if (placePageText()) void showFallback();
	});

	/** A text that came with a link (`fallback`) keeps the link as its source. */
	function keepSource(draft: RecipeDraft) {
		// The service drops a source over its limit; so does the import.
		if (fallback && codePoints(fallback.url) <= (rules.recipe.sourceUrl.maxLength ?? Infinity))
			draft.recipe.sourceUrl = fallback.url;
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

	async function open(draft: RecipeDraft, signal: AbortSignal, job: string | null = null) {
		let photos: File[] = attached ?? [];
		let photoFailed = false;
		if (!attached && draft.photo) {
			try {
				photos = [await fetchDraftPhoto(draft.photo.href, signal)];
			} catch {
				photoFailed = true;
			}
		}
		if (signal.aborted || !importDialog.open) return;
		// Also from /recipes/new itself: the navigation lets an editor with
		// unsaved changes ask first (RecipeForm's leave guard), and its
		// "Keep editing" drops the draft again. A scan's job goes only once
		// the editor has the draft, so that one stays in the capsule.
		putDraft({ draft, photos, photoFailed, scan: job ?? undefined });
		ondone();
		await goto(resolve('/recipes/new'));
	}

	async function importAnyway() {
		if (!duplicate || reading) return;
		reading = true;
		const signal = startRead();
		try {
			await open(duplicate, signal, scanDuplicate ? scanJob : null);
		} finally {
			// A share may have started a newer read meanwhile; it owns the flag.
			if (reads.signal === signal) reading = false;
		}
	}

	async function backToField() {
		duplicate = null;
		if (scanDuplicate) {
			scanDuplicate = false;
			refuseScan();
			attached = null;
			importDialog.side = 'photo';
			return;
		}
		await focusField(true);
	}

	const DURATION = $derived(prefersReducedMotion.current ? 0 : 180);
	// A page without recipe data is calm: the field holds the way on.
	const noRecipe = $derived(
		!photo && !scanBanner && failure === 'no_recipe'
			? {
					title: m.import_failed_no_recipe_title({ host: fallback?.host ?? '' }),
					text: fallback?.page ? m.import_failed_no_recipe_page_ai() : m.import_failed_no_recipe()
				}
			: null
	);
	const failureText = $derived(
		failure === 'unreachable'
			? m.import_failed_unreachable()
			: failure && failure !== 'no_recipe'
				? m.import_failed_no_recipe_in_text()
				: null
	);

	// A refine is always the AI: the model of the side's way, no switch.
	const refineAi = $derived({
		model: models.ai ? modelFor(models.ai, photo ? (mode ?? 'photo') : 'text') : null,
		on: true,
		offered: true,
		hand: true
	});

	// Where the text side's text goes, said only while the AI gets it: text
	// no AI reads stays home, and a link is fetched by the service.
	const textPrivacy = $derived(refine ? refineAi.model : ai.on ? ai.model : null);
	const zipShown = $derived(admin && !collecting && !duplicate?.duplicate);

	const chip = 'rounded-pill bg-accent px-2.5 py-0.5 font-semibold text-accent-foreground';
	const NO_AI: Settings['ai'] = { text: null, image: null };
</script>

{#snippet readingLine()}
	<LoaderCircle class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
	{readingHost ? m.import_reading({ host: readingHost }) : m.import_reading_text()}
{/snippet}

{#snippet privacy()}
	{#if textPrivacy}<PrivacyNote mode="text" model={textPrivacy} alone />{/if}
{/snippet}

{#snippet sheetNote()}
	<div class="grid gap-1.5">
		{#if collecting && served && mode}<PrivacyNote {mode} model={served} alternate={other} />{/if}
		{#if !photo}{@render privacy()}{/if}
		{@render refine?.hint?.()}
	</div>
{/snippet}

<!-- Whether what the submit starts can start: calm, not an error, since
     nothing failed and the job waits its turn. The text side never calls
     its job a scan. -->
{#snippet roomLine()}
	{#if blocked}
		<Notice
			role="status"
			data-scan-room
			class="mt-4"
			icon={Clock}
			title={ownScan?.refine || room === 'own' ? undefined : m.ai_busy()}
			text={ownScan?.refine
				? m.scan_room_own_refine()
				: room === 'own'
					? photo
						? m.scan_room_own()
						: m.import_ai_room_own()
					: m.ai_busy_start()}
			actions={ownScan ? roomAction : undefined}
		/>
	{/if}
{/snippet}

<!-- A refine opens in its editor, a scan on this dialog's scan screen. -->
{#snippet roomAction()}
	{#if ownScan}
		<Button
			variant="secondary"
			size="sm"
			class="max-md:w-full"
			onclick={() => (ownScan.refine ? void openScan(ownScan) : (importDialog.resume = ownScan))}
		>
			{photo && !ownScan.refine ? m.scan_room_show() : m.scan_capsule_view()}
		</Button>
	{/if}
{/snippet}

{#snippet modelsFailed()}
	<p
		role="alert"
		class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-muted"
	>
		{m.scan_models_failed()}
		<Button variant="secondary" size="sm" onclick={() => models.load()}>
			{m.common_retry()}
		</Button>
	</p>
{/snippet}

<!-- An admin's way to a whole instance's recipes. In the dialog it stands
     over the foot, without a line of its own: the foot's is the one line. -->
{#snippet zip()}
	<div
		class="mt-4 flex items-start justify-between gap-2 text-caption text-text-muted {narrow.current
			? 'border-t border-border pt-3'
			: ''}"
	>
		<p>
			{m.import_zip_hint()}
			<Button
				variant="text"
				size="sm"
				href={`${resolve('/settings/transfer')}#import`}
				onclick={ondone}>{m.import_zip_link()}</Button
			>
		</p>
		<span
			class="shrink-0 rounded-pill bg-accent px-2 text-label font-bold text-accent-foreground uppercase"
			>{m.import_admin_tag()}</span
		>
	</div>
{/snippet}

<svelte:window ondragover={swallow} ondrop={swallow} />

{#if run}
	<!-- A new run is a new screen: nothing of the last one's state carries over.
	     Only a resumed job runs without the models known (their read failed). -->
	{#key run}
		{#if side}
			<side.ScanScreen {run} ai={models.ai ?? NO_AI} oncancel={cancelScan} onnewphoto={newPhoto} />
		{/if}
	{/key}
{:else}
	<PasteForm
		bind:value={
			() => (refine ? refine.text : raw), (next) => (refine ? (refine.text = next) : (raw = next))
		}
		onsubmit={refine
			? (event) => {
					event.preventDefault();
					if (refine.canSubmit) refine.onsubmit();
				}
			: submit}
		title={refine ? m.refine_input_title() : collecting ? m.scan_title() : m.import_title()}
		lead={collecting ? scanLead : refine ? m.refine_input_lead() : m.import_lead()}
		quietLead={collecting ? true : !photo && !!duplicate?.duplicate ? 'always' : false}
		error={photo ? scan.error : (scanBanner ?? failureText)}
		notice={noRecipe}
		rule={refine ? rules.refineNote : rule}
		problem={photo ? null : refused}
		back={collecting ? { label: m.scan_back(), onclick: backToPicker } : undefined}
		fieldId={refine ? 'refine-field' : 'import-field'}
		fieldLabel={refine ? m.refine_input_field_label() : m.import_field_label()}
		placeholder={refine ? m.refine_input_placeholder() : m.import_field_placeholder()}
		rows={refine ? 6 : fieldRows}
		disabled={reading}
		cancelLabel={m.import_cancel()}
		oncancel={ondone}
		submitLabel={refine
			? refine.submitLabel
			: !photo
				? m.import_submit()
				: models.ai && !mode
					? m.scan_submit_no_ai()
					: m.scan_submit()}
		submitIcon={refine?.submitIcon}
		canSubmit={refine
			? refine.canSubmit
			: photo
				? scan.pages.length > 0 && !scan.pending && !!models.ai && !blocked
				: ai.on
					? input.kind === 'text' && !overLimit && !reading && !blocked
					: input.kind !== 'empty' && !reading}
		kind={refine ? 'refine' : 'recipe'}
		ai={refine ? refineAi : !photo ? ai : collecting ? undefined : aiOff}
		actions={photo || !duplicate?.duplicate}
		note={(collecting && served) || (!photo && textPrivacy) || refine?.hint ? sheetNote : undefined}
	>
		{#snippet children(field, row, help)}
			<!-- The dialog's foot: the zip row, then the submit row (`bare`
			     beside the pages). -->
			{#snippet foot(bare = false)}
				<!-- Beside the pages the column has its own spacer. -->
				{#if !bare}<div class="flex-1"></div>{/if}
				{#if zipShown && !narrow.current}{@render zip()}{/if}
				{@render row(bare)}
			{/snippet}
			{#if !collecting && !duplicate?.duplicate}
				<div class="mt-4">
					<SegmentedControl
						bind:value={() => (photo ? 'photo' : 'text'), setSide}
						label={refine ? m.refine_input_side_label() : m.import_side_label()}
						track="surface"
						disabled={reading}
						options={[
							{
								value: 'text',
								label: refine ? m.refine_input_side_text() : m.import_side_text()
							},
							{
								value: 'photo',
								label: refine ? m.refine_input_side_photo() : m.import_side_photo(),
								icon: Camera
							}
						]}
					/>
				</div>
			{/if}
			{@render refine?.cards()}
			{#if !photo && duplicate?.duplicate}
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
							variant="cancel"
							onclick={backToField}
							disabled={reading}
							class="max-md:w-full md:mr-auto"
						>
							{m.import_duplicate_back()}
						</Button>
						<Button
							variant="secondary"
							href={resolve('/recipes/[slug]', { slug: found.slug })}
							onclick={() => {
								if (scanDuplicate) refuseScan();
								ondone();
							}}
							class="max-md:w-full"
						>
							{m.import_duplicate_view()}
						</Button>
						<Button
							variant="primary"
							onclick={importAnyway}
							disabled={reading}
							class="max-md:w-full"
						>
							{m.import_duplicate_anyway()}
						</Button>
					</div>
				</div>
			{:else}
				<!-- From md, while the photo side is its picker, both sides share
				     one grid cell: the other one stays laid out, invisible and
				     inert, so the taller sets the dialog's height and switching
				     moves nothing. The shorter one's foot keeps to the bottom
				     (`foot`'s spacer). A phone shows one side at a time, each at
				     its own height. -->
				{@const both = !narrow.current && scan.pages.length + scan.pending === 0}
				<div in:fade={{ duration: DURATION }}>
					{@render roomLine()}
					<div class={[both && 'grid']}>
						{#if !photo || both}
							<div
								inert={photo}
								class={[
									both && ['flex flex-col [grid-area:1/1]', photo && 'invisible **:transition-none']
								]}
							>
								{@render field()}
								<!-- One quiet line under the field, always there so typing moves
						     nothing: what the field holds when that says something (a
						     link, the read under way), else how the text should look,
						     with the instruction for another AI behind it. -->
								{#if !refine}
									<div
										class="mt-2 flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-muted"
									>
										{#if reading}
											<p class="flex items-center gap-1.5">{@render readingLine()}</p>
										{:else if input.kind === 'link'}
											<p class="flex items-center gap-1.5">
												<span class={chip}>{m.import_detected_link()}</span>
												{m.import_detected_link_host({ host: input.host })}
											</p>
										{:else}
											<!-- The AI needs no example: its language choice takes the line. -->
											{#if ai.on}
												<KeepLanguage />
											{:else}
												<Button
													variant="text"
													size="sm"
													aria-expanded={exampleOpen}
													aria-controls="import-example"
													onclick={() => (exampleOpen = !exampleOpen)}
												>
													{m.import_example_toggle()}
													<ChevronDown
														class="size-3.5 transition-transform motion-reduce:transition-none {exampleOpen
															? 'rotate-180'
															: ''}"
														aria-hidden="true"
													/>
												</Button>
											{/if}
											{#if fallback}
												<!-- On a phone the source wraps under the toggle, a long host cut to one line. -->
												<p class="ms-auto flex min-w-0 items-center gap-1.5">
													{m.import_source()}<span
														class="{chip} min-w-0 truncate"
														title={fallback.host}>{fallback.host}</span
													>
												</p>
											{/if}
										{/if}
									</div>
									{#if exampleOpen && input.kind !== 'link' && !ai.on}
										<div
											transition:slide={{ duration: DURATION, easing: cubicOut }}
											id="import-example"
											class="mt-1 border-t border-dashed border-border pt-2.5 text-caption text-text-muted"
										>
											<div>
												<p class="mb-1.5 text-label font-bold uppercase">
													{m.import_example_label()}
												</p>
												<p
													class="rounded-md border border-border bg-surface-elevated px-3 py-2.5 whitespace-pre-line text-text"
												>
													{m.import_example()}
												</p>
												<p class="mt-1.5">{m.import_example_note()}</p>
											</div>
										</div>
									{/if}
								{/if}
								<div class="mt-4">{@render help()}</div>
								{#if refine?.hint && !narrow.current}<div class="mt-4">
										{@render refine.hint()}
									</div>{/if}
								{#if textPrivacy && !narrow.current}<div class="mt-4">{@render privacy()}</div>{/if}
								<!-- Without the models the AI switch is missing: say why, with another try. -->
								{#if models.state === 'failed'}{@render modelsFailed()}{/if}
								{@render foot()}
							</div>
						{/if}
						{#if photo || both}
							<div
								inert={!photo}
								class={[
									both && [
										'flex flex-col [grid-area:1/1]',
										!photo && 'invisible **:transition-none'
									]
								]}
							>
								{#if side}
									<!-- A background scan waits for the models or its pages. -->
									<side.PhotoSide
										{scan}
										ai={models.ai}
										bind:mode={() => mode, setMode}
										active={photo && (!!refine || importDialog.open)}
										picker={pickerShown}
										cover={!refine}
										noteFirst={!!refine}
										regionHelp={refine ? m.refine_region_help() : undefined}
										row={foot}
									>
										{#if refine}
											{@render refine.photoNote()}
										{:else if models.ai && !mode}
											<!-- No AI: what the scan does instead, and what an AI adds;
										     its cards end on the cover's bottom line. -->
											<div class="mt-5 flex flex-1 flex-col md:mt-4">
												<side.ScanNoAi cover={scan.pages[0]} />
											</div>
										{:else if models.state === 'failed'}
											{@render modelsFailed()}
										{:else if models.ai && mode}
											<div class="mt-3 px-4">
												<KeepLanguage />
											</div>
										{/if}
									</side.PhotoSide>
								{:else if both}
									<!-- Until the photo side's chunk is in, its picker's room
									     (PhotoPicker: square from md), so the dialog is its
									     height from the first frame. -->
									{#if pickerShown}<div class="mt-4 aspect-square"></div>{/if}
									{@render foot()}
								{/if}
							</div>
						{/if}
					</div>
				</div>
			{/if}

			<!-- On a phone the zip row ends the sheet's body, over the foot's line. -->
			{#if zipShown && narrow.current}{@render zip()}{/if}
		{/snippet}
	</PasteForm>
{/if}
