<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { Recipe } from '#lib/api/recipes.js';
	import type { RefineResult } from '#lib/api/refine.js';
	import type { Applied } from '#lib/recipe/refine-apply.js';
	import type { ScanJob, ScanMode } from '#lib/api/scan.js';
	import RefineInput, {
		emptyAnswer,
		sentKey,
		type InputNotice
	} from '#lib/components/refine/RefineInput.svelte';
	import ReviewStep from '#lib/components/refine/RefineReview.svelte';
	import RefineWait from '#lib/components/refine/RefineWait.svelte';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import ResponsiveDialog from '#lib/components/ui/ResponsiveDialog.svelte';
	import { focusField } from '#lib/components/import/PasteForm.svelte';
	import { scanPages } from '#lib/import.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { fromRecipe, toInput, type RecipeForm } from '#lib/recipe/form.js';
	import { refineDialog } from '#lib/recipe/refine-dialog.svelte.js';
	import { closeOnBack } from '#lib/ui/close-on-back.svelte.js';
	import { RefineReview } from '#lib/recipe/refine-review.svelte.js';
	import {
		dropSession,
		refineSessions,
		releaseSent,
		sentFromJob
	} from '#lib/recipe/refine-review.js';
	import type { RefineRun, RefineSent } from '#lib/recipe/refine.svelte.js';
	import { ownRunning, scanJobs } from '#lib/scan/jobs.svelte.js';
	import { AiModels } from '#lib/scan/models.svelte.js';
	import { defaultMode, modelFor, ScanPages, type ScanPage } from '#lib/scan/pages.svelte.js';

	// The refine of the recipe open in the editor: the input, the wait while
	// the job runs, and the review of its answer. The input lives as long as
	// the editor, so closing the dialog keeps it; a started job keeps what
	// was sent in `refineSessions`, for the way back to the input, and a
	// closed review keeps its choices there.
	let {
		open = $bindable(false),
		// Only written here, for the editor's `bind:held`.
		// eslint-disable-next-line no-useless-assignment
		held = $bindable(false),
		run,
		form,
		recipeId,
		hasQueuedPhotos,
		hasPhotos,
		save,
		onstarted,
		onresult,
		onapplied
	}: {
		open?: boolean;
		/**
		 * Read only: a review is held here, on the screen or kept after an
		 * Undo for the next opening; false once it is applied, discarded or
		 * left for the input.
		 */
		held?: boolean;
		/** The editor's refine job. */
		run: RefineRun;
		/** The editor's form as it is now: what is sent, and what the review is checked against. */
		form: RecipeForm;
		/** The saved recipe; absent for a new one. */
		recipeId?: string;
		/** A draft with photos still to upload: it is saved before the AI starts. */
		hasQueuedPhotos: boolean;
		/** The recipe has a photo, stored or queued: the review offers no title image then. */
		hasPhotos: boolean;
		/** The editor's Save without leaving; null when it did not go through. */
		save: () => Promise<Recipe | null>;
		/** A job started from here: the editor's way back knows it. */
		onstarted: (id: string) => void;
		/** An answer arrived, before its review is built: a new recipe's editor may seed from it. */
		onresult: (result: RefineResult) => void;
		/**
		 * The chosen changes are in the form. `undo` puts the form back and
		 * keeps the review with every choice, for the dialog's next opening;
		 * false once the form moved, which `canUndo` tells (reactively).
		 * `forget` lets go of what was sent, once no Undo can lead back to it.
		 */
		onapplied: (
			applied: Applied,
			undo: () => boolean,
			forget: () => void,
			canUndo: () => boolean
		) => void;
	} = $props();

	let side = $state<'text' | 'photo'>('text');
	let text = $state('');
	let photoNote = $state('');
	let scanMode = $state<ScanMode | null>(null);
	const scan = new ScanPages();
	// Leaving the editor (a saved draft's included) lets go of the tray's previews.
	$effect(() => () => scan.clear());
	const models = new AiModels((ai) => (scanMode ??= defaultMode(ai)));
	let notice = $state<InputNotice | null>(null);
	/** What an empty answer came back for (`sentKey`), once it is back in the input. */
	let stale = $state<string | null>(null);
	/** The review of the answer on the screen, and the job it belongs to (gone after an Undo). */
	let review = $state.raw<{ id: string; model: RefineReview } | null>(null);
	/** "Discard" or "Back to your input" asks first; the kind outlasts the confirm's closing. */
	let confirming = $state(false);
	let confirmFor = $state<'discard' | 'back'>('discard');
	function confirm(kind: 'discard' | 'back') {
		confirmFor = kind;
		confirming = true;
	}
	const confirmCopy = $derived(
		confirmFor === 'back'
			? {
					title: m.refine_back_confirm_title(),
					text: m.refine_back_confirm_text(),
					confirm: m.refine_back_confirm_go(),
					cancel: m.refine_back_confirm_keep()
				}
			: {
					title: m.refine_confirm_title(),
					text: m.refine_confirm_text(),
					confirm: m.refine_review_discard(),
					cancel: m.refine_confirm_keep()
				}
	);

	/** The review the member went on to; until then a finished answer stays on the wait. */
	let reviewed = $state<string | null>(null);
	/**
	 * This opening began on the review: it and its wait keep the review's
	 * 720px, where a review reached from the wait keeps the wait's 960px.
	 */
	let onReview = $state(false);
	// An answer without a change (the service's `nothing`) gives the input
	// back; one with changes waits to be reviewed.
	const step = $derived(
		run.phase === 'sending' || run.phase === 'waiting'
			? 'wait'
			: review
				? reviewed === review.id
					? 'review'
					: 'wait'
				: run.phase === 'done' && run.result && !run.result.nothing
					? 'wait'
					: 'input'
	);
	$effect(() => {
		held = review !== null;
	});
	// Before the DOM, so the dialog opens at its width.
	$effect.pre(() => {
		if (open) untrack(() => (onReview = step === 'review'));
	});
	/** What the review's job was sent with, for its changed callout; unknown after a reload without its session. */
	const asked = $derived.by(() => {
		if (!review) return undefined;
		const sent = refineSessions.get(review.id)?.input;
		if (sent) return { note: sent.note !== '', photos: sent.pages.length > 0 };
		const job = run.id === review.id ? run.job : null;
		return job ? { note: !!job.refine?.note, photos: job.photos > 0 } : undefined;
	});

	// The capsule steps aside while the dialog shows its job; the scans stream
	// keeps the room live, so a full model is said before anything is sent.
	$effect(() => {
		refineDialog.open = open;
		if (open)
			untrack(() => {
				models.want(true);
				void scanJobs.refresh();
			});
	});
	$effect(() => () => {
		refineDialog.open = false;
	});

	// A draft saved for a start that was then refused: its input and card are back here.
	$effect(() => {
		const pending = refineDialog.pending;
		if (!pending || pending.recipeId !== recipeId) return;
		untrack(() => {
			refineDialog.pending = null;
			restore(pending.sent);
			releaseSent(pending.sent);
			notice = pending.notice;
			open = true;
		});
	});

	// Closed while waiting, or while still sending (the start then turns into a wait): the
	// job runs on for the capsule and the push, never followed or marked seen off screen.
	$effect(() => {
		if (!open && run.phase === 'waiting') untrack(() => run.stop());
	});

	// The wait turning into the review takes its focused button away: the title takes the
	// focus, so a screen reader says what is on the screen now. Back on the wait, "Continue"
	// takes it, after the dialog's focus trap took the gone chevron's.
	let lastStep = untrack(() => step);
	$effect(() => {
		const now = step;
		if (open && now === 'review' && lastStep !== 'review')
			void tick().then(() => document.getElementById('refine-review-title')?.focus());
		if (open && now === 'wait' && lastStep === 'review')
			setTimeout(() => document.querySelector<HTMLElement>('[data-scan-open]')?.focus());
		lastStep = now;
	});

	// The job's end: an answer opens its review, an empty one or a failure
	// gives the input back with a card saying so, and the job goes.
	$effect(() => {
		const phase = run.phase;
		untrack(() => {
			if (phase === 'failed') void failed();
			else if (phase === 'done' && run.result && review?.id !== run.id) arrived(run.result);
		});
	});

	const mode = $derived<ScanMode>(side === 'photo' ? (scanMode ?? 'photo') : 'text');
	const busy = $derived.by(() => {
		const room = scanJobs.room?.[mode] ?? 'free';
		if (room === 'free') return null;
		const own = room === 'own' ? ownRunning(scanJobs.jobs, mode) : null;
		return own ? (own.refine ? 'refine' : 'scan') : 'other';
	});

	/** Each page with a fresh preview of its own. */
	const fresh = (pages: ScanPage[]) =>
		pages.map((page) => ({ ...page, preview: URL.createObjectURL(page.prepared) }));

	/**
	 * The input as sent: the note of its side, the pages in their order, each
	 * with a preview of its own (the wait shows them after the tray let go of
	 * its own); `dropSession` or `releaseSent` revokes them.
	 */
	function sentNow(): RefineSent {
		return {
			side,
			note: (side === 'text' ? text : photoNote).trim(),
			pages: side === 'photo' ? fresh(scan.pages) : [],
			scanMode: scanMode ?? 'photo'
		};
	}

	/** The input back as it was sent, each page with a fresh preview; the other side's stays. */
	function restore(sent: RefineSent) {
		side = sent.side;
		if (sent.side === 'text') {
			text = sent.note;
			return;
		}
		photoNote = sent.note;
		scanMode = sent.scanMode;
		scan.clear();
		scan.pages = fresh(sent.pages);
	}

	/**
	 * What this editor holds of job `id`'s input: its session's, or that of a start
	 * still under way, whose answer beat the start's own return (`begin`).
	 */
	const keptOf = (id: string) =>
		refineSessions.get(id)?.input ?? (id === (run.id ?? run.lost) ? starting : null);

	/** What job `id` was sent with: this session's memory, else rebuilt from the job. */
	async function sentOf(id: string, job: ScanJob | null): Promise<RefineSent | null> {
		const kept = keptOf(id);
		if (kept) return kept;
		const listed = job ?? scanJobs.jobs.find((j) => j.id === id);
		return listed ? sentFromJob(listed).catch(() => null) : null;
	}

	/** Puts job `id`'s input back in the form and forgets the job's session; the input, if any. */
	async function giveBack(id: string, job: ScanJob | null) {
		const kept = keptOf(id);
		const sent = await sentOf(id, job);
		if (sent) restore(sent);
		// One rebuilt from the job (after a reload) is no session's to revoke.
		if (sent !== kept) releaseSent(sent ?? undefined);
		dropSession(id);
		return sent;
	}

	/** A started job holds the input of the side it was sent from; that side starts empty. */
	function clearInput(sent: RefineSent) {
		notice = null;
		if (sent.side === 'text') {
			text = '';
			return;
		}
		photoNote = '';
		// The sent input has previews of its own (`sentNow`): the tray's go.
		scan.clear();
	}

	async function failed() {
		const { id, job, reason } = run;
		if (reason === 'gone') {
			// What was sent comes back, as on any failure; the service has nothing left to give.
			if (run.lost) await giveBack(run.lost, null);
			toast(m.refine_gone());
			open = false;
			void run.take();
			return;
		}
		notice = reason;
		// The job's photos come back before the job goes.
		if (id) await giveBack(id, job);
		void run.take();
	}

	function arrived(result: RefineResult) {
		const id = run.id!;
		if (result.nothing) {
			// An answer may beat the start's own return: no session or listed job knows
			// the input yet, but `starting` does, and the same note must stay refused.
			const asked = starting;
			const sent = refineSessions.get(id)?.input ?? asked;
			// Pages sent without a note that give nothing: a blank page, or one of
			// this dish with nothing missing. A note's empty answer is "nothing".
			const unasked =
				!!(sent?.pages.length || run.job?.photos) && !(sent?.note ?? run.job?.refine?.note);
			// Lines it could not read are not "nothing to change".
			notice =
				result.answer.unreadable > 0
					? 'unreadable'
					: result.answer.otherRecipe
						? 'other-recipe'
						: unasked
							? 'empty-pages'
							: 'nothing';
			stale = null;
			// The job stays until the next send or the import: after a reload its
			// answer brings this card and the photos back (`sentOf`).
			void giveBack(id, run.job).then((sent) => {
				// Unknown, it was the input as it is now without a note.
				stale = sentKey(
					sent ?? asked ?? { side, note: '', scanMode: scanMode ?? 'photo', pages: scan.pages }
				);
			});
			return;
		}
		onresult(result);
		build(id, result);
	}

	/**
	 * Builds job `id`'s review, on `kept`'s choices where it rebuilds one. An
	 * answer may beat the start's own return, before the session holds the input.
	 */
	function build(id: string, result: RefineResult, kept?: RefineReview) {
		const session = refineSessions.get(id);
		// A review closed with its choices opens on them again, or on the wait it was left for.
		if (session?.review && !session.atWait) reviewed = id;
		const sent = session?.input ?? starting;
		review = {
			id,
			model: new RefineReview(
				result,
				form,
				kept?.memory() ?? session?.review,
				// Like an import's photo: the whole page for the gallery, with the region it read.
				(sent?.pages ?? []).map((page) => ({ file: page.gallery, region: page.region })),
				!hasPhotos
			)
		};
	}

	/** What a start still under way sent, until its session holds it: the wait shows it while sending. */
	let starting = $state.raw<RefineSent | null>(null);

	/** Starts the job; `sent` is the input, as typed or as asked again. */
	/** An empty answer's job, kept for its card (`arrived`), goes once the input moves on. */
	function dropEmpty() {
		if (run.phase === 'done' && !review) void run.take();
	}

	async function begin(sent: RefineSent, recipe = toInput(form), id = recipeId) {
		dropEmpty();
		starting = sent;
		await run.start(recipe, id, sent);
		starting = null;
		if (!run.id || run.phase === 'failed') return false;
		refineSessions.set(run.id, { input: sent });
		shown = { id: run.id, sent };
		onstarted(run.id);
		return true;
	}

	async function send() {
		notice = null;
		const sent = sentNow();
		if (!hasQueuedPhotos) {
			if (!(await begin(sent))) return releaseSent(sent);
			// An empty answer can beat the start's own return: its card and the input
			// it gave back (`arrived`) stay, and the session begin set after it goes.
			const early = run.phase === 'done' && !review ? notice : null;
			clearInput(sent);
			if (early) {
				notice = early;
				restore(sent);
				// After the last restore: a job rebuilt meanwhile names its pages anew.
				stale = sentKey(sent);
				dropSession(run.id!);
			}
			return;
		}
		// The photos must exist before the AI may name them: Save first, and
		// the saved recipe's editor follows the job from there.
		open = false;
		const saved = await save();
		if (!saved) return releaseSent(sent);
		const started = await begin(sent, toInput(fromRecipe(saved)), saved.id);
		// A start refused after the save: the saved recipe's editor gives the input back with its
		// card. `failed()` may have taken the job already, its reason kept in `notice`.
		if (!started)
			refineDialog.pending = {
				recipeId: saved.id,
				sent,
				notice: notice ?? (run.reason as InputNotice | null) ?? 'unreachable'
			};
		const query = started ? `?refine=${encodeURIComponent(run.id!)}` : '';
		await goto(`${resolve('/recipes/[slug]/edit', { slug: saved.slug })}${query}`);
	}

	/** "Import as a new recipe": the import scans fresh copies of the photos; the input keeps its own. */
	function importNew() {
		dropEmpty();
		open = false;
		scanPages(fresh(scan.pages), scanMode ?? 'photo');
	}

	/**
	 * An answer's card offers Discard once its input is back (`arrived` sets
	 * `stale` then): before, the job still holds the photos a reload restores.
	 */
	const discardable = $derived(run.phase === 'done' && !review && !!notice && stale !== null);

	/** "Discard" on an answer's card: its job and the card go; the input stays for another try. */
	function dismiss() {
		dropEmpty();
		notice = null;
	}

	/**
	 * Keeps the review's choices and its step for a later opening, also for a
	 * review rebuilt after a reload, which no session entry holds yet.
	 */
	function keep(atWait: boolean) {
		if (review)
			refineSessions.set(review.id, {
				...refineSessions.get(review.id),
				review: review.model.memory(),
				atWait
			});
	}

	/** The review on the screen, whose open edit is kept before it goes. */
	let reviewStep = $state<ReturnType<typeof ReviewStep>>();

	/** Leaves the job running: closing, Escape, the handle, the backdrop. */
	function close() {
		if (reviewStep && !reviewStep.commitEdit()) return;
		// A finished answer never reviewed keeps nothing and reopens on its wait.
		if (review && (reviewed === review.id || refineSessions.get(review.id)?.review))
			keep(reviewed !== review.id);
		open = false;
	}

	/** The review's chevron and Back: the finished wait again, the choices kept. */
	function toWait() {
		if (reviewStep && !reviewStep.commitEdit()) return;
		keep(true);
		reviewed = null;
	}
	// Back on the review steps to the wait instead of closing; this watcher is newer than the dialog's.
	closeOnBack(() => open && step === 'review', toWait);

	/** "Cancel" in the wait: the job ends and the input is back. */
	async function cancel() {
		const { id, job } = run;
		// The input first: the cancel lets go of the job that may rebuild it.
		if (id) await giveBack(id, job);
		await run.cancel();
	}

	/** The review's job goes, and its memory with it. */
	function drop() {
		if (review) dropSession(review.id);
		review = null;
		onReview = false;
		void run.take();
	}

	/** Writes the choices into the form; a form that moved switches the review to changed mode instead. */
	function apply() {
		if (!review) return;
		const kept = review;
		const applied = kept.model.apply(form);
		if (!applied) return;
		// What was sent stays while Undo may lead back to it.
		review = null;
		void run.take(true);
		open = false;
		onapplied(
			applied,
			() => {
				// A later refine running leaves this review nowhere to come back to.
				if (run.phase !== 'idle' || !kept.model.canUndo(form)) return false;
				kept.model.restore(form);
				review = kept;
				reviewed = kept.id;
				return true;
			},
			() => dropSession(kept.id),
			() => run.phase === 'idle' && kept.model.canUndo(form)
		);
	}

	function discard() {
		drop();
		open = false;
	}

	async function back() {
		const id = review?.id ?? run.id;
		if (id) await giveBack(id, run.job);
		drop();
	}

	/** "Ask again": the same input on the form as it is now, straight to the wait. */
	async function ask() {
		const id = review?.id ?? run.id;
		// The input comes back to the tray, and goes again as sent from there.
		const sent = id ? await giveBack(id, run.job) : null;
		drop();
		if (!sent) return;
		const again = sentNow();
		if (await begin(again)) clearInput(again);
		else releaseSent(again);
	}

	/**
	 * What the wait shows: what is being sent or was sent from here, else what
	 * the job keeps. Until the start returns no session holds the input (the run
	 * has no id while sending), so only `starting` knows the side and mode sent.
	 */
	let shown = $state.raw<{ id: string; sent: RefineSent } | null>(null);
	const waitSent = $derived(
		starting ||
			(shown?.id === run.id && shown.sent) ||
			(run.id && refineSessions.get(run.id)?.input) || {
				side: (run.job?.photos ?? 0) > 0 ? ('photo' as const) : ('text' as const),
				note: run.job?.refine?.note ?? '',
				pages: [],
				scanMode: run.job?.mode ?? 'photo'
			}
	);
	const waitModel = $derived(
		run.job?.model ??
			(models.ai
				? modelFor(models.ai, waitSent.side === 'text' ? 'text' : waitSent.scanMode)
				: null)
	);
	// After a reload no session holds what was sent: the wait fetches the job's
	// photos and keeps them as its session's input, for the way back too.
	let fetching: string | null = null;
	$effect(() => {
		const id = run.id;
		const job = run.job;
		// A review built before the job was known fetches them too.
		const bare = review?.id === id && !review.model.photos.length;
		if ((step !== 'wait' && !bare) || !id || !job?.photos || fetching === id) return;
		// A start still under way holds the input itself (`keptOf`).
		if (shown?.id === id || keptOf(id)) return;
		fetching = id;
		sentFromJob(job).then(
			(sent) => {
				if (run.id !== id || refineSessions.get(id)?.input) return releaseSent(sent);
				refineSessions.set(id, { ...refineSessions.get(id), input: sent });
				shown = { id, sent };
				// A review built before the photos were here offers their pages now, its choices kept.
				if (review?.id === id && !review.model.photos.length && sent.pages.length)
					build(id, review.model.result, review.model);
			},
			() => {}
		);
	});
