import { root, type Bounds, type Point } from "./model";
import { colours, ontarioExtent, zoneKind, type Collection, type MapTone } from "./geo";
import type { Activity } from "./library";
import type { Catalogue } from "./catalog";
import {
  collection,
  dot,
  geography,
  overviewLayers,
  packLayers,
  placeLabels,
  places,
  referenceLayers,
  type Layer,
} from "./map-style";
import { SavedSource, packsInView, type Pack } from "./packs";
import { simpleMap } from "./simple-map";
import { localLabels } from "./labels";
import type { IndexLabel } from "./places";
import type { ReferenceLayer } from "./reference";
import { openLines, roadInfo, trailInfo, reliefInfo, trailColours, type LineInfo } from "./reference-tiles";

export interface TileArchive {
  getMetadata(): Promise<unknown>;
  getZxy(
    z: number,
    x: number,
    y: number,
    signal: AbortSignal,
  ): Promise<{ data: Uint8Array | ArrayBuffer } | undefined>;
}
type LngLat = { lng: number; lat: number };
interface LayerClick {
  lngLat: LngLat;
  point: { x: number; y: number };
}
interface MapSurface {
  on(type: "click", fn: (e: LayerClick) => void): void;
  on(type: "error", fn: (e: { error: Error }) => void): void;
  on(type: "moveend" | "load" | "render", fn: () => void): void;
  isSourceLoaded(name: string): boolean;
  resize(): void;
  remove(): void;
  addSource(id: string, source: unknown): void;
  addImage(
    id: string,
    image: { data: Uint8Array; width: number; height: number },
    options: { pixelRatio: number },
  ): void;
  getSource(id: string): { setData(data: Collection): void };
  removeSource(id: string): void;
  addLayer(layer: Layer, before?: string): void;
  removeLayer(id: string): void;
  setFilter(id: string, filter: unknown): void;
  setPaintProperty(id: string, property: string, value: unknown): void;
  setLayoutProperty(id: string, property: string, value: unknown): void;
  fitBounds(bounds: Bounds, options: object): void;
  jumpTo(options: object): void;
  zoomTo(zoom: number, options: object): void;
  getCenter(): LngLat;
  getZoom(): number;
  getBounds(): { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number };
  queryRenderedFeatures(
    p: LayerClick["point"],
    opts: object,
  ): { properties: Record<string, string>; layer: { id: string }; geometry: { coordinates: Point } }[];
}
declare global {
  interface Window {
    pmtiles?: { PMTiles: new (source: Pick<SavedSource, "getKey" | "getBytes">) => TileArchive };
    maplibregl?: {
      setWorkerUrl(url: string): void;
      addProtocol(
        protocol: string,
        loader: (
          args: { url: string },
          controller: AbortController,
        ) => Promise<{ data: ArrayBuffer | Uint8Array }>,
      ): void;
      Map: new (opts: object) => MapSurface;
    };
  }
}
export interface Scene {
  data: Catalogue;
  activity: Activity;
  zone: string;
  status: Record<string, MapTone>;
  point?: Point;
  packs: Pack[];
  detail?: ReferenceLayer;
  relief?: ArrayBuffer;
  roads?: ArrayBuffer;
  trails?: ArrayBuffer;
  selectedTrail: number;
  sanctuaries?: { point: Point; key: string }[];
  showWaters: boolean;
  showAccess: boolean;
  showParks: boolean;
  labels: IndexLabel[];
}
export interface View {
  update(scene: Scene): void;
  frame(bounds: Bounds): void;
  focus(point: Point): void;
  zoom(delta: number): void;
  destroy(): void;
}
function badges(map: MapSurface) {
  for (const [name, tone] of Object.entries({
    ...colours,
    zone: "#294b4e",
    chosen: "#091c23",
    group: "#0b1c30",
  })) {
    const pixels = name === "chosen" ? 68 : name === "group" ? 64 : 54;
    const data = new Uint8Array(pixels * pixels * 4);
    const rgb = [1, 3, 5].map((i) => parseInt(tone.slice(i, i + 2), 16));
    for (let i = 0; i < pixels * pixels; i++) {
      const x = i % pixels,
        y = Math.floor(i / pixels);
      const border = Math.min(x, y, pixels - x - 1, pixels - y - 1) < 3;
      data.set(border ? [255, 255, 255, 255] : [...rgb, 255], i * 4);
    }
    map.addImage("index-" + name, { data, width: pixels, height: pixels }, { pixelRatio: 2 });
  }
}

