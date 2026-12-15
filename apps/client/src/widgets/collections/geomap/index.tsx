import "./index.css";

import type { Map as MapLibreGLMap } from "maplibre-gl";
import { createPortal } from "preact";
import { lazy, Suspense } from "preact/compat";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";

import FNote from "../../../entities/fnote";
import branches from "../../../services/branches";
import froca from "../../../services/froca";
import { t } from "../../../services/i18n";
import { getNoteImageUrl } from "../../../services/image_urls";
import server from "../../../services/server";
import toast from "../../../services/toast";
import { fileAccept } from "../../../services/utils";
import { logError } from "../../../services/ws";
import CollectionProperties from "../../note_bars/CollectionProperties";
import { FormListItem } from "../../react/FormList";
import { useSpacedUpdate } from "../../react/hooks/dom";
import { useCollectionTreeDrag } from "../../react/hooks/drag";
import { useTriliumEvent } from "../../react/hooks/events";
import {
    useNoteBlob, useNoteLabel, useNoteLabelBoolean, useNoteLabelByName, useNoteProperty,
    useNoteRelation
} from "../../react/hooks/note";
import { useEffectiveReadOnly, useNoteContext } from "../../react/hooks/note_context";
import { useColorScheme } from "../../react/hooks/options";
import NoItems from "../../react/NoItems";
import { ViewModeProps } from "../interface";
import {
    createNewNote, createNoteForPlace, createShapeNote, importGpxTrack, moveMarker
} from "./api";
import Buildings from "./Buildings";
import ContextMenus from "./ContextMenus";
import { pointPlace } from "./coordinates";
import DetailPane, { PaneSelection, standsOnMap } from "./DetailPane";
import DrawShape, { DrawTool } from "./DrawShape";
import DrawToolbar from "./DrawToolbar";
import EditToolbar from "./EditToolbar";
import type { GeoSearchResult } from "./geocoding";
import { defaultDisplay, displayFromNote } from "./geodata";
import GeoDataLayer from "./GeoDataLayer";
import GhostPin from "./GhostPin";
import { GPX_MIME, GpxTrack } from "./GpxTrack";
import ImageRulers from "./ImageRulers";
import LayerFilterPanel from "./LayerFilterPanel";
import Map, { type CameraLimits, DEFAULT_ZOOM, GeoMouseEvent } from "./map";
import { DEFAULT_MAP_LAYER_NAME, isTileUrl, MAP_LAYERS, MapLayer } from "./map_layer";
import MapToolbar from "./MapToolbar";
import Markers, { FitToNotes, geoColor } from "./Markers";
import PlaceMarker from "./PlaceMarker";
import PlacePanel from "./PlacePanel";
import Pois from "./Pois";
import ResultNavigator from "./ResultNavigator";
import { NOTE_ZOOM, type SearchResult } from "./results";
import SearchBox from "./SearchBox";
import { featureAt, ShapeLayer, ShapeNames } from "./ShapeLayer";
import type { GeoShape } from "./shapes";
import {
    geoSpace, type ImageSize, type ImageSpace, imageSpace, MapSpaceContext, parseImageExtent
} from "./space";
import { type GlobalTimeRange, isGloballyVisible, parseGlobalTimeRange, parseTime, windowYearsToMs } from "./time";
import Tooltips from "./Tooltips";

/**
 * Where a map stands when there is nothing to stand it on: no view has been saved and no note it
 * holds has a place. Latitude first, as {@link MapData} holds a centre.
 *
 * A little north of the equator on the prime meridian, which at {@link DEFAULT_ZOOM} is most of the
 * inhabited world. A map that holds located notes never opens here — it frames them instead (see
 * {@link FitToNotes}).
 */
const DEFAULT_COORDINATES: [number, number] = [20, 0];

/**
 * The instruction toast that says what the map is waiting for. One id for both kinds of placement:
 * only one of them can be armed at a time, and reusing the id means arming the other while one is up
 * rewrites that toast rather than stacking a second one under it.
 */
const PLACEMENT_TOAST_ID = "geo-placement";

/** DOM event used to keep the map's marker selection in step with the other collection views. */
const COLLECTION_SELECTION_EVENT = "collectionSelectionChanged";

/** DOM event used by collection views to publish the current time. */
const COLLECTION_TIME_CHANGED_EVENT = "collectionTimeChanged";

interface CollectionSelectionDetail {
    noteId: string | null;
    title?: string | null;
    source?: string | null;
    scopeKey?: string | null;
    /** True on a double-click: the receiving views should also pan/scroll to the note. */
    focus?: boolean;
    updatedAt?: number;
}

interface CollectionTimeDetail {
    scopeKey?: string | null;
    source?: string | null;
    year?: unknown;
    time?: unknown;
    updatedAt?: number;
}

/** The promoted fields that restyle a GeoDataCollection without touching its geometry. */
const DISPLAY_ATTRIBUTE_SUFFIXES = [
    "ShowIcon", "IconClass", "ShowName", "NameSize", "NameColor", "NameStyle",
    "ShowFill", "FillColor", "FillOpacity", "ShowStroke", "StrokeColor", "StrokeWidth",
    "StrokeOpacity", "StrokeDash"
];

interface LayerGroupConfig {
    name: string;
    values: string[];
    checked: boolean;
}

