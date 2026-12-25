import { describe, expect, it } from "vitest";
import { noHunting } from "../../src/utilities/ontario-outdoors/catalog";
import { FishingCalendar, fishLinks, type FishSelection } from "../../src/utilities/ontario-outdoors/fishing";
import { Rulebook, maxAge } from "../../src/utilities/ontario-outdoors/rules";
import type { Guide } from "../../src/utilities/ontario-outdoors/model";
import { readFileSync } from "node:fs";
import { file, now, path } from "./fixtures";
import { membership, type Boundary } from "../../src/utilities/ontario-outdoors/geo";
import { Places } from "../../src/utilities/ontario-outdoors/places";
import { gearNotes } from "../../src/utilities/ontario-outdoors/fish-results";
import { dayAfter } from "../../src/utilities/ontario-outdoors/hunting";

const sources: Guide["sources"] = file("fish/sources");
const guide: Guide = {
  fishing: file("fish/fishing"),
  hunting: noHunting,
  locations: file("fish/waters"),
  authorities: file("fish/authorities"),
  access: file("access"),
  sources,
  bulletin: {
    edition: file("fish/catalog").edition,
    revision: 1,
    local: {},
    changes: {},
    checks: Object.fromEntries(
      sources.map(({ id }) => [id, { approved: true, pending: false, checkedAt: now / 1000 }]),
    ),
  },
};
const book = new Rulebook(guide);
const calendar = new FishingCalendar(book, now);
const selection: FishSelection = {
  date: "2026-06-15",
  zone: "17",
  method: "water",
  residency: "ontario",
  licence: "sport",
  species: "fishing:walleye",
};
const get = (patch: Partial<FishSelection> = {}, c = calendar) => c.zone({ ...selection, ...patch })[0];
const walleye = (date: string) => get({ date });

