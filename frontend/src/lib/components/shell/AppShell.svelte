<script lang="ts" module>
	/** The page's column, which the overview's grid fills (the photo dialog measures a card in it). */
	export const PAGE_COLUMN = 'mx-auto max-w-[1280px] px-5 md:px-8';
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { untrack } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { session } from '#lib/auth.svelte.js';
	import { importDialog } from '#lib/import.svelte.js';
	import { refineDialog } from '#lib/recipe/refine-dialog.svelte.js';
	import { invitations } from '#lib/shopping/invitations.svelte.js';
	import { bottomNav, navPlace, playerCount } from '#lib/shell.svelte.js';
	import TimerIndicator from '#lib/components/timer/TimerIndicator.svelte';
	import { scanJobs } from '#lib/scan/jobs.svelte.js';
	import BottomNav from './BottomNav.svelte';
	import TopBar from './TopBar.svelte';
	import { isField } from './typing';

	let { children }: { children: Snippet } = $props();

	// The phone's nav shows only where one of its places is current; pages
	// with their own action bar, and the error page, go without it.
	const place = $derived(navPlace(page.route.id, page.error !== null));
	const withNav = $derived(place !== null);
	// A running timer's player sits above the phone's nav (or the bottom
	// edge), and from `md` in the bottom right corner: the page ends above it.
	// The scan capsule stacks above it, one player's height and gap more.
	const players = $derived(playerCount());
	const bottom = $derived(
		players === 2
			? `md:pb-[9.25rem] ${withNav ? 'pb-[12.25rem]' : 'pb-[9.25rem]'}`
			: players === 1
				? `md:pb-24 ${withNav ? 'pb-36' : 'pb-24'}`
				: `md:pb-8 ${withNav ? 'pb-20' : 'pb-10'}`
	);

	// The member's AI jobs: read on start, for another account, and whenever
	// the import or the refine dialog closes, so a job left running there
	// shows at once.
	$effect(() => {
		void session.user?.id;
		if (!importDialog.open && !refineDialog.open) untrack(() => void scanJobs.refresh());
	});
	// The scans stream keeps the list and the room live while the tab shows:
	// a hidden tab holds none of the browser's few connections per host,
	// and reads the list again when it comes back.
	let visible = $state(!document.hidden);
	// Derived, so a navigation that stays off /s/ keeps the stream open.
	const shared = $derived(page.url.pathname.startsWith('/s/'));
	$effect(() => {
		if (session.user?.id && visible && !shared) return untrack(() => scanJobs.follow());
	});
	// The capsule is a chunk of its own, loaded beside that first read
	// rather than in every page's first load.
	const capsule = import('#lib/components/scan/ScanCapsule.svelte');

	// The nav dot: on mount, on sign-in and whenever the tab comes back.
	$effect(() => {
		if (session.user) void invitations.refresh();
	});

	// A navigation can take the focused field away without a `focusout`, so
	// it reads the focus afresh; one that keeps the focus keeps `typing`.
	afterNavigate(() => {
		bottomNav.typing = isField(document.activeElement);
	});
</script>

<!-- A window that never hid (a laptop beside the phone) learns of a scan
     started elsewhere when it gets the focus back. -->
<svelte:window
	onfocus={() => {
		if (session.user) void scanJobs.refresh();
	}}
	onfocusin={(event) => (bottomNav.typing = isField(event.target))}
	onfocusout={() => (bottomNav.typing = false)}
/>

<svelte:document
	onvisibilitychange={() => {
		visible = !document.hidden;
		if (!document.hidden && session.user) {
			void invitations.refresh();
			void scanJobs.refresh();
		}
	}}
/>

<TopBar />
<main class="{PAGE_COLUMN} {bottom}">
	{@render children()}
</main>
<TimerIndicator aboveNav={withNav} />
{#await capsule then { default: ScanCapsule }}
	<ScanCapsule aboveNav={withNav} />
{/await}
{#if place}
	<BottomNav {place} />
{/if}