interface LayerConfig {
    layerAttribute: string;
    timeAttribute: string;
    timeFromAttribute: string;
    timeToAttribute: string;
    windowYears: number;
    untimedVisible: boolean;
    groups: LayerGroupConfig[];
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

/**
 * How long a place is stood on before its boundary is asked for. Long enough that stepping through
 * results asks for nothing on the way past, short enough not to be waited on once the stepping stops.
 */
const OUTLINE_DELAY_MS = 250;

export interface MapData {
    view?: SavedView;
    /** The view of the same map drawn over its image (`~map:image`), whose positions say nothing
     *  about the world map's, so that switching between the two restores each. */
    imageView?: SavedView;
}

interface SavedView {
    center?: { lat: number; lng: number } | [number, number];
    zoom?: number;
}

/**
 * What the next click on the map is for, where it is for anything at all: a new note is to be created
 * there, the marker of the note named here is to be moved there, or a shape is being drawn point by
 * point. `undefined` is a map that is only being looked at, which is every map most of the time.
 *
 * One state rather than three because they are alternatives, a click meaning only one of them, and
 * because the note being moved has nowhere else to be kept where it could not go missing. Drawing
 * takes many clicks rather than one, so the map's own click handler leaves it alone (see onClick)
 * and the clicks belong to {@link DrawShape} until the session finishes or is disarmed.
 */
type Placement =
    | { mode: "new" }
    | { mode: "move"; noteId: string }
    | { mode: "draw"; tool: DrawTool };

export default function GeoView({
    note, noteIds, viewConfig, saveConfig, onOpenNote, isReadOnly: forcedReadOnly
}: ViewModeProps<MapData>) {
    const { noteContext } = useNoteContext();
    const [ placement, setPlacement ] = useState<Placement>();
    // Which marker the detail pane stands for. Held here rather than in the pane so that creating a
    // note can open the pane on it (see createNoteAt below).
    const [ selection, setSelection ] = useState<PaneSelection | null>(null);
    const [ featureSelection, setFeatureSelection ] = useState<Record<string, unknown> | null>(null);
    // The place taken from the search, standing on the map under a pin of its own until it is kept as
    // a note or dismissed. It and the selection above are one state between them: both are what the
    // map is currently standing on, and both are shown in the same corner.
    const [ pickedPlace, setPickedPlace ] = useState<GeoSearchResult>();
    const [ placeOutline, setPlaceOutline ] = useState<GeoJSON.Geometry>();
    // What the last search offered and which of it the map stands on, so the rest can be stepped
    // through once the list has stood down (see ResultNavigator).
    const [ walk, setWalk ] = useState<{ results: SearchResult[]; index: number }>();
    // Which pick the map stands on, so a boundary arriving after a later one is dropped rather than
    // drawn around whatever took its place.
    const latestPlacePick = useRef(0);
    const outlineTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    // Gives up a boundary lookup already under way, which hands back its place in the geocoder's
    // request queue: the next search would otherwise wait out a boundary nobody is looking at.
    const outlineRequest = useRef<AbortController | undefined>(undefined);
    // Held still between renders: the pin's layer is rebuilt whenever it is handed a different one,
    // and an array literal is different every time (see PlaceMarker).
    const placeCenter = useMemo<[number, number] | null>(
        () => pickedPlace ? [ pickedPlace.lng, pickedPlace.lat ] : null, [ pickedPlace ]);
    // Whether that pane has been grown over the map. Held here for the reason the selection is: what
    // the map places around the pane has to know of it too (see the maximized pane in DetailPane).
    const [ paneMaximized, setPaneMaximized ] = useState(false);
    const [ coordinates, setCoordinates ] = useState<SavedView["center"]>();
    const [ zoom, setZoom ] = useState<number>();
    const [ hasScale ] = useNoteLabelBoolean(note, "map:scale");
    const [ hideLabels ] = useNoteLabelBoolean(note, "map:hideLabels");
    const [ clustered ] = useNoteLabelBoolean(note, "map:cluster");
    const isReadOnly = useEffectiveReadOnly(note, noteContext) || !!forcedReadOnly;
    const [ includeArchived ] = useNoteLabelBoolean(note, "includeArchived");
    const [ notes, setNotes ] = useState<FNote[]>([]);
    // The view carries its own configuration; the labels below only name where the shared time
    // state lives and which events belong to this map.
    const [ layerConfigValue, setLayerConfigValue ] = useNoteLabelByName(note, "geoLayerConfig");
    const [ rawTimeControlNoteId ] = useNoteLabelByName(note, "geoTimeControlNote");
    const [ rawTimeScopeKey ] = useNoteLabelByName(note, "geoTimeScopeKey");
    const [ rawGlobalTimeRangeNoteId ] = useNoteLabelByName(note, "GlobalTimeRangeConfigNote");
    const timeControlNoteId = (rawTimeControlNoteId ?? "").trim();
    const timeScopeKey = (rawTimeScopeKey ?? "").trim();
    const globalTimeRangeNoteId = (rawGlobalTimeRangeNoteId ?? "").trim();
    const [ globalTimeRange, setGlobalTimeRange ] = useState<GlobalTimeRange | null>(null);
    // Attribute changes on an already-loaded note mutate the FNote in place, so the layer-list
    // discovery below needs this counter as a dependency even though the notes array is unchanged.
    const [ filterRevision, setFilterRevision ] = useState(0);
    const parsedLayerConfig = useMemo(() => parseLayerConfig(layerConfigValue), [ layerConfigValue ]);
    const layerConfig = useMemo(() => {
        if (!parsedLayerConfig) return null;
        return { ...parsedLayerConfig, groups: collectLayerGroups(parsedLayerConfig, notes, filterRevision) };
    }, [ parsedLayerConfig, notes, filterRevision ]);
    const [ currentTime, setCurrentYear ] = useState<number | null>(null);
    const latestTimeEvent = useRef(0);
    // The note selected in another collection view stays visible even when the current time or
    // layer filter would hide it: the selection has to be locatable in one step, before the time
    // event has had a chance to re-render the map.
    const [ pinnedNoteId, setPinnedNoteId ] = useState<string | null>(null);
    const imageMap = useImageMap(note);
    const image = imageMap.status === "image" ? imageMap : undefined;
    const space = image?.space ?? geoSpace;
    const isGeo = space.kind === "geo";
    const [ isEditingProperties, setIsEditingProperties ] = useState(false);

    // The note actions menu offers the properties dialog, which lives here rather than in the menu.
    useTriliumEvent("showCollectionProperties", ({ ntxId }) => {
        if (ntxId === noteContext?.ntxId && !isReadOnly) {
            setIsEditingProperties(true);
        }
    });
    const viewKey = isGeo ? "view" : "imageView";
    const savedView = viewConfig?.[viewKey];
    const timeFilterActive = currentTime !== null && !!(layerConfig?.timeAttribute || layerConfig?.timeFromAttribute || layerConfig?.timeToAttribute);
    const layerFilterActive = !!layerConfig?.layerAttribute && layerConfig.groups.length > 0;
    const filterActive = timeFilterActive || layerFilterActive || !!globalTimeRange;
    const collectionNotes = notes.filter((candidate) => candidate.hasLabel(layerConfig?.dataCollectionAttribute ?? "geoDataCollection"));
    const plainNotes = notes.filter((candidate) => !collectionNotes.includes(candidate));
    const filteredNotes = filterActive
        ? plainNotes.filter((candidate) => candidate.noteId === pinnedNoteId || isNoteVisible(candidate, layerConfig, currentTime, globalTimeRange))
        : plainNotes;
    // Map layers stay mounted across time and layer-group changes: filteredNotes drives the side
    // pane and camera, while the layers below only swap their MapLibre filter in place.
    const isMapNoteVisible = (candidate: FNote) =>
        candidate.noteId === pinnedNoteId || !filterActive || isNoteVisible(candidate, layerConfig, currentTime, globalTimeRange);
    const toggleLayerGroup = useCallback((index: number) => {
        if (!layerConfig) return;
        const groups = layerConfig.groups.map((group, groupIndex) => groupIndex === index
            ? { ...group, checked: !group.checked }
            : group);
        void setLayerConfigValue(JSON.stringify({ ...layerConfig, groups }));
    }, [ layerConfig, setLayerConfigValue ]);
    const layerData = useLayerData(note, image);
    const spacedUpdate = useSpacedUpdate(() => {
        if (viewConfig) {
            saveConfig(viewConfig);
        }
    }, 5000);

    useEffect(() => { froca.getNotes(noteIds).then(setNotes); }, [ noteIds ]);

    // The shared note is the starting point for time filtering. A published change wins over this
    // initial read from then on, including one that arrives before the note has finished loading.
    useEffect(() => {
        let cancelled = false;
        latestTimeEvent.current = 0;
        setCurrentYear(null);
        if (!timeControlNoteId) return;

        froca.getNote(timeControlNoteId, true)
            .then((controlNote) => {
                if (!cancelled && latestTimeEvent.current === 0) {
                    setCurrentYear(parseTime(controlNote?.getLabelValue("geoTimeCurrent")));
                }
            })
            .catch((e) => logError(`Loading the time control note ${timeControlNoteId} failed: ${e}`));

        return () => { cancelled = true; };
    }, [ timeControlNoteId ]);

    // The global range is an upper bound: data outside it is filtered everywhere, regardless of
    // where the current time marker stands. A missing or invalid note leaves the old behaviour.
    useEffect(() => {
        let cancelled = false;
        setGlobalTimeRange(null);
        if (!globalTimeRangeNoteId) return;

        froca.getNote(globalTimeRangeNoteId)
            .then(async (configNote) => {
                if (!configNote) return;
                const parsed = parseGlobalTimeRange(await configNote.getContent());
                if (!cancelled) setGlobalTimeRange(parsed);
            })
            .catch(() => { if (!cancelled) setGlobalTimeRange(null); });

        return () => { cancelled = true; };
    }, [ globalTimeRangeNoteId ]);

    useEffect(() => {
        const onTimeChanged = (event: Event) => {
            const detail = (event as CustomEvent<CollectionTimeDetail>).detail;
            if (!detail) return;
            if (timeScopeKey && detail.scopeKey !== timeScopeKey) return;

            const stamp = typeof detail.updatedAt === "number" ? detail.updatedAt : Date.now();
            latestTimeEvent.current = stamp || Date.now();
            setCurrentYear(parseTime(detail.year) ?? parseTime(detail.time));
        };

        window.addEventListener(COLLECTION_TIME_CHANGED_EVENT, onTimeChanged);
        return () => window.removeEventListener(COLLECTION_TIME_CHANGED_EVENT, onTimeChanged);
    }, [ timeScopeKey ]);

    // Attribute values are read straight from the notes, so changes made while the map is open
    // need a fresh render to be taken into account.
    useTriliumEvent("entitiesReloaded", ({ loadResults }) => {
        const displayPrefix = layerConfig?.displayAttributePrefix || "geoDisplay";
        const displayNames = DISPLAY_ATTRIBUTE_SUFFIXES.flatMap((suffix) => [
            `${displayPrefix}${suffix}`,
            `label:${displayPrefix}${suffix}`
        ]);
        const watched = [
            layerConfig?.layerAttribute,
            layerConfig?.timeAttribute,
            layerConfig?.timeFromAttribute,
            layerConfig?.timeToAttribute,
            ...displayNames
        ].filter((name): name is string => !!name);
        if (!watched.length) return;

        if (loadResults.getAttributeRows().some((attribute) => typeof attribute.name === "string" && watched.includes(attribute.name))) {
            setFilterRevision((revision) => revision + 1);
        }
    });

    useEffect(() => {
        if (!note) return;
        // An image map with no saved view is fitted to its image as soon as it is drawn (see
        // FitToNotes), so where it starts out matters only for the frame before that.
        setCoordinates(savedView?.center ?? (image ? imageCenter(image.space) : DEFAULT_COORDINATES));
        setZoom(savedView?.zoom ?? DEFAULT_ZOOM);
    }, [ note, savedView, image ]);

    // Note creation and marker relocation. Both are scoped to this map instance via local callbacks
    // rather than global commands: embedded maps share no note context (no distinct ntxId), so a
    // broadcast command would arm placement mode on every map at once. The edit bar and the marker's
    // context menu are these callbacks' only triggers, so a direct handler keeps each isolated to the
    // map that was clicked.
    //
    // A toggle rather than an arming: the button on the edit bar shows the mode as held down, so
    // pressing it again is the visible way out of it — the counterpart of the toast's Escape. It
    // also takes over a map armed to move a marker, a press on + saying what the next click is for
    // more plainly than whatever was armed before.
    /** Forgets the place the map was standing on, and whatever was still to be fetched for it. */
    const forgetPlace = useCallback(() => {
        latestPlacePick.current++;
        clearTimeout(outlineTimer.current);
        outlineRequest.current?.abort();
        setPickedPlace(undefined);
        setPlaceOutline(undefined);
    }, []);

    // Nothing is left waiting to be fetched for a map that is no longer on the screen.
    useEffect(() => () => {
        clearTimeout(outlineTimer.current);
        outlineRequest.current?.abort();
    }, []);

    /** Opens the pane on a note, which sends away the searched place the panel would otherwise share
     *  a corner with. */
    const selectNote = useCallback((next: PaneSelection | null) => {
        if (next && onOpenNote) {
            onOpenNote(next.noteId);
            return;
        }

        setSelection(next);
        if (next) {
            forgetPlace();
        }
    }, [ forgetPlace, onOpenNote ]);

    const selectionTitle = useCallback((noteId: string) => {
        return notes.find((candidate) => candidate.noteId === noteId)?.title ?? null;
    }, [ notes ]);

    /** Tells the other collection views which marker this map is standing on. */
    const broadcastSelection = useCallback((next: PaneSelection | null, focus = false) => {
        if (onOpenNote) return;

        const detail: CollectionSelectionDetail = {
            noteId: next?.noteId ?? null,
            title: next ? selectionTitle(next.noteId) : null,
            source: "geomap",
            scopeKey: note?.noteId ?? null,
            focus,
            updatedAt: Date.now()
        };

        window.dispatchEvent(new CustomEvent(COLLECTION_SELECTION_EVENT, { detail }));
    }, [ note, onOpenNote, selectionTitle ]);

    /** Internal selection path: update the map first, then let the other views follow. */
    const selectNoteAndBroadcast = useCallback((next: PaneSelection | null, focus = false) => {
        // Keep the visible set in step with this view's own selection too: closing the pane drops
        // the pinned note, and clicking a marker pins the one that is now selected.
        setPinnedNoteId(next?.noteId ?? null);
        selectNote(next);
        broadcastSelection(next, focus);
    }, [ selectNote, broadcastSelection ]);

    const onFeatureSelect = useCallback((properties: Record<string, unknown>) => {
        const noteId = typeof properties.noteId === "string" ? properties.noteId : null;
        if (noteId && froca.getNoteFromCache(noteId)) {
            setFeatureSelection(null);
            selectNoteAndBroadcast({ noteId }, true);
            return;
        }
        setFeatureSelection(properties);
    }, [ selectNoteAndBroadcast ]);

    /** Stands the map on a place found by searching, and fetches the ground it covers where it covers
     *  any (see PlaceMarker). */
    const pickPlace = useCallback((place: GeoSearchResult | null) => {
        const pickId = ++latestPlacePick.current;
        clearTimeout(outlineTimer.current);
        outlineRequest.current?.abort();
        setPickedPlace(place ?? undefined);
        setPlaceOutline(undefined);
        if (place) {
            setSelection(null);
        }

        const fetchOutline = place?.outline;
        if (!fetchOutline) return;

        // Held back until the reader has settled on a place rather than fetched for each one they
        // pass. The geocoder answers one request a second and the searches queue behind the same
        // count, so a boundary nobody waited to see would be waited out by the next search.
        outlineTimer.current = setTimeout(() => {
            const request = new AbortController();
            outlineRequest.current = request;
            fetchOutline(request.signal)
                .then((outline) => {
                    if (outline && latestPlacePick.current === pickId) {
                        setPlaceOutline(outline);
                    }
                })
                .catch((e) => logError(`Fetching the boundary of "${place.label}" failed: ${e}`));
        }, OUTLINE_DELAY_MS);
    }, []);

    /**
     * Points the map at the device's position the same way it points at a typed coordinate: pickPlace
     * opens it as a place, offered for keeping as a marker (see PlacePanel). Does nothing while a click
     * is armed to place a note instead.
     */
    const showLocation = useCallback((location: { lat: number; lng: number }) => {
        if (placement) return;
        pickPlace(pointPlace([ roundCoordinate(location.lng), roundCoordinate(location.lat) ]));
    }, [ placement, pickPlace ]);

    /**
     * Stands the map on one of a search's results: a place under a pin of its own, or a note of the
     * map's own in the detail pane. Where the map is pointed is the caller's, which is the one thing
     * that differs between taking a result from the list and stepping onto it.
     */
    const showResult = useCallback((results: SearchResult[], index: number) => {
        setWalk({ results, index });

        const result = results[index];
        if (result.kind === "place") {
            pickPlace(result.place);
        } else {
            // The pane aims the camera at the marker, so it is given the zoom to aim at as well.
            selectNoteAndBroadcast({ noteId: result.noteId, zoom: NOTE_ZOOM, cameraFocus: true });
        }
    }, [ pickPlace, selectNoteAndBroadcast ]);

    /** Takes the search off the map altogether: what it was standing on, and the rest it offered. */
    const clearSearch = useCallback(() => {
        setWalk(undefined);
        forgetPlace();
    }, [ forgetPlace ]);

    /** Keeps the place the map stands on as a note of its own, which is what turns its pin into a
     *  marker; the pane then opens on the note as any other newly created one. */
    const keepPlaceAsMarker = useCallback(async () => {
        if (!pickedPlace) return;

        const created = await createNoteForPlace(note, pickedPlace);
        if (!created) return;

        setNotes((current) => current.some((n) => n.noteId === created.noteId) ? current : [ ...current, created ]);
        // A place named only by where it stands gave the note nothing to be called, so the pane
        // opens with the stock title picked out, exactly as it does over a marker just placed.
        selectNoteAndBroadcast({ noteId: created.noteId, isNew: pickedPlace.unnamed, cameraFocus: true });
    }, [ note, pickedPlace, selectNoteAndBroadcast ]);

    const toggleNotePlacement = useCallback(() => {
        setPlacement((current) => current?.mode === "new" ? undefined : { mode: "new" });
    }, []);
    const startMarkerRelocation = useCallback((noteId: string) => setPlacement({ mode: "move", noteId }), []);
    const toggleDrawing = useCallback((tool: DrawTool) => {
        // A press on the armed tool disarms the map, and a press on another switches to it, as
        // the marker button takes over a map armed to move a marker.
        setPlacement((current) => current?.mode === "draw" && current.tool === tool ? undefined : { mode: "draw", tool });
    }, []);

    /**
     * Creates the note for a finished shape and opens the pane on it, title selected, as a placed
     * marker is offered for naming (see createNoteAt). Disarming comes first, so a failure to
     * create the note does not leave the map still drawing.
     */
    const finishShape = useCallback(async (shape: GeoShape) => {
        setPlacement(undefined);

        const created = await createShapeNote(space, note, shape);
        if (!created) return;

        setNotes((current) => current.some((n) => n.noteId === created.noteId) ? current : [ ...current, created ]);
        selectNoteAndBroadcast({ noteId: created.noteId, isNew: true, cameraFocus: true });
    }, [ space, note, selectNoteAndBroadcast ]);

    /**
     * Creates a note where the click landed and opens the pane on it, title selected, so naming the
     * place is typing over the stock name — there is no dialog between the click and the note (see
     * createNewNote). Serving both ways of asking for a note: the armed click and the right-click menu.
     *
     * The note is put among the map's own before the pane is pointed at it. It is already a child —
     * the collection just has not reloaded around it yet — and the pane closes itself over a
     * selection it cannot find, so waiting for the reload would open the pane on a note it refuses.
     * The marker appears with the pane rather than after it, which is no accident either.
     */
    const createNoteAt = useCallback(async (e: GeoMouseEvent) => {
        const created = await createNewNote(space, note, e);
        if (!created) return;

        setNotes((current) => current.some((n) => n.noteId === created.noteId) ? current : [ ...current, created ]);
        selectNoteAndBroadcast({ noteId: created.noteId, isNew: true, cameraFocus: true });
    }, [ space, note, selectNoteAndBroadcast ]);

    /**
     * Asks for a GPX file and brings it onto the map as a child note (see importGpxTrack). The
     * note is put among the map's own straight away, as a created note is, so the track is drawn
     * the moment the file is read rather than after the collection reloads around it.
     *
     * The pane opens on it too, as it opens on a note just placed — and it is the pane's own fit
     * that brings the track into view (see DetailPane), waiting on the line if it has not been
     * drawn yet, so a file from the other side of the world does not land off-screen. Unlike a
     * placed note the title is not offered for typing over: the file's name already names it.
     */
    const addGpxTrack = useCallback(async () => {
        const file = await pickGpxFile();
        if (!file) return;

        const created = await importGpxTrack(note, file);
        if (!created) return;

        setNotes((current) => current.some((n) => n.noteId === created.noteId) ? current : [ ...current, created ]);
        selectNoteAndBroadcast({ noteId: created.noteId, cameraFocus: true });
    }, [ note, selectNoteAndBroadcast ]);

    // Placement mode is armed by the button or by the context menu. Tying the instruction toast and
    // the global Escape-to-cancel listener to the state (rather than the handler that armed it)
    // guarantees both are torn down on cancel, on completion (map click) and on unmount — otherwise
    // the listener leaks and a fresh one accumulates on every placement cycle.
    useEffect(() => {
        if (!placement) return;

        toast.showPersistent({
            id: PLACEMENT_TOAST_ID,
            ...(placement.mode === "new"
                ? {
                    icon: "plus",
                    title: t("geo-map.create-child-note-toast-title"),
                    message: t("geo-map.create-child-note-instruction")
                }
                : placement.mode === "move"
                    ? {
                        icon: "move",
                        title: t("geo-map.move-marker-toast-title"),
                        message: t("geo-map.move-marker-instruction")
                    }
                    : drawingToast(placement.tool))
        });

        const globalKeyListener = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                setPlacement(undefined);
            }
        };
        window.addEventListener("keydown", globalKeyListener);

        return () => {
            window.removeEventListener("keydown", globalKeyListener);
            toast.closePersistent(PLACEMENT_TOAST_ID);
        };
    }, [ placement ]);

    const onClick = useCallback(async (e: GeoMouseEvent) => {
        // A drawing session's clicks are its vertices, so this handler neither consumes them nor
        // disarms on them: the session runs until it finishes or is disarmed.
        if (!placement || placement.mode === "draw") return;

        // Leaving placement mode closes the instruction toast via the effect's cleanup. The state is
        // cleared first either way, so a failure to write the location does not leave the map armed
        // for a click the user has stopped expecting to mean anything.
        setPlacement(undefined);

        if (placement.mode === "new") {
            await createNoteAt(e);
        } else {
            await moveMarker(space, placement.noteId, e.latlng);
        }
    }, [ space, placement, createNoteAt ]);

    // Dragging
    const containerRef = useRef<HTMLDivElement>(null);
    const apiRef = useRef<MapLibreGLMap>(null);
    useCollectionTreeDrag(containerRef, {
        dragEnabled: !isReadOnly,
        includeArchived,
        async callback(treeData, e) {
            const api = apiRef.current;
            // treeData is non-empty in practice (useNoteTreeDrag drops empty payloads), but guard
            // explicitly so the treeData[0] access can't throw.
            if (!note || !api || isReadOnly || !treeData.length) return [];

            const { noteId } = treeData[0];

            const offset = containerRef.current?.getBoundingClientRect();
            const x = e.clientX - (offset?.left ?? 0);
            const y = e.clientY - (offset?.top ?? 0);
            const lngLat = api.unproject([ x, y ]);
            const latlng = { lat: lngLat.lat, lng: lngLat.lng };

            const targetNote = await froca.getNote(noteId, true);
            const parents = targetNote?.getParentNoteIds();
            if (parents?.includes(note.noteId)) {
                await moveMarker(space, noteId, latlng);
                return [];
            }

            await branches.cloneNoteToParentNote(noteId, note.noteId);
            await moveMarker(space, noteId, latlng);
            return [ noteId ];
        }
    });

    // Follow a selection made in the right-hand list or the timeline. The detail pane's existing
    // camera effect centres the marker without changing zoom, so no second camera path is needed.
    useEffect(() => {
        if (!note || onOpenNote) return;

        const onExternalSelection = (event: Event) => {
            const detail = (event as CustomEvent<CollectionSelectionDetail>).detail;
            if (!detail || detail.source === "geomap") return;
            if (detail.scopeKey && detail.scopeKey !== note.noteId) return;

            // Pin the note first: it becomes visible to the pane on the next render, even if the
            // current time or layer filter would hide it. That lets a double-click locate a note in
            // one step, without waiting for the time event to re-render the map.
            setPinnedNoteId(detail.noteId || null);
            const target = detail.noteId
                ? plainNotes.find((candidate) => candidate.noteId === detail.noteId && standsOnMap(candidate, space))
                : undefined;
            // A note that does not stand on this map has no marker to select. Closing the pane here
            // would broadcast a null selection back to the views and undo their choice.
            if (detail.noteId && !target) return;

            selectNote(target ? { noteId: target.noteId, cameraFocus: !!detail.focus } : null);
        };

        window.addEventListener(COLLECTION_SELECTION_EVENT, onExternalSelection);
        return () => window.removeEventListener(COLLECTION_SELECTION_EVENT, onExternalSelection);
    }, [ note, plainNotes, space, onOpenNote, selectNote ]);

    // A double-click on a marker means "select and focus" everywhere. Stopping the event in the
    // capture phase keeps MapLibre's default double-click zoom from changing the camera scale.
    useEffect(() => {
        const container = containerRef.current;
        if (!container || onOpenNote || placement) return;

        const onDoubleClick = (event: MouseEvent) => {
            const map = apiRef.current;
            if (!map) return;

            const rect = map.getCanvasContainer().getBoundingClientRect();
            const feature = featureAt(map, { x: event.clientX - rect.left, y: event.clientY - rect.top });
            if (!feature) return;

            event.preventDefault();
            event.stopPropagation();
            selectNoteAndBroadcast({ noteId: String(feature.properties.id) }, true);
        };

        container.addEventListener("dblclick", onDoubleClick, true);
        return () => container.removeEventListener("dblclick", onDoubleClick, true);
    }, [ apiRef, containerRef, onOpenNote, placement, selectNoteAndBroadcast ]);

    return (
        <div className={`geo-view ${placement ? "placing-note" : ""}`}>
            {/* Nothing of its own at the end: locking is the read-only badge's, and adding a note
                lives on the map itself (see EditToolbar), where it survives the map going
                fullscreen without this bar. */}
            <CollectionProperties
                note={note}
                optionsChildren={!isReadOnly && (
                    <FormListItem icon="bx bx-cog" onClick={() => setIsEditingProperties(true)}>
                        {t("geo-map.properties")}
                    </FormListItem>
                )}
            />
            {imageMap.status === "error" && <NoItems
                icon="bx bx-image-alt"
                text={t(imageMap.reason === "svg" ? "geo-map.image-svg-unsupported" : "geo-map.image-unavailable")}
            />}
            { coordinates !== undefined && zoom !== undefined && imageMap.status !== "loading" && imageMap.status !== "error" &&
            <MapSpaceContext.Provider value={space}><Map
                // Built afresh when the image changes: the camera's limits are fixed when the map
                // is made, and they are the image's.
                key={image?.url ?? "geo"}
                apiRef={apiRef} containerRef={containerRef}
                coordinates={coordinates}
                zoom={zoom}
                layerData={layerData}
                viewportChanged={(coordinates, zoom) => {
                    if (!viewConfig) viewConfig = {};
                    // Keep the saved view's identity: a fresh object here would look like an
                    // externally restored view, and the effect above would drive the camera back
                    // to this very position, interrupting the zoom in progress.
                    const savedView = viewConfig[viewKey];
                    if (savedView) {
                        savedView.center = coordinates;
                        savedView.zoom = zoom;
                    } else {
                        viewConfig[viewKey] = { center: coordinates, zoom };
                    }
                    spacedUpdate.scheduleUpdate();
                }}
                onClick={onClick}
                scale={hasScale && isGeo}
                limits={image && imageLimits(image.space)}
            >
                {/* Searching looks up places as well as the map's own notes, which an image has
                    none of. */}
                {isGeo && <SearchBox
                    notes={notes}
                    onPickResult={(picked) => picked ? showResult(picked.results, picked.index) : clearSearch()}
                />}
                {walk && <ResultNavigator
                    results={walk.results} index={walk.index}
                    onStep={(index) => showResult(walk.results, index)}
                />}
                {pickedPlace && placeCenter && <>
                    <PlaceMarker
                        center={placeCenter} name={pickedPlace.name} icon={pickedPlace.icon}
                        outline={placeOutline} isDarkTheme={layerData.isDarkTheme ?? false}
                    />
                    <PlacePanel
                        place={pickedPlace} isReadOnly={isReadOnly}
                        onAddMarker={keepPlaceAsMarker} onClose={() => pickPlace(null)}
                    />
                </>}
                <MapToolbar onLocationClick={isGeo ? showLocation : undefined} canLocate={isGeo} />
                {layerConfig && layerFilterActive && <LayerFilterPanel groups={layerConfig.groups} onToggle={toggleLayerGroup} />}
                <EditToolbar
                    isReadOnly={isReadOnly}
                    placing={placement?.mode === "new"}
                    onTogglePlacement={toggleNotePlacement}
                    onAddGpxTrack={isGeo ? addGpxTrack : undefined}
                />
                <DrawToolbar
                    isReadOnly={isReadOnly}
                    drawingTool={placement?.mode === "draw" ? placement.tool : null}
                    onToggleDrawing={toggleDrawing}
                />
                <Tooltips selectedNoteId={selection?.noteId ?? null} paneMaximized={paneMaximized} />
                {/* The preview under the pointer while a click is armed to mean a place — the note
                    being moved wearing its own pin, a note to be created wearing the one the map
                    would give it (see GhostPin). Terra Draw previews a drawing session itself. */}
                {placement && placement.mode !== "draw" && <GhostPin
                    parentNote={note}
                    note={placement.mode === "move"
                        ? notes.find((n) => n.noteId === placement.noteId)
                        : undefined}
                />}
                {placement?.mode === "draw" && <DrawShape tool={placement.tool} onFinish={finishShape} />}
                <DetailPane
                    notes={filteredNotes} parentNote={note} placing={!!placement} isReadOnly={isReadOnly}
                    selection={selection} onSelect={selectNoteAndBroadcast} onRelocate={startMarkerRelocation}
                    maximized={paneMaximized} onMaximizedChange={setPaneMaximized}
                />
                <ContextMenus parentNote={note} isReadOnly={isReadOnly} onRelocate={startMarkerRelocation} onCreateNote={createNoteAt} />
                {/* Stood up only while the view is leaned over, so the 3D button changes the map
                    and not merely the angle it is seen from. */}
                {isGeo && <Buildings isDarkTheme={layerData.isDarkTheme ?? false} />}
                {/* The scale an image map has instead of a distance in meters. */}
                {image && hasScale && <ImageRulers space={image.space} isDarkTheme={layerData.isDarkTheme ?? false} />}
                {/* The places the base map itself draws answer a click, which is a marker named and
                    placed without typing either (see Pois). */}
                {isGeo && <Pois placing={!!placement} onPick={pickPlace} />}
                {/* The pane above is what a click on a marker opens now, so the markers no longer
                    open the note themselves — the two would otherwise both answer the same click,
                    raising the quick editor over the pane that had just opened behind it. */}
                <Markers notes={filteredNotes} displayPrefix={layerConfig?.displayAttributePrefix ?? "geoDisplay"} hideLabels={hideLabels} isDarkTheme={layerData.isDarkTheme ?? false} clustered={clustered} placing={!!placement} opensNotes={false} selectedNoteId={selection?.noteId ?? null} />
                {isGeo && plainNotes.map(note => <NoteGpxTrackWrapper key={note.noteId} note={note} displayPrefix={layerConfig?.displayAttributePrefix ?? "geoDisplay"} visible={isMapNoteVisible(note)} hideLabels={hideLabels} isDarkTheme={layerData.isDarkTheme ?? false} />)}
                {plainNotes.map(note => <NoteShapeWrapper key={note.noteId} note={note} displayPrefix={layerConfig?.displayAttributePrefix ?? "geoDisplay"} visible={isMapNoteVisible(note)} />)}
                {layerConfig && isGeo && collectionNotes.map(collection => <GeoDataLayer
                    key={collection.noteId}
                    note={collection}
                    config={layerConfig}
                    currentTime={currentTime}
                    globalTimeRange={globalTimeRange}
                    isDarkTheme={layerData.isDarkTheme ?? false}
                    revision={filterRevision}
                    onSelectFeature={onFeatureSelect}
                />)}
                {featureSelection && <div
                    className="tn-overlay-panel"
                    style={{ position: "absolute", insetInlineEnd: "var(--geo-map-inset-end)", bottom: "var(--geo-map-inset)", zIndex: 4, maxWidth: 320, maxHeight: "40%", overflow: "auto" }}
                >
                    <div className="tn-overlay-panel-body" style={{ padding: "8px 10px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontWeight: 600 }}>
                            <span>{String(featureSelection[layerConfig?.featureTitleProperty ?? "title"] ?? "")}</span>
                            <button type="button" onClick={() => setFeatureSelection(null)} aria-label="Close">×</button>
                        </div>
                        {Object.entries(featureSelection)
                            .filter(([ key ]) => key !== layerConfig?.featureTitleProperty)
                            .map(([ key, value ]) => <div key={key} style={{ opacity: 0.8, fontSize: "small" }}>
                                {key}: {String(value ?? "")}
                            </div>)}
                    </div>
                </div>}
                {/* One binding for every shape's layers, rather than one per shape (see ShapeNames). */}
                <ShapeNames />
                <FitToNotes notes={filteredNotes} enabled={!savedView && !filterActive} bounds={image?.space.bounds} />
            </Map></MapSpaceContext.Provider>}
            {isEditingProperties && createPortal(
                <Suspense fallback={null}>
                    <GeoMapProperties
                        note={note}
                        image={imageMap.status === "image"
                            ? { status: "image", size: imageMap.space.size }
                            : imageMap}
                        onClose={() => setIsEditingProperties(false)}
                    />
                </Suspense>,
                document.body
            )}
        </div>
    );
}

/** Loaded when the properties dialog is first opened. */
const GeoMapProperties = lazy(() => import("./GeoMapProperties"));

/**
 * Rounds a coordinate to six decimals, the precision a place is named and stored at (see
 * `formatLocation` in Markers). A geolocation fix reports far more digits than that.
 */
function roundCoordinate(value: number) {
    return Number(value.toFixed(6));
}

/** Reads the configured names and groups, falling back to no filtering where the value is unusable. */
function parseLayerConfig(value: string | null | undefined): LayerConfig | null {
    if (!value) return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

    const raw = parsed as Record<string, unknown>;
    const text = (name: string, fallback: string) => {
        const value = raw[name];
        return typeof value === "string" && value.trim() ? value.trim() : fallback;
    };
    const rawGroups = Array.isArray(raw.groups) ? raw.groups : [];
    const groups = rawGroups.flatMap((entry): LayerGroupConfig[] => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
        const group = entry as Record<string, unknown>;
        return [{
            name: typeof group.name === "string" ? group.name : "",
            values: Array.isArray(group.values) ? group.values.filter((item): item is string => typeof item === "string") : [],
            checked: group.checked === true || group.checked === "true"
        }];
    });

    const rawWindowYears = raw.windowYears;
    const windowYears = rawWindowYears === undefined || rawWindowYears === null || rawWindowYears === ""
        ? 1
        : Number(rawWindowYears);
    const untimedVisible = raw.untimedVisible === undefined || raw.untimedVisible === null
        ? true
        : raw.untimedVisible !== false && raw.untimedVisible !== "false";

    return {
        layerAttribute: text("layerAttribute", ""),
        timeAttribute: text("timeAttribute", "time"),
        timeFromAttribute: text("timeFromAttribute", "timefrom"),
        timeToAttribute: text("timeToAttribute", "timeto"),
        windowYears: Number.isFinite(windowYears) && windowYears >= 0 ? Math.trunc(windowYears) : 1,
        untimedVisible,
        groups,
        dataCollectionAttribute: text("dataCollectionAttribute", "geoDataCollection"),
        collectionTimeFromAttribute: text("collectionTimeFromAttribute", "geoTimeFrom"),
        collectionTimeToAttribute: text("collectionTimeToAttribute", "geoTimeTo"),
        featureIdProperty: text("featureIdProperty", "id"),
        featureLayerProperty: text("featureLayerProperty", "layer"),
        featureTimeFromProperty: text("featureTimeFromProperty", "timeFrom"),
        featureTimeToProperty: text("featureTimeToProperty", "timeTo"),
        featureTitleProperty: text("featureTitleProperty", "title"),
        featureColorProperty: text("featureColorProperty", "color"),
        overrideAttribute: text("overrideAttribute", "geoOverrideFeature"),
        displayAttributePrefix: text("displayAttributePrefix", "geoDisplay")
    };
}

