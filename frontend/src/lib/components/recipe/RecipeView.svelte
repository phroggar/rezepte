<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { ResolvedPathname } from '$app/types';
	import ImagePlus from '@lucide/svelte/icons/image-plus';
	import Button from '#lib/components/ui/Button.svelte';
	import { Tabs } from 'bits-ui';
	import {
		imageUrl,
		type ImageVariant,
		type RecipeContent,
		type StepPhoto
	} from '#lib/api/recipes.js';
	import TagChip from '#lib/components/ui/TagChip.svelte';
	import ImageGallery from './ImageGallery.svelte';
	import IngredientList from './IngredientList.svelte';
	import RecipeFacts from './RecipeFacts.svelte';
	import TextCover from './TextCover.svelte';
	import EmptyList from './EmptyList.svelte';
	import SourceCredit from './SourceCredit.svelte';
	import ServingsFact from './ServingsFact.svelte';
	import StepList from './StepList.svelte';
	import StepPhotoPreview from './StepPhotoPreview.svelte';
	import { fullList } from '#lib/recipe/ingredient-text.js';
	import { hasIngredients } from '#lib/recipe/fill.js';
	import { createServings } from '#lib/recipe/servings.svelte.js';
	import { copyText } from '#lib/clipboard.js';
	import CopyIcon from '#lib/components/icons/CopyIcon.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		recipe,
		imageSrc,
		tagHref,
		onopenimage,
		byline,
		titleEnd,
		editHref,
		kicker,
		belowMeta,
		belowSource,
		plan,
		onplanned,
		footer,
		diary,
		diaryCount = 0,
		diaryNew = false,
		ondiaryopen,
		diaryFirst = false,
		addable = false,
		sheet = false,
		servingsAsked = null
	}: {
		/** The servings a link asked for (`?servings=` from the week), else the remembered ones. */
		servingsAsked?: number | null;
		recipe: RecipeContent;
		/** Offers "add to shopping list"; only the signed-in recipe page sets it. */
		addable?: boolean;
		/** Phones: the photo runs full-bleed and stays put while the page slides
		 * over it as a sheet. It cancels the caller's 20px gutter and 24px top
		 * padding, so only a page with exactly those sets it (the recipe page;
		 * the share page has its own header above). */
		sheet?: boolean;
		/** Forwarded to `ImageGallery`; defaults there to the signed-in `imageUrl` route. */
		imageSrc?: (imageId: string, variant: ImageVariant) => string;
		/** A tag's destination. Omitted renders plain, non-interactive chips. */
		tagHref?: (tag: string) => string;
		/** Called with the index of the picture the caller tapped/clicked, for a lightbox it owns. */
		onopenimage: (index: number) => void;
		/** The line under the title, before the description - the detail
		 * page's byline: the author, then Lecker (`RecipeByline`). */
		byline?: Snippet;
		/** Floated at the end of the title's first line, one title line tall,
		 * from md - the detail page's favorite star. */
		titleEnd?: Snippet;
		/** The editor, set only for a viewer who may edit: it opens the ways
		 * to fill a sparse recipe ("Add a photo", "Add ingredients", "Add steps"). */
		editHref?: ResolvedPathname;
		/** Rendered at the end of the tag row above the title, which it opens
		 * even for a recipe without tags - the detail page's public-link
		 * marker lives here: a status of the recipe as a whole, which wraps
		 * with the tags instead of crowding the title. */
		kicker?: Snippet;
		/** The plan row in the facts card; only the signed-in recipe page sets it. */
		plan?: Snippet;
		/** Called once "Add to plan" has put the recipe on a plan. */
		onplanned?: () => void;
		/** Rendered after the facts card, mobile-only in practice - the detail
		 * page's sticky "start cooking" call to action lives here: it needs the
		 * slug-based cook route, which is not part of `RecipeContent`. */
		belowMeta?: Snippet;
		/** Rendered after the source line, closing the title block - the
		 * public page's "Shared by" ribbon (`PersonRibbon`) lives here. */
		belowSource?: Snippet;
		/** Rendered after the ingredients/steps - the detail page puts `RecipeColophon` here. */
		footer?: Snippet;
		/** The second tab of the steps column - the detail page puts the
		 * comments here. Without it the column keeps its plain heading:
		 * the public share page and the share image never pass it, the comments
		 * stay among the members. */
		diary?: Snippet;
		/** The diary's entries, counted on its tab. */
		diaryCount?: number;
		/** Some entry is new for the reader: a dot on the diary tab. */
		diaryNew?: boolean;
		/** Called whenever the diary tab is chosen. */
		ondiaryopen?: () => void;
		/** Open on the diary instead of the steps; `ondiaryopen` is the caller's to call. */
		diaryFirst?: boolean;
	} = $props();

	const tabClass =
		'relative -mb-px inline-flex items-baseline after:absolute after:inset-x-0 after:-top-2.5 after:bottom-0 gap-[7px] border-b-2 border-transparent pb-2.5 font-display text-card font-medium whitespace-nowrap text-text-muted transition-colors hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary data-[state=active]:border-text data-[state=active]:text-text md:text-heading';

	// One store per recipe: `$derived` re-creates it when `recipe` changes (a
	// caller reusing this component for another recipe), reading that
	// recipe's stored choice. Mutations go through `servings.set()`, not this
	// binding.
	const servings = $derived(createServings(recipe.id, recipe.servings, servingsAsked));
	const photographed = $derived(recipe.images.length > 0);
	// No ingredients: no servings to scale, nothing to copy or shop.
	const stocked = $derived(hasIngredients(recipe.ingredientGroups));
	const timed = $derived(recipe.prepMinutes !== null || recipe.cookMinutes !== null);
	let copyIcon = $state<CopyIcon>();

	// From lg a long description folds to four lines, or the head beside the
	// photo outgrows the photo's 2:3 cap and leaves air under it. The toggle
	// shows only when the text has more lines than that; each recipe opens folded.
	const descriptionId = $props.id();
	let expanded = $derived.by(() => (void recipe.id, false));
	let foldable = $state(false);
	function measureFold(el: HTMLElement) {
		// A clamped box keeps its height whatever the text does, so the observer
		// misses another recipe's text (read here, so it measures afresh) and the
		// web font swapping in (`fonts.ready`).
		void recipe.description;
		const measure = () => {
			foldable = el.scrollHeight > 4 * parseFloat(getComputedStyle(el).lineHeight) + 1;
		};
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		void document.fonts.ready.then(measure);
		return () => observer.disconnect();
	}

	// The photo a step's phrase opened, into the caller's lightbox from there.
	let photo = $state<{ photo: StepPhoto; anchor: HTMLElement; step: number } | null>(null);
	let photoOpen = $state(false);
