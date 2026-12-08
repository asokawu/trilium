/**
 * Time values shared by the map's filters. Labels may still carry a plain signed year, while
 * GeoDataCollection notes carry Date strings precise to a day or a moment. Both are converted to a
 * UTC timestamp here so the rest of the map never has to care which spelling it came from.
 */

const MS_PER_YEAR = 365.2425 * 24 * 60 * 60 * 1000;

/** JavaScript's Date constructor treats 0–99 as 1900–1999, so years are set explicitly. */
function dateFromParts(year: number, month: number, day: number, hour: number, minute: number, second: number): number | null {
    if (!Number.isSafeInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) {
        return null;
    }

    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, 0);

    // Reject dates that rolled over (e.g. February 30th).
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
        return null;
    }

    return Number.isFinite(date.getTime()) ? date.getTime() : null;
}

function parseYearToken(token: string): number | null {
    if (!/^[+-]?\d+$/.test(token)) return null;
    const year = Number(token);
    return Number.isSafeInteger(year) ? year : null;
}

/**
 * Parses a plain year or a Date string into a UTC timestamp.
 *
 * Accepted: `116`, `-202`, `-000202-01-01`, `0220-01-01`, and an optional time part. A bare year
 * means January 1st of that year at 00:00 UTC.
 */
export function parseTime(value: unknown): number | null {
    if (typeof value === "number") {
        return Number.isSafeInteger(value) ? dateFromParts(value, 1, 1, 0, 0, 0) : null;
    }

    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return null;

    const year = parseYearToken(trimmed);
    if (year !== null) return dateFromParts(year, 1, 1, 0, 0, 0);

    const match = /^([+-]?\d{4,6})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?Z?$/.exec(trimmed);
    if (!match) return null;

    return dateFromParts(
        parseYearToken(match[1]) ?? 0,
        Number(match[2]),
        Number(match[3]),
        match[4] ? Number(match[4]) : 0,
        match[5] ? Number(match[5]) : 0,
        match[6] ? Number(match[6]) : 0
    );
}

/** Turns the configured year window into milliseconds, so Date-level precision survives. */
export function windowYearsToMs(years: number): number {
    return Number.isFinite(years) ? years * MS_PER_YEAR : 0;
}

/** Whether a current timestamp falls inside a from/to interval expanded by the shared window. */
export function isTimestampVisible(current: number, from: number | null, to: number | null, windowMs: number): boolean {
    if (from === null && to === null) return false;
    if (from !== null && to !== null && from <= to) {
        return current >= from - windowMs && current <= to + windowMs;
    }

    const point = from ?? to as number;
    return Math.abs(current - point) <= windowMs;
}
