<script lang="ts">
	import Import from '@lucide/svelte/icons/import';

	// The top bar's two actions as one ticket: "import" is the stub, "new"
	// the coupon, both of one amber sheet, since two colors read as two
	// buttons that do not belong together. Two slots score the seam, three
	// bridges hold it. A coupon tears loose at the seam under the hand or
	// the focus, and rips off on a press, which is also the touch path.
	// `fold` is how far it has folded to fit: the stub drops its label
	// first, then the coupon. Without `onimport` the coupon stands alone,
	// whole ("New plan").
	interface Props {
		importLabel?: string;
		onimport?: () => void;
		newLabel: string;
		newIcon: typeof Import;
		/** A link for a new recipe; without one, a button calling `onnew`. */
		newHref?: string;
		onnew?: () => void;
		fold?: 0 | 1 | 2;
	}
	let {
		importLabel = '',
		onimport,
		newLabel,
		newIcon: NewIcon,
		newHref,
		onnew,
		fold = 0
	}: Props = $props();
</script>

{#snippet face(Icon: typeof Import, label: string, labeled: boolean)}
	<span class="sheet">
		<Icon class="size-4 shrink-0 overflow-visible" aria-hidden="true" />
		{#if labeled}<span>{label}</span>{/if}
	</span>
{/snippet}

<div class="ticket flex h-10.5 shrink-0 text-body-sm font-semibold whitespace-nowrap">
	{#if onimport}
		<button
			type="button"
			class={['coupon stub', { icon: fold > 0 }]}
			aria-label={fold > 0 ? importLabel : undefined}
			title={fold > 0 ? importLabel : undefined}
			data-import
			onclick={onimport}
			ontouchstart={() => {}}
		>
			{@render face(Import, importLabel, fold === 0)}
		</button>
	{/if}
	<svelte:element
		this={newHref ? 'a' : 'button'}
		role={newHref ? 'link' : 'button'}
		href={newHref}
		type={newHref ? undefined : 'button'}
		class={['coupon main', { icon: fold > 1, solo: !onimport }]}
		aria-label={fold > 1 ? newLabel : undefined}
		title={fold > 1 ? newLabel : undefined}
		data-new
		ontouchstart={() => {}}
		onclick={newHref ? undefined : onnew}
	>
		{@render face(NewIcon, newLabel, fold < 2)}
	</svelte:element>
</div>

<style>
	.ticket {
		/* A slot's half width and its length, the SVG's box in the paper's
		   mask, and where the two start: the bridges above, between and
		   below them are 6.5, 7 and 6.5px of the 42px ticket. */
		--r: 2px;
		--slot: 11px;
		--y1: 6.5px;
		--y2: 24.5px;
		--tilt: 2.5deg;
		/* How far a press throws a coupon: its tilt times `--press`, and
		   `--push` sideways - short enough that an icon-only coupon stays
		   clear of the avatar beside it. */
		--press: 1.7;
		--push: 4px;
	}
	.coupon {
		position: relative;
		display: block;
		height: 100%;
		outline: none;
		-webkit-tap-highlight-color: transparent;
	}
	/* A 48px target on the 42px shape. The coupon itself never moves, only
	   its sheet, so the pointer cannot fall into the gap a tear opens. */
	.coupon::after {
		content: '';
		position: absolute;
		inset: -3px 0;
	}
	.sheet {
		position: relative;
		isolation: isolate;
		display: flex;
		height: 100%;
		align-items: center;
		justify-content: center;
		gap: 8px;
		color: var(--color-primary-foreground);
		transition:
			rotate 220ms var(--ease-glide),
			translate 220ms var(--ease-glide);
	}
	/* The paper: two rounded slots scored along the seam, the seam through
	   their middle, so each half carries its half of both and a tear shows
	   the same rounded notches on either edge; the bridges at the top, the
	   middle and the bottom hold the halves together - no perforation.
	   Each slot is drawn whole, centered on the seam, and the half's own
	   edge cuts it: a cut ending exactly at the edge met the other half's
	   on a fractional pixel and left a hair of paper in the slot. An SVG
	   rather than radial gradients, whose small round ends came out
	   stepped; its box is the slot's, so it is never stretched. On a layer
	   of its own, since a mask on the coupon would cut its target down to
	   the painted shape. */
	.sheet::before {
		--slot-shape: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 4 11'%3E%3Crect width='4' height='11' rx='2'/%3E%3C/svg%3E")
			no-repeat;
		--x: var(--side) calc(-1 * var(--r));
		--size: calc(2 * var(--r)) var(--slot);
		--paper:
			linear-gradient(currentColor 0 0), var(--slot-shape) var(--x) top var(--y1) / var(--size),
			var(--slot-shape) var(--x) top var(--y2) / var(--size);
		content: '';
		position: absolute;
		inset: 0;
		z-index: -1;
		border-radius: inherit;
		background-color: var(--color-primary);
		-webkit-mask: var(--paper);
		-webkit-mask-composite: xor;
		mask: var(--paper);
		mask-composite: exclude;
	}
	.stub .sheet {
		--dir: -1;
		--side: right;
		padding: 0 15px 0 17px;
		border-radius: var(--radius-pill) 0 0 var(--radius-pill);
		transform-origin: 100% 100%;
	}
	/* WebKit snaps a masked layer to whole device pixels: on a seam at a
	   fractional one it dropped the stub's last, part-covered column, and
	   a hairline of ground split the ticket. The sheet's own, unmasked
	   ground fills that column along the bridges, clear of the slots'
	   round ends and under the paper everywhere else. A tear shows the
	   paper's own edge, so it goes while torn. */
	.stub .sheet {
		background: linear-gradient(
				var(--color-primary) calc(var(--y1) - 0.5px),
				transparent 0 calc(var(--y1) + var(--slot) + 0.5px),
				var(--color-primary) 0 calc(var(--y2) - 0.5px),
				transparent 0 calc(var(--y2) + var(--slot) + 0.5px),
				var(--color-primary) 0
			)
			right / 1px 100% no-repeat;
	}
	.main .sheet {
		--dir: 1;
		--side: left;
		padding: 0 21px 0 16px;
		border-radius: 0 var(--radius-pill) var(--radius-pill) 0;
		transform-origin: 0 100%;
	}
	.solo .sheet {
		padding-left: 18px;
		border-radius: var(--radius-pill);
	}
	.solo .sheet::before {
		mask: none;
		-webkit-mask: none;
	}
	/* Nothing to tear from: it only lifts, and gives under a press. */
	.solo {
		--tilt: 0deg;
		--push: 0px;
	}
	/* A short coupon tilts further, or its far end would barely move; a
	   press adds less, or it would hit the avatar. */
	.icon {
		--tilt: 4.5deg;
		--press: 1.2;
	}
	.icon .sheet {
		width: 52px;
		padding: 0;
	}
	.stub.icon .sheet {
		padding-left: 3px;
	}
	.main.icon .sheet {
		padding-right: 3px;
	}
	/* The ring goes round the whole ticket: on the tilted sheet it was a
	   tilted box cutting into the other half. The half-tilt below says
	   which half has the focus. */
	.ticket:has(.coupon:focus-visible) {
		border-radius: var(--radius-pill);
		outline: 2px solid var(--color-primary);
		outline-offset: 3px;
	}

	@media (prefers-reduced-motion: no-preference) {
		.stub:is(:focus-visible, :active) .sheet {
			background: none;
		}
		@media (hover: hover) {
			.stub:hover .sheet {
				background: none;
			}
		}
	}

	/* Torn open, hinged on the bottom of the seam: the top lets go first and
	   the spring swings once past. Back at rest it glides, no swing, so it
	   never bumps into the other half. */
	@media (hover: hover) {
		.coupon:hover .sheet {
			rotate: calc(var(--dir) * var(--tilt));
			translate: calc(var(--dir) * 2px) -2px;
			transition:
				rotate 450ms var(--ease-tear),
				translate 450ms var(--ease-tear);
		}
		/* The import arrow drops into its tray once, the pen taps the page. */
		.stub:hover :global(svg > :nth-child(-n + 2)),
		.main:hover :global(svg > :last-child) {
			animation: nudge 500ms var(--ease-glide) 60ms;
		}
	}
	/* Not while pressed, or a held Space would keep the half-tilt. */
	.coupon:focus-visible:not(:hover, :active) .sheet {
		rotate: calc(var(--dir) * var(--tilt) / 2);
		translate: calc(var(--dir) * 1px) -1px;
		transition:
			rotate 450ms var(--ease-tear),
			translate 450ms var(--ease-tear);
	}
	/* Ripped off on a press, the touch path too; let go, it springs back.
	   The empty touch handlers are what make iOS Safari apply `:active`. */
	.coupon:active .sheet {
		rotate: calc(var(--dir) * var(--tilt) * var(--press));
		translate: calc(var(--dir) * var(--push)) 1px;
		transition-duration: 110ms;
		transition-timing-function: var(--ease-glide);
	}
	.stub {
		--nudge: 0 2.5px;
	}
	.main {
		--nudge: -2px 2px;
	}
	@keyframes nudge {
		40% {
			translate: var(--nudge);
		}
	}

	/* Nothing turns or travels: the paper veils in its own ink instead, as
	   `hover-tint` does on every other control. */
	@media (prefers-reduced-motion: reduce) {
		.sheet,
		.coupon:focus-visible:not(:hover, :active) .sheet,
		.coupon:active .sheet {
			transition: none;
			rotate: none;
			translate: none;
		}
		.coupon :global(svg > *) {
			animation: none !important;
		}
		.coupon:focus-visible .sheet::before,
		.coupon:active .sheet::before {
			background-image: linear-gradient(color-mix(in oklab, currentColor 14%, transparent) 0 0);
		}
		@media (hover: hover) {
			.coupon:hover .sheet {
				rotate: none;
				translate: none;
			}
			.coupon:hover .sheet::before {
				background-image: linear-gradient(color-mix(in oklab, currentColor 14%, transparent) 0 0);
			}
		}
	}
</style>