</script>

<!-- Below lg the cover is a band on top: the photo, or without one the drawn cover.
     The sheet: features/cooking.mdx. `--band-inset`/`--band-lip` place the dots. -->
<div
	data-recipe-band
	class="mb-6 h-[260px] overflow-hidden rounded-3xl shadow-cover lg:hidden {sheet
		? 'max-md:sticky max-md:top-0 max-md:-mx-5 max-md:-mt-6 max-md:mb-0 max-md:h-[min(344px,60svh)] max-md:rounded-none max-md:shadow-none max-md:[--band-inset:--spacing(5)] max-md:[--band-lip:--spacing(6)] max-md:[&_img]:sheet-depth'
		: ''}"
>
	{#if photographed}
		<ImageGallery
			recipeId={recipe.id}
			title={recipe.title}
			images={recipe.images}
			coverId={recipe.coverImageId}
			layout="mobile"
			onopen={onopenimage}
			src={imageSrc}
		/>
	{:else}
		<div class="relative size-full rounded-[inherit]">
			<!-- On phones the drawing clears the top bar's buttons. -->
			<TextCover
				id={recipe.id}
				title={recipe.title}
				tags={recipe.tags}
				art="h-32 w-56 md:h-36"
				class="size-full rounded-[inherit] pt-8 pb-(--band-lip,0px) md:pt-0 {sheet
					? 'max-md:sheet-depth'
					: ''}"
			/>
			{@render addPhoto('bottom-[calc(var(--band-lip,0px)+--spacing(4))]')}
		</div>
	{/if}
