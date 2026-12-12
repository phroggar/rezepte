<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import Button from './Button.svelte';

	/**
	 * What a save attempt left to fix, and a way to the next one; the caller
	 * focuses the next field in `onnext`. It is rendered for the form's whole
	 * life, `count` 0 until a save attempt: the status region has to be in the
	 * page before its text changes, or a screen reader says nothing. The bar
	 * shows while `count > 0`; `class` places it.
	 */
	let {
		count,
		onnext,
		secondary = false,
		class: className = ''
	}: {
		count: number;
		onnext: () => void;
		/** Its button as `secondary`, where a primary submit sits right under it. */
		secondary?: boolean;
		class?: string;
	} = $props();

	const text = $derived(count === 1 ? m.validation_bar_one() : m.validation_bar({ count }));
</script>

<p role="status" class="sr-only">{count > 0 ? text : ''}</p>
{#if count > 0}
	<div class={className}>
		<div
			data-problem-bar
			class="flex items-center justify-between gap-2 rounded-pill border border-popover-border bg-surface-elevated py-2 pr-2 pl-3.5 text-body-sm shadow-card min-[360px]:gap-3 min-[360px]:pl-4.5"
		>
			<!-- Neither breaks: at 320px the bar's gap and padding tighten so
			     the count and the button fit side by side. -->
			<span
				aria-hidden="true"
				class="min-w-0 leading-tight font-bold whitespace-nowrap text-destructive">{text}</span
			>
			<Button
				size="sm"
				variant={secondary ? 'secondary' : 'primary'}
				class="shrink-0 max-[359px]:px-3"
				onclick={onnext}>{count === 1 ? m.validation_bar_show() : m.validation_bar_next()}</Button
			>
		</div>
	</div>
{/if}