/**
 * Adds one checkbox per layer value found on the map's subtree notes that the configuration does not
 * already cover. The attribute name still comes from the configuration, so the map itself knows no
 * business-specific layer names. `revision` is a dependency only: an attribute edited on a loaded
 * note changes the FNote in place, and the caller bumps it to have these values read again.
 */
function collectLayerGroups(config: LayerConfig, notes: FNote[], revision: number): LayerGroupConfig[] {
    void revision;
    if (!config.layerAttribute) return config.groups;

    const configured = new Set<string>();
    for (const group of config.groups) {
        for (const value of group.values) {
            const trimmed = value.trim();
            if (trimmed) configured.add(trimmed);
        }
    }

    // `Map` is the map component imported above, so the built-in must be named explicitly.
    const discovered = new globalThis.Map<string, LayerGroupConfig>();
    for (const note of notes) {
        for (const attribute of note.getLabels(config.layerAttribute)) {
            const value = attribute.value?.trim();
            if (!value || configured.has(value) || discovered.has(value)) continue;
            discovered.set(value, { name: value, values: [ value ], checked: true });
        }
    }

    return [ ...config.groups, ...discovered.values() ];
}

function isNoteVisible(
    note: FNote,
    config: LayerConfig | null,
    currentTime: number | null,
    globalRange: GlobalTimeRange | null
): boolean {
    if (config && !isLayerVisible(note, config)) return false;

    const timeAttribute = config?.timeAttribute;
    const fromAttribute = config?.timeFromAttribute;
    const toAttribute = config?.timeToAttribute;
    const point = parseTime(timeAttribute ? note.getLabelValue(timeAttribute) : null);
    const parsedFrom = parseTime(fromAttribute ? note.getLabelValue(fromAttribute) : null);
    const parsedTo = parseTime(toAttribute ? note.getLabelValue(toAttribute) : null);
    // `time` is the start when present; `timeto` extends it into a closed interval. Without `time`,
    // the from/to labels themselves describe the interval used for the global range.
    const from = point ?? parsedFrom;
    const to = point === null ? parsedTo : parsedTo !== null && parsedTo >= point ? parsedTo : point;
    if (!isGloballyVisible(from, to, globalRange, config?.untimedVisible ?? true)) {
        return false;
    }
    if (!config || currentTime === null || (!timeAttribute && !fromAttribute && !toAttribute)) return true;
    return isTimeVisible(note, config, currentTime);
}

