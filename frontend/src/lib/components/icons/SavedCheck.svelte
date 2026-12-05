<script lang="ts">
	// Lucide's check with its path turned around, so it draws from the short
	// stroke to the long one, the way `Checkbox` ticks: the mark of a save
	// that went through (`SaveButton`, `EditorBar`) and of a finished scan.
	// It draws as it mounts; `draw` off shows it still, and `delay` holds the
	// drawing back for a caller that hands over first (`ScanScreen`).
	let {
		draw = true,
		delay,
		class: className = 'size-4'
	}: { draw?: boolean; delay?: string; class?: string } = $props();
</script>

<svg
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width="2.8"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	class="shrink-0 {className}"
>
	<path
		d="m4 12 5 5L20 6"
		pathLength="1"
		class="[stroke-dasharray:1] {draw ? 'motion-safe:animate-saved-draw' : ''}"
		style:animation-delay={delay}
	/>
</svg>
