<script lang="ts">
	import { untrack } from 'svelte';
	import { fade } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import { imageUrl, type GalleryImage, type ImageVariant } from '#lib/api/recipes.js';
	import { m } from '#lib/paraglide/messages.js';
	import ScrollFade from '#lib/components/ui/ScrollFade.svelte';
	import { decoded } from '#lib/images/decoded.js';
	import { objectFocus } from '#lib/images/focus.js';
	import { swipeDirection } from '#lib/recipe/swipe.js';

	let {
		recipeId,
		title,
		images,
		coverId,
		layout,
		onopen,
		src = (imageId, variant) => imageUrl(recipeId, imageId, variant)
	}: {
		recipeId: string;
		title: string;
		/** At least one image - the page renders the placeholder otherwise. */
		images: GalleryImage[];
		/** The recipe's cover image: what the gallery shows first. */
		coverId: string | null;
		/** `mobile`: snap-scroll carousel with pager dots. `desktop`: a cover plus a
		 * thumbnail row that fills its column's height, the cover from 4:3 up to
		 * 2:3 against the nearest `@container`. */
		layout: 'mobile' | 'desktop';
		/** Called with the index of the picture the user tapped/clicked. */
		onopen: (index: number) => void;
		/** One rendition's URL. Defaults to the signed-in `/images/...` route;
		 * the public share page passes its own `/public-images/...` route. */
		src?: (imageId: string, variant: ImageVariant) => string;
	} = $props();

	// Where the gallery opens. The cover is not always the first image, and a
	// recipe can have none at all (or one that is not in this list), which
	// `findIndex` reports as -1 - the first picture then. Reading the initial
	// `images` is the point: this is a starting position, not a binding.
	// svelte-ignore state_referenced_locally
	const coverIndex = Math.max(
		0,
		images.findIndex((image) => image.id === coverId)
	);

	// Index of the picture in view (carousel) or selected (desktop cover).
	let selected = $state(coverIndex);

	// Removing an image can leave `selected` past the end of a shorter list -
	// the carousel only learns its new position from a scroll event that a
	// removal does not always produce. Every read goes through this clamp, so
	// `images[active]` is in range for any non-empty list.
	const active = $derived(Math.max(0, Math.min(selected, images.length - 1)));

	// The desktop cover follows a picked thumbnail once its picture is
	// decoded, then fades in over the one before, which stays opaque under it
	// until it is covered: two pictures fading at once dip to the page color.
	// svelte-ignore state_referenced_locally
	let shownId = $state(images[active].id);
	const shown = $derived(images.find((image) => image.id === shownId) ?? images[active]);
	const swap = $derived(prefersReducedMotion.current ? 0 : 160);
	// The outgoing picture's "fade" stays at full opacity until it is removed:
	// an outro runs from 1 down by the eased progress, held here at none.
	const opaque = () => 0;
	$effect(() => {
		if (layout !== 'desktop') return;
		const id = images[active].id;
		if (id === untrack(() => shownId)) return;
		let stale = false;
		decoded(src(id, 'detail')).then(() => {
			if (!stale) shownId = id;
		});
		return () => (stale = true);
	});

	// The scroller is the event's `currentTarget`, so tracking needs no
	// reference of its own: one snapped page is exactly one `clientWidth`.
	function trackScroll(event: UIEvent & { currentTarget: HTMLDivElement }) {
		const scroller = event.currentTarget;
		if (scroller.clientWidth === 0) {
			return;
		}
		selected = Math.round(scroller.scrollLeft / scroller.clientWidth);
	}

	// A finger pages one photo per swipe, however hard it flicks. The browser
	// gets no horizontal pan (`touch-pan-y`), so it has no fling to carry past
	// the next photo: Chrome on Android skips photos on a hard flick even with
	// `scroll-snap-stop: always`, and a fling it runs on the compositor keeps
	// going after a script sets `scrollLeft`. The photo follows the finger with
	// snapping off, since a scripted scroll snaps too; the settling scroll
	// starts before `drag` clears, so snapping returns onto its target instead
	// of jumping to the nearest photo first. A mouse never drags (desktop
	// layout), and a vertical pan stays the page's: it cancels the pointer.
	let drag: { x: number; left: number } | null = $state(null);

	function dragStart(event: PointerEvent & { currentTarget: HTMLDivElement }) {
		if (event.pointerType !== 'touch') return;
		drag = { x: event.clientX, left: event.currentTarget.scrollLeft };
	}

	function dragMove(event: PointerEvent & { currentTarget: HTMLDivElement }) {
		if (drag) event.currentTarget.scrollLeft = drag.left + drag.x - event.clientX;
	}

	function dragEnd(event: PointerEvent & { currentTarget: HTMLDivElement }) {
		if (!drag) return;
		const scroller = event.currentTarget;
		const from = Math.round(drag.left / scroller.clientWidth);
		const swipe = event.type === 'pointerup' ? swipeDirection(drag.x, event.clientX) : null;
		const step = swipe === 'next' ? 1 : swipe === 'previous' ? -1 : 0;
		const to = Math.max(0, Math.min(from + step, images.length - 1));
		scroller.scrollTo({
			left: to * scroller.clientWidth,
			behavior: prefersReducedMotion.current ? 'auto' : 'smooth'
		});
		drag = null;
	}

	// The carousel has no `selected` to render from - it scrolls - so the
	// cover is scrolled to when the scroller mounts. `coverIndex` is a plain
	// value, so the attachment has nothing to re-run on and every later
	// scroll stays the user's. The jump is instant on purpose: sliding past
	// every other picture would be the first thing the page does.
	function startAtCover(node: HTMLDivElement) {
		node.scrollTo({ left: coverIndex * node.clientWidth, behavior: 'auto' });
	}