</script>

<ResponsiveDialog
	bind:open={() => open, (next) => (next ? (open = true) : close())}
	wide={(step === 'wait' || step === 'review') && !onReview
		? 'stage'
		: step === 'review' ||
			step === 'wait' ||
			// The pages and their column want the stage's room: the note sits under the choice.
			(step === 'input' && side === 'photo' && scan.pages.length + scan.pending > 0 && 'stage')}
	fill={step !== 'input' || side === 'text' || scan.pages.length + scan.pending > 0}
	onOpenAutoFocus={step === 'input' && side === 'text'
		? focusField('refine-field', { touch: false })
		: undefined}
>
	{#if step === 'wait'}
		<RefineWait
			{run}
			result={review?.model.result ?? (run.phase === 'done' ? run.result : null)}
			reviewed={review?.model.proposals ?? null}
			recipe={toInput(form)}
			sent={waitSent}
			cover={!hasPhotos}
			model={waitModel}
			oncancel={cancel}
			onleave={close}
			onreview={() => {
				reviewed = review?.id ?? null;
			}}
			onback={() => (review?.model.chosen ? confirm('back') : back())}
			ondiscard={() => confirm('discard')}
		/>
	{:else if step === 'review' && review}
		<ReviewStep
			bind:this={reviewStep}
			review={review.model}
			{form}
			{recipeId}
			onapply={apply}
			ondiscard={() => confirm('discard')}
			onback={toWait}
			onask={ask}
			{asked}
		/>
	{:else}
		<RefineInput
			bind:side
			bind:text
			bind:photoNote
			bind:scanMode
			{scan}
			{models}
			{notice}
			stale={emptyAnswer(notice) ? stale : null}
			{busy}
			saveFirst={hasQueuedPhotos}
			title={form.title}
			onsubmit={send}
			onimport={side === 'photo' && scan.pages.length > 0 ? importNew : undefined}
			ondiscard={discardable ? dismiss : undefined}
			oncancel={() => (open = false)}
		/>
	{/if}
</ResponsiveDialog>

<ConfirmDialog
	bind:open={confirming}
	title={confirmCopy.title}
	text={confirmCopy.text}
	confirmLabel={confirmCopy.confirm}
	cancelLabel={confirmCopy.cancel}
	destructive
	onconfirm={() => (confirmFor === 'back' ? back() : discard())}
/>
