<script lang="ts">
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { ResolvedPathname } from '$app/types';
	import { Command, Dialog } from 'bits-ui';
	import Import from '@lucide/svelte/icons/import';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import Settings from '@lucide/svelte/icons/settings';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fly, scale } from 'svelte/transition';
	import Overlay from './Overlay.svelte';
	import FindParts from '#lib/components/recipe/FindParts.svelte';
	import { listRecipes, type RecipeCard } from '#lib/api/recipes.js';
	import { objectFocus } from '#lib/images/focus.js';
	import { openImport } from '#lib/import.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { palette } from '#lib/palette.svelte.js';
	import { closeOnBack } from '#lib/ui/close-on-back.svelte.js';
	import { findIcons, findLabel, findText } from '#lib/recipe/finds.js';
	import { capQuery } from '#lib/recipe/query.js';
	import { narrow as phone } from '#lib/ui/narrow.js';
	import { followVisibleArea } from '#lib/visible-area.js';

	let query = $state('');
	let results = $state<RecipeCard[]>([]);
	let searching = $state(true);

	// An action either navigates (`href`) or opens something in place (`run`).
	type Action = { id: string; label: string; icon: typeof Plus } & (
		{ href: ResolvedPathname } | { run: () => void }
	);
	const actions: Action[] = [
		{
			id: 'new',
			label: m.overview_new_recipe(),
			icon: Plus,
			href: resolve('/recipes/new')
		},
		{
			id: 'import',
			label: m.palette_import(),
			icon: Import,
			run: () => openImport()
		},
		{
			id: 'settings',
			label: m.nav_settings(),
			icon: Settings,
			href: resolve('/settings')
		}
	];

	// 150ms after the last keystroke; an in-flight request for an older
	// query is aborted so a slow response can never overwrite a newer one.
	// With an empty query the eight most recently updated recipes show.
	$effect(() => {
		if (!palette.open) {
			return;
		}
		const q = query.trim();
		const controller = new AbortController();
		// Set before the debounce, not inside it: between a keystroke and the
		// request that answers it the old results are stale, and the empty
		// state would otherwise flash for 150ms on every open.
		searching = true;
		const timer = setTimeout(async () => {
			try {
				const page = await listRecipes({ q, limit: 8 }, { signal: controller.signal });
				results = page.items;
			} catch (error) {
				if (!(error instanceof DOMException && error.name === 'AbortError')) {
					results = [];
				}
			} finally {
				if (!controller.signal.aborted) {
					searching = false;
				}
			}
		}, 150);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	closeOnBack(
		() => palette.open,
		() => (palette.open = false)
	);

	// Closing clears the search so the next ⌘K starts fresh.
	$effect(() => {
		if (!palette.open) {
			query = '';
			results = [];
		}
	});

	// Only a palette open as the navigation began is closed by it: one
	// opened while the page change was still under way (⌘K pressed during
	// its view transition) was meant for the new page, and closing it there
	// swallowed the key.
	let openAtStart = false;
	beforeNavigate(() => {
		openAtStart = palette.open;
	});

	afterNavigate(({ from, to, type }) => {
		// A page rewriting its own query (the overview's filters, once its
		// list arrives) has not been left; anything else closes it.
		if (type === 'goto' && from?.url.pathname === to?.url.pathname) return;
		if (openAtStart) palette.open = false;
	});

	// Below `md` the palette is a sheet: the phone's bottom nav opens it as
	// its search, and a dialog floating at 12vh would sit under the software
	// keyboard. The sheet starts near the top so the field stays above it.
	let input = $state<HTMLInputElement | null>(null);

	// Opening focuses the field, not the first focusable element - on a phone
	// that is the sheet's grip, and a field without focus brings up no
	// keyboard.
	function focusField(event: Event) {
		event.preventDefault();
		input?.focus();
	}

	// The sheet's bottom follows the software keyboard's top: the last results
	// and "all results" stay reachable above it. On iOS that is the inset
	// below; Chromium shrinks the layout itself with the keyboard
	// (`interactive-widget` in app.html), so there the inset reads 0 and the
	// sheet's fixed bottom already rests on it. While its field has focus the
	// sheet is a card resting on the keyboard, so it rounds its bottom
	// corners too; its list fades out over its last 1.5rem either way, since
	// a list cut off at a straight edge reads as broken rather than as
	// scrollable.
	let keyboardInset = $state(0);
	let typing = $state(false);
	let floorProbe = $state<HTMLElement>();
	$effect(() => {
		const probe = floorProbe;
		if (!palette.open || !phone.current || !probe) return;
		const stop = followVisibleArea(probe, (area) => (keyboardInset = area.bottom));
		return () => {
			stop();
			keyboardInset = 0;
			// Closed with its field focused, the field never blurs.
			typing = false;
		};
	});
	const motion = $derived(prefersReducedMotion.current ? 0 : phone.current ? 250 : 200);

	// Hands the query to the overview, which has the filters, the tags and
	// every result rather than eight.
	const allResultsHref = $derived(resolve(`?${new URLSearchParams({ q: query.trim() })}`));

	function go(href: ResolvedPathname) {
		palette.open = false;
		void goto(href);
	}

	function select(action: Action) {
		if ('href' in action) {
			go(action.href);
			return;
		}
		palette.open = false;
		action.run();
	}

	function paletteIn(node: Element, params: { duration: number }) {
		return phone.current
			? fly(node, { duration: params.duration, y: 200 })
			: scale(node, { duration: params.duration, start: 0.95 });
	}

	// The highlight is the other of the two warm tones: the dialog is surface,
	// so its rows light up in background, and the sheet is background, where
	// the same tone would vanish, so its rows light up in surface.
	const selected = $derived(
		phone.current ? 'data-selected:bg-surface' : 'data-selected:bg-popover-highlight'
	);
	const item = $derived(
		`flex h-11 cursor-default items-center gap-3 rounded-md px-3 text-body text-text outline-none ${selected}`
	);
	// A recipe found by more than its title grows a line per field it was
	// found in. The lines sit 2px under the title and the rows 4px apart on
	// top of their padding, about 20px between one recipe's last line and the
	// next title, so a find reads as its recipe's, never the next one's; the
	// thumbnail heads the block. A row of one line stays the actions' 44px.
	const recipeItem = $derived(
		`flex min-h-11 cursor-default items-start gap-3 rounded-md px-3 py-2 text-body text-text outline-none ${selected}`
	);
	const heading = 'px-3 pt-3 pb-1 text-caption font-semibold text-text-muted';
</script>

<Dialog.Root bind:open={palette.open}>
	<Dialog.Portal>
		{#if palette.open && phone.current}
			<span
				bind:this={floorProbe}
				aria-hidden="true"
				class="pointer-events-none fixed inset-y-0 left-0 w-0"
			></span>
		{/if}
		<Overlay />
		<Dialog.Content forceMount preventScroll={false} onOpenAutoFocus={focusField}>
			{#snippet child({ props, open: isOpen })}
				{#if isOpen}
					<div
						{...props}
						class={phone.current
							? `fixed inset-x-0 top-10 bottom-0 z-50 flex flex-col bg-background px-3 shadow-sheet ${typing || keyboardInset > 0 ? 'rounded-3xl' : 'rounded-t-3xl'}`
							: 'fixed top-[12vh] left-1/2 z-50 w-[calc(100%-2.5rem)] max-w-[600px] -translate-x-1/2 rounded-3xl bg-surface p-3 shadow-dialog'}
						style:bottom={phone.current ? `${keyboardInset}px` : undefined}
						transition:paletteIn={{ duration: motion }}
					>
						<Dialog.Title class="sr-only">{m.palette_title()}</Dialog.Title>
						<Dialog.Description class="sr-only">{m.palette_description()}</Dialog.Description>
						{#if phone.current}
							<Dialog.Close
								aria-label={m.common_close()}
								class="flex h-11 w-full shrink-0 items-center justify-center focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
							>
								<span class="h-1 w-9 rounded-pill bg-handle" aria-hidden="true"></span>
							</Dialog.Close>
						{/if}
						<Command.Root
							shouldFilter={false}
							loop
							label={m.palette_title()}
							class={phone.current ? 'flex min-h-0 flex-1 flex-col' : ''}
						>
							<div class="flex items-center gap-3 border-b border-dashed border-border px-3 pb-3">
								<Search class="size-5 shrink-0 text-text-muted" aria-hidden="true" />
								<Command.Input
									bind:ref={input}
									bind:value={query}
									oninput={() => (query = capQuery(query))}
									onfocus={() => (typing = true)}
									onblur={() => (typing = false)}
									placeholder={m.palette_placeholder()}
									class="h-10 min-w-0 flex-1 bg-transparent text-body-lg outline-none placeholder:text-text-muted"
								/>
							</div>
							<Command.List
								aria-label={m.palette_results()}
								class="mt-2 overflow-y-auto {phone.current
									? 'min-h-0 flex-1 mask-b-from-[calc(100%-1.5rem)] pb-6'
									: 'max-h-[60vh]'}"
							>
								<Command.Viewport>
									<Command.Group>
										<Command.GroupHeading class={heading}
											>{m.palette_group_recipes()}</Command.GroupHeading
										>
										<Command.GroupItems class="flex flex-col gap-1">
											{#each results as recipe (recipe.id)}
												<Command.Item
													value="recipe:{recipe.id}"
													onSelect={() => go(resolve('/recipes/[slug]', { slug: recipe.slug }))}
													class={recipeItem}
												>
													{#if recipe.coverImageId}
														<img
															src="/images/{recipe.id}/{recipe.coverImageId}/thumb.jpg"
															alt=""
															{@attach objectFocus(() => ({
																focus: recipe.coverFocus,
																width: recipe.coverWidth,
																height: recipe.coverHeight
															}))}
															class="size-8 shrink-0 rounded-sm object-cover"
														/>
													{:else}
														<span
															aria-hidden="true"
															class="flex size-8 shrink-0 items-center justify-center rounded-sm bg-accent font-display text-accent-foreground italic"
														>
															{recipe.title.charAt(0).toUpperCase()}
														</span>
													{/if}
													<!-- Centered on the thumbnail while it is one line, from its top
	once the finds make it taller. -->
													<span
														class="flex min-h-8 min-w-0 flex-1 flex-col justify-center gap-y-0.5"
													>
														<span class="truncate">
															{#if recipe.match?.title}
																<FindParts items={[{ parts: recipe.match.title }]} />
															{:else}
																{recipe.title}
															{/if}{#if recipe.match?.finds.length}<span class="sr-only">,</span
																>{/if}
														</span>
														{#each recipe.match?.finds ?? [] as find, i (i)}
															{@const Icon = findIcons[find.field]}
															<span
																class="flex min-w-0 items-center gap-1.5 text-caption text-text-muted"
															>
																<Icon class="size-3.5 shrink-0" aria-hidden="true" />
																<span class="shrink-0"
																	>{findLabel(find)}<span class="sr-only">:</span></span
																>
																<span aria-hidden="true">·</span>
																<span class="truncate text-text" title={findText(find)}
																	><FindParts items={find.items} /></span
																>
																{#if find.more > 0}
																	<span aria-hidden="true" class="shrink-0 tabular-nums"
																		>{m.search_find_more({ count: find.more })}</span
																	><span class="sr-only"
																		>, {m.search_find_more({ count: find.more })}</span
																	>
																{/if}
															</span>
														{/each}
													</span>
												</Command.Item>
											{/each}
											<!-- Offered only while there is something to hand over: next
												to "No recipes found" it would promise an overview that
												turns out empty. -->
											{#if query.trim() && (results.length > 0 || searching)}
												<Command.Item
													value="all-results"
													onSelect={() => go(allResultsHref)}
													class={item}
												>
													<span
														aria-hidden="true"
														class="flex size-8 shrink-0 items-center justify-center rounded-sm bg-accent text-accent-foreground"
													>
														<Search class="size-4" />
													</span>
													<span class="truncate"
														>{m.palette_all_results({ query: query.trim() })}</span
													>
												</Command.Item>
											{/if}
											{#if results.length === 0 && !searching}
												<p class="px-3 py-2 text-body-sm text-text-muted">
													{query.trim() ? m.palette_no_recipes() : m.overview_empty_title()}
												</p>
											{/if}
										</Command.GroupItems>
									</Command.Group>
									<Command.Group>
										<Command.GroupHeading class={heading}
											>{m.palette_group_actions()}</Command.GroupHeading
										>
										<Command.GroupItems>
											{#each actions as action (action.id)}
												{@const Icon = action.icon}
												<Command.Item
													value="action:{action.id}"
													onSelect={() => select(action)}
													class={item}
												>
													<span
														aria-hidden="true"
														class="flex size-8 shrink-0 items-center justify-center rounded-sm bg-accent text-accent-foreground"
													>
														<Icon class="size-4" />
													</span>
													<span class="truncate">{action.label}</span>
												</Command.Item>
											{/each}
										</Command.GroupItems>
									</Command.Group>
								</Command.Viewport>
							</Command.List>
						</Command.Root>
					</div>
				{/if}
			{/snippet}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
