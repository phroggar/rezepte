<script lang="ts">
	import StarIcon from '#lib/components/icons/StarIcon.svelte';
	import { toast } from 'svelte-sonner';
	import { setFavorite } from '#lib/api/recipes.js';
	import { m } from '#lib/paraglide/messages.js';

	let {
		id,
		active = $bindable(false)
	}: {
		id: string;
		active?: boolean;
	} = $props();

	let busy = $state(false);
	let star = $state<StarIcon>();

	// Optimistic with rollback: the star must feel instant, and a failed
	// request must not leave a lie on screen. `preventDefault`/`stopPropagation`
	// matter wherever this sits inside a link - without them a click here
	// would also navigate.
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

<!-- 44px on a phone, the floor for an action there; 36px from md up. A
     toggle: the name stays, `aria-pressed` carries the state. A card shows
     a favorite's star without this button (RecipeCard). -->
<!-- eslint-disable-next-line design/raw-button-look -- an icon toggle on a cover, sized to its host rather than to a button size -->
<button
	type="button"
	onclick={toggle}
	aria-pressed={active}
	aria-label={m.recipe_favorite()}
	class="relative inline-flex size-11 items-center justify-center rounded-pill bg-surface hover-tint shadow-card transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary desk:size-9"
>
	<StarIcon
		bind:this={star}
		class="size-5 {active ? 'fill-primary text-primary' : 'text-text-muted'}"
	/>
</button>
