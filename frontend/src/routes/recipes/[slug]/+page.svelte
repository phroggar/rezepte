<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fade } from 'svelte/transition';
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { DropdownMenu } from 'bits-ui';
	import MenuContent from '#lib/components/ui/MenuContent.svelte';
	import MenuItem from '#lib/components/ui/MenuItem.svelte';
	import MenuSeparator from '#lib/components/ui/MenuSeparator.svelte';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ChefHat from '@lucide/svelte/icons/chef-hat';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Globe from '@lucide/svelte/icons/globe';
	import Link from '@lucide/svelte/icons/link';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import Command from '@lucide/svelte/icons/command';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Printer from '@lucide/svelte/icons/printer';
	import Share2 from '@lucide/svelte/icons/share-2';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { toast } from 'svelte-sonner';
	import { getLocalTimeZone, today as todayIn } from '@internationalized/date';
	import { markCommentsSeen } from '#lib/api/comments.js';
	import { getRecipePlanDates, type RecipeDate } from '#lib/api/mealplan.js';
	import { deleteRecipe, getRecipeBySlug } from '#lib/api/recipes.js';
	import RecipePlanDate from '#lib/components/mealplan/RecipePlanDate.svelte';
	import { onNewDay } from '#lib/mealplan/new-day.js';
	import { pickShown } from '#lib/mealplan/recipe-dates.js';
	import type { PublicShare } from '#lib/api/shares.js';
	import Button from '#lib/components/ui/Button.svelte';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import IconButton, { iconCircle } from '#lib/components/ui/IconButton.svelte';
	import ShareButton from '#lib/components/ui/ShareButton.svelte';
	import Lightbox from '#lib/components/ui/Lightbox.svelte';
	import KitchenDiary from '#lib/components/recipe/KitchenDiary.svelte';
	import FavoriteStar from '#lib/components/recipe/FavoriteStar.svelte';
	import RecipeColophon from '#lib/components/recipe/RecipeColophon.svelte';
	import PersonCard from '#lib/components/ui/PersonCard.svelte';
	import PersonPeek from '#lib/components/ui/PersonPeek.svelte';
	import PersonRibbon from '#lib/components/ui/PersonRibbon.svelte';
	import RecipeView from '#lib/components/recipe/RecipeView.svelte';
	import ShareSheet from '#lib/components/recipe/ShareSheet.svelte';
	import TastyButton from '#lib/components/recipe/TastyButton.svelte';
	import TastyPeople from '#lib/components/recipe/TastyPeople.svelte';
	import { session } from '#lib/auth.svelte.js';
	import { clear as clearChecked } from '#lib/recipe/checked.svelte.js';
	import { printOptions } from '#lib/recipe/print-options.svelte.js';
	import { printRecipe, recipeRequest } from '#lib/recipe/print.js';
	import { clearServings, createServings } from '#lib/recipe/servings.svelte.js';
	import { servingsParam } from '#lib/recipe/servings.js';
	import { copyLink, ShareLink } from '#lib/recipe/share.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { leaveTo } from '#lib/history.js';
	import { shell } from '#lib/shell.svelte.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	// `recipe` (and everything derived from it below) can briefly read as
	// `undefined` while this page is torn down mid-navigation - some other
	// reactive update (the window scroll position resetting, `shell.actions`
	// re-rendering in the persistent top bar) can still land in that window.
	// Guarding each one here, once, keeps every reader below safe without
	// sprinkling `?.` through the whole template.
	// Writable: a comment photo added to the recipe reloads only its photos.
	let recipe = $derived(data.recipe);
	// Its own derived, so a reloaded recipe does not renew the share link below.
	const recipeId = $derived(recipe?.id);
	const editHref = $derived(recipe && resolve('/recipes/[slug]/edit', { slug: recipe.slug }));
	const cookHref = $derived(recipe && resolve('/recipes/[slug]/cook', { slug: recipe.slug }));
	const settings = $derived(data.settings);
	// The print shortcut as the platform spells it, beside "Print" in the menu.
	const apple = /Mac|iPhone|iPad/.test(navigator.platform);
	// Unknown settings (they failed to load) offer the PDF, as the pass-on
	// sheet does; without PDFs there is no Print and Ctrl+P is the browser's.
	const pdfAvailable = $derived(settings?.pdf.available !== false);
	// The PDF renders for Print; the menu's trigger is busy meanwhile.
	let printing = $state(false);

	// Print is the PDF with the remembered options at the page's servings
	// (stored, so read back here).
	async function print() {
		if (printing) return;
		printing = true;
		const servings = createServings(recipe.id, recipe.servings).value;
		await printRecipe(recipeRequest(recipe, servings, printOptions));
		printing = false;
	}

	// ⌘P on Apple platforms, Ctrl+P elsewhere, print the PDF too (Ctrl+P on
	// a Mac moves the cursor up in a text field); File > Print cannot be
	// intercepted and prints the page as it is. A layout without Latin
	// letters still has the key in the P position.
	function onkeydown(event: KeyboardEvent) {
		const mod = apple ? event.metaKey : event.ctrlKey;
		if (!pdfAvailable || !mod || event.altKey || event.shiftKey) return;
		if (event.isComposing || event.defaultPrevented) return;
		const latin = /^[a-z]$/i.test(event.key);
		if (latin ? event.key.toLowerCase() !== 'p' : event.code !== 'KeyP') return;
		event.preventDefault();
		void print();
	}

	// The people behind the tasty count. Derived from the loaded recipe, and
	// written over when the reader marks or unmarks it, so their own circle
	// follows the button without reloading the recipe. From `data`, so
	// `reloadPhotos` does not reset it.
	let tastyBy = $derived(data.recipe?.tastyBy ?? []);
	// Whose circle answers a change in the tasty stack: yours, after your own
	// tap, never a list that came with the page. Writable like `tastyBy`, so
	// another recipe starts without one.
	let changed = $derived.by<string | null>(() => (data.recipe, null));
	// Your tap that starts the stack brings "Tasty by" in with your circle
	// (`animate-pop`, after the heart's first beat), not ahead of it, and the
	// tap that empties it fades both.
	const joined = $derived(changed && !prefersReducedMotion.current ? 1 : 0);
	const ownRecipe = $derived(recipe && session.user?.id === recipe.createdBy.id);
	// The byline's person card (PersonPeek).
	let authorOpen = $state(false);

	function onTasty(active: boolean) {
		const me = session.user;
		if (!me) {
			return;
		}
		changed = me.id;
		tastyBy = active
			? [
					...tastyBy,
					{
						id: me.id,
						username: me.username,
						displayName: me.displayName,
						color: me.color,
						avatarId: me.avatarId
					}
				]
			: tastyBy.filter((person) => person.id !== me.id);
	}

	// The caller's own public link, if any. A *writable* $derived: reading it
	// tracks `data.share` (so navigating to another recipe resets it), but
	// the pass-on sheet also reassigns it in place on create, re-time and
	// revoke, which overrides that until `data.share` itself changes again -
	// exactly what lets the tag-row marker and the colophon line below update
	// without a reload.
	let share: PublicShare | null = $derived(data.share);
	let passOnOpen = $state(false);
	// The sheet's tab on opening; unset, it opens on the tab this device used last.
	let passOnTab = $state<'image' | 'link' | 'pdf'>();
	// Public sharing is on and this member may use it. With an existing link
	// the sheet offers it regardless, shown as paused if either has since
	// gone off, with Revoke still available.
	const canCreateShare = $derived(
		Boolean(settings?.publicShares) && Boolean(session.user?.canSharePublicly)
	);

	// The recipe's comments, here rather than in `KitchenDiary` so the
	// tab can count them. Writable deriveds: a new load reseeds both.
	let diaryEntries = $derived(data.comments ?? []);
	// Opening the tab marks what was loaded as seen, once a visit: an entry
	// written since the load stays new. The entries keep their New flags for
	// this visit; only the tab's dot goes.
	let diarySeen = $derived(data.comments === null);

	function openDiary() {
		if (diarySeen) return;
		diarySeen = true;
		const newest = data.comments?.at(-1)?.id;
		if (newest) markCommentsSeen(recipe.id, newest).catch(() => {});
	}

	// A comment mail links to `?tab=comments`: the recipe opens on its
	// diary, which then counts as opened, once per recipe loaded.
	const commentsFirst = $derived(page.url.searchParams.get('tab') === 'comments');
	$effect(() => {
		if (recipe && commentsFirst) untrack(openDiary);
	});
	// ...and scrolled to it: on a phone the diary sits below the cover and the
	// ingredients, so a tapped notification would otherwise land far from the
	// comment it is about. After the router's own scroll to the top.
	afterNavigate(async () => {
		if (!commentsFirst) return;
		await tick();
		document.getElementById('recipe-diary')?.scrollIntoView({ block: 'start' });
	});

	// The recipe's days in the reader's plans, for the facts card's plan row.
	// Loaded beside the recipe (`+page.ts`), never part of it: the recipe's own
	// answer feeds public pages, cook mode and the PDF, which carry no plan
	// data. Writable, for the reloads below.
	let planDates = $derived<RecipeDate[]>(data.planDates);
	let planToday = $derived(data.planToday);
	const planShown = $derived(pickShown(planDates, planToday));

	// Only the latest load lands: an earlier, slower answer would put back
	// the dates from before an "Add to plan".
	let loads = 0;
	async function loadPlanDates(id: string) {
		const day = todayIn(getLocalTimeZone()).toString();
		const load = ++loads;
		try {
			const dates = await getRecipePlanDates(id);
			if (load !== loads || recipe?.id !== id) return;
			planDates = dates;
			planToday = day;
		} catch {
			// Without its dates the page shows no plan row; the recipe is all there.
		}
	}

	// Off in the reader's settings, the page asks for no dates at all, here
	// nor in `+page.ts`; the setting is read once per recipe, so switching it
	// on shows on the next one.
	const showPlanDates = $derived(Boolean(recipeId && untrack(() => session.user?.showPlanDates)));
	// Back on the tab on a new day, or still open past midnight, the dates
	// move on (`onNewDay`, as on the meal plan). Focus and visibility arrive together:
	// one load for both.
	function newDay() {
		const now = todayIn(getLocalTimeZone()).toString();
		if (!showPlanDates || now === planToday || !recipeId) return;
		planToday = now;
		void loadPlanDates(recipeId);
	}
	$effect(() => onNewDay(newDay));

	let deleteOpen = $state(false);
	let lightboxOpen = $state(false);
	let lightboxIndex = $state(0);
	// Drives the mobile header's second state: the bar fills in once it stops
	// sitting on the photo, when the sheet's edge reaches its filled height
	// (`h-16`, 4rem). Measured: the band is px, the sheet's overlap and the
	// bar rem, so 200% text moves the point.
	let scrollY = $state(0);
	let fillAt = $state(Infinity);
	function measureFill() {
		const sheet = document.querySelector('[data-recipe-sheet]');
		if (!sheet) return;
		const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
		fillAt = sheet.getBoundingClientRect().top + window.scrollY - 4 * rem;
	}
	$effect(() => {
		void recipe;
		measureFill();
	});
	const scrolled = $derived(scrollY > fillAt);

	function passOn() {
		passOnTab = undefined;
		passOnOpen = true;
	}

	// The marker and the colophon line are about the public link: they open
	// the sheet on its Link tab.
	function manageShare() {
		passOnTab = 'link';
		passOnOpen = true;
	}

	function openLightbox(index: number) {
		lightboxIndex = index;
		lightboxOpen = true;
	}

	// Both viewports render the same "..." menu; only the mobile one sits on
	// top of the cover image and needs a shadow.
	// The header's cook action: the same 44px circle as the back and menu
	// buttons, filled instead of outlined, so the title next to it keeps the
	// width a labeled pill would take. The labeled button stays in the flow.
	const cookTriggerClass =
		'inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-primary max-md:size-11 text-primary-foreground transition hover-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:scale-[.98]';

	// At 200% text the phone bar's three 44px circles are 88px each and no
	// longer fit beside each other: there they give way, and stay circles.
	// The filled bar's insets stop at 20px for the same reason; over the
	// photo they match the photo's dots, 20px in (`--band-inset` in RecipeView).
	const headerCircle = 'max-md:shrink max-md:h-auto max-md:aspect-square';
	// A small pill's 44px hit: an `::after` 44px tall around its middle.
	const HIT44 =
		'relative after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2';

	const menuTriggerClass = `${iconCircle} bg-surface text-text`;

	// The address "Copy link" and the share button hand out; see
	// `#lib/recipe/share.svelte.ts`. One per recipe: re-created when the page
	// is reused for another slug, released when it goes.
	let shareable: ShareLink | null = null;
	$effect(() => {
		const id = recipeId;
		if (!id) {
			return;
		}
		const link = new ShareLink(id);
		shareable = link;
		return () => link.destroy();
	});

	// Not `refreshAll`: that reloads the comments too, dropping this
	// visit's New marks. The gallery and the cover are all that changed.
	async function reloadPhotos() {
		const id = recipe.id;
		try {
			const fresh = await getRecipeBySlug(recipe.slug);
			if (recipe?.id !== id) return;
			// The reader's own marks come along: a new `recipe` resets the
			// star's and the heart's local state to what it passes.
			const { images, coverImageId, updatedAt, updatedBy, favorite, tasty, tastyCount } = fresh;
			recipe = {
				...recipe,
				images,
				coverImageId,
				updatedAt,
				updatedBy,
				favorite,
				tasty,
				tastyCount
			};
		} catch {
			// The photo is in the recipe; the gallery shows it on the next visit.
		}
	}

	function copyRecipeLink() {
		return copyLink(shareable?.url ?? location.href);
	}

	async function handleDelete() {
		try {
			await deleteRecipe(recipe.id);
			clearChecked(recipe.id);
			clearServings(recipe.id);
			toast.success(m.detail_deleted());
			await leaveTo(resolve('/'));
		} catch {
			toast.error(m.detail_delete_error());
		}
	}

	afterNavigate(() => {
		// The week's `?servings=` is applied once, as the reader's choice
		// (`RecipeView`), then dropped: left in the address, a reload, or the
		// recipe loaded again after a photo, would undo a change made since.
		if (page.url.searchParams.has('servings')) {
			const url = new URL(page.url.href);
			url.searchParams.delete('servings');
			replaceState(url, page.state);
		}
	});

	// Contributed to the desktop top bar via the `shell` store (see
	// `#lib/shell.svelte.ts`) instead of a prop, since `+layout.svelte` owns
	// `AppShell`/`TopBar` and doesn't know about this page's actions.
	//
	// `recipe` briefly reads as `undefined` while this page is being torn
	// down mid-navigation (a scroll event or another reactive update can
	// still land in that window), so this bails instead of throwing into
	// `data.recipe`.
	$effect(() => {
		if (!recipe) {
			return;
		}
		shell.breadcrumb = recipe.title;
		shell.actions = topBarActions;
		return () => {
			shell.breadcrumb = undefined;
			shell.actions = undefined;
		};
	});
