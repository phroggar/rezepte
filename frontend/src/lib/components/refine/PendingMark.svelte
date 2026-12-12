<!--
	Suggestions wait to be reviewed: the "Refine" button wears the AI palette
	as a still ring and a dot on it at the top right, where the pill's end
	curves at 45°: a square of the button's height at its right end holds
	that point at 14.6 % of the height from its corner, plus half the ring.
	The button is `relative` and names the open suggestions in its label;
	the mark is only seen.
-->
<span
	aria-hidden="true"
	data-refine-pending
	class="pointer-events-none absolute inset-0 ai-ring [animation:none]"
></span>
<span aria-hidden="true" class="pointer-events-none absolute inset-y-0 right-0 aspect-square">
	<span
		class="absolute top-[calc(14.6%+1.5px)] right-[calc(14.6%+1.5px)] size-2.5 translate-x-1/2 -translate-y-1/2 rounded-pill bg-ai-1 ring-2 ring-background"
	></span>
</span>
