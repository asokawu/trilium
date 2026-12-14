import type { Map as MapLibreGLMap } from "maplibre-gl";

import FNote from "../../../entities/fnote";
import { isTimestampVisible, parseTime } from "./time";

export const GEODATA_SOURCE_PREFIX = "geodata-source-";
export const GEODATA_ANCHOR_SOURCE_PREFIX = "geodata-anchor-source-";
export const GEODATA_BOUNDARY_SOURCE_PREFIX = "geodata-boundary-source-";
export const GEODATA_FILL_PREFIX = "geodata-fill-";
export const GEODATA_LINE_PREFIX = "geodata-line-";
export const GEODATA_BOUNDARY_PREFIX = "geodata-boundary-";
export const GEODATA_HIT_PREFIX = "geodata-hit-";
export const GEODATA_SYMBOL_PREFIX = "geodata-symbol-";

export interface GeoDataFilterConfig {
    layerAttribute: string;
    timeFromAttribute: string;
    timeToAttribute: string;
    windowYears: number;
    untimedVisible: boolean;
    groups: { values: string[]; checked: boolean }[];
    dataCollectionAttribute: string;
    collectionTimeFromAttribute: string;
    collectionTimeToAttribute: string;
    featureIdProperty: string;
    featureLayerProperty: string;
    featureTimeFromProperty: string;
    featureTimeToProperty: string;
    featureTitleProperty: string;
    featureColorProperty: string;
    overrideAttribute: string;
    displayAttributePrefix: string;
}

export type GeoDataStrokeDash = "solid" | "dashed" | "dotted";

export interface GeoDataDisplay {
    showIcon: boolean;
    iconClass: string;
    iconColor: string | null;
    showName: boolean;
    nameSize: number;
    nameColor: string | null;
    nameStyle: "regular" | "bold" | "italic" | "semibold";
    showFill: boolean;
    fillColor: string | null;
    fillOpacity: number;
    showStroke: boolean;
    strokeColor: string | null;
    strokeWidth: number;
    strokeOpacity: number;
    strokeDash: GeoDataStrokeDash;
}

export interface ParsedGeoData {
    display: GeoDataDisplay;
    features: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>[];
}

const parsedCache = new Map<string, ParsedGeoData>();

function bool(value: unknown, fallback: boolean): boolean {
    if (value === undefined || value === null) return fallback;
    if (typeof value === "boolean") return value;
    return value !== false && value !== "false" && value !== 0 && value !== "0";
}

