import type { Authority, Bounds, Point, Status } from "./model";
import type { Activity } from "./library";

export type Kind =
  | "fmz"
  | "wmu"
  | "park"
  | "reserve"
  | "municipality"
  | "upper"
  | "federal"
  | "municipal-park"
  | "authority"
  | "preserve"
  | "ca-site"
  | "federal-site";
export const layerNames: Record<Kind, string> = {
  fmz: "Fisheries management zones",
  wmu: "Wildlife management units",
  park: "Provincial parks",
  reserve: "Conservation reserves",
  municipality: "Local municipalities",
  upper: "Upper-tier municipalities",
  federal: "Federal protected areas",
  "municipal-park": "Municipal park sites · partial",
  authority: "Conservation authority watersheds",
  preserve: "Crown game preserves",
  "ca-site": "Conservation authority lands · partial",
  "federal-site": "Federal sites · partial",
};
export interface Boundary {
  type: "Feature";
  bbox: Bounds;
  properties: {
    kind: Kind;
    name: string;
    code: string;
    key: string;
    authority?: string;
    accuracy?: string;
    marginMetres?: number;
    label?: Point;
  };
  geometry: { type: "MultiPolygon"; coordinates: Point[][][] };
}
export interface Collection<T = unknown> {
  type: "FeatureCollection";
  features: T[];
}
export interface Atlas {
  schema: 1;
  layers: {
    file: string;
    kind: Kind;
    features: number;
    sha256: string;
    via?: string;
    marginMetres?: number;
    url?: string;
    credit?: string;
  }[];
}
export const zoneKind = (activity: Activity): Kind => (activity === "fishing" ? "fmz" : "wmu");
export const within = ([x, y]: Point, [w, s, e, n]: Bounds) => x >= w && x <= e && y >= s && y <= n;
export const ontarioExtent: Bounds = [-95.3, 41.6, -74.25, 56.95];
export function coordinate(input: string): Point | undefined {
  const pair = input.trim().match(/^([+-]?\d{1,2}(?:\.\d+)?)\s*(?:,|\s)\s*([+-]?\d{1,3}(?:\.\d+)?)$/);
  if (!pair) return;
  const p: Point = [Number(pair[2]), Number(pair[1])];
  return within(p, ontarioExtent) ? p : undefined;
}

export function distance(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const x = (a[0] - b[0]) * Math.cos(((a[1] + b[1]) * rad) / 2);
  return Math.hypot(x, a[1] - b[1]) * 111195;
}

// Boundary proximity is evaluated separately from inclusion, including the shoreline of holes.
function ring(point: Point, path: Point[], tolerance: number) {
  const [x, y] = point;
  const scale = Math.cos((y * Math.PI) / 180);
  let inside = false;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1],
      [bx, by] = path[i];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    const dx = (bx - ax) * scale,
      dy = by - ay,
      px = (x - ax) * scale,
      py = y - ay;
    const t = Math.min(1, Math.max(0, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
    if ((px - dx * t) ** 2 + (py - dy * t) ** 2 <= (tolerance / 111195) ** 2) return "edge";
  }
  return inside ? "inside" : "outside";
}

export interface Footprint {
  bbox: Bounds;
  geometry: Pick<Boundary["geometry"], "coordinates">;
  properties: Pick<Boundary["properties"], "marginMetres">;
}

export function membership(p: Point, feature: Footprint, accuracy = 30) {
  const [w, s, e, n] = feature.bbox,
    tolerance = Math.max(30, accuracy) + (feature.properties.marginMetres ?? 0);
  const pad = tolerance / 55000;
  if (!within(p, [w - pad, s - pad, e + pad, n + pad])) return "outside";
  let present = false;
  for (const polygon of feature.geometry.coordinates) {
    const outer = ring(p, polygon[0], tolerance);
    if (outer === "edge") return "edge";
    if (outer === "outside") continue;
    let hole = false;
    for (let i = 1; i < polygon.length; i++) {
      const state = ring(p, polygon[i], tolerance);
      if (state === "edge") return "edge";
      if (state === "inside") hole = true;
    }
    present ||= !hole;
  }
  return present ? "inside" : "outside";
}

export function locate(
  point: Point,
  activity: Activity,
  layers: Boundary[],
  areas: Map<string, Authority>,
  accuracy = 30,
) {
  const kind = zoneKind(activity);
  const zones = new Set<string>(),
    local = new Map<string, Authority>(),
    missing = new Set<string>();
  let near = false;
  for (const feature of layers) {
    const p = feature.properties;
    if (p.kind !== kind && (p.kind === "fmz" || p.kind === "wmu")) continue;
    const member = membership(point, feature, accuracy);
    if (member === "outside") continue;
    if (member === "edge") near = true;
    if (p.kind === kind) zones.add(p.code);
    else if (p.authority && areas.has(p.authority)) {
      const a = areas.get(p.authority)!;
      local.set(a.id, a);
      if (a.parent && areas.has(a.parent)) local.set(a.parent, areas.get(a.parent)!);
    } else missing.add(p.name);
  }
  return {
    zones: [...zones],
    areas: [...local.values()],
    missing: [...missing],
    near,
    uncertain: near || zones.size !== 1 || missing.size > 0,
  };
}

export function zoneBounds(layers: Boundary[], activity: Activity, zone: string): Bounds | undefined {
  const features = layers.filter((f) => f.properties.kind === zoneKind(activity) && f.properties.code === zone);
  if (!features.length) return;
  return [
    Math.min(...features.map((f) => f.bbox[0])),
    Math.min(...features.map((f) => f.bbox[1])),
    Math.max(...features.map((f) => f.bbox[2])),
    Math.max(...features.map((f) => f.bbox[3])),
  ];
}
// Date-only comparisons are map colours, never legal season statuses.
export type MapTone = Status | "listed" | "other";
export const colours: Record<MapTone, string> = {
  listed: "#5034a5",
  other: "#616f81",
  open: "#007465",
  closed: "#b9442d",
  release: "#2566ae",
  restricted: "#9f6200",
  local: "#775790",
  check: "#765098",
  none: "#69757c",
};
