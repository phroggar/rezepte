/** A message with one part in bold: the part's value is this marker, and the text is cut at it. */
export const MARK = '⁣';
export const cut = (text: string) => text.split(MARK);
