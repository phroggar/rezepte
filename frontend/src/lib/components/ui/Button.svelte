<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';
	import type { ResolvedPathname } from '$app/types';
	import { Button as BitsButton } from 'bits-ui';
	import AiSparkle from '#lib/components/scan/AiSparkle.svelte';

	type Variant =
		| 'primary'
		| 'secondary'
		| 'accent'
		| 'cancel'
		| 'quiet'
		| 'destructive'
		| 'destructive-quiet'
		| 'success'
		| 'text';
	type Size = 'sm' | 'md' | 'lg';

	let {
		variant = 'primary',
		size = 'md',
		type = 'button',
		disabled = false,
		busy = false,
		href,
		external = false,
		title,
		label,
		ai = false,
		current = false,
		onclick,
		class: className = '',
		ref = $bindable(null),
		children,
		// A trigger's `child` props, for the `<button>`.
		...rest
	}: Omit<
		HTMLButtonAttributes,
		'type' | 'disabled' | 'title' | 'onclick' | 'class' | 'children'
	> & {
		variant?: Variant;
		size?: Size;
		type?: 'button' | 'submit' | 'reset';
		disabled?: boolean;
		/**
		 * The request this button sent is still out: it stays at full
		 * strength (`aria-busy`, not disabled), and a sheen runs through it
		 * over a line that fills along its foot. Reduced motion shows neither;
		 * the caller's label says it then. The caller ignores a second press.
		 */
		busy?: boolean;
		/** Renders an `<a>` styled like the button instead of a `<button>`. Pass
		 * the result of `resolve()` from `$app/paths`, optionally with a query or
		 * a `#anchor`, or another app's `webcal:` address (the calendar feed). */
		href?:
			| ResolvedPathname
			| `${ResolvedPathname}#${string}`
			| `${ResolvedPathname}?${string}`
			| `webcal:${string}`
			| `https://${string}`;
		/** Opens `href` in a new tab. An `https:` address never sends the page as referrer. */
		external?: boolean;
		title?: string;
		/** Accessible name, when the visible text needs more context. */
		label?: string;
		/**
		 * The action can hand its text to the AI. From md a section at the
		 * pill's end, set off by a divider, holds the AI's sparkle on the AI
		 * tint; below md the sparkle leads and the AI palette rings the pill.
		 * Decorative: the button stays one action, and `label` says it.
		 */
		ai?: boolean;
		/** Marks the link as the page being shown (`aria-current="page"`); `href` only. */
		current?: boolean;
		onclick?: (event: MouseEvent) => void;
		class?: string;
		/** The rendered element, for a caller that moves focus to it. */
		ref?: HTMLElement | null;
		children: Snippet;
	} = $props();

	const variantClasses: Record<Variant, string> = {
		primary: 'bg-primary text-primary-foreground',
		secondary: 'border border-border bg-surface text-text',
		// A pale fill like `cancel`'s, so outlined like it in its own tint:
		// unringed, the pill read as a stray patch of surface beside them.
		accent: 'bg-accent text-accent-foreground ring-1 ring-accent-foreground/25 ring-inset',
		// Every cancel or back beside a primary action: the pill's own size in
		// a faint text tint, outlined so it holds on the page and the dialog; the
		// label stays full text, since a dimmed one read as disabled.
		// The outline is an inset ring, not a border, so the pill keeps the
		// width a borderless one has and a full footer row still fits.
		cancel: 'bg-text/6 text-text ring-1 ring-handle ring-inset',
		// The one control at a settings row's end: a pill on the paper, outlined
		// like `cancel` (an inset ring, so no width changes), since the paper
		// alone barely parts from a surface-elevated card in either theme.
		quiet: 'bg-background text-text ring-1 ring-handle ring-inset',
		destructive: 'bg-destructive text-destructive-foreground',
		// Every labeled button that starts a delete, revoke or turn-off:
		// outlined like `cancel` in a destructive tint, so the pale pill holds
		// on the page and the dialog instead of reading as a stray surface.
		'destructive-quiet':
			'bg-destructive-soft text-destructive ring-1 ring-destructive/35 ring-inset',
		// The one clickable success: a done action ("Open recipe" once a scan
		// is done), green and checked like a saved recipe. Its focus ring is
		// green too, so it reads as the same button.
		success:
			'bg-success-foreground text-primary-foreground focus-visible:outline-success-foreground',
		// Not a pill: set by `textClasses`.
		text: ''
	};

	// Below md every button is 44px, the touch floor; from md `sm` is 36px,
	// a settings row's or a dense card's control, and `md` 40px.
	// `lg` is 48px, bumped to 56px on small screens for mobile primary CTAs.
	// A caller's unprefixed h-*, px-* or text-* does not override the size
	// (utilities of one property apply in the stylesheet's order, not the
	// class list's); don't pass them.
	const sizeClasses: Record<Size, string> = {
		sm: 'h-11 px-4 text-body-sm md:h-9',
		md: 'h-11 px-5 text-body-sm md:h-10',
		lg: 'h-12 max-sm:h-14 px-6 text-body'
	};

	// The sheen and the line take the button's text color, which reads on
	// the primary fill in both themes.
	const busyClasses =
		'relative overflow-hidden motion-safe:after:absolute motion-safe:after:inset-0 motion-safe:after:bg-linear-[105deg] motion-safe:after:from-transparent motion-safe:after:from-30% motion-safe:after:via-current/40 motion-safe:after:to-transparent motion-safe:after:to-70% motion-safe:after:bg-size-[220%_100%] motion-safe:after:animate-sheen motion-safe:before:absolute motion-safe:before:inset-x-0 motion-safe:before:bottom-0 motion-safe:before:h-0.75 motion-safe:before:origin-left motion-safe:before:bg-current/50 motion-safe:before:animate-progress';

	// The orange text action, for an action that belongs to a heading or a
	// line of text: semibold, underlined only on hover, in the line's size
	// (`sm` a caption, `md` small body text, `lg` body text).
	// The `::after` grows the target to 44px tall on a phone without moving
	// the line. `busy` dims it instead of the sheen, which needs a pill.
	const textClasses =
		'relative inline-flex items-center gap-1.5 rounded-sm font-semibold whitespace-nowrap text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-busy:opacity-60 max-md:after:absolute max-md:after:inset-x-0 max-md:after:top-1/2 max-md:after:h-11 max-md:after:-translate-y-1/2';

	const textSizes: Record<Size, string> = {
		sm: 'text-caption',
		md: 'text-body-sm',
		lg: 'text-body'
	};

	// A disabled primary turns neutral (below, on the element): at half
	// strength its orange read as a second primary beside a live one.
	// A label never wraps: every size is one line high.
	const classes = $derived(
		variant === 'text'
			? `${textClasses} ${textSizes[size]} ${className}`
			: `${busy ? busyClasses : ''} ${ai ? 'ai-edge relative max-md:px-4 max-[359px]:gap-1.5 max-[359px]:px-3' : ''} inline-flex items-center justify-center gap-2 rounded-pill font-semibold whitespace-nowrap transition hover-tint focus-visible:outline-2 focus-visible:outline-offset-2 ${variant === 'success' ? '' : 'focus-visible:outline-primary'} active:scale-[.98] ${variantClasses[variant]} ${sizeClasses[size]} ${className}`
	);