</script>

{#if layout === 'mobile'}
	<div class="relative size-full rounded-[inherit]">
		<!-- Each slide clips its photo, so a zoomed one (the recipe page's
		     `sheet-depth`) never reaches into its neighbor. -->
		<!-- `role="group"`: a div carrying pointer handlers needs a role
		     (svelte a11y_no_static_element_interactions), and the carousel is a
		     group of photo buttons. `touch-pinch-zoom` keeps pinching the browser's. -->
		<div
			{@attach startAtCover}
			role="group"
			data-cover
			onscroll={trackScroll}
			onpointerdown={dragStart}
			onpointermove={dragMove}
			onpointerup={dragEnd}
			onpointercancel={dragEnd}
			class="flex size-full touch-pan-y touch-pinch-zoom {drag
				? 'snap-none'
				: 'snap-x snap-mandatory'} [scrollbar-width:none] overflow-x-auto rounded-[inherit]"
		>
			{#each images as image, i (image.id)}
				<button
					type="button"
					onclick={() => onopen(i)}
					aria-label={m.images_open({ number: i + 1, count: images.length })}
					class="size-full shrink-0 snap-center overflow-hidden"
				>
					<img
						src={src(image.id, 'detail')}
						alt={i === coverIndex ? m.images_cover_alt({ title }) : ''}
						loading={i === coverIndex ? 'eager' : 'lazy'}
						decoding="async"
						{@attach objectFocus(() => image)}
						class="size-full object-cover"
					/>
				</button>
			{/each}
		</div>
		{#if images.length > 1}
			<!-- The band can move the dots in (`--band-inset`) and up over a sheet's lip (`--band-lip`). -->
			<div
				class="absolute bottom-[calc(var(--band-inset,--spacing(3))+var(--band-lip,0px))] left-(--band-inset,--spacing(3)) flex gap-1.5"
				aria-hidden="true"
			>
				{#each images as image, i (image.id)}
					<span
						class="size-1.5 rounded-pill transition {i === active
							? 'bg-lightbox-foreground'
							: 'bg-lightbox-foreground/50'}"
					></span>
				{/each}
			</div>
		{/if}
	</div>
{:else}
	<div class="flex h-full flex-col">
		<!-- `grid-rows-[100%]`: the implicit row is `auto`, which grows to the
		     picture's own height, and a portrait photo then showed its top
		     instead of being cropped around its center. -->
		<button
			type="button"
			onclick={() => onopen(active)}
			data-cover
			aria-label={m.images_open({ number: active + 1, count: images.length })}
			class="grid aspect-[4/3] max-h-[150cqw] w-full flex-1 grid-rows-[100%] overflow-hidden rounded-3xl shadow-cover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
		>
			<!-- One grid cell: the incoming picture lies over the outgoing one. -->
			{#key shown.id}
				<img
					src={src(shown.id, 'detail')}
					alt={m.images_cover_alt({ title })}
					decoding="async"
					{@attach objectFocus(() => shown)}
					class="col-start-1 row-start-1 size-full object-cover"
					in:fade={{ duration: swap }}
					out:fade={{ duration: swap, easing: opaque }}
				/>
			{/key}
		</button>
		{#if images.length > 1}
			<!-- `role="group"`: an `aria-label` on a bare `<div>` is ignored by
			     screen readers, a labeled group is announced. -->
			<ScrollFade
				role="group"
				aria-label={m.images_thumbnails()}
				frame="-mx-1 mt-3"
				fade="from-background"
				class="flex gap-2 overflow-x-auto p-1"
			>
				{#each images as image, i (image.id)}
					<button
						type="button"
						onclick={() => (selected = i)}
						aria-label={m.images_show({ number: i + 1 })}
						aria-pressed={i === active}
						class="size-16 shrink-0 overflow-hidden rounded-md transition {i === active
							? 'outline-2 outline-offset-2 outline-primary'
							: 'opacity-80 hover:opacity-100'}"
					>
						<img
							src={src(image.id, 'thumb')}
							alt=""
							loading="lazy"
							decoding="async"
							{@attach objectFocus(() => image)}
							class="size-full object-cover"
						/>
					</button>
				{/each}
			</ScrollFade>
		{/if}
	</div>
{/if}
