<script lang="ts">
	import StarIcon from '#lib/components/icons/StarIcon.svelte';
	import { toast } from 'svelte-sonner';
	import { setFavorite } from '#lib/api/recipes.js';
	import { m } from '#lib/paraglide/messages.js';

	let {
		id,
		active = $bindable(false),
		card = false
	}: {
		id: string;
		active?: boolean;
		/** The chip in a card's top-right corner, concentric with the corner
		 * (see RecipeCard): 24px with a 14px star on a phone, 30px with an 18px
		 * star in the desktop look. The card lays the chip's ground. */
		card?: boolean;
	} = $props();

	let busy = $state(false);
	let star = $state<StarIcon>();

	// Optimistic with rollback: the star must feel instant, and a failed
	// request must not leave a lie on screen. `preventDefault`/`stopPropagation`
	// matter wherever this sits inside (or, on the card, visually over) a link -
	// without them a click here would also navigate.
	async function toggle(event: MouseEvent) {
		event.preventDefault();
		event.stopPropagation();
		if (busy) {
			return;
		}
		const previous = active;
		active = !active;
		if (active) {
			star?.play();
		}
		busy = true;
		try {
			await setFavorite(id, active);
		} catch {
			active = previous;
			toast.error(m.recipe_favorite_error());
		} finally {
			busy = false;
		}
	}
</script>

<!-- 44px on a phone, the floor for an action there; 36px from md up. On a
     card the chip is smaller and its `::after` grows the target to 44px
     below `md`, whichever look the card has there. A toggle: the name
     stays, `aria-pressed` carries the state. -->
<!-- eslint-disable-next-line design/raw-button-look -- an icon toggle on a card or cover, sized to its host rather than to a button size -->
<button
	type="button"
	onclick={toggle}
	aria-pressed={active}
	aria-label={m.recipe_favorite()}
	class="relative inline-flex items-center justify-center rounded-pill hover-tint transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary {card
		? 'size-6 after:absolute after:-inset-2.5 md:after:hidden desk:size-7.5 desk:after:-inset-2 roomy:size-9 roomy:after:-inset-1'
		: 'size-11 bg-surface shadow-card desk:size-9'}"
>
	<StarIcon
		bind:this={star}
		class="{card ? 'size-3.5 desk:size-4.5 roomy:size-5' : 'size-5'} {active
			? 'fill-primary text-primary'
			: 'text-text-muted'}"
	/>
</button>
