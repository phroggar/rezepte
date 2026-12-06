<script lang="ts">
	import type { Motif } from '#lib/recipe/motif.js';

	// These two draw empty lists, not titles, so `coverMotifs` never picks them.
	export type EmptyMotif = 'basket' | 'note';

	let { motif, class: className = '' }: { motif: Motif | EmptyMotif; class?: string } = $props();

	// Each drawing's own bounds, so every cover reads at one optical size in
	// its band: a little air above, its ground shadow inside at the bottom.
	// Asymmetric drawings (pan, cup, whisk) are centered halfway between their
	// body and their visual mass, so the pan's handle does not push its round
	// face off center.
	const VIEW: Record<Motif | EmptyMotif, string> = {
		note: '22 8 118 84',
		basket: '22 4 118 88',
		plate: '21.4 2.3 115.7 91.2',
		bowl: '34.4 13.7 90.4 69.8',
		cloche: '13.9 7.4 129.6 78.6',
		cup: '34 14.5 85.6 76.5',
		coupe: '38.5 26 81.5 64.5',
		bread: '14.4 12.1 129.8 78.7',
		pot: '32.2 18.4 94.6 73.6',
		pan: '2.8 11.1 134 81.4',
		whisk: '32.3 9.2 92.7 81.3',
		salad: '25 19 107.8 70.5',
		pasta: '30.5 5.1 95.5 73.9'
	};
</script>

<!--
	The cover drawing of a recipe without a photo: a line drawing in the
	primary, dishes in the raised surface, one small accent each (herb green,
	tomato red, yolk). Bowls, cups and the pot share one construction: the rim
	seen a little from above, a round bottom, a small foot. It stands on the
	floor of the box it is given (`xMidYMax`), so every cover keeps the same
	gap to its title whatever the drawing's shape.
-->
<svg
	data-motif={motif}
	viewBox={VIEW[motif]}
	preserveAspectRatio="xMidYMax meet"
	aria-hidden="true"
	class={className}
