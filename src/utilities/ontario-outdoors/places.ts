import {
  coordinate,
  distance,
  locate,
  membership,
  zoneKind,
  type Boundary,
  type Collection,
  type Footprint,
} from "./geo";
import type { Activity } from "./library";
import {
  fmz5VisitorDefaults,
  kindName,
  matches,
  normal,
  zoneName,
  type Authority,
  type Point,
  type AccessSite,
  type Bounds,
} from "./model";
import { Rulebook } from "./rules";
import references from "./zone-references.json";

export const fishingIndex: Record<string, { anchor: string; label: string; source: string }> = references;
// Interior label anchors spaced for the provincial view. They have no
// role in boundary tests, water matching or geolocation.
const fmzLabels: Record<string, Point> = {
  7: [-85.934, 49.1281],
  9: [-86.1811, 47.8049],
  11: [-79.5823, 46.7807],
  12: [-74.4313, 45.5584],
  13: [-82.0792, 44.0127],
  14: [-81.0299, 45.4059],
  15: [-78.7623, 45.4063],
  16: [-82.3583, 42.2734],
  17: [-78.9742, 44.0026],
  18: [-76.5615, 45.1658],
  19: [-80.1137, 42.5346],
  20: [-76.7886, 43.7792],
};
export interface IndexLabel {
  key: string;
  point: Point;
  text: string;
  zones: string[];
  polygon?: boolean;
}

export interface Place {
  key: string;
  type: "water" | "area" | "zone" | "reach" | "point" | "species" | "district" | "access";
  id: string;
  label: string;
  hint: string;
  activity?: Activity;
  point?: Point;
  zones?: string[];
  links?: string[];
  area?: Authority;
  access?: AccessSite;
  /** Editorial references for an entire named feature. Never a polygon hit. */
  references?: string[];
  accuracy?: number;
  /** Transient route back to a map pin or access site, never part of a saved water. */
  origin?: Place;
  /** An explicit choice of a legal section, never a proximity inference. */
  confirmed?: boolean;
}
const byName = (a: string, b: string) => a.localeCompare(b, "en-CA", { numeric: true });
const distinct = (items: string[]) => [...new Set(items)].sort(byName);
export const position = ([x, y]: Point) => y.toFixed(5) + ", " + x.toFixed(5);
const kind: Record<Authority["kind"], string> = {
  municipality: "Municipality",
  upper: "Upper tier",
  park: "Provincial park",
  "municipal-park": "Municipal park",
  reserve: "Conservation reserve",
  federal: "Federal area",
  authority: "Conservation authority",
  other: "Provincial authority",
  preserve: "Crown game preserve",
};
export function pointPlace(point: Point, accuracy?: number): Place {
  return {
    key: "pin",
    type: "point",
    id: "",
    point,
    label: position(point),
    accuracy,
    hint: accuracy ? "Device location within about " + Math.ceil(accuracy) + " m" : "Map coordinates",
  };
}

// Water and exception identifiers from the provincial workbook. A river can
// span several jurisdictions, so these contacts are shown as leads only.
const linkedSites: Record<string, string[]> = {
  "17-7167-48696": ["on-port-hope-municipality-of"],
  "17-6039-48058": ["on-oakville-town-of"],
  "17-6079-48096": ["on-oakville-town-of"],
  "17-6715-48930": ["on-scugog-township-of"],
  "18-3201-48909": ["on-belleville-city-of", "on-quinte-west-city-of"],
  // This group includes waterways crossing the park boundary. Offer the
  // authority for reference only. Do not infer that every reach lies inside.
  w125209389: ["park-algonquin"],
  s107035352: ["on-port-hope-municipality-of"],
  s320590523: ["on-port-hope-municipality-of"],
  w125208687: ["on-port-hope-municipality-of"],
  w320591818: ["on-port-hope-municipality-of"],
};

