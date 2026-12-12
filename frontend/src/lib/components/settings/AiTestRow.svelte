<script lang="ts" module>
	/** A test's outcome as the row shows it: what happened, how long it took, what to do. */
	export type AiTestOutcome = {
		ok: boolean;
		title: string;
		/** The model's joke, shown as a quote. */
		quote?: string;
		/** A line under the title: what the model read or answered. */
		detail?: string;
		/** The provider's own words on a refusal, quoted last. */
		said?: string;
		/** What to do about a failure. */
		fix?: string;
		seconds: number;
		local?: boolean;
	};
</script>

<script lang="ts">
	import CircleAlert from '@lucide/svelte/icons/circle-alert';
	import PlugZap from '@lucide/svelte/icons/plug-zap';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import X from '@lucide/svelte/icons/x';
	import CircleCheckIcon from '#lib/components/icons/CircleCheckIcon.svelte';
	import AiPlace from '#lib/components/scan/AiPlace.svelte';
	import { isSignedOut } from '#lib/api/client.js';
	import { refusedWith } from '#lib/validation/server-errors.js';
	import { testAiModel, type AiKind, type AiModelInput, type AiTestResult } from '#lib/api/ai.js';
	import Button from '#lib/components/ui/Button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';

	let {
		kind,
		config,
		name,
		open = true,
		local,
		result = $bindable(null)
	}: {
		kind: AiKind;
		/** The values to test; null means the form shows what is missing, so nothing is sent. */
		config: () => Omit<AiModelInput, 'name'> | null;
		/** The model's display name, for the running line. */
		name: () => string;
		/** The last outcome, shown under the button; the dialog clears it on open. */
		result?: AiTestOutcome | null;
		/** Inside a dialog: false aborts the running test, so its answer never lands in the next opening. */
		open?: boolean;
		/** Whether the stored address is local; unknown in the dialog, where the cold-start note waits a few seconds instead. */
		local?: boolean;
	} = $props();

	/** The model asked, named while it works. */
	let asking = $state<string | null>(null);
	let started = 0;
	let elapsed = $state(0);
	// One per run: a new run, closing the dialog or leaving the page aborts
	// the one before, and an aborted run's answer is dropped.
	let controller: AbortController | null = null;

	function abort() {
		controller?.abort();
		controller = null;
		asking = null;
	}

	$effect(() => {
		if (!open) abort();
	});
	$effect(() => abort);

	// The running seconds: a cold local model can take a minute, and a
	// counting clock says the wait is expected rather than stuck.
	$effect(() => {
		if (!asking) return;
		const tick = setInterval(() => (elapsed = (performance.now() - started) / 1000), 250);
		return () => clearInterval(tick);
	});

	/** Whole seconds while it runs and from ten on, tenths below. */
	function seconds(value: number, tenths = true): string {
		const digits = tenths && value < 10 ? 1 : 0;
		return m.settings_ai_test_seconds({
			seconds: new Intl.NumberFormat(getLocale(), {
				minimumFractionDigits: digits,
				maximumFractionDigits: digits
			}).format(digits ? value : Math.floor(value))
		});
	}

	function describe(r: AiTestResult, took: number): AiTestOutcome {
		const base = { seconds: took, local: r.local };
		if (r.ok) {
			const reply = r.reply ?? '';
			return kind === 'text'
				? { ...base, ok: true, title: m.settings_ai_test_ok(), quote: reply }
				: {
						...base,
						ok: true,
						title: m.settings_ai_test_ok(),
						detail: m.settings_ai_test_read({ reply })
					};
		}
		switch (r.reason) {
			case 'no-image':
				return {
					...base,
					ok: false,
					title: m.settings_ai_test_no_image(),
					detail: r.reply ? m.settings_ai_test_answered({ reply: r.reply }) : undefined,
					fix: m.settings_ai_test_fix_no_image()
				};
			case 'refused':
				return {
					...base,
					ok: false,
					title: r.status
						? m.settings_ai_test_refused({ status: r.status })
						: m.settings_ai_test_refused_no_status(),
					said: r.message || undefined,
					fix:
						r.status === 401 || r.status === 403
							? m.settings_ai_test_fix_key()
							: r.status === 404
								? m.settings_ai_test_fix_model()
								: m.settings_ai_test_fix_refused()
				};
			case 'timeout':
				return {
					...base,
					ok: false,
					title: m.settings_ai_test_timeout(),
					fix: m.settings_ai_test_fix_timeout()
				};
			default:
				return {
					...base,
					ok: false,
					title: m.settings_ai_test_unreachable(),
					said: r.message || undefined,
					fix: m.settings_ai_test_fix_unreachable()
				};
		}
	}

	async function run() {
		const input = config();
		if (input === null) return;
		abort();
		const own = new AbortController();
		controller = own;
		started = performance.now();
		elapsed = 0;
		asking = name();
		result = null;
		const took = () => (performance.now() - started) / 1000;
		try {
			const answer = await testAiModel(kind, input, own.signal);
			if (!own.signal.aborted) result = describe(answer, took());
		} catch (error) {
			if (own.signal.aborted || isSignedOut(error)) return;
			// Only a refused address or model is the field's fault; the dialog checks the rest first.
			const field = refusedWith(error, 'not_url')
				? m.settings_ai_field_base_url_invalid()
				: refusedWith(error, 'not_allowed')
					? m.settings_ai_field_model_web_search()
					: null;
			result = field
				? { ok: false, title: field, seconds: took() }
				: {
						ok: false,
						title: m.settings_ai_test_error(),
						fix: m.settings_ai_test_fix_error(),
						seconds: took()
					};
		} finally {
			if (controller === own) {
				controller = null;
				asking = null;
			}
		}
	}

	// The cold-start note only where it can be the reason: a local model, or
	// in the dialog, where the address is not known to be local, after a wait.
	const cold = $derived(local ?? elapsed >= 5);
	const head = 'flex items-start gap-2 text-body-sm font-semibold';
	// Under the title, past its icon; on a phone the lines take the full width.
	const body = 'md:ps-6';
