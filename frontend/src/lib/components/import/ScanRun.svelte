<script lang="ts">
	import Camera from '@lucide/svelte/icons/camera';
	import Check from '@lucide/svelte/icons/check';
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import Clock from '@lucide/svelte/icons/clock';
	import Eye from '@lucide/svelte/icons/eye';
	import Maximize2 from '@lucide/svelte/icons/maximize-2';
	import Minimize2 from '@lucide/svelte/icons/minimize-2';
	import ScrollText from '@lucide/svelte/icons/scroll-text';
	import FileX from '@lucide/svelte/icons/file-x';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Bell from '@lucide/svelte/icons/bell';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import Sun from '@lucide/svelte/icons/sun';
	import { Dialog, Popover } from 'bits-ui';
	import { toast } from 'svelte-sonner';
	import { untrack, type Snippet } from 'svelte';
	import { Tween, prefersReducedMotion } from 'svelte/motion';
	import { fade, fly } from 'svelte/transition';
	import type { Settings } from '#lib/api/settings.js';
	import ScanCard from '#lib/components/import/ScanCard.svelte';
	import ScanStage from '#lib/components/import/ScanStage.svelte';
	import RegionVeil from '#lib/components/import/RegionVeil.svelte';
	import { regionFocus } from '#lib/scan/region.js';
	import AiModelChip from '#lib/components/scan/AiModelChip.svelte';
	import PrivacyNote from '#lib/components/scan/PrivacyNote.svelte';
	import ScanTally from '#lib/components/scan/ScanTally.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { deviceState } from '#lib/push.svelte.js';
	import { SWEEP_MS, type ScanRun } from '#lib/scan/run.svelte.js';
	import { lateAfter, writingPart } from '#lib/scan/run.js';
	import { importDialog } from '#lib/import.svelte.js';
	import { formatClock } from '#lib/recipe/timers.js';
	import { narrow } from '#lib/ui/narrow.js';
	import { scrollFades } from '#lib/ui/scroll-fades.svelte.js';

	// The scan screen as a relay: the stage watches what works right now.
	// First the photo, with the words text recognition finds or the AI's
	// glow while it looks at the photo itself; then, once the AI writes, the
	// recipe takes the room and the photo steps aside, one click or tap away.
	// The connected steps run along it, and what has been found is counted
	// live in one tally: the words, then the ingredients and the steps the AI
	// writes. On a phone the photo keeps the stage and the recipe card slides
	// over it; the rows around the stage keep one height.
	let {
		run,
		ai,
		oncancel,
		onnewphoto
	}: {
		run: ScanRun;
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
	const count = $derived(run.previews.length);
	/** The member's own text, set as a sheet where a photo would be. */
	const typed = $derived(run.typed !== null);
	// A run of the member's own text keeps the action's name and is never
	// called a scan, nor promises photos that are not there.
	const title = $derived(typed ? m.import_ai() : m.scan_title());
	const doneLabel = $derived(typed ? m.import_ai_done() : m.scan_recognized());
	const failedLabel = $derived(typed ? m.import_ai_failed() : m.scan_capsule_failed());
	const cancelLabel = $derived(typed ? m.import_cancel() : m.scan_cancel());
	/** The recipe as the service reads the answer so far: the card renders it, never parses. */
	const recipe = $derived(run.written?.recipe);
	const part = $derived(writingPart(recipe));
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

	type Step = { label: string; state: '' | 'now' | 'done' | 'stuck'; ai: boolean };
	const steps = $derived.by((): Step[] => {
		const end: Step = { label: m.scan_step_done(), state: done ? 'done' : '', ai: false };
		if (photoMode) {
			return [
				{
					label: m.scan_step_look(),
					state: writes || done ? 'done' : failed ? 'stuck' : 'now',
					ai: true
				},
				{
					label: m.scan_step_write(),
					state: done ? 'done' : failed && writes ? 'stuck' : writes ? 'now' : '',
					ai: true
				},
				end
			];
		}
		const write: Step = {
			label: m.scan_step_write(),
			state: done
				? 'done'
				: failed && run.outcome === 'retry'
					? 'stuck'
					: run.phase === 'writing' || (typed && !failed)
						? 'now'
						: '',
			ai: true
		};
		// The member's own text needs no reading: the AI writes from the start.
		if (typed) return [write, end];
		const read: Step = {
			label: m.scan_step_read(),
			state: run.outcome === 'no-text' ? 'stuck' : run.read ? 'done' : 'now',
			ai: false
		};
		if (!run.mode) return [read, end];
		return [read, write, end];
	});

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
	/** One clock: the job's time since it started, as the capsule shows it. */
	const clock = $derived(run.phase === 'writing' ? formatClock(run.elapsed * 1000) : '');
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
	const leave = () => {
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
		document.querySelector<HTMLElement>('[data-scan-actions] button')?.focus();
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
	// A scan that failed can try the other way, where that model exists: a
	// photo scan with text recognized the text model, a text scan the image model.
	// A photo scan fails at once, while text recognition may still read: the
	// text model's offer holds its room from the first frame, its button
	// waiting until the text is read, its line saying so if none was found.
	const textSlot = $derived(run.outcome === 'retry' && photoMode && !run.resumed ? ai.text : null);
	const textState = $derived(!run.read ? 'reading' : run.recognized.trim() ? 'ready' : 'none');
	const photoOffer = $derived(
		run.outcome === 'retry' && run.mode === 'text' && count ? ai.image : null
	);
	// Text without a recipe stays so on a second try: the photos lead then.
	const photoFirst = $derived(!!photoOffer && run.failure === 'no-recipe-in-text');
	const own = $derived(run.busy?.own ?? null);
	const minutes = $derived(
		own ? Math.max(1, Math.round((Date.now() - Date.parse(own.startedAt)) / 60000)) : 0
	);
	const failureTitle = $derived.by(() => {
		if (run.outcome === 'no-text')
			return count > 1 ? m.scan_no_text({ count }) : m.scan_no_text_one();
		switch (run.failure) {
			case 'busy':
				return own ? m.scan_busy_own() : m.scan_busy_other();
			case 'unreachable':
			case 'unknown':
				return m.scan_failed_unreachable();
			case 'timeout':
				return m.scan_failed_timeout();
			case 'refused':
				return m.scan_failed_refused();
			case 'no-recipe-in-text':
				return m.scan_failed_no_recipe();
			case 'gone':
				return m.scan_failed_gone();
			default:
				return typed ? m.import_ai_failed_start() : m.scan_failed_start();
		}
	});
	// A local model is slow, or still loading after a pause: worth saying.
	const failureBody = $derived(
		[
			run.model?.local && run.failure === 'busy' ? m.scan_busy_local() : '',
			run.model?.local && run.failure === 'unreachable' ? m.scan_failed_local_hint() : '',
			run.model?.local && run.failure === 'timeout' ? m.scan_failed_timeout_hint() : '',
			m.scan_kept()
		]
			.filter(Boolean)
			.join(' ')
	);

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
		!!run.mode && (photoMode || run.phase === 'writing' || done || (failed && writes))
	);
	const tallyActive = $derived(
		done || failed
			? null
			: !photoMode && !run.read
				? 'words'
				: !aiCounting
					? null
					: part === 'steps'
						? 'steps'
						: 'ingredients'
	);
	// A failure keeps what was found, never a row of zeros; photo mode
	// counts no words, so only what the AI wrote can keep it.
	const showTally = $derived(!(failed && !writes && (photoMode || !wordsTotal)));

	// The text read so far comes into the card line by line, each page's
	// lines over one sweep, as if read aloud; it is what goes to the AI.
	let now = $state(performance.now());
	const arrived: number[] = [];
	$effect(() => {
		if (photoMode || writes || done || failed) return;
		const tick = setInterval(() => (now = performance.now()), 120);
		return () => clearInterval(tick);
	});
	const lines = $derived.by(() => {
		if (photoMode) return [];
		const out: string[] = [];
		for (const [n, all] of run.texts.entries()) {
			if (all === undefined) continue;
			arrived[n] ??= now;
			const share = prefersReducedMotion.current ? 1 : Math.min(1, (now - arrived[n]) / SWEEP_MS);
			out.push(...all.slice(0, Math.ceil(all.length * share)));
		}
		return out;
	});

	// The tallest page: the phone keeps the recipe under it or over all
	// of the pages, for the whole scan.
	const tallest = $derived(run.ratios.length ? Math.min(...run.ratios) : 3 / 4);

	// The desktop's photo column: hugging the page on the stage while the
	// photo has the focus (at most 60 %, the card at least CARD_MIN), so the
	// gap to the card stays the gutter, and growing or shrinking smoothly
	// when a page of another shape comes. Once the recipe has the room, the
	// column narrows to the side: hugging still, but within SIDE and 40 %, so
	// a tall page fills the stage's height. The frame fills the column down
	// to the pages and the tally at its foot, the tally's bottom level with
	// the card's; what the page leaves of it shows the page blurred.
	/** The side column's narrowest width once the recipe has the room. */
	const SIDE = 248;
	/** The frame's mat and rim on both sides together. */
	const EDGES = 22;
	/** The card never narrower than its head's line, on a tablet too. */
	const CARD_MIN = 320;
	const GUTTER = 20;
	let ratio = $state(3 / 4);
	let room = $state(0);
	let stageHeight = $state(0);
	let footHeight = $state(0);
	const hasFoot = $derived(count > 1 || showTally);
	const hugging = $derived(
		Math.floor(
			Math.max(
				SIDE,
				Math.min(
					(stageHeight - (hasFoot ? footHeight + 12 : 0) - EDGES) * ratio + EDGES,
					room * 0.6,
					room - GUTTER - CARD_MIN
				)
			)
		)
	);
	const side = $derived(Math.floor(Math.max(SIDE, Math.min(hugging, room * 0.4))));
	// Done, the recipe is what the member checks: the column gives way to
	// SIDE, the tally's room, and the card takes the rest, calmly.
	const rest = $derived(done ? SIDE : side);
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
	/** The card's head: two lines of what to expect, later the tally. */
	const PEEK = 64;
	/** The head's measured height: a peek holding the tally over the hint is taller. */
	let headHeight = $state(60);
	const peek = $derived(Math.max(PEEK, headHeight + 4));
	const phoneFrame = $derived(Math.min(phoneHeight, (phoneWidth - EDGES) / tallest + EDGES));
	const under = $derived(Math.floor(phoneHeight - phoneFrame - 12));
	/** The card with its 60 px head and two full lines of its body (70 px with its padding). */
	const BODY = 142;
	const resting = $derived(
		under >= BODY ? under : under >= PEEK || run.phase === 'writing' ? peek : 0
	);
	const cardHeight = $derived(
		!run.mode || failed
			? 0
			: done
				? phoneHeight
				: focus === 'result'
					? Math.max(resting, Math.round(phoneHeight * 0.7))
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
	let failText = $state(0);
	let failActions = $state(0);
	const failRoom = $derived(
		phoneHeight - Math.min(failText + failActions + 28, phoneHeight * 0.7) - 12
	);
	const failAlone = $derived(failed && failRoom < 120);
	// The chip says where the model runs in a word, as on a computer; an
	// icon takes the word's place only where the name would be cut.
	let chipWidth = $state(0);
	const chipIcon = $derived(chipWidth > phoneWidth - 20);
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
					.querySelector<HTMLElement>(done ? '[data-scan-actions] button' : '[data-scan-title]')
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
	<span
		class="h-0.5 rounded-pill {step.state === 'done'
			? 'bg-primary'
			: step.state === 'now'
				? step.ai
					? 'flow-line flow-line-ai'
					: 'flow-line'
				: 'bg-border'} {className}"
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

<!-- Never the model's name: the card's or the photo's chip is in view. -->
{#snippet privacy()}
	{#if run.mode && run.model && run.outcome !== 'no-text'}
		<PrivacyNote mode={run.mode} model={run.model} alone={typed} />
	{:else if offer}
		<PrivacyNote mode="photo" model={offer} />
	{/if}
{/snippet}

{#snippet note(Icon: typeof Bell, text: string)}
	<p class="flex items-start gap-2 px-0.5 text-caption text-pretty text-text-muted">
		<Icon class="mt-px size-[15px] shrink-0" aria-hidden="true" />
		{text}
	</p>
{/snippet}

{#snippet alert(compact: boolean)}
	{@const busy = run.failure === 'busy'}
	{@const Icon = run.outcome === 'no-text' ? FileX : busy ? Clock : CircleAlert}
	{@const other = offer ?? textSlot ?? photoOffer}
	<!-- On a phone the photo's chip is gone and the offer names the model.
         One edge for all of it: the icon stands in the title's line. -->
	<div role="alert" class="grid">
		{#if run.outcome !== 'no-text' && run.model && !compact && !phone}
			<div class="mb-3 flex max-w-full min-w-0 justify-self-start">
				<AiModelChip name={run.model.name} local={run.model.local} />
			</div>
		{/if}
		<div class="grid min-w-0 gap-1.5 text-pretty">
			<h3 class="flex items-start gap-2 text-card-sm leading-snug font-bold text-balance">
				<Icon
					class="mt-0.5 size-4.5 shrink-0 {busy ? 'text-plan-foreground' : 'text-destructive'}"
					strokeWidth={2.4}
					aria-hidden="true"
				/>{failureTitle}
			</h3>
			{#if busy}
				<p class="-mt-0.5 text-caption font-semibold">
					{own
						? own.title
							? m.scan_busy_own_meta({ title: own.title, minutes })
							: m.scan_busy_own_untitled({ minutes })
						: m.scan_busy_other_meta()}
				</p>
			{/if}
			{#if run.outcome === 'no-text'}
				<p class="text-body-sm text-text-muted">{m.scan_no_text_cause()}</p>
				{#if !offer}<p class="text-body-sm text-text-muted">{m.scan_no_text_tip()}</p>{/if}
			{:else}
				<p class="text-body-sm text-text-muted">{failureBody}</p>
			{/if}
		</div>
		{#if other}
			<div
				class="mt-3.5 grid justify-items-start gap-1.5 border-t border-dashed border-border pt-3"
			>
				<!-- The other model by name in its line: a second chip would read as the same one. -->
				{#if textSlot && !offer}
					<!-- Both lines in one cell: the room of the longer, whichever shows. -->
					<p class="grid text-body-sm text-text-muted" data-text-offer>
						<span class="[grid-area:1/1] {textState === 'none' ? 'invisible' : ''}"
							>{m.scan_text_offer({ name: textSlot.name })}</span
						>
						<span class="[grid-area:1/1] {textState === 'none' ? '' : 'invisible'}"
							>{count === 1 ? m.scan_no_text_one() : m.scan_no_text({ count })}</span
						>
					</p>
				{:else}
					<p class="text-body-sm text-text-muted">
						{(offer ? m.scan_no_text_offer : m.scan_photo_offer)({ name: other.name })}
					</p>
				{/if}
			</div>
		{/if}
		{#if !compact}
			<div class="mt-4 flex flex-wrap gap-2">{@render actions()}</div>
		{/if}
	</div>
{/snippet}

<!-- What a failed scan offers: under the alert on a computer, at the
     failure card's foot on a phone, in the thumb's reach. -->
{#snippet actions()}
	{#if run.outcome === 'no-text'}
		{#if offer}
			<Button onclick={() => run.sendPhotos()}>
				<Camera class="size-4" aria-hidden="true" />{m.scan_send_photos()}
			</Button>
			<Button variant="secondary" onclick={onnewphoto}>{m.scan_new_photo()}</Button>
		{:else}
			<Button onclick={onnewphoto}>
				<Camera class="size-4" aria-hidden="true" />{m.scan_new_photo()}
			</Button>
			<Button variant="secondary" onclick={() => run.retry()}>
				<RotateCcw class="size-4" aria-hidden="true" />{m.scan_retry()}
			</Button>
		{/if}
	{:else}
		{#if photoFirst}
			<Button onclick={() => run.sendPhotos()}>
				<Camera class="size-4" aria-hidden="true" />{m.scan_send_photo()}
			</Button>
		{/if}
		{#if count || typed}
			<Button variant={photoFirst ? 'secondary' : 'primary'} onclick={() => run.retry()}>
				<RotateCcw class="size-4" aria-hidden="true" />{m.scan_retry()}
			</Button>
		{:else}
			<!-- A job whose photos did not come back has nothing to try again with. -->
			<Button onclick={onnewphoto}>
				<Camera class="size-4" aria-hidden="true" />{m.scan_new_photo()}
			</Button>
		{/if}
		{#if textSlot}
			<!-- Live once the text is read; both labels hold the button's width. -->
			<Button
				variant="secondary"
				onclick={() => run.sendText()}
				disabled={textState !== 'ready'}
				data-send-text
			>
				<ScrollText class="size-4" aria-hidden="true" /><span class="grid"
					><span class="[grid-area:1/1] {textState === 'reading' ? 'invisible' : ''}"
						>{m.scan_send_text()}</span
					><span class="[grid-area:1/1] {textState === 'reading' ? '' : 'invisible'}"
						>{m.scan_text_reading()}</span
					></span
				>
			</Button>
		{:else if photoOffer && !photoFirst}
			<Button variant="secondary" onclick={() => run.sendPhotos()}>
				<Camera class="size-4" aria-hidden="true" />{m.scan_send_photo()}
			</Button>
		{/if}
		{#if own}
			<Button variant="secondary" onclick={() => run.resume(own)}>
				<Eye class="size-4" aria-hidden="true" />{m.scan_to_running()}
			</Button>
		{/if}
	{/if}
{/snippet}

<!-- The buttons while the scan runs: leaving lets the job run on; a cancel
     after half a minute asks first, in place of them; done, the result
     stays until "Open recipe". -->
{#snippet buttons(compact: boolean)}
	{@const size = compact ? 'h-12 min-w-0 flex-1 px-3 whitespace-nowrap' : 'shrink-0'}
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
			<!-- Lucide's check turned around, drawn from the short stroke as on
			     save: in the label's color, about its cap height and weight, so it
			     reads as part of the label. -->
			<svg
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2.75"
				stroke-linecap="round"
				stroke-linejoin="round"
				class="size-[1.15em] shrink-0"
				aria-hidden="true"
			>
				<path
					d="m4 12 5 5L20 6"
					pathLength="1"
					class="[stroke-dasharray:1] {arriving ? 'motion-safe:animate-saved-draw' : ''}"
					style:animation-delay={arriving ? `${HANDOFF_MS + 40}ms` : undefined}
				/>
			</svg>
			<span
				class={arriving ? 'motion-safe:animate-make-room' : ''}
				style:--room="calc(1.15em + var(--spacing) * 2)"
				style:animation-delay={arriving ? `${HANDOFF_MS - 40}ms` : undefined}
				>{m.scan_open_recipe()}</span
			>
		</Button>
	{:else if asking}
		<Button variant="secondary" onclick={() => (confirming = false)} class={size}
			>{m.scan_keep_running()}</Button
		>
		<Button variant="destructive" onclick={oncancel} class={size}
			>{compact ? m.import_cancel() : cancelLabel}</Button
		>
	{:else if run.phase === 'writing'}
		<Button variant="ghost" onclick={cancel} class={compact ? 'h-12 shrink-0 px-3' : 'shrink-0'}
			>{compact ? m.import_cancel() : cancelLabel}</Button
		>
		<Button variant="secondary" onclick={leave} class={size}
			>{compact ? m.scan_leave_short() : m.scan_leave_button()}</Button
		>
	{:else}
		<!-- Text recognition runs in this browser: it cannot go on in the background. -->
		<Button variant="secondary" onclick={oncancel} class={size}
			>{compact || failed ? m.import_cancel() : cancelLabel}</Button
		>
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
		{clock}
		{lines}
		{doneLabel}
	/>
{/snippet}

<!-- The recipe's box: the glow's rim around a clipping card, its content
     scrolling inside; without the glow the border takes the rim's place,
     so the box's edge stays level with the photo's frame. -->
{#snippet glowBox(className: string, inner: Snippet)}
	<div
		data-scan-box
		class="flex rounded-2xl {glow
			? 'ai-glow p-[2.5px]'
			: 'border border-border bg-surface-elevated p-[1.5px]'} {className}"
	>
		<div
			class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[calc(var(--radius-2xl)-2.5px)] bg-surface-elevated"
		>
			{@render inner()}
		</div>
	</div>
{/snippet}

<!-- The computer's box: the failure, or the recipe as it is written. -->
{#snippet result()}
	{#if failed}
		<div class="flex min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-5">
			<div class="w-full max-w-md">{@render alert(false)}</div>
		</div>
	{:else}
		{@render card(false)}
	{/if}
{/snippet}

{#snippet stage(className: string, corner?: Snippet, top = false)}
	{#if count || typed}
		<ScanStage
			src={run.previews[run.page] ?? run.previews[0]}
			text={run.typed ?? undefined}
			reading={typed && (run.phase === 'reading' || run.phase === 'writing')}
			number={run.page + 1}
			words={photoMode ? undefined : run.words[run.page]}
			region={run.regions[run.page]}
			sweeping={!photoMode && !run.read}
			{looking}
			{top}
			bind:ratio
			class={className}
			{corner}
		/>
	{/if}
{/snippet}

{#snippet strip()}
	<ul class="flex flex-wrap gap-2" aria-label={m.scan_pages_label()}>
		{#each run.previews as src, n (src)}
			<li>
				<button
					type="button"
					disabled={!run.read}
					onclick={() => (run.page = n)}
					aria-label={m.scan_page({ number: n + 1 })}
					aria-current={n === run.page || undefined}
					class="relative block h-14 w-11 overflow-hidden rounded-md outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary {n ===
					run.page
						? 'ring-2 ring-primary ring-offset-2 ring-offset-surface'
						: 'opacity-70 enabled:hover:opacity-100'}"
				>
					<img
						{src}
						alt=""
						class="size-full object-cover"
						style:object-position={run.regions[n] && regionFocus(run.regions[n])}
					/>
					{#if run.regions[n]}
						<RegionVeil region={run.regions[n]} ratio={run.ratios[n] ?? 3 / 4} />
					{/if}
				</button>
			</li>
		{/each}
	</ul>
{/snippet}

{#snippet tally(compact = false)}
	<ScanTally
		{compact}
		mode={run.mode}
		{words}
		ingredients={aiCounting ? ingredientCount : null}
		steps={aiCounting ? (recipe?.steps.length ?? 0) : null}
		active={tallyActive}
	/>
{/snippet}

{#snippet sizeSwitch()}
	{#if run.mode && !failed && switchable}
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
				class="h-[3px] rounded-pill {step.state === 'done'
					? 'bg-primary'
					: step.state === 'now'
						? step.ai
							? 'flow-line flow-line-ai'
							: 'flow-line'
						: step.state === 'stuck'
							? 'bg-destructive'
							: 'bg-border'}"
			>
				<span class="sr-only">{step.label}{@render stateWord(step)}</span>
			</li>
		{/each}
	</ol>
{/snippet}

<!-- The model on the photo's corner, saying where it runs; a tap says
         where the photos or the text go and what leaving does. On a phone the
         popover spans the content's edges, like the photo and the card. -->
{#snippet modelChip()}
	{#if run.model && !failed && !done}
		<Popover.Root>
			<!-- The chip itself is the trigger, its hit area grown to a fingertip. -->
			<Popover.Trigger
				class="absolute top-2.5 left-2.5 z-10 flex max-w-[calc(100%-1.25rem)] min-w-0 rounded-pill shadow-lift before:absolute before:-inset-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
			>
				<span class="sr-only">{typed ? m.import_ai_where_it_goes() : m.scan_where_it_goes()}:</span>
				<AiModelChip name={run.model.name} local={run.model.local} icon={chipIcon} />
			</Popover.Trigger>
			<!-- The chip with its word, unseen: whether the name would be cut. -->
			<span class="invisible absolute top-0 left-0 w-0 overflow-hidden" aria-hidden="true">
				<span class="flex w-max" bind:clientWidth={chipWidth}>
					<AiModelChip name={run.model.name} local={run.model.local} />
				</span>
			</span>
			<Popover.Portal>
				<Popover.Content
					side="bottom"
					align="start"
					sideOffset={6}
					collisionPadding={20}
					class="z-50 grid {phone
						? 'w-[calc(100vw-2.5rem)]'
						: 'max-w-[min(20rem,calc(100vw-2rem))]'} gap-2.5 rounded-2xl border border-popover-border bg-popover p-4 shadow-dialog"
				>
					{@render privacy()}
					{#if run.phase === 'writing'}
						{@render note(Bell, leaveNote)}
					{:else if run.lockMissing}
						{@render note(Sun, m.scan_keep_screen_on())}
					{/if}
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	{/if}
{/snippet}

<!-- The phone's failure: what went wrong over what to do, the actions
     always in sight while the reason scrolls. -->
{#snippet phoneFailure()}
	<div
		class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-surface-elevated"
	>
		<div class="scroll-fades relative flex min-h-0 flex-1 flex-col">
			<div class="min-h-0 flex-1 overflow-y-auto px-4 pt-3.5 pb-3" {@attach scrollFades()}>
				<div bind:clientHeight={failText}>{@render alert(true)}</div>
			</div>
		</div>
		<div
			class="grid gap-2 border-t border-border p-3 [&>button]:h-11"
			bind:clientHeight={failActions}
		>
			{@render actions()}
		</div>
	</div>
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
				{#if pageOf || clock}<span class="shrink-0 text-body-sm text-text-muted tabular-nums"
						>{pageOf || clock}</span
					>{/if}
			{/if}
		</div>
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
					{@render glowBox('min-h-0 flex-1', phoneCard)}
				</div>
			{/if}
			{#if failed}
				<div
					class="flex min-h-0 {failAlone ? 'flex-1' : 'mt-3 max-h-[70%] shrink-0'}"
					in:fly={{ y: 40, duration: prefersReducedMotion.current ? 0 : 300 }}
				>
					{@render phoneFailure()}
				</div>
			{/if}
		</div>
		<!-- The buttons in the thumb's reach; the question before a cancel
		     swaps them in place. -->
		<div
			class="flex shrink-0 items-center gap-2.5 px-5 pt-3 pb-5"
			data-row="actions"
			data-scan-actions
		>
			{#if failed}
				<Button variant="secondary" onclick={oncancel} class="h-12 min-w-0 flex-1"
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
						{#if count > 1}{@render strip()}{/if}
						{#if showTally}{@render tally()}{/if}
					</div>
				{/if}
			</div>
			{@render glowBox('min-h-0 min-w-0', result)}
		</div>
	</div>
	<!-- The notes keep the room of their two lines in every state, and the
	     buttons stand beside them only where the widest pair fits, else always
	     under them: a row that wrapped for some buttons and not for others
	     would move the dialog between states. -->
	<div class="@container mt-5 px-3">
		<div
			class="flex items-center justify-end gap-x-6 gap-y-4 @max-3xl:flex-col @max-3xl:items-stretch"
		>
			<div class="grid min-w-0 flex-1">
				<div class="invisible grid gap-2 [grid-area:1/1]" aria-hidden="true">
					{@render privacy()}
					{@render note(Bell, leaveNote)}
				</div>
				<div class="grid content-center gap-2 [grid-area:1/1]">
					<!-- Always there, so the question is announced; out of the flow while empty. -->
					<p class="text-body-sm font-semibold text-pretty {asking ? '' : 'sr-only'}" role="status">
						{#if asking}{typed
								? writes
									? m.import_ai_cancel_ask()
									: m.import_ai_cancel_ask_fresh()
								: writes
									? m.scan_cancel_ask()
									: m.scan_cancel_ask_fresh()}{/if}
					</p>
					{#if !asking}
						{@render privacy()}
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