const archives = new Map<string, TileArchive>();
let installed = false;
function prepare(gl: NonNullable<Window["maplibregl"]>, worker?: string) {
  if (installed) return;
  gl.setWorkerUrl(worker ?? root + "vendor/maplibre-5.7.3/maplibre-gl-csp-worker.js");
  gl.addProtocol("field-font", localLabels);
  gl.addProtocol("ontario", async ({ url }, controller) => {
    const match = /^ontario:\/\/([a-f0-9]{64})\/(\d+)\/(\d+)\/(\d+)$/.exec(url);
    const archive = match && archives.get(match[1]);
    if (!archive) throw new DOMException("Map area no longer visible.", "AbortError");
    const result = await archive.getZxy(+match[2], +match[3], +match[4], controller.signal);
    return { data: result?.data ?? new ArrayBuffer(0) };
  });
  installed = true;
}

type Camera = { center: Point; zoom: number };
export function fieldMap(
  container: HTMLElement,
  select: (p: Point, key?: string) => void,
  notice: (text: string) => void,
  worker?: string,
): View {
  let view: View;
  function mount(camera?: Camera, scene?: Scene) {
    view?.destroy();
    view = createView(container, select, notice, worker, camera, mount);
    if (scene) view.update(scene);
  }
  mount();
  return {
    update: (scene) => view.update(scene),
    focus: (point) => view.focus(point),
    frame: (bounds) => view.frame(bounds),
    zoom: (delta) => view.zoom(delta),
    destroy: () => view.destroy(),
  };
}

