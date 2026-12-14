<script lang="ts">
	import BookOpen from '@lucide/svelte/icons/book-open';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import CalendarDays from '@lucide/svelte/icons/calendar-days';
	import ClipboardPenLine from '@lucide/svelte/icons/clipboard-pen-line';
	import NotebookPen from '@lucide/svelte/icons/notebook-pen';
	import ShoppingBasket from '@lucide/svelte/icons/shopping-basket';
	import { flushSync } from 'svelte';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import BrandTab from '#lib/components/brand/BrandTab.svelte';
	import { openImport } from '#lib/import.svelte.js';
	import { listImport, startList } from '#lib/shopping/new-list.svelte.js';
	import { invitations, invitationsLabel } from '#lib/shopping/invitations.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { navPlace, shell } from '#lib/shell.svelte.js';
	import ActionTicket from './ActionTicket.svelte';
	import UserMenu from './UserMenu.svelte';

	// The same places the phone's bottom nav marks, so both read alike.
	const place = $derived(navPlace(page.route.id, page.error !== null));
	// Where the phone hides its bar - the detail page, the editors - the
	// segments go too: those pages bring their own actions, and the bar
	// cannot hold both.
	const showNav = $derived(place !== null);
	// The lists place's two sides each get a segment here, one click to
	// either; the phone's one slot opens the side last used instead.
	const side = $derived(
		place !== 'lists' ? null : page.route.id?.startsWith('/plans') ? 'week' : 'lists'
	);
	// The lists and the week are named by their own segment already.
	const breadcrumb = $derived(
		page.route.id === '/lists' || page.route.id === '/plans' ? undefined : shell.breadcrumb
	);
	// The actions make something new where the segments say you are: a
	// recipe, or on the lists a list - as the phone's "+" does. The week
	// brings its own ("Eintragen") through `shell.actions`.
	const lists = $derived(place === 'lists');
	const importLabel = $derived(lists ? m.list_import_title() : m.overview_import());
	const newLabel = $derived(lists ? m.lists_new() : m.overview_new_recipe());

	const segment =
		'inline-flex h-8 items-center gap-2 rounded-pill px-4 text-body-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
	const segmentState = (current: boolean) =>
		current ? 'bg-accent text-accent-foreground' : 'text-text-muted hover:text-text';
	const sides = $derived([
		{
			side: 'lists',
			href: resolve('/lists'),
			icon: ShoppingBasket,
			label: m.place_lists(),
			waiting: invitations.lists
		},
		{
			side: 'week',
			href: resolve('/plans'),
			icon: CalendarDays,
			label: m.place_week(),
			waiting: invitations.plans
		}
	]);
	// Cut out of whatever ground the segment has, so it never touches the strokes.
	const badge = (current: boolean) =>
		`absolute -top-0.5 -right-1 size-2 rounded-full bg-primary ring-2 ${current ? 'ring-accent' : 'ring-surface'}`;
	// The ticket folds only as far as it must to fit beside the centered
	// segments: first the import stub drops its label, then "new" does.
	// Measured rather than set at a width, so it holds for every language and
	// type size. Each fold's width is kept while a narrower one shows, to know
	// when it fits again.
	let widths = [0, 0];
	// Another label, or a page's own actions, has another width: measured
	// afresh, labeled first.
	$effect(() => {
		void lists;
		void shell.actions;
		shell.fold = 0;
		widths = [0, 0];
	});
	function fitLabel(box: HTMLElement) {
		const row = box.firstElementChild as HTMLElement;
		const fit = () => {
			if (shell.fold < 2) widths[shell.fold] = row.offsetWidth;
			const fits = (width: number) => width > 0 && width <= box.clientWidth;
			// A fold not measured yet is tried, and measured right away: a fold
			// that changes no size (a coupon without a stub) brings no callback.
			const next = fits(widths[0]) ? 0 : fits(widths[1]) || !widths[1] ? 1 : 2;
			if (next !== shell.fold) {
				shell.fold = next;
				// Before the frame is painted, so a label never shows cut.
				flushSync();
				fit();
			}
		};
		const observer = new ResizeObserver(fit);
		observer.observe(box);
		observer.observe(row);
		return () => observer.disconnect();
	}
