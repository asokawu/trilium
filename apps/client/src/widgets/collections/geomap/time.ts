/**
 * Time values shared by the map's filters. Labels may still carry a plain signed year, while
 * GeoDataCollection notes carry Date strings precise to a day or a moment. Both are converted to a
 * UTC timestamp here so the rest of the map never has to care which spelling it came from.
 */

import type { ExpressionSpecification } from "maplibre-gl";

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

interface TimeVisibilityOptions {
    current: number | null;
    from: number | null;
    to: number | null;
    windowMs: number;
    untimedVisible: boolean;
    /** Mirrors the existing rule: time filtering is active only when both bounds are configured. */
    enabled?: boolean;
    /** When set, the bound is read from this feature property instead of the constant above. */
    fromProperty?: string;
    toProperty?: string;
}

/**
 * The map-expression twin of `isTimestampVisible`. Constant bounds describe the collection note;
 * property bounds describe each feature. Keeping the test in an expression lets a time change call
 * `setFilter` instead of rebuilding the source and all of its layers.
 */
export function timeVisibilityExpression(options: TimeVisibilityOptions): ExpressionSpecification {
    const { current, from, to, windowMs, untimedVisible, enabled = true, fromProperty, toProperty } = options;
    if (!enabled || current === null) return true as unknown as ExpressionSpecification;

    const fromRef: unknown = fromProperty ? [ "get", fromProperty ] : from;
    const toRef: unknown = toProperty ? [ "get", toProperty ] : to;
    // A comparison of two bare numbers is classified as a legacy filter by MapLibre, even inside
    // an expression. Wrapping constant bounds in `literal` keeps the whole filter expression-only.
    const asExpression = (value: unknown): unknown => typeof value === "number" ? [ "literal", value ] : value;
    const hasFrom: unknown = fromProperty ? [ "!=", fromRef, null ] : from !== null;
    const hasTo: unknown = toProperty ? [ "!=", toRef, null ] : to !== null;

    if (hasFrom === false && hasTo === false) {
        return (untimedVisible ? true : false) as unknown as ExpressionSpecification;
    }

    const interval: unknown = hasFrom === false || hasTo === false
        ? false
        : [
            "all",
            hasFrom,
            hasTo,
            [ "<=", asExpression(fromRef), asExpression(toRef) ],
            [ ">=", current, [ "-", fromRef, windowMs ] ],
            [ "<=", current, [ "+", toRef, windowMs ] ]
        ];
    // `from` wins over `to` for a point, matching `isTimestampVisible`. A missing constant bound is
    // left out of the `case` entirely: MapLibre type-checks every branch, and a literal `null`
    // branch would make an otherwise numeric expression invalid.
    const configuredFrom = !!fromProperty || from !== null;
    const configuredTo = !!toProperty || to !== null;
    const pointRef: unknown = !configuredFrom
        ? toRef
        : !configuredTo
            ? fromRef
            : [ "case", hasFrom, fromRef, toRef ];
    const point: unknown = [
        "all",
        [ "any", hasFrom, hasTo ],
        [ "<=", [ "abs", [ "-", current, pointRef ] ], windowMs ]
    ];
    const untimed: unknown = [ "all", [ "!", hasFrom ], [ "!", hasTo ] ];

    return [ "any", interval, point, [ "all", untimed, untimedVisible ] ] as ExpressionSpecification;
}

export interface GlobalTimeRange {
    from: number;
    to: number;
    fromMs: number;
    toMs: number;
}

function parseRangeYear(value: unknown): number | null {
    if (typeof value === "number") {
        return Number.isSafeInteger(value) ? value : null;
    }
    if (typeof value !== "string") return null;
    const match = /^[+-]?\d+$/.exec(value.trim());
    if (!match) return null;
    const year = Number(match[0]);
    return Number.isSafeInteger(year) ? year : null;
}

/** Reads the shared config note. `from`/`to` are inclusive integer years, so year 50 ends at its last millisecond. */
export function parseGlobalTimeRange(content: unknown): GlobalTimeRange | null {
    let parsed = content;
    if (typeof content === "string") {
        if (!content.trim()) return null;
        try {
            parsed = JSON.parse(content);
        } catch {
            return null;
        }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

    const record = parsed as Record<string, unknown>;
    const from = parseRangeYear(record.from);
    const to = parseRangeYear(record.to);
    if (from === null || to === null || from > to) return null;

    const fromMs = dateFromParts(from, 1, 1, 0, 0, 0);
    const nextYearMs = dateFromParts(to + 1, 1, 1, 0, 0, 0);
    if (fromMs === null || nextYearMs === null) return null;

    return { from, to, fromMs, toMs: nextYearMs - 1 };
}

/** An interval is inside when any part of it overlaps the global range. Untimed items keep their configured default. */
export function isGloballyVisible(from: number | null, to: number | null, range: GlobalTimeRange | null, untimedVisible = true): boolean {
    if (!range) return true;
    if (from === null && to === null) return untimedVisible;

    const first = from ?? to as number;
    const second = to ?? first;
    return Math.min(first, second) <= range.toMs && Math.max(first, second) >= range.fromMs;
}

/** MapLibre twin of `isGloballyVisible`, so GeoData features can be filtered without reloading their source. */
export function globalTimeRangeExpression(
    range: GlobalTimeRange | null,
    from: number | null,
    to: number | null,
    untimedVisible: boolean,
    fromProperty?: string,
    toProperty?: string
): ExpressionSpecification {
    if (!range) return true as unknown as ExpressionSpecification;

    const fromRef: unknown = fromProperty ? [ "get", fromProperty ] : from;
    const toRef: unknown = toProperty ? [ "get", toProperty ] : to;
    const asExpression = (value: unknown): unknown => typeof value === "number" ? [ "literal", value ] : value;
    const hasFrom: unknown = fromProperty ? [ "!=", fromRef, null ] : from !== null;
    const hasTo: unknown = toProperty ? [ "!=", toRef, null ] : to !== null;

    if (hasFrom === false && hasTo === false) {
        return (untimedVisible ? true : false) as unknown as ExpressionSpecification;
    }

    const interval: unknown = hasFrom === false || hasTo === false
        ? false
        : [
            "all",
            hasFrom,
            hasTo,
            [ "<=", asExpression(fromRef), asExpression(toRef) ],
            [ "<=", asExpression(fromRef), [ "literal", range.toMs ] ],
            [ ">=", asExpression(toRef), [ "literal", range.fromMs ] ]
        ];
    const configuredFrom = !!fromProperty || from !== null;
    const configuredTo = !!toProperty || to !== null;
    const pointRef: unknown = !configuredFrom
        ? toRef
        : !configuredTo
            ? fromRef
            : [ "case", hasFrom, fromRef, toRef ];
    const point: unknown = [
        "all",
        [ "any", hasFrom, hasTo ],
        [ "<=", asExpression(pointRef), [ "literal", range.toMs ] ],
        [ ">=", asExpression(pointRef), [ "literal", range.fromMs ] ]
    ];
    const untimed: unknown = [ "all", [ "!", hasFrom ], [ "!", hasTo ] ];

    return [ "any", interval, point, [ "all", untimed, untimedVisible ] ] as ExpressionSpecification;
}
