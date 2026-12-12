<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import Maximize2 from '@lucide/svelte/icons/maximize-2';
	import Minimize2 from '@lucide/svelte/icons/minimize-2';
	import Bell from '@lucide/svelte/icons/bell';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import Sun from '@lucide/svelte/icons/sun';
	import { Dialog } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import { untrack, type Snippet } from 'svelte';
	import { Tween, prefersReducedMotion } from 'svelte/motion';
	import { fade, fly } from 'svelte/transition';
	import type { Settings } from '#lib/api/settings.js';
	import ScanCard from '#lib/components/import/ScanCard.svelte';
	import ScanFailure from '#lib/components/import/ScanFailure.svelte';
	import ScanStage from '#lib/components/import/ScanStage.svelte';
	import PageStrip from '#lib/components/import/PageStrip.svelte';
	import GlowBox from '#lib/components/scan/GlowBox.svelte';
	import StageChip from '#lib/components/scan/StageChip.svelte';
	import PrivacyNote from '#lib/components/scan/PrivacyNote.svelte';
	import ScanTally from '#lib/components/scan/ScanTally.svelte';
	import AiHints from '#lib/components/scan/AiHints.svelte';
	import SavedCheck from '#lib/components/icons/SavedCheck.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { deviceState } from '#lib/push.svelte.js';
	import { SWEEP_MS, ScanRun, type ScanView } from '#lib/scan/run.svelte.js';
	import { lateAfter, writingPart } from '#lib/scan/run.js';
	import {
		BODY,
		huggingWidth,
		PEEK,
		phoneFrameHeight,
		raisedHeight,
		restingHeight,
		scanSteps,
		SIDE,
		WIDE_SIDE,
		sideWidth,
		type StepState
	} from '#lib/scan/layout.js';
	import { importDialog } from '#lib/import.svelte.js';
	import { narrow } from '#lib/ui/narrow.js';
	import AiClock from '#lib/components/scan/AiClock.svelte';

	// The scan screen as a relay: the stage watches what works right now.
	// First the photo, with the words text recognition finds or the AI's
	// glow while it looks at the photo itself; then, once the AI writes, the
	// recipe takes the room and the photo steps aside, one click or tap away.
	// The connected steps run along it, and what has been found is counted
	// live in one tally: the words, then the ingredients and the steps the AI
	// writes. On a phone the photo keeps the stage and the recipe card slides
	// over it; the rows around the stage keep one height. A refine (`run.refine`)
	// runs on the same screen: the card is the recipe being refined with its
	// changes marked, the tally counts its input's words as the scan does,
	// then its changes by kind, and done it stays here, on to its review or back.
	let {
		run,
		ai,
		oncancel,
		onnewphoto
	}: {
		run: ScanView;
		ai: Settings['ai'];
		/** Back to the pages; the run is canceled by then. */
		oncancel: () => void;
		/** Back to the picker for other photos. */
		onnewphoto: () => void;
	} = $props();

	const phone = $derived(narrow.current);
	const failed = $derived(run.phase === 'failed');
	const done = $derived(run.phase === 'done');
	const photoMode = $derived(run.mode === 'photo');
	const count = $derived(run.pages.length);
	/** The member's own text, set as a sheet where a photo would be. */
	const typed = $derived(run.typed !== null);
	// A run of the member's own text keeps the action's name and is never
	// called a scan, nor promises photos that are not there.
	const refine = $derived(run.refine);
	const title = $derived(refine ? m.refine_input_title() : typed ? m.import_ai() : m.scan_title());
	const doneLabel = $derived(refine ? m.scan_capsule_refine_done() : m.import_ai_done());
	/** What the AI noticed about its answer, once done. */
	const hints = $derived(done ? ((refine ? refine.hints : run.written?.hints) ?? []) : []);
	const failedLabel = $derived(typed ? m.import_ai_failed() : m.scan_capsule_failed());
	/** The recipe as the service reads the answer so far: the card renders it, never parses. */
	const recipe = $derived(run.written?.recipe);
	/** A refine has written once its answer has a word or a change. */
	const refineWrote = $derived(
		!!refine &&
			refine.wrote + refine.changes.added + refine.changes.changed + refine.changes.removed > 0
	);
	const part = $derived(refine ? (refineWrote ? 'steps' : 'none') : writingPart(recipe));
	/** The AI has begun to write what it read. */
	const writes = $derived(part !== 'none');
	const ingredientCount = $derived(
		recipe?.ingredientGroups.reduce((sum, group) => sum + group.ingredients.length, 0) ?? 0
	);
	// In photo mode the AI looks at the photo itself until it writes: the
	// photo wears the glow then, never word boxes; afterwards the card does.
	const looking = $derived(
		photoMode && !writes && (run.phase === 'reading' || run.phase === 'writing')
	);
	// The glow means an AI works: once it is done or failed, it goes.
	const glow = $derived(!!run.mode && run.phase === 'writing' && !looking);

	// The stage hands its focus from the photo to the recipe once the AI
	// has written for a moment, so the word boxes stay in view while the AI
	// reads in silence, and a fast model's first line does not move the
	// layout just before the end does. A scan opened while the AI already
	// writes starts on the recipe. A choice of the member's holds until the
	// scan ends; done, the recipe has the room again, the photo one click away.
	const HANDOVER_MS = 1600;
	let settled = $state(untrack(() => writes));
	$effect(() => {
		if (!writes) {
			settled = false;
			return;
		}
		if (untrack(() => settled)) return;
		const timer = setTimeout(() => (settled = true), HANDOVER_MS);
		return () => clearTimeout(timer);
	});
	let chosen = $state<'photo' | 'result' | null>(null);
	const focus = $derived(
		!run.mode
			? 'photo'
			: failed
				? 'result'
				: done
					? (chosen ?? 'result')
					: (chosen ?? (run.phase === 'writing' && settled ? 'result' : 'photo'))
	);
	const toggle = () => (chosen = focus === 'photo' ? 'result' : 'photo');

	type Step = { label: string; state: StepState; ai: boolean };
	const LABEL = $derived({
		look: m.scan_step_look,
		read: m.scan_step_read,
		write: refine ? m.refine_step_write : m.scan_step_write,
		done: m.scan_step_done
	});
	const steps = $derived(
		scanSteps({
			mode: run.mode,
			typed,
			phase: run.phase,
			outcome: run.outcome,
			read: run.read,
			writes
		}).map(({ kind, state }): Step => ({
			label: LABEL[kind](),
			state,
			ai: kind === 'look' || kind === 'write'
		}))
	);

	/** A step's color as a bar: the phone's segment, the computer's line to the next. */
	const tone = (step: Step) =>
		step.state === 'done'
			? 'bg-primary'
			: step.state === 'now'
				? step.ai
					? 'flow-line flow-line-ai'
					: 'flow-line'
				: step.state === 'stuck'
					? 'bg-destructive'
					: 'bg-border';

	/** The step at work, or stuck: the phone names it under its step bar. */
	const current = $derived(
		steps.find((s) => s.state === 'now' || s.state === 'stuck') ?? steps[steps.length - 1]
	);
	/** The page being read, beside the step that reads it. */
	const pageOf = $derived(
		!failed && !done && !run.read && !photoMode && count > 1
			? m.scan_page_of({ number: run.page + 1, count })
			: ''
	);
	/** The model's time from the job's start, counting, then what it took: null before it works. */
	const seconds = $derived(run.model && (run.phase === 'writing' || done) ? run.elapsed : null);
	// What to expect, never a made-up progress. Past the usual wait the
	// line says it runs on without the member watching.
	const late = $derived(!!run.model && run.elapsed >= lateAfter(run.model.local));
	const wait = $derived(
		!run.model
			? ''
			: late
				? m.scan_wait_late()
				: run.model.local
					? m.scan_wait_local()
					: m.scan_wait_cloud()
	);
	/** Leaving: a push says when it ends only where this device gets them. */
	const leaveNote = $derived(deviceState() === 'enabled' ? m.scan_leave() : m.scan_leave_bar());
	// Leaving is not canceling: the job runs on behind a closed dialog and
	// the capsule takes it. A cancel after half a minute asks first, in place.
	// The phone keeps no line for the promise on screen: it says it on the way out.
	// A refine's way back is the editor's own, so it leaves without the toast.
	const leave = () => {
		if (refine) return refine.onleave();
		if (phone) toast(leaveNote);
		importDialog.open = false;
	};
	let confirming = $state(false);
	const asking = $derived(confirming && run.phase === 'writing');
	function cancel() {
		if (run.phase === 'writing' && run.elapsed >= 30) confirming = true;
		else oncancel();
	}
	// A swap of the controls under the focus (the question before a cancel,
	// a new phase: reading to writing, a failure) hands the focus to the
	// first button of the new row, so a keyboard keeps its place rather than
	// landing on the sheet's handle. Only a focused control that went counts:
	// one that stays keeps the focus. Done, "Open recipe" takes it wherever
	// it was: the result waits for it. `document.activeElement` is not
	// reactive, so the phase is what wakes both effects.
	let focused: Element | null = null;
	let toOpen = false;
	$effect.pre(() => {
		void asking;
		void run.phase;
		const active = document.activeElement;
		focused = active?.closest('[data-scan-actions], [data-scan-switch]') ? active : null;
		toOpen = done;
	});
	$effect(() => {
		void asking;
		void run.phase;
		const gone = !!focused && !focused.isConnected;
		focused = null;
		if (!toOpen && !gone) return;
		toOpen = false;
		(
			document.querySelector<HTMLElement>('[data-scan-open]') ??
			document.querySelector<HTMLElement>('[data-scan-actions] button')
		)?.focus();
	});
	// A run that tries again starts over: no question left open, no choice
	// of the member's, and the lines come in again with their sweep.
	$effect(() => {
		const phase = run.phase;
		untrack(() => {
			if (phase !== 'writing') confirming = false;
			if (phase === 'done') chosen = null;
			if (phase === 'reading') {
				chosen = null;
				arrived.length = 0;
			}
		});
	});

	// The no-text screen offers the image model when the photos did not go to it.
	const offer = $derived(run.outcome === 'no-text' && run.mode !== 'photo' ? ai.image : null);

	// The words text recognition finds, counted up with the sweep that boxes
	// them; photo mode counts none: none go to the AI.
	const wordsTotal = $derived(
		run.typed !== null
			? run.typed.split(/\s+/).filter(Boolean).length
			: run.words.reduce((sum, page) => sum + (page?.length ?? 0), 0)
	);
	const wordsTween = Tween.of(() => wordsTotal, { duration: SWEEP_MS });
	const words = $derived(
		prefersReducedMotion.current ? wordsTotal : Math.round(wordsTween.current)
	);
	/** What the AI has written so far, counted from the start of its part. */
	const aiCounting = $derived(
		!!run.mode && !failed && (photoMode || run.phase === 'writing' || done)
	);
	const tallyActive = $derived(
		done || failed
			? null
			: !photoMode && !run.read
				? 'words'
				: refine
					? refine.active
					: !aiCounting
						? null
						: part === 'steps'
							? 'steps'
							: 'ingredients'
	);
	// A failure keeps only the words text recognition found: the AI's
	// counts went with its answer, and a row of zeros says nothing. A photo
	// refine's tally has nothing to count until its first change.
	const showTally = $derived(
		!(failed && (photoMode || !wordsTotal)) &&
			!(
				refine &&
				photoMode &&
				!refine.changes.added &&
				!refine.changes.changed &&
				!refine.changes.removed
			)
	);

	// The text read so far comes into the card line by line, each page's
	// lines over one sweep, as if read aloud; it is what goes to the AI.
	let now = $state(performance.now());
	const arrived: number[] = [];
	$effect(() => {
		if (photoMode || writes || done || failed) return;
		const tick = setInterval(() => (now = performance.now()), 120);
		return () => clearInterval(tick);
	});
	// Each page's lines start their sweep the moment they arrive.
	$effect.pre(() => {
		for (const [n, all] of run.texts.entries())
			if (all !== undefined && arrived[n] === undefined) {
				arrived[n] = untrack(() => now);
			}
	});
	const lines = $derived.by(() => {
		if (photoMode) return [];
		const out: string[] = [];
		for (const [n, all] of run.texts.entries()) {
			if (all === undefined) continue;
			const since = now - (arrived[n] ?? now);
			const share = prefersReducedMotion.current ? 1 : Math.min(1, since / SWEEP_MS);
			out.push(...all.slice(0, Math.ceil(all.length * share)));
		}
		return out;
	});

	// The tallest page: the phone keeps the recipe under it or over all
	// of the pages, for the whole scan.
	const tallest = $derived(count ? Math.min(...run.pages.map((p) => p.ratio)) : 3 / 4);

	// The desktop's photo column: hugging the page on the stage while the
	// photo has the focus (at most 60 %, the card at least CARD_MIN), so the
	// gap to the card stays the gutter, and growing or shrinking smoothly
	// when a page of another shape comes. Once the recipe has the room, the
	// column narrows to the side: hugging still, but within SIDE and 40 %, so
	// a tall page fills the stage's height. The frame fills the column down
	// to the pages and the tally at its foot, the tally's bottom level with
	// the card's; what the page leaves of it shows the page blurred.
	const ratio = $derived(run.pages[run.page]?.ratio ?? 3 / 4);
	let room = $state(0);
	let stageHeight = $state(0);
	let footHeight = $state(0);
	const hasFoot = $derived(count > 1 || showTally || !!refine?.note);
	/** A photo refine's note line and its gap: the column keeps the import's width without it. */
	let noteHeight = $state(0);
	const noteRoom = $derived(refine?.note ? noteHeight + 12 : 0);
	const hugging = $derived(
		huggingWidth({ stageHeight, foot: hasFoot ? footHeight + 12 - noteRoom : 0, ratio, room })
	);
	const side = $derived(sideWidth(hugging, room));
	// Done, the recipe is what the member checks: the column gives way to
	// SIDE, the tally's room, and the card takes the rest, calmly. A
	// refine's tally of four cells keeps WIDE_SIDE at least, done or not.
	const wideTally = $derived(
		!!refine &&
			!photoMode &&
			!!refine.changes.added &&
			!!refine.changes.changed &&
			!!refine.changes.removed
	);
	const floor = $derived(wideTally ? WIDE_SIDE : SIDE);
	const rest = $derived(done ? floor : Math.max(side, floor));
	const photoColumn = $derived(focus === 'photo' || !run.mode ? hugging : rest);
	/** A switch only where the photo would grow by more than a nudge. */
	const switchable = $derived(hugging - rest >= 64);
	const pace = $derived(done ? 'duration-300' : 'duration-500');

	// On a phone the photo keeps the top of a stage that takes all the height
	// the fixed rows leave, and the recipe card slides over it from below:
	// under the photo where the tallest page leaves room for its head and two
	// lines of its body; else as its head alone (the tally and what to
	// expect), under the photo where that fits and, once the AI works, over
	// its foot where not. The frame fills the stage down to the resting
	// card. The card rises over seven tenths of the stage once the AI
	// writes, and over all of it when done. Only the card moves; one rule at
	// every size.
	let phoneWidth = $state(0);
	let phoneHeight = $state(0);
	/** The head's measured height: a peek holding the tally over the hint is taller. */
	let headHeight = $state(60);
	const peek = $derived(Math.max(PEEK, headHeight + 4));
	const phoneFrame = $derived(phoneFrameHeight(phoneWidth, phoneHeight, tallest));
	const under = $derived(Math.floor(phoneHeight - phoneFrame - 12));
	const resting = $derived(restingHeight(under, peek, run.phase === 'writing'));
	const cardHeight = $derived(
		!run.mode || failed
			? 0
			: done
				? phoneHeight
				: focus === 'result'
					? raisedHeight(phoneHeight, resting)
					: resting
	);
	/** The card covers part of the photo; a tap on what shows of it lowers the card. */
	const raised = $derived(focus === 'result' && !done && cardHeight > resting);
	/** The resting card's room the photo's frame stops short of. */
	const below = $derived(!failed && resting ? resting + 12 : 0);
	// The card's head holds the tally once the AI writes, and as the card's
	// head alone, so its figures never ride on the photo above it.
	const headTally = $derived(!!cardHeight && (writes || done || cardHeight < BODY));
	// A failure too long for a photo of some height above it takes the
	// whole stage, its reason scrolling between the fades.
	// The failure's height as laid out: its content's, or the 70% cap's once
	// it scrolls, or the whole stage's once alone (which keeps it alone).
	let failHeight = $state(0);
	const failRoom = $derived(phoneHeight - Math.min(failHeight, phoneHeight * 0.7) - 12);
	const failAlone = $derived(failed && failRoom < 120);
	/** What to expect, in the card's head until the AI writes. */
	const hint = $derived(
		run.phase === 'reading' && run.lockMissing ? m.scan_keep_screen_on() : wait
	);

	// Done, the AI's glow hands over to "Open recipe": a ring leaves the
	// recipe's box and closes around the button (`HANDOFF_MS`), where its
	// check draws itself and one ring ripples out; then all rests. Only for
	// a scan that ends here: a finished job opened again shows it at rest.
	const HANDOFF_MS = 600;
	const finishedBefore = untrack(() => done);
	const arriving = $derived(done && !finishedBefore);
	/** The glow's box the moment the scan ended, where the ring sets out. */
	let from = $state<{ rect: DOMRect; radius: string }>();
	$effect.pre(() => {
		if (!arriving || prefersReducedMotion.current) return;
		// Before the DOM drops the glow: its box is still the one it wears.
		const box = untrack(() => document.querySelector<HTMLElement>('[data-scan-box]'));
		if (box)
			from = { rect: box.getBoundingClientRect(), radius: getComputedStyle(box).borderRadius };
	});
	/** Flies the ring from the glow's box to the button, then drops it. */
	function handoff(ring: HTMLElement) {
		const button = document.querySelector<HTMLElement>('[data-scan-open]');
		if (!from || !button) return;
		// Fixed, yet the dialog's transform makes it the ring's frame: count
		// from where the ring stands untransformed.
		const origin = ring.getBoundingClientRect();
		const to = button.getBoundingClientRect();
		const box = (r: DOMRect, radius: string) => ({
			transform: `translate(${r.x - origin.x}px, ${r.y - origin.y}px)`,
			width: `${r.width}px`,
			height: `${r.height}px`,
			borderRadius: radius
		});
		// Lands on the button's own box and radius (a pill: half its height,
		// a radius that animates) well before the flight's end, decelerating,
		// so the last frames hug its outline; it rests there, then fades.
		const end = box(to, `${to.height / 2}px`);
		const total = HANDOFF_MS + 200;
		const flight = ring.animate(
			[
				{ ...box(from.rect, from.radius), easing: 'cubic-bezier(0.05, 0.7, 0.1, 1)' },
				{ ...end, opacity: 1, offset: (HANDOFF_MS - 80) / total },
				{ ...end, opacity: 1, offset: HANDOFF_MS / total },
				{ ...end, opacity: 0 }
			],
			{ duration: total, fill: 'both' }
		);
		flight.finished.then(
			() => (from = undefined),
			() => {}
		);
		return () => flight.cancel();
	}

	// The run replaces the form and the focused button with it; the dialog's
	// trap would hand the focus to the first button left, the one that
	// cancels. The title takes it, so a screen reader starts there; a
	// finished scan opened again hands it to "Open recipe".
	$effect(() => {
		const id = setTimeout(() => {
			if (document.activeElement?.closest('[role=dialog]'))
				document
					.querySelector<HTMLElement>(
						done ? '[data-scan-open], [data-scan-actions] button' : '[data-scan-title]'
					)
					?.focus();
		});
		return () => clearTimeout(id);
	});