// Match whole official names only. A geographic township in a regulation
// need not correspond to today's municipality with the same short name.
function referencesIn(book: Rulebook) {
  const names = new Map<string, string>();
  for (const a of book.data.authorities) {
    if (!["municipality", "upper", "park", "reserve", "federal"].includes(a.kind)) continue;
    const name = normal(a.name.replace(/^(.+), ([^,]+ of)$/, "$2 $1"));
    if (name.split(" ").length >= 2) names.set(name, a.id);
    if (a.id === "park-algonquin") names.set("algonquin park", a.id);
  }
  const pattern = new RegExp(
    "\\b(?:" + [...names.keys()].sort((a, b) => b.length - a.length).join("|") + ")\\b",
    "g",
  );
  return (text: string) =>
    names.size ? Array.from(normal(text).matchAll(pattern), (m) => names.get(m[0])!) : [];
}
// A basemap name is a search hint. A mapped shoreline is never a legal reach.
type LakeFeature = {
  properties: { kind: string; name?: string };
  geometry: { type: "Polygon"; coordinates: Point[][] } | { type: "MultiPolygon"; coordinates: Point[][][] };
};
function lakeIndex(overview: Collection | undefined, waters: Map<string, Place[]>) {
  const indexed: { shape: Footprint; matches: Place[] }[] = [];
  for (const feature of (overview?.features ?? []) as LakeFeature[]) {
    const { properties, geometry } = feature;
    if (properties.kind !== "lake" || !properties.name) continue;
    const candidates = waters.get(normal(properties.name));
    if (!candidates?.length || !["Polygon", "MultiPolygon"].includes(geometry.type)) continue;
    const coordinates = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    const bbox: Bounds = [180, 90, -180, -90];
    for (const polygon of coordinates)
      for (const [x, y] of polygon[0]) {
        bbox[0] = Math.min(bbox[0], x);
        bbox[1] = Math.min(bbox[1], y);
        bbox[2] = Math.max(bbox[2], x);
        bbox[3] = Math.max(bbox[3], y);
      }
    const shape = { bbox, geometry: { coordinates }, properties: { marginMetres: 0 } };
    const matches = candidates.filter((p) => p.point && membership(p.point, shape, 500) !== "outside");
    if (matches.length) indexed.push({ shape, matches });
  }
  return indexed;
}