function isLayerVisible(note: FNote, config: LayerConfig): boolean {
    if (!config.layerAttribute || !config.groups.length) return true;

    const noteValues = note.getLabels(config.layerAttribute)
        .map((attribute) => attribute.value?.trim())
        .filter((value): value is string => !!value);
    // A note with no layer value is unclassified rather than hidden: it stays on the map whatever
    // the layer checkboxes say. Notes that do carry a value obey them as before.
    if (!noteValues.length) return true;

    const checkedValues = new Set<string>();
    for (const group of config.groups) {
        if (group.checked) {
            for (const value of group.values) {
                const trimmed = value.trim();
                if (trimmed) checkedValues.add(trimmed);
            }
        }
    }
    if (!checkedValues.size) return false;

    return noteValues.some((value) => checkedValues.has(value));
}

/**
 * `time` is the primary point and may be extended by `timeto` into a closed interval. Without
 * `time`, `timefrom` / `timeto` are inclusive thresholds. Only a pure point uses the year window;
 * a note with no usable value keeps `untimedVisible`.
 */
function isTimeVisible(note: FNote, config: LayerConfig, currentTime: number): boolean {
    const point = parseTime(config.timeAttribute ? note.getLabelValue(config.timeAttribute) : null);
    const to = parseTime(config.timeToAttribute ? note.getLabelValue(config.timeToAttribute) : null);
    if (point !== null) {
        if (to !== null && to >= point) {
            return currentTime >= point && currentTime <= to;
        }
        return Math.abs(currentTime - point) <= windowYearsToMs(config.windowYears);
    }

    const from = parseTime(config.timeFromAttribute ? note.getLabelValue(config.timeFromAttribute) : null);
    if (from === null && to === null) return config.untimedVisible;
    if (from !== null && currentTime < from) return false;
    if (to !== null && currentTime > to) return false;
    return true;
}

