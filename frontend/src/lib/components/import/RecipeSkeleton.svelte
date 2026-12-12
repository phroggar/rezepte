<script lang="ts">
	// The recipe before the AI has written it: shimmering bars in its shape.
	// A part (the title's, the chips', the ingredients' or the steps') stands
	// in for what has not arrived yet; `recipe` is all of them, the empty card.
	let { part }: { part: 'title' | 'chips' | 'ingredients' | 'steps' | 'recipe' } = $props();
	const sk = 'sk block bg-border dark:bg-text/12';
</script>

{#snippet title()}
	<span class="{sk} mt-1 h-4.5 w-[62%] rounded-word"></span>
{/snippet}

{#snippet chips()}
	{#each [64, 96, 54] as width (width)}
		<span class="{sk} h-[22px] rounded-pill" style:width="{width}px"></span>
	{/each}
{/snippet}

{#snippet lines(widths: number[], className: string)}
	<div class={className}>
		{#each widths as width (width)}
			<span class="{sk} my-2.5 h-2.5 rounded-word" style:width="{width}%"></span>
		{/each}
	</div>
{/snippet}

{#if part === 'title'}
	{@render title()}
{:else if part === 'chips'}
	{@render chips()}
{:else if part === 'ingredients'}
	{@render lines([92, 84, 70], 'mt-3')}
{:else if part === 'steps'}
	{@render lines([95, 78], 'mt-4')}
{:else}
	{@render title()}
	<div class="mt-2.5 flex gap-1.5">{@render chips()}</div>
	<!-- A grid, as in the card, so the lines' margins do not collapse. -->
	<div class="grid">
		{@render lines([92, 84, 70], 'mt-3')}
		{@render lines([95, 78], 'mt-4')}
	</div>
{/if}

<style>
	.sk {
		background-image: linear-gradient(
			90deg,
			transparent,
			color-mix(in srgb, var(--color-primary) 22%, transparent),
			transparent
		);
		background-size: 200% 100%;
		animation: shimmer 1.6s linear infinite;
	}

	@keyframes shimmer {
		from {
			background-position: 200% 0;
		}
		to {
			background-position: -200% 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.sk {
			animation: none;
		}
	}
</style>