describe("recreational angling calendar", () => {
  it("includes the complete annual FMZ tables without other methods or mixed hunting data", () => {
    expect(book.units.fishing).toHaveLength(20);
    expect(book.units.hunting).toHaveLength(0);
    expect(guide.fishing.rules.some((r) => r.kind === "other")).toBe(false);
    expect(guide.locations.waters.length).toBeGreaterThanOrEqual(12850);
    expect(guide.access.sites).toHaveLength(2427);
    for (const date of ["2026-01-01", "2026-12-31", "2027-01-01", "2027-12-31"]) {
      const zones = calendar.province({ ...selection, date, species: "" });
      expect(zones).toHaveLength(20);
      for (const zone of zones) {
        const results = calendar.zone({ ...selection, date, zone: zone.zone, species: "" });
        expect(results.length, zone.zone).toBeGreaterThanOrEqual(18);
        expect(results.filter((row) => row.schedule === "open")).toHaveLength(zone.open);
        for (const row of results) {
          expect(row.rules.every((r) => r.year === Number(date.slice(0, 4)))).toBe(true);
          expect(row.status).toBe(row.schedule);
        }
      }
    }
  });

  it("uses inclusive second Saturdays and never predicts a season after the guide ends", () => {
    expect(walleye("2026-05-08").next?.from).toBe("2026-05-09");
    expect(walleye("2026-05-09").through).toBe("2026-11-15");
    expect(walleye("2026-11-15").status).toBe("open");
    expect(walleye("2026-11-16").nextOpen?.from).toBe("2027-05-08");
    expect(walleye("2027-11-16").nextOpen).toBeUndefined();
    expect(walleye("2028-01-01").schedule).toBe("check");
    expect(walleye("2026-02-29").schedule).toBe("check");
    expect(get({ uncertain: true }).reason).toContain("boundary");
    expect(get().limits.sport.join()).toMatch(/35.*50/);
    expect(get().limits.conservation.join()).toMatch(/C - 1/);
  });

  it("does not paint a whole-lake rule onto a pin or a causeway closure onto the whole lake", () => {
    const lake = fishLinks(book, "17-6715-48930");
    const reach = fishLinks(book, undefined, "s107035357");
    expect(lake).toEqual(["w125209619"]);
    expect(get().schedule).toBe("open");
    expect(get({ links: lake }).schedule).toBe("closed");
    expect(get({ links: reach }).schedule).toBe("closed");
    const winter = { date: "2026-01-15", species: "fishing:northern-pike" };
    expect(get({ ...winter, links: lake }).schedule).toBe("open");
    expect(get({ ...winter, links: reach }).reason).toContain("sanctuary");
    expect(get({ ...winter, links: reach }).nextOpen?.from).toBe("2026-05-09");
    expect(get({ ...winter, links: reach, date: "2026-11-15" }).schedule).toBe("open");
    expect(get({ ...winter, links: reach, date: "2026-11-16" }).schedule).toBe("closed");
  });

  it("keeps early release periods separate from closed gaps and summer quotas", () => {
    const bass = { zone: "20", species: "fishing:smallmouth-bass" };
    expect(get({ ...bass, date: "2026-05-10" }).schedule).toBe("release");
    expect(get({ ...bass, date: "2026-05-11" }).schedule).toBe("closed");
    expect(get({ ...bass, date: "2026-05-11" }).nextOpen?.from).toBe("2026-07-04");
    expect(get({ ...bass, date: "2026-07-04" }).limits.sport).toEqual(["S - 6"]);
    expect(get({ ...bass, species: "fishing:largemouth-bass", date: "2027-06-19" }).schedule).toBe("open");
    const north = { ...bass, zone: "2", date: "2026-06-30" };
    expect(get(north).limits.sport).toHaveLength(1);
    expect(get(north).next?.from).toBe("2026-07-01");
    expect(get({ ...north, date: "2026-07-01" }).limits.sport[0]).toContain("S - 4");
    const local = { ...north, zone: "5", links: ["w125208793"] };
    expect(get(local).schedule).toBe("release");
    expect(get({ ...local, date: "2026-07-01" }).schedule).toBe("open");
  });

  it("distinguishes licence, daily and possession caps and preserves the slot", () => {
    const fish = { species: "fishing:muskellunge", date: "2026-07-07" };
    expect(get(fish).status).toBe("open");
    expect(get({ ...fish, licence: "conservation" }).status).toBe("release");
    const visitor = get({ zone: "5", residency: "visitor" });
    expect(visitor.limits.sport.join()).toMatch(/S-4.+Possession.+S-2.+Daily/);
    expect(get({ zone: "5", residency: "canada" }).limits.sport.join()).not.toContain("Daily");
    const river = get({
      zone: "5",
      residency: "visitor",
      links: fishLinks(book, undefined, "w125208827"),
      date: "2027-04-14",
    });
    expect(river.limits.sport.join()).toContain("less than 46");
    expect(river.next?.schedule).toBe("closed");
  });

  it("uses the published 2027 changes and keeps same-name lakes distinct", () => {
    const commando = { zone: "8", species: "fishing:brown-trout", links: fishLinks(book, "17-4986-54342") };
    expect(get({ ...commando, date: "2026-12-31" }).schedule).toBe("closed");
    expect(get({ ...commando, date: "2027-01-01" }).schedule).toBe("open");
    const trout = { ...commando, species: "fishing:lake-trout" };
    expect(get({ ...trout, date: "2026-02-08" }).schedule).toBe("open");
    expect(get({ ...trout, date: "2027-02-13" }).nextOpen?.from).toBe("2027-02-14");
    const aurora = { zone: "8", species: "fishing:aurora-trout", date: "2027-08-01" };
    expect(get(aurora).schedule).toBe("none");
    for (const id of ["17-5140-53675", "17-4717-52929", "17-5258-53467"]) {
      const target = { ...aurora, links: fishLinks(book, id) };
      expect(get(target).schedule).toBe("open");
      expect(get(target).requirements.join()).toContain("Live fish");
      expect(get({ ...target, licence: "conservation" }).schedule).toBe("release");
      expect(get({ ...target, date: "2027-10-16" }).schedule).toBe("closed");
    }
    expect(get({ ...aurora, links: fishLinks(book, "17-4914-54102") }).schedule).toBe("none");
    expect(get({ ...aurora, zone: "10", links: fishLinks(book, "17-3861-51468") }).schedule).toBe("closed");
    const brook = {
      zone: "15",
      species: "fishing:brook-trout",
      links: fishLinks(book, "17-7092-51120"),
      date: "2027-04-24",
    };
    expect(get(brook).limits.sport).toEqual(["S - 2"]);
    expect(get({ ...brook, date: "2027-04-23" }).schedule).toBe("closed");
    expect(get({ ...brook, method: "ice" }).requirements.join()).toContain("one line");
    expect(get(brook).requirements.join()).not.toContain("one line");
    expect(get({ ...brook, date: "2027-12-31", links: fishLinks(book, "18-2965-50627") }).schedule).toBe(
      "open",
    );
    expect(get({ zone: "7", date: "2027-06-30", links: ["s27-obawanga"] }).schedule).toBe("closed");
    expect(get({ zone: "7", date: "2027-07-01", links: ["s27-obawanga"] }).schedule).toBe("open");
  });

  it("covers every day and every general season for both licence types without timeline gaps", () => {
    for (const licence of ["sport", "conservation"] as const) {
      for (const zone of book.units.fishing) {
        const rows = calendar.zone({ ...selection, licence, zone, species: "" });
        for (const { periods } of rows) {
          let start = guide.fishing.from;
          for (const period of periods) {
            expect(period.from).toBe(start);
            expect(period.through >= start).toBe(true);
            start = dayAfter(period.through);
            if (period.schedule === "open" || period.schedule === "release")
              expect(period.limits[licence].length).toBeGreaterThan(0);
          }
          expect(start).toBe("2028-01-01");
        }
      }
    }
  });

  it("keeps only the 20 labelled fishing polygons, and never uses a sanctuary point to decide a reach", () => {
    const boundaries: Boundary[] = JSON.parse(
      readFileSync(path + "/boundaries/fmz.geojson", "utf8"),
    ).features;
    const places = new Places(book, boundaries);
    expect(places.zoneLabels.fishing).toHaveLength(20);
    for (const label of places.zoneLabels.fishing) {
      const shape = boundaries.find((b) => b.properties.code === label.zones[0])!;
      expect(membership(label.point, shape), label.text).not.toBe("outside");
    }
    expect(places.sanctuaryMarkers(2026).some((p) => p.key === "reach:s107035692")).toBe(true);
    expect(places.sanctuaryMarkers(2027).some((p) => p.key === "reach:s107035692")).toBe(false);
    expect(places.sanctuaryMarkers(2027).some((p) => p.key === "reach:s107035793")).toBe(false);
    expect(places.search("Scugog", "fishing")[0]?.key).toBe("water:17-6715-48930");
    const parkLake = places.all.get("water:17-7133-50864")!;
    expect(parkLake.links).toContain("s107036007");
    expect(fishLinks(book, parkLake.id)).not.toContain("s107036007");
    const park = { zone: "15", species: "fishing:yellow-perch", date: "2027-01-20" };
    expect(get({ ...park, links: fishLinks(book, parkLake.id, "s107036007") }).schedule).toBe("closed");
    expect(get({ ...park, links: fishLinks(book, "17-6966-50501") }).schedule).toBe("closed");
    expect(places.all.has("reach:w125209716")).toBe(false);
    expect(places.all.has("reach:w125429627")).toBe(false);
    expect(places.search("Tweed", "fishing").length).toBeGreaterThan(0);
    expect(places.search("Walleye", "fishing")[0].id).toBe("fishing:walleye");
    expect(places.search("FMZ 2", "fishing")[0].id).toBe("2");
  });

  it("uses both sides of the Shoal Lake retention change and applies the closure to sauger", () => {
    for (const year of [2026, 2027]) {
      const lake = { zone: "5", links: ["w125208838"], species: "fishing:smallmouth-bass" };
      expect(get({ ...lake, date: year + "-01-27" }).schedule).toBe("release");
      expect(get({ ...lake, date: year + "-06-30" }).next?.from).toBe(year + "-07-01");
      expect(get({ ...lake, date: year + "-07-01" }).limits.sport).toEqual(["S - 4"]);
      expect(get({ ...lake, date: year + "-08-21", species: "fishing:sauger" }).schedule).toBe("closed");
    }
  });

  it("distinguishes visitors from Canadians in the Kenora pilot area and on Rainy Lake", () => {
    const sydney = {
      zone: "2",
      links: fishLinks(book, "15-3980-56120"),
      date: "2027-07-15",
      species: "fishing:largemouth-bass",
    };
    for (const residency of ["canada", "ontario"] as const)
      expect(get({ ...sydney, residency }).limits.sport.join()).toContain("S - 4");
    expect(get({ ...sydney, residency: "visitor" }).limits.sport).toEqual(["S - 1"]);
    expect(get({ ...sydney, residency: "visitor", date: "2027-12-01" }).limits.sport.join()).toContain(
      "35 cm",
    );
    const rainy = get({ zone: "5", residency: "visitor", links: fishLinks(book, "15-4877-53939") });
    expect(rainy.limits.conservation.join()).toMatch(/C-1.*Daily.*C-2.*Possession/);
    const stJoe = { zone: "2", links: fishLinks(book, "15-6595-56606") };
    expect(get(stJoe).schedule).toBe("open");
    expect(get({ ...stJoe, residency: "visitor" }).schedule).toBe("restricted");
  });

  it("applies fishing method and whole-water restrictions, including year-specific gear changes", () => {
    const notes = (patch: Partial<FishSelection>) =>
      gearNotes({ ...selection, ...patch }, get(patch).requirements, book).join(" ");
    expect(notes({ zone: "14", date: "2026-12-31" })).toContain("One line");
    expect(notes({ zone: "14", date: "2027-01-01" })).toContain("two lines while trolling");
    expect(notes({ method: "ice", zone: "14", date: "2027-01-01" })).not.toContain("trolling");
    expect(notes({ zone: "1", method: "ice" })).toContain("barbless");
    expect(notes({ zone: "15", method: "ice", links: ["w125209523"] })).toContain("One line through the ice");
    expect(
      get({ zone: "5", species: "fishing:yellow-perch", links: ["w125208787"] }).requirements.join(),
    ).toContain("at night");
    const nipissing = {
      zone: "11",
      links: fishLinks(book, "17-5770-51258"),
      species: "fishing:yellow-perch",
    };
    expect(get({ ...nipissing, date: "2027-10-16" }).schedule).toBe("closed");
    expect(get({ ...nipissing, date: "2027-10-15" }).schedule).toBe("open");
  });

  it("separates verification from calendar dates and limits conflict holds to the affected rule", () => {
    const expired = new FishingCalendar(book, now + maxAge);
    expect(get({}, expired)).toMatchObject({ status: "check", schedule: "open", review: "expired" });
    const unreviewed = new FishingCalendar(new Rulebook({ ...guide, bulletin: null }), now);
    expect(get({}, unreviewed)).toMatchObject({ status: "check", schedule: "open", review: "unreviewed" });
    expect(get({ zone: "18", species: "fishing:muskellunge" }).reason).toMatch(/minimum size/);
    expect(get({ zone: "18", species: "fishing:muskellunge", licence: "conservation" }).schedule).toBe(
      "release",
    );
    expect(get({ zone: "18", species: "fishing:muskellunge", date: "2027-01-01" }).schedule).toBe("closed");
    expect(get({ zone: "19", species: "fishing:atlantic-salmon", licence: "conservation" }).schedule).toBe(
      "release",
    );
    const checks = {
      ...guide.bulletin!.checks,
      "fmz-17": { checkedAt: now / 1000, approved: false, pending: true, previouslyReviewed: true },
    };
    const changed = new FishingCalendar(
      new Rulebook({ ...guide, bulletin: { ...guide.bulletin!, checks } }),
      now,
    );
    expect(get({}, changed)).toMatchObject({ schedule: "check", review: "changed" });
    expect(get({ zone: "18" }, changed).schedule).toBe("open");
  });
});
