import type { Pack } from "./packs";
import type { Authority, Point } from "./model";
import type { Collection } from "./geo";

export type Layer = Record<string, unknown> & { id: string; type: string };
export const collection = (features: unknown[] = []): Collection => ({ type: "FeatureCollection", features });
export const dot = (coordinates: Point, properties: Record<string, unknown>) => ({
  type: "Feature",
  properties,
  geometry: { type: "Point", coordinates },
});
export const geography = (data: Collection) => ({ type: "geojson", data, tolerance: 0.25 });
const kind = (value: string) => ["==", ["get", "kind"], value];
const label = (size: number, extra = {}) => ({
  "text-field": ["get", "name"],
  "text-font": ["Inter"],
  "text-size": size,
  "text-padding": 4,
  ...extra,
});
const typePaint = (color = "#263930") => ({
  "text-color": color,
  "text-halo-color": "#fffef9",
  "text-halo-width": 1.7,
});
const major = [
  "Toronto",
  "Ottawa",
  "Kenora",
  "Thunder Bay",
  "Greater Sudbury",
  "Moosonee",
  "Timmins",
  "Windsor",
  "Sault Ste. Marie",
  "Red Lake",
  "Wawa",
  "Kingston",
  "Hearst",
];
const medium = [
  "Cochrane",
  "Dryden",
  "Fort Frances",
  "Marathon",
  "North Bay",
  "Sioux Lookout",
  "London",
  "Barrie",
  "Peterborough",
  "Kitchener",
  "Owen Sound",
  "Parry Sound",
  "Kapuskasing",
  "Hamilton",
  "Kirkland Lake",
  "Elliot Lake",
];
export function places(areas: Authority[]) {
  return collection(
    areas.flatMap((a) => {
      if (!a.point || a.kind !== "municipality") return [];
      const name = a.name.split(",")[0];
      const rank = major.includes(name) ? 1 : medium.includes(name) ? 2 : 3;
      return [dot(a.point, { id: a.id, name, rank })];
    }),
  );
}
export const overviewLayers: Layer[] = [
  { id: "ocean", type: "background", paint: { "background-color": "#c4dfea" } },
  { id: "land", type: "fill", source: "overview", filter: kind("land"), paint: { "fill-color": "#efefea" } },
  { id: "province", type: "fill", source: "overview", filter: kind("ontario"), paint: { "fill-color": "#e0ecdd" } },
  {
    id: "rivers",
    type: "line",
    source: "overview",
    filter: kind("river"),
    paint: { "line-color": "#95c4dc", "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.65, 9, 2] },
  },
  {
    id: "lakes",
    type: "fill",
    source: "overview",
    filter: kind("lake"),
    paint: {
      "fill-color": ["interpolate", ["linear"], ["zoom"], 5, "#beddeb", 9, "#9dd3eb"],
      "fill-outline-color": "#87bad1",
    },
  },
  {
    id: "coast",
    type: "line",
    source: "overview",
    filter: kind("lake"),
    minzoom: 6,
    paint: { "line-color": "#5896b4", "line-width": 1.1 },
  },
  {
    id: "outline",
    type: "line",
    source: "overview",
    filter: kind("ontario"),
    paint: { "line-color": "#527763", "line-width": 1.4 },
  },
  {
    id: "algonquin-shore",
    type: "fill",
    source: "detail",
    minzoom: 7.15,
    filter: kind("lake"),
    paint: { "fill-color": "#a7d7eb", "fill-outline-color": "#6ca9c8" },
  },
  {
    id: "algonquin-stream",
    type: "line",
    source: "detail",
    minzoom: 7.6,
    filter: kind("river"),
    paint: { "line-color": "#609ec0", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.65, 12, 1.6] },
  },
  {
    id: "algonquin-trail",
    type: "line",
    source: "detail",
    minzoom: 8.2,
    filter: kind("trail"),
    paint: { "line-color": "#a55b26", "line-width": 1.8, "line-dasharray": [3, 1.5] },
  },
  {
    id: "algonquin-portage",
    type: "line",
    source: "detail",
    minzoom: 9.5,
    filter: kind("portage"),
    paint: { "line-color": "#723a74", "line-width": 1.9, "line-dasharray": [1.4, 1.2] },
  },
  {
    id: "algonquin-lake-name",
    type: "symbol",
    source: "detail",
    minzoom: 9.45,
    filter: ["all", kind("lake"), ["!=", ["get", "name"], ""]],
    layout: label(11),
    paint: typePaint("#184e6d"),
  },
  {
    id: "algonquin-feature-name",
    type: "symbol",
    source: "detail",
    minzoom: 11,
    filter: ["all", ["!", kind("lake")], ["!=", ["get", "name"], ""]],
    layout: label(11, { "symbol-placement": "line" }),
    paint: typePaint("#5b4235"),
  },
];