export class Places {
  readonly all = new Map<string, Place>();
  readonly labels: Record<Activity, IndexLabel[]> = { fishing: [], hunting: [], trapping: [] };
  readonly zoneLabels: Record<Activity, IndexLabel[]> = { fishing: [], hunting: [], trapping: [] };
  private sanctuaries = new Map<string, Place[]>();
  private reaches = new Map<string, Place[]>();
  private index: { place: Place; label: string; text: string }[] = [];
  private lakes: ReturnType<typeof lakeIndex>;
  private watersWithRules: Place[] = [];
  private closurePoints: { point: Point; place: Place }[] = [];
  constructor(
    readonly book: Rulebook,
    readonly layers: Boundary[],
    overview?: Collection,
  ) {
    for (const {
      properties: { kind, code, label },
    } of layers) {
      if (!label || (kind !== "wmu" && kind !== "fmz")) continue;
      const activity = kind === "fmz" ? "fishing" : "hunting";
      this.zoneLabels[activity].push({
        key: kind + ":" + code,
        point: activity === "fishing" ? (fmzLabels[code] ?? label) : label,
        text: zoneName(activity, code).slice(4),
        zones: [code],
        polygon: true,
      });
    }
    const add = (place: Place, extra = "") => {
      this.all.set(place.key, place);
      const label = normal(place.label);
      this.index.push({ place, label, text: label + " " + normal(extra) });
    };
    // Trapping and hunting share WMU boundaries and saved unit ids.
    this.zoneLabels.trapping = this.zoneLabels.hunting;
    this.labels.trapping = this.labels.hunting;
    for (const activity of ["fishing", "hunting", "trapping"] as const) {
      for (const code of activity === "trapping" ? [] : book.units[activity]) {
        const label = zoneName(activity, code);
        const areas =
          activity === "hunting" ? (book.data.hunting.districts[code] ?? []) : [fishingIndex[code].label];
        add(
          {
            key: zoneKind(activity) + ":" + code,
            type: "zone",
            id: code,
            label,
            activity,
            zones: [code],
            hint: activity === "hunting" ? "Wildlife unit · " + areas.join(" / ") : areas[0],
          },
          code +
            " " +
            label.replace(" ", "") +
            " " +
            zoneKind(activity) +
            code +
            " zone " +
            code +
            " " +
            areas.join(" "),
        );
        if (activity === "fishing") {
          const anchor = fishingIndex[code].anchor;
          const point = book.waters.get(anchor)?.point ?? book.authorities.get(anchor)?.point;
          if (point) this.labels.fishing.push({ key: "fmz:" + code, point, text: code, zones: [code] });
        }
      }
      for (const [id, label] of book.species[activity])
        add({
          type: "species",
          id,
          label,
          key: id,
          activity,
          hint:
            activity === "trapping"
              ? "Trapping · Compare wildlife units"
              : activity === "hunting"
                ? "Hunting · Compare wildlife units"
                : "Fishing · Compare zones",
        });
    }
    // Schedule 1 lists counties or districts intersecting each WMU. A name key is
    // a directory reference only. Never pass its display anchor into locate().
    const districtList = new Set(Object.values(book.data.hunting.districts).flat());
    for (const district of districtList) {
      const zones = book.units.hunting.filter((code) => book.data.hunting.districts[code].includes(district));
      const key = "district:" + district;
      const members = book.data.authorities.filter(
        (a) => a.kind === "municipality" && a.area === district && a.point,
      );
      const centre: Point = [0, 0];
      for (const m of members) for (const i of [0, 1]) centre[i] += m.point![i] / members.length;
      if (members.length) this.labels.hunting.push({ key, point: centre, text: district, zones });
      add({
        key,
        type: "district",
        activity: "hunting",
        id: district,
        label: district,
        zones,
        hint: "Area index · " + zones.length + " wildlife units",
      });
    }
    const footprints = new Map<string, Boundary[]>();
    for (const layer of layers) {
      const { authority, kind: layerKind, key, label, name } = layer.properties;
      if (!authority || !label) continue;
      const area = book.authorities.get(authority);
      if (!area) continue;
      if (layerKind === "ca-site" || layerKind === "federal-site" || layerKind === "municipal-park") {
        if (normal(name) !== normal(area.name) && name !== "Unnamed municipal park")
          add(
            {
              key: layerKind + ":" + key,
              type: "area",
              id: area.id,
              label: name,
              area,
              point: label,
              hint: area.name + " · " + position(label),
            },
            area.name,
          );
      } else {
        const shapes = footprints.get(area.id) ?? [];
        shapes.push(layer);
        footprints.set(area.id, shapes);
      }
    }
    for (const area of book.data.authorities) {
      const shapes = footprints.get(area.id) ?? [];
      // Offices and municipal centroids can be outside the actual jurisdiction.
      const point =
        !shapes.length || (area.point && shapes.some((f) => membership(area.point!, f) !== "outside"))
          ? area.point
          : shapes[0].properties.label;
      add(
        {
          key: "area:" + area.id,
          type: "area",
          id: area.id,
          label: area.name,
          area,
          point,
          hint: [kind[area.kind], area.area].filter(Boolean).join(" · "),
        },
        area.rules.map((r) => r.applies).join(" "),
      );
    }
    for (const site of book.data.access.sites) {
      add(
        {
          key: "access:" + site.id,
          type: "access",
          id: site.id,
          activity: "fishing",
          point: site.point,
          access: site,
          label: site.name || site.kind,
          hint: site.kind + " · " + position(site.point),
        },
        site.kind + " fishing access",
      );
    }
    const scan = referencesIn(book);
    const related = new Map<string, string[]>();
    for (const [link, rules] of book.byLink) {
      const descriptions = distinct(rules.flatMap((r) => (r.area ? [r.area] : [])));
      related.set(link, distinct([...(linkedSites[link] ?? []), ...descriptions.flatMap(scan)]));
    }
    for (const [link, ids] of Object.entries(linkedSites)) {
      if (!related.has(link)) related.set(link, ids);
    }
    const byLakeName = new Map<string, Place[]>();
    for (const water of book.data.locations.waters) {
      const zones = distinct(water.links.flatMap((link) => (book.byLink.get(link) ?? []).map((r) => r.zone)));
      add(
        {
          key: "water:" + water.id,
          type: "water",
          id: water.id,
          label: water.name,
          point: water.point ?? undefined,
          references: distinct([
            ...(linkedSites[water.id] ?? []),
            ...water.links.flatMap((link) => related.get(link) ?? []),
          ]),
          activity: "fishing",
          links: water.links,
          zones,
          hint: [
            "Named water",
            zones.length ? "FMZ " + zones.join(", ") : "",
            water.point ? position(water.point) : water.id,
          ]
            .filter(Boolean)
            .join(" · "),
        },
        water.aliases.join(" ") + " " + water.id,
      );
      const place = this.all.get("water:" + water.id)!;
      if (!water.point) continue;
      if (zones.length) this.watersWithRules.push(place);
      for (const name of new Set([water.name, ...water.aliases].map(normal))) {
        const items = byLakeName.get(name) ?? [];
        items.push(place);
        byLakeName.set(name, items);
      }
    }
    this.lakes = lakeIndex(overview, byLakeName);
    for (const [link, rules] of book.byLink) {
      if (Object.values(fmz5VisitorDefaults).includes(link)) continue;
      const zones = distinct(rules.map((r) => r.zone));
      const label = distinct(rules.map((r) => r.area ?? "")).join(" / ");
      if (!label) continue;
      add({
        key: "reach:" + link,
        type: "reach",
        id: link,
        label,
        activity: "fishing",
        links: [link],
        zones,
        references: related.get(link),
        point: book.data.locations.sanctuaries[link]?.[0],
        hint: distinct(rules.map((r) => kindName[r.kind])).join(" · ") + " · FMZ " + zones.join(", "),
      });
      for (const id of related.get(link) ?? []) {
        const matches = this.reaches.get(id) ?? [];
        matches.push(this.all.get("reach:" + link)!);
        this.reaches.set(id, matches);
      }
      if (rules.some((r) => r.kind === "sanctuary")) {
        for (const point of book.data.locations.sanctuaries[link] ?? [])
          this.closurePoints.push({ point, place: this.all.get("reach:" + link)! });
        const name = normal(label.split(/,| \(| [-–—] /)[0]);
        const items = this.sanctuaries.get(name) ?? [];
        items.push(this.all.get("reach:" + link)!);
        this.sanctuaries.set(name, items);
      }
    }
  }
  private markers = new Map<number, { point: Point; key: string }[]>();
  sanctuaryMarkers(year: number) {
    let points = this.markers.get(year);
    if (!points) {
      points = this.closurePoints.flatMap(({ point, place }) =>
        this.book.byLink
          .get(place.id)
          ?.some(
            (rule) =>
              rule.kind === "sanctuary" &&
              rule.year === year &&
              rule.mode === "closed" &&
              (!rule.review || rule.resolved),
          )
          ? [{ point, key: place.key }]
          : [],
      );
      this.markers.set(year, points);
    }
    return points;
  }
  waterHints(place: Place) {
    const point = place.point;
    if (!point || (place.type !== "point" && place.type !== "access")) return [];
    const matches = new Map<string, { place: Place; metres: number; shoreline: boolean }>();
    const record = (p: Place, ref: Point, shoreline = false) => {
      const metres = distance(point, ref);
      if (!shoreline && metres > 15000) return;
      const prior = matches.get(p.key);
      if (!prior || (!prior.shoreline && prior.metres > metres))
        matches.set(p.key, { place: p, metres, shoreline });
    };
    for (const lake of this.lakes)
      if (membership(point, lake.shape, 250) !== "outside")
        for (const p of lake.matches) record(p, p.point!, true);
    for (const p of this.watersWithRules) record(p, p.point!);
    for (const { point: ref, place: p } of this.closurePoints) record(p, ref);
    const options = [...matches.values()].sort(
      (a, b) => Number(b.shoreline) - Number(a.shoreline) || a.metres - b.metres,
    );
    // A sanctuary point can be much closer than the official anchor of a long lake.
    const firstOfEach = [
      options.find((o) => o.place.type === "water"),
      options.find((o) => o.place.type === "reach"),
    ];
    return options
      .sort((a, b) => Number(firstOfEach.includes(b)) - Number(firstOfEach.includes(a)))
      .slice(0, 4);
  }
  mentionedReaches(area: Authority) {
    return this.reaches.get(area.id) ?? [];
  }
  similarSanctuaries(place: Place) {
    if (place.type !== "water") return [];
    return (this.sanctuaries.get(normal(place.label)) ?? []).filter(
      (candidate) =>
        !place.links?.includes(candidate.id) &&
        (!place.zones?.length || candidate.zones?.some((z) => place.zones?.includes(z))),
    );
  }
  referencedAreas(place: Place | undefined, known: Authority[]) {
    const seen = new Set(known.map((a) => a.id));
    return (place?.references ?? []).flatMap((id) => {
      const area = this.book.authorities.get(id);
      return area && !seen.has(id) ? [area] : [];
    });
  }
  // Some fish have only named-water records. Never turn one of those rows into
  // a general zone season or treat an all-species sanctuary as a species record.
  namedWatersOnly(species: string, zone = ""): Place[] {
    if (!species.startsWith("fishing:")) return [];
    const rows = zone ? this.book.zoneRules("fishing", zone) : this.book.data.fishing.rules;
    const links = new Set<string>();
    for (const row of rows) {
      if (row.kind === "other" || row.species === "All species" || !matches(row, species)) continue;
      if (!row.link) return [];
      links.add(row.link);
    }
    return [...links].flatMap((id) => this.all.get("reach:" + id) ?? []);
  }

  search(input: string, activity: Activity, limit = 25) {
    const point = coordinate(input);
    if (point) return [pointPlace(point)];
    const query = normal(input);
    if (!query) return [];
    const terms = query.split(" ");
    const found: { item: Place; score: number }[] = [];
    for (const { place, label, text } of this.index) {
      if (activity !== "trapping" && place.activity && place.activity !== activity) continue;
      if (!terms.every((term) => text.includes(term))) continue;
      const shared =
        activity === "trapping" &&
        (place.type === "district" || (place.type === "zone" && place.activity === "hunting"));
      const waterName =
        place.type === "water" &&
        label
          .replace(/^(?:lake|lac|river|rivière) /, "")
          .replace(/ (?:lake|lac|river|creek|pond|bay)$/, "") === query;
      const score =
        label === query || (normal(place.id) === query && place.type === "zone")
          ? 0
          : waterName
            ? 1
            : label.startsWith(query)
              ? 2
              : label.includes(query)
                ? 5
                : 7;
      found.push({
        item: place,
        score:
          score +
          (place.type === "reach" ? 2 : 0) +
          (!shared && place.activity && place.activity !== activity ? 1 : 0),
      });
    }
    return found
      .sort(
        (a, b) =>
          a.score - b.score ||
          a.item.label.length - b.item.label.length ||
          byName(a.item.label, b.item.label),
      )
      .slice(0, limit)
      .map((r) => r.item);
  }
  nearby(point: Point, activity: Activity, limit = 6, access = false) {
    const best: { item: Place; metres: number }[] = [];
    for (const item of this.all.values()) {
      if (!item.point || (item.activity && item.activity !== activity) || (item.type === "access") !== access)
        continue;
      const metres = distance(item.point, point);
      if (metres < 60000) best.push({ item, metres });
    }
    return best.sort((a, b) => a.metres - b.metres).slice(0, limit);
  }
  lookup(place: Place | undefined, activity: Activity) {
    const hit = place?.point
      ? locate(place.point, activity, this.layers, this.book.authorities, place.accuracy)
      : { zones: [], areas: [], missing: [], uncertain: false, near: false };
    const inventory =
      place &&
      (place.activity === activity ||
        (activity === "trapping" && place.activity === "hunting" && place.type !== "species"))
        ? (place.zones ?? [])
        : [];
    const zones = distinct([...inventory, ...hit.zones]);
    const areas = new Map(hit.areas.map((a) => [a.id, a]));
    if (place?.area) {
      areas.set(place.area.id, place.area);
      const parent = place.area.parent && this.book.authorities.get(place.area.parent);
      if (parent) areas.set(parent.id, parent);
    }
    return {
      zones,
      areas: [...areas.values()],
      missing: hit.missing,
      near: hit.near,
      uncertain:
        !!place &&
        place.type !== "zone" &&
        (hit.uncertain || zones.length !== 1 || place.type === "area" || place.type === "water"),
    };
  }
  candidates(place?: Place) {
    if (place?.type === "district") return place.zones ?? [];
    const district = place?.area && ["upper", "municipality"].includes(place.area.kind) && place.area.area;
    return district ? (this.all.get("district:" + district)?.zones ?? []) : [];
  }
}
