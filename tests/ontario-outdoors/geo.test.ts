import { expect, it } from "vitest";
import {
  coordinate,
  locate,
  membership,
  zoneBounds,
  type Boundary,
} from "../../src/utilities/ontario-outdoors/geo";
import { fixture, file, path } from "./fixtures";
import { Places, pointPlace } from "../../src/utilities/ontario-outdoors/places";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const sample: Boundary = {
  type: "Feature",
  bbox: [-81, 44, -79, 46],
  properties: { key: "fixture", kind: "fmz", code: "17", name: "Test only" },
  geometry: {
    type: "MultiPolygon",
    coordinates: [
      [
        [
          [-81, 44],
          [-79, 44],
          [-79, 46],
          [-81, 46],
          [-81, 44],
        ],
        [
          [-80.5, 44.5],
          [-80.5, 45.5],
          [-79.5, 45.5],
          [-79.5, 44.5],
          [-80.5, 44.5],
        ],
      ],
    ],
  },
};
it("doesn't include a polygon's holes or assume precision near an edge", () => {
  expect(membership([-80, 45], sample)).toBe("outside");
  expect(membership([-80.6, 45], sample)).toBe("inside");
  expect(membership([-80.5001, 45], sample)).toBe("edge");
  expect(membership([-81.0001, 45], sample)).toBe("edge");
  expect(membership([-80.501, 45], sample, 140)).toBe("edge");
  expect(coordinate("-80, 44")).toBeUndefined();
  expect(coordinate("44.6 -78.9")).toEqual([-78.9, 44.6]);
  expect(coordinate("59, -102")).toBeUndefined();
  expect(zoneBounds([sample], "hunting", "17")).toBeUndefined();
  expect(zoneBounds([sample], "fishing", "17")).toEqual(sample.bbox);
});
it("keeps both tiers, rejects unmatched local layers and reports overlapping zones", () => {
  const book = fixture();
  const town = book.data.authorities.find((a) => a.parent)!;
  const municipality: Boundary = {
    ...sample,
    properties: { ...sample.properties, kind: "municipality", authority: town.id },
  };
  const point = [-80.6, 45] as [number, number];
  const result = locate(point, "fishing", [sample, municipality], book.authorities);
  expect(result.areas.map((a) => a.id)).toEqual([town.id, town.parent]);
  expect(result.uncertain).toBe(false);
  const other: Boundary = { ...sample, properties: { ...sample.properties, code: "18" } };
  expect(locate(point, "fishing", [sample, other], book.authorities).uncertain).toBe(true);
  const park: Boundary = { ...sample, properties: { ...sample.properties, kind: "municipal-park" } };
  const unmapped = locate(point, "fishing", [sample, park], book.authorities);
  expect(unmapped.missing).toEqual(["Test only"]);
  expect(unmapped.uncertain).toBe(true);
  expect(locate(point, "fishing", [], book.authorities).uncertain).toBe(true);
});

const atlas: Boundary[] = file("atlas").layers.flatMap(
  (l: { file: string }) => JSON.parse(readFileSync(resolve(path, l.file), "utf8")).features,
);
it("offers named waters and sanctuary descriptions without assigning their legal status to a pin", () => {
  const places = new Places(fixture(), atlas, file("overview"));
  const pin = pointPlace([-78.857241, 44.183435]);
  const choices = places.waterHints(pin);
  expect(choices[0].place.label).toBe("Lake Scugog");
  expect(choices[0].shoreline).toBe(true);
  expect(choices.some((c) => c.place.type === "reach")).toBe(true);
  expect(places.waterHints(choices[0].place)).toEqual([]);
  expect(
    places.waterHints(pointPlace([-78.5, 43.62])).some((c) => c.place.label === "Lake Ontario" && c.shoreline),
  ).toBe(true);
  expect(places.waterHints(pointPlace([-93.36, 56.7])).some((c) => c.place.label === "Lake Scugog")).toBe(false);
  expect(pin.links).toBeUndefined();
});
it("ships all provincial zone labels inside their own outlines", () => {
  const units = atlas.filter((f) => ["fmz", "wmu"].includes(f.properties.kind));
  expect(units.length).toBe(171);
  for (const feature of atlas) {
    const { label } = feature.properties;
    expect(label).toBeDefined();
    const precise = { ...feature, properties: { ...feature.properties, marginMetres: 0 } };
    expect(membership(label!, precise)).not.toBe("outside");
  }
  const buffered = { ...sample, properties: { ...sample.properties, marginMetres: 200 } };
  expect(membership([-81.001, 45], buffered)).toBe("edge");
  expect(membership([-81.001, 45], sample)).toBe("outside");
});
it("indexes mapped properties by name and returns only related reach descriptions", () => {
  const book = fixture(),
    places = new Places(book, atlas);
  const property = places.search("Glen Haffy Conservation Area", "fishing")[0];
  expect(property.area?.id).toBe("ca-toronto-and-region");
  expect(property.point).toBeDefined();
  expect(places.lookup(property, "fishing").areas.some((a) => a.id === property.area?.id)).toBe(true);
  const park = places.search("Earl Rowe Provincial Park", "fishing")[0];
  const descriptions = places.mentionedReaches(park.area!);
  expect(descriptions.some((r) => r.id === "s107036029" && r.label.includes("Boyne River"))).toBe(true);
  expect(descriptions.every((r) => r.references?.includes(park.area!.id))).toBe(true);
  expect(places.mentionedReaches(property.area!).some((r) => r.id === "s107036029")).toBe(false);
  expect(
    book.authorities.get("on-wasaga-beach-town-of")?.rules.find((r) => r.applies.startsWith("Bridges"))?.effect,
  ).toBe("note");
  expect(places.search("L’Orignal Beach", "fishing").some((p) => p.area?.id === "on-champlain-township-of")).toBe(
    true,
  );
});
it("finds the overlapping zones, two municipal tiers, protected areas and a river mouth", () => {
  const book = fixture();
  const pin = (x: number, y: number, activity: "hunting" | "fishing" = "fishing") =>
    locate([x, y], activity, atlas, book.authorities);
  const lake = pin(-78.857241, 44.183435);
  expect(lake.zones).toEqual(["17"]);
  expect(lake.areas.map((a) => a.id).sort()).toEqual([
    "ca-kawartha",
    "on-durham-regional-municipality-of",
    "on-scugog-township-of",
  ]);
  expect(pin(-78.857241, 44.183435, "hunting").zones).toEqual(["73"]);
  const river = pin(-78.290693, 43.941747);
  expect(river.uncertain).toBe(true);
  expect(river.zones.sort()).toEqual(["17", "20"]);
  expect(pin(-78.39, 45.7).areas.map((x) => x.id)).toContain("park-algonquin");
  expect(pin(-78.39, 45.7, "hunting").zones).toEqual(["51"]);
  expect(pin(-94.501166, 49.328565).zones).toEqual(["5"]);
  for (const kind of ["municipality", "upper", "park", "reserve", "preserve", "authority"]) {
    const listed = new Set(book.data.authorities.filter((a) => a.kind === kind).map((a) => a.id));
    expect(new Set(atlas.filter((f) => f.properties.kind === kind).map((f) => f.properties.authority))).toEqual(
      listed,
    );
  }
});