export const referenceLayers: Layer[] = [
  { id: "zones", type: "fill", source: "zones", paint: { "fill-color": "#08766a", "fill-opacity": 0.1 } },
  { id: "zones-line", type: "line", source: "zones", paint: { "line-color": "#264842", "line-width": 1.1 } },
  {
    id: "selected",
    type: "line",
    source: "zones",
    filter: ["==", ["get", "code"], ""],
    paint: { "line-width": 3, "line-color": "#061f1c" },
  },
  {
    id: "local-line",
    type: "line",
    source: "local",
    minzoom: 6,
    paint: { "line-color": "#536545", "line-opacity": 0.75, "line-width": 1, "line-dasharray": [3, 3] },
  },
  ...[1, 2, 3].flatMap((rank): Layer[] => {
    const minzoom = [0, 0, 5.6, 7.6][rank];
    const filter = ["==", ["get", "rank"], rank];
    return [
      {
        id: "city-point-" + rank,
        source: "cities",
        type: "circle",
        minzoom,
        filter,
        paint: {
          "circle-color": "#43584d",
          "circle-radius": rank === 1 ? 3 : 2,
          "circle-stroke-width": 1,
          "circle-stroke-color": "#fff",
        },
      },
      {
        id: "city-" + rank,
        source: "cities",
        type: "symbol",
        minzoom,
        filter,
        layout: label(rank === 1 ? 12 : 11, {
          "text-variable-anchor": ["top", "bottom", "left", "right"],
          "text-radial-offset": 0.48,
        }),
        paint: typePaint(),
      },
    ];
  }),
  {
    id: "water-point",
    type: "circle",
    source: "waters",
    minzoom: 7,
    paint: {
      "circle-color": "#17608c",
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 7, 1.25, 8.7, 1.9, 10, 4],
      "circle-stroke-width": 0.7,
      "circle-stroke-color": "#fff",
      "circle-opacity": ["interpolate", ["linear"], ["zoom"], 7, 0.46, 8.7, 0.68, 10, 0.9],
    },
  },
  {
    id: "water-label",
    type: "symbol",
    source: "waters",
    minzoom: 9.25,
    layout: label(11, {
      "text-variable-anchor": ["top", "bottom"],
      "text-radial-offset": 0.65,
    }),
    paint: typePaint("#174d76"),
  },
  {
    id: "park-point",
    type: "circle",
    source: "parks",
    minzoom: 5.5,
    paint: {
      "circle-radius": 3.5,
      "circle-color": "#27713a",
      "circle-stroke-width": 1,
      "circle-stroke-color": "#fff",
    },
  },
  {
    id: "access-point",
    type: "circle",
    source: "access",
    minzoom: 8,
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 3, 12, 5],
      "circle-color": "#a74713",
      "circle-stroke-width": 1.4,
      "circle-stroke-color": "#fff",
    },
  },
  {
    id: "access-label",
    type: "symbol",
    source: "access",
    minzoom: 10,
    layout: label(11, {
      "text-variable-anchor": ["top", "bottom"],
      "text-radial-offset": 0.8,
    }),
    paint: typePaint("#84340b"),
  },
  {
    id: "sanctuary-point",
    type: "circle",
    source: "sanctuaries",
    minzoom: 7,
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 7, 4, 12, 6],
      "circle-color": "#713286",
      "circle-stroke-width": 1.6,
      "circle-stroke-color": "#fff",
    },
  },
  {
    id: "park-label",
    type: "symbol",
    source: "parks",
    minzoom: 7,
    layout: label(11, { "text-variable-anchor": ["top", "bottom"], "text-radial-offset": 0.65 }),
    paint: typePaint("#1b5036"),
  },
  {
    id: "lake-names",
    type: "symbol",
    source: "lake-names",
    maxzoom: 8,
    layout: label(12),
    paint: { "text-color": "#406a83", "text-halo-color": "#d2e8ef", "text-halo-width": 1.3 },
  },
  {
    id: "region-names",
    type: "symbol",
    source: "region-names",
    maxzoom: 6,
    layout: label(17),
    paint: { "text-color": "#537563" },
  },
  {
    id: "district-reference",
    type: "symbol",
    source: "index",
    filter: kind("district"),
    layout: label(13, { "symbol-sort-key": ["get", "priority"], "text-padding": 6 }),
    paint: { ...typePaint("#00433b"), "text-halo-width": 2.4 },
  },
  {
    id: "zone-number",
    type: "symbol",
    source: "index",
    filter: kind("zone"),
    layout: label(13, {
      "icon-image": ["get", "marker"],
      "icon-padding": 1,
      "text-padding": 6,
      "icon-allow-overlap": true,
      "text-allow-overlap": true,
    }),
    paint: { "text-color": "#fff" },
  },
  {
    id: "index-group",
    type: "symbol",
    source: "index",
    filter: ["has", "point_count"],
    layout: label(12, {
      "text-field": ["concat", "+", ["to-string", ["get", "point_count"]]],
      "icon-image": "index-group",
      "icon-padding": 2,
      "icon-allow-overlap": true,
      "text-allow-overlap": true,
    }),
    paint: { "text-color": "#fff" },
  },
  {
    id: "zone-label",
    type: "symbol",
    source: "centres",
    layout: label(12, {
      "symbol-sort-key": ["get", "priority"],
      "icon-image": ["get", "marker"],
      "icon-text-fit": "both",
      "icon-text-fit-padding": [6, 8, 6, 8],
      "text-padding": 3,
      "icon-padding": 2,
    }),
    paint: { "text-color": "#fff" },
  },
  {
    id: "pin-outer",
    type: "circle",
    source: "pin",
    paint: {
      "circle-color": "#ffffff",
      "circle-radius": 10,
      "circle-stroke-color": "#101717",
      "circle-stroke-width": 2,
    },
  },
  { id: "pin-inner", type: "circle", source: "pin", paint: { "circle-color": "#007568", "circle-radius": 6 } },
];

