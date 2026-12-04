<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import { untrack } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import AiModelChip from '#lib/components/scan/AiModelChip.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { scrollFades } from '#lib/ui/scroll-fades.svelte.js';
	import type { AiModelName } from '#lib/api/settings.js';
	import type { ScanMode } from '#lib/scan/pages.svelte.js';
	import type { RecipeInput } from '#lib/api/recipes.js';
	import { formatMinutes } from '#lib/recipe/format.js';
	import { ingredientText } from '#lib/recipe/ingredient-text.js';
	import type { WritingPart } from '#lib/scan/run.js';

	// The card the AI writes the recipe into. On a computer the model, the
	// figures found so far and the time head it, with a status line and what
	// to expect while the model is silent; on a phone the stage's rows and the
	// card's own head say all that, so its card is the recipe alone. Under the
	// head the whole recipe fills in as the service reads the answer so far
	// (its preview, then the draft): the card renders, it never parses. The
	// box scrolls and follows the newest line while the reader is at its end. Before the AI writes, the text read
	// from the page comes in line by line; placeholders shimmer until their
	// part arrives.
	let {
		mode,
		model,
		read,
		recipe,
		servingsRead,
		part,
		done,
		page,
		pages,
		compact = false,
		wait = '',
		clock = '',
		lines = [],
		doneLabel
	}: {
		mode: ScanMode | null;
		model: AiModelName | null;
		/** Recognition has finished. */
		read: boolean;
		/** The recipe as the service reads the answer so far. */
		recipe: RecipeInput | undefined;
		/** The answer names its servings: until then `recipe.servings` is the default and shows no chip. */
		servingsRead: boolean;
		/** The part the model is writing now. */
		part: WritingPart;
		done: boolean;
		/** The page being read, counted from 0, and how many there are. */
		page: number;
		pages: number;
		/** The phone's card: the recipe alone, smaller type. */
		compact?: boolean;
		/** What to expect while the model is silent. */
		wait?: string;
		/** The scan's time, beside the status. */
		clock?: string;
		/** The text read from the pages so far, shown until the AI writes. */
		lines?: string[];
		/** What a finished card says. */
		doneLabel?: string;
	} = $props();

	const waiting = $derived(mode === 'text' && !read);
	const silent = $derived(!waiting && part === 'none');
	const status = $derived(
		done
			? (doneLabel ?? m.scan_recognized())
			: waiting
				? m.scan_waiting_text()
				: silent
					? mode === 'photo'
						? m.scan_looking()
						: m.scan_reading_text()
					: part === 'steps'
						? m.scan_writing_steps()
						: part === 'ingredients'
							? m.scan_writing_ingredients()
							: m.scan_writing_title()
	);
	/** The page's text, while the AI has written nothing yet. */
	const reading = $derived(mode !== 'photo' && part === 'none' && !done && lines.length > 0);
	const minutes = $derived((recipe?.prepMinutes ?? 0) + (recipe?.cookMinutes ?? 0));
	const chips = $derived(
		recipe
			? [
					...(servingsRead
						? [
								recipe.servings === 1
									? m.scan_servings_one()
									: m.scan_servings({ count: recipe.servings })
							]
						: []),
					...(minutes ? [formatMinutes(minutes)] : []),
					...recipe.tags
				]
			: []
	);
	/** The groups with anything to show yet: a named one shows its heading at once. */
	const groups = $derived(
		recipe?.ingredientGroups.filter((group) => group.name || group.ingredients.length) ?? []
	);
	const sk = 'sk block bg-border dark:bg-text/12';

	// Follows the newest line while the reader stays at the end; a scroll up
	// to read holds it until they come back down. Done, the box goes back to
	// the title after a pause (`DONE_PAUSE`), so the eye takes in the end
	// first, unless the reader is somewhere else or scrolls in that pause.
	// Only the reader's own scroll counts: the box also scrolls when it
	// follows, when it changes width with the photo column or when its text
	// gets shorter, and none of those may hold the recipe back at the end.
	const DONE_PAUSE = 500;
	let scroller = $state<HTMLElement>();
	/** The reader scrolled up from the newest line, or at all once done. */
	let away = $state(false);
	$effect(() => {
		void recipe;
		void lines.length;
		const box = scroller;
		if (away || !box) return;
		if (!done) {
			box.scrollTop = box.scrollHeight;
			return;
		}
		const back = setTimeout(
			() => box.scrollTo({ top: 0, behavior: prefersReducedMotion.current ? 'instant' : 'smooth' }),
			DONE_PAUSE
		);
		return () => clearTimeout(back);
	});
	/**
	 * When the reader last wheeled, touched, pressed a key or dragged the
	 * thumb. Never at 0: `performance.now()` starts at the page's load, and a
	 * scan opened from a push link would count its first follows as the
	 * reader's for 600 ms.
	 */
	let gesture = -Infinity;
	function gestures(node: HTMLElement) {
		const touched = (event: Event) => {
			if (!(event instanceof PointerEvent) || event.buttons) gesture = performance.now();
		};
		const kinds = ['wheel', 'touchmove', 'keydown', 'pointermove'] as const;
		for (const kind of kinds) node.addEventListener(kind, touched, { passive: true });
		return () => {
			for (const kind of kinds) node.removeEventListener(kind, touched);
		};
	}
	function scrolled() {
		if (!scroller || performance.now() - gesture > 600) return;
		// Done, any scroll of the reader's keeps the box where they put it.
		away = done || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight >= 24;
	}
	// Reading the recognized text is not reading the recipe: the AI's first
	// line follows again.
	let wasReading = untrack(() => reading);
	$effect(() => {
		if (wasReading && !reading) away = false;
		wasReading = reading;
	});
