import { createExpression } from "@maplibre/maplibre-gl-style-spec";
import type { ExpressionSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";

import { isTimestampVisible, parseTime, timeVisibilityExpression } from "./time";

/** Runs a generated filter the way MapLibre will, against one synthetic feature. */
function visible(expression: ExpressionSpecification, properties: Record<string, unknown> = {}): boolean {
    const compiled = createExpression(expression, "filter") as unknown as { result: unknown; value: unknown };
    const styleExpression = [ compiled.value, compiled.result ].find(
        (candidate): candidate is { evaluate(...args: unknown[]): unknown } =>
            !!candidate && typeof (candidate as { evaluate?: unknown }).evaluate === "function"
    );
    if (!styleExpression) {
        throw new Error(`MapLibre rejected the time filter: ${JSON.stringify(compiled)}`);
    }

    return Boolean(styleExpression.evaluate(
        { zoom: 0 },
        { type: "Feature", geometry: { type: "Point", coordinates: [ 0, 0 ] }, properties }
    ));
}

describe("timeVisibilityExpression", () => {
    it("agrees with isTimestampVisible for intervals, points and the window around them", () => {
        const cases = [
            { current: 10, from: 0, to: 20 },
            { current: 23, from: 0, to: 20 },
            { current: -1, from: 0, to: 20 },
            { current: 25, from: 20, to: 0 },
            { current: 21, from: 20, to: 0 },
            { current: 30, from: null, to: 20 },
            { current: 18, from: null, to: 20 }
        ];

        for (const { current, from, to } of cases) {
            const expression = timeVisibilityExpression({
                current, from, to, windowMs: 2, untimedVisible: false
            });
            expect(visible(expression), `${current} in ${from}..${to}`).toBe(isTimestampVisible(current, from, to, 2));
        }
    });

    it("reads feature bounds from the numeric mirror properties", () => {
        const expression = timeVisibilityExpression({
            current: 10,
            from: null,
            to: null,
            windowMs: 2,
            untimedVisible: false,
            fromProperty: "__geodataTimeFrom",
            toProperty: "__geodataTimeTo"
        });

        expect(visible(expression, { __geodataTimeFrom: 0, __geodataTimeTo: 20 })).toBe(true);
        const nearStart = timeVisibilityExpression({
            current: 1,
            from: null,
            to: null,
            windowMs: 2,
            untimedVisible: false,
            fromProperty: "__geodataTimeFrom",
            toProperty: "__geodataTimeTo"
        });
        expect(visible(nearStart, { __geodataTimeFrom: 0 })).toBe(true);
        expect(visible(expression, { __geodataTimeTo: 20 })).toBe(false);
        expect(visible(expression, {})).toBe(false);
    });

    it("keeps untimed features under the configured rule", () => {
        for (const untimedVisible of [ true, false ]) {
            const expression = timeVisibilityExpression({
                current: 10,
                from: null,
                to: null,
                windowMs: 2,
                untimedVisible
            });
            expect(visible(expression)).toBe(untimedVisible);
        }
    });

    it("does not filter when only one bound is configured, as the JS filter does", () => {
        const expression = timeVisibilityExpression({
            current: 10,
            from: 0,
            to: null,
            windowMs: 2,
            untimedVisible: false,
            enabled: false
        });
        expect(visible(expression)).toBe(true);
    });

    it("handles the negative years used by the timeline", () => {
        const from = parseTime("-202");
        const to = parseTime("220");
        const current = parseTime("-200");
        expect(from).not.toBeNull();
        expect(to).not.toBeNull();
        expect(current).not.toBeNull();

        const expression = timeVisibilityExpression({
            current, from, to, windowMs: 2 * 365.2425 * 24 * 60 * 60 * 1000, untimedVisible: false
        });
        expect(visible(expression)).toBe(true);
    });
});
