<script lang="ts">
	import Camera from '@lucide/svelte/icons/camera';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Cloud from '@lucide/svelte/icons/cloud';
	import Clock from '@lucide/svelte/icons/clock';
	import Lock from '@lucide/svelte/icons/lock';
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
	import { getSettings, type Settings } from '#lib/api/settings.js';
	import AiInstruction from '#lib/components/import/AiInstruction.svelte';
	import PageTray from '#lib/components/import/PageTray.svelte';
	import PasteForm from '#lib/components/import/PasteForm.svelte';
	import PhotoPicker from '#lib/components/import/PhotoPicker.svelte';
	import ScanRunScreen from '#lib/components/import/ScanRun.svelte';
	import ScanModeChoice from '#lib/components/import/ScanModeChoice.svelte';
	import ScanNoAi from '#lib/components/import/ScanNoAi.svelte';
	import PrivacyNote from '#lib/components/scan/PrivacyNote.svelte';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Switch from '#lib/components/ui/Switch.svelte';
	import SegmentedControl from '#lib/components/ui/SegmentedControl.svelte';
	import { importDialog } from '#lib/import.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { putDraft } from '#lib/recipe/draft.js';
	import { detectInput } from '#lib/recipe/import-input.js';
	import { narrow } from '#lib/ui/narrow.js';
	import {
		defaultMode,
		MAX_PAGES,
		modelFor,
		ScanPages,
		type ScanMode,
		type ScanPage
	} from '#lib/scan/pages.svelte.js';
	import { codePoints, sentLength } from '#lib/validation/check.js';
	import { rules } from '#lib/validation/fields.js';
	import type { Problem } from '#lib/validation/rule.js';
	import { serverProblems } from '#lib/validation/server-errors.js';
	import { ScanRun } from '#lib/scan/run.svelte.js';
	import { scanPhotos, type ScanFailure, type ScanJob } from '#lib/api/scan.js';
	import { scanJobs } from '#lib/scan/jobs.svelte.js';

	let {
		ondone,
		admin
	}: {
		ondone: () => void;
		admin: boolean;
	} = $props();

	// The photo side: pages first, then what goes to the AI. The models are
	// read once the dialog opens: the text side offers its AI action by them.
	// Until they are known the scan cannot start, and a failed read offers a
	// retry on the photo side: either would otherwise pass for "no AI".
	const scan = new ScanPages();
	// With two pages the lead says how to sort them, the way a finger or a mouse does.
	const coarse = new MediaQuery('pointer: coarse');
	const scanLead = $derived(
		scan.pages.length < 2
			? m.scan_lead()
			: coarse.current
				? m.scan_lead_sort_touch()
				: m.scan_lead_sort_mouse()
	);
	let models = $state<
		{ state: 'idle' | 'loading' | 'failed' } | { state: 'ready'; ai: Settings['ai'] }
	>({ state: 'idle' });
	let mode = $state<ScanMode | null>(null);
	let photoError = $state<string | null>(null);
	const photo = $derived(importDialog.side === 'photo');
	const collecting = $derived(photo && scan.pages.length + scan.pending > 0);
	// The chosen mode's model, for the privacy line over the phone's Scan bar.
	const served = $derived(models.state === 'ready' && mode ? modelFor(models.ai, mode) : null);
	// The other way's model, whose line the privacy line keeps room for.
	const other = $derived.by(() => {
		if (models.state !== 'ready' || !mode) return undefined;
		const next: ScanMode = mode === 'photo' ? 'text' : 'photo';
		const model = modelFor(models.ai, next);
		return model ? { mode: next, model } : undefined;
	});
	// The pages and the choice stand side by side in a wide dialog.
	$effect(() => {
		importDialog.collecting = collecting && !run;
	});

	function loadModels() {
		models = { state: 'loading' };
		getSettings().then(
			(settings) => {
				models = { state: 'ready', ai: settings.ai };
				mode = defaultMode(settings.ai);
			},
			(error) => {
				// 401 already redirects to the login page (see #lib/api/client).
				if (!isSignedOut(error)) models = { state: 'failed' };
			}
		);
	}
	$effect(() => {
		if (importDialog.open && models.state === 'idle') untrack(loadModels);
	});
	// Whether a scan would start is known before any page goes up: read on
	// opening, and again whenever the list is (a scan of the member's that
	// ends, the poll while one runs). The service's 429 stays for a race.
	$effect(() => {
		if (importDialog.open) untrack(() => void scanJobs.refresh());
	});
	const room = $derived(
		models.state === 'ready' && mode ? (scanJobs.room?.[mode] ?? 'free') : 'free'
	);
	const blocked = $derived(room === 'own' || room === 'full');
	const ownScan = $derived(
		room === 'own' ? (scanJobs.jobs.find((j) => j.state === 'running') ?? null) : null
	);
	onDestroy(() => scan.clear());

	// The picker, a removed tile or a full tray takes the focused control
	// with it; focus goes on to the add tile, else back, else the picker.
	// Lost focus lands on the body or on the dialog itself (its focus trap).
	// On a phone focus goes to the back arrow first and the sheet keeps its
	// scroll: a phone scrolls a focused file input into view whatever
	// `preventScroll` says, and the add tile under the fold would carry the
	// title away the moment the first photo is in.
	async function keepFocus() {
		await tick();
		if (document.activeElement?.closest('#scan-side, #scan-back')) return;
		const order = narrow.current ? ['#scan-back', '#scan-add'] : ['#scan-add', '#scan-back'];
		// The picker's first buttons are the phone's, hidden on a computer.
		for (const selector of [...order, '#scan-side button']) {
			for (const target of document.querySelectorAll<HTMLElement>(selector)) {
				target.focus({ preventScroll: narrow.current });
				if (document.activeElement === target) return;
			}
		}
	}

	function removePage(id: string) {
		scan.remove(id);
		void keepFocus();
	}

	async function addFiles(files: File[]) {
		photoError = null;
		const room = MAX_PAGES - scan.pages.length - scan.pending;
		const adding = scan.add(files);
		void keepFocus();
		const { refused } = await adding;
		void keepFocus();
		const messages = [
			refused === 1 ? m.scan_refused_one() : refused ? m.scan_refused({ count: refused }) : '',
			files.length > room ? m.scan_too_many({ count: MAX_PAGES }) : ''
		].filter(Boolean);
		photoError = messages.length ? messages.join(' ') : null;
	}

	function backToPicker() {
		scan.clear();
		photoError = null;
	}

	// An image pasted anywhere in the open dialog becomes a page.
	function paste(event: ClipboardEvent) {
		if (!importDialog.open || !photo || run) return;
		const files = [...(event.clipboardData?.files ?? [])].filter((f) =>
			f.type.startsWith('image/')
		);
		if (!files.length) return;
		event.preventDefault();
		void addFiles(files);
	}

	// A file dropped anywhere while the photo side shows becomes a page, so a
	// stray drop never opens the photo in the tab instead.
	function dragOver(event: DragEvent) {
		if (!importDialog.open || !photo) return;
		if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
	}

	function drop(event: DragEvent) {
		if (!importDialog.open || !photo || !event.dataTransfer?.types.includes('Files')) return;
		// `dragOver` accepted the drop, so the browser would open the file in
		// the tab: never, also not while a scan runs, which takes no page.
		event.preventDefault();
		if (run) return;
		const files = [...event.dataTransfer.files];
		if (files.length) void addFiles(files);
	}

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
	// The model the member's own text goes to: the text model, else the image
	// model, as in a scan's text mode. Without one the text side is as before.
	const writer = $derived(models.state === 'ready' ? modelFor(models.ai, 'text') : null);
	// One submit, two ways: the switch in the field's foot sends the text to
	// the AI instead of the instant parse. The service reads the text's
	// shape as the import does (check-recipe-text): text laid out as a recipe
	// imports, any other goes to the AI. An empty field imports, as its
	// example shows. A paste is judged at once, typing after a pause, and a
	// flip by hand holds until the field is emptied. A link always imports.
	let structured = $state<boolean | null>(null);
	let aiHand = $state<boolean | null>(null);
	const aiChoice = $derived(aiHand ?? structured === false);
	const aiOn = $derived(!!writer && aiChoice && input.kind !== 'link');
	let judgedLength = 0;
	$effect(() => {
		if (!writer || input.kind !== 'text' || overLimit) {
			if (input.kind === 'empty') structured = aiHand = null;
			judgedLength = 0;
			return;
		}
		const text = input.text;
		// More than a keystroke at once is a paste or dictation.
		const pasted = Math.abs(text.length - judgedLength) > 1;
		judgedLength = text.length;
		const abort = new AbortController();
		const wait = setTimeout(
			() => {
				checkRecipeText(text, abort.signal).then(
					(r) => (structured = r),
					() => {}
				);
			},
			pasted ? 0 : 1000
		);
		return () => {
			clearTimeout(wait);
			abort.abort();
		};
	});
	const rule = $derived(input.kind === 'link' ? rules.recipeImport.url : rules.recipeImport.text);
	const overLimit = $derived(sentLength(raw) > (rule.maxLength ?? Infinity));
	// The example shows whole in the empty field, as the list import's does,
	// and text keeps that height; a link needs three lines.
	const placeholder = $derived(`${m.import_field_placeholder()}\n\n${m.import_example()}`);
	const fieldRows = $derived(input.kind === 'link' ? 3 : placeholder.split('\n').length);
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
		if (!importDialog.open) {
			reads.abort();
			importDialog.resume = null;
			untrack(endScan);
		}
	});
	onDestroy(() => {
		reads.abort();
		run?.stop();
		importDialog.scanning = false;
		importDialog.collecting = false;
	});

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
		if (photo) {
			if (scan.pages.length && !scan.pending) startScan(scan.pages, mode);
			return;
		}
		if (aiOn) writeWithAi();
		else await read();
	}

	// The scan screen. Its photos ride along with the draft; in the fallback
	// and the path without AI they stay attached while the field holds text.
	let run = $state<ScanRun | null>(null);
	/** A failed background scan's pages are on their way to the tray. */
	let taking = $state(false);
	let attached = $state<File[] | null>(null);
	let scanBanner = $state<string | null>(null);
	/** The duplicate panel came from a scan: back returns to its pages. */
	let scanDuplicate = $state(false);

	/** A new run on the scan screen, in place of any before it. */
	function newRun(): ScanRun {
		run?.stop();
		run = new ScanRun({ ondraft: scanned, onfallback: fellBack });
		importDialog.scanning = true;
		return run;
	}

	function startScan(pages: ScanPage[], chosen: ScanMode | null) {
		if (models.state !== 'ready') return;
		newRun().start([...pages], chosen, models.ai);
	}

	// A background scan from the capsule or a push. A failed one gives its
	// pages back as tiles, to try again or in the other mode; a running or
	// done one opens on the scan screen once the models are known.
	$effect(() => {
		const job = importDialog.resume;
		if (job?.state === 'failed') {
			untrack(() => {
				importDialog.resume = null;
				void takeOver(job);
			});
			return;
		}
		if (!job || models.state !== 'ready') return;
		const ai = models.ai;
		untrack(() => {
			importDialog.resume = null;
			// A finished recipe on the screen is not replaced: its job is gone,
			// so it would only open in the editor unasked. The other job stays
			// in the capsule.
			if (run?.phase === 'done') return;
			duplicate = null;
			void newRun().resume(job, ai);
		});
	});

	/**
	 * The failed job's pages become tiles; only then is the job discarded.
	 * A text of the member's own goes back into the field instead.
	 */
	async function takeOver(job: ScanJob) {
		if (job.text) {
			fellBack(job.text, job.reason, []);
			scanJobs.discard(job.id);
			return;
		}
		endScan();
		duplicate = null;
		photoError = null;
		scan.clear();
		taking = true;
		let files: File[];
		try {
			files = await scanPhotos(job);
		} catch (error) {
			if (!isSignedOut(error)) photoError = m.scan_capsule_gone();
			return;
		} finally {
			taking = false;
		}
		if (!importDialog.open) return;
		await addFiles(files);
		// Each page keeps its region, unless a page was refused and they shifted.
		if (scan.pages.length === files.length)
			scan.pages.forEach((page, n) => scan.frame(page.id, job.regions?.[n] ?? null));
		scanJobs.discard(job.id);
	}

	function endScan() {
		run?.stop();
		run = null;
		importDialog.scanning = false;
	}

	async function scanned(draft: RecipeDraft, photos: File[]) {
		endScan();
		// Closed while the recipe was on the screen: its job is gone, so the
		// editor takes it rather than nothing, and a duplicate reopens the
		// dialog on its question.
		if (!importDialog.open) {
			if (!draft.duplicate) {
				putDraft({ draft, photos, photoFailed: false });
				await goto(resolve('/recipes/new'));
				return;
			}
			importDialog.open = true;
		}
		attached = photos;
		if (draft.duplicate) {
			importDialog.side = 'text';
			scanDuplicate = true;
			duplicate = draft;
			return;
		}
		await open(draft, startRead());
	}

	const FALLBACK: Partial<Record<ScanFailure, () => string>> = {
		refused: m.scan_fallback_refused,
		'no-recipe-in-text': m.scan_fallback_no_recipe,
		gone: m.scan_fallback_gone
	};

	function fellBack(text: string, reason: ScanFailure | null, photos: File[]) {
		// A scan always hands its photos back: none means the member's own text.
		const typed = !photos.length;
		endScan();
		raw = text;
		attached = typed ? null : photos;
		// Recognized text the AI just failed on imports as it is.
		if (!typed) aiHand = false;
		failure = null;
		fallback = null;
		// The member's own text comes back as it was: no recognized text to check.
		scanBanner = !reason
			? null
			: typed
				? m.import_ai_fallback()
				: (FALLBACK[reason] ?? m.scan_fallback_other)();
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

	/** "Recipe with AI": the field's text runs as a scan of text alone. */
	function writeWithAi() {
		if (models.state !== 'ready' || input.kind !== 'text' || overLimit || reading) return;
		failure = null;
		scanBanner = null;
		attached = null;
		newRun().write(input.text, models.ai);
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
		if (scanDuplicate) {
			scanDuplicate = false;
			attached = null;
			importDialog.side = 'photo';
			return;
		}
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

<!-- The AI's switch in the field's foot, where the text goes beside it. -->
{#snippet aiSwitch()}
	{#if writer}
		{@const Where = writer.local ? Lock : Cloud}
		<div class="flex min-h-9 items-center gap-2 text-caption">
			<Switch
				ai
				checked={aiOn}
				label={m.import_ai_switch()}
				disabled={input.kind === 'link' || reading}
				onchange={(on) => (aiHand = on)}
			/>
			<span
				aria-hidden="true"
				class="flex items-center gap-1.5 font-semibold transition-colors {aiOn
					? 'text-text'
					: 'text-text-muted'}"
			>
				<AiSparkle class="size-3.5 {aiOn ? '' : 'opacity-50 grayscale'}" />{m.import_ai_switch()}
			</span>
			<span
				class="ms-auto flex items-center gap-1 text-text-muted"
				title={writer.local ? m.scan_privacy_own_local() : m.scan_privacy_own_cloud()}
			>
				<Where class="size-3.5" aria-hidden="true" />
				<span aria-hidden="true">{writer.local ? m.scan_model_local() : m.scan_model_cloud()}</span>
				<span class="sr-only"
					>{writer.local ? m.scan_privacy_own_local() : m.scan_privacy_own_cloud()}</span
				>
			</span>
		</div>
	{/if}
{/snippet}

{#snippet sheetNote()}
	{#if served && mode}<PrivacyNote {mode} model={served} alternate={other} />{/if}
{/snippet}

{#snippet modelsFailed()}
	<p
		role="alert"
		class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-muted"
	>
		{m.scan_models_failed()}
		<Button variant="secondary" size="sm" onclick={loadModels}>
			{m.common_retry()}
		</Button>
	</p>
{/snippet}

<svelte:window onpaste={paste} ondragover={dragOver} ondrop={drop} />

{#if run && models.state === 'ready'}
	<!-- A new run is a new screen: nothing of the last one's state carries over. -->
	{#key run}
		<ScanRunScreen {run} ai={models.ai} oncancel={cancelScan} onnewphoto={newPhoto} />
	{/key}
{:else}
	<PasteForm
		bind:value={raw}
		onsubmit={submit}
		title={collecting ? m.scan_title() : m.import_title()}
		lead={collecting ? scanLead : m.import_lead()}
		quietLead={collecting}
		error={photo ? photoError : (scanBanner ?? failureText)}
		{rule}
		problem={photo ? null : refused}
		back={collecting ? { label: m.scan_back(), onclick: backToPicker } : undefined}
		fieldId="import-field"
		fieldLabel={m.import_field_label()}
		{placeholder}
		rows={fieldRows}
		disabled={reading}
		cancelLabel={m.import_cancel()}
		oncancel={ondone}
		submitLabel={!photo
			? m.import_submit()
			: !collecting
				? undefined
				: models.state === 'ready' && !mode
					? m.scan_submit_no_ai()
					: m.scan_submit()}
		canSubmit={photo
			? scan.pages.length > 0 && !scan.pending && models.state === 'ready' && !blocked
			: aiOn
				? input.kind === 'text' && !overLimit && !reading
				: input.kind !== 'empty' && !reading}
		fieldFooter={writer && !photo ? aiSwitch : undefined}
		aiSubmit={writer && !photo ? { on: aiOn, label: m.import_ai() } : undefined}
		actions={photo || !duplicate?.duplicate}
		note={collecting && served ? sheetNote : undefined}
	>
		{#snippet children(field, row)}
			{#if !collecting && !duplicate?.duplicate}
				<div class="mt-4">
					<SegmentedControl
						bind:value={importDialog.side}
						label={m.import_side_label()}
						track="surface"
						disabled={reading}
						options={[
							{ value: 'text', label: m.import_side_text() },
							{ value: 'photo', label: m.import_side_photo(), icon: Camera }
						]}
					/>
				</div>
			{/if}
			<!-- Each side of the swap fades in as a whole; the one it replaces goes
	     at once, so the two never stand in the sheet together. -->
			{#if photo}
				{#if blocked}
					<!-- Calm, not an error: nothing failed, the scan waits its turn. -->
					<div
						role="status"
						data-scan-room
						class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-accent px-3 py-2.5 text-body-sm text-accent-foreground"
					>
						<Clock class="size-4 shrink-0" aria-hidden="true" />
						<p class="min-w-0 flex-1">
							{room === 'own' ? m.scan_room_own() : m.scan_room_full()}
						</p>
						{#if ownScan}
							<Button variant="secondary" size="sm" onclick={() => (importDialog.resume = ownScan)}>
								{m.scan_room_show()}
							</Button>
						{/if}
					</div>
				{/if}
				<div id="scan-side">
					{#if collecting}
						<!-- The pages first, the choice under them; side by side in the
						     wide dialog, where the choice's column ends in the buttons
						     on the pages' bottom line. -->
						<div class="md:grid md:grid-cols-[3fr_2fr] md:gap-6">
							<PageTray
								pages={scan.pages}
								pending={scan.pending}
								onremove={removePage}
								onregion={(id, region) => scan.frame(id, region)}
								onmove={(from, to) => scan.move(from, to)}
								onfiles={addFiles}
							/>
							<div class="flex flex-col">
								{#if models.state === 'ready' && mode}
									<div class="mt-5 md:mt-4">
										<ScanModeChoice
											ai={models.ai}
											cover={scan.pages[0]}
											bind:mode={() => mode ?? 'photo', (next) => (mode = next)}
										/>
									</div>
								{:else if models.state === 'ready'}
									<!-- No AI: what the scan does instead, and what an AI adds;
									     its cards end on the cover's bottom line. -->
									<div class="mt-5 flex flex-1 flex-col md:mt-4">
										<ScanNoAi cover={scan.pages[0]} />
									</div>
								{:else if models.state === 'failed'}
									{@render modelsFailed()}
								{/if}
								<div class="mt-auto">{@render row()}</div>
							</div>
						</div>
					{:else if importDialog.resume || taking}
						<!-- A background scan waits for the models or its pages. -->
						{#if models.state === 'failed'}
							{@render modelsFailed()}
						{/if}
					{:else}
						<PhotoPicker onfiles={addFiles} />
					{/if}
				</div>
				{#if !collecting}{@render row()}{/if}
			{:else if duplicate?.duplicate}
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
					<!-- One quiet line under the field, always there so typing moves
					     nothing: what the field holds when that says something (a
					     link, the read under way), else how the text should look,
					     with the instruction for another AI behind it. -->
					<div class="mt-2 flex min-h-6 items-center gap-x-3 text-caption text-text-muted">
						{#if reading}
							<p class="flex items-center gap-1.5">{@render readingLine()}</p>
						{:else if input.kind === 'link'}
							<p class="flex items-center gap-1.5">
								<span class={chip}>{m.import_detected_link()}</span>
								{m.import_detected_link_host({ host: input.host })}
							</p>
						{:else}
							<button
								type="button"
								aria-expanded={exampleOpen}
								aria-controls="import-example"
								onclick={() => (exampleOpen = !exampleOpen)}
								class="-mx-1 flex items-center gap-1 rounded-sm px-1 font-semibold hover:text-text focus-visible:outline-2 focus-visible:outline-primary"
							>
								{m.import_example_toggle()}
								<ChevronDown
									class="size-3.5 transition-transform motion-reduce:transition-none {exampleOpen
										? 'rotate-180'
										: ''}"
									aria-hidden="true"
								/>
							</button>
							{#if fallback}
								<p class="ms-auto flex items-center gap-1.5">
									{m.import_source()}<span class={chip}>{fallback.host}</span>
								</p>
							{/if}
						{/if}
					</div>
					{#if exampleOpen && input.kind !== 'link'}
						<div
							transition:slide={{ duration: DURATION, easing: cubicOut }}
							id="import-example"
							class="mt-1 border-t border-dashed border-border pt-2.5 text-caption text-text-muted"
						>
							<div>
								<p class="mb-1.5 text-label font-bold uppercase">{m.import_example_label()}</p>
								<p
									class="rounded-md border border-border bg-surface-elevated px-3 py-2.5 whitespace-pre-line text-text"
								>
									{m.import_example()}
								</p>
								<p class="mt-1.5">{m.import_example_note()}</p>
							</div>
						</div>
					{/if}
					<!-- Another AI's instruction, or with the switch on a tip for
					     writing to this one: both in one cell, the taller one's
					     height, so the switch swaps them in place. -->
					<div class="mt-2 grid">
						<div
							class="transition-[opacity,visibility] duration-200 [grid-area:1/1] motion-reduce:transition-none {aiOn
								? 'invisible opacity-0'
								: ''}"
						>
							<AiInstruction kind="recipe" />
						</div>
						{#if writer}
							<div
								data-ai-tip
								class="flex flex-col justify-center rounded-md bg-surface px-3.5 py-3 transition-[opacity,visibility] duration-200 [grid-area:1/1] motion-reduce:transition-none md:bg-background {aiOn
									? ''
									: 'invisible opacity-0'}"
							>
								<p class="flex items-center gap-1.5 text-body-sm font-semibold text-text">
									<AiSparkle class="size-4" />{m.import_ai_tip_title()}
								</p>
								<p class="mt-1 text-caption text-text-muted">{m.import_ai_tip()}</p>
							</div>
						{/if}
					</div>
					{@render row()}
				</div>
			{/if}

			{#if admin && !collecting}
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
{/if}