/**
 * Asks the user for a GPX file, resolving to none where the dialog is dismissed.
 *
 * A detached input rather than one rendered somewhere: the browser only wants an input to open its
 * file dialog through, and a rendered one would be a piece of DOM standing around for the one
 * moment a button is pressed. The `cancel` event is how a file input reports the dialog closed
 * empty-handed; a browser old enough not to fire it leaves an already-forgotten promise unsettled,
 * which is the same nothing the caller does on null.
 */
function pickGpxFile(): Promise<File | null> {
    return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = fileAccept(".gpx,application/gpx+xml");
        input.addEventListener("change", () => resolve(input.files?.[0] ?? null));
        input.addEventListener("cancel", () => resolve(null));
        input.click();
    });
}

/**
 * What an image map is drawn over, followed through `~map:image`: the picture's URL and the space
 * its natural size makes (see {@link imageSpace}). A map without the relation is a geo map.
 *
 * The image is loaded here once to be measured, which MapLibre then loads again from the browser's
 * cache. Its size has to be known before the map is built, since the camera's limits are (see
 * {@link imageLimits}).
 */
type ImageMapState =
    | { status: "geo" }
    | { status: "loading" }
    | { status: "error"; reason: "unloadable" | "svg" }
    | { status: "image"; url: string; space: ImageSpace };

