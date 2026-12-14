/**
 * A GeoDataCollection layer is installed once, then time and layer-group changes only swap its
 * MapLibre filters: the source and every layer stay in place, and an unrelated group does nothing.
 */
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildNote } from "../../../test/easy-froca";
import { defaultDisplay, displayFromNote, GEODATA_BOUNDARY_PREFIX, GEODATA_BOUNDARY_SOURCE_PREFIX, GEODATA_HIT_PREFIX, GEODATA_LINE_PREFIX, GEODATA_SOURCE_PREFIX, GEODATA_SYMBOL_PREFIX, type GeoDataFilterConfig } from "./geodata";
import GeoDataLayer from "./GeoDataLayer";
import { MapStyleLoaded, ParentMap } from "./map";
import { parseTime } from "./time";

const { GEOJSON, blobState } = vi.hoisted(() => ({
    GEOJSON: JSON.stringify({
        type: "FeatureCollection",
        display: { showFill: true, showStroke: true, showIcon: false, showName: false },
        features: [ {
            type: "Feature",
            properties: { id: "place-1", layer: "A", from: "2020", to: "2021" },
            geometry: { type: "Point", coordinates: [ 0, 0 ] }
        } ]
    }),
    blobState: { content: "" }
}));

const POLYGONS = JSON.stringify({
    type: "FeatureCollection",
    display: { showFill: true, showStroke: true, showIcon: false, showName: false },
    features: [
        {
            type: "Feature",
            properties: { id: "region-1", layer: "region", from: "2020", to: "2021" },
            geometry: { type: "Polygon", coordinates: [ [ [ 0, 0 ], [ 1, 0 ], [ 1, 1 ], [ 0, 1 ], [ 0, 0 ] ] ] }
        },
        {
            type: "Feature",
            properties: { id: "region-2", layer: "region", from: "2020", to: "2021" },
            geometry: { type: "Polygon", coordinates: [ [ [ 1, 0 ], [ 2, 0 ], [ 2, 1 ], [ 1, 1 ], [ 1, 0 ] ] ] }
        }
    ]
});

const ICON_JSON = JSON.stringify({
    type: "FeatureCollection",
    display: {
        showIcon: true, iconClass: "bx bx-star", iconColor: "#123456",
        showFill: false, showStroke: false, showName: false
    },
    features: [ {
        type: "Feature",
        properties: { id: "place-icon", color: "#abcdef" },
        geometry: { type: "Point", coordinates: [ 0, 0 ] }
    } ]
});

const ICON_JSON_WITHOUT_COLOR = JSON.stringify({
    type: "FeatureCollection",
    display: {
        showIcon: true, iconClass: "bx bx-star",
        showFill: false, showStroke: false, showName: false
    },
    features: [ {
        type: "Feature",
        properties: { id: "place-icon", color: "#abcdef" },
        geometry: { type: "Point", coordinates: [ 0, 0 ] }
    } ]
});

vi.mock("maplibre-gl", () => ({ GeolocateControl: class {}, Popup: class {}, setWorkerUrl: vi.fn() }));
vi.mock("../../react/hooks/note", () => ({ useNoteBlob: () => ({ blobId: "geodata-blob", content: blobState.content }) }));
vi.mock("../../../services/icon_glyphs", () => ({
    renderIconImage: vi.fn(async () => "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")
}));

