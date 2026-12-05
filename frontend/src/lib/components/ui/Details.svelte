<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Info from '@lucide/svelte/icons/info';

	let {
		summary,
		items,
		class: className = ''
	}: {
		/** The quiet row that opens it: a short question or label, never a sentence. */
		summary: string;
		/** One short line each; the open body lists them. */
		items: string[];
		class?: string;
	} = $props();
</script>

<!-- The app's one "more information" disclosure: closed by default, so the
     explanation is there for whoever asks and noise for nobody else. Native
     <details>, so the open state, the keys and what a screen reader says come
     from the browser. The info icon marks it as more information wherever it
     sits; the bullets stand in the icon's column, under it. -->
<details class="group {className}">
	<summary
		class="-ml-2.5 inline-flex h-9 cursor-pointer list-none items-center gap-2 rounded-pill hover-tint px-2.5 text-body-sm font-semibold text-text-muted transition-colors select-none hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none max-md:h-11 [&::-webkit-details-marker]:hidden"
	>
		<Info class="size-4 shrink-0" aria-hidden="true" />
		{summary}
		<ChevronDown
			class="size-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
			aria-hidden="true"
		/>
	</summary>
	<ul class="mt-1 space-y-1.5 text-body-sm text-text-muted">
		{#each items as item (item)}
			<li class="flex gap-2">
				<span class="flex h-[1lh] w-4 shrink-0 items-center justify-center" aria-hidden="true">
					<span class="size-1 rounded-full bg-text-muted"></span>
				</span>
				{item}
			</li>
		{/each}
	</ul>
</details>
