<script lang="ts">
	import { onMount } from 'svelte';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import { isSignedOut } from '#lib/api/client.js';
	import { getAiSettings, type AiSettings } from '#lib/api/ai.js';
	import AiModelCard from '#lib/components/settings/AiModelCard.svelte';
	import SettingsLayout from '#lib/components/settings/SettingsLayout.svelte';
	import Skeleton from '#lib/components/ui/Skeleton.svelte';
	import { AI_GUIDE_URL } from '#lib/docs.js';
	import { m } from '#lib/paraglide/messages.js';

	let models = $state<AiSettings | null>(null);
	let loadFailed = $state(false);

	async function load() {
		try {
			models = await getAiSettings();
		} catch (error) {
			loadFailed = !isSignedOut(error);
		}
	}

	onMount(load);
</script>

<svelte:head><title>{m.settings_nav_ai()} · {m.app_name()}</title></svelte:head>

<SettingsLayout active="ai">
	{#if loadFailed}
		<p class="text-body-sm text-text-muted">{m.settings_ai_load_error()}</p>
	{:else if !models}
		<Skeleton class="h-64 rounded-2xl" />
		<Skeleton class="h-64 rounded-2xl" />
	{:else}
		<!-- The image model first: it reads photos and text, the setup to recommend. -->
		{#each ['image', 'text'] as const as kind (kind)}
			<AiModelCard
				{kind}
				current={models[kind]}
				other={models[kind === 'text' ? 'image' : 'text']}
				textFrom={models.textFrom}
				onchange={() => void load()}
			/>
		{/each}
		<div class="max-w-[60ch] space-y-1 text-caption text-text-muted">
			<p>{m.settings_ai_spending_note()}</p>
			<!-- The guide lives on GitHub Pages, outside the SPA router. -->
			<!-- eslint-disable svelte/no-navigation-without-resolve -->
			<a
				href={AI_GUIDE_URL}
				target="_blank"
				rel="noopener external"
				class="inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-pill text-body-sm underline decoration-border underline-offset-4 transition hover:text-text hover:decoration-text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
			>
				{m.settings_ai_guide()}
				<ArrowUpRight aria-hidden="true" class="size-4" />
				<span class="sr-only">({m.settings_help_new_tab()})</span>
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		</div>
	{/if}
</SettingsLayout>