function useImageMap(note: FNote): ImageMapState {
    const [ imageNoteId ] = useNoteRelation(note, "map:image");
    const [ boundsValue ] = useNoteLabel(note, "map:imageBounds");
    const [ image, setImage ] = useState<LoadedImage>(imageNoteId ? { status: "loading" } : { status: "geo" });
    // Bumped when the image note's content or title changes, which loads the picture again under a
    // URL of its own, so neither the browser's cache nor MapLibre's keeps the old one.
    const [ version, setVersion ] = useState(0);

    useTriliumEvent("entitiesReloaded", ({ loadResults }) => {
        if (imageNoteId && (loadResults.isNoteContentReloaded(imageNoteId) || loadResults.isNoteReloaded(imageNoteId))) {
            setVersion((current) => current + 1);
        }
    });

    useEffect(() => {
        if (!imageNoteId) {
            setImage({ status: "geo" });
            return;
        }

        let cancelled = false;
        setImage({ status: "loading" });

        const fail = (reason: "unloadable" | "svg", detail?: unknown) => {
            if (cancelled) return;
            if (reason === "unloadable") {
                logError(`The image ${imageNoteId} of map ${note.noteId} could not be loaded${detail ? `: ${detail}` : "."}`);
            }
            setImage({ status: "error", reason });
        };

        (async () => {
            const imageNote = await froca.getNote(imageNoteId, true);
            // MapLibre decodes an image source with `createImageBitmap`, which refuses SVG, and
            // would leave the map blank with only a console warning to show for it.
            if (imageNote?.mime === "image/svg+xml") {
                fail("svg");
                return;
            }

            // Absolute, as MapLibre resolves a source's URL against its worker rather than the page.
            const url = imageNote && new URL(
                getNoteImageUrl(imageNote.noteId, imageNote.title, `v=${version}`), document.baseURI).href;
            const size = url ? await measureImage(url) : null;
            if (!url || !size) {
                fail("unloadable");
                return;
            }
            if (!cancelled) setImage({ status: "image", url, size });
        })().catch((e: unknown) => fail("unloadable", e));

        return () => { cancelled = true; };
    }, [ note.noteId, imageNoteId, version ]);

    // Built apart from the loading, so naming the corners anew does not fetch the image again.
    // A value that names no corners is read as none, which leaves the image's own pixels.
    return useMemo(() => image.status === "image"
        ? { status: "image", url: image.url, space: imageSpace(image.size, parseImageExtent(boundsValue)) }
        : image, [ image, boundsValue ]);
}