function createView(
  container: HTMLElement,
  select: (p: Point, key?: string) => void,
  notice: (text: string) => void,
  worker: string | undefined,
  camera: Camera | undefined,
  restore: (camera: Camera, scene: Scene) => void,
): View {
  const gl = window.maplibregl;
  const simple = () => {
    notice("Reference map only. Detailed downloads require WebGL.");
    return simpleMap(container, select);
  };
  if (!gl) return simple();
  const empty = () => geography(collection());
  let map: MapSurface;
  // A number of WebKit versions lose the composited WebGL frame when
  // resizing the backing canvas under an expanding sheet. Keep it centred
  // in the clipped map viewport and fit bounds to the visible portion.
  const viewport = container.parentElement!;
  function padding(gutter: number) {
    const h = viewport.clientHeight;
    const edge = Math.min(gutter, Math.floor(Math.min(h, container.clientWidth) / 6));
    const vertical = edge + Math.max(0, (container.clientHeight - h) / 2);
    return { top: vertical, bottom: vertical, left: edge, right: edge };
  }
  try {
    prepare(gl, worker);
    container.style.setProperty("--map-top", viewport.getBoundingClientRect().top + "px");
    container.classList.add("od-gl");
    map = new gl.Map({
      container,
      attributionControl: false,
      dragRotate: false,
      touchPitch: false,
      maxPitch: 0,
      maxBounds: [
        [-115, 30],
        [-54, 66],
      ],
      minZoom: 2.2,
      maxZoom: 17,
      ...(camera ?? {
        bounds: ontarioExtent,
        fitBoundsOptions: { padding: padding(container.clientWidth < 540 ? 15 : 38) },
      }),
      canvasContextAttributes: { preserveDrawingBuffer: false },
      fadeDuration: 0,
      style: {
        version: 8,
        glyphs: "field-font://local/{fontstack}/{range}.pbf",
        sources: {
          overview: empty(),
          detail: empty(),
          cities: empty(),
          waters: empty(),
          parks: empty(),
          zones: empty(),
          centres: empty(),
          index: { ...empty(), cluster: true, clusterMaxZoom: 8, clusterRadius: 42 },
          access: empty(),
          sanctuaries: empty(),
          local: empty(),
          pin: empty(),
          ...placeLabels(),
        },
        layers: [...overviewLayers, ...referenceLayers],
      },
    });
  } catch {
    container.classList.remove("od-gl");
    return simple();
  }
  // WebKit can still report valid pixels and hit targets while presenting
  // an empty frame after a WebGL buffer resize. Recreate just its renderer
  // once the new dimensions settle. Sheet and mode changes keep this size.
  const webkit = navigator.vendor === "Apple Computer, Inc.";
  let w = container.clientWidth,
    h = container.clientHeight;
  let resizeTimer: number | undefined;
  const resize = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height || (width === w && height === h)) return;
    w = width;
    h = height;
    map.resize();
    if (!webkit) return;
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (!scene || !ready) return;
      const { lng, lat } = map.getCenter();
      restore({ center: [lng, lat], zoom: map.getZoom() }, scene);
    }, 200);
  });
  resize.observe(container);
  const loaded = new Map<string, Pack>();
  function syncLines(info: LineInfo, data?: ArrayBuffer) {
    const { sha256: hash, zoom, bounds } = info;
    const terrain = info === reliefInfo,
      trails = info === trailInfo,
      source = terrain ? "reference-relief" : trails ? "reference-trails" : "reference-roads";
    if (archives.has(hash)) {
      if (terrain) map.removeLayer("reference-relief-labels");
      if (trails)
        for (const id of ["reference-trail-names", "trail-highlight", "trail-halo"]) map.removeLayer(id);
      map.removeLayer(source);
      map.removeSource(source);
      archives.delete(hash);
    }
    if (!data) return;
    const archive = openLines(data, info);
    if (!archive) {
      notice("Reference layers require support for compressed map files.");
      return;
    }
    archives.set(hash, archive);
    map.addSource(source, {
      type: "vector",
      tiles: ["ontario://" + hash + "/{z}/{x}/{y}"],
      minzoom: zoom,
      maxzoom: zoom,
      bounds,
    });
    if (terrain) {
      map.addLayer(
        {
          id: source,
          source,
          type: "line",
          "source-layer": "relief",
          maxzoom: 10,
          paint: {
            "line-color": "#89512a",
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 7, 0.4, 8, 0.74, 9.5, 0.75, 10, 0],
            "line-width": ["case", ["==", ["get", "kind"], "index"], 1.1, 0.72],
          },
        },
        "zones",
      );
      map.addLayer(
        {
          id: "reference-relief-labels",
          type: "symbol",
          source,
          "source-layer": "relief-label",
          minzoom: 7.5,
          maxzoom: 9.9,
          layout: {
            "text-field": ["get", "name"],
            "text-font": ["Inter"],
            "text-size": 11,
            "text-padding": 18,
          },
          paint: { "text-color": "#72401f", "text-halo-color": "#fffaf4", "text-halo-width": 1.5 },
        },
        "pin-outer",
      );
      return;
    }
    if (!trails) {
      map.addLayer(
        {
          id: source,
          source,
          type: "line",
          "source-layer": "road",
          paint: {
            "line-color": "#7e7d74",
            "line-opacity": 0.84,
            "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.8, 13, 1.8],
          },
        },
        "algonquin-trail",
      );
      return;
    }
    map.addLayer(
      {
        id: source,
        source,
        type: "line",
        "source-layer": "trail",
        paint: {
          "line-color": ["match", ["get", "kind"], ...Object.entries(trailColours).flat(), "#a45115"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.6, 14, 2.8],
          "line-dasharray": [2.5, 1.25],
        },
      },
      "algonquin-lake-name",
    );
    for (const [id, colour, width] of [
      ["trail-halo", "#ffffff", 6],
      ["trail-highlight", "#007465", 3.6],
    ] as const) {
      map.addLayer(
        {
          id,
          type: "line",
          source,
          "source-layer": "trail",
          filter: ["==", ["id"], 0],
          paint: { "line-color": colour, "line-width": width },
        },
        "algonquin-lake-name",
      );
    }
    map.addLayer(
      {
        id: "reference-trail-names",
        type: "symbol",
        source,
        "source-layer": "trail",
        minzoom: 11,
        layout: {
          "text-field": ["get", "name"],
          "text-font": ["Inter"],
          "symbol-placement": "line",
          "text-size": 12,
          "symbol-spacing": 360,
          "text-padding": 5,
        },
        paint: { "text-color": "#6e3311", "text-halo-color": "#fffcf8", "text-halo-width": 1.6 },
      },
      "algonquin-lake-name",
    );
  }
  function syncPacks(packs: Pack[]) {
    if (!packs.length && !loaded.size) return;
    const b = map.getBounds();
    const inView = packsInView(packs, [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], map.getZoom());
    const wanted = new Map(inView.map((p) => [p.sha256, p]));
    for (const [hash, p] of loaded)
      if (!wanted.has(hash)) {
        for (const l of packLayers(p)) map.removeLayer(l.id);
        map.removeSource("map-" + hash);
        loaded.delete(hash);
        archives.delete(hash);
      }
    for (const [hash, p] of wanted) {
      if (loaded.has(hash)) continue;
      if (!window.pmtiles || !window.DecompressionStream) {
        notice("Detailed maps require browser support for compressed data.");
        return;
      }
      archives.set(hash, new window.pmtiles.PMTiles(new SavedSource(p)));
      map.addSource("map-" + hash, {
        type: "vector",
        tiles: ["ontario://" + hash + "/{z}/{x}/{y}"],
        minzoom: p.minZoom,
        maxzoom: p.maxZoom,
        bounds: p.bounds,
      });
      const contours = [...loaded.values()].find((q) => q.kind === "contours");
      const before = p.kind === "base" && contours ? packLayers(contours)[0].id : "zones";
      for (const layer of packLayers(p)) map.addLayer(layer, before);
      loaded.set(hash, p);
    }
  }
  let scene: Scene | undefined,
    ready = false,
    previous: Scene | undefined;
  let frame: Bounds | undefined = camera ? undefined : ontarioExtent,
    target: Point | undefined;
  function set(name: string, data: Collection) {
    map.getSource(name).setData(data);
  }
  function paint() {
    if (!scene || !ready) return;
    const { data, activity, zone, status, point } = scene;
    const changed = previous?.data.edition !== data.edition;
    if (scene.detail !== previous?.detail) set("detail", scene.detail ?? collection());
    if (scene.relief !== previous?.relief) syncLines(reliefInfo, scene.relief);
    if (scene.roads !== previous?.roads) syncLines(roadInfo, scene.roads);
    if (scene.trails !== previous?.trails) syncLines(trailInfo, scene.trails);
    if (
      archives.has(trailInfo.sha256) &&
      (scene.trails !== previous?.trails || scene.selectedTrail !== previous?.selectedTrail)
    ) {
      for (const id of ["trail-highlight", "trail-halo"])
        map.setFilter(id, ["==", ["id"], scene.selectedTrail]);
    }
    if (scene.sanctuaries !== previous?.sanctuaries) {
      set("sanctuaries", collection((scene.sanctuaries ?? []).map(({ point, key }) => dot(point, { key }))));
    }
    if (changed) {
      if (previous?.activity && activity !== previous.activity) {
        // The renderer replaces its GeoJSON asynchronously. Keep old WMUs
        // and their click targets out of the FMZ view (and vice versa).
        container.dataset.switching =
          activity === "fishing" ? "Drawing fishing zones…" : "Drawing hunting units…";
        container.setAttribute("aria-busy", "true");
      }
      if (!previous) set("overview", data.overview);
      set("cities", places(data.authorities));
      set(
        "access",
        collection(
          data.access.sites.map((s) => dot(s.point, { key: "access:" + s.id, name: s.name || s.kind })),
        ),
      );
      set(
        "waters",
        collection(
          data.locations.waters.flatMap((w) => (w.point ? [dot(w.point, { id: w.id, name: w.name })] : [])),
        ),
      );
      set(
        "parks",
        collection(
          data.authorities.flatMap((a) =>
            a.point && ["park", "municipal-park", "reserve", "federal"].includes(a.kind)
              ? [dot(a.point, { id: a.id, name: a.name })]
              : [],
          ),
        ),
      );
      set("local", collection(data.boundaries.filter((f) => !["wmu", "fmz"].includes(f.properties.kind))));
    }
    if (changed || activity !== previous?.activity) {
      if (activity === "fishing" || previous?.activity === "fishing") {
        map.setLayoutProperty(
          "zone-label",
          "icon-text-fit-padding",
          activity === "fishing" ? [4, 5, 4, 5] : [6, 8, 6, 8],
        );
        map.setLayoutProperty("zone-label", "icon-padding", activity === "fishing" ? 1 : 2);
      }
      set("zones", collection(data.boundaries.filter((f) => f.properties.kind === zoneKind(activity))));
    }
    if (
      activity !== previous?.activity ||
      scene.showWaters !== previous?.showWaters ||
      scene.showAccess !== previous?.showAccess ||
      scene.showParks !== previous?.showParks
    ) {
      for (const [prefix, show] of [
        ["water", activity === "fishing" && scene.showWaters],
        ["access", activity === "fishing" && scene.showAccess],
        ["park", scene.showParks],
      ] as const)
        for (const part of ["point", "label"])
          map.setLayoutProperty(prefix + "-" + part, "visibility", show ? "visible" : "none");
    }
    set("pin", collection(point ? [dot(point, {})] : []));
    const labels = collection(
      scene.labels.map((l) => {
        const chosen = l.zones.includes(zone);
        const key = l.zones[0];
        return dot(l.point, {
          name: l.text,
          key: l.key,
          chosen,
          priority: chosen ? 0 : 100 - l.zones.length,
          kind: activity === "fishing" ? "zone" : "district",
          marker: "index-" + (chosen ? "chosen" : (status[key] ?? "zone")),
        });
      }),
    );
    const polygons = scene.labels[0]?.polygon;
    set("index", polygons ? collection([]) : labels);
    set("centres", polygons ? labels : collection([]));
    const palette = Object.entries(status).flatMap(([code, state]) => [code, colours[state]]);
    map.setPaintProperty(
      "zones",
      "fill-color",
      palette.length ? ["match", ["get", "code"], ...palette, "#08766a"] : "#08766a",
    );
    const selected = ["==", ["get", "code"], zone];
    map.setPaintProperty("zones", "fill-opacity", [
      "interpolate",
      ["linear"],
      ["zoom"],
      6,
      ["case", selected, 0.38, palette.length ? 0.26 : 0.085],
      9,
      ["case", selected, 0.09, palette.length ? 0.14 : 0.028],
    ]);
    map.setFilter("selected", ["==", ["get", "code"], zone]);
    syncPacks(scene.packs);
    previous = scene;
  }
  function position() {
    if (!ready) return;
    // A guide or download choice can open and frame the tab in the same
    // task, before ResizeObserver has seen its new dimensions.
    if ((frame || target) && container.clientWidth && container.clientHeight) map.resize();
    if (frame)
      map.fitBounds(frame, {
        padding: padding(container.clientWidth < 540 ? 16 : 65),
        animate: false,
        maxZoom: 13,
      });
    else if (target) map.jumpTo({ center: target, zoom: Math.max(9.15, map.getZoom()) });
    frame = undefined;
    target = undefined;
  }
  map.on("load", () => {
    ready = true;
    badges(map);
    paint();
    position();
    container.dataset.loaded = "true";
  });
  map.on("moveend", () => {
    if (ready && scene) syncPacks(scene.packs);
  });
  map.on("render", () => {
    if (
      container.dataset.switching &&
      ["zones", "centres", "index", "waters", "sanctuaries", "access"].every((id) => map.isSourceLoaded(id))
    ) {
      delete container.dataset.switching;
      container.removeAttribute("aria-busy");
    }
  });
  map.on("click", (e) => {
    if (container.dataset.switching) return;
    const hit = map.queryRenderedFeatures(e.point, {
      layers: [
        "zone-label",
        "zone-number",
        "index-group",
        "district-reference",
        "sanctuary-point",
        "water-point",
        "water-label",
        "park-point",
        "park-label",
        "access-point",
        "access-label",
        "city-1",
        "city-2",
        "city-3",
      ],
    })[0];
    if (hit?.layer.id === "index-group") {
      map.jumpTo({ center: hit.geometry.coordinates, zoom: map.getZoom() + 1.6 });
      return;
    }
    const key = hit?.properties.id
      ? (hit.layer.id.startsWith("water-") ? "water:" : "area:") + hit.properties.id
      : undefined;
    select([e.lngLat.lng, e.lngLat.lat], hit?.properties.key || key);
  });
  map.on("error", (e) => {
    if (e.error?.name !== "AbortError")
      notice(
        ready
          ? "A map layer could not be drawn. Check the downloaded area."
          : "Map unavailable. Use the search or zone list.",
      );
  });
  return {
    update(value) {
      scene = value;
      paint();
    },
    frame(bounds) {
      frame = bounds;
      target = undefined;
      position();
    },
    focus(p) {
      target = p;
      frame = undefined;
      position();
    },
    zoom(delta) {
      if (ready) map.zoomTo(map.getZoom() + delta, { duration: 0 });
    },
    destroy() {
      resize.disconnect();
      clearTimeout(resizeTimer);
      map.remove();
      delete container.dataset.loaded;
      delete container.dataset.switching;
      container.removeAttribute("aria-busy");
      container.classList.remove("od-gl");
      archives.clear();
    },
  };
}
