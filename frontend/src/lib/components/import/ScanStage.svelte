<script lang="ts">
	import PageMat from './PageMat.svelte';
	import type { Snippet } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { m } from '#lib/paraglide/messages.js';
	import type { Word } from '#lib/scan/ocr.js';
	import { SWEEP_MS } from '#lib/scan/run.svelte.js';
	import { WHOLE, type Region } from '#lib/scan/region.js';
	import RegionVeil from './RegionVeil.svelte';

	// The photographed page in a frame that takes its whole room: the page
	// whole in the middle, as large as the room allows, on the same photo
	// blurred and dimmed, so no room the page leaves is an empty box. While text
	// recognition reads it, one diagonal sheen sweeps it and each word gets
	// its box the moment the sheen's diagonal passes the word's center. While
	// an AI looks at the photo itself, the frame wears the AI glow and a light
	// reads the page line by line instead: no boxes, since none go to the AI.
	// A page with a region shows whole, the rest dimmed, and the sheen and
	// the light keep to the region: only it is read.
	// The member's own text takes the photo's place as a sheet of paper that
	// fills the frame, top-aligned and fading out where it runs on; while the
	// AI works, the same reading light passes over its lines.
	let {
		src,
		text,
		reading = false,
		number,
		words,
		region = null,
		sweeping,
		looking = false,
		top = false,
		ratio = $bindable(3 / 4),
		class: className = '',
		corner
	}: {
		src?: string;
		/** The member's own text, set as the page in the photo's place. */
		text?: string;
		/** The AI works on the text: the reading light passes over the sheet. */
		reading?: boolean;
		/** The page's number, for its name. */
		number: number;
		/** The page's words once read; none in photo mode. Only shown ones get a box. */
		words: Word[] | undefined;
		/** The part that is read; null for the whole page. */
		region?: Region | null;
		sweeping: boolean;
		/** An AI looks at the photo: the glow and its reading light. */
		looking?: boolean;
		/** The page at the frame's top, not its middle: a card rising from below covers the blur first. */
		top?: boolean;
		/** The photo's width over its height, once loaded. */
		ratio?: number;
		class?: string;
		/** Lies over the frame's top right corner (a size switch). */
		corner?: Snippet;
	} = $props();

	// The sheen runs along 105°; a point's place on that gradient line, 0 at
	// the start and 1 at the end, is when the band passes it. The band runs
	// from -15 % to 115 % of the line in one sweep.
	const ANGLE = (105 * Math.PI) / 180;
	const DX = Math.sin(ANGLE);
	const DY = -Math.cos(ANGLE);
	const passAt = (g: number) => (g + 0.15) / 1.3;
	/** The mat and the glow's rim around the photo, in px. */
	const EDGE = 8 + 3;

	// Measured, not container units: Chromium left those at 0 in a stretched grid cell.
	let width = $state(0);
	let height = $state(0);
	const photoWidth = $derived(Math.max(0, Math.min(width - 2 * EDGE, (height - 2 * EDGE) * ratio)));
	// A new page starts its own sweep.
	const started = $derived.by(() => (void src, performance.now()));

	const boxes = $derived.by(() => {
		if (!words) return [];
		const arrived = performance.now();
		const length = ratio * Math.abs(DX) + Math.abs(DY);
		return words
			.filter((word) => word.shown)
			.map((word) => {
				const cx = (word.x + word.w / 2 - 0.5) * ratio;
				const cy = word.y + word.h / 2 - 0.5;
				const at = passAt((cx * DX + cy * DY) / length + 0.5);
				// The next pass over the word, counted from the sweep's start.
				const pass = Math.ceil((arrived - started) / SWEEP_MS - at) + at;
				return { word, delay: Math.max(0, started + pass * SWEEP_MS - arrived) };
			});
	});
	const moving = $derived(sweeping && !prefersReducedMotion.current);
	const area = $derived(region ?? WHOLE);
</script>

<div
	bind:clientWidth={width}
	bind:clientHeight={height}
	class="relative flex min-h-0 min-w-0 {className}"
