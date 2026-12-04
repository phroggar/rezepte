import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { parseNumber } from './check';
import type { Fix, Rule } from './rule';

const setTo = (n: number, set: (v: string) => void): Fix => ({
	label: m.validation_fix_set({ value: n.toLocaleString(getLocale()) }),
	apply: () => set(String(n))
});

/** Enters the nearest allowed number. */
export function clampFix(value: string, rule: Rule, set: (v: string) => void): Fix | undefined {
	const n = parseNumber(value);
	if (n === null) return undefined;
	if (rule.maximum !== undefined && n > rule.maximum) return setTo(rule.maximum, set);
	if (rule.minimum !== undefined && n < rule.minimum) return setTo(rule.minimum, set);
	return undefined;
}

/** Puts `https://` in front of an address typed without it. */
export function httpsFix(value: string, set: (v: string) => void): Fix | undefined {
	const v = value.trim();
	if (!v || /^[a-z][a-z\d+.-]*:/i.test(v) || !URL.canParse(`https://${v}`)) return undefined;
	return { label: m.validation_fix_https(), apply: () => set(`https://${v}`) };
}

const duration =
	/^(?:(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?|std|stunden?)\.?)?\s*(?:(\d+)\s*(?:m|mins?|minutes?|minuten?)?\.?)?$/;

/** Turns `1 Std.`, `1,5 h`, `90 min` or `1h30` into minutes. */
export function minutesFix(value: string, set: (v: string) => void): Fix | undefined {
	const v = value.trim().toLowerCase().replace(',', '.');
	const match = duration.exec(v);
	if (!match || (match[1] === undefined && match[2] === undefined)) return undefined;
	const minutes = Math.round(Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0));
	return String(minutes) === v ? undefined : setTo(minutes, set);
}