function fakeMap() {
    const sources = new Map<string, { data: unknown; setData(data: unknown): void }>();
    const layers = new Map<string, Record<string, unknown>>();
    const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
    const filterCalls: { id: string; filter: unknown }[] = [];
    const setDataCalls: string[] = [];
    const removals: string[] = [];

    return {
        sources,
        layers,
        filterCalls,
        setDataCalls,
        removals,

        on(type: string, listener: (...args: unknown[]) => void) {
            listeners.set(type, [ ...(listeners.get(type) ?? []), listener ]);
        },
        off(type: string, listener: (...args: unknown[]) => void) {
            listeners.set(type, (listeners.get(type) ?? []).filter((candidate) => candidate !== listener));
        },
        getSource(id: string) {
            return sources.get(id);
        },
        addSource(id: string, source: { data: unknown }) {
            sources.set(id, {
                ...source,
                setData(data: unknown) {
                    setDataCalls.push(id);
                    sources.get(id)!.data = data;
                }
            });
        },
        getLayer(id: string) {
            return layers.get(id);
        },
        addLayer(layer: { id: string } & Record<string, unknown>) {
            layers.set(layer.id, { ...layer });
        },
        setFilter(id: string, filter: unknown) {
            filterCalls.push({ id, filter });
            const layer = layers.get(id);
            if (layer) layer.filter = filter;
        },
        removeLayer(id: string) {
            removals.push(`layer:${id}`);
            layers.delete(id);
        },
        removeSource(id: string) {
            removals.push(`source:${id}`);
            sources.delete(id);
        },
        hasImage() {
            return true;
        },
        addImage() {},
        getLayersOrder() {
            return [ ...layers.keys() ];
        }
    };
}

const CONFIG: GeoDataFilterConfig = {
    layerAttribute: "geoLayer",
    timeFromAttribute: "timeFrom",
    timeToAttribute: "timeTo",
    windowYears: 0,
    untimedVisible: false,
    groups: [],
    dataCollectionAttribute: "geoDataCollection",
    collectionTimeFromAttribute: "collectionFrom",
    collectionTimeToAttribute: "collectionTo",
    featureIdProperty: "id",
    featureLayerProperty: "layer",
    featureTimeFromProperty: "from",
    featureTimeToProperty: "to",
    featureTitleProperty: "name",
    featureColorProperty: "color",
    overrideAttribute: "geoOverrideFeature",
    displayAttributePrefix: "geoDisplay"
};

