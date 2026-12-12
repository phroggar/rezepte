<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { RowFields } from '#lib/recipe/form.js';

	let {
		value,
		named = true,
		note
	}: {
		value: RowFields;
		/** Leave the name out where the verb already says it and it stays the same. */
		named?: boolean;
		/** The note as drawn, where it differs from the plain text (a review's word diff). */
		note?: Snippet;
	} = $props();

	const amount = $derived([value.quantity, value.unit].filter((part) => part.trim()).join(' '));
</script>

<!-- An ingredient or item as a review row reads it: the name, the amount and
     unit kept together on one line ("about 100 g" never leaves "g" alone),
     the note muted. -->
{#if named}<b class="font-semibold">{value.name}</b>{/if}{#if amount}{named ? ' ' : ''}<span
		class="whitespace-nowrap">{amount}</span
	>{/if}{#if value.note}<span class="text-text-muted"
		>{named || amount ? ', ' : ''}{#if note}{@render note()}{:else}{value.note}{/if}</span
	>{/if}
