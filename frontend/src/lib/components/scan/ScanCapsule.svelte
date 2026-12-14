<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Info from '@lucide/svelte/icons/info';
	import { onMount } from 'svelte';
	import { backOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fade, fly } from 'svelte/transition';
	import { toast } from 'svelte-sonner';
	import { openScan } from '#lib/import.svelte.js';
	import { capsuleMoved, REFINE_TOAST } from '#lib/recipe/refine-dialog.svelte.js';
	import { m } from '#lib/paraglide/messages.js';
	import { formatClock } from '#lib/recipe/timers.js';
	import { timers } from '#lib/recipe/timers.svelte.js';
	import { elapsedSince, scanJobs } from '#lib/scan/jobs.svelte.js';
	import { REASONS } from '#lib/scan/reasons.js';
	import { bottomNav, Player } from '#lib/shell.svelte.js';

	/** A phone's bottom nav is on this page: the capsule sits above it. */
	let { aboveNav }: { aboveNav: boolean } = $props();

	// Shown from the first update after mounting, never with it: `AppShell`
	// loads this lazily, and a job present at mount would neither fly in nor
	// be announced (a live region inserted with its text is rarely read).
	let mounted = $state(false);
	onMount(() => (mounted = true));
	const job = $derived(mounted ? scanJobs.shown : null);
	// A job of the member's own text (`text`) is never called a scan, and a
	// recipe refine (`refine`) names its recipe and its suggestions, or that
	// it took nothing when its answer holds no change (`nothing`).
	const nothing = $derived(job?.state === 'done' && !!job.refine?.nothing);
	const doneLabel = $derived(
		job?.refine
			? nothing
				? m.scan_capsule_refine_nothing()
				: m.scan_capsule_refine_done()
			: m.import_ai_done()
	);
	const failedLabel = $derived(
		job?.refine
			? m.scan_capsule_refine_failed()
			: job?.text
				? m.import_ai_failed()
				: m.scan_capsule_failed()
	);
	const title = $derived(
		job?.title || (job?.refine ? m.scan_capsule_refine_untitled() : m.scan_capsule_recipe())
	);
	/** A failed refine's line under its title: why, then which recipe. */
	const refineFailure = $derived.by(() => {
		const why = job?.reason ? REASONS[job.reason]?.words?.() : undefined;
		return why ? `${why} · ${title}` : title;
	});

	const said = $derived(
		job?.state === 'done'
			? `${doneLabel} · ${title}`
			: job?.state === 'failed'
				? job.refine
					? `${failedLabel} · ${refineFailure}`
					: failedLabel
				: ''
	);

	// A refine toast says something about the job; once the capsule shows its
	// next state, the capsule says it instead.
	let lastState = '';
	$effect(() => {
		const now = job ? `${job.id}:${job.state}` : '';
		if (capsuleMoved(lastState, now)) toast.dismiss(REFINE_TOAST);
		lastState = now;
	});

	// The time since the server started it, shown while it runs.
	const seconds = elapsedSince(() => (job?.state === 'running' ? job.startedAt : null));
	const elapsed = $derived(formatClock(seconds.current * 1000));

	// The cook-timer player's place, and above it while one runs.
	const player = new Player(() => aboveNav);
</script>

<!-- A member's AI job away from its screen, a photo scan or a recipe
     refine, on every page and device: running in the AI glow with its
     clock, done or failed without it. A tap opens it where it belongs
     (`openScan`). It sits in the cook-timer player's place, above the
     player when both show; AppShell and the Toaster leave room for both. -->
{#if job}
	<div
		data-scan-capsule={job.state}
		in:fly={{ y: 16, duration: player.rise, easing: backOut }}
		out:fade={{ duration: prefersReducedMotion.current ? 0 : 150 }}
		class="fixed z-30 transition-[left,right,bottom] duration-500 ease-[cubic-bezier(0.3,1.3,0.5,1)] [view-transition-name:scan-capsule] motion-reduce:transition-none {player.place} {player.springs
			? ''
			: 'transition-none'} md:inset-x-auto md:right-6 md:bottom-6 {timers.list.length
			? '-translate-y-[3.25rem]'
			: ''} {bottomNav.typing ? 'max-md:hidden' : ''}"
	>
		<div
			class="rounded-pill shadow-lift md:max-w-[480px] {job.state === 'running'
				? 'ai-glow p-0.5 [--ai-halo-blur:10px] [--ai-halo-inset:0]'
				: 'bg-border p-px'}"
		>
			<!-- eslint-disable-next-line design/raw-button-look -- the whole capsule is the control: a row with a thumbnail and progress, not a labeled pill -->
			<button
				type="button"
				onclick={() => openScan(job)}
				class="relative flex w-full min-w-0 items-center gap-2 rounded-pill bg-surface-elevated hover-tint pr-3 pl-1.5 text-left text-text before:absolute before:-inset-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary {job.state ===
				'running'
					? 'h-10'
					: 'h-[42px]'}"
			>
				{#if job.state === 'running'}
					<span
						class="ai-glow grid size-7 shrink-0 place-items-center rounded-pill before:[animation-duration:1.6s]! after:hidden!"
						aria-hidden="true"
					>
						<span class="size-[18px] rounded-pill bg-surface-elevated"></span>
					</span>
					<span class="text-body-lg font-semibold tabular-nums">{elapsed}</span>
					<span class="flex min-w-0 flex-1 flex-col leading-tight md:flex-initial">
						<span class="truncate text-caption font-semibold">{title}</span>
						<span class="truncate text-micro font-semibold text-text-muted"
							>{job.refine ? m.scan_capsule_refine_running() : m.scan_capsule_reading()}</span
						>
					</span>
				{:else}
					<span
						class="grid size-7 shrink-0 place-items-center rounded-pill {nothing
							? 'bg-accent text-accent-foreground'
							: job.state === 'done'
								? 'bg-success-foreground text-surface-elevated'
								: 'bg-destructive-soft text-destructive'}"
						aria-hidden="true"
					>
						{#if nothing}
							<Info class="size-[15px]" strokeWidth={2.5} />
						{:else if job.state === 'done'}
							<Check class="size-[15px]" strokeWidth={3} />
						{:else}
							<span class="text-body-sm leading-none font-bold">!</span>
						{/if}
					</span>
					<span class="flex min-w-0 flex-1 flex-col leading-tight md:flex-initial">
						<span class="truncate text-caption font-semibold"
							>{job.state === 'done' ? doneLabel : failedLabel}</span
						>
						<span class="truncate text-micro font-semibold text-text-muted"
							>{job.state === 'done'
								? title
								: job.refine
									? refineFailure
									: job.text
										? m.import_ai_your_text()
										: job.photos === 1
											? m.scan_capsule_photos_one()
											: m.scan_capsule_photos({ count: job.photos })}</span
						>
					</span>
					<span class="ml-1 shrink-0 text-body-sm font-bold text-primary"
						>{m.scan_capsule_view()}</span
					>
				{/if}
				<ChevronRight class="ml-auto size-4 shrink-0 text-text-muted md:ml-0" aria-hidden="true" />
			</button>
		</div>
	</div>
{/if}
<!-- Said once when it ends, not every tick of the clock. There from the
     start and empty, so the list's first answer, a scan already done, is
     announced too: a live region inserted with its text is rarely read. -->
<span role="status" class="sr-only">{said}</span>
