<script lang="ts">
	// The page's own photo, blurred and dimmed, under a stage: whatever room
	// the page leaves shows the page, never an empty box.
	let { src }: { src: string } = $props();
</script>

<img
	{src}
	alt=""
	aria-hidden="true"
	draggable="false"
	class="pointer-events-none absolute inset-0 size-full scale-110 object-cover blur-xl brightness-75 saturate-125 dark:brightness-50"
/>