</script>

<div class="grid gap-3">
	<!-- What the test does, the button under it as wide as the card at every
	     size: the cards are barely wider on a computer than on a phone. -->
	<div class="grid gap-3">
		<div class="min-w-0">
			<p class="text-caption font-semibold text-text">{m.settings_ai_test_title()}</p>
			<p class="text-caption text-pretty text-text-muted">
				{kind === 'text' ? m.settings_ai_test_about_text() : m.settings_ai_test_about_image()}
			</p>
		</div>
		<!-- One button whose label swaps, so keyboard focus stays on it. -->
		<Button variant="secondary" class="w-full" onclick={() => (asking ? abort() : void run())}>
			{#if asking}
				<X aria-hidden="true" class="size-4" />
				{m.settings_ai_test_stop()}
			{:else}
				<PlugZap aria-hidden="true" class="size-4" />
				{m.settings_ai_test()}
			{/if}
		</Button>
	</div>
	<!-- Always there: a live region announces text changing, rarely one inserted
	     with its text. Every outcome has one head row (icon, title, seconds)
	     and its lines under the title. -->
	<div role="status">
		{#if asking}
			<!-- A model is working: the AI glow, the one place in settings that wears
			     it, its halo pulled in so the dialog's scroll box cannot cut it. -->
			<div class="ai-glow rounded-lg p-0.5 [--ai-halo-blur:8px] [--ai-halo-inset:0]">
				<div class="grid gap-1 rounded-[calc(var(--radius-lg)-2px)] bg-surface px-3.5 py-2.5">
					<p class="{head} text-text">
						<Sparkles aria-hidden="true" class="mt-0.5 size-4 shrink-0 text-primary" />
						<span class="min-w-0 flex-1 wrap-anywhere">
							{kind === 'text'
								? m.settings_ai_test_running_text({ model: asking })
								: m.settings_ai_test_running_image({ model: asking })}&nbsp;…
						</span>
						<span aria-hidden="true" class="shrink-0 font-normal text-text-muted tabular-nums"
							>{seconds(elapsed, false)}</span
						>
					</p>
					{#if cold}
						<p class="{body} text-caption text-pretty text-text-muted">
							{m.settings_ai_test_waiting()}
						</p>
					{/if}
				</div>
			</div>
		{:else if result?.ok}
			<div class="grid gap-1.5 rounded-lg bg-success-soft px-3.5 py-2.5">
				<p class="{head} text-success-foreground">
					{#key result}<CircleCheckIcon class="mt-0.5 size-4 shrink-0" />{/key}
					<span class="min-w-0 flex-1"
						>{result.title}{#if result.local !== undefined}<AiPlace
								local={result.local}
								class="ms-2 align-[-2px] font-normal"
							/>{/if}</span
					>
					<span class="shrink-0 font-normal tabular-nums">{seconds(result.seconds)}</span>
				</p>
				{#if result.quote}
					<p class="{body} text-body-sm text-pretty wrap-anywhere text-text">
						<q>{result.quote}</q>
					</p>
				{:else if result.detail}
					<p class="{body} text-body-sm wrap-anywhere text-text">{result.detail}</p>
				{/if}
			</div>
		{:else if result}
			<div class="grid gap-1.5 rounded-lg bg-destructive-soft px-3.5 py-2.5">
				<p class="{head} text-destructive">
					<CircleAlert aria-hidden="true" class="mt-0.5 size-4 shrink-0" />
					<span class="min-w-0 flex-1 wrap-anywhere">{result.title}</span>
					<span class="shrink-0 font-normal tabular-nums">{seconds(result.seconds)}</span>
				</p>
				{#if result.fix}
					<p class="{body} text-body-sm text-pretty text-text">{result.fix}</p>
				{/if}
				{#if result.detail}
					<p class="{body} text-caption wrap-anywhere text-text-muted">{result.detail}</p>
				{/if}
				{#if result.said}
					<!-- The provider's own words, set apart as what it sent back. -->
					<p
						class="rounded-md bg-surface px-3 py-2 text-caption wrap-anywhere text-text-muted md:ms-6"
					>
						{result.said}
					</p>
				{/if}
			</div>
		{/if}
	</div>
</div>
