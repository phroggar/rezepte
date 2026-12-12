<script lang="ts">
	import type { RefineRecipe, RefineResult } from '#lib/api/refine.js';
	import type { AiModelName } from '#lib/api/settings.js';
	import ScanScreen from '#lib/components/import/ScanScreen.svelte';
	import { tally, type Proposal } from '#lib/refine/bulk.js';
	import { markedRecipe } from '#lib/refine/marked.js';
	import { buildReview } from '#lib/recipe/refine-review.js';
	import type { RefineRun, RefineSent } from '#lib/recipe/refine.svelte.js';
	import { elapsedSince } from '#lib/scan/jobs.svelte.js';
	import type { RefineScan, ScanView } from '#lib/scan/run.svelte.js';

	// The refine's wait is the import's scan screen with the refine's input:
	// a note alone is the member's text on the stage, photos are scanned as
	// the import scans them. The card is the recipe as sent with the answer's
	// changes marked as they stream in; done, it stays until the member goes
	// on to the review or back to the input.
	let {
		run,
		result,
		reviewed,
		recipe,
		sent,
		cover,
		model,
		oncancel,
		onleave,
		onreview,
		onback,
		ondiscard
	}: {
		run: RefineRun;
		/** The finished answer, once there is one to review. */
		result: RefineResult | null;
		/** The review's proposals once it is built: the done tally counts them, never a second build. */
		reviewed: Proposal[] | null;
		/** The recipe as sent, until the answer's own copy arrives. */
		recipe: RefineRecipe;
		/** What was sent; the note alone after a reload until the job's photos are here. */
		sent: Pick<RefineSent, 'note' | 'pages' | 'side' | 'scanMode'>;
		/** The review offers the first page as the title image (`buildReview`'s `cover`). */
		cover: boolean;
		model: AiModelName | null;
		oncancel: () => void;
		onleave: () => void;
		onreview: () => void;
		onback: () => void;
		ondiscard: () => void;
	} = $props();

	// The model's time from the job's own times: a reload keeps counting,
	// and done it holds what the model took.
	const elapsed = elapsedSince(
		() => run.job?.startedAt ?? null,
		() => run.job?.finishedAt ?? null
	);
	const shown = $derived(result ?? run.preview);
	const answer = $derived(shown?.answer);
	const marked = $derived(markedRecipe(shown?.recipe ?? recipe, answer));
	/** The review's own proposals of the answer so far, so the tally announces what it will show. */
	const proposals = $derived(
		reviewed ?? (shown ? buildReview(shown, sent.pages.length, cover).proposals : [])
	);
	/** The proposals as last seen, to light the kind of the newest one. */
	let seen = new Set<string>();
	let grew: RefineScan['active'] = null;
	const kindOf = {
		add: 'added',
		change: 'changed',
		delete: 'removed',
		related: 'changed'
	} as const;
	const changes = $derived.by(() => {
		// In the review's order, so of several new proposals the lowest is the newest.
		// A sent page is offered from the start: the AI did not write it.
		for (const p of proposals)
			if (!seen.has(p.id) && !p.id.startsWith('photo:')) grew = kindOf[p.kind];
		seen = new Set(proposals.map((p) => p.id));
		return tally(proposals);
	});
	const refine = $derived({
		marked,
		wrote: run.preview?.words ?? 0,
		changes,
		active: grew,
		note: sent.side === 'photo' ? sent.note.trim() : '',
		hints: result?.answer.hints,
		onback,
		ondiscard,
		onleave
	});

	const view: ScanView = {
		get phase() {
			return result ? 'done' : run.phase === 'sending' ? 'reading' : 'writing';
		},
		get mode() {
			return sent.side === 'text' ? 'text' : sent.scanMode;
		},
		get pages() {
			return sent.pages;
		},
		get page() {
			return run.page;
		},
		set page(n) {
			run.page = n;
		},
		get typed() {
			return sent.side === 'text' ? sent.note : null;
		},
		written: null,
		get model() {
			return model;
		},
		get elapsed() {
			return elapsed.current;
		},
		outcome: null,
		get read() {
			return !run.recognizing;
		},
		get words() {
			return run.words;
		},
		get texts() {
			return run.texts;
		},
		lockMissing: false,
		open() {
			onreview();
			return true;
		},
		get refine() {
			return refine;
		}
	};
</script>

<ScanScreen run={view} ai={{ text: null, image: null }} {oncancel} onnewphoto={() => {}} />
