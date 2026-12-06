<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { innerHeight, innerWidth } from 'svelte/reactivity/window';
	import { fade, fly } from 'svelte/transition';
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Button from '#lib/components/ui/Button.svelte';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import Maximize2 from '@lucide/svelte/icons/maximize-2';
	import X from '@lucide/svelte/icons/x';
	import CookProgress from '#lib/components/cook/CookProgress.svelte';
	import IngredientSheet from '#lib/components/cook/IngredientSheet.svelte';
	import TypeSpecimen from '#lib/components/cook/TypeSpecimen.svelte';
	import StepPhotoPreview from '#lib/components/recipe/StepPhotoPreview.svelte';
	import StepPhotoRow from '#lib/components/recipe/StepPhotoRow.svelte';
	import { objectFocus } from '#lib/images/focus.js';
	import StepText from '#lib/components/recipe/StepText.svelte';
	import TimerBanner from '#lib/components/timer/TimerBanner.svelte';
	import TimerDock from '#lib/components/timer/TimerDock.svelte';
	import IconButton from '#lib/components/ui/IconButton.svelte';
	import Lightbox from '#lib/components/ui/Lightbox.svelte';
	import { hasIngredients } from '#lib/recipe/fill.js';
	import { createServings } from '#lib/recipe/servings.svelte.js';
	import { swipeDirection } from '#lib/recipe/swipe.js';
	import { DEFAULT_TYPE_SIZE, TYPE_SIZE_CLASSES, type TypeSize } from '#lib/recipe/type-size.js';
	import { ScreenWakeLock } from '#lib/recipe/wake-lock.svelte.js';
	import { unlockAudio } from '#lib/recipe/chime.js';
	import { clampStep, cookPath, timerId, type Timer } from '#lib/recipe/timers.js';
	import { timers } from '#lib/recipe/timers.svelte.js';
	import { imageUrl, type StepPhoto, type StepTime } from '#lib/api/recipes.js';
	import { leaveTo } from '#lib/history.js';
	import { m } from '#lib/paraglide/messages.js';
	import { phone } from '#lib/ui/phone.svelte.js';
	import { closeOnBack } from '#lib/ui/close-on-back.svelte.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const recipe = $derived(data.recipe);
	const detailHref = $derived(resolve('/recipes/[slug]', { slug: recipe.slug }));
	const count = $derived(recipe.steps.length);
	// Same storage key as the detail page, so "Scaling persists" (spec §7)
	// without passing anything through the URL.
	const servings = $derived(createServings(recipe.id, recipe.servings));

	// The step on screen lives in the URL as `?step=N` (1-based), so a
	// reload, a shared link and a timer all open it. A value out of range is
	// clamped (the recipe may have lost steps since the timer started); a
	// missing or malformed one opens the first step. Read from the address,
	// not `page.url`: `replaceState` leaves `page.url` at the URL the page
	// loaded with, and a back or forward onto this entry loads that one again,
	// while `page.shallow.url` holds the step written since.
	function stepParam(): string | null {
		return (page.shallow?.url ?? page.url).searchParams.get('step');
	}

	function stepFromUrl(): number {
		const n = Number.parseInt(stepParam() ?? '', 10);
		return Number.isFinite(n) ? clampStep(n - 1, recipe.steps.length) : 0;
	}

	// Replaced, not pushed: paging steps is not a history entry of its own.
	function showStep(step: number) {
		replaceState(resolve(cookPath({ slug: recipe.slug, step })), page.state);
	}

	let index = $state(stepFromUrl());
	let sheetOpen = $state(false);
	// Held for this visit only: every visit to cook mode starts at the
	// default, and a long step is sized down for the cook it is in.
	let typeSize = $state<TypeSize>(DEFAULT_TYPE_SIZE);
	let specimenOpen = $state(false);
	// Which way the next step slides in: +1 forward, -1 back.
	let direction = $state<1 | -1>(1);
	const isLast = $derived(index >= count - 1);
	const duration = $derived(prefersReducedMotion.current ? 0 : 200);

	// A step taller than its room: the recipe title steps back for it, the
	// text fades where more of it waits, and "Whole step" opens the reading
	// view - text, type size and timers only. `longFor` remembers the step
	// and size that overflowed, so hiding the title (which may make the step
	// fit) never brings the title back in a loop.
	let longFor = $state<string | null>(null);
	const long = $derived(longFor === `${index}:${typeSize}`);
	let scrolls = $state(false);
	let atTop = $state(true);
	let atEnd = $state(false);
	let reading = $state(false);

	function measure(node: HTMLElement) {
		const update = () => {
			// The outgoing step of a page turn is still mounted for its fade.
			if (!node.isConnected || node.dataset.step !== String(index)) {
				return;
			}
			scrolls = node.scrollHeight > node.clientHeight + 1;
			// Not while a photo reshapes the step for a moment: the sheet pads
			// it (`revealAbove`), the panel narrows it, and the latch would keep
			// the title away once they are gone.
			if (scrolls && !photoOpen && !side) {
				longFor = `${index}:${typeSize}`;
			}
			atTop = node.scrollTop <= 1;
			atEnd = node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
		};
		const observer = new ResizeObserver(update);
		observer.observe(node);
		for (const child of node.children) {
			observer.observe(child);
		}
		node.addEventListener('scroll', update, { passive: true });
		return () => {
			observer.disconnect();
			node.removeEventListener('scroll', update);
		};
	}

	// Fades only where text waits: none at the top before scrolling, none at
	// the bottom once the end is in view. In place, the bottom fade leaves
	// room for the "Whole step" button.
	const mask = $derived.by(() => {
		if (!scrolls) {
			return undefined;
		}
		const top = atTop ? 'black 0' : 'transparent 0, black 40px';
		const bottom = atEnd
			? 'black 100%'
			: reading
				? 'black calc(100% - 64px), transparent 100%'
				: 'black calc(100% - 120px), transparent calc(100% - 44px)';
		return `linear-gradient(to bottom, ${top}, ${bottom})`;
	});

	async function openReading() {
		// Text, type size and timers only.
		side = null;
		reading = true;
		await tick();
		document.querySelector<HTMLElement>('[data-reading-close] button')?.focus();
	}

	// "Whole step" comes back only once the step is measured again, after
	// the next layout, so it takes the focus itself when it mounts.
	let focusWholeStep = false;

	function closeReading() {
		focusWholeStep = true;
		reading = false;
	}

	closeOnBack(() => reading, closeReading);

	function go(next: number) {
		if (next < 0 || next >= count || next === index) {
			return;
		}
		reading = false;
		focusWholeStep = false;
		side = null;
		direction = next > index ? 1 : -1;
		index = next;
		showStep(next);
	}

	afterNavigate(({ from }) => {
		// A timer of another recipe reuses this page: take its step.
		if (from?.route.id === '/recipes/[slug]/cook') {
			index = stepFromUrl();
			side = null;
		}
		if (count > 0 && stepParam() !== String(index + 1)) {
			showStep(index);
		}
	});

	// Done cooking, the cook leaves no entry behind: Back from the recipe
	// must not drop them into cooking mode again.
	function finish() {
		void leaveTo(detailHref);
	}

	// The tap that starts a timer is the gesture browsers want before they
	// play the alarm. A range runs on its lower bound, never `maxSeconds`.
	function startTime(time: StepTime) {
		unlockAudio();
		timers.start({
			recipeId: recipe.id,
			slug: recipe.slug,
			recipeTitle: recipe.title,
			step: index,
			phrase: time.phrase,
			seconds: time.seconds
		});
	}

	const activeTimer = (time: StepTime) => timers.byId(timerId(recipe.id, index, time.phrase));

	function openTimer(t: Timer) {
		if (t.recipeId === recipe.id) {
			// The recipe may have lost steps since the timer started.
			go(clampStep(t.step, count));
		} else {
			void goto(resolve(cookPath(t)));
		}
	}

	function next() {
		if (isLast) {
			finish();
		} else {
			go(index + 1);
		}
	}

	let photo = $state<StepPhoto | null>(null);
	let photoAnchor = $state<HTMLElement | null>(null);
	let photoOpen = $state(false);
	let lightboxOpen = $state(false);
	let lightboxIndex = $state(0);

	// On a large screen the photo opens beside the step, inside the stage,
	// so it never covers the footer or the ingredient bar; anywhere else (or
	// at a type size that leaves the text too narrow) it opens as the sheet.
	let side = $state<{ photo: StepPhoto; anchor: HTMLElement; width: number } | null>(null);

	const SIDE_GAP = 48; // gap-12 between text and photo
	const SIDE_ROW = 52; // "Photo n of m · View large" under the photo

	/**
	 * The photo's width when it fits beside the step, else null: a window of
	 * 64rem and up without a phone's coarse pointer, a photo of at least 22rem
	 * (at most 36rem, 45% of the row, and as tall as the stage allows at 4:3),
	 * and the text keeping 14em of its own type size, about 28 characters.
	 */
	function sideWidth(anchor: HTMLElement): number | null {
		const section = anchor.closest<HTMLElement>('section[data-step]');
		const text = anchor.closest('p');
		if (phone.value || window.innerWidth < 1024 || !section || !text) return null;
		const box = getComputedStyle(section);
		const row = section.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight);
		const title = section.querySelector('h1');
		const height =
			section.clientHeight -
			parseFloat(box.paddingTop) -
			parseFloat(box.paddingBottom) -
			(title ? title.offsetHeight + 16 : 0) -
			SIDE_ROW;
		const width = Math.floor(Math.min(576, row * 0.45, (height * 4) / 3));
		const em = parseFloat(getComputedStyle(text).fontSize);
		return width >= 352 && row - SIDE_GAP - width >= 14 * em ? width : null;
	}

	function closeSide(focus = true) {
		const anchor = side?.anchor;
		side = null;
		if (focus && anchor?.isConnected) anchor.focus();
	}

	closeOnBack(() => side !== null, closeSide);

	function openStepPhoto(next: StepPhoto, trigger: HTMLElement) {
		if (side?.photo.phrase === next.phrase) {
			closeSide();
			return;
		}
		const width = sideWidth(trigger);
		if (width) {
			side = { photo: next, anchor: trigger, width };
			return;
		}
		side = null;
		photo = next;
		photoAnchor = trigger;
		photoOpen = true;
	}

	// A resized window or another type size measures again; a photo that no
	// longer fits beside the step closes.
	$effect(() => {
		void typeSize;
		void innerWidth.current;
		void innerHeight.current;
		const current = untrack(() => side);
		if (!current) return;
		void tick().then(() => {
			if (side !== current) return;
			const width = sideWidth(current.anchor);
			if (width) current.width = width;
			// Focus back to the phrase only from inside the panel, never off
			// whatever else the cook was on.
			else closeSide(document.activeElement?.closest('[data-step-photo-panel]') != null);
		});
	});

	const sideIndex = $derived(
		side ? recipe.images.findIndex((image) => image.id === side!.photo.imageId) : -1
	);

	function enlarge(index: number) {
		lightboxIndex = index;
		lightboxOpen = true;
	}

	function onkeydown(event: KeyboardEvent) {
		// The sheet's own listener may already have handled the key (Escape).
		if (event.defaultPrevented) {
			return;
		}
		// Cmd+Left and Alt+Left are the browser's own Back; never page a step
		// (or leave cooking mode) out from under a browser shortcut.
		if (event.altKey || event.metaKey || event.ctrlKey) {
			return;
		}
		// The open sheet owns the keyboard: it closes itself on Escape instead
		// of leaving cook mode, and the arrows must not page steps the cook
		// cannot see. The open specimen owns the arrows for its radio group.
		if (sheetOpen || specimenOpen || photoOpen || lightboxOpen) {
			return;
		}
		// The photo beside the step closes on Escape; the arrows still page.
		if (side && event.key === 'Escape') {
			event.preventDefault();
			closeSide();
			return;
		}
		// The reading view pages nothing; Escape takes the cook back to the step.
		if (reading) {
			if (event.key === 'Escape') {
				event.preventDefault();
				closeReading();
			}
			return;
		}
		// Inside the timer dock the keys belong to its buttons.
		if (event.target instanceof Element && event.target.closest('[data-timer-dock]')) {
			return;
		}
		switch (event.key) {
			case 'ArrowRight':
				event.preventDefault();
				go(index + 1);
				break;
			case 'ArrowLeft':
				event.preventDefault();
				go(index - 1);
				break;
			case 'Escape':
				event.preventDefault();
				finish();
				break;
		}
	}

	// Pointer swipe, same shape as the lightbox: remember where the pointer
	// went down, decide on up; a canceled or departed pointer forgets the
	// start so the next unrelated `pointerup` is not measured against it.
	let swipeStart: number | null = null;

	function onpointerdown(event: PointerEvent) {
		swipeStart = reading ? null : event.clientX;
	}

	function onpointerup(event: PointerEvent) {
		if (swipeStart === null) {
			return;
		}
		const swipe = swipeDirection(swipeStart, event.clientX);
		swipeStart = null;
		if (swipe === 'next') {
			go(index + 1);
		} else if (swipe === 'previous') {
			go(index - 1);
		}
	}

	function cancelSwipe() {
		swipeStart = null;
	}

	const wakeLock = new ScreenWakeLock();

	onMount(() => wakeLock.hold());

	const navButtonClass =
		'inline-flex h-14 items-center justify-center gap-2 rounded-pill text-body font-semibold transition hover-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:scale-[.98] disabled:pointer-events-none disabled:opacity-40';
