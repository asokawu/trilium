import type { ExpressionSpecification, GeoJSONSource } from "maplibre-gl";
import { useContext, useEffect, useMemo } from "preact/hooks";

import type FNote from "../../../entities/fnote";
import { useNoteBlob } from "../../react/hooks/note";
import { buildMarkerImage, DEFAULT_MARKER_COLOR, markerImageId } from "./Markers";
import { MapStyleLoaded, ParentMap } from "./map";
import {
    anchorFeatures,
    displayFromNote,
    featureColor,
    featureId,
    GEODATA_ANCHOR_SOURCE_PREFIX,
    GEODATA_FILL_PREFIX,
    GEODATA_HIT_PREFIX,
    GEODATA_LINE_PREFIX,
    GEODATA_SOURCE_PREFIX,
    GEODATA_SYMBOL_PREFIX,
    isCollectionVisible,
    isFeatureVisible,
    parseGeoDataCollection,
    type GeoDataFilterConfig,
    type ParsedGeoData
} from "./geodata";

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
    const visibleCollection = parsed && isCollectionVisible(note, config, currentTime);
    const features = useMemo(
        () => parsed && visibleCollection
            ? parsed.features.filter((feature) => isFeatureVisible(feature, config, currentTime))
            : [],
        [ parsed, visibleCollection, config, currentTime ]
    );
    const geometry = useMemo(() => ({ type: "FeatureCollection" as const, features }), [ features ]);
    const anchors = useMemo(() => anchorFeatures(features, config), [ features, config ]);
    const featuresKey = useMemo(() => features.map((feature) => featureId(feature, config) ?? "").join("|"), [ features, config ]);
    const display = useMemo(
        () => parsed ? displayFromNote(note, config, parsed.display) : null,
        [ parsed, note, config ]
    );
    const iconColor = features.length ? featureColor(features[0], config, DEFAULT_MARKER_COLOR) : DEFAULT_MARKER_COLOR;
    const iconClass = display?.iconClass ?? "";
    const iconImageId = display?.showIcon && iconClass ? markerImageId(iconColor, iconClass) : "";

    useEffect(() => {
        if (!map || !styleLoaded || !parsed || !features.length) return;

        const sourceId = `${GEODATA_SOURCE_PREFIX}${note.noteId}`;
        const anchorSourceId = `${GEODATA_ANCHOR_SOURCE_PREFIX}${note.noteId}`;
        const fillLayerId = `${GEODATA_FILL_PREFIX}${note.noteId}`;
        const lineLayerId = `${GEODATA_LINE_PREFIX}${note.noteId}`;
        const hitLayerId = `${GEODATA_HIT_PREFIX}${note.noteId}`;
        const symbolLayerId = `${GEODATA_SYMBOL_PREFIX}${note.noteId}`;
        const colorProperty = [ "get", config.featureColorProperty ] as ExpressionSpecification;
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
                        layout: { "line-join": "round", "line-cap": "round" },
                        paint: {
                            "line-color": display.strokeColor ?? colorExpression,
                            "line-width": display.strokeWidth,
                            "line-opacity": display.strokeOpacity
                        }
                    });
                }
                if (!map.getLayer(hitLayerId)) {
                    map.addLayer({
                        id: hitLayerId,
                        type: "line",
                        source: sourceId,
                        paint: { "line-color": "#000", "line-opacity": 0, "line-width": 12 }
                    });
                }
                if (!map.getLayer(symbolLayerId)) {
                    const showName = display?.showName ?? false;
                    map.addLayer({
                        id: symbolLayerId,
                        type: "symbol",
                        source: anchorSourceId,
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
            for (const layer of [ symbolLayerId, hitLayerId, lineLayerId, fillLayerId ]) {
                if (map.getLayer(layer)) map.removeLayer(layer);
            }
            for (const source of [ anchorSourceId, sourceId ]) {
                if (map.getSource(source)) map.removeSource(source);
            }
        };
    }, [
        map, styleLoaded, parsed, featuresKey, geometry, anchors, note.noteId, config, iconImageId,
        iconColor, iconClass, display, isDarkTheme, onSelectFeature, revision
    ]);

    return null;
}
