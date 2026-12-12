<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { formatClock } from '#lib/recipe/timers.js';

	// How long the model has worked, counting up; done, what it took, frozen
	// as "in 0:41". A quiet figure at the end of an AI wait's status line.
	let { seconds, done = false }: { seconds: number; done?: boolean } = $props();

	const time = $derived(formatClock(seconds * 1000));
</script>

<span
	class="shrink-0 font-mono text-caption whitespace-nowrap text-text-muted tabular-nums"
	data-ai-clock={done ? 'done' : 'running'}
	><span aria-hidden="true">{done ? m.ai_clock_done({ time }) : time}</span><span class="sr-only"
		>{done ? m.ai_clock_took({ time }) : m.ai_clock_running({ time })}</span
	></span
>
