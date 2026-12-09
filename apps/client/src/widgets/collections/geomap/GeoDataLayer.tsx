import type { ExpressionSpecification, FilterSpecification, GeoJSONSource } from "maplibre-gl";
import { useContext, useEffect, useMemo, useRef } from "preact/hooks";

import type FNote from "../../../entities/fnote";
import { useNoteBlob } from "../../react/hooks/note";
import { buildMarkerImage, DEFAULT_MARKER_COLOR, markerImageId } from "./Markers";
import { MapStyleLoaded, ParentMap } from "./map";
import {
    anchorFeatures,
    checkedLayerValues,
    displayFromNote,
    featureColor,
    featureId,
    GEODATA_ANCHOR_SOURCE_PREFIX,
    GEODATA_FILL_PREFIX,
    GEODATA_HIT_PREFIX,
    GEODATA_LINE_PREFIX,
    GEODATA_SOURCE_PREFIX,
    GEODATA_SYMBOL_PREFIX,
    parseGeoDataCollection,
    strokeDashArray,
    type GeoDataFilterConfig,
    type ParsedGeoData
} from "./geodata";
import { parseTime, timeVisibilityExpression, windowYearsToMs } from "./time";

interface GeoDataLayerProps {
    note: FNote;
    config: GeoDataFilterConfig;
    currentTime: number | null;
    isDarkTheme: boolean;
    revision: number;
    onSelectFeature(feature: Record<string, unknown>): void;
}

const FONT_STYLES: Record<ParsedGeoData["display"]["nameStyle"], string[]> = {
    regular: [ "Open Sans Regular" ],
    bold: [ "Open Sans Bold" ],
    italic: [ "Open Sans Italic" ],
    semibold: [ "Open Sans Semibold" ]
};

// Numeric mirrors of the configured time labels. Parsed once with the data, so a time change never
// rewrites the source - it only swaps a MapLibre filter expression.
const TIME_FROM_PROPERTY = "__geodataTimeFrom";
const TIME_TO_PROPERTY = "__geodataTimeTo";

function withTimeProperties(
    feature: GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>,
    fromProperty: string,
    toProperty: string
): GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>> {
    const properties = { ...(feature.properties ?? {}) };
    const from = fromProperty ? parseTime(properties[fromProperty]) : null;
    const to = toProperty ? parseTime(properties[toProperty]) : null;
    if (from === null) delete properties[TIME_FROM_PROPERTY];
    else properties[TIME_FROM_PROPERTY] = from;
    if (to === null) delete properties[TIME_TO_PROPERTY];
    else properties[TIME_TO_PROPERTY] = to;
    return { ...feature, properties };
}

/**
 * Draws one parsed GeoDataCollection note: one source for its geometry and one for label anchors,
 * rather than a source and a set of layers per feature.
 */