</script>

<svelte:head>
	<title>{recipe ? `${recipe.title} · ${m.app_name()}` : m.app_name()}</title>
</svelte:head>

<!-- Edit and delete show only to those the server lets do them; see `Recipe.canEdit`. -->
{#snippet menuIcon()}
	{#if printing}
		<LoaderCircle class="size-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
	{:else}
		<Ellipsis class="size-5" aria-hidden="true" />
	{/if}
{/snippet}

{#snippet menuItems()}
	{#if recipe?.canEdit}
		<MenuItem onSelect={() => goto(editHref)}>
			<Pencil class="size-4" aria-hidden="true" />
			{m.detail_edit()}
		</MenuItem>
	{/if}
	<MenuItem onSelect={copyRecipeLink}>
		<Link class="size-4" aria-hidden="true" />
		{m.detail_copy_link()}
	</MenuItem>
	<MenuItem onSelect={passOn}>
		<Share2 class="size-4" aria-hidden="true" />
		{m.share_pass_on()}
	</MenuItem>
	{#if pdfAvailable}
		<!-- Straight to printing the PDF with the remembered options, as Ctrl+P. -->
		<MenuItem onSelect={print} aria-keyshortcuts={apple ? 'Meta+P' : 'Control+P'}>
			<Printer class="size-4" aria-hidden="true" />
			{m.detail_print()}
			<kbd
				aria-hidden="true"
				class="ml-auto hidden items-center gap-px text-micro font-semibold tracking-wide text-text-muted md:inline-flex"
				>{#if apple}<Command
						class="size-2.5"
						strokeWidth={2.5}
						aria-hidden="true"
					/>P{:else}{m.detail_print_shortcut()}{/if}</kbd
			>
		</MenuItem>
	{/if}
	{#if recipe?.canDelete}
		<!-- The one destructive item sits apart from the rest. -->
		<MenuSeparator />
		<MenuItem onSelect={() => (deleteOpen = true)} variant="destructive">
			<Trash2 class="size-4" aria-hidden="true" />
			{m.common_delete()}
		</MenuItem>
	{/if}
{/snippet}

{#snippet topBarActions()}
	{#if recipe?.canEdit}
		<Button variant="secondary" href={editHref}>
			<Pencil class="size-4" aria-hidden="true" />
			{m.detail_edit()}
		</Button>
	{/if}
	<Button variant="secondary" onclick={passOn}>
		<Share2 class="size-4" aria-hidden="true" />
		{m.share_pass_on()}
	</Button>
	<Button variant="primary" href={cookHref}>
		<ChefHat class="size-4" aria-hidden="true" />
		{m.detail_cook_mode()}
	</Button>
	<DropdownMenu.Root>
		<DropdownMenu.Trigger
			aria-label={m.detail_menu()}
			aria-busy={printing}
			class={menuTriggerClass}
		>
			{@render menuIcon()}
		</DropdownMenu.Trigger>
		<MenuContent sideOffset={8} align="end" class="w-52">
			{@render menuItems()}
		</MenuContent>
	</DropdownMenu.Root>
{/snippet}

<svelte:window bind:scrollY {onkeydown} onresize={measureFill} />

{#if recipe}
	<!--
	Mobile header. It holds the controls that used to float on the cover: they
	stay put while the image scrolls away, and the bar then fades in its own
	background, the title and the cook-mode button. Over the cover the circles
	align with the image, not with the screen: the cover card's own 12px
	padding would otherwise leave them sitting on its frame on the left and
	right while clearing the image at the top. Filled in, the bar aligns with
	the page padding like every other row. Sharing steps aside in that
	state - "Link kopieren" is in the menu too - so the row never carries four
	controls at once. Over the image the bar itself must not swallow taps meant
	for the gallery, hence `pointer-events-none` on the empty middle. The
	hairline is there in both states and only changes color: a border that
	comes and goes animates its width in `currentColor`, a dark line that
	outlasts the background. It covers the top (`data-covers-top`) at its
	filled height of 4rem, also before it fills: a step's photo sheet keeps
	the step's light below it, and the sheet's reveal scroll may fill it.
	Named (`recipe-bar`), so a page change fades it in and out with the page
	above the gliding photo, rather than under it until the photo lands.
-->
	<div
		data-covers-top="4"
		class="fixed inset-x-0 top-0 z-40 flex gap-3 border-b transition-all [view-transition-name:recipe-bar] md:hidden {scrolled
			? 'h-16 items-center border-border bg-background/80 px-[min(1.25rem,20px)] backdrop-blur'
			: 'pointer-events-none h-28 items-start border-transparent px-5 pt-5'}"
	>
		<!-- Opened from the overview, the back button steps back to it, so it
		     comes back with its search, filters and place in the list; a fresh
		     `/` would start over at the top. Entered directly, `/` replaces the
		     recipe. -->
		<IconButton
			label={m.detail_back()}
			onclick={() => leaveTo(resolve('/'))}
			class="pointer-events-auto {headerCircle} {scrolled ? '' : 'shadow-card'}"
		>
			<ArrowLeft class="size-5" aria-hidden="true" />
		</IconButton>
		<p
			aria-hidden={!scrolled}
			class="flex-1 truncate font-display text-body font-medium transition-opacity {scrolled
				? 'opacity-100'
				: 'opacity-0'}"
		>
			{recipe?.title}
		</p>
		{#if scrolled}
			<a
				href={cookHref}
				aria-label={m.detail_cook_mode()}
				class="{cookTriggerClass} {headerCircle}"
			>
				<ChefHat class="size-5" aria-hidden="true" />
			</a>
		{:else}
			<ShareButton
				label={m.detail_share()}
				onclick={passOn}
				class="pointer-events-auto shadow-card {headerCircle}"
			/>
		{/if}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger
				aria-label={m.detail_menu()}
				aria-busy={printing}
				class="{menuTriggerClass} {headerCircle} pointer-events-auto {scrolled
					? ''
					: 'shadow-card'}"
			>
				{@render menuIcon()}
			</DropdownMenu.Trigger>
			<!--
			`sideOffset` is measured from the 44px trigger, but once the bar
			has filled in, the menu has to clear the whole 64px bar: 18 puts
			it 8px below the bar's edge instead of 2px inside it; `MenuContent`'s
			`z-50` keeps it above the `z-40` bar and its backdrop blur.
			-->
			<MenuContent sideOffset={scrolled ? 18 : 8} align="end" class="w-52">
				{@render menuItems()}
			</MenuContent>
		</DropdownMenu.Root>
	</div>

	<!-- Without the entries (their load failed) the steps keep a plain heading. -->
	{#snippet diary()}
		<!-- RecipeView keys the tabs, and so this, on the recipe. -->
		<KitchenDiary
			recipeId={recipe.id}
			bind:entries={diaryEntries}
			title={recipe.title}
			canEdit={recipe.canEdit}
			onrecipephoto={reloadPhotos}
		/>
	{/snippet}
	{#snippet planRow()}
		<RecipePlanDate dates={planDates} today={planToday} shown={planShown} />
	{/snippet}
	<article class="pt-6 md:pt-10">
		<RecipeView
			{recipe}
			addable
			sheet
			servingsAsked={servingsParam(page.url.searchParams.get('servings'))}
			onopenimage={openLightbox}
			diaryCount={diaryEntries.length}
			diaryNew={!diarySeen && diaryEntries.some((e) => e.new)}
			diary={data.comments ? diary : undefined}
			ondiaryopen={openDiary}
			diaryFirst={commentsFirst}
			plan={planShown ? planRow : undefined}
			onplanned={() => showPlanDates && loadPlanDates(recipe.id)}
		>
			{#snippet byline()}
				<!-- Star and heart sit under the title, outside any link, and this
				     is where a phone sets both: its cards leave the photo to the
				     photo. The heart's count and the people it counts read as one
				     line, like a dedication under a cookbook's title. -->
				<FavoriteStar id={recipe.id} active={recipe.favorite} />
				{#if !ownRecipe || recipe.tastyCount > 0}
					<TastyButton
						id={recipe.id}
						active={recipe.tasty}
						count={recipe.tastyCount}
						readonly={ownRecipe}
						onchange={onTasty}
					/>
				{/if}
				{#if tastyBy.length > 0}
					<div
						class="ml-1 flex items-center gap-2 text-caption text-text-muted"
						in:fade={{ delay: 240 * joined, duration: 200 * joined }}
						out:fade={{ duration: 120 * joined }}
					>
						<span>{m.recipe_tasty_by()}</span>
						<TastyPeople people={tastyBy} {changed} />
					</div>
				{/if}
			{/snippet}
			{#snippet kicker()}
				<!-- The viewer's own public link, at a glance: in the tag row rather
				     than beside the title, so it wraps with the tags instead of
				     pushing the title into the photo. Outlined, so it never reads as
				     one more tag; the colophon below carries the details. -->
				{#if share}
					<!-- eslint-disable-next-line design/raw-button-look -- a share-state chip that sits in the tag row at tag size, with its own status border -->
					<button
						type="button"
						onclick={manageShare}
						class="{HIT44} inline-flex items-center gap-1.5 rounded-pill border px-3 py-0.5 text-caption font-semibold transition hover:bg-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary {share.status ===
						'active'
							? 'border-primary text-primary'
							: 'border-border text-text-muted'}"
					>
						<Globe class="size-3.5" aria-hidden="true" />
						{m.public_share_marker()}
					</button>
				{/if}
			{/snippet}
			{#snippet belowSource()}
				<!-- The author ribbon, the title block's last word as on the public page:
				     whose recipe this is, in their color. It opens their card. -->
				<div class="mt-4.5 flex pl-1">
					<PersonPeek
						bind:open={authorOpen}
						lifted
						label={m.recipe_by({ name: recipe.createdBy.displayName })}
						class="max-w-full min-w-0 rounded-pill focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
						panelClass="w-80 max-w-[calc(100vw-24px)] text-caption"
					>
						{#snippet trigger()}
							<PersonRibbon
								person={recipe.createdBy}
								text={(name) => m.recipe_by({ name })}
								class="hover-tint"
							/>
						{/snippet}
						{#snippet card(sheet)}
							<PersonCard
								person={recipe.createdBy}
								asTitle={sheet}
								compact={!sheet}
								colored
								onnavigate={() => (authorOpen = false)}
							/>
						{/snippet}
					</PersonPeek>
				</div>
			{/snippet}
			{#snippet belowMeta()}
				<!-- On phones the primary action lives in the flow, right under the
			     servings it scales; the desktop top bar carries it there. -->
				<Button
					variant="primary"
					size="lg"
					href={cookHref}
					class="mt-6 w-full shadow-cta md:hidden"
				>
					<ChefHat class="size-5" aria-hidden="true" />
					{m.detail_cook_mode_start()}
				</Button>
			{/snippet}
			{#snippet footer()}
				<RecipeColophon {recipe} {share} onmanageshare={manageShare} />
			{/snippet}
		</RecipeView>
	</article>

	<ConfirmDialog
		bind:open={deleteOpen}
		title={m.detail_delete_confirm_title()}
		text={m.detail_delete_confirm_text({ title: recipe.title })}
		confirmLabel={m.common_delete()}
		destructive
		onconfirm={handleDelete}
	/>

	<ShareSheet
		bind:open={passOnOpen}
		{recipe}
		attribution={settings?.publicShareAttribution ?? true}
		{settings}
		linkUrl={() => shareable?.url ?? location.href}
		bind:share
		{canCreateShare}
		sharingOff={settings?.publicShares === false}
		defaultDays={settings?.publicShareDefaultDays ?? null}
		maxDays={settings?.publicShareMaxDays ?? null}
		initialTab={passOnTab}
	/>

	<Lightbox
		bind:open={lightboxOpen}
		bind:index={lightboxIndex}
		recipeId={recipe.id}
		title={recipe.title}
		images={recipe.images}
	/>
{/if}