</div>

{#snippet addPhoto(bottom: string)}
	{#if editHref}
		<Button
			variant="secondary"
			size="sm"
			href={`${editHref}#editor-section-images`}
			class="absolute right-4 print:hidden {bottom}"
		>
			<ImagePlus class="size-4" aria-hidden="true" />
			{m.recipe_photo_add()}
		</Button>
	{/if}
{/snippet}

<!-- One grid, so photo and ingredients, card and method share their edges
     (features/cooking.mdx). The head comes first in the source so the title
     is read first. Below 840px the one column is `minmax(0,1fr)`: an implicit
     track grew to the tabs' width at 200% text. -->
<div
	data-recipe-sheet={sheet || undefined}
	class="{sheet
		? 'max-md:relative max-md:z-10 max-md:-mx-5 max-md:-mt-6 max-md:rounded-t-3xl max-md:bg-background max-md:px-5 max-md:pt-6'
		: ''} grid grid-cols-[minmax(0,1fr)] gap-8 min-[840px]:grid-cols-[minmax(300px,400px)_minmax(420px,1fr)] min-[840px]:gap-x-10 min-[840px]:gap-y-12 lg:grid-cols-[340px_minmax(0,1fr)] xl:grid-cols-[400px_minmax(0,1fr)]"
>
	<div
		data-head-column
		class="flex flex-col min-[840px]:col-span-2 lg:col-span-1 lg:col-start-2 lg:row-start-1"
	>
		{#if recipe.tags.length > 0 || kicker}
			<div class="flex flex-wrap items-center gap-2">
				{#each recipe.tags as tag (tag)}
					{#if tagHref}
						<!-- `tagHref` is a caller-built address, not a route id this
						     component could resolve() itself. -->
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
						<a href={tagHref(tag)}><TagChip label={tag} /></a>
					{:else}
						<TagChip label={tag} />
					{/if}
				{/each}
				{@render kicker?.()}
			</div>
		{/if}
		<!-- The title has the column to itself. A long compound that still
		     does not fit a 320px phone breaks, as in cook mode, rather than
		     push the page sideways. `titleEnd` floats at the first line's end:
		     only the lines beside it give way. -->
		<div class="mt-3 flow-root md:mt-4">
			{#if titleEnd}
				<!-- One title line tall, so it centers on the first line at every size. -->
				<div
					data-title-end
					class="float-right ml-4 flex h-lh items-center font-display max-md:hidden md:text-display-xl lg:text-display-lg xl:text-display-xl [&>*]:translate-y-[0.04em]"
				>
					{@render titleEnd()}
				</div>
			{/if}
			<h1
				class="font-display text-display-md font-medium wrap-break-word hyphens-auto [hyphenate-limit-chars:12_4_4] md:text-display-xl lg:text-display-lg xl:text-display-xl"
			>
				{recipe.title}
			</h1>
		</div>
		{#if byline}
			<div class="mt-4 flex flex-wrap items-center gap-x-2 gap-y-2">
				{@render byline()}
			</div>
		{/if}
		{#if recipe.description}
			<!-- Folding is visual only: the whole text stays for screen readers. -->
			<p
				id={descriptionId}
				{@attach measureFold}
				class="mt-3 text-body-lg text-text-muted {expanded ? '' : 'lg:line-clamp-4'}"
			>
				{recipe.description}
			</p>
			{#if foldable}
				<Button
					variant="text"
					size="sm"
					aria-expanded={expanded}
					aria-controls={descriptionId}
					onclick={() => (expanded = !expanded)}
					class="mt-1 mb-1.5 self-start max-lg:hidden"
				>
					{expanded ? m.recipe_description_less() : m.recipe_description_more()}
				</Button>
			{/if}
		{/if}
		<div class="mt-2 empty:hidden">
			<SourceCredit name={recipe.sourceName} url={recipe.sourceUrl} />
		</div>
		{@render belowSource?.()}
		{#snippet stepper()}
			<ServingsFact {servings} />
		{/snippet}
		<!-- At the head's foot, so a short head still ends level with the cover.
		     The servings alone hug their content; nothing to show, no card. -->
		{#if stocked || timed || plan}
			<div
				class="pt-5 lg:mt-auto lg:pt-6 {stocked && !timed && !plan ? 'self-start' : '@container'}"
			>
				<RecipeFacts
					prepMinutes={recipe.prepMinutes}
					cookMinutes={recipe.cookMinutes}
					{plan}
					servings={stocked ? stepper : undefined}
				/>
			</div>
		{/if}
		{@render belowMeta?.()}
	</div>
	{#if photographed}
		<!-- The gap under the photo beside a very long head is the 2:3 cap working. -->
		<div
			data-recipe-cover
			class="@container hidden lg:col-start-1 lg:row-start-1 lg:flex lg:flex-col"
		>
			<ImageGallery
				recipeId={recipe.id}
				title={recipe.title}
				images={recipe.images}
				coverId={recipe.coverImageId}
				layout="desktop"
				onopen={onopenimage}
				src={imageSrc}
			/>
		</div>
	{:else}
		<div
			data-recipe-cover
			class="relative hidden self-start lg:col-start-1 lg:row-start-1 lg:block"
		>
			<TextCover
				id={recipe.id}
				title={recipe.title}
				tags={recipe.tags}
				art="h-[44%] w-[64%]"
				class="aspect-4/3 w-full overflow-hidden rounded-3xl shadow-cover"
			/>
			{@render addPhoto('bottom-4')}
		</div>
	{/if}
	<!-- Paper leaves out an empty list, its heading with it. -->
	<section class="min-[840px]:col-start-1 min-[840px]:row-start-2 {stocked ? '' : 'print:hidden'}">
		{#if !stocked}
			<!-- Level with the method column's heading: from 840px its tabs
			     row's paddings and borders, so both empty cards start on one line. -->
			<div
				class="mb-4 {diary
					? 'min-[840px]:mb-5.5 min-[840px]:border-b min-[840px]:border-transparent'
					: 'min-[840px]:mb-5'}"
			>
				<h2
					class="font-display text-heading font-medium {diary
						? 'min-[840px]:-mb-px min-[840px]:border-b-2 min-[840px]:border-transparent min-[840px]:pb-2.5'
						: ''}"
				>
					{m.recipe_ingredients()}
				</h2>
			</div>
			<EmptyList
				motif="basket"
				title={m.recipe_empty_ingredients_title()}
				hint={m.recipe_empty_ingredients_hint()}
				reader={m.recipe_empty_ingredients_reader()}
				action={m.recipe_empty_ingredients_add()}
				href={editHref && `${editHref}#editor-section-ingredients`}
			/>
		{:else}
			<!-- A contents-sheet leader ties the copy action to the heading of the list it copies. -->
			<div class="mb-4 flex items-baseline gap-3">
				<h2 class="font-display text-heading font-medium">{m.recipe_ingredients()}</h2>
				<span class="dotted-rule flex-1" aria-hidden="true"></span>
				<Button
					variant="text"
					size="lg"
					label={m.ingredients_copy_all()}
					onclick={async () => {
						if (
							await copyText(
								fullList(recipe.ingredientGroups, servings.base, servings.value),
								m.ingredients_copied()
							)
						) {
							copyIcon?.play();
						}
					}}
				>
					<CopyIcon bind:this={copyIcon} class="size-[15px]" />
					{m.ingredients_copy()}
				</Button>
			</div>
			<IngredientList
				recipeId={recipe.id}
				groups={recipe.ingredientGroups}
				servings={servings.value}
				baseServings={servings.base}
				copyable
				{addable}
				columns
				title={recipe.title}
				cover={recipe.images.find((i) => i.id === recipe.coverImageId) ?? null}
				{onplanned}
			/>
		{/if}
	</section>
	<section
		class="min-[840px]:col-start-2 min-[840px]:row-start-2 {recipe.steps.length
			? ''
			: 'print:hidden'}"
	>
		{#snippet steps()}
			{#if recipe.steps.length === 0}
				<EmptyList
					motif="note"
					title={m.recipe_empty_steps_title()}
					hint={m.recipe_empty_steps_hint()}
					reader={m.recipe_empty_steps_reader()}
					action={m.recipe_empty_steps_add()}
					href={editHref && `${editHref}#editor-section-steps`}
				/>
			{:else}
				<StepList
					steps={recipe.steps}
					groups={recipe.ingredientGroups}
					servings={servings.value}
					baseServings={servings.base}
					onphoto={(next, anchor, step) => {
						photo = { photo: next, anchor, step };
						photoOpen = true;
					}}
				/>
			{/if}
		{/snippet}
		{#if diary}
			<!-- The comments wait behind the method's heading, out of the reading
			     flow. Both panels stay mounted, so a half-written comment survives
			     a look at the steps; each recipe opens on its steps, or on the
			     diary when the caller asks. -->
			<!-- The tabs stand in for the method's heading, and wrap onto a second
			     line when 200% text leaves no room for both side by side. `?tab=comments` scrolls
			     to them (`recipe-diary`), clear of the phone's fixed 64px header. -->
			<h2 class="sr-only">{m.recipe_steps()}</h2>
			{#key recipe.id}
				<Tabs.Root
					value={diaryFirst ? 'diary' : 'steps'}
					onValueChange={(value) => value === 'diary' && ondiaryopen?.()}
				>
					<Tabs.List
						id="recipe-diary"
						class="mb-5.5 flex scroll-mt-20 flex-wrap items-end gap-x-5 gap-y-2 border-b border-border md:scroll-mt-8 md:gap-7.5"
					>
						<Tabs.Trigger value="steps" class={tabClass}>{m.recipe_steps()}</Tabs.Trigger>
						<Tabs.Trigger value="diary" class={tabClass}>
							{m.diary_title()}
							{#if diaryCount > 0}
								<span aria-hidden="true" class="text-card-sm font-normal text-primary italic"
									>{diaryCount}</span
								>
							{/if}
							<span class="sr-only"
								>{diaryCount === 0
									? m.diary_count_none()
									: diaryCount === 1
										? m.diary_count_one()
										: m.diary_count({ count: diaryCount })}</span
							>
							{#if diaryNew}
								<span class="size-2 rounded-full bg-primary" aria-hidden="true"></span>
								<span class="sr-only">{m.diary_new()}</span>
							{/if}
						</Tabs.Trigger>
					</Tabs.List>
					<!-- Paper gets the method, whichever tab is open. -->
					<Tabs.Content value="steps" class="print:block">{@render steps()}</Tabs.Content>
					<Tabs.Content value="diary" class="print:hidden">{@render diary()}</Tabs.Content>
				</Tabs.Root>
			{/key}
		{:else}
			<h2 class="mb-5 font-display text-heading font-medium">{m.recipe_steps()}</h2>
			{@render steps()}
		{/if}
	</section>
</div>

{#if footer}
	<!-- The sheet goes on under the footer, or the photo shows through below it;
	     `flow-root` keeps the footer's top margin inside that ground. -->
	<div
		class={sheet
			? 'max-md:relative max-md:z-10 max-md:-mx-5 max-md:flow-root max-md:bg-background max-md:px-5'
			: ''}
	>
		{@render footer()}
	</div>
{/if}

<StepPhotoPreview
	bind:open={photoOpen}
	photo={photo?.photo ?? null}
	anchor={photo?.anchor ?? null}
	images={recipe.images}
	src={imageSrc ?? ((id, variant) => imageUrl(recipe.id, id, variant))}
	stepNumber={photo?.step ?? 1}
	onenlarge={onopenimage}
/>
