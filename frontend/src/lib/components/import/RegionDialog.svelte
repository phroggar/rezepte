<script lang="ts">
	import PageMat from './PageMat.svelte';
	import { untrack } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { prefersReducedMotion } from 'svelte/motion';
	import { SvelteMap } from 'svelte/reactivity';
	import { Dialog } from 'bits-ui';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import BaseDialog from '#lib/components/ui/BaseDialog.svelte';
	import BottomSheet from '#lib/components/ui/BottomSheet.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import DialogActions from '#lib/components/ui/DialogActions.svelte';
	import { narrow } from '#lib/ui/narrow.js';
	import { m } from '#lib/paraglide/messages.js';
	import {
		pushEdges,
		isWhole,
		layout,
		pan,
		regionOf,
		toggleZoom,
		WHOLE,
		zoomAt,
		type Box,
		type Edges,
		type Region,
		type View
	} from '#lib/scan/region.js';

	// The part of a scanned page that is read, framed as in a phone's photo
	// crop: the frame's edges and corners move it, a pinch, the wheel or a
	// double tap zooms the photo under it, a drag pans the photo. A frame let
	// go after an edge drag settles back to the middle, the photo zoomed to
	// match, so the next move has room. Pointer events on a `touch-none`
	// stage: the sheet's own pull lives on its grip and never sees them.
	let {
		open = $bindable(false),
		src,
		ratio,
		region,
		number,
		onapply
	}: {
		open?: boolean;
		/** The page's prepared photo. */
		src: string;
		/** Its width over its height. */
		ratio: number;
		/** The region it has; null for the whole page. */
		region: Region | null;
		/** The page's number, for its name. */
		number: number;
		/** Apply: the framed region, null for the whole page. */
		onapply: (region: Region | null) => void;
	} = $props();

	const uid = $props.id();

	let stageEl = $state<HTMLElement>();
	let sw = $state(0);
	let sh = $state(0);
	// Room around the frame for its handles' half that reaches out.
	const pad = $derived(narrow.current ? 22 : 28);
	const stage = $derived({ w: sw, h: sh, pad });

	let view = $state<View>({ s: 0, x: 0, y: 0 });
	let frame = $state<Box>({ l: 0, t: 0, w: 0, h: 0 });
	let ready = $state(false);
	/** A settle, a double tap or a reset glides; a finger's move follows at once. */
	let gliding = $state(false);
	let active = $state<'pan' | 'edge' | null>(null);
	/** The region as last let go: what the live line says. */
	let said = $state<Region>(WHOLE);

	let start: Region = WHOLE;
	$effect.pre(() => {
		if (!open) return;
		untrack(() => {
			start = region ?? WHOLE;
			ready = false;
			active = null;
		});
		// Closed, no glide, line or settle left to land on the next opening.
		return () => [glideTimer, sayTimer, settleTimer].forEach((t) => clearTimeout(t));
	});
	// Laid out once the stage is measured, and again when it changes size,
	// keeping the region it frames.
	$effect(() => {
		if (!open || !sw || !sh) return;
		const st = { w: sw, h: sh, pad };
		untrack(() => {
			const r = ready ? regionOf(view, frame, ratio) : start;
			({ view, frame } = layout(r, ratio, st));
			said = r;
			ready = true;
		});
	});

	const current = $derived(regionOf(view, frame, ratio));
	const whole = $derived(isWhole(current));

	let glideTimer: ReturnType<typeof setTimeout> | undefined;
	function glide(change: () => void) {
		clearTimeout(glideTimer);
		gliding = !prefersReducedMotion.current;
		change();
		if (gliding) glideTimer = setTimeout(() => (gliding = false), 320);
	}
	function still() {
		clearTimeout(glideTimer);
		gliding = false;
	}

	/** The frame back in the middle, as large as the stage allows. */
	function settle() {
		const settled = layout(regionOf(view, frame, ratio), ratio, stage);
		glide(() => ({ view, frame } = settled));
	}

	let sayTimer: ReturnType<typeof setTimeout> | undefined;
	function say(later = false) {
		clearTimeout(sayTimer);
		if (later) sayTimer = setTimeout(() => (said = regionOf(view, frame, ratio)), 400);
		else said = regionOf(view, frame, ratio);
	}

	// --- Pointer: one finger pans, two pinch, an edge or a corner moves the frame.
	type Point = { x: number; y: number };
	const pointers = new SvelteMap<number, Point>();
	let gesture:
		| { kind: 'pan' }
		| { kind: 'pinch'; dist: number; mid: Point }
		| { kind: 'edge'; edges: Edges; at: Point; from: Box; fromView: View }
		| null = null;
	let tap: (Point & { t: number; moved: boolean }) | null = null;
	let lastTap: (Point & { t: number }) | null = null;

	const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
	const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
	function local(event: { clientX: number; clientY: number }): Point {
		const box = stageEl?.getBoundingClientRect();
		return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
	}

	function down(event: PointerEvent) {
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		stageEl?.setPointerCapture(event.pointerId);
		const p = local(event);
		pointers.set(event.pointerId, p);
		still();
		if (pointers.size === 1) {
			gesture = { kind: 'pan' };
			active = 'pan';
			tap = { ...p, t: event.timeStamp, moved: false };
		} else if (pointers.size === 2 && gesture?.kind !== 'edge') {
			const [a, b] = [...pointers.values()];
			gesture = { kind: 'pinch', dist: dist(a, b), mid: mid(a, b) };
			tap = null;
		}
	}

	function edgeDown(event: PointerEvent, edges: Edges) {
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		event.stopPropagation();
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		const p = local(event);
		pointers.set(event.pointerId, p);
		still();
		gesture = { kind: 'edge', edges, at: p, from: frame, fromView: view };
		active = 'edge';
		tap = null;
	}

	function move(event: PointerEvent) {
		const last = pointers.get(event.pointerId);
		if (!gesture || !last) return;
		const p = local(event);
		pointers.set(event.pointerId, p);
		if (gesture.kind === 'edge') {
			// Pushed into the pad, the edge zooms the photo out (see pushEdges).
			({ frame, view } = pushEdges(
				gesture.from,
				gesture.fromView,
				ratio,
				stage,
				gesture.edges,
				p.x - gesture.at.x,
				p.y - gesture.at.y
			));
			return;
		}
		if (tap && dist(p, tap) > 8) tap.moved = true;
		if (gesture.kind === 'pan' && pointers.size === 1) {
			view = pan(view, frame, ratio, stage, p.x - last.x, p.y - last.y);
		} else if (gesture.kind === 'pinch' && pointers.size >= 2) {
			const [a, b] = [...pointers.values()];
			const d = dist(a, b);
			const c = mid(a, b);
			const zoomed = zoomAt(view, frame, ratio, stage, d / gesture.dist, c.x, c.y);
			view = pan(zoomed, frame, ratio, stage, c.x - gesture.mid.x, c.y - gesture.mid.y);
			gesture = { kind: 'pinch', dist: d, mid: c };
		}
	}

	function up(event: PointerEvent) {
		if (!pointers.delete(event.pointerId)) return;
		const g = gesture;
		if (g?.kind === 'edge') {
			pointers.clear();
			gesture = null;
			active = null;
			settle();
			say();
			return;
		}
		// A pinch that lifts one finger goes on as a pan with the other.
		if (pointers.size === 1) {
			gesture = { kind: 'pan' };
			return;
		}
		if (pointers.size) return;
		gesture = null;
		active = null;
		const p = local(event);
		if (event.type === 'pointerup' && tap && !tap.moved && event.timeStamp - tap.t < 300) {
			if (lastTap && event.timeStamp - lastTap.t < 350 && dist(p, lastTap) < 30) {
				glide(() => (view = toggleZoom(view, frame, ratio, stage, p.x, p.y)));
				lastTap = null;
			} else {
				lastTap = { ...p, t: event.timeStamp };
			}
		}
		tap = null;
		say();
	}

	// The wheel zooms at the pointer; a trackpad's pinch is a wheel with
	// ctrlKey, finer steps, so it zooms faster per step.
	const wheel: Attachment<HTMLElement> = (node) => {
		const on = (event: WheelEvent) => {
			event.preventDefault();
			still();
			const dy = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
			const p = local(event);
			view = zoomAt(
				view,
				frame,
				ratio,
				stage,
				Math.exp(-dy * (event.ctrlKey ? 0.01 : 0.002)),
				p.x,
				p.y
			);
			say(true);
		};
		node.addEventListener('wheel', on, { passive: false });
		return () => node.removeEventListener('wheel', on);
	};

	// --- Keys: arrows pan, + and - zoom; on an edge, Shift and the arrows
	// along it move it, as do the arrows alone (it is a slider).
	let settleTimer: ReturnType<typeof setTimeout> | undefined;
	const ARROWS: Record<string, [number, number]> = {
		ArrowLeft: [-1, 0],
		ArrowRight: [1, 0],
		ArrowUp: [0, -1],
		ArrowDown: [0, 1]
	};
	function key(event: KeyboardEvent) {
		const side = (event.target as HTMLElement).dataset.edge as keyof Edges | undefined;
		if (event.key in ARROWS) {
			const [dx, dy] = ARROWS[event.key];
			const along = side && (side === 'top' || side === 'bottom' ? dy !== 0 : dx !== 0);
			event.preventDefault();
			still();
			if (along) {
				({ frame, view } = pushEdges(
					frame,
					view,
					ratio,
					stage,
					{ [side]: true },
					dx * 0.02 * ratio * view.s,
					dy * 0.02 * view.s
				));
				// Settled once the keys rest, so the frame does not run off under them.
				clearTimeout(settleTimer);
				settleTimer = setTimeout(settle, 700);
			} else {
				// The region moves the arrow's way: the photo the other.
				const step = (event.shiftKey ? 0.25 : 0.1) * Math.min(frame.w, frame.h);
				view = pan(view, frame, ratio, stage, -dx * step, -dy * step);
			}
			say(true);
		} else if (event.key === '+' || event.key === '=' || event.key === '-') {
			event.preventDefault();
			still();
			const factor = event.key === '-' ? 0.8 : 1.25;
			view = zoomAt(
				view,
				frame,
				ratio,
				stage,
				factor,
				frame.l + frame.w / 2,
				frame.t + frame.h / 2
			);
			say(true);
		}
	}

	function reset() {
		if (whole) return;
		glide(() => ({ view, frame } = layout(WHOLE, ratio, stage)));
		say();
		stageEl?.focus();
	}

	function apply() {
		onapply(whole ? null : current);
		open = false;
	}

	const pct = (v: number) => Math.round(v * 100);
	const where = $derived(
		m.scan_region_position({
			left: pct(said.x),
			top: pct(said.y),
			width: pct(said.w),
			height: pct(said.h)
		})
	);

	// The handles: a bar on each edge's middle and a bracket at each corner,
	// each inside a hit area at least 44px across.
	const HIT = 44;
	const edges = $derived([
		{
			side: 'top' as const,
			label: m.scan_region_edge_top(),
			now: pct(current.y),
			orientation: 'vertical' as const
		},
		{
			side: 'bottom' as const,
			label: m.scan_region_edge_bottom(),
			now: pct(current.y + current.h),
			orientation: 'vertical' as const
		},
		{
			side: 'left' as const,
			label: m.scan_region_edge_left(),
			now: pct(current.x),
			orientation: 'horizontal' as const
		},
		{
			side: 'right' as const,
			label: m.scan_region_edge_right(),
			now: pct(current.x + current.w),
			orientation: 'horizontal' as const
		}
	]);
	function edgeBox(side: keyof Edges) {
		const { l, t, w, h } = frame;
		// Along the edge, the corners' hit areas take its ends.
		const span = (n: number) => Math.max(0, n - HIT);
		if (side === 'top' || side === 'bottom')
			return {
				left: l + HIT / 2,
				top: (side === 'top' ? t : t + h) - HIT / 2,
				width: span(w),
				height: HIT
			};
		return {
			left: (side === 'left' ? l : l + w) - HIT / 2,
			top: t + HIT / 2,
			width: HIT,
			height: span(h)
		};
	}
	const corners = [
		{ edges: { top: true, left: true }, x: 0, y: 0, cursor: 'cursor-nwse-resize' },
		{ edges: { top: true, right: true }, x: 1, y: 0, cursor: 'cursor-nesw-resize' },
		{ edges: { bottom: true, left: true }, x: 0, y: 1, cursor: 'cursor-nesw-resize' },
		{ edges: { bottom: true, right: true }, x: 1, y: 1, cursor: 'cursor-nwse-resize' }
	];

	const motion = $derived(
		gliding ? 'transition-[left,top,width,height,transform] duration-300 ease-glide' : ''
	);
