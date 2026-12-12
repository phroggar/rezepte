<script lang="ts">
	import Info from '@lucide/svelte/icons/info';
	import type { HTMLAttributes } from 'svelte/elements';

	// A review's quiet accent line: what changed under it, what it could not read.
	let { class: extra = '', children, ...rest }: HTMLAttributes<HTMLDivElement> = $props();
</script>

<div
	role="status"
	class="flex items-start gap-2.5 rounded-md bg-accent px-3 py-2.5 text-body-sm text-accent-foreground {extra}"
	{...rest}
>
	<Info class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
	<p class="min-w-0 flex-1">{@render children?.()}</p>
</div>
