import { describe, expect, it } from "vitest";

import { buildBoundaryFeatures } from "./boundaries";

type Feature = GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>;

function polygon(ring: number[][], properties: Record<string, unknown> = {}): Feature {
    return {
        type: "Feature",
        properties,
        geometry: { type: "Polygon", coordinates: [ ring ] }
    };
}

function square(x: number, y: number, size = 1, properties: Record<string, unknown> = {}): Feature {
    return polygon([
        [ x, y ], [ x + size, y ], [ x + size, y + size ], [ x, y + size ], [ x, y ]
    ], properties);
}

function segmentCount(features: ReturnType<typeof buildBoundaryFeatures>): number {
    return features.reduce((total, feature) => total + feature.geometry.coordinates.length - 1, 0);
}

describe("buildBoundaryFeatures", () => {
    it("keeps an edge shared by two polygons only once", () => {
        const features = buildBoundaryFeatures([ square(0, 0), square(1, 0) ]);

        // Two squares have eight edges, one of which is shared.
        expect(segmentCount(features)).toBe(7);
        const shared = features.filter((feature) => {
            const coordinates = feature.geometry.coordinates;
            return coordinates.length === 2
                && coordinates[0][0] === 1 && coordinates[1][0] === 1;
        });
        expect(shared).toHaveLength(1);
    });

    it("merges degree-2 edges into one chain per continuous border", () => {
        const features = buildBoundaryFeatures([ square(0, 0), square(1, 0) ]);

        // Each square's three outer edges form one chain between the two shared-edge endpoints; the
        // shared edge itself stays a separate chain because its endpoints are junctions.
        expect(features).toHaveLength(3);
        const chains = features
            .map((feature) => feature.geometry.coordinates.length)
            .sort((a, b) => a - b);
        expect(chains).toEqual([ 2, 4, 4 ]);
    });

    it("keeps an isolated ring closed", () => {
        const features = buildBoundaryFeatures([ square(0, 0) ]);

        expect(features).toHaveLength(1);
        const coordinates = features[0].geometry.coordinates;
        expect(coordinates).toHaveLength(5);
        expect(coordinates[0]).toEqual(coordinates[coordinates.length - 1]);
    });

    it("includes inner rings as boundaries", () => {
        const feature: Feature = {
            type: "Feature",
            properties: {},
            geometry: {
                type: "Polygon",
                coordinates: [
                    [ [ 0, 0 ], [ 4, 0 ], [ 4, 4 ], [ 0, 4 ], [ 0, 0 ] ],
                    [ [ 1, 1 ], [ 2, 1 ], [ 2, 2 ], [ 1, 2 ], [ 1, 1 ] ]
                ]
            }
        };

        expect(segmentCount(buildBoundaryFeatures([ feature ]))).toBe(8);
    });

    it("ignores line and point features", () => {
        const line: Feature = {
            type: "Feature",
            properties: {},
            geometry: { type: "LineString", coordinates: [ [ 0, 0 ], [ 1, 1 ] ] }
        };
        expect(buildBoundaryFeatures([ line ])).toEqual([]);
    });

    it("inherits the layer and time properties of the contributing feature", () => {
        const features = buildBoundaryFeatures([ square(0, 0, 1, { layer: "region", from: "2020" }) ]);

        expect(features[0].properties).toMatchObject({ layer: "region", from: "2020" });
    });

    it("dedupes edges that only differ below the quantization precision", () => {
        const first = square(0, 0);
        const second = square(0.9999999, 0);

        expect(segmentCount(buildBoundaryFeatures([ first, second ]))).toBe(7);
    });
});
