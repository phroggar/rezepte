<script lang="ts" module>
	/** A small pill's 44px hit: an `::after` 44px tall around its middle,
	 * without moving a pixel of the pill. The inline heart and the recipe
	 * page's public-link chip use it. */
	export const HIT44 =
		'relative after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2';
</script>

<script lang="ts">
	import Heart from '@lucide/svelte/icons/heart';
	import HeartIcon from '#lib/components/icons/HeartIcon.svelte';
	import { toast } from 'svelte-sonner';
	import { setTasty } from '#lib/api/recipes.js';
	import { m } from '#lib/paraglide/messages.js';

	let {
		id,
		active = $bindable(false),
		count = $bindable(0),
		readonly = false,
		onchange
	}: {
		id: string;
		active?: boolean;
		count?: number;
		/** Shows the count and cannot be pressed: the author's own recipe,
		 * where the service refuses the mark. */
		readonly?: boolean;
		/** Called once a change has been saved, with the new state. */
		onchange?: (active: boolean) => void;
	} = $props();

	let busy = $state(false);
	let heart = $state<HeartIcon>();
	// `$props.id()` only runs as its own top-level declaration.
	const uid = $props.id();
	const countId = `${uid}-count`;

	const countLabel = $derived(
		count === 0
			? m.recipe_tasty_none()
			: count === 1
				? m.recipe_tasty_count_one()
				: m.recipe_tasty_count({ count })
	);

	// Optimistic with rollback, like FavoriteStar: the heart must feel
	// instant, and a failed request must not leave a lie on screen. The
	// count moves with it, since it is the one number everyone else sees.
	async function toggle(event: MouseEvent) {
		event.preventDefault();
		event.stopPropagation();
		if (busy) {
			return;
		}
		const previous = active;
		active = !active;
		count += active ? 1 : -1;
		if (active) {
			heart?.play();
		}
		busy = true;
		try {
			await setTasty(id, active);
			onchange?.(active);
		} catch {
			active = previous;
			count += previous ? 1 : -1;
			toast.error(m.recipe_tasty_error());
		} finally {
			busy = false;
		}
	}

	// A word in the recipe byline (the card shows only the count, see
	// RecipeCard): the heart and the count, or the word "Tasty" before
	// anyone marked it, in the line's text. The line is text-sized: `HIT44`
	// is the hit, grown sideways to 44px for "♥ 2": into the dot's 20px box
	// on the left, and on the right to 2px short of the faces.
	const pill = `${HIT44} gap-1.5 after:-right-1.5 after:-left-2.5 text-body text-text-muted [&_svg]:size-4.5`;
</script>

{#if readonly}
	<span title={countLabel} class="inline-flex items-center rounded-pill {pill}">
		<Heart class="fill-primary text-primary" aria-hidden="true" />
		<span aria-hidden="true" class="font-semibold text-text">{count}</span>
		<span class="sr-only">{countLabel}</span>
	</span>
{:else}
	<!-- The count sits inside the button rather than beside it, so one tap
	     target carries both and the pill mirrors the star's circle. A toggle:
	     the name stays, `aria-pressed` carries the state. -->
	<button
		type="button"
		onclick={toggle}
		aria-pressed={active}
		aria-label={m.recipe_tasty()}
		aria-describedby={countId}
		title={countLabel}
		class="inline-flex items-center rounded-pill transition hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary {pill}"
	>
		<HeartIcon bind:this={heart} class={active ? 'fill-primary text-primary' : ''} />
		{#if count > 0}
			<span aria-hidden="true" class="font-semibold text-text">{count}</span>
		{:else}
			<span aria-hidden="true">{m.recipe_tasty()}</span>
		{/if}
		<span id={countId} class="sr-only">{countLabel}</span>
	</button>
{/if}
