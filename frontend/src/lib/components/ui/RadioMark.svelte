<script lang="ts">
	let {
		checked,
		destructive = false
	}: {
		checked: boolean;
		/** The chosen mark of a removal (the refine's "Remove"): red, not primary. */
		destructive?: boolean;
	} = $props();
</script>

<!-- The radio's circle, one look for every choice list: the Checkbox's 20px and
     1.5px muted ring, the chosen one a primary ring around a surface dot. -->
<span
	aria-hidden="true"
	class="size-5 shrink-0 rounded-full {checked
		? `border-[6px] bg-surface ${destructive ? 'border-destructive' : 'border-primary'}`
		: 'border-[1.5px] border-text-muted bg-surface-elevated'}"
></span>
