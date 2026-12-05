<script lang="ts">
	import BookOpen from '@lucide/svelte/icons/book-open';
	import CircleUserRound from '@lucide/svelte/icons/circle-user-round';
	import ClipboardList from '@lucide/svelte/icons/clipboard-list';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import { flushSync } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { afterNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { invitations } from '#lib/shopping/invitations.svelte.js';
	import { palette } from '#lib/palette.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { bottomNav, placeHref, shell, type NavPlace } from '#lib/shell.svelte.js';
	import { docked } from './nav-scroll';
	import NewSheet from './NewSheet.svelte';
	import YouSheet from './YouSheet.svelte';

	let { place }: { place: NavPlace } = $props();

	let youOpen = $state(false);
	let newOpen = $state(false);
	// Set while a page arrives, so a page restored below the fold starts
	// docked instead of sliding down from the floating spot.
	let barEl = $state<HTMLElement>();
	bottomNav.docked = docked(window.scrollY);

	// The bar only exists below `md`; a wide window has no use for the work.
	const phone = new MediaQuery('max-width: 767.98px');
	const reducedMotion = new MediaQuery('prefers-reduced-motion: reduce');

	// What the reader is looking at: an open sheet takes the pill, and it
	// goes back to the place when the sheet closes.
	const current = $derived(youOpen ? 'you' : palette.open ? 'search' : place);
	const slot = $derived({ recipes: 0, lists: 1, search: 2, you: 3 }[current]);

	function onScroll() {
		if (phone.current) bottomNav.docked = docked(window.scrollY);
	}

	// The new shape is written with transitions off and read back once, so
	// the browser settles on it before they come back on - a frame callback
	// can run before the style is recalculated, and the slide would play.
	afterNavigate(() => {
		bottomNav.still = true;
		bottomNav.docked = docked(window.scrollY);
		flushSync();
		void barEl?.offsetHeight;
		bottomNav.still = false;
	});

	// On the overview, a tap while reading goes back to the top and keeps the
	// search and filters; only a tap at the top starts over at `/`.
	function onRecipes(event: MouseEvent) {
		if (place !== 'recipes' || window.scrollY === 0) return;
		event.preventDefault();
		window.scrollTo({ top: 0, behavior: reducedMotion.current ? 'auto' : 'smooth' });
	}

	const item =
		'relative flex h-12 flex-1 items-center justify-center rounded-pill transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none';
	const itemState = (id: string) =>
		current === id ? 'text-accent-foreground' : 'text-text hover:text-accent-foreground';
</script>

<svelte:window onscroll={onScroll} />

<!--
	The phone's way around: one bar of four icons - a book for the recipes, a
	basket for the shopping lists, a lens for search, a person for you - and
	New, the one action that makes something, as a primary circle at its end.
	No word is printed in it, so no language can squeeze it: the four places
	are equal slots in every locale and on every page, and the names are the
	buttons' accessible names. The current place sits on an accent pill that
	glides between the slots.

	At the top of a page the bar floats like a control; once reading starts
	(`docked`) it settles onto the bottom edge, a step in from the sides with
	the sheets' rounded top, and lifts off again near the top. The bar always
	has the docked size; floating is that bar scaled down and lifted, so the
	morph moves no layout and stays smooth while the page scrolls under it.
	It never minimizes while reading. It steps aside while a field has focus,
	and `AppShell` only renders it where one of its places is current
	(`navPlace`).
	Its own view-transition name keeps it above the overview's cards while
	they glide to a new card size; unnamed, it would be part of the page's
	picture under them.
-->
<div
	bind:this={barEl}
	data-bottom-nav
	data-docked={bottomNav.docked ? '' : undefined}
	class="fixed inset-x-2 bottom-0 z-30 flex h-[calc(4rem+env(safe-area-inset-bottom))] origin-bottom items-center border border-border bg-surface px-2.5 pb-[env(safe-area-inset-bottom)] transition-[translate,scale,border-radius,border-color,box-shadow] duration-500 ease-[cubic-bezier(0.3,1.3,0.5,1)] [view-transition-name:bottom-nav] motion-reduce:transition-none md:hidden {bottomNav.docked
		? 'rounded-t-3xl border-b-transparent shadow-sheet'
		: '-translate-y-[calc(0.75rem+env(safe-area-inset-bottom))] scale-95 rounded-dock shadow-card'} {bottomNav.still
		? 'transition-none'
		: ''} {bottomNav.typing ? 'hidden' : ''}"
