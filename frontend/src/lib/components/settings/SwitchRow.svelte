<script lang="ts">
	import type { ClassValue } from 'svelte/elements';
	import Switch from '#lib/components/ui/Switch.svelte';

	// A setting's title and hint, with the switch that turns it on beside them.
	let {
		title,
		hint,
		checked,
		onchange,
		disabled = false,
		nested = false,
		class: className
	}: {
		title: string;
		hint: string;
		checked: boolean;
		onchange: (checked: boolean) => void;
		disabled?: boolean;
		// A child setting under another: a plain title, a tighter hint.
		nested?: boolean;
		class?: ClassValue;
	} = $props();

	const hintId = $props.id();
</script>

<div class={['flex items-start justify-between gap-4', className]}>
	<!-- Only the text dims; the disabled switch dims itself. -->
	<div class={['min-w-0', disabled && 'opacity-50']}>
		<p class={['text-body', !nested && 'font-semibold']}>{title}</p>
		<p
			id={hintId}
			class={['max-w-[60ch] text-caption text-text-muted', nested ? 'mt-0.5' : 'mt-1']}
		>
			{hint}
		</p>
	</div>
	<Switch {checked} {disabled} label={title} describedby={hintId} {onchange} />
</div>