</script>

<!-- Where the segments are, they sit in the exact middle at every width: a
     flex row centered them between a narrow tab and the wide buttons, off
     center by 93px. The sides are equal however wide their contents, which
     is what the actions measure themselves against. Named for the page
     transition (app.css), so it holds still while the page under it
     changes. -->
<header
	class="mx-auto hidden h-16 max-w-[1280px] items-center justify-between gap-4 px-8 [view-transition-name:top-bar] {showNav
		? 'md:grid md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'
		: 'md:flex'}"
>
	<div class="flex min-w-0 items-center gap-4 self-stretch">
		<!-- Below lg the mascot stands alone: with the wordmark the bar left
		     27px between its parts at 800px, and "Recipes" sits right beside it
		     in the segments anyway. -->
		<BrandTab label={m.app_name()} href={resolve('/')} wordmarkClass="max-lg:hidden" />
		{#if breadcrumb}
			<!-- Beside the segments it only fits from lg. -->
			<span class="min-w-0 truncate text-body-sm text-text-muted {showNav ? 'max-lg:hidden' : ''}">
				{#if shell.parent}
					<!-- Narrower than xl the parent alone, as a way back: the page's
					     heading names the rest, and a cut name would only repeat it. -->
					<a
						href={shell.parent.href}
						data-sveltekit-preload-data="tap"
						class="inline-flex max-w-full items-center gap-0.5 rounded-sm align-bottom underline-offset-2 hover:text-text hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
						><ChevronLeft class="size-4 shrink-0 xl:hidden" aria-hidden="true" /><span
							class="truncate">{shell.parent.label}</span
						></a
					><span class="max-xl:hidden"><span class="px-1">·</span>{breadcrumb}</span>
				{:else}{breadcrumb}{/if}
			</span>
		{/if}
	</div>
	{#if showNav}
		<nav
			aria-label={m.nav_main()}
			class="flex shrink-0 gap-0.5 rounded-pill border border-border bg-surface p-1"
		>
			<a
				href={resolve('/')}
				aria-current={place === 'recipes' ? 'page' : undefined}
				class="{segment} {segmentState(place === 'recipes')}"
			>
				<BookOpen class="size-4" aria-hidden="true" />
				{m.nav_recipes()}
			</a>
			<!-- Three doors of one rank. An invitation waits as a dot on the
			     door's icon, a badge rather than a word more, so the labels
			     keep their places. -->
			{#each sides as door (door.side)}
				<a
					href={door.href}
					data-sveltekit-preload-data="tap"
					aria-current={side === door.side ? 'page' : undefined}
					class="{segment} {segmentState(side === door.side)}"
				>
					<span class="relative">
						<door.icon class="size-4" aria-hidden="true" />
						{#if door.waiting > 0}<span aria-hidden="true" class={badge(side === door.side)}
							></span>{/if}
					</span>
					{door.label}
					{#if door.waiting > 0}
						<span class="sr-only">{invitationsLabel(door.waiting)}</span>
					{/if}
				</a>
			{/each}
		</nav>
	{/if}
	<div {@attach fitLabel} class="flex min-w-0 shrink-0 justify-end">
		<div class="flex shrink-0 items-center gap-3" data-actions>
			{#if shell.actions}
				{@render shell.actions()}
			{:else}
				<ActionTicket
					{importLabel}
					onimport={() => (lists ? (listImport.open = true) : openImport())}
					{newLabel}
					newIcon={lists ? ClipboardPenLine : NotebookPen}
					newHref={lists ? undefined : resolve('/recipes/new')}
					onnew={lists ? startList : undefined}
					fold={shell.fold}
				/>
			{/if}
			<UserMenu />
		</div>
	</div>
</header>
