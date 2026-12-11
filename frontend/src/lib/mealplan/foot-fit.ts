/**
 * The plan card's list foot: every list its own bar while there are no more
 * than the foot holds (`most`: a column's card 1, a row 2) and each name fits
 * on one line beside its icons; else one summary bar ("2 Listen") that opens
 * them all. A name is never cut.
 */
export function fitFoot(widths: number[], row: number, most: number): 'each' | 'summary' {
	return widths.length <= most && widths.every((w) => w <= row) ? 'each' : 'summary';
}