</script>

{#if href}
	<!-- The prop's type already demands resolve() output; the rule only loses
	     track of it once a `#anchor` may follow. -->
	<!-- eslint-disable svelte/no-navigation-without-resolve -->
	<a
		bind:this={ref}
		{...rest as HTMLAnchorAttributes}
		{href}
		target={external ? '_blank' : undefined}
		rel={href.startsWith('https:') ? 'noreferrer noopener external' : undefined}
		{title}
		{onclick}
		aria-label={label}
		aria-disabled={disabled}
		aria-current={current ? 'page' : undefined}
		tabindex={disabled ? -1 : undefined}
		class="{classes} {disabled ? 'pointer-events-none opacity-50' : ''}"
	>
		{@render children()}
	</a>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
{:else}
	<BitsButton.Root
		bind:ref
		{...rest}
		{type}
		{disabled}
		aria-busy={busy || undefined}
		{title}
		aria-label={label}
		{onclick}
		class="{classes} disabled:pointer-events-none {variant === 'primary'
			? 'disabled:bg-transparent disabled:text-text-muted disabled:ring-1 disabled:ring-border disabled:ring-inset'
			: 'disabled:opacity-50'}"
	>
		{#if ai}<span class="md:hidden"><AiSparkle class="size-5" /></span>{/if}
		{@render children()}
		{#if ai}
			<span
				class="ms-3 -me-5 flex items-center self-stretch rounded-e-pill border-s border-border bg-linear-135 from-ai-1/12 via-ai-3/14 to-ai-4/12 px-3 max-md:hidden"
			>
				<AiSparkle />
			</span>
		{/if}
	</BitsButton.Root>
{/if}

<style>
	/* The AI palette as a thin ring over the pill's border, below md. */
	@media (width < 48rem) {
		:global(.ai-edge)::before {
			content: '';
			position: absolute;
			inset: -1px;
			padding: 1.5px;
			border-radius: inherit;
			background: conic-gradient(from 200deg, var(--ai-palette));
			mask:
				linear-gradient(black 0 0) content-box exclude,
				linear-gradient(black 0 0);
			pointer-events: none;
		}
	}
</style>
