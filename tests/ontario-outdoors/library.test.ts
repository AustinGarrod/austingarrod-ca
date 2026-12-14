import { expect, it } from "vitest";
import { empty, mergeLibraries, readLibrary, toggleFavourite } from "../../src/utilities/ontario-outdoors/library";
import { data } from "./fixtures";
import { speciesFor, speciesId } from "../../src/utilities/ontario-outdoors/model";

it("round-trips all published unit, place and species identifiers without storing coordinates", () => {
  const zones = data.hunting.units.map((z) => "wmu:" + z);
  const species = [
    ...new Set(
      (["hunting", "fishing"] as const).flatMap((activity) =>
        data[activity].rules.flatMap((r) => speciesFor(r).map((name) => speciesId(activity, name))),
      ),
    ),
  ];
  const all = data.locations.waters;
  for (let i = 0; i < all.length; i += 1000) {
    const result = readLibrary({ ...empty, zones, species, waters: all.slice(i, i + 1000).map((w) => w.id) });
    expect(result.zones).toHaveLength(151);
    expect(JSON.stringify(result)).not.toContain("point");
  }
  for (const invalid of [
    { point: [-80, 45] },
    { search: "lake" },
    { waters: ["Lake Scugog"] },
    { zones: ["fmz:21"] },
    { species: ["fishing:trout", "fishing:trout"] },
    { filters: { ...empty.filters, onlyActive: 1 } },
    { filters: { ...empty.filters, species: "hunting:moose" } },
  ])
    expect(() => readLibrary({ ...empty, ...invalid })).toThrow();
});

it("merges independent additions and deletions and keeps filter pairs together", () => {
  const common = { ...empty, zones: ["fmz:1"] };
  const phone = toggleFavourite(
    { ...common, filters: { ...empty.filters, licence: "conservation" as const } },
    "zones",
    "fmz:1",
  );
  const desktop = toggleFavourite({ ...common, filters: { ...empty.filters, onlyActive: true } }, "zones", "fmz:2");
  const result = mergeLibraries(common, phone, desktop);
  expect(result.conflicts).toEqual([]);
  expect(result.document).toEqual({
    ...empty,
    zones: ["fmz:2"],
    filters: { ...empty.filters, licence: "conservation", onlyActive: true },
  });
  const a = { ...phone, filters: { ...phone.filters, species: "fishing:walleye" } };
  const b = { ...desktop, filters: { ...desktop.filters, activity: "hunting" as const, species: "hunting:moose" } };
  const conflict = mergeLibraries(common, a, b);
  expect(conflict.conflicts).toEqual(["filters.activity"]);
  const choice = mergeLibraries(common, a, b, new Map([["filters.activity", "account"]]));
  expect(choice.conflicts).toHaveLength(0);
  expect(choice.document.filters).toMatchObject({
    activity: "hunting",
    species: "hunting:moose",
    onlyActive: true,
    licence: "conservation",
  });
});

it("never silently drops a thousand favourites on overflow", () => {
  const waters = data.locations.waters.slice(0, 1000).map((w) => w.id);
  const extra = { ...empty, waters: [data.locations.waters[1000].id] };
  expect(() => toggleFavourite({ ...empty, waters }, "waters", extra.waters[0])).toThrow();
  expect(mergeLibraries(empty, { ...empty, waters }, extra).conflicts).toEqual(["waters"]);
  expect(
    mergeLibraries(empty, { ...empty, waters }, extra, new Map([["waters", "account"]])).document.waters,
  ).toEqual(extra.waters);
});
