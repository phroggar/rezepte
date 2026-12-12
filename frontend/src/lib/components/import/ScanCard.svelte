<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import { untrack } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import RecipeSkeleton from '#lib/components/import/RecipeSkeleton.svelte';
	import AiClock from '#lib/components/scan/AiClock.svelte';
	import AiHints from '#lib/components/scan/AiHints.svelte';
	import AiModelChip from '#lib/components/scan/AiModelChip.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { scrollFades } from '#lib/ui/scroll-fades.svelte.js';
	import type { AiModelName } from '#lib/api/settings.js';
	import type { ScanMode } from '#lib/api/scan.js';
	import type { AiHint } from '#lib/api/refine.js';
	import type { RecipeInput } from '#lib/api/recipes.js';
	import WordDiff from '#lib/components/refine/WordDiff.svelte';
	import { markedRecipe, type MarkedLine, type MarkedRecipe } from '#lib/refine/marked.js';
	import { wordDiff } from '#lib/refine/word-diff.js';
	import type { WritingPart } from '#lib/scan/run.js';

	// The card the AI writes the recipe into. On a computer the model, the
	// figures found so far and the time head it, with a status line and what
	// to expect while the model is silent; on a phone the stage's rows and the
	// card's own head say all that, so its card is the recipe alone. Under the
	// head the whole recipe fills in as the service reads the answer so far
	// (its preview, then the draft): the card renders, it never parses. The
	// box scrolls and follows the newest line while the reader is at its end. Before the AI writes, the text read
	// from the page comes in line by line; placeholders shimmer until their
	// part arrives. A refine's card is the recipe being refined, each line
	// its answer touches so far in the review's marks (`marked`), and it
	// follows the newest mark instead of the end; done, it goes to its first.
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
		seconds = null,
		lines = [],
		doneLabel,
		marked,
		hints = [],
		status: given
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
		/** The model's time so far, or what it took once done; null before the model works. */
		seconds?: number | null;
		/** The text read from the pages so far, shown until the AI writes. */
		lines?: string[];
		/** What a finished card says. */
		doneLabel?: string;
		/** A refine's recipe with its changes marked, in place of `recipe`. */
		marked?: MarkedRecipe;
		/** The status line, where the scan's parts would say the wrong thing (a refine). */
		status?: string;
		/** What the AI noticed about its answer, under the status in the head. */
		hints?: AiHint[];
	} = $props();

	const waiting = $derived(mode === 'text' && !read);
	const silent = $derived(!waiting && part === 'none');
	const status = $derived(
		done
			? (doneLabel ?? m.import_ai_done())
			: given
				? given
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
	/** What the card shows: the refine's marked recipe, or the scan's as it reads so far. */
	const view = $derived(marked ?? (recipe ? markedRecipe(recipe, undefined, servingsRead) : null));
	/** The groups with anything to show yet: a named one shows its heading at once. */
	const groups = $derived(view?.groups ?? []);

	// Follows the newest line while the reader stays at the end; a scroll up
	// to read holds it until they come back down. Done, the box goes back to
	// the title after a pause (`DONE_PAUSE`), so the eye takes in the end
	// first, unless the reader is somewhere else or scrolls in that pause; a
	// refine's goes to its first marked word, a third down the box.
	// Only the reader's own scroll counts: the box also scrolls when it
	// follows, when it changes width with the photo column or when its text
	// gets shorter, and none of those may hold the recipe back at the end.
	const DONE_PAUSE = 500;
	/** The box's bottom fade (`--fade-size`), which a followed mark stays above. */
	const FADE = 28;
	let scroller = $state<HTMLElement>();
	/** The reader scrolled up from the newest line, or at all once done. */
	let away = $state(false);
	/** The box showed the text read: a refine's recipe then starts at its title again. */
	let showedLines = false;
	$effect(() => {
		void view;
		void lines.length;
		void reading;
		const box = scroller;
		if (away || !box) return;
		if (!done) {
			// The text read follows its newest line, a refine's as the scan's.
			if (reading) {
				box.scrollTop = box.scrollHeight;
				showedLines = true;
				return;
			}
			// A refine starts at the title, after the text read too, and follows
			// its newest mark only once that is out of sight: as the last line
			// above the bottom fade.
			if (marked && showedLines) box.scrollTop = 0;
			showedLines = false;
			const mark = marked ? [...box.querySelectorAll('[data-marked]')].at(-1) : undefined;
			if (mark) {
				const [r, b] = [mark.getBoundingClientRect(), box.getBoundingClientRect()];
				if (r.bottom > b.bottom - FADE) box.scrollTop += r.bottom - b.bottom + FADE;
				else if (r.top < b.top) box.scrollTop += r.top - b.top;
			} else if (!marked) box.scrollTop = box.scrollHeight;
			return;
		}
		const back = setTimeout(() => {
			const first = marked ? box.querySelector('ins, del') : null;
			const top = first
				? box.scrollTop +
					first.getBoundingClientRect().top -
					box.getBoundingClientRect().top -
					box.clientHeight / 3
				: 0;
			box.scrollTo({ top, behavior: prefersReducedMotion.current ? 'instant' : 'smooth' });
		}, DONE_PAUSE);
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

<!-- A line in the review's marks: what a refine adds or changes as "New"
     words, what it removes struck. -->
{#snippet text(line: MarkedLine)}
	{#if line.mark === 'change'}<WordDiff
			parts={wordDiff(line.before, line.text).after}
			side="after"
		/>{:else if line.mark}<WordDiff
			parts={[{ text: line.text, changed: true }]}
			side={line.mark === 'add' ? 'after' : 'before'}
			struck
		/>{:else}{line.text}{/if}
{/snippet}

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
						class="flex min-w-0 flex-1 items-baseline gap-1.5 text-body font-semibold"
						aria-live="polite"
					>
						{#if done}<Check
								class="size-4 shrink-0 self-center text-success-foreground"
								aria-hidden="true"
							/>{/if}
						<span class="min-w-0 text-pretty">{mode ? status : m.scan_recognizing()}</span>
					</p>
					{#if seconds !== null}<AiClock {seconds} {done} />{/if}
				</div>
				<AiHints {hints} class="mt-1.5" />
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
				{@attach scrollFades(() => [view, lines.length])}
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
					{#if view?.title}
						<p
							class="font-display font-medium text-balance {compact ? 'text-body-lg' : 'text-card'}"
						>
							{@render text(view.title)}
						</p>
					{:else}
						<RecipeSkeleton part="title" />
					{/if}
					{#if view?.description}
						<p class="mt-1.5 text-pretty text-text-muted">{@render text(view.description)}</p>
					{/if}

					<div class="mt-2.5 flex min-h-[22px] flex-wrap gap-1.5">
						{#if view?.chips.length}
							{#each view.chips as chip, n (n)}
								<span
									class="rounded-pill bg-accent px-2.5 py-0.5 text-micro font-semibold text-accent-foreground"
									>{@render text(chip)}</span
								>
							{/each}
						{:else}
							<RecipeSkeleton part="chips" />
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
										{#if group.lines.length}
											<ul class="grid gap-1">
												{#each group.lines as ingredient, n (n)}
													<li class="flex gap-2 text-pretty" data-marked={ingredient.mark}>
														<span
															class="mt-[0.6em] size-1 shrink-0 rounded-pill bg-text-muted"
															aria-hidden="true"
														></span><span>{@render text(ingredient)}</span>
													</li>
												{/each}
											</ul>
										{/if}
									</div>
								{/each}
							</div>
						{:else}
							<RecipeSkeleton part="ingredients" />
						{/if}

						{#if view?.steps.length}
							<ol class="mt-4 grid gap-2">
								{#each view.steps as step, n (n)}
									<li class="grid grid-cols-[3ch_1fr] text-pretty" data-marked={step.mark}>
										<span class="font-semibold text-text-muted tabular-nums">{n + 1}.</span><span
											>{@render text(step)}</span
										>
									</li>
								{/each}
							</ol>
						{:else if !groups.length || part === 'ingredients'}
							<RecipeSkeleton part="steps" />
						{/if}
					</div>
				{/if}
			</div>
		</div>
	{/if}
</div>