</script>

{#snippet node(step: Step, small: boolean)}
	<span
		class="relative grid shrink-0 place-items-center rounded-pill font-bold {small
			? 'size-5'
			: 'size-6'} {step.state === 'done'
			? 'bg-primary text-primary-foreground'
			: step.state === 'now'
				? step.ai
					? 'ai-glow p-[2.5px]'
					: 'border-2 border-primary shadow-[0_0_0_4px_color-mix(in_srgb,var(--color-primary)_18%,transparent)]'
				: step.state === 'stuck'
					? 'border-2 border-destructive text-micro text-destructive'
					: 'border-2 border-border'}"
		aria-hidden="true"
	>
		{#if step.state === 'done'}<Check
				class={small ? 'size-3' : 'size-3.5'}
				strokeWidth={3}
			/>{:else if step.state === 'stuck'}!{:else if step.state === 'now' && step.ai}<span
				class="size-full rounded-pill bg-surface"
			></span>{/if}
	</span>
{/snippet}

<!-- The line from a step to the next: filled once the step is done, a
     flow toward the next while it runs (the AI palette for the AI's work). -->
{#snippet link(step: Step, className: string)}
	<!-- A stuck step's line stays plain: the step's node says it. -->
	<span
		class="h-0.5 rounded-pill {step.state === 'stuck' ? 'bg-border' : tone(step)} {className}"
		aria-hidden="true"
	></span>
{/snippet}

<!-- What the color says of a step, for a screen reader; the one at work is the current step. -->
{#snippet stateWord(step: Step)}
	{#if step.state === 'done' || step.state === 'stuck'}<span class="sr-only"
			>, {step.state === 'done' ? m.scan_step_state_done() : m.scan_step_state_stuck()}</span
		>{/if}
{/snippet}

<!-- The computer's steps: each with its name, the reading one with its
     page; the first segment is as wide as the photo column, so the AI's
     step starts above the recipe. -->
{#snippet stepList()}
	<ol aria-label={m.scan_steps_label()} class="flex items-center">
		{#each steps as step, n (step.label)}
			{@const last = n === steps.length - 1}
			<li
				aria-current={step.state === 'now' ? 'step' : undefined}
				class="flex min-w-0 items-center gap-2.5 text-body-sm font-semibold whitespace-nowrap {step.state
					? 'text-text'
					: 'text-text-muted'} {n === 0 && !last
					? `pe-3 transition-[width] ${pace} ease-out motion-reduce:transition-none`
					: last
						? 'shrink-0'
						: 'min-w-max flex-1 pe-3'}"
				style:width={n === 0 && !last ? `${photoColumn + 20}px` : undefined}
			>
				{@render node(step, false)}
				<!-- Only the first step, sized to the photo, gives way. -->
				<span class={n === 0 ? 'truncate' : ''}>{step.label}{@render stateWord(step)}</span>
				{#if step === current && pageOf}
					<span class="-ms-1 shrink-0 font-normal text-text-muted tabular-nums">{pageOf}</span>
				{/if}
				{#if !last}{@render link(step, 'min-w-6 flex-1')}{/if}
			</li>
		{/each}
	</ol>
{/snippet}

<!-- The chip's popover only: never the model's name, the chip says it. -->
{#snippet privacy()}
	{#if run.mode && run.model}
		<PrivacyNote mode={run.mode} model={run.model} alone={typed} />
	{/if}
{/snippet}

{#snippet note(Icon: typeof Bell, text: string)}
	<p class="flex items-start gap-2 px-0.5 text-caption text-pretty text-text-muted">
		<Icon class="mt-px size-[15px] shrink-0" aria-hidden="true" />
		{text}
	</p>
{/snippet}

<!-- The buttons while the scan runs: leaving lets the job run on; a cancel
     after half a minute asks first, in place of them; done, the result
     stays until "Open recipe". -->
{#snippet buttons(compact: boolean)}
	{@const size = compact ? 'min-w-0 flex-1 whitespace-nowrap' : 'shrink-0'}
	{#if done && refine}
		<!-- A bad answer shows already: it can go from here, first and set apart,
		     the review's discard. Back to the input stands before the way on, as Cancel does.
		     On a phone the row is the review's footer, Discard at its own width beside the
		     way on, and the way back a text action over it, as the review's chevron is. -->
		{#if compact}
			<Button variant="text" onclick={refine.onback} class="basis-full justify-center"
				>{m.refine_review_back()}</Button
			>
		{/if}
		<Button
			variant="destructive-quiet"
			onclick={refine.ondiscard}
			class={compact ? 'shrink-0' : 'me-4 shrink-0'}>{m.refine_review_discard()}</Button
		>
		{#if !compact}
			<Button variant="cancel" onclick={refine.onback} class={size}>{m.refine_review_back()}</Button
			>
		{/if}
	{/if}
	{#if done}
		<!-- Done is success: green with its check, like a saved recipe, and
		     still the button to press. The check's room is always there;
		     arriving, the label starts centered without it and steps aside as
		     the check draws in, once the glow has landed and the fill turned. -->
		<Button
			onclick={() => run.open()}
			data-scan-open
			variant="success"
			class="{size} {arriving ? 'done-arrive' : ''}"
			style={arriving ? `--arrive: ${HANDOFF_MS - 40}ms` : undefined}
		>
			<!-- The saved check, in the label's color at about its cap height. -->
			<SavedCheck
				class="size-[1.15em]"
				draw={arriving}
				delay={arriving ? `${HANDOFF_MS + 40}ms` : undefined}
			/>
			<span
				class={arriving ? 'motion-safe:animate-make-room' : ''}
				style:--room="calc(1.15em + var(--spacing) * 2)"
				style:animation-delay={arriving ? `${HANDOFF_MS - 40}ms` : undefined}
				>{refine ? m.refine_review_title() : m.scan_open_recipe()}</span
			>
		</Button>
	{:else if asking}
		<Button variant="cancel" onclick={() => (confirming = false)} class={size}
			>{m.scan_keep_writing()}</Button
		>
		<Button variant="destructive" onclick={oncancel} class={size}>{m.import_cancel()}</Button>
	{:else if run.phase === 'writing'}
		<Button variant="cancel" onclick={cancel} class="shrink-0">{m.import_cancel()}</Button>
		<Button variant="secondary" onclick={leave} class={size}>{m.wait_leave()}</Button>
	{:else}
		<!-- Text recognition runs in this browser: it cannot go on in the background. -->
		<Button variant="cancel" onclick={oncancel} class={size}>{m.import_cancel()}</Button>
	{/if}
{/snippet}

{#snippet card(compact: boolean)}
	<ScanCard
		mode={run.mode}
		model={run.model}
		read={run.read}
		{recipe}
		servingsRead={!!run.written?.servingsRead}
		{part}
		{done}
		page={run.page}
		pages={count}
		{compact}
		{wait}
		{seconds}
		{lines}
		{doneLabel}
		marked={refine?.marked}
		{hints}
		status={refine
			? refineWrote
				? m.refine_wait_writing()
				: typed
					? m.refine_wait_status_text()
					: m.refine_wait_status_photo()
			: undefined}
	/>
{/snippet}

<!-- The computer's box: the failure, or the recipe as it is written. -->
{#snippet result()}
	{#if failed}
		<div class="flex min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-5">
			<div class="w-full max-w-md">
				{#if run instanceof ScanRun}<ScanFailure {run} {ai} {offer} {onnewphoto} />{/if}
			</div>
		</div>
	{:else}
		{@render card(false)}
	{/if}
{/snippet}

{#snippet stage(className: string, corner?: Snippet, top = false)}
	{#if count || typed}
		<ScanStage
			src={(run.pages[run.page] ?? run.pages[0])?.preview}
			text={run.typed ?? undefined}
			reading={typed && (run.phase === 'reading' || run.phase === 'writing')}
			number={run.page + 1}
			words={photoMode ? undefined : run.words[run.page]}
			region={run.pages[run.page]?.region}
			sweeping={!photoMode && !run.read}
			{looking}
			{top}
			{ratio}
			class={className}
			{corner}
		/>
	{/if}
{/snippet}

{#snippet tally(compact = false)}
	<ScanTally
		{compact}
		mode={run.mode}
		{words}
		ingredients={aiCounting && !refine ? ingredientCount : null}
		steps={aiCounting && !refine ? (recipe?.steps.length ?? 0) : null}
		changes={refine?.changes}
		active={tallyActive}
	/>
{/snippet}

<!-- A photo refine's note, one line under the photo; a tap opens it whole. -->
{#snippet noteLine(className: string)}
	{#if refine?.note}
		<details class="group w-full min-w-0 text-caption text-text-muted {className}">
			<summary
				title={refine.note}
				class="block cursor-pointer list-none truncate rounded-sm group-open:whitespace-normal focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden"
			>
				<span class="font-semibold text-text">{m.refine_wait_note()}</span>
				{refine.note}
			</summary>
		</details>
	{/if}
{/snippet}

{#snippet sizeSwitch()}
	{#if run.mode && !failed && switchable}
		<!-- eslint-disable-next-line design/raw-button-look -- an icon toggle floating over the photo, translucent for contrast on any image -->
		<button
			type="button"
			onclick={toggle}
			data-scan-switch
			aria-label={focus === 'photo' ? m.scan_show_recipe() : m.scan_show_photo()}
			class="absolute top-2 right-2 z-10 grid size-9 place-items-center rounded-pill bg-surface/90 text-text shadow-lift backdrop-blur-sm before:absolute before:-inset-1 hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
		>
			{#if focus === 'photo'}<Minimize2 class="size-4" aria-hidden="true" />{:else}<Maximize2
					class="size-4"
					aria-hidden="true"
				/>{/if}
		</button>
	{/if}
{/snippet}

<!-- The phone's steps: three segments on the sheet's top edge, the one at
     work flowing; the step is named once, under them. -->
{#snippet segments()}
	<ol
		aria-label={m.scan_steps_label()}
		class="grid gap-1"
		style:grid-template-columns="repeat({steps.length}, minmax(0, 1fr))"
	>
		{#each steps as step (step.label)}
			<li
				aria-current={step.state === 'now' ? 'step' : undefined}
				class="h-[3px] rounded-pill {tone(step)}"
			>
				<span class="sr-only">{step.label}{@render stateWord(step)}</span>
			</li>
		{/each}
	</ol>
{/snippet}

<!-- The model on the photo's corner; its popover says where it goes and what leaving does. -->
{#snippet modelChip()}
	{#if run.model && !failed && !done}
		<StageChip
			model={run.model}
			label={typed ? m.import_ai_where_it_goes() : m.scan_where_it_goes()}
			room={phoneWidth}
		>
			{@render privacy()}
			{#if run.phase === 'writing'}
				{@render note(Bell, leaveNote)}
			{:else if run.lockMissing}
				{@render note(Sun, m.scan_keep_screen_on())}
			{/if}
		</StageChip>
	{/if}
{/snippet}

<!-- The phone's card: a head that says what to expect until the AI writes,
     then holds the tally and the way to the photo; the recipe under it. -->
{#snippet phoneCard()}
	<!-- The whole head raises or lowers the card, so the tally keeps the
	     width a separate button would take; the chevron only shows which way. -->
	<div
		class="relative flex min-h-[60px] shrink-0 items-center gap-3 px-4 py-2"
		bind:clientHeight={headHeight}
	>
		{#if writes || done}
			<div class="min-w-0">{@render tally(true)}</div>
			{#if !done}
				<button
					type="button"
					onclick={toggle}
					aria-label={focus === 'photo' ? m.scan_show_recipe() : m.scan_show_photo()}
					class="absolute inset-0 rounded-t-[calc(var(--radius-2xl)-2.5px)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
				></button>
				{#if focus === 'photo'}<ChevronUp
						class="ms-auto size-5 shrink-0 text-text-muted"
						aria-hidden="true"
					/>{:else}<ChevronDown
						class="ms-auto size-5 shrink-0 text-text-muted"
						aria-hidden="true"
					/>{/if}
			{/if}
		{:else if headTally}
			<div class="grid min-w-0 gap-0.5">
				{@render tally(true)}
				<p class="line-clamp-2 text-caption text-pretty text-text-muted">{hint}</p>
			</div>
		{:else}
			<p class="line-clamp-2 text-caption text-pretty text-text-muted">{hint}</p>
		{/if}
	</div>
	<div
		class="min-h-0 flex-1 flex-col border-t border-border {cardHeight < BODY ? 'hidden' : 'flex'}"
	>
		{@render card(true)}
	</div>
{/snippet}

{#if phone}
	<div class="flex min-h-0 flex-1 flex-col">
		<Dialog.Title tabindex={-1} data-scan-title class="sr-only">{title}</Dialog.Title>
		<div class="px-5" data-row="steps">{@render segments()}</div>
		<!-- The step at work, once, with the page it reads or the clock; the
		     question before a cancel takes its place, in the same height. -->
		<div class="flex h-12 shrink-0 items-center gap-3 px-5" data-row="status">
			<!-- One status element whose text swaps: a live region inserted with
			     its text is often not announced. -->
			<p
				class="flex min-w-0 flex-1 items-center gap-1.5 font-semibold {asking
					? 'text-body-sm'
					: 'text-body-lg'} {failed && !asking ? 'text-destructive' : 'text-text'}"
				role="status"
			>
				{#if asking}
					<span class="line-clamp-2 text-pretty"
						>{writes
							? m.scan_cancel_ask_short_written()
							: typed
								? m.import_ai_cancel_ask_short()
								: m.scan_cancel_ask_short()}</span
					>
				{:else}
					{#if done}<Check
							class="size-4.5 shrink-0 text-success-foreground"
							strokeWidth={2.6}
							aria-hidden="true"
						/>{/if}
					<span class="truncate">{done ? doneLabel : failed ? failedLabel : current.label}</span>
				{/if}
			</p>
			{#if !asking}
				{#if pageOf}<span class="shrink-0 text-body-sm text-text-muted tabular-nums">{pageOf}</span
					>{:else if seconds !== null}<AiClock {seconds} {done} />{/if}
			{/if}
		</div>
		<AiHints {hints} class="-mt-1.5 px-5 pb-3" />
		{@render noteLine('-mt-3 px-5 [&>summary]:py-3')}
		<!-- The stage: the only room that gives, the photo at its top. -->
		<div
			class="relative mx-5 flex min-h-0 flex-1 flex-col transition-[padding] duration-300 ease-glide motion-reduce:transition-none"
			data-row="stage"
			style:padding-bottom="{below}px"
			bind:clientWidth={phoneWidth}
			bind:clientHeight={phoneHeight}
		>
			<!-- A failure stops the effect and drains the photo's color. -->
			{#if !failAlone}
				{@render stage(
					`min-h-16 flex-1 transition-[filter,opacity] duration-500 ${failed ? 'grayscale-[0.85] brightness-90' : ''} ${done ? 'opacity-0' : ''}`,
					modelChip,
					true
				)}
			{/if}
			{#if showTally && !failed && !headTally}
				<!-- The tally rides on the photo, just above the card's edge. -->
				<div
					class="pointer-events-none absolute z-10 rounded-pill bg-surface/90 px-3 py-1.5 shadow-lift backdrop-blur-sm transition-[bottom] duration-300 ease-glide motion-reduce:transition-none"
					style:left="19px"
					style:bottom="{Math.max(cardHeight, below) + 19}px"
				>
					{@render tally(true)}
				</div>
			{/if}
			{#if raised}
				<button
					type="button"
					onclick={toggle}
					tabindex={-1}
					aria-hidden="true"
					class="absolute inset-x-0 top-0 z-[5] rounded-t-xl bg-lightbox/30"
					style:height="{phoneHeight - cardHeight}px"
					transition:fade={{ duration: prefersReducedMotion.current ? 0 : 200 }}
				></button>
			{/if}
			{#if run.mode && !failed}
				<div
					data-phone-card
					class="absolute inset-x-0 bottom-0 z-20 flex transition-[height,opacity] duration-300 ease-glide motion-reduce:transition-none {cardHeight
						? ''
						: 'opacity-0'}"
					style:height="{cardHeight}px"
					inert={!cardHeight}
				>
					<GlowBox {glow} data-scan-box class="min-h-0 flex-1">{@render phoneCard()}</GlowBox>
				</div>
			{/if}
			{#if failed}
				<div
					class="flex min-h-0 {failAlone ? 'flex-1' : 'mt-3 max-h-[70%] shrink-0'}"
					bind:clientHeight={failHeight}
					in:fly={{ y: 40, duration: prefersReducedMotion.current ? 0 : 300 }}
				>
					{#if run instanceof ScanRun}
						<ScanFailure {run} {ai} {offer} {onnewphoto} compact />
					{/if}
				</div>
			{/if}
		</div>
		<!-- The buttons in the thumb's reach; the question before a cancel
		     swaps them in place. -->
		<!-- A finished refine's way back takes a line of its own over the row. -->
		<div
			class="flex shrink-0 gap-2.5 px-5 pt-3 pb-5 {done && refine
				? 'flex-wrap items-center gap-y-3'
				: 'items-center'}"
			data-row="actions"
			data-scan-actions
		>
			{#if failed}
				<Button variant="cancel" onclick={oncancel} class="min-w-0 flex-1"
					>{m.import_cancel()}</Button
				>
			{:else}
				{@render buttons(true)}
			{/if}
		</div>
	</div>
{:else}
	<Dialog.Title
		tabindex={-1}
		data-scan-title
		class="font-display text-heading font-medium outline-none">{title}</Dialog.Title
	>
	<!-- Room for the glow's halo on both sides: the dialog clips it. -->
	<div class="mt-5 grid grid-cols-1 gap-y-4 px-3" bind:clientWidth={room}>
		{@render stepList()}
		<div
			class="grid h-[min(31rem,calc(100dvh-19.5rem))] min-h-80 gap-x-5 transition-[grid-template-columns] {pace} ease-out motion-reduce:transition-none"
			style:grid-template-columns="{photoColumn}px minmax(0, 1fr)"
			bind:clientHeight={stageHeight}
		>
			<!-- The photo column: the frame from the card's top down to the pages
                 and what has been found, whose foot is level with the card's. -->
			<div class="relative flex min-h-0 min-w-0 flex-col">
				<div class="min-h-0 flex-1" style:margin-bottom="{hasFoot ? footHeight + 12 : 0}px">
					{@render stage(
						`h-full transition-[filter] duration-500 ${failed ? 'grayscale-[0.85] brightness-90' : ''}`,
						sizeSwitch
					)}
				</div>
				{#if hasFoot}
					<div
						class="absolute inset-x-0 bottom-0 grid justify-items-start gap-3"
						bind:clientHeight={footHeight}
					>
						{#if refine?.note}<div class="w-full min-w-0" bind:clientHeight={noteHeight}>
								{@render noteLine('')}
							</div>{/if}
						{#if count > 1}<PageStrip
								pages={run.pages}
								bind:current={run.page}
								disabled={!photoMode && !run.read}
							/>{/if}
						{#if showTally}{@render tally()}{/if}
					</div>
				{/if}
			</div>
			<GlowBox {glow} data-scan-box class="min-h-0 min-w-0">{@render result()}</GlowBox>
		</div>
	</div>
	<!-- Where the scan goes is the photo's chip, as on every wait, its
	     popover saying it in words: no line here, as on a phone. The notes
	     keep the room of their two lines in every state, and the
	     buttons stand beside them only where the widest pair fits, else always
	     under them: a row that wrapped for some buttons and not for others
	     would move the dialog between states. -->
	<div class="@container mt-5 px-3">
		<div
			class="flex items-center justify-end gap-x-6 gap-y-4 @max-3xl:flex-col @max-3xl:items-stretch"
		>
			<div class="grid min-w-0 flex-1">
				<div class="invisible grid gap-2 [grid-area:1/1]" aria-hidden="true">
					{@render note(Bell, leaveNote)}
				</div>
				<div class="grid content-center gap-2 [grid-area:1/1]">
					<!-- Always there, so the question is announced; out of the flow while empty. -->
					<p class="text-body-sm font-semibold text-pretty {asking ? '' : 'sr-only'}" role="status">
						{#if asking}{refine
								? writes
									? m.scan_cancel_ask_short_written()
									: typed
										? m.import_ai_cancel_ask_short()
										: m.scan_cancel_ask_short()
								: typed
									? writes
										? m.import_ai_cancel_ask()
										: m.import_ai_cancel_ask_fresh()
									: writes
										? m.scan_cancel_ask()
										: m.scan_cancel_ask_fresh()}{/if}
					</p>
					{#if !asking}
						{#if run.phase === 'writing'}
							{@render note(Bell, leaveNote)}
						{:else if run.phase === 'reading' && run.lockMissing}
							{@render note(Sun, m.scan_keep_screen_on())}
						{/if}
					{/if}
				</div>
			</div>
			<div class="flex shrink-0 items-center justify-end gap-2.5" data-scan-actions>
				{@render buttons(false)}
			</div>
		</div>
	</div>
{/if}

<!-- The glow on its way from the recipe to "Open recipe": a sharp ring and
     its blurred halo, gone once it has landed. -->
{#if from}
	<div
		{@attach handoff}
		class="pointer-events-none fixed top-0 left-0 z-30 rounded-2xl"
		aria-hidden="true"
	>
		<div class="absolute inset-0 rounded-[inherit] opacity-75 blur-md dark:opacity-50">
			<div class="absolute inset-0 ai-ring"></div>
		</div>
		<div class="absolute inset-0 ai-ring"></div>
	</div>
{/if}