/** {@link ImageMapState} before the coordinate system is laid over the measured image. */
type LoadedImage =
    | Exclude<ImageMapState, { status: "image" }>
    | { status: "image"; url: string; size: ImageSize };

/** The natural size of the image at `url`, or `null` where it does not load as one. */
function measureImage(url: string): Promise<ImageSize | null> {
    return new Promise((resolve) => {
        const image = new Image();
        image.onload = () => resolve(image.naturalWidth && image.naturalHeight
            ? { width: image.naturalWidth, height: image.naturalHeight }
            : null);
        image.onerror = () => resolve(null);
        image.src = url;
    });
}

/** Keeps the camera over the image, from showing all of it to a few levels past its own pixels. */
function imageLimits(space: ImageSpace): CameraLimits {
    return { minZoom: 0, maxZoom: space.maxZoom, maxBounds: space.maxBounds };
}

/** The middle of the image, latitude first as {@link MapData} holds a centre. */
function imageCenter({ bounds: [ [ west, south ], [ east, north ] ] }: ImageSpace): [number, number] {
    return [ (south + north) / 2, (west + east) / 2 ];
}

function useLayerData(note: FNote, image: { url: string; space: ImageSpace } | undefined) {
    const [ layerName ] = useNoteLabel(note, "map:style");
    // Whether the style is a dark one, which decides how a marker's title is drawn over it (see
    // Markers). Only the style itself can say, and a style named by URL says nothing to us: it is
    // fetched by the map, and its tiles are pictures besides. So the note is asked instead.
    const [ isDarkStyle ] = useNoteLabelBoolean(note, "map:darkStyle");
    const isSystemDark = useColorScheme() === "dark";
    // Memo is needed because it would generate unnecessary reloads due to layer change.
    const layerData = useMemo(() => {
        if (image) {
            return {
                name: "Image",
                type: "image",
                url: image.url,
                corners: image.space.corners,
                isDarkTheme: isDarkStyle
            } satisfies MapLayer;
        }

        // Custom layers.
        if (isTileUrl(layerName)) {
            return {
                name: "Custom",
                type: "raster",
                url: layerName,
                attribution: "",
                isDarkTheme: isDarkStyle
            } satisfies MapLayer;
        }

        // Built-in layers, which declare it for themselves. The label is still honoured over one, so
        // that setting it does something wherever it is set; it can only ever say that a style is
        // dark, never that it is light, so a built-in dark style keeps its own answer either way.
        const layerData = MAP_LAYERS[layerName ?? ""] ?? MAP_LAYERS[DEFAULT_MAP_LAYER_NAME];

        // Automatic dark/light style switching based on the system color scheme.
        if ("styleDark" in layerData) {
            return {
                ...layerData,
                style: isSystemDark ? (layerData.styleDark ?? layerData.style) : layerData.style,
                isDarkTheme: isSystemDark
            } satisfies MapLayer;
        }

        return isDarkStyle ? { ...layerData, isDarkTheme: true } : layerData;
    }, [ image, layerName, isDarkStyle, isSystemDark ]);

    return layerData;
}