export function placeLabels() {
  const lakes: [Point, string][] = [
    [[-87.3, 47.8], "Lake Superior"],
    [[-82.43, 44.75], "Lake Huron"],
    [[-78.05, 43.69], "Lake Ontario"],
    [[-81.1, 42.18], "Lake Erie"],
    [[-80.4, 53.27], "James Bay"],
    [[-87.4, 56.2], "Hudson Bay"],
  ];
  return {
    "lake-names": geography(collection(lakes.map(([point, name]) => dot(point, { name })))),
    "region-names": geography(collection([dot([-86.9, 51.64], { name: "ONTARIO" })])),
  };
}

// Protomaps v4 and OpenMapTiles use different names for the same cartographic layers.
export function packLayers(p: Pack): Layer[] {
  const source = "map-" + p.sha256;
  function layer(id: string, type: string, sub: string, paint: Record<string, unknown>, extra = {}): Layer {
    return { id: source + "-" + id, source, "source-layer": sub, type, paint, ...extra };
  }
  if (p.kind === "contours")
    return [
      layer("lines", "line", "contour", { "line-color": "#885e39", "line-width": 0.8, "line-opacity": 0.62 }),
      layer("elevation", "symbol", "contour", typePaint("#754c22"), {
        minzoom: 11,
        layout: label(11, {
          "symbol-placement": "line",
          "text-field": ["concat", ["to-string", ["get", "ele"]], " m"],
        }),
      }),
    ];
  const proto = p.schema === "protomaps";
  const road = proto ? "roads" : "transportation";
  const klass = ["get", proto ? "kind" : "class"];
  const motor = proto
    ? ["highway", "major_road", "minor_road"]
    : [
        "motorway",
        "trunk",
        "primary",
        "secondary",
        "tertiary",
        "minor",
        "service",
        "residential",
        "unclassified",
        "living_street",
      ];
  const path = [
    "any",
    ["in", klass, ["literal", ["path", "trail", "footway", "cycleway", "bridleway", "track"]]],
    ["in", ["get", "kind_detail"], ["literal", ["path", "track", "bridleway", "cycleway", "footway"]]],
  ];
  const width = ["interpolate", ["linear"], ["zoom"], 7, 0.7, 12, 2.8, 16, 7];
  const street = ["all", ["in", klass, ["literal", motor]], ["!", path]];
  const name = ["coalesce", ["get", "name:en"], ["get", "name_en"], ["get", "name"]];
  return [
    ...(proto ? [layer("earth", "fill", "earth", { "fill-color": "#f4f3e8" })] : []),
    layer(
      "forest",
      "fill",
      proto ? "landuse" : "landcover",
      { "fill-color": "#d4e5c7", "fill-opacity": 0.9 },
      {
        filter: ["in", klass, ["literal", ["forest", "park", "wood", "grass", "nature_reserve", "national_park"]]],
      },
    ),
    layer("shore", "line", "water", { "line-color": "#72abc3", "line-width": 1.7 }),
    layer("water", "fill", "water", { "fill-color": "#b8dcee" }),
    layer(
      "streams",
      "line",
      proto ? "water" : "waterway",
      { "line-color": "#72b3d1", "line-width": 1.5 },
      { filter: ["==", ["geometry-type"], "LineString"] },
    ),
    layer("casing", "line", road, { "line-color": "#b8b4a8", "line-width": width }, { filter: street }),
    layer(
      "road",
      "line",
      road,
      { "line-color": "#fffefa", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.5, 12, 1.5, 16, 5] },
      { filter: street },
    ),
    layer(
      "trail",
      "line",
      road,
      { "line-color": "#8c542b", "line-width": 1.6, "line-dasharray": [2.5, 1.5] },
      { filter: path },
    ),
    layer("names", "symbol", proto ? "places" : "place", typePaint(), {
      layout: label(12, { "text-field": name }),
    }),
    layer("streets", "symbol", proto ? "roads" : "transportation_name", typePaint("#5b5952"), {
      filter: ["any", street, path],
      minzoom: 12,
      layout: label(11, { "text-field": name, "symbol-placement": "line" }),
    }),
    layer("hydro", "symbol", proto ? "water" : "water_name", typePaint("#1b537b"), {
      layout: label(11, { "text-field": name }),
    }),
  ];
}
