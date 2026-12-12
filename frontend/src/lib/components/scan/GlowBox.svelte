<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	// The box beside the stage: the AI glow's rim around a clipping card while
	// an AI works there, else a border in the rim's place, so the box's edge
	// stays level with the photo's frame. Its content scrolls inside.
	let {
		glow,
		class: className = '',
		children,
		...rest
	}: HTMLAttributes<HTMLDivElement> & { glow: boolean; children: Snippet } = $props();
</script>

<div
	{...rest}
	class="flex rounded-2xl {glow
		? 'ai-glow p-[2.5px]'
		: 'border border-border bg-surface-elevated p-[1.5px]'} {className}"
>
	<div
		class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[calc(var(--radius-2xl)-2.5px)] bg-surface-elevated"
	>
		{@render children()}
	</div>
</div>
