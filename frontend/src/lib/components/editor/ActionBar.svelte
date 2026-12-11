<script lang="ts" module>
	import type Check from '@lucide/svelte/icons/check';

	/**
	 * One action of a popup's action bar. `look` picks its color: `positive`
	 * for what the popup is for (Accept), in the primary color of the app's
	 * main actions and of the proposals' underline, `danger` for taking a link
	 * off, `plain` for everything else. Color is in the text only, on every
	 * cell alike: a filled cell beside a text one read as two kinds of bar.
	 * Not green: green says something succeeded, never what to do.
	 */
	type BarAction = {
		label: string;
		icon: typeof Check;
		look: 'positive' | 'danger' | 'plain';
		run: () => void;
		disabled?: boolean;
	};
</script>

<script lang="ts">
	import { phone } from '#lib/ui/phone.svelte.js';

	const LOOK = {
		positive: 'text-primary hover:bg-surface',
		danger: 'text-destructive hover:bg-destructive-soft',
		plain: 'text-text hover:bg-surface'
	} as const;

	let {
		actions,
		focusable
	}: {
		actions: BarAction[];
		/**
		 * Whether the buttons take focus: a phone's sheet (the default there)
		 * and "Mark as time" are dialogs; a desktop card never takes focus.
		 */
		focusable?: boolean;
	} = $props();
	const takesFocus = $derived(focusable ?? phone.value);
</script>

<!--
	A popup's actions: one bar across its foot, the fields equally wide and at
	least 46px tall, so a thumb cannot miss them and the main action always
	sits on the right. A label wraps rather than clips when the text is large.
	Pinned to the foot, it stays in reach when the popup scrolls. A desktop
	card never takes focus, so its buttons answer to `mousedown` with the
	default prevented and stay out of the tab order. The popup sets `--pad`,
	the bar's bleed to its frame's edges, and `--foot`, the room kept below
	the buttons.
-->
<div
	class="sticky -bottom-(--pad) -mx-(--pad) mt-3 -mb-(--pad) grid auto-cols-fr grid-flow-col divide-x divide-[var(--bar-line,var(--color-border))] border-t border-[var(--bar-line,var(--color-border))] bg-inherit pb-(--foot)"
>
	{#each actions as action (action.label)}
		<button
			type="button"
			tabindex={takesFocus ? undefined : -1}
			disabled={action.disabled}
			onmousedown={(event) => {
				if (!takesFocus) event.preventDefault();
			}}
			onclick={action.run}
			class="flex min-h-11.5 items-center justify-center gap-1.5 px-2 py-2 text-center text-body-sm font-semibold transition focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary disabled:opacity-45 disabled:hover:bg-transparent {LOOK[
				action.look
			]}"
		>
			<action.icon class="size-4 shrink-0" aria-hidden="true" />
			{action.label}
		</button>
	{/each}
</div>
