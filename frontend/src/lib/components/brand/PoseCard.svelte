<script lang="ts">
	let {
		src,
		shake = false,
		class: className = ''
	}: {
		/** A mascot pose from `$brand/lockups/`. */
		src: string;
		/** Shakes once after it lands: something went wrong. */
		shake?: boolean;
		class?: string;
	} = $props();
</script>

<!-- The painting lies as a card on a small stack of pages: it drops in and
     the pages fan out under it. -->
<div class="card relative {className}" class:shake>
	<span class="page page-back" aria-hidden="true"></span>
	<span class="page page-front" aria-hidden="true"></span>
	<div class="pic relative rounded-3xl border border-border bg-surface p-2.5 shadow-lift">
		<img {src} alt="" width="320" height="320" class="block aspect-square w-full rounded-xl" />
	</div>
</div>

<style>
	.page {
		position: absolute;
		inset: 0;
		border-radius: var(--radius-3xl);
		border: 1px solid var(--color-border);
		background: var(--color-surface);
		box-shadow: var(--shadow-lift);
	}
	.page-back {
		transform: rotate(7deg) translate(10px, 6px);
	}
	.page-front {
		transform: rotate(-4deg) translate(-6px, 4px);
	}
	.pic {
		transform: rotate(-2deg);
	}

	@media (prefers-reduced-motion: no-preference) {
		.card {
			animation: drop 900ms var(--ease-spring) both;
		}
		.page {
			animation: fan 900ms 200ms var(--ease-spring) backwards;
		}
		.shake .pic {
			animation: shake 620ms 700ms ease-in-out both;
		}
	}

	@keyframes drop {
		from {
			opacity: 0;
			transform: translateY(-40px) rotate(-8deg) scale(0.96);
		}
	}
	@keyframes fan {
		from {
			transform: none;
		}
	}
	@keyframes shake {
		0%,
		100% {
			transform: rotate(-2deg);
		}
		20% {
			transform: rotate(-5deg) translateX(-4px);
		}
		40% {
			transform: rotate(1.5deg) translateX(4px);
		}
		60% {
			transform: rotate(-4deg) translateX(-3px);
		}
		80% {
			transform: rotate(-1deg) translateX(2px);
		}
	}
</style>