</script>

{#snippet head()}
	<Dialog.Title class="font-display text-heading font-medium">
		{m.scan_region_title({ number })}
	</Dialog.Title>
	<Dialog.Description id="{uid}-help" class="mt-1 text-caption text-text-muted">
		{m.scan_region_help()}
	</Dialog.Description>
{/snippet}

<!-- Never disabled and never hidden: a press that makes it moot keeps the
     focus, and the foot keeps its shape. -->
{#snippet whole_page(cls: string)}
	<Button
		variant="ghost"
		class="aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent {cls}"
		aria-disabled={whole}
		onclick={reset}
	>
		<RotateCcw class="size-4" aria-hidden="true" />
		{m.scan_region_whole()}
	</Button>
{/snippet}

{#snippet stageBox(cls: string, height?: number)}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
	<div
		bind:this={stageEl}
		bind:clientWidth={sw}
		bind:clientHeight={sh}
		role="application"
		tabindex="0"
		aria-label={m.scan_region_stage({ number })}
		aria-describedby="{uid}-help {uid}-keys"
		data-region-stage
		style:height={height ? `${height}px` : undefined}
		class="relative touch-none overflow-hidden bg-lightbox select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-lightbox-primary {active ===
		'pan'
			? 'cursor-grabbing'
			: 'cursor-grab'} {cls}"
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={up}
		onkeydown={key}
		{@attach wheel}
	>
		<PageMat {src} />
		{#if ready}
			<img
				{src}
				alt=""
				draggable="false"
				class="pointer-events-none absolute top-0 left-0 max-w-none origin-top-left [-webkit-user-drag:none] {motion}"
				style:width="{ratio * view.s}px"
				style:height="{view.s}px"
				style:transform="translate3d({view.x}px, {view.y}px, 0)"
			/>
			<!-- The frame: what lies outside it dims, thirds show while it moves. -->
			<div
				data-region-frame
				aria-hidden="true"
				class="pointer-events-none absolute shadow-[0_0_0_9999px_color-mix(in_srgb,var(--color-lightbox)_62%,transparent)] outline-1 outline-lightbox-foreground/85 {motion}"
				style:left="{frame.l}px"
				style:top="{frame.t}px"
				style:width="{frame.w}px"
				style:height="{frame.h}px"
			>
				<div
					class="absolute inset-0 transition-opacity duration-200 motion-reduce:transition-none {active
						? 'opacity-100'
						: 'opacity-0'}"
				>
					{#each [1, 2] as n (n)}
						<i
							class="absolute inset-y-0 w-px bg-lightbox-foreground/40"
							style:left="{(n * 100) / 3}%"
						></i>
						<i
							class="absolute inset-x-0 h-px bg-lightbox-foreground/40"
							style:top="{(n * 100) / 3}%"
						></i>
					{/each}
				</div>
				{#each corners as c (c.cursor + c.x + c.y)}
					<i
						class="absolute size-5 border-lightbox-foreground {c.y
							? 'bottom-[-3px] border-b-4'
							: 'top-[-3px] border-t-4'} {c.x
							? 'right-[-3px] border-r-4'
							: 'left-[-3px] border-l-4'}"
					></i>
				{/each}
			</div>
			{#each edges as e (e.side)}
				{@const box = edgeBox(e.side)}
				{@const across = e.side === 'top' || e.side === 'bottom'}
				<div
					data-edge={e.side}
					role="slider"
					tabindex="0"
					aria-label={e.label}
					aria-orientation={e.orientation}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={e.now}
					aria-valuetext="{e.now} %"
					class="group absolute grid place-items-center outline-none {across
						? 'cursor-ns-resize'
						: 'cursor-ew-resize'} {motion}"
					style:left="{box.left}px"
					style:top="{box.top}px"
					style:width="{box.width}px"
					style:height="{box.height}px"
					onpointerdown={(ev) => edgeDown(ev, { [e.side]: true })}
				>
					<i
						class="block rounded-pill bg-lightbox-foreground shadow-[0_1px_6px_color-mix(in_srgb,var(--color-lightbox)_55%,transparent)] transition-[background-color,scale] group-focus-visible:bg-lightbox-primary group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-lightbox-primary {across
							? 'h-1.5 w-10'
							: 'h-10 w-1.5'} {active === 'edge' ? '' : 'group-hover:scale-110'}"
					></i>
				</div>
			{/each}
			{#each corners as c (c.cursor + c.x + c.y)}
				<div
					aria-hidden="true"
					class="absolute {c.cursor} {motion}"
					style:left="{frame.l + c.x * frame.w - HIT / 2}px"
					style:top="{frame.t + c.y * frame.h - HIT / 2}px"
					style:width="{HIT}px"
					style:height="{HIT}px"
					onpointerdown={(ev) => edgeDown(ev, c.edges)}
				></div>
			{/each}
		{/if}
	</div>
	<p id="{uid}-keys" class="sr-only">{m.scan_region_keys()}</p>
	<p data-region-position class="sr-only" aria-live="polite">{where}</p>
{/snippet}

{#if narrow.current}
	<!-- As tall as the page needs, never taller: the sheet holds no dead
	     space under a landscape page. The grip and a tap outside cancel. -->
	<BottomSheet bind:open closeLabel={m.common_close()} tall>
		<div data-sheet-body class="flex min-h-0 flex-1 flex-col px-5 pb-4">
			{@render head()}
			{@render stageBox(
				'mt-3.5 min-h-48 max-h-[calc(92dvh-16rem)] shrink-0 rounded-3xl',
				sw ? (sw - 2 * pad) / ratio + 2 * pad : 320
			)}
		</div>
		<div class="flex gap-3 border-t border-border px-5 pt-3.5 pb-5">
			{@render whole_page('shrink-0')}
			<Button class="min-w-0 flex-1" onclick={apply}>{m.scan_region_apply()}</Button>
		</div>
	</BottomSheet>
{:else}
	<BaseDialog
		bind:open
		wide
		onOpenAutoFocus={(e) => {
			e.preventDefault();
			stageEl?.focus();
		}}
	>
		{@render head()}
		{@render stageBox('mt-5 h-[clamp(18rem,calc(100dvh-16rem),38rem)] rounded-2xl')}
		<div class="mt-5 flex items-center gap-3 border-t border-border pt-4">
			{@render whole_page('-ml-3')}
			<DialogActions class="ml-auto">
				<Button variant="ghost" onclick={() => (open = false)}>{m.common_cancel()}</Button>
				<Button onclick={apply}>{m.scan_region_apply()}</Button>
			</DialogActions>
		</div>
	</BaseDialog>
{/if}