</script>

<div class="flex min-h-0 flex-1 flex-col text-text">
	{#if !mode && !lines.length}
		<div class="px-5 py-4">
			<p class="text-body font-semibold">{m.scan_recognizing()}</p>
			{#if pages > 1}
				<p class="mt-1 text-caption text-text-muted">
					{m.scan_page_of({ number: page + 1, count: pages })}
				</p>
			{/if}
		</div>
	{:else}
		{#if !compact}
			<div class="shrink-0 border-b border-border px-5 pt-4 pb-3">
				{#if model}
					<div class="mb-2 flex min-w-0">
						<AiModelChip name={model.name} local={model.local} />
					</div>
				{/if}
				<div class="flex min-h-6 items-baseline gap-3">
					<p
						class="flex min-w-0 flex-1 items-center gap-1.5 text-body font-semibold"
						aria-live="polite"
					>
						{#if done}<Check
								class="size-4 shrink-0 self-center text-success-foreground"
								aria-hidden="true"
							/>{/if}
						<span class="min-w-0 text-pretty">{mode ? status : m.scan_recognizing()}</span>
					</p>
					{#if clock}<span class="shrink-0 text-body-sm text-text-muted tabular-nums">{clock}</span
						>{/if}
				</div>
			</div>
		{/if}

		<!-- The rounded card clips; this plain box scrolls inside it, inset
		     from the corners so the thumb runs on the straight edge, and fades
             out at an edge only while text is out of sight there. -->
		<div
			class="scroll-fades relative flex min-h-0 flex-1 flex-col [--fade-bottom:6px] [--fade-size:28px]"
		>
			<div
				bind:this={scroller}
				onscroll={scrolled}
				{@attach gestures}
				{@attach scrollFades(() => [recipe, lines.length])}
				data-scan-result
				class="@container mr-1 mb-1.5 min-h-0 flex-1 overflow-y-auto text-body-sm {compact
					? 'pt-3.5 pr-3 pb-2.5 pl-4'
					: 'pt-4 pr-4 pb-3 pl-5'}"
			>
				<!-- What to expect heads the body, not the head: the head's
                 divider stays where it is when the AI starts to write. -->
				{#if wait && silent && !compact}
					<p class="mb-3 text-caption text-pretty text-text-muted">{wait}</p>
				{/if}
				{#if reading}
					<!-- What text recognition read, as it reads it: what goes to the AI. -->
					<ul class="grid gap-1 text-text-muted" aria-hidden="true">
						{#each lines as line, n (n)}
							<li class={n === lines.length - 1 ? 'text-text' : ''}>{line}</li>
						{/each}
					</ul>
				{:else}
					{#if recipe?.title}
						<p
							class="font-display font-medium text-balance {compact ? 'text-body-lg' : 'text-card'}"
						>
							{recipe.title}
						</p>
					{:else}
						<span class="{sk} mt-1 h-4.5 w-[62%] rounded-word"></span>
					{/if}

					<div class="mt-2.5 flex min-h-[22px] flex-wrap gap-1.5">
						{#if chips.length}
							{#each chips as chip, n (n)}
								<span
									class="rounded-pill bg-accent px-2.5 py-0.5 text-micro font-semibold text-accent-foreground"
									>{chip}</span
								>
							{/each}
						{:else}
							{#each [64, 96, 54] as width (width)}
								<span class="{sk} h-[22px] rounded-pill" style:width="{width}px"></span>
							{/each}
						{/if}
					</div>

					<!-- A card wide enough sets the steps beside the ingredients, so a
					     finished recipe shows whole without a scroll. -->
					<div
						class="grid items-start gap-x-8 @min-[34rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
					>
						{#if groups.length}
							<div class="mt-4 grid gap-3">
								{#each groups as group, g (g)}
									<div class="grid gap-1">
										{#if group.name}
											<p class="text-caption font-semibold text-pretty text-text-muted">
												{group.name}
											</p>
										{/if}
										{#if group.ingredients.length}
											<ul class="grid gap-1">
												{#each group.ingredients as ingredient, n (n)}
													<li class="flex gap-2 text-pretty">
														<span
															class="mt-[0.6em] size-1 shrink-0 rounded-pill bg-text-muted"
															aria-hidden="true"
														></span>{ingredientText(ingredient)}
													</li>
												{/each}
											</ul>
										{/if}
									</div>
								{/each}
							</div>
						{:else}
							<div class="mt-3">
								{#each [92, 84, 70] as width (width)}
									<span class="{sk} my-2.5 h-2.5 rounded-word" style:width="{width}%"></span>
								{/each}
							</div>
						{/if}

						{#if recipe?.steps.length}
							<ol class="mt-4 grid gap-2">
								{#each recipe.steps as step, n (n)}
									<li class="grid grid-cols-[3ch_1fr] text-pretty">
										<span class="font-semibold text-text-muted tabular-nums">{n + 1}.</span
										>{step.text}
									</li>
								{/each}
							</ol>
						{:else if !groups.length || part === 'ingredients'}
							<div class="mt-4">
								{#each [95, 78] as width (width)}
									<span class="{sk} my-2.5 h-2.5 rounded-word" style:width="{width}%"></span>
								{/each}
							</div>
						{/if}
					</div>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.sk {
		background-image: linear-gradient(
			90deg,
			transparent,
			color-mix(in srgb, var(--color-primary) 22%, transparent),
			transparent
		);
		background-size: 200% 100%;
		animation: shimmer 1.6s linear infinite;
	}

	@keyframes shimmer {
		from {
			background-position: 200% 0;
		}
		to {
			background-position: -200% 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.sk {
			animation: none;
		}
	}
</style>
