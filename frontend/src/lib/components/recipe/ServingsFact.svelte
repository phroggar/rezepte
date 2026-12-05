<script lang="ts">
	import Minus from '@lucide/svelte/icons/minus';
	import Button from '#lib/components/ui/Button.svelte';
	import Plus from '@lucide/svelte/icons/plus';
	import { formatServings } from '#lib/recipe/format.js';
	import { SERVINGS_MAX, SERVINGS_MIN } from '#lib/recipe/servings.js';
	import type { Servings } from '#lib/recipe/servings.svelte.js';
	import { m } from '#lib/paraglide/messages.js';

	let { servings }: { servings: Servings } = $props();

	let more = $state<HTMLButtonElement>();
	const atMin = $derived(servings.value <= SERVINGS_MIN);
	const atMax = $derived(servings.value >= SERVINGS_MAX);

	// The boundary buttons only announce `aria-disabled` and keep focus (see
	// `ServingsStepper`); a click there is a no-op, since `set` clamps.

	function reset() {
		servings.reset();
		more?.focus();
	}

	const button =
		'relative inline-flex size-9 shrink-0 items-center justify-center rounded-full border transition hover-tint after:absolute after:-inset-1.25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-disabled:pointer-events-none aria-disabled:opacity-40';
</script>

<!-- The time cells' anatomy: a value line over a label line, always both, so
     nothing moves when the label turns into "Back to …". Each line stacks its
     widest form in one grid cell, so the column never changes width. -->
<div
	role="group"
	aria-label={m.recipe_servings()}
	class="flex w-full items-center justify-center gap-3"
>
	<button
		type="button"
		aria-label={m.servings_decrease()}
		aria-disabled={atMin}
		onclick={() => servings.set(servings.value - 1)}
		class="{button} border-border text-text"
	>
		<Minus class="size-4" aria-hidden="true" />
	</button>
	<div class="flex flex-col items-center">
		<span
			class="grid font-display text-card font-semibold whitespace-nowrap tabular-nums *:col-start-1 *:row-start-1 *:text-center"
			aria-live="polite"
		>
			<span class="invisible" aria-hidden="true">{formatServings(88)}</span>
			<span>{formatServings(servings.value)}</span>
		</span>
		<span class="grid h-5 text-caption *:col-start-1 *:row-start-1 *:text-center">
			<span
				class="text-text-muted {servings.scaled ? 'invisible' : ''}"
				aria-hidden={servings.scaled}
			>
				{m.servings_as_written()}
			</span>
			<Button
				variant="text"
				size="sm"
				tabindex={servings.scaled ? 0 : -1}
				aria-hidden={!servings.scaled}
				label={m.servings_back_to_name({ servings: formatServings(servings.base) })}
				onclick={reset}
				class="justify-self-center {servings.scaled ? '' : 'invisible'}"
			>
				{m.servings_back_to({ count: servings.base })}
			</Button>
		</span>
	</div>
	<button
		bind:this={more}
		type="button"
		aria-label={m.servings_increase()}
		aria-disabled={atMax}
		onclick={() => servings.set(servings.value + 1)}
		class="{button} border-primary bg-primary text-primary-foreground"
	>
		<Plus class="size-4" aria-hidden="true" />
	</button>
</div>