describe("GeoDataLayer", () => {
    let container: HTMLElement;

    beforeEach(() => {
        blobState.content = GEOJSON;
        container = document.createElement("div");
        document.body.appendChild(container);
    });

    afterEach(() => {
        render(null, container);
        container.remove();
    });

    function renderLayer(
        map: ReturnType<typeof fakeMap>,
        note: ReturnType<typeof buildNote>,
        currentTime: number | null,
        onSelectFeature: () => void,
        config: GeoDataFilterConfig = CONFIG
    ) {
        act(() => {
            render(
                <ParentMap.Provider value={map as never}>
                    <MapStyleLoaded.Provider value={true}>
                        <GeoDataLayer
                            note={note}
                            config={config}
                            currentTime={currentTime}
                            isDarkTheme={false}
                            revision={1}
                            onSelectFeature={onSelectFeature}
                        />
                    </MapStyleLoaded.Provider>
                </ParentMap.Provider>,
                container
            );
        });
    }

    it("swaps filters in place when the current time changes", () => {
        const map = fakeMap();
        const note = buildNote({
            id: "geodata-note-1",
            title: "GeoData collection",
            "#collectionFrom": "2020",
            "#collectionTo": "2021"
        });
        const onSelectFeature = vi.fn();
        renderLayer(map, note, parseTime("2020"), onSelectFeature);

        const sourceId = `${GEODATA_SOURCE_PREFIX}geodata-note-1`;
        const hitId = `${GEODATA_HIT_PREFIX}geodata-note-1`;
        const source = map.sources.get(sourceId);
        const hit = map.layers.get(hitId);
        const layerIds = [ ...map.layers.keys() ];
        const firstFilter = hit?.filter;
        expect(layerIds).toHaveLength(4);
        expect(source).toBeDefined();
        expect(hit).toBeDefined();

        map.filterCalls.length = 0;
        renderLayer(map, note, parseTime("2050"), onSelectFeature);

        expect(map.filterCalls.map((call) => call.id).sort()).toEqual([ ...layerIds ].sort());
        expect(map.removals).toEqual([]);
        expect(map.sources.get(sourceId)).toBe(source);
        expect(map.layers.get(hitId)).toBe(hit);
        expect(map.layers.get(hitId)?.filter).not.toBe(firstFilter);
    });

    it("flips a checked layer group's filter without rebuilding its source or layers", () => {
        const map = fakeMap();
        const note = buildNote({ id: "geodata-note-2", title: "GeoData collection", "#geoLayer": "A" });
        const onSelectFeature = vi.fn();
        const checked = { ...CONFIG, groups: [ { name: "A", values: [ "A" ], checked: true } ] };
        const unchecked = { ...CONFIG, groups: [ { name: "A", values: [ "A" ], checked: false } ] };
        renderLayer(map, note, null, onSelectFeature, checked);

        const sourceId = `${GEODATA_SOURCE_PREFIX}geodata-note-2`;
        const hitId = `${GEODATA_HIT_PREFIX}geodata-note-2`;
        const source = map.sources.get(sourceId);
        const hit = map.layers.get(hitId);
        const layerIds = [ ...map.layers.keys() ];
        const firstFilter = hit?.filter;
        expect(layerIds).toHaveLength(4);

        map.filterCalls.length = 0;
        renderLayer(map, note, null, onSelectFeature, unchecked);

        expect(map.filterCalls.map((call) => call.id).sort()).toEqual([ ...layerIds ].sort());
        expect(map.setDataCalls).toEqual([]);
        expect(map.removals).toEqual([]);
        expect(map.sources.get(sourceId)).toBe(source);
        expect(map.layers.get(hitId)).toBe(hit);
        expect(map.layers.get(hitId)?.filter).not.toBe(firstFilter);
    });

    it("leaves the layer untouched when an unrelated group is toggled", () => {
        const map = fakeMap();
        const note = buildNote({ id: "geodata-note-3", title: "GeoData collection", "#geoLayer": "A" });
        const onSelectFeature = vi.fn();
        const groups = [
            { name: "A", values: [ "A" ], checked: true },
            { name: "C", values: [ "C" ], checked: false }
        ];
        const changedGroups = groups.map((group, index) => index === 1 ? { ...group, checked: true } : group);
        renderLayer(map, note, null, onSelectFeature, { ...CONFIG, groups });

        const sourceId = `${GEODATA_SOURCE_PREFIX}geodata-note-3`;
        const hitId = `${GEODATA_HIT_PREFIX}geodata-note-3`;
        const source = map.sources.get(sourceId);
        const hit = map.layers.get(hitId);
        const firstFilter = hit?.filter;

        map.filterCalls.length = 0;
        renderLayer(map, note, null, onSelectFeature, { ...CONFIG, groups: changedGroups });

        expect(map.filterCalls).toEqual([]);
        expect(map.setDataCalls).toEqual([]);
        expect(map.removals).toEqual([]);
        expect(map.sources.get(sourceId)).toBe(source);
        expect(map.layers.get(hitId)).toBe(hit);
        expect(map.layers.get(hitId)?.filter).toBe(firstFilter);
    });

    it("paints the stroke with the configured dash pattern", () => {
        const map = fakeMap();
        const note = buildNote({
            id: "geodata-note-4",
            title: "GeoData collection",
            "#geoDisplayStrokeDash": "dashed"
        });
        renderLayer(map, note, null, vi.fn());

        const line = map.layers.get(`${GEODATA_LINE_PREFIX}geodata-note-4`);
        const paint = line?.paint as Record<string, unknown> | undefined;
        expect(paint?.["line-dasharray"]).toEqual([ 2, 2 ]);
    });

    it("strokes polygons from the shared boundary network instead of each ring", () => {
        blobState.content = POLYGONS;
        const map = fakeMap();
        const note = buildNote({
            id: "geodata-note-5",
            title: "GeoData collection",
            "#geoDisplayStrokeDash": "dashed"
        });
        renderLayer(map, note, null, vi.fn());

        const lineId = `${GEODATA_LINE_PREFIX}geodata-note-5`;
        const boundaryId = `${GEODATA_BOUNDARY_PREFIX}geodata-note-5`;
        const boundarySource = map.sources.get(`${GEODATA_BOUNDARY_SOURCE_PREFIX}geodata-note-5`);
        const boundaryData = boundarySource?.data as { features: unknown[] } | undefined;

        // Two adjacent squares have eight edges; the shared one is drawn once, and the remaining
        // edges merge into one chain per square. The polygon features themselves stop being stroked.
        expect(boundaryData?.features).toHaveLength(3);
        expect(JSON.stringify(map.layers.get(lineId)?.filter)).toContain("geometry-type");

        const boundaryPaint = map.layers.get(boundaryId)?.paint as Record<string, unknown> | undefined;
        expect(boundaryPaint?.["line-dasharray"]).toEqual([ 2, 2 ]);
    });

    it("strokes solid polygons directly, without building a boundary network", () => {
        blobState.content = POLYGONS;
        const map = fakeMap();
        const note = buildNote({ id: "geodata-note-6", title: "GeoData collection" });
        renderLayer(map, note, null, vi.fn());

        expect(map.sources.has(`${GEODATA_BOUNDARY_SOURCE_PREFIX}geodata-note-6`)).toBe(false);
        expect(map.layers.size).toBe(4);
        expect(JSON.stringify(map.layers.get(`${GEODATA_LINE_PREFIX}geodata-note-6`)?.filter)).not.toContain("geometry-type");
    });

    it("reads all six ordinary-note display attributes under the configured prefix", () => {
        const note = buildNote({
            title: "Styled ordinary note",
            "#mapDisplayShowIcon": "false",
            "#mapDisplayIconClass": "bx bx-star",
            "#mapDisplayNameColor": "#ff0000",
            "#mapDisplayFillColor": "#00ff00",
            "#mapDisplayStrokeColor": "#0000ff",
            "#mapDisplayStrokeDash": "dotted"
        });

        const display = displayFromNote(note, { displayAttributePrefix: "mapDisplay" }, defaultDisplay());
        expect(display).toMatchObject({
            showIcon: false,
            iconClass: "bx bx-star",
            nameColor: "#ff0000",
            fillColor: "#00ff00",
            strokeColor: "#0000ff",
            strokeDash: "dotted"
        });
    });

    it("uses display.iconColor for the collection icon", () => {
        blobState.content = ICON_JSON;
        const map = fakeMap();
        const note = buildNote({
            id: "geodata-icon-1", title: "GeoData collection", "#geoDisplayIconClass": "bx bx-star"
        });
        renderLayer(map, note, null, vi.fn());

        expect(map.layers.get(`${GEODATA_SYMBOL_PREFIX}geodata-icon-1`)?.layout)
            .toMatchObject({ "icon-image": "marker|#123456|bx bx-star" });
    });

    it("lets the note's IconColor label override display.iconColor", () => {
        blobState.content = ICON_JSON;
        const map = fakeMap();
        const note = buildNote({
            id: "geodata-icon-2", title: "GeoData collection",
            "#geoDisplayIconClass": "bx bx-star", "#geoDisplayIconColor": "#ff00ff"
        });
        renderLayer(map, note, null, vi.fn());

        expect(map.layers.get(`${GEODATA_SYMBOL_PREFIX}geodata-icon-2`)?.layout)
            .toMatchObject({ "icon-image": "marker|#ff00ff|bx bx-star" });
    });

    it("falls back to the first feature colour when no icon colour is configured", () => {
        blobState.content = ICON_JSON_WITHOUT_COLOR;
        const map = fakeMap();
        const note = buildNote({
            id: "geodata-icon-3", title: "GeoData collection", "#geoDisplayIconClass": "bx bx-star"
        });
        renderLayer(map, note, null, vi.fn());

        expect(map.layers.get(`${GEODATA_SYMBOL_PREFIX}geodata-icon-3`)?.layout)
            .toMatchObject({ "icon-image": "marker|#abcdef|bx bx-star" });
    });

    it("treats an empty IconColor label as falling back to the feature colour", () => {
        blobState.content = ICON_JSON_WITHOUT_COLOR;
        const map = fakeMap();
        const note = buildNote({
            id: "geodata-icon-4", title: "GeoData collection",
            "#geoDisplayIconClass": "bx bx-star", "#geoDisplayIconColor": ""
        });
        renderLayer(map, note, null, vi.fn());

        expect(map.layers.get(`${GEODATA_SYMBOL_PREFIX}geodata-icon-4`)?.layout)
            .toMatchObject({ "icon-image": "marker|#abcdef|bx bx-star" });
    });
});
