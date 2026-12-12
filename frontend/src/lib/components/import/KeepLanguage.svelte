<script lang="ts">
	import Switch from '#lib/components/ui/Switch.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { keepLanguage, rememberKeepLanguage } from '#lib/scan/pages.svelte.js';

	// A scan's one language choice, remembered on this device: on, the AI
	// writes in the language of the pages or the text instead of translating
	// into the member's own. The label is a real one, so its text flips it too.
	const id = $props.id();
</script>

<div class="flex items-start gap-2 text-caption">
	<Switch
		{id}
		checked={keepLanguage.on}
		label={m.scan_keep_language()}
		describedby="{id}-hint"
		onchange={rememberKeepLanguage}
	/>
	<div class="min-w-0">
		<label
			for={id}
			class="block cursor-pointer font-semibold transition-colors {keepLanguage.on
				? 'text-text'
				: 'text-text-muted'}">{m.scan_keep_language()}</label
		>
		<p id="{id}-hint" class="text-micro text-text-muted">{m.scan_keep_language_hint()}</p>
	</div>
</div>