>
	{#if text !== undefined}
		<div data-frame class="relative flex flex-1 rounded-xl bg-border p-[3px]">
			<div
				class="relative isolate flex flex-1 overflow-hidden rounded-[calc(var(--radius-xl)-3px)] bg-surface"
			>
				<p
					data-sheet
					class="min-h-0 flex-1 overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-3rem),transparent)] px-4 {top
						? 'pt-12'
						: 'pt-3.5'} font-display text-body-sm wrap-break-word whitespace-pre-wrap text-text"
				>
					{text}
				</p>
				{#if reading}
					<div data-gaze class="pointer-events-none absolute inset-0 overflow-hidden">
						<div class="gaze-light absolute inset-x-0"></div>
					</div>
				{/if}
			</div>
			{@render corner?.()}
		</div>
	{:else}
		<div
			data-frame
			class="relative flex flex-1 rounded-xl p-[3px] {looking ? 'ai-glow' : 'bg-lightbox'}"
		>
			<div
				class="relative isolate flex flex-1 {top
					? 'items-start'
					: 'items-center'} justify-center overflow-hidden rounded-[calc(var(--radius-xl)-3px)] bg-lightbox p-2"
			>
				<PageMat src={src ?? ''} />
				<div
					class="relative shrink-0 rounded-sm"
					style:aspect-ratio={ratio}
					style:width="{photoWidth}px"
				>
					<img
						{src}
						alt={m.scan_page({ number })}
						class="block size-full rounded-sm object-cover"
						onload={(e) => {
							const img = e.currentTarget as HTMLImageElement;
							ratio = img.naturalWidth / img.naturalHeight || 3 / 4;
						}}
					/>
					{#if region}
						<RegionVeil {region} {ratio} />
					{/if}
					{#each boxes as { word, delay }, n (n)}
						<span
							data-word
							class="word absolute rounded-word border border-primary/90 bg-primary/18"
							class:appear={moving}
							style:left="{word.x * 100}%"
							style:top="{word.y * 100}%"
							style:width="{word.w * 100}%"
							style:height="{word.h * 100}%"
							style:animation-delay="{delay}ms"
						></span>
					{/each}
					<div
						class="pointer-events-none absolute"
						style:left="{area.x * 100}%"
						style:top="{area.y * 100}%"
						style:width="{area.w * 100}%"
						style:height="{area.h * 100}%"
					>
						{#if moving}
							<div
								data-sheen
								class="sheen pointer-events-none absolute inset-0"
								style:animation-duration="{SWEEP_MS}ms"
							></div>
						{/if}
						{#if looking}
							<div
								data-gaze
								class="gaze pointer-events-none absolute inset-0 overflow-hidden rounded-sm"
							>
								<div class="gaze-light absolute inset-x-0"></div>
							</div>
						{/if}
					</div>
				</div>
			</div>
			{@render corner?.()}
		</div>
	{/if}
</div>

<style>
	@property --sheen-at {
		syntax: '<percentage>';
		initial-value: -15%;
		inherits: false;
	}

	.sheen {
		mix-blend-mode: screen;
		background: linear-gradient(
			105deg,
			transparent calc(var(--sheen-at) - 12%),
			color-mix(in srgb, var(--color-lightbox-primary) 35%, transparent) calc(var(--sheen-at) - 5%),
			color-mix(in srgb, var(--color-lightbox-foreground) 90%, transparent) var(--sheen-at),
			color-mix(in srgb, var(--color-accent) 60%, transparent) calc(var(--sheen-at) + 5%),
			transparent calc(var(--sheen-at) + 12%)
		);
		animation: sweep linear infinite;
	}

	@keyframes sweep {
		from {
			--sheen-at: -15%;
		}
		to {
			--sheen-at: 115%;
		}
	}

	/* The AI looking at the page: a light reads along it line by line, left
	   to right, then the next line down, its trail fading in the AI
	   palette; faint rules show the lines it has in view. Level and slow,
	   so it never reads as text recognition's diagonal sweep, and it boxes
	   no word. */
	@property --gaze-x {
		syntax: '<percentage>';
		initial-value: 0%;
		inherits: false;
	}

	@property --gaze-y {
		syntax: '<percentage>';
		initial-value: 15%;
		inherits: false;
	}

	.gaze {
		background: repeating-linear-gradient(
			180deg,
			transparent 0 calc(10% - 1px),
			color-mix(in srgb, var(--color-ai-3) 30%, transparent) calc(10% - 1px) 10%
		);
	}

	/* The light on its line: a trail in the AI palette up to a bright head,
	   blurred so it glows rather than marks. */
	.gaze-light {
		top: var(--gaze-y);
		height: 7%;
		translate: 0 -50%;
		filter: blur(4px);
		border-radius: var(--radius-pill);
		background:
			radial-gradient(
				ellipse 7% 70% at var(--gaze-x) 50%,
				color-mix(in srgb, var(--color-ai-5) 95%, transparent),
				color-mix(in srgb, var(--color-ai-1) 60%, transparent) 55%,
				transparent
			),
			linear-gradient(
				90deg,
				transparent calc(var(--gaze-x) - 45%),
				color-mix(in srgb, var(--color-ai-4) 50%, transparent) calc(var(--gaze-x) - 25%),
				color-mix(in srgb, var(--color-ai-3) 85%, transparent) calc(var(--gaze-x) - 6%),
				transparent calc(var(--gaze-x) + 2%)
			);
		animation:
			gaze-line 1.5s cubic-bezier(0.45, 0, 0.55, 1) infinite,
			gaze-down 12s steps(8, jump-none) infinite;
	}

	@keyframes gaze-line {
		from {
			--gaze-x: -8%;
		}
		to {
			--gaze-x: 108%;
		}
	}

	@keyframes gaze-down {
		from {
			--gaze-y: 15%;
		}
		to {
			--gaze-y: 85%;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.gaze-light {
			animation: none;
			--gaze-x: 60%;
			--gaze-y: 40%;
		}
	}

	.word {
		margin: -1px 0 0 -1.5px;
		padding: 0 1.5px;
		box-sizing: content-box;
	}

	.appear {
		animation: appear 160ms ease-out backwards;
	}

	@keyframes appear {
		from {
			opacity: 0;
			transform: scaleX(0.6);
		}
	}
</style>