/**
 * A GPX note's track, where the note is one.
 *
 * Only tracks are rendered a component apiece: a note that merely carries a location is drawn into
 * the shared symbol layer instead (see {@link Markers}).
 */
function NoteGpxTrackWrapper({ note, displayPrefix, visible, hideLabels, isDarkTheme }: { note: FNote, displayPrefix: string, visible: boolean, hideLabels: boolean, isDarkTheme: boolean }) {
    const mime = useNoteProperty(note, "mime");

    if (mime !== GPX_MIME) {
        return null;
    }

    return <NoteGpxTrack note={note} displayPrefix={displayPrefix} visible={visible} hideLabels={hideLabels} isDarkTheme={isDarkTheme} />;
}

function NoteGpxTrack({ note, displayPrefix, visible, hideLabels, isDarkTheme }: { note: FNote, displayPrefix: string, visible: boolean, hideLabels?: boolean, isDarkTheme?: boolean }) {
    const [ xmlString, setXmlString ] = useState<string>();
    const blob = useNoteBlob(note);

    useEffect(() => {
        if (!blob) return;
        server.get<string | Uint8Array>(`notes/${note.noteId}/open`, undefined, true).then(xmlResponse => {
            if (xmlResponse instanceof Uint8Array) {
                setXmlString(new TextDecoder().decode(xmlResponse));
            } else {
                setXmlString(xmlResponse);
            }
        });
    }, [ blob ]);

    // React to changes
    useNoteLabelByName(note, "geoColor");
    useNoteLabel(note, "color");
    useNoteLabel(note, "iconClass");
    useNoteLabelByName(note, `${displayPrefix}ShowIcon`);
    useNoteLabelByName(note, `${displayPrefix}IconClass`);
    useNoteLabelByName(note, `${displayPrefix}NameColor`);
    useNoteLabelByName(note, `${displayPrefix}StrokeColor`);
    useNoteLabelByName(note, `${displayPrefix}StrokeDash`);
    // The line is named after the note along its whole length, so a note being renamed has to reach
    // the map rather than leaving the old name written across the track.
    const title = useNoteProperty(note, "title") ?? "";
    const display = displayFromNote(note, { displayAttributePrefix: displayPrefix }, defaultDisplay());
    // The colour and icon rather than anything built from them: the marks are rasterized into
    // the track's own symbol layer through the shared pin rasterizer (see GpxTrack), so the
    // start of a track wears exactly the pin its note would wear as a marker.
    const iconClass = display.showIcon && display.iconClass
        ? `tn-icon ${display.iconClass}`
        : display.showIcon ? note.getIcon() : "";

    return xmlString && <GpxTrack
        noteId={note.noteId}
        title={title}
        gpxXmlString={xmlString}
        color={geoColor(note)}
        strokeColor={display.strokeColor}
        strokeDash={display.strokeDash}
        nameColor={display.nameColor}
        iconClass={iconClass}
        isDarkTheme={isDarkTheme}
        hideLabels={hideLabels}
        visible={visible}
    />;
}

/**
 * A note's drawn shape, read from the space's shape label (see space.ts). A label that cannot be
 * parsed draws nothing, as a note with no shape does: the label is user-editable like any other,
 * and a map is no place to report a parse error.
 */
function NoteShapeWrapper({ note, displayPrefix, visible }: { note: FNote, displayPrefix: string, visible: boolean }) {
    const space = useContext(MapSpaceContext);
    const [ shapeValue ] = useNoteLabelByName(note, space.shapeAttribute);
    useNoteLabelByName(note, "geoColor");
    useNoteLabel(note, "color");
    useNoteLabelByName(note, `${displayPrefix}FillColor`);
    useNoteLabelByName(note, `${displayPrefix}StrokeColor`);
    useNoteLabelByName(note, `${displayPrefix}StrokeDash`);
    const [ showArrowLabel ] = useNoteLabelByName(note, `${displayPrefix}ShowArrow`);
    const [ arrowSizeLabel ] = useNoteLabelByName(note, `${displayPrefix}ArrowSize`);

    const shape = space.parseShape(shapeValue);
    if (!shape) {
        return null;
    }
    const display = displayFromNote(note, { displayAttributePrefix: displayPrefix }, defaultDisplay());
    const showArrow = !!showArrowLabel && showArrowLabel !== "false" && showArrowLabel !== "0";
    const parsedArrowSize = Number(arrowSizeLabel);
    const arrowSize = Number.isFinite(parsedArrowSize) && parsedArrowSize > 0 ? parsedArrowSize : 1;

    return <ShapeLayer
        noteId={note.noteId}
        shape={shape}
        color={geoColor(note)}
        fillColor={display.fillColor}
        strokeColor={display.strokeColor}
        strokeDash={display.strokeDash}
        showArrow={showArrow}
        arrowSize={arrowSize}
        visible={visible}
    />;
}

/** What the instruction toast says while each tool is armed (see the placement toast above). */
function drawingToast(tool: DrawTool): { icon: string; title: string; message: string } {
    switch (tool) {
        case "line":
            return {
                icon: "vector",
                title: t("geo-map.draw-line-toast-title"),
                message: t("geo-map.draw-line-instruction")
            };
        case "polygon":
            return {
                icon: "shape-polygon",
                title: t("geo-map.draw-polygon-toast-title"),
                message: t("geo-map.draw-polygon-instruction")
            };
        case "rectangle":
            return {
                icon: "rectangle",
                title: t("geo-map.draw-rectangle-toast-title"),
                message: t("geo-map.draw-rectangle-instruction")
            };
        case "circle":
            return {
                icon: "shape-circle",
                title: t("geo-map.draw-circle-toast-title"),
                message: t("geo-map.draw-circle-instruction")
            };
    }
}

