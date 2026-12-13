<script lang="ts">
	import '../app.css';
	import { onMount, type Snippet } from 'svelte';
	import { Toaster } from 'svelte-sonner';
	import { afterNavigate, goto, onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import AppShell from '#lib/components/shell/AppShell.svelte';
	import CommandPalette from '#lib/components/ui/CommandPalette.svelte';
	import ImportDialog from '#lib/components/import/ImportDialog.svelte';
	import ListImportDialog from '#lib/components/shopping/ListImportDialog.svelte';
	import { listHref } from '#lib/shopping/href.js';
	import { listImport } from '#lib/shopping/new-list.svelte.js';
	import IosInstallSheet from '#lib/components/install/IosInstallSheet.svelte';
	import { authPages, session } from '#lib/auth.svelte.js';
	// Imported here, before any page mounts, so the install state takes over
	// the `beforeinstallprompt` app.html kept and listens for the next one.
	import '#lib/install.svelte.js';
	// Registers the service worker and arms a push alarm for each running timer.
	import '#lib/push.svelte.js';
	import { palette } from '#lib/palette.svelte.js';
	import { loadUpdateStatus } from '#lib/update.svelte.js';
	import { navPlace, playerCount } from '#lib/shell.svelte.js';
	import { narrow } from '#lib/ui/narrow.js';
	import { pageTransition } from '#lib/page-transition.js';
	import { arrive } from '#lib/arrival.js';
	import { listenForLaunches } from '#lib/launch.js';
	import { listenForPushToasts } from '#lib/push-toast.js';
	import { followSession } from '#lib/session-broadcast.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { startChime, stopChime, unlockAudio } from '#lib/recipe/chime.js';
	import { timers } from '#lib/recipe/timers.svelte.js';
	import { openDialogs } from '#lib/ui/open-dialogs.svelte.js';

	let { children }: { children: Snippet } = $props();

	const sheetUp = $derived(narrow.current && openDialogs.any);

	// /login, /welcome (a setup or reset link's landing page), /forgot-password
	// and /confirm-email are reachable with no session at all (see
	// routes/+layout.ts) and render bare: each is its own full-page card, not
	// a page inside the app's nav.
	const isLoginRoute = $derived(authPages.some((p) => page.url.pathname.startsWith(p)));
	// Full-screen routes render without the app shell: no top bar, no bottom
	// nav, no command palette and no Cmd+K. Matched on the route id rather
	// than the pathname so the check is exact and independent of the slug.
	const isFullscreenRoute = $derived(
		page.route.id === '/recipes/[slug]/cook' || page.route.id === '/lists/[id]/shop'
	);
	// A public share has no session and no member to show a nav for -
	// its own page owns the whole viewport, wordmark and footer included.
	const isPublicShareRoute = $derived(page.url.pathname.startsWith('/s/'));
	// The error page for a failed session load (the server unreachable, say)
	// has no account to show a nav for.
	const isSessionError = $derived(page.error !== null && !session.user);
	const bare = $derived(isLoginRoute || isFullscreenRoute || isPublicShareRoute || isSessionError);
	/** Whether the phone's bottom nav shows, which a toast must clear. */
	const dock = $derived(!bare && narrow.current && navPlace(page.route.id, page.error !== null));
	/** Clear of the nav, in its own units: its height (4rem and the safe area), its lift and a gap. */
	const dockClear = 'calc(5.25rem + env(safe-area-inset-bottom))';
	// The timer player and the scan capsule above it: the toasts clear both,
	// one player's height and gap (52px) for the second.
	const players = $derived(bare ? 0 : playerCount());
	const stacked = $derived(players > 1 ? 52 : 0);

	// app.html ships a static lang attribute; the real locale is only known
	// once Paraglide has resolved it. Screen readers and spell checking read
	// this, so it has to agree with what is on screen.
	//
	// getLocale() reads the cookie, which Svelte cannot track. Login and
	// sign-out rewrite that cookie without a reload, and both set session.user
	// right after, so reading it here re-runs the effect at exactly those two
	// points. Every other locale change reloads the page.
	$effect(() => {
		void session.user;
		document.documentElement.lang = getLocale();
	});

	// The chime rings while any timer rings. A timer that starts ringing after
	// the chime gave up (or while another still rings) restarts it.
	let seenRinging = new Set<string>();
	$effect(() => {
		const ids = new Set(timers.ringing.map((t) => t.id));
		const fresh = [...ids].some((id) => !seenRinging.has(id));
		seenRinging = ids;
		if (ids.size === 0) {
			stopChime();
		} else if (fresh) {
			stopChime();
			startChime();
		}
	});

	// Browsers play sound only after a gesture: while something rings, the
	// next tap anywhere unlocks the audio (a timer that rang while the page
	// was closed has had no gesture yet).
	function handlePointerdown() {
		if (timers.ringing.length) {
			unlockAudio();
		}
	}

	// After an arrival (a switch or a sign-in) the reload opens under the splash's ground (app.html),
	// which closes into the avatar now that the app is there.
	onMount(() => void arrive());
	onMount(listenForLaunches);
	onMount(listenForPushToasts);
	// The owner's update status, for the overview's note and the menu's band
	// on any page; once, and again on a switch (#lib/update.svelte.ts).
	$effect(() => {
		if (session.user) void loadUpdateStatus();
	});
	// Another tab switched, signed in or out: the cookie is no longer this
	// tab's person (#lib/session-broadcast.ts).
	onMount(() => followSession(() => session.user?.id ?? null));
	onNavigate(pageTransition);
	// The root's marks for app.css, which reads them there rather than ask
	// `:root:has()` about the whole document on every change.
	$effect(() => {
		document.documentElement.toggleAttribute('data-bare', bare);
	});
	onMount(() => {
		const root = document.documentElement;
		const look = () =>
			root.toggleAttribute('data-modal', document.querySelector('[aria-modal="true"]') !== null);
		const modals = new MutationObserver(look);
		modals.observe(document.body, {
			subtree: true,
			childList: true,
			attributeFilter: ['aria-modal']
		});
		look();
		return () => modals.disconnect();
	});
	// The list import lives here, above every page, so it closes as a page
	// would have taken it along; a page rewriting its own query is not left.
	afterNavigate(({ from, to, type }) => {
		if (type === 'goto' && from?.url.pathname === to?.url.pathname) return;
		listImport.open = false;
	});

	function handleKeydown(event: KeyboardEvent) {
		if (bare) {
			return;
		}
		if (
			(event.metaKey || event.ctrlKey) &&
			!event.shiftKey &&
			!event.altKey &&
			event.key.toLowerCase() === 'k'
		) {
			event.preventDefault();
			palette.open = !palette.open;
		}
	}
</script>

<!-- A page the back-forward cache restores shows whoever was signed in when
	 it was left, maybe the person before a switch: it loads again instead. -->
<svelte:window
	onkeydown={handleKeydown}
	onpointerdown={handlePointerdown}
	onpageshow={(e) => e.persisted && location.reload()}
/>

<!-- `min-h-dvh`, not `min-h-screen`: on mobile browsers `100vh` is taller than
     the visible viewport, so the wrapper would outgrow the `h-dvh` cooking
     page and the document would scroll under a full-screen route. -->
<!-- `overflow-x-clip`: on a phone, anything past the right edge for even one
     layout (a lifted photo) widens Chrome's layout viewport, which at the
     page's end lowers the scroll for good. `clip`, not `hidden`: no scroll
     container, so every sticky header and bar keeps sticking. -->
<div data-app class="min-h-dvh overflow-x-clip bg-background font-sans text-text">
	{#if bare}
		{@render children()}
	{:else}
		<AppShell>
			{@render children()}
		</AppShell>
		<CommandPalette />
		<ImportDialog />
		<ListImportDialog
			bind:open={listImport.open}
			mode={{ kind: 'new' }}
			ondone={(list) => void goto(listHref(list.id))}
		/>
		<IosInstallSheet />
	{/if}
</div>

<!--
	svelte-sonner ships its own unlayered styles for `[data-styled]` toasts,
	and unlayered CSS beats anything in Tailwind's utilities layer whatever
	its specificity - without the `!` every toast rendered white, with a black
	action button. Only the properties sonner sets carry it.
-->
<!-- A running timer's player sits at the bottom of a phone, above the nav
     where there is one, and from `md` at the bottom right, with the scan
     capsule above it; the toasts stack above both instead of on them, and above the phone's nav without one: an
     undo toast lay over the nav for its whole life. The action's hit area
     grows into the toast's padding to a finger's 44px: 11px each way from
     the padding box, which the 24px button's border leaves 22px tall. While a dialog or
     sheet is open on a phone they show at the top, below the notch: at the
     bottom they would cover the sheet's actions, and a tap meant for
     "Fertig" would land on one. -->
<Toaster
	position={sheetUp ? 'top-center' : undefined}
	offset={players
		? { bottom: `${(dock ? 140 : 84) + stacked}px`, right: '24px' }
		: dock
			? { bottom: dockClear }
			: undefined}
	mobileOffset={sheetUp
		? { top: 'calc(16px + env(safe-area-inset-top))' }
		: players
			? { bottom: `${(dock ? 140 : 68) + stacked}px` }
			: dock
				? { bottom: dockClear }
				: undefined}
	richColors={false}
	toastOptions={{
		classes: {
			toast:
				'rounded-toast! border-none! bg-inverse! px-[18px]! py-3.5! text-body-sm! font-semibold! text-inverse-foreground! shadow-dialog!',
			description: 'text-inverse-muted!',
			actionButton:
				'relative! rounded-pill! border! border-inverse-muted! bg-transparent! px-3.5! py-1.5! font-semibold! text-inverse-foreground! hover:bg-inverse-foreground/10! after:absolute after:-inset-x-1 after:-inset-y-[11px]',
			cancelButton: 'bg-transparent! font-medium! text-inverse-muted!',
			closeButton: 'border-border! bg-inverse! text-inverse-foreground!'
		}
	}}
/>