function number(value: unknown, fallback: number): number {
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function nameStyle(value: unknown): GeoDataDisplay["nameStyle"] {
    return value === "bold" || value === "italic" || value === "semibold" ? value : "regular";
}

function strokeDash(value: unknown, fallback: GeoDataStrokeDash = "solid"): GeoDataStrokeDash {
    return value === "dashed" || value === "dotted" || value === "solid" ? value : fallback;
}

/** MapLibre's dash array is measured in line widths; no array means the line is solid. */
export function strokeDashArray(dash: GeoDataStrokeDash): number[] | undefined {
    return dash === "dashed" ? [ 2, 2 ] : dash === "dotted" ? [ 1, 2 ] : undefined;
}

function color(value: unknown): string | null {
    return typeof value === "string" && value.trim() ? value.trim() : null;
}

function opacity(value: unknown, fallback: number): number {
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : fallback;
}

/** The display defaults used when an ordinary note has no geoDisplay attributes at all. */
export function defaultDisplay(): GeoDataDisplay {
    // Ordinary notes have always worn their own icon; unlike a GeoDataCollection point they only
    // lose it when `ShowIcon=false` is set explicitly. The other fields already default to the
    // existing note fallbacks (theme label colour, `geoColor`, solid strokes).
    return { ...parseDisplay({}), showIcon: true };
}

function parseDisplay(raw: unknown): GeoDataDisplay {
    const value = raw && typeof raw === "object" && !Array.isArray(raw)
        ? raw as Record<string, unknown>
        : {};
    return {
        showIcon: bool(value.showIcon, false),
        iconClass: typeof value.iconClass === "string" ? value.iconClass.trim() : "",
        iconColor: color(value.iconColor),
        showName: bool(value.showName, false),
        nameSize: number(value.nameSize, 12),
        nameColor: color(value.nameColor),
        nameStyle: nameStyle(value.nameStyle),
        showFill: bool(value.showFill, true),
        fillColor: color(value.fillColor),
        fillOpacity: opacity(value.fillOpacity, 0.15),
        showStroke: bool(value.showStroke, true),
        strokeColor: color(value.strokeColor),
        strokeWidth: number(value.strokeWidth, 2),
        strokeOpacity: opacity(value.strokeOpacity, 1),
        strokeDash: strokeDash(value.strokeDash)
    };
}

/**
 * Per-note promoted attributes override the JSON display block so a collection's style can be
 * edited from the attribute panel without rewriting its geometry.
 */
export function displayFromNote(note: FNote, config: Pick<GeoDataFilterConfig, "displayAttributePrefix">, base: GeoDataDisplay): GeoDataDisplay {
    const prefix = config.displayAttributePrefix || "geoDisplay";
    const label = (suffix: string) => note.getLabelValue(`${prefix}${suffix}`);
    const raw = (suffix: string, fallback: unknown) => {
        const value = label(suffix);
        return value === undefined || value === null || value === "" ? fallback : value;
    };
    return {
        showIcon: bool(raw("ShowIcon", base.showIcon), base.showIcon),
        iconClass: label("IconClass") === undefined ? base.iconClass : (label("IconClass") ?? "").trim(),
        iconColor: color(raw("IconColor", base.iconColor)) ?? (label("IconColor") === "" ? null : base.iconColor),
        showName: bool(raw("ShowName", base.showName), base.showName),
        nameSize: number(raw("NameSize", base.nameSize), base.nameSize),
        nameColor: color(raw("NameColor", base.nameColor)) ?? (label("NameColor") === "" ? null : base.nameColor),
        nameStyle: nameStyle(raw("NameStyle", base.nameStyle)),
        showFill: bool(raw("ShowFill", base.showFill), base.showFill),
        fillColor: color(raw("FillColor", base.fillColor)) ?? (label("FillColor") === "" ? null : base.fillColor),
        fillOpacity: opacity(raw("FillOpacity", base.fillOpacity), base.fillOpacity),
        showStroke: bool(raw("ShowStroke", base.showStroke), base.showStroke),
        strokeColor: color(raw("StrokeColor", base.strokeColor)) ?? (label("StrokeColor") === "" ? null : base.strokeColor),
        strokeWidth: number(raw("StrokeWidth", base.strokeWidth), base.strokeWidth),
        strokeOpacity: opacity(raw("StrokeOpacity", base.strokeOpacity), base.strokeOpacity),
        strokeDash: strokeDash(raw("StrokeDash", base.strokeDash), base.strokeDash)
    };
}

/** Parses a GeoJSON FeatureCollection note body, keeping the parsed result for the blob's lifetime. */
export function parseGeoDataCollection(noteId: string, blobId: string, content: string | undefined): ParsedGeoData | null {
    if (!content || !content.trim()) return null;
    const cacheKey = `${noteId}:${blobId}`;
    const cached = parsedCache.get(cacheKey);
    if (cached) return cached;

    let parsed: unknown;
    try {
        parsed = JSON.parse(content);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

    const raw = parsed as Record<string, unknown>;
    if (raw.type !== "FeatureCollection" || !Array.isArray(raw.features)) return null;

    const features = raw.features.flatMap((entry): GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>[] => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
        const feature = entry as GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>;
        if (feature.type !== "Feature" || !feature.geometry) return [];
        return [ feature ];
    });

    const result: ParsedGeoData = { display: parseDisplay(raw.display), features };
    parsedCache.set(cacheKey, result);
    return result;
}

export function checkedLayerValues(config: Pick<GeoDataFilterConfig, "layerAttribute" | "groups">): Set<string> {
    const values = new Set<string>();
    if (!config.layerAttribute) return values;
    for (const group of config.groups ?? []) {
        if (!group.checked) continue;
        for (const value of group.values) {
            const trimmed = value.trim();
            if (trimmed) values.add(trimmed);
        }
    }
    return values;
}

function layerFilterActive(config: Pick<GeoDataFilterConfig, "layerAttribute" | "groups">): boolean {
    return !!config.layerAttribute && !!config.groups?.length;
}

/**
 * Layer filtering classifies notes and features that carry a layer value. Those without one are
 * unclassified and stay visible, including when no checkbox is checked at all.
 */
function isLayerValueVisible(values: (string | undefined | null)[], config: Pick<GeoDataFilterConfig, "layerAttribute" | "groups">): boolean {
    if (!layerFilterActive(config)) return true;

    const present = values
        .map((value) => value?.trim())
        .filter((value): value is string => !!value);
    if (!present.length) return true;

    const checked = checkedLayerValues(config);
    if (!checked.size) return false;
    return present.some((value) => checked.has(value));
}

export function isCollectionVisible(note: FNote, config: GeoDataFilterConfig, currentTime: number | null): boolean {
    if (config.layerAttribute && !isLayerValueVisible(
        note.getLabels(config.layerAttribute).map((attribute) => attribute.value), config
    )) {
        return false;
    }

    if (currentTime === null || (!config.collectionTimeFromAttribute && !config.collectionTimeToAttribute)) return true;
    const from = parseTime(note.getLabelValue(config.collectionTimeFromAttribute));
    const to = parseTime(note.getLabelValue(config.collectionTimeToAttribute));
    if (from === null && to === null) return config.untimedVisible;
    return isTimestampVisible(currentTime, from, to, config.windowYears * 365.2425 * 24 * 60 * 60 * 1000);
}

export function isFeatureVisible(feature: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>, config: GeoDataFilterConfig, currentTime: number | null): boolean {
    const properties = feature.properties ?? {};
    if (config.layerAttribute && config.featureLayerProperty) {
        const raw = properties[config.featureLayerProperty];
        const value = typeof raw === "string" ? raw : "";
        if (!isLayerValueVisible([ value ], config)) return false;
    }

    if (currentTime === null || (!config.featureTimeFromProperty && !config.featureTimeToProperty)) return true;
    const from = parseTime(properties[config.featureTimeFromProperty]);
    const to = parseTime(properties[config.featureTimeToProperty]);
    if (from === null && to === null) return config.untimedVisible;
    return isTimestampVisible(currentTime, from, to, config.windowYears * 365.2425 * 24 * 60 * 60 * 1000);
}

export function featureId(feature: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>, config: GeoDataFilterConfig): string {
    const value = feature.properties?.[config.featureIdProperty];
    if (typeof value === "string" || typeof value === "number") return String(value);
    return typeof feature.id === "string" || typeof feature.id === "number" ? String(feature.id) : "";
}

export function featureTitle(feature: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>, config: GeoDataFilterConfig): string {
    const value = feature.properties?.[config.featureTitleProperty];
    return typeof value === "string" ? value : "";
}

export function featureColor(feature: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>, config: GeoDataFilterConfig, fallback: string): string {
    const value = feature.properties?.[config.featureColorProperty];
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function ringCenter(ring: number[][]): [number, number] | null {
    if (!ring.length) return null;
    const points = ring.length > 1
        && ring[0][0] === ring[ring.length - 1][0]
        && ring[0][1] === ring[ring.length - 1][1]
        ? ring.slice(0, -1)
        : ring;
    if (!points.length) return null;
    const sum = points.reduce((acc, point) => [ acc[0] + (Number(point[0]) || 0), acc[1] + (Number(point[1]) || 0) ], [ 0, 0 ]);
    return [ sum[0] / points.length, sum[1] / points.length ];
}

/** A point on a feature where an icon and a name can stand. */
export function featureAnchor(feature: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>): [number, number] | null {
    const geometry = feature.geometry;
    if (!geometry) return null;

    switch (geometry.type) {
        case "Point":
            return [ geometry.coordinates[0], geometry.coordinates[1] ];
        case "MultiPoint":
            return geometry.coordinates[0] ? [ geometry.coordinates[0][0], geometry.coordinates[0][1] ] : null;
        case "LineString": {
            const coords = geometry.coordinates;
            const point = coords[Math.floor(coords.length / 2)];
            return point ? [ point[0], point[1] ] : null;
        }
        case "MultiLineString": {
            const line = geometry.coordinates.find((coords) => coords.length);
            if (!line) return null;
            const point = line[Math.floor(line.length / 2)];
            return [ point[0], point[1] ];
        }
        case "Polygon":
            return ringCenter(geometry.coordinates[0] ?? []);
        case "MultiPolygon": {
            const rings = geometry.coordinates.map((polygon) => polygon[0] ?? []);
            const largest = rings.sort((a, b) => b.length - a.length)[0] ?? [];
            return ringCenter(largest);
        }
        default:
            return null;
    }
}

export function anchorFeatures(
    features: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>[],
    config: GeoDataFilterConfig
): GeoJSON.FeatureCollection<GeoJSON.Point, Record<string, unknown>> {
    const anchors: GeoJSON.Feature<GeoJSON.Point, Record<string, unknown>>[] = [];
    for (const feature of features) {
        const anchor = featureAnchor(feature);
        if (!anchor) continue;
        anchors.push({
            type: "Feature",
            geometry: { type: "Point", coordinates: anchor },
            properties: {
                ...(feature.properties ?? {}),
                id: featureId(feature, config),
                name: featureTitle(feature, config)
            }
        });
    }
    return { type: "FeatureCollection", features: anchors };
}

export function geoDataHitLayers(map: MapLibreGLMap): string[] {
    return map.getLayersOrder().filter((id) => id.startsWith(GEODATA_HIT_PREFIX) || id.startsWith(GEODATA_SYMBOL_PREFIX));
}

export function isGeoDataFeature(feature: { layer?: { id?: string } }): boolean {
    const id = feature.layer?.id ?? "";
    return id.startsWith(GEODATA_HIT_PREFIX) || id.startsWith(GEODATA_SYMBOL_PREFIX);
}
