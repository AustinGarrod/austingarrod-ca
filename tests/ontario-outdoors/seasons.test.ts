import { describe, expect, it } from "vitest";
import { data, fixture, now, q } from "./fixtures";
import { localRules, Rulebook } from "../../src/utilities/ontario-outdoors/rules";
import { seasonLabel, seasonMatches, seasonSearch } from "../../src/utilities/ontario-outdoors/seasons";
import { empty, readLibrary, mergeLibraries, defaults } from "../../src/utilities/ontario-outdoors/library";
import { Places } from "../../src/utilities/ontario-outdoors/places";
import type { Query } from "../../src/utilities/ontario-outdoors/model";

const book = fixture();
const deer: Query = {
  ...q,
  activity: "hunting",
  zone: "91A",
  species: "hunting:white-tailed-deer",
  date: "2026-11-19",
};
const trap: Query = {
  ...q,
  activity: "trapping",
  zone: "73",
  species: "trapping:beaver",
  date: "2027-01-05",
};
describe("Published seasons", () => {
  it("keeps each controlled code, date and category even if the unit has a regular period too", () => {
    const codes = data.hunting.rules.filter((r) => r.huntCode);
    expect(new Set(codes.map((r) => r.huntCode)).size).toBe(78);
    expect(codes.every((r) => r.controlled)).toBe(true);
    expect(
      data.hunting.rules.every(
        (r) => seasonLabel(r) && !r.requirements.some((t) => t.includes("Season table")),
      ),
    ).toBe(true);
    const d = book.decide(deer, now);
    expect(d.active.map((r) => r.huntCode)).toEqual(["354"]);
    expect(seasonLabel(d.active[0])).toContain("Muzzle-loading only");
    expect(book.decide({ ...deer, seasonType: "controlled" }, now).rules.map((r) => r.huntCode)).toEqual([
      "353",
      "354",
      "355",
    ]);
    expect(book.decide({ ...deer, seasonType: "archery" }, now).status).toBe("closed");
    expect(book.decide({ ...deer, seasonType: "muzzle-only", residency: "canada" }, now).rules).toHaveLength(
      0,
    );
    expect(book.decide({ ...deer, seasonType: "muzzle-only", date: "2026-11-23" }, now).status).toBe(
      "closed",
    );
  });
  it("finds the same season with or without hyphens, including an exact-only search", () => {
    const choices = book.seasons(deer);
    for (const phrase of ["muzzle loading", "muzzle-loading", "muzzleloading", "muzzleloader"]) {
      expect(seasonSearch(phrase, choices)).toEqual(
        expect.arrayContaining(["muzzle-only", "muzzle-archery", "limited"]),
      );
      expect(seasonSearch(phrase + " only", choices)).toEqual(["muzzle-only"]);
    }
    expect(seasonSearch("trapping", choices)).toEqual(["trapping"]);
    expect(seasonSearch("muzzle", ["archery"])).toEqual([]);
  });
  it("keeps water-specific species tied to their exact descriptions", () => {
    const places = new Places(book, []);
    const trout = places.namedWatersOnly("fishing:aurora-trout");
    expect(trout).toHaveLength(3);
    expect(trout.every((p) => p.type === "reach" && p.zones?.includes("10"))).toBe(true);
    expect(places.namedWatersOnly("fishing:aurora-trout", "11")).toHaveLength(0);
    expect(places.namedWatersOnly("fishing:american-shad", "12")[0]?.label).toContain("Ottawa River");
    expect(places.namedWatersOnly("fishing:walleye")).toHaveLength(0);
    expect(places.namedWatersOnly("trapping:beaver")).toHaveLength(0);
    const held = trout.find((p) => p.label.includes("Carol Lake"))!;
    expect(
      book.decide(
        {
          ...q,
          date: "2026-07-15",
          zone: "10",
          species: "fishing:aurora-trout",
          links: held.links,
          exactReach: true,
        },
        now,
      ).status,
    ).toBe("check");
  });
  it("distinguishes mixed, overlapping and resident-only dates", () => {
    const d = { ...deer, zone: "73", date: "2026-12-02" };
    expect(book.decide(d, now).active.map((r) => r.seasonType)).toEqual(["muzzle-archery"]);
    expect(book.decide({ ...d, seasonType: "archery" }, now).status).toBe("closed");
    const turkey = { ...d, species: "hunting:wild-turkey", date: "2026-10-20" };
    expect(
      book
        .decide(turkey, now)
        .active.map((r) => r.seasonType)
        .sort(),
    ).toEqual(["fall-archery", "fall-mixed"]);
    expect(book.decide({ ...turkey, seasonType: "fall-mixed", date: "2026-10-27" }, now).status).toBe(
      "closed",
    );
    expect(book.decide({ ...turkey, seasonType: "fall-archery", date: "2026-10-27" }, now).status).toBe(
      "restricted",
    );
    const grouse = { ...d, species: "hunting:ruffed-grouse", date: "2027-02-10" };
    expect(book.decide({ ...grouse, seasonType: "small-game" }, now).status).toBe("closed");
    expect(book.decide({ ...grouse, seasonType: "falconry" }, now).status).toBe("restricted");
    expect(book.decide({ ...d, species: "hunting:moose", zone: "7A" }, now).active[0]?.seasonType).toBe(
      "muzzle-archery",
    );
    expect(
      book.decide({ ...d, species: "hunting:moose", zone: "7A", residency: "visitor" }, now).status,
    ).toBe("closed");
    expect(
      book
        .decide({ ...d, species: "hunting:moose", zone: "65", date: "2026-10-05" }, now)
        .active.every((r) => seasonMatches(r, "controlled")),
    ).toBe(true);
  });
  it("uses trapping dates across the year boundary and never substitutes a hunting period", () => {
    expect(book.species.trapping.size).toBe(18);
    expect(book.units.trapping).toHaveLength(151);
    expect(book.decide(trap, now).status).toBe("restricted");
    expect(book.decide({ ...trap, date: "2026-10-24" }, now).status).toBe("closed");
    expect(book.decide({ ...trap, date: "2026-10-25" }, now).status).toBe("restricted");
    expect(book.decide({ ...trap, date: "2027-04-30" }, now).status).toBe("restricted");
    expect(book.decide({ ...trap, date: "2027-05-01" }, now).status).toBe("closed");
    expect(book.decide({ ...trap, date: "2027-05-01", zone: "16B" }, now).status).toBe("restricted");
    expect(book.decide({ ...trap, date: "2027-07-01" }, now).status).toBe("check");
    expect(book.decide({ ...trap, species: "trapping:arctic-fox" }, now).status).toBe("closed");
    expect(
      book.decide({ ...trap, species: "trapping:wolf", zone: "60" }, now).rules[0].requirements.join(" "),
    ).toContain("Airy");
    expect(book.decide({ ...trap, species: "hunting:beaver" }, now).status).toBe("check");
    const a = book.authorities.get("park-quetico")!;
    expect(localRules(a, "trapping", trap.date).every((r) => r.activity === "trapping")).toBe(true);
    expect(localRules(a, "trapping", trap.date).length).toBeGreaterThan(0);
    expect(localRules(a, "hunting", trap.date).every((r) => r.activity !== "trapping")).toBe(true);
  });
  it("keeps park-only and county forest conditions separate from a unit's season", () => {
    const councils = data.authorities.filter((a) => ["municipality", "upper"].includes(a.kind));
    expect(councils).toHaveLength(444);
    expect(councils.every((a) => a.research?.screened?.includes("trapping"))).toBe(true);
    const town = book.authorities.get("on-plympton-wyoming-town-of")!;
    const [rule] = localRules(town, "trapping", trap.date);
    expect(rule).toMatchObject({ effect: "note", applies: "Town parks · section 13.3(a)" });
    expect(localRules(town, "hunting", trap.date)[0].source).toBe(rule.source);
    expect(localRules(town, "fishing", trap.date)).toEqual([]);
    expect(book.decide({ ...trap, local: [town] }, now).status).toBe("local");
    expect(book.decide(trap, now).status).toBe("restricted");
    const county = book.authorities.get("on-dufferin-county-of")!;
    const [forest] = localRules(county, "trapping", trap.date);
    expect(forest.text).toContain("Melancthon, Riverview and Amaranth South");
    expect(forest.text).toContain("Ontario Fur Managers Federation");
    expect(localRules(county, "hunting", trap.date)).not.toContain(forest);
    const guelph = book.authorities.get("on-guelph-city-of")!;
    const changed = fixture({ "guelph-trapping": { pending: true } });
    expect(changed.decide({ ...trap, local: [guelph] }, now).status).toBe("check");
    expect(changed.decide({ ...q, local: [guelph] }, now).status).toBe("local");
    expect(changed.decide({ ...trap, local: [town] }, now).status).toBe("local");
  });
  it("scopes national park closures and wildlife area permissions to their own lands", () => {
    const national = book.authorities.get("fed-pukaskwa")!;
    const rouge = book.authorities.get("fed-rouge")!;
    const marine = book.authorities.get("fed-fathom-five")!;
    const wildlife = book.authorities.get("nwa-wellers-bay")!;
    const query = { ...trap, local: [national] };
    expect(book.decide(query, now).status).toBe("closed");
    expect(book.decide({ ...query, uncertain: true }, now).status).toBe("local");
    expect(book.decide({ ...q, local: [national] }, now).sources).not.toContain("national-wildlife");
    const changed = fixture({ "national-wildlife": { pending: true } });
    expect(changed.decide(query, now).status).toBe("check");
    expect(changed.decide({ ...trap, local: [rouge] }, now).status).toBe("closed");
    expect(changed.decide({ ...trap, local: [marine] }, now).status).toBe("local");
    const entries = localRules(wildlife, "trapping", trap.date);
    expect(entries.map((r) => r.source)).toEqual(["wildlife-areas", "local-nwa-wellers-bay-1"]);
    expect(entries[1].text).toContain("closed to public access");
    expect(
      localRules(book.authorities.get("reserve-mclaren-forest")!, "trapping", trap.date)[0],
    ).toMatchObject({
      applies: "Nipissing Crown Game Preserve overlap",
      effect: "note",
    });
  });
  it("suspends only affected results, including legacy offline data", () => {
    for (const key of ["trap-guide", "trap-law", "trap-licence"]) {
      const changed = fixture({ [key]: { pending: true } });
      expect(changed.decide(trap, now).status).toBe("check");
      expect(changed.decide(deer, now).status).toBe("restricted");
      expect(changed.decide(q, now).status).toBe("open");
    }
    expect(fixture({ "hunt-season": { pending: true } }).decide(trap, now).status).toBe("check");
    expect(book.decide(trap, now + 48 * 3600000).status).toBe("check");
    const old = new Rulebook({
      ...book.data,
      trapping: undefined,
      hunting: { ...data.hunting, rules: data.hunting.rules.map((r) => ({ ...r, seasonType: undefined })) },
    });
    expect(old.decide(trap, now).status).toBe("check");
    expect(old.decide(deer, now).status).toBe("check");
    expect(old.decide(deer, now).rules).not.toHaveLength(0);
    expect(old.decide(q, now).status).toBe("open");
  });
  it("keeps searches and preferences tied to the intended activity", () => {
    const places = new Places(book, []);
    expect(places.search("Red fox", "trapping")[0].id).toBe("trapping:red-fox");
    const unit = places.search("WMU 73", "trapping")[0];
    expect(places.lookup(unit, "trapping").zones).toEqual(["73"]);
    const legacy = {
      ...empty,
      filters: Object.fromEntries(Object.entries(defaults).filter(([k]) => k !== "seasonType")),
    };
    expect(readLibrary(legacy)).toEqual(empty);
    const a = readLibrary({
      ...empty,
      filters: { ...defaults, activity: "trapping", species: "trapping:otter" },
    });
    const b = readLibrary({
      ...empty,
      filters: { ...defaults, activity: "hunting", species: deer.species, seasonType: "controlled" },
    });
    expect(mergeLibraries(empty, a, b).conflicts).toContain("filters.activity");
    expect(() => readLibrary({ ...a, filters: { ...a.filters, seasonType: "muzzle-only" } })).toThrow();
    expect(() => readLibrary({ ...b, filters: { ...b.filters, seasonType: "unknown" } })).toThrow();
  });
});
