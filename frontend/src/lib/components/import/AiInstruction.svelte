<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import { getAiInstruction } from '#lib/api/ai.js';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { copyText } from '#lib/clipboard.js';

	// The AI instruction for a recipe or a list, as a card that says what it
	// is: not everyone who imports knows what to do with "an instruction",
	// so a question, one sentence and a real button rather than a link.
	let { kind }: { kind: 'recipe' | 'list' } = $props();

	// The service composes the instruction in the member's language; it is
	// fetched up front, since a copy after a request would lose the click
	// that allows it.
	// A failed read says so in place, with a retry, rather than leaving
	// the button disabled without a word.
	let text = $state('');
	let failed = $state(false);
	let asked = 0;
	function load() {
		const ask = ++asked;
		text = '';
		failed = false;
		getAiInstruction(kind).then(
			(t) => ask === asked && (text = t),
			() => ask === asked && (failed = true)
		);
	}
	$effect(() => {
		void kind;
		load();
		return () => asked++;
	});
	const title = $derived(
		kind === 'recipe' ? m.ai_instruction_card_title() : m.ai_instruction_card_title_list()
	);
	const explain = $derived(
		kind === 'recipe' ? m.ai_instruction_explain() : m.ai_instruction_explain_list()
	);

	const explainId = $props.id();
	let copied = $state(false);
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function copy() {
		if (!(await copyText(text))) return;
		copied = true;
		clearTimeout(timer);
		timer = setTimeout(() => (copied = false), 2000);
	}

	$effect(() => () => clearTimeout(timer));
</script>

<!-- The other of the two warm tones from its ground: `surface` on the
     phone's `background` sheet, `background` in the `surface` dialog. White
     there read as the field above it, not as a card of its own. -->
<div class="rounded-md bg-surface px-3.5 py-3 md:bg-background">
	<p class="flex items-center gap-1.5 text-body-sm font-semibold text-text">
		<Sparkles class="size-4 shrink-0 text-primary" aria-hidden="true" />
		{title}
	</p>
	<p id={explainId} class="mt-1 text-caption text-text-muted">{explain}</p>
	{#if failed}
		<p
			role="alert"
			class="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-muted"
		>
			{m.ai_instruction_load_error()}
			<Button variant="secondary" size="sm" onclick={load}>{m.common_retry()}</Button>
		</p>
	{:else}
		<Button
			variant="secondary"
			size="sm"
			onclick={copy}
			disabled={!text}
			aria-describedby={explainId}
			class="mt-2.5 w-full gap-1.5 md:w-auto"
		>
			{#if copied}
				<Check class="size-4 text-success" aria-hidden="true" />
				{m.ai_instruction_copied()}
			{:else}
				<Sparkles class="size-4" aria-hidden="true" />
				{m.ai_instruction_copy()}
			{/if}
		</Button>
	{/if}
</div>
<!-- No toast confirms the copy, so a screen reader hears it here. -->
<span role="status" aria-live="polite" class="sr-only"
	>{copied ? m.ai_instruction_copied() : ''}</span
>