</script>

<svelte:head>
	<title>{recipe.title} · {m.detail_cook_mode()}</title>
</svelte:head>

<svelte:window {onkeydown} />

<div class="flex h-dvh flex-col bg-surface text-text">
	<!-- `display: contents`, so the regions stay flex items of the column while
	     one `inert` makes the whole page behind the sheet unreachable - which
	     is what the sheet's `aria-modal="true"` promises. -->
	<div inert={sheetOpen} class="contents">
		<header class="flex shrink-0 items-center gap-3 px-5 pt-4 md:px-8">
			<!-- The header sits on `bg-surface`; the button needs the lighter
			     `bg-background` to be visible against it. -->
			{#if reading}
				<span class="contents" data-reading-close>
					<IconButton
						label={m.cook_whole_step_close()}
						onclick={closeReading}
						class="bg-background"
					>
						<X class="size-5" aria-hidden="true" />
					</IconButton>
				</span>
			{:else}
				<IconButton label={m.cook_back()} onclick={finish} class="bg-background">
					<ArrowLeft class="size-5" aria-hidden="true" />
				</IconButton>
			{/if}
			<p
				class="flex-1 text-center text-body-sm font-semibold text-text-muted {reading
					? 'invisible'
					: ''}"
				aria-live="polite"
			>
				{#if count > 0}
					{m.cook_step_counter({ number: index + 1, count })}
				{/if}
			</p>
			<!-- Same width as the back button, so the counter stays centered. -->
			{#if count > 0}
				<TypeSpecimen bind:value={typeSize} bind:open={specimenOpen} />
			{:else}
				<span class="size-10 shrink-0" aria-hidden="true"></span>
			{/if}
		</header>

		{#if count > 0}
			<div class="shrink-0 px-5 pt-3 md:px-8">
				{#if !reading}
					<CookProgress {count} current={index} />
				{/if}
				{#if timers.ringing.length}
					<div class="mx-auto mt-3 flex max-w-[760px] flex-col gap-2">
						{#each timers.ringing as t (t.id)}
							<div in:fly={{ y: -8, duration }}>
								<TimerBanner timer={t} showRecipe={t.recipeId !== recipe.id} />
							</div>
						{/each}
					</div>
				{/if}
			</div>

			<!-- `role="group"`: a div with pointer handlers needs a role
			     (a11y_no_static_element_interactions). The `grid` stacks the
			     outgoing and incoming step on one cell so the fade-out and the
			     slide-in overlap without a layout jump. -->
			<div
				role="group"
				class="relative grid min-h-0 flex-1 touch-pan-y overflow-hidden {long || reading
					? 'mt-2.5'
					: ''}"
				{onpointerdown}
				{onpointerup}
				onpointercancel={cancelSwipe}
				onpointerleave={cancelSwipe}
			>
				{#key index}
					<!-- `safe center`: a step taller than the view starts at the top
					     and scrolls, instead of centering its first lines out of reach.
					     The padding is the section's, not the group's, so the
					     scrollbar sits at the screen edge rather than on the text.
					     `touch-pan-y` again here, not only on the group: `overflow-y-auto`
					     makes the section a scroll container, `touch-action` is not
					     combined past one, and without it a phone takes the horizontal
					     pan and cancels the pointer before the swipe is measured. -->
					<section
						data-step={index}
						class="flex touch-pan-y flex-col items-center justify-center-safe overflow-y-auto px-5 py-6 text-center [grid-area:1/1] md:px-8 {scrolls &&
						!reading
							? 'pb-16'
							: ''}"
						style:mask-image={mask}
						in:fly={{ x: 40 * direction, duration }}
						out:fade={{ duration }}
						{@attach measure}
					>
						{#if !long && !reading}
							<h1 class="mb-4 font-display text-body-lg text-primary italic">{recipe.title}</h1>
						{/if}
						<!-- Hyphenation only for words of twelve characters or more, split no
						     closer than four from either end: a long German compound
						     breaks at the largest size instead of being clipped, while
						     "potatoes" never turns into "pota-toes" on a line that had
						     room. Browsers without `hyphenate-limit-chars` hyphenate
						     every word instead. `w-full`: shrunk to its text, Chromium
						     sizes the step to "word(quantity)" unhyphenated and clips it. -->
						<div class="flex w-full items-center justify-center gap-12">
							<p
								class="w-full max-w-[640px] font-display {TYPE_SIZE_CLASSES[
									typeSize
								]} leading-[1.3] font-medium wrap-break-word hyphens-auto [hyphenate-limit-chars:12_4_4] {side
									? 'min-w-0 flex-1 text-left'
									: ''}"
							>
								<StepText
									step={recipe.steps[index]}
									groups={recipe.ingredientGroups}
									servings={servings.value}
									baseServings={servings.base}
									onstarttime={startTime}
									{activeTimer}
									onphoto={openStepPhoto}
								/>
							</p>
							{#if side}
								<div
									role="dialog"
									aria-label={m.step_photo_caption({ step: index + 1, phrase: side.photo.phrase })}
									data-step-photo-panel
									class="relative shrink-0"
									style:width="{side.width}px"
									in:fly={{ x: 24, duration }}
									{@attach (node) => node.querySelector('button')?.focus()}
								>
									<IconButton
										label={m.step_photo_close()}
										onclick={() => closeSide()}
										class="absolute top-3 right-3 z-10 border-transparent bg-surface shadow-card"
									>
										<X class="size-5" aria-hidden="true" />
									</IconButton>
									<img
										src={imageUrl(recipe.id, side.photo.imageId, 'detail')}
										alt={side.photo.phrase}
										{@attach objectFocus(() => recipe.images[sideIndex] ?? {})}
										class="aspect-[4/3] w-full rounded-3xl object-cover shadow-cover"
									/>
									<div class="mt-3 flex items-center justify-between gap-3 text-body-sm">
										<StepPhotoRow
											index={sideIndex}
											count={recipe.images.length}
											onenlarge={enlarge}
										/>
									</div>
								</div>
							{/if}
						</div>
					</section>
				{/key}
				{#if scrolls && !reading}
					<Button
						variant="secondary"
						size="sm"
						data-whole-step
						onclick={openReading}
						{@attach (node) => {
							if (focusWholeStep) {
								focusWholeStep = false;
								node.focus();
							}
						}}
						onpointerdown={(event) => event.stopPropagation()}
						class="absolute bottom-2.5 left-1/2 -translate-x-1/2 shadow-lift"
					>
						<Maximize2 class="size-4" aria-hidden="true" />
						{m.cook_whole_step()}
					</Button>
				{/if}
			</div>

			<TimerDock recipeId={recipe.id} onopen={openTimer} />

			{#if !reading}
				<footer class="flex shrink-0 items-center justify-center gap-4 px-5 pt-2 pb-3 md:px-8">
					<button
						type="button"
						onclick={() => go(index - 1)}
						disabled={index === 0}
						aria-label={m.cook_previous()}
						class="{navButtonClass} size-14 shrink-0 bg-background text-text"
					>
						<ChevronLeft class="size-6" aria-hidden="true" />
					</button>
					<button
						type="button"
						onclick={next}
						class="{navButtonClass} w-full max-w-[320px] px-8 {isLast
							? 'bg-primary text-primary-foreground'
							: 'bg-inverse text-inverse-foreground'}"
					>
						{isLast ? m.cook_finish() : m.cook_next()}
						{#if !isLast}
							<ArrowRight class="size-5" aria-hidden="true" />
						{/if}
					</button>
				</footer>
			{/if}
		{/if}
	</div>

	{#if !reading && hasIngredients(recipe.ingredientGroups)}
		<IngredientSheet bind:open={sheetOpen} {recipe} {servings} wakeLockActive={wakeLock.active} />
	{/if}

	<StepPhotoPreview
		bind:open={photoOpen}
		sheet
		{photo}
		anchor={photoAnchor}
		images={recipe.images}
		src={(id, variant) => imageUrl(recipe.id, id, variant)}
		stepNumber={index + 1}
		onenlarge={enlarge}
	/>
	<Lightbox
		bind:open={lightboxOpen}
		bind:index={lightboxIndex}
		recipeId={recipe.id}
		title={recipe.title}
		images={recipe.images}
	/>
</div>