export default function GeoDataLayer({ note, config, currentTime, isDarkTheme, revision, onSelectFeature }: GeoDataLayerProps) {
    const map = useContext(ParentMap);
    const styleLoaded = useContext(MapStyleLoaded);
    const blob = useNoteBlob(note);
    const parsed = useMemo(
        () => parseGeoDataCollection(note.noteId, blob?.blobId ?? "", blob?.content),
        [ note.noteId, blob?.blobId, blob?.content ]
    );
    // The config object is rebuilt on every checkbox click. Keep a stable copy of the fields that
    // describe this collection's data so an unrelated layer toggle cannot reinstall these layers.
    const dataConfig = useMemo<GeoDataFilterConfig>(() => ({
        layerAttribute: config.layerAttribute,
        timeFromAttribute: config.timeFromAttribute,
        timeToAttribute: config.timeToAttribute,
        windowYears: config.windowYears,
        untimedVisible: config.untimedVisible,
        groups: [],
        dataCollectionAttribute: config.dataCollectionAttribute,
        collectionTimeFromAttribute: config.collectionTimeFromAttribute,
        collectionTimeToAttribute: config.collectionTimeToAttribute,
        featureIdProperty: config.featureIdProperty,
        featureLayerProperty: config.featureLayerProperty,
        featureTimeFromProperty: config.featureTimeFromProperty,
        featureTimeToProperty: config.featureTimeToProperty,
        featureTitleProperty: config.featureTitleProperty,
        featureColorProperty: config.featureColorProperty,
        overrideAttribute: config.overrideAttribute,
        displayAttributePrefix: config.displayAttributePrefix
    }), [
        config.layerAttribute, config.timeFromAttribute, config.timeToAttribute, config.windowYears,
        config.untimedVisible, config.dataCollectionAttribute, config.collectionTimeFromAttribute,
        config.collectionTimeToAttribute, config.featureIdProperty, config.featureLayerProperty,
        config.featureTimeFromProperty, config.featureTimeToProperty, config.featureTitleProperty,
        config.featureColorProperty, config.overrideAttribute, config.displayAttributePrefix
    ]);

    // Only checked values this collection can actually match matter. Changing another group leaves
    // this key alone, so the layer's filter is not touched either.
    const hasLayerGroups = !!config.groups?.length;
    const layerStateKey = useMemo(() => {
        if (!config.layerAttribute || !hasLayerGroups) {
            return JSON.stringify({ visible: true, values: [] });
        }
        const checked = checkedLayerValues(config);
        const noteValues = new Set(note.getLabels(config.layerAttribute)
            .map((attribute) => attribute.value)
            .filter((value): value is string => !!value));
        const featureValues = new Set<string>();
        if (config.featureLayerProperty) {
            for (const feature of parsed?.features ?? []) {
                const value = feature.properties?.[config.featureLayerProperty];
                if (typeof value === "string" && value) featureValues.add(value);
            }
        }
        const values = [ ...checked ].filter((value) => noteValues.has(value) || featureValues.has(value)).sort();
        return JSON.stringify({ visible: [ ...noteValues ].some((value) => checked.has(value)), values });
    }, [ config.groups, config.layerAttribute, config.featureLayerProperty, hasLayerGroups, note, parsed, revision ]);

    const layerCondition = useMemo<ExpressionSpecification>(() => {
        if (!config.layerAttribute || !hasLayerGroups) {
            return [ "case", true, true, false ] as ExpressionSpecification;
        }
        const { visible, values } = JSON.parse(layerStateKey) as { visible: boolean; values: string[] };
        if (!visible || !config.featureLayerProperty) {
            return [ "case", visible, true, false ] as ExpressionSpecification;
        }
        return [ "case", [ "in", [ "get", config.featureLayerProperty ], [ "literal", values ] ], true, false ] as ExpressionSpecification;
    }, [ layerStateKey, config.layerAttribute, config.featureLayerProperty, hasLayerGroups ]);

    const collectionTimes = useMemo(() => ({
        from: config.collectionTimeFromAttribute ? parseTime(note.getLabelValue(config.collectionTimeFromAttribute)) : null,
        to: config.collectionTimeToAttribute ? parseTime(note.getLabelValue(config.collectionTimeToAttribute)) : null
    }), [ note, config.collectionTimeFromAttribute, config.collectionTimeToAttribute ]);
    // All features stay in the source. Layer and time membership are filters now, so a checkbox
    // changes what MapLibre draws without rewriting the source geometry.
    const features = useMemo(
        () => parsed
            ? parsed.features.map((feature) => withTimeProperties(feature, dataConfig.featureTimeFromProperty, dataConfig.featureTimeToProperty))
            : [],
        [ parsed, dataConfig ]
    );
    const geometry = useMemo(() => ({ type: "FeatureCollection" as const, features }), [ features ]);
    const anchors = useMemo(() => anchorFeatures(features, dataConfig), [ features, dataConfig ]);
    const featuresKey = useMemo(() => features.map((feature) => featureId(feature, dataConfig) ?? "").join("|"), [ features, dataConfig ]);
    const timeFilter = useMemo(() => {
        const windowMs = windowYearsToMs(config.windowYears);
        return [
            // A top-level `all` is also a legacy filter operator; MapLibre would try the old parser
            // and warn about mixing syntaxes. `case` is expression-only, so it forces expression mode.
            "case",
            [
                "all",
                timeVisibilityExpression({
                    current: currentTime,
                    from: collectionTimes.from,
                    to: collectionTimes.to,
                    windowMs,
                    untimedVisible: config.untimedVisible,
                    enabled: !!(config.collectionTimeFromAttribute && config.collectionTimeToAttribute)
                }),
                timeVisibilityExpression({
                    current: currentTime,
                    from: null,
                    to: null,
                    windowMs,
                    untimedVisible: config.untimedVisible,
                    enabled: !!(config.featureTimeFromProperty && config.featureTimeToProperty),
                    fromProperty: config.featureTimeFromProperty ? TIME_FROM_PROPERTY : undefined,
                    toProperty: config.featureTimeToProperty ? TIME_TO_PROPERTY : undefined
                })
            ],
            true,
            false
        ] as ExpressionSpecification;
    }, [
        currentTime, collectionTimes, config.windowYears, config.untimedVisible,
        config.collectionTimeFromAttribute, config.collectionTimeToAttribute,
        config.featureTimeFromProperty, config.featureTimeToProperty
    ]);
    const visibilityFilter = useMemo(
        () => [ "case", [ "all", layerCondition, timeFilter ], true, false ] as ExpressionSpecification,
        [ layerCondition, timeFilter ]
    );
    // The install effect reads this ref, so a style reload re-applies the latest visibility filter
    // without making the filter part of the source/layer effect's dependencies.
    const filterRef = useRef<FilterSpecification>(visibilityFilter);
    filterRef.current = visibilityFilter;
    const layerIds = useMemo(() => [
        `${GEODATA_SYMBOL_PREFIX}${note.noteId}`,
        `${GEODATA_HIT_PREFIX}${note.noteId}`,
        `${GEODATA_LINE_PREFIX}${note.noteId}`,
        `${GEODATA_FILL_PREFIX}${note.noteId}`
    ], [ note.noteId ]);
    const display = useMemo(
        () => parsed ? displayFromNote(note, dataConfig, parsed.display) : null,
        [ parsed, note, dataConfig, revision ]
    );
    const iconColor = features.length ? featureColor(features[0], dataConfig, DEFAULT_MARKER_COLOR) : DEFAULT_MARKER_COLOR;
    const iconClass = display?.iconClass ?? "";
    const iconImageId = display?.showIcon && iconClass ? markerImageId(iconColor, iconClass) : "";

    useEffect(() => {
        if (!map || !styleLoaded || !parsed || !features.length) return;

        const sourceId = `${GEODATA_SOURCE_PREFIX}${note.noteId}`;
        const anchorSourceId = `${GEODATA_ANCHOR_SOURCE_PREFIX}${note.noteId}`;
        const [ symbolLayerId, hitLayerId, lineLayerId, fillLayerId ] = layerIds;
        const dashArray = display ? strokeDashArray(display.strokeDash) : undefined;
        const colorProperty = [ "get", dataConfig.featureColorProperty ] as ExpressionSpecification;
        // An unset colour is stored as an empty string, which `coalesce` passes through as a real
        // value. MapLibre cannot parse it, so treat it as missing before falling back.
        const colorExpression = [
            "case",
            [ "==", colorProperty, "" ],
            DEFAULT_MARKER_COLOR,
            [ "coalesce", colorProperty, DEFAULT_MARKER_COLOR ]
        ] as ExpressionSpecification;

        const install = () => {
            try {
                if (iconImageId && !map.hasImage(iconImageId)) {
                    void buildMarkerImage(iconColor, iconClass).then((image) => {
                        if (image && !map.hasImage(iconImageId)) {
                            map.addImage(iconImageId, image, { pixelRatio: window.devicePixelRatio || 1 });
                        }
                    });
                }

                if (!map.getSource(sourceId)) {
                    map.addSource(sourceId, { type: "geojson", data: geometry });
                } else {
                    (map.getSource(sourceId) as GeoJSONSource | undefined)?.setData(geometry);
                }
                if (!map.getSource(anchorSourceId)) {
                    map.addSource(anchorSourceId, { type: "geojson", data: anchors });
                } else {
                    (map.getSource(anchorSourceId) as GeoJSONSource | undefined)?.setData(anchors);
                }

                if (display?.showFill && !map.getLayer(fillLayerId)) {
                    map.addLayer({
                        id: fillLayerId,
                        type: "fill",
                        source: sourceId,
                        filter: filterRef.current,
                        paint: {
                            "fill-color": display.fillColor ?? colorExpression,
                            "fill-opacity": display.fillOpacity
                        }
                    });
                }
                if (display?.showStroke && !map.getLayer(lineLayerId)) {
                    map.addLayer({
                        id: lineLayerId,
                        type: "line",
                        source: sourceId,
                        filter: filterRef.current,
                        layout: { "line-join": "round", "line-cap": "round" },
                        paint: {
                            "line-color": display.strokeColor ?? colorExpression,
                            "line-width": display.strokeWidth,
                            "line-opacity": display.strokeOpacity,
                            ...(dashArray ? { "line-dasharray": dashArray } : {})
                        }
                    });
                }
                if (!map.getLayer(hitLayerId)) {
                    map.addLayer({
                        id: hitLayerId,
                        type: "line",
                        source: sourceId,
                        filter: filterRef.current,
                        paint: { "line-color": "#000", "line-opacity": 0, "line-width": 12 }
                    });
                }
                if (!map.getLayer(symbolLayerId)) {
                    const showName = display?.showName ?? false;
                    map.addLayer({
                        id: symbolLayerId,
                        type: "symbol",
                        source: anchorSourceId,
                        filter: filterRef.current,
                        layout: {
                            "icon-image": iconImageId,
                            "icon-size": 1,
                            "icon-allow-overlap": true,
                            "text-field": showName ? [ "get", "name" ] : "",
                            "text-font": FONT_STYLES[display?.nameStyle ?? "regular"],
                            "text-size": display?.nameSize ?? 12,
                            "text-anchor": "top",
                            "text-optional": true,
                            "text-padding": 4
                        },
                        paint: {
                            "text-color": display?.nameColor ?? (isDarkTheme ? "#fff" : "#333"),
                            "text-halo-color": isDarkTheme ? "rgba(0,0,0,0.8)" : "rgba(255,255,255,0.8)",
                            "text-halo-width": 2
                        }
                    });
                }
            } catch {
                // A style can be replaced while the layers are being installed; the next style load
                // rebuilds them. Geometry is never worth breaking the map over.
            }
        };

        const onClick = (event: { features?: { properties?: Record<string, unknown> }[] }) => {
            const properties = event.features?.[0]?.properties;
            if (properties) onSelectFeature(properties);
        };
        install();
        map.on("style.load", install);
        map.on("click", [ hitLayerId, symbolLayerId ], onClick);

        return () => {
            map.off("style.load", install);
            map.off("click", [ hitLayerId, symbolLayerId ], onClick);
            for (const layer of layerIds) {
                if (map.getLayer(layer)) map.removeLayer(layer);
            }
            for (const source of [ anchorSourceId, sourceId ]) {
                if (map.getSource(source)) map.removeSource(source);
            }
        };
    }, [
        map, styleLoaded, parsed, featuresKey, geometry, anchors, note.noteId, layerIds, dataConfig, iconImageId,
        iconColor, iconClass, display, isDarkTheme, onSelectFeature, revision
    ]);

    // Time/layer changes only swap the filter; the sources and layers stay installed. This effect
    // runs after the install effect, so freshly added layers immediately get the current filter.
    useEffect(() => {
        if (!map || !styleLoaded || !features.length) return;
        for (const layer of layerIds) {
            if (map.getLayer(layer)) map.setFilter(layer, visibilityFilter);
        }
    }, [ map, styleLoaded, features.length, layerIds, visibilityFilter ]);

    return null;
}