>
	{#if motif === 'basket'}
		<ellipse cx="80" cy="88.5" rx="40" ry="2.5" class="shade" />
		<path d="M50 52 C50 18 110 18 110 52" class="line" />
		<path d="M66 54 L59 27 q-1 -4 3 -5 l2 -0.5 q4 -0.5 4.5 3.5 L75 53z" class="greens" />
		<path d="M60 26 q-9 -9 -6 -20 q7 7 8 19z M64 23 q-2 -11 5 -17 q2 9 -3 17z" class="leaf" />
		<path d="M86 54 L100 20 q3 -5 7.5 -3 q4.5 2 2.5 7 L97 57z" class="crust" />
		<path d="M99 29 l5 2.5 M95.5 37 l5 2.5 M92 45 l5 2.5" class="line thin" />
		<circle cx="80" cy="49" r="8.5" class="berry" />
		<circle cx="77" cy="46" r="1.6" class="gloss" />
		<path d="M80 40.5 q1 -3 4 -3.5" class="stem" />
		<path d="M45 55 h70 l-6.5 28 q-1 3.5 -4.5 3.5 h-48 q-3.5 0 -4.5 -3.5z" class="dish" />
		<path
			d="M42 50 h76 q2.5 0 2.5 2.5 v1.5 q0 2.5 -2.5 2.5 h-76 q-2.5 0 -2.5 -2.5 v-1.5 q0 -2.5 2.5 -2.5z"
			class="dish"
		/>
		<path d="M61 60 v23 M80 60 v24 M99 60 v23 M49 68 h62 M51 76 h58" class="line thin" />
	{:else if motif === 'note'}
		<ellipse cx="80" cy="88" rx="46" ry="2.5" class="shade" />
		<rect x="50" y="16" width="62" height="68" rx="4" transform="rotate(6 81 50)" class="dish" />
		<rect x="40" y="14" width="64" height="70" rx="4" transform="rotate(-4 72 49)" class="dish" />
		<g transform="rotate(-4 72 49)">
			<path d="M49 27 h28" class="line" />
			<circle cx="51" cy="40" r="2.2" class="yolk" />
			<path d="M57 40 h38 M57 46 h30" class="line thin" />
			<circle cx="51" cy="56" r="2.2" class="yolk" />
			<path d="M57 56 h34 M57 62 h24" class="line thin" />
			<circle cx="51" cy="72" r="2.2" class="line thin" />
			<path d="M57 72 h20" class="line thin" />
		</g>
		<path d="M36 84 q4 -10 14 -14" class="stem" />
		<path d="M41 79 q-9 -2 -10 -10 q8 1 10 10z M46 74 q0 -8 6 -12 q2 8 -6 12z" class="leaf" />
		<g transform="rotate(28 116 50)">
			<path d="M112 22 h8 v48 h-8z" class="dish" />
			<path d="M112 22 h8 v-5 a2 2 0 0 0 -2 -2 h-4 a2 2 0 0 0 -2 2z" class="enamel" />
			<path d="M112 70 l4 10 l4 -10z" class="crumb" />
			<path d="M114.6 76.5 l1.4 3.5 l1.4 -3.5z" class="line" />
			<path d="M116 24 v44" class="line thin" />
		</g>
	{:else if motif === 'plate'}
		<circle cx="80" cy="52" r="37.5" class="halo" />
		<circle cx="80" cy="50" r="36" class="dish" />
		<circle cx="80" cy="50" r="27" class="line thin" />
		<path d="M50.4 39.2 A31.5 31.5 0 0 1 65.2 22.2" class="line thin" />
		<path d="M67 62 C74 55 84 47 95 39" class="stem" />
		<path d="M73 57 q-9 -1 -12 -9 q9 0 12 9z" class="leaf" />
		<path d="M80 51 q1 -9 -5 -14 q-2 8 5 14z" class="leaf" />
		<path d="M85 47 q9 1 12 9 q-9 0 -12 -9z" class="leaf" />
		<path d="M90 43 q1 -8 -4 -12 q-2 7 4 12z" class="leaf" />
		<!-- Laid as at table: the fork left, the knife right with its edge to the plate. -->
		<path
			d="M30.5 30 v9 q0 6 4.5 6.5 q4.5 -0.5 4.5 -6.5 v-9 M33 30 v9 M37 30 v9 M35 45.5 v36.5"
			class="line"
		/>
		<path d="M125 52 v-8 q0 -10 4 -14 v22z M127 52 v30" class="line" />
	{:else if motif === 'bowl'}
		<ellipse cx="80" cy="79.5" rx="28" ry="2.5" class="shade" />
		<path d="M73 36 q-4 -4 0 -8 q4 -4 0 -8 M85 36 q-4 -4 0 -8 q4 -4 0 -8" class="line thin" />
		<ellipse cx="80" cy="46" rx="40" ry="9" class="dish" />
		<ellipse cx="80" cy="46.8" rx="36.5" ry="6.8" class="soup" />
		<path d="M82 47.5 q-8 0 -12 -5 q8 -2 12 5z" class="leaf" />
		<path d="M84 47.5 q6 -5 13 -4 q-5 5 -13 4z" class="leaf" />
		<path d="M69 75 l-1.5 4.5 h25 l-1.5 -4.5z" class="dish" />
		<path d="M40 46 A40 9 0 0 0 120 46 C120 65.2 102 78 80 78 C58 78 40 65.2 40 46z" class="dish" />
		<path d="M45 53 q0.5 9.6 5 14.4" class="line thin" />
	{:else if motif === 'cloche'}
		<ellipse cx="80" cy="83" rx="48" ry="2.5" class="shade" />
		<path d="M28 76 h104 q-3 6 -10 6 h-84 q-7 0 -10 -6z" class="dish" />
		<path d="M28 75.5 q10 -4 22 -3" class="stem" />
		<path d="M31 75 q-6 -6 -1 -13 q6 6 1 13z M36 74 q-3 -8 3 -13 q4 7 -3 13z" class="leaf" />
		<path d="M40 72.5 a40 40 0 0 1 80 0z" class="dish" />
		<path d="M39 72.5 h82 v3.5 h-82z" class="dish" />
		<circle cx="80" cy="28.5" r="4.5" class="dish" />
		<path d="M76.5 32.5 h7" class="line" />
		<path d="M54 58 q5 -14 20 -19" class="line thin" />
	{:else if motif === 'cup'}
		<ellipse cx="76" cy="87" rx="34" ry="2.5" class="shade" />
		<path d="M36 77 A40 8.5 0 0 0 116 77 v1.5 A40 8.5 0 0 1 36 78.5z" class="dish" />
		<ellipse cx="76" cy="77" rx="40" ry="8.5" class="dish" />
		<ellipse cx="76" cy="77" rx="13" ry="2.7" class="line thin" />
		<path d="M70 32.5 q-4 -4 0 -8 q4 -4 0 -8 M81 32.5 q-4 -4 0 -8 q4 -4 0 -8" class="line thin" />
		<path
			d="M96 47.5 c11 -3 17 2 15 10 c-2 8 -10 10 -17 9 l1 -4.5 c5 1 10 -1 11 -5 c1 -4 -2 -6 -9 -5z"
			class="dish"
		/>
		<ellipse cx="76" cy="42.5" rx="23" ry="5.5" class="dish" />
		<ellipse cx="76" cy="43.1" rx="20.5" ry="4.1" class="soup" />
		<path d="M79 44 q-4 -6 0 -10 q4 5 0 10z" class="leaf" />
		<path d="M80.5 44.5 q5 -5 11 -3.5 q-4 5 -11 3.5z" class="leaf" />
		<path d="M68 72.5 l-1.5 4.5 h19 l-1.5 -4.5z" class="dish" />
		<path
			d="M53 42.5 A23 5.5 0 0 0 99 42.5 C99 62.3 88.7 75.5 76 75.5 C63.4 75.5 53 62.3 53 42.5z"
			class="dish"
		/>
		<path d="M58 49.5 q0.5 9.9 5 14.8" class="line thin" />
	{:else if motif === 'coupe'}
		<ellipse cx="80" cy="87.5" rx="24" ry="2.5" class="shade" />
		<ellipse cx="80" cy="54" rx="38" ry="3.5" class="dish" />
		<circle cx="80" cy="46" r="12.5" class="cream" />
		<circle cx="67.5" cy="55" r="13" class="cream" />
		<circle cx="92.5" cy="55" r="13" class="cream" />
		<path d="M73 42.5 q3 -3 7 -2 M61 52.5 q2 -3 6 -3 M86 52.5 q2 -3 6 -3" class="line thin" />
		<path d="M42 54 A38 3.5 0 0 0 118 54 q-4 15 -38 17 q-34 -2 -38 -17z" class="dish" />
		<path d="M77.5 70.5 q1.5 7 1 14 h3 q-0.5 -7 1 -14z" class="dish" />
		<path d="M65 84 h30 q2 0 2 2 v1 h-34 v-1 q0 -2 2 -2z" class="dish" />
		<path d="M78 30.5 q-4 -3 -9 -2" class="stem" />
		<path d="M69.5 30 q-7 -4 -12 0 q6 5 12 0z" class="leaf" />
		<circle cx="79" cy="33" r="3.8" class="berry" />
		<circle cx="77.8" cy="31.9" r="0.9" class="gloss" />
	{:else if motif === 'bread'}
		<ellipse cx="80" cy="84.5" rx="50" ry="2.5" class="shade" />
		<path
			d="M38 84 C27 84 25 72 33 62 C43 49 60 42 80 42 C100 42 117 49 127 62 C135 72 133 84 122 84z"
			class="crust"
		/>
		<path
			d="M48 63 q8 -10 19 -12 q-7 9 -19 12z M71 53.5 q9 -7 20 -8 q-8 7 -20 8z M95 54 q9 -4 19 -2.5 q-8 5 -19 2.5z"
			class="crumb pale"
		/>
		<g transform="translate(24 83) rotate(80)">
			<path d="M0 0 V-29" class="line" />
			<path
				d="M0 -12 q-5 -1 -6 -6 q5 1 6 6z M0 -12 q5 -1 6 -6 q-5 1 -6 6z M0 -18 q-5 -1 -6 -6 q5 1 6 6z M0 -18 q5 -1 6 -6 q-5 1 -6 6z M0 -24 q-5 -1 -6 -6 q5 1 6 6z M0 -24 q5 -1 6 -6 q-5 1 -6 6z M0 -29 q-2 -5 0 -9 q2 4 0 9z"
				class="grain"
			/>
		</g>
	{:else if motif === 'pan'}
		<circle cx="68" cy="54" r="34.5" class="halo" />
		<path d="M99 48.5 L124 46.5 a6 6 0 0 1 0 12 L99 56.5z" class="dish" />
		<circle cx="126" cy="52.5" r="1.6" class="line thin" />
		<circle cx="68" cy="52" r="33" class="metal" />
		<circle cx="68" cy="52" r="25" class="line thin" />
		<path d="M41.8 39.6 A29 29 0 0 1 52.6 27.4" class="line thin" />
		<path
			d="M53 50 C52 40 62 36 70 39 C80 36 86 46 82 54 C82 63 72 67 64 64 C55 63 52 57 53 50z"
			class="dish"
		/>
		<circle cx="67" cy="51" r="6" class="yolk" />
		<circle cx="65" cy="49" r="1.5" class="gloss" />
	{:else if motif === 'whisk'}
		<ellipse cx="80" cy="86.5" rx="26" ry="2.5" class="shade" />
		<ellipse cx="80" cy="58" rx="43" ry="9.5" class="dish" />
		<ellipse cx="80" cy="59.5" rx="39" ry="7.3" class="crumb" />
		<g transform="translate(63 34) rotate(-36)">
			<path d="M0 0 C-11 10 -11 40 0 40 C11 40 11 10 0 0z" class="dish" />
			<path
				d="M0 0 C-7 10 -7 40 0 40 C7 40 7 10 0 0z M0 0 C-2.5 10 -2.5 40 0 40 C2.5 40 2.5 10 0 0z"
				class="line thin"
			/>
			<path d="M-3 -1 v-22 a3 3 0 0 1 6 0 v22z" class="dish" />
		</g>
		<path
			d="M41 59.5 C56 59.5 68 59 73 58 C76 53 82 52 86 57 C96 58.5 106 59.5 119 59.5 A39 7.3 0 0 1 41 59.5z"
			class="crumb bare"
		/>
		<path d="M70 58.5 C75 53.5 82 52.5 88 57.5" class="line thin" />
		<path d="M70 82 l-1.5 4.5 h23 l-1.5 -4.5z" class="dish" />
		<path
			d="M37 58 A43 9.5 0 0 0 123 58 C123 74.2 103.7 85 80 85 C56.3 85 37 74.2 37 58z"
			class="dish"
		/>
		<path d="M42 65 q0.5 8.1 5 12.2" class="line thin" />
	{:else if motif === 'salad'}
		<ellipse cx="80" cy="85.5" rx="28" ry="2.5" class="shade" />
		<ellipse cx="80" cy="58" rx="40" ry="9" class="dish" />
		<g transform="translate(3 8) rotate(-8 63 62)">
			<path
				d="M63 62 L64.2 55.9 Q69.5 51 64.5 45.7 Q66.2 40 60.4 38.3 Q54.6 30.8 47.1 36.6 Q37 40.4 40.8 50.5 Q39.4 56.3 45.2 57.8 Q48.9 64.8 55.9 61.1z"
				class="lettuce"
			/>
			<path
				d="M62 60.9 Q54.6 51.3 49.8 42.7 M57.2 55 L49 54.5 M55.8 53.1 L58.9 45.4 M53.5 49.6 L45.5 48.9 M52.3 47.5 L55.1 40.1"
				class="stem thin"
			/>
		</g>
		<g transform="translate(-3 8) rotate(8 98 62)">
			<path
				d="M98 62 L104.8 61.5 Q111.3 65.3 115 58.9 Q120.5 57.7 119.4 52.2 Q123.2 42.6 113.7 38.8 Q106.8 33 101 39.8 Q95.6 41.2 97 46.7 Q92.2 51.5 97 56.3z"
				class="lettuce"
			/>
			<path
				d="M99 61 Q106.3 52.4 111 44.4 M103.7 55.7 L101.3 48.7 M105.1 54 L113.1 54 M107.4 50.8 L104.4 43.4 M108.6 48.9 L115.5 48.1"
				class="stem thin"
			/>
		</g>
		<g transform="translate(0 7)">
			<path
				d="M80 63 L84.5 57.4 Q92.7 55 90.4 46.8 Q95.5 41.7 90.4 36.6 Q89 25.7 78.1 27 Q65.9 25.7 64.6 38 Q59.7 43.3 65 48.2 Q64.4 57.3 73.5 57.9z"
				class="lettuce"
			/>
			<path
				d="M79.7 61.2 Q77.7 46.9 77.6 35 M78.2 52.3 L70.4 46.9 M77.9 49.4 L85.1 43.3 M77.5 44.4 L70.1 39 M77.4 41.5 L84.2 35.4"
				class="stem thin"
			/>
		</g>
		<circle cx="70" cy="57" r="5.5" class="berry" />
		<path d="M68 52.1 l2 1.4 l2 -1.4 M70 53.5 v-2.4" class="stem thin" />
		<circle cx="67.8" cy="56.2" r="1.2" class="gloss" />
		<ellipse cx="105" cy="58" rx="5.5" ry="2.6" class="greens" />
		<g transform="translate(0 58) scale(1 0.5) translate(0 -55)">
			<ellipse
				cx="106.8"
				cy="55.6"
				rx="1.3"
				ry="0.6"
				transform="rotate(20 106.8 55.6)"
				class="seed"
			/>
			<ellipse
				cx="104.4"
				cy="56.6"
				rx="1.3"
				ry="0.6"
				transform="rotate(110 104.4 56.6)"
				class="seed"
			/>
			<ellipse
				cx="103.2"
				cy="54.4"
				rx="1.3"
				ry="0.6"
				transform="rotate(200 103.2 54.4)"
				class="seed"
			/>
			<ellipse
				cx="105.6"
				cy="53.4"
				rx="1.3"
				ry="0.6"
				transform="rotate(290 105.6 53.4)"
				class="seed"
			/>
		</g>
		<path
			d="M64 66 L64.1 61.9 Q67.7 56.2 61.7 53.1 Q55.7 47.5 50.6 54 Q44.7 59.7 51 65 Q54.6 70.7 59.9 66.5z"
			class="lettuce"
		/>
		<path
			d="M63.3 65.4 Q58 60.6 53.6 56.6 M60 62.4 L55.1 63.5 M58.9 61.4 L59.7 56.3 M57 59.7 L52.1 61 M56 58.8 L56.4 54"
			class="stem thin"
		/>
		<circle cx="92" cy="61" r="5" class="berry" />
		<path d="M90 56.6 l2 1.4 l2 -1.4 M92 58 v-2.4" class="stem thin" />
		<circle cx="90" cy="60.2" r="1.1" class="gloss" />
		<path d="M69 81 l-1.5 4.5 h25 l-1.5 -4.5z" class="dish" />
		<path d="M40 58 A40 9 0 0 0 120 58 C120 73.6 102 84 80 84 C58 84 40 73.6 40 58z" class="dish" />
		<path d="M45 65 q0.5 7.8 5 11.7" class="line thin" />
	{:else if motif === 'pasta'}
		<ellipse cx="80" cy="75.5" rx="30" ry="2.5" class="shade" />
		<path d="M68 71 l-1.5 4 h27 l-1.5 -4z" class="dish" />
		<ellipse cx="80" cy="58" rx="44" ry="9" class="dish" />
		<ellipse cx="80" cy="59" rx="30" ry="5.5" class="line thin" />
		<path
			d="M50 67 Q46 58.3 51.8 50.7 Q52.2 45.4 57 43.2 Q59.6 38.5 65 38.6 Q69.2 34.5 74.8 36.3 Q80 33.2 85.2 36.3 Q90.8 34.5 95 38.6 Q100.4 38.5 103 43.2 Q107.8 45.4 108.2 50.7 Q114 58.3 110 67z"
			class="noodle"
		/>
		<path d="M54 61 Q70 66 92 60.5 M56 53 Q72 48.5 90 51.5 M61 46 Q76 41.5 94 45" class="line" />
		<path
			d="M66 63.5 Q86 65 106 58 M72 55.5 Q91 57 104 50 M68 40.5 Q80 37.5 92 40"
			class="line thin"
		/>
		<g transform="translate(88 44) scale(0.8) translate(-88 -48)">
			<path
				d="M74 45 C76 40 83 38 90 39 C97 40 102 43 101 47 C100.5 50 98 50 97.5 53 C97 56 94 56 94 53 C93.5 50.5 90 51 88.5 54 C87.5 57 84.5 57 84.5 54 C84 51 80 52 78 51 C75 50 73 48 74 45z"
				class="ragu"
			/>
		</g>
		<path d="M89 38 q-1 -7 4 -10 q2 6 -4 10z M90 39 q6 -4 11 -1 q-5 4 -11 1z" class="leaf" />
		<g transform="translate(-13 -1) rotate(-20 80 44)">
			<path d="M78.4 38 V8 a1.6 1.6 0 0 1 3.2 0 V38z" class="dish" />
			<path d="M76.5 42 v5 M79.2 42 v5.5 M81.9 42 v5.5 M84.6 42 v5" class="line" />
			<path d="M75 44 q-1 4 -3.5 8 M85 44.5 q1.5 3 0.5 7" class="line" />
			<ellipse cx="80" cy="39" rx="9" ry="6.5" class="noodle" />
			<path
				d="M71.3 37.5 C75 40 85 40 88.7 37 M72.2 42 C76 44 84 44 87.8 41.5 M73 34.5 C76 36.5 84 36.5 87 34"
				class="line"
			/>
		</g>
		<path d="M36 58 A44 9 0 0 0 124 58 C122 66 106 71 80 71 C54 71 38 66 36 58z" class="dish" />
		<path d="M42 62 q3 4 8 6" class="line thin" />
		<path
			d="M54 63 C50 63.5 47.5 64.5 46.5 66.5 M106 63 C110 63.5 112.5 64.5 113.5 66.5"
			class="line"
		/>
	{:else}
		<ellipse cx="80" cy="88.5" rx="32" ry="2.5" class="shade" />
		<path d="M46 58 h-5 a3.5 3.5 0 0 0 0 7 h5z M114 58 h5 a3.5 3.5 0 0 1 0 7 h-5z" class="dish" />
		<path d="M46 54 V80 A34 8 0 0 0 114 80 V54z" class="dish" />
		<path d="M46 68 A34 8 0 0 0 114 68 V72.5 A34 8 0 0 1 46 72.5z" class="enamel" />
		<path d="M64 40 q-4 -4 0 -8 q4 -4 0 -8 M72 40 q-4 -4 0 -8 q4 -4 0 -8" class="line thin" />
		<path d="M46 54 A34 8 0 0 0 114 54 V56.5 A34 8 0 0 1 46 56.5z" class="dish" />
		<path d="M46 54 A34 8 0 0 0 114 54 C112 39 48 39 46 54z" class="dish" />
		<path d="M76 44 v-3 q4 -4 8 0 v3" class="dish" />
		<path d="M55 49 q5 -4 12 -5" class="line thin" />
	{/if}
</svg>

<style>
	/* Strokes keep one weight in screen pixels whatever a drawing's scale, so
	   every motif reads the same on a phone and on a desktop. */
	svg :global(*) {
		stroke-linecap: round;
		stroke-linejoin: round;
		vector-effect: non-scaling-stroke;
	}
	/* Dishes in the raised surface; in dark a lifted china tone, not a hole. */
	.dish {
		fill: var(--color-art-dish);
		stroke: currentColor;
		stroke-width: 1.75px;
	}
	/* Ice cream: a touch warmer than the china it sits in. */
	.cream {
		fill: color-mix(in srgb, var(--color-primary) 8%, var(--color-art-dish));
		stroke: currentColor;
		stroke-width: 1.75px;
	}
	.line,
	.stem {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.75px;
	}
	.stem {
		stroke: var(--color-success-foreground);
	}
	.thin {
		stroke-width: 1.25px;
		opacity: 0.65;
	}
	/* Batter, and the crumb showing through a loaf's scores (pale). */
	.crumb {
		fill: color-mix(in srgb, var(--color-primary) 30%, var(--color-surface-elevated));
		stroke: currentColor;
		stroke-width: 1.25px;
	}
	.crumb.pale {
		fill: color-mix(in srgb, var(--color-primary) 6%, var(--color-surface-elevated));
	}
	.crust {
		fill: color-mix(in srgb, var(--color-primary) 34%, var(--color-surface-elevated));
		stroke: currentColor;
		stroke-width: 1.75px;
	}
	/* Soup and tea: the liquid surface inside a rim. */
	.soup {
		fill: color-mix(in srgb, var(--color-primary) 40%, var(--color-surface-elevated));
	}
	.metal {
		fill: color-mix(in srgb, var(--color-text) 6%, var(--color-surface-elevated));
		stroke: currentColor;
		stroke-width: 1.75px;
	}
	.leaf {
		fill: color-mix(in srgb, var(--color-success) 80%, var(--color-surface-elevated));
		stroke: var(--color-success-foreground);
		stroke-width: 1px;
	}
	.lettuce {
		fill: color-mix(in srgb, var(--color-success) 60%, var(--color-surface-elevated));
		stroke: var(--color-success-foreground);
		stroke-width: 1px;
	}
	/* A cucumber slice: pale flesh, the rind as its outline. */
	.greens {
		fill: color-mix(in srgb, var(--color-success) 30%, var(--color-surface-elevated));
		stroke: var(--color-success-foreground);
		stroke-width: 1.75px;
	}
	.grain {
		fill: color-mix(in srgb, var(--color-primary) 60%, var(--color-surface-elevated));
		stroke: currentColor;
		stroke-width: 1px;
	}
	/* Cucumber seeds. */
	.seed {
		fill: var(--color-success-foreground);
	}
	.yolk {
		fill: var(--color-primary);
	}
	/* Spaghetti, and the sauce on them: golden noodles, a ragu a shade deeper than a tomato. */
	.noodle {
		fill: var(--color-art-noodle);
		stroke: currentColor;
		stroke-width: 1.25px;
	}
	.ragu {
		fill: color-mix(in srgb, var(--color-destructive) 85%, var(--color-primary));
	}
	.berry {
		fill: var(--color-destructive);
	}
	/* The pot's enamel band, softer than a tomato. */
	.enamel {
		fill: color-mix(in srgb, var(--color-destructive) 68%, var(--color-surface-elevated));
	}
	/* The glint on a tomato, a cherry, a yolk. */
	.gloss {
		fill: var(--color-art-gloss);
		opacity: 0.75;
	}
	.shade {
		fill: color-mix(in srgb, var(--color-primary) 14%, transparent);
	}
	/* The offset shadow disk under a dish seen from above. */
	.halo {
		fill: color-mix(in srgb, var(--color-primary) 9%, transparent);
	}
	/* A fill whose outline is drawn separately (the ice cream's drips, the batter's front). */
	.bare {
		stroke: none;
	}
</style>