>
	<nav aria-label={m.nav_main()} class="relative flex flex-1 items-center">
		<span
			aria-hidden="true"
			class="absolute inset-y-0 left-0 w-1/4 rounded-pill bg-accent transition-transform duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none"
			style:transform="translateX({slot * 100}%)"
		></span>
		<a
			href={resolve('/')}
			aria-label={m.nav_recipes()}
			aria-current={place === 'recipes' ? 'page' : undefined}
			data-current={current === 'recipes' ? '' : undefined}
			onclick={onRecipes}
			class="{item} {itemState('recipes')}"
		>
			<BookOpen class="size-6" aria-hidden="true" />
		</a>
		<a
			href={placeHref()}
			data-sveltekit-preload-data="tap"
			aria-label={invitations.count > 0 ? `${m.nav_lists()}, ${invitations.label}` : m.nav_lists()}
			aria-current={place === 'lists' ? 'page' : undefined}
			data-current={current === 'lists' ? '' : undefined}
			class="{item} {itemState('lists')}"
		>
			<ClipboardList class="size-6" aria-hidden="true" />
			{#if invitations.count > 0}
				<span
					aria-hidden="true"
					class="absolute top-2.5 left-1/2 ml-1.5 size-2.5 rounded-full bg-primary ring-2 ring-surface"
				></span>
			{/if}
		</a>
		<button
			type="button"
			aria-label={m.nav_search()}
			aria-haspopup="dialog"
			aria-expanded={palette.open}
			data-current={current === 'search' ? '' : undefined}
			onclick={() => (palette.open = true)}
			class="{item} {itemState('search')}"
		>
			<Search class="size-6" aria-hidden="true" />
		</button>
		<button
			type="button"
			aria-label={m.nav_you()}
			aria-haspopup="dialog"
			aria-expanded={youOpen}
			aria-current={place === 'you' ? 'true' : undefined}
			data-current={current === 'you' ? '' : undefined}
			data-arrival-target
			onclick={() => (youOpen = true)}
			class="{item} {itemState('you')}"
		>
			<CircleUserRound class="size-6" aria-hidden="true" />
		</button>
	</nav>
	<button
		type="button"
		aria-label={shell.add?.label ?? (place === 'lists' ? m.lists_new() : m.nav_new())}
		aria-haspopup="dialog"
		aria-expanded={shell.add ? shell.add.expanded : newOpen}
		onclick={() => (shell.add ? shell.add.open() : (newOpen = true))}
		ontouchstart={() => {}}
		class="group ml-1.5 flex size-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-cta ring-2 ring-surface transition-transform duration-300 ease-spring [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:scale-[.88] active:duration-100 active:ease-glide motion-reduce:transition-none motion-reduce:active:scale-100"
	>
		<!-- The app's most used button, drawn bolder than the nav's icons.
		     Pressed it gives and the plus turns a quarter; let go, both spring
		     back past their rest, so a tap feels answered before the sheet is
		     up. The empty touch handler is what makes iOS Safari apply
		     `:active` on a tap at all. -->
		<Plus
			strokeWidth={2.75}
			class="size-6.5 transition-transform duration-500 ease-spring group-active:rotate-90 group-active:duration-150 group-active:ease-glide motion-reduce:transition-none motion-reduce:group-active:rotate-0"
			aria-hidden="true"
		/>
	</button>
</div>

<YouSheet bind:open={youOpen} />
<NewSheet bind:open={newOpen} lists={place === 'lists'} />
