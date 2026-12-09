/**
 * Turns polygon outlines into one shared boundary network.
 *
 * Adjacent polygons repeat the edge they have in common. Drawing every polygon's outline makes two
 * identical dashed lines start at different phases, so the gaps get filled in and the border looks
 * solid. Here each undirected edge is kept once and degree-2 chains are merged into polylines, so a
 * shared border is a single line with a single dash phase.
 */

/** Coordinates are rounded to this many decimals before comparing; ~0.1 m at the equator. */
const QUANTIZE = 1e6;

type Point = [ number, number ];

interface Edge {
    /** Quantized key of the first endpoint. */
    a: string;
    /** Quantized key of the second endpoint. */
    b: string;
    /** Properties of the feature that first contributed this edge. */
    properties: Record<string, unknown>;
}

interface NodeIndex {
    coordinates: Map<string, Point>;
    adjacency: Map<string, number[]>;
}

function quantize(value: number): number {
    return Math.round(value * QUANTIZE) / QUANTIZE;
}

function nodeKey(coordinates: Point): string {
    return `${Math.round(coordinates[0] * QUANTIZE)}:${Math.round(coordinates[1] * QUANTIZE)}`;
}

function edgeKey(a: string, b: string): string {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function ringPoints(ring: number[][]): Point[] {
    const points: Point[] = [];
    for (const pair of ring) {
        const x = Number(pair[0]);
        const y = Number(pair[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        points.push([ quantize(x), quantize(y) ]);
    }
    return points;
}

/** Rings are closed; a ring whose last point repeats the first is walked as-is and closes itself. */
function appendRingEdges(ring: number[][], properties: Record<string, unknown>, nodes: NodeIndex, edges: Map<string, Edge>) {
    const points = ringPoints(ring);
    if (points.length < 2) return;

    const closed = nodeKey(points[0]) === nodeKey(points[points.length - 1]);
    const count = closed ? points.length - 1 : points.length;

    for (let index = 0; index < count; index++) {
        const from = points[index];
        const to = points[(index + 1) % points.length];
        const keyA = nodeKey(from);
        const keyB = nodeKey(to);
        if (keyA === keyB) continue;

        const key = edgeKey(keyA, keyB);
        if (edges.has(key)) continue;

        if (!nodes.coordinates.has(keyA)) nodes.coordinates.set(keyA, from);
        if (!nodes.coordinates.has(keyB)) nodes.coordinates.set(keyB, to);
        edges.set(key, { a: keyA, b: keyB, properties });
    }
}

function polygonRings(geometry: GeoJSON.Geometry): number[][][] {
    if (geometry.type === "Polygon") return [ geometry.coordinates ];
    if (geometry.type === "MultiPolygon") return geometry.coordinates;
    return [];
}

/**
 * Builds de-duplicated boundary polylines from a collection's polygon features.
 *
 * Line and point features are ignored: they keep their own stroke, and merging them would break
 * their per-feature styling. The returned features inherit the properties of the first feature that
 * contributed each chain, which keeps the configured layer and time properties filterable.
 */
export function buildBoundaryFeatures(
    features: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>[]
): GeoJSON.Feature<GeoJSON.LineString, Record<string, unknown>>[] {
    const nodes: NodeIndex = { coordinates: new Map(), adjacency: new Map() };
    const edges = new Map<string, Edge>();

    for (const feature of features) {
        if (!feature.geometry) continue;
        const rings = polygonRings(feature.geometry);
        if (!rings.length) continue;
        const properties = feature.properties ?? {};
        for (const polygon of rings) {
            for (const ring of polygon) {
                appendRingEdges(ring, properties, nodes, edges);
            }
        }
    }
    if (!edges.size) return [];

    const list = [ ...edges.values() ];
    for (let index = 0; index < list.length; index++) {
        const edge = list[index];
        const a = nodes.adjacency.get(edge.a);
        if (a) a.push(index);
        else nodes.adjacency.set(edge.a, [ index ]);
        const b = nodes.adjacency.get(edge.b);
        if (b) b.push(index);
        else nodes.adjacency.set(edge.b, [ index ]);
    }

    const visited = new Uint8Array(list.length);
    const coordinate = (key: string): Point => nodes.coordinates.get(key) ?? [ 0, 0 ];
    const other = (edge: Edge, key: string): string => (edge.a === key ? edge.b : edge.a);

    /** Walks away from `start` while the path stays unambiguous (every node has exactly two edges). */
    const extend = (start: string): string[] => {
        const keys: string[] = [];
        let current = start;
        while (true) {
            const incident = nodes.adjacency.get(current);
            if (!incident || incident.length !== 2) break;
            const next = incident.find((index) => !visited[index]);
            if (next === undefined) break;
            visited[next] = 1;
            const edge = list[next];
            const destination = other(edge, current);
            keys.push(destination);
            current = destination;
        }
        return keys;
    };

    const output: GeoJSON.Feature<GeoJSON.LineString, Record<string, unknown>>[] = [];
    for (let index = 0; index < list.length; index++) {
        if (visited[index]) continue;
        visited[index] = 1;
        const edge = list[index];

        const forward = extend(edge.b);
        const backward = extend(edge.a);

        const keys: string[] = [];
        for (let cursor = backward.length - 1; cursor >= 0; cursor--) keys.push(backward[cursor]);
        keys.push(edge.a, edge.b);
        for (const key of forward) keys.push(key);

        // An isolated ring ends where it began. Keeping the repeated point is what makes the
        // LineString close; dropping it would leave the last side unpainted.
        output.push({
            type: "Feature",
            properties: { ...edge.properties },
            geometry: { type: "LineString", coordinates: keys.map(coordinate) }
        });
    }
    return output;
}
