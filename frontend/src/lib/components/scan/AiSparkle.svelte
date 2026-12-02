<script lang="ts">
	import Sparkles from '@lucide/svelte/icons/sparkles';

	// The AI's sparkle: its stroke runs through the AI palette.
	let { class: className = 'size-4' }: { class?: string } = $props();
	const gradient = $props.id();
</script>

<svg aria-hidden="true" class="absolute size-0">
	<defs>
		<linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="2" y1="2" x2="22" y2="22">
			<stop offset="0" class="[stop-color:var(--color-ai-1)]" />
			<stop offset=".35" class="[stop-color:var(--color-ai-2)]" />
			<stop offset=".65" class="[stop-color:var(--color-ai-3)]" />
			<stop offset="1" class="[stop-color:var(--color-ai-4)]" />
		</linearGradient>
	</defs>
</svg>
<Sparkles
	aria-hidden="true"
	class="shrink-0 {className}"
	color="url(#{gradient})"
	strokeWidth={2.2}
/>
