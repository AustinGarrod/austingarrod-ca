import { describe, it, expect } from "vitest";
import {
  HuntingCalendar,
  siteStatus,
  calendarWindows,
  leadingSeason,
  type HuntSelection,
} from "../../src/utilities/ontario-outdoors/hunting";
import { inactive } from "../../src/utilities/ontario-outdoors/catalog";
import { Rulebook, maxAge } from "../../src/utilities/ontario-outdoors/rules";
import { methods, speciesId, type Guide, type Method } from "../../src/utilities/ontario-outdoors/model";
import { file, now } from "./fixtures";

const sources: Guide["sources"] = file("hunt/sources");
const guide: Guide = {
  ...inactive,
  hunting: file("hunt/hunting"),
  authorities: file("hunt/authorities"),
  sources,
  bulletin: {
    edition: file("catalog").edition,
    revision: 1,
    local: {},
    changes: {},
    checks: Object.fromEntries(
      sources.map(({ id }) => [id, { approved: true, pending: false, checkedAt: now / 1000 }]),
    ),
  },
};
const book = new Rulebook(guide);
const calendar = new HuntingCalendar(book, now);
function firstReview() {
  return new HuntingCalendar(
    new Rulebook({
      ...guide,
      bulletin: {
        ...guide.bulletin!,
        checks: Object.fromEntries(
          sources.map(({ id }, index) => [
            id,
            {
              approved: false,
              previouslyReviewed: false,
              pending: true,
              checkedAt: index % 2 ? now / 1000 : null,
            },
          ]),
        ),
      },
    }),
    now,
  );
}
const select = (
  species: string,
  zone: string,
  date: string,
  patch: Partial<HuntSelection> = {},
): HuntSelection => ({
  species: speciesId("hunting", species),
  zone,
  date,
  method: "",
  residency: "ontario",
  ...patch,
});
function query(species: string, zone: string, date: string, patch?: Partial<HuntSelection>) {
  const result = calendar.unit(select(species, zone, date, patch))[0];
  return Object.assign(result, { method: (m: Method) => result.seasons.find((s) => s.method === m)! });
}

describe("hunting edition", () => {
  it("keeps published dates useful before review, without inventing approval or rules", () => {
    const pending = firstReview();
    const offline = new HuntingCalendar(new Rulebook({ ...guide, bulletin: null }), now);
    const expired = new HuntingCalendar(book, now + maxAge);
    for (const test of [pending, offline, expired]) {
      const q = select("Wild Turkey", "73", "2026-10-20", { method: "shotgun" });
      const row = test.unit(q)[0];
      expect(row).toMatchObject({
        status: "check",
        schedule: "open",
        review: test === expired ? "expired" : "unreviewed",
      });
      expect(row.seasons.every((s) => s.status === "check")).toBe(true);
      expect(leadingSeason(row, q.method)).toMatchObject({
        method: "shotgun",
        current: ["2026-10-13", "2026-10-25"],
      });
      const after = test.unit({ ...q, date: "2026-10-26" })[0];
      expect(after).toMatchObject({ schedule: "closed", status: "check" });
      expect(after.seasons.find((s) => s.method === "bow")?.schedule).toBe("open");
      expect(leadingSeason(after, "shotgun").last?.[1]).toBe("2026-10-25");
      expect(test.unit({ ...q, date: "2026-10-25" })[0].schedule).toBe("restricted");
      expect(test.unit({ ...q, method: "rifle" })[0].schedule).toBe("none");
      expect(test.unit({ ...q, zone: "1A" })[0].schedule).toBe("none");
      expect(test.unit({ ...q, date: "2027-04-25" })[0]).toMatchObject({
        schedule: "check",
        issue: "outside",
      });
      expect(test.unit({ ...q, uncertain: true })[0]).toMatchObject({ schedule: "check", issue: "boundary" });
      expect(test.unit(select("Ducks", "25", q.date))[0]).toMatchObject({
        schedule: "check",
        issue: "district",
      });
      expect(test.unit(select("Ducks", "51", q.date))[0]).toMatchObject({
        schedule: "check",
        issue: "missing",
      });
      expect(test.unit(select("Ducks", "73", q.date, { method: "falconry" }))[0]).toMatchObject({
        schedule: "check",
        issue: "method",
      });
      expect(test.unit(select("White-tailed Deer", "82C", q.date))[0]).toMatchObject({
        schedule: "check",
        issue: "special",
      });
      expect(test.unit(select("Moose", "65", "2026-10-05"))[0].schedule).toBe("restricted");
    }
  });

  it("matches every unit on the map to its method calendar during first review", () => {
    const pending = firstReview();
    for (const q of [
      select("Wild Turkey", "73", "2026-10-20", { method: "shotgun" }),
      select("Moose", "65", "2026-10-05", { method: "bow", residency: "canada" }),
      select("Ducks", "73", "2026-12-24", { residency: "visitor" }),
      select("Ruffed Grouse", "73", "2026-12-24", { species: "" }),
      select("Ruffed Grouse", "73", "2026-10-25", { species: "", method: "rifle" }),
    ]) {
      const units = pending.province(q);
      expect(units).toHaveLength(151);
      expect(units.every((r) => r.status === "check")).toBe(true);
      expect(units.some((r) => r.schedule !== "check")).toBe(true);
      for (const item of units) {
        const detail = pending.unit({ ...q, zone: item.zone });
        expect(item.open).toBe(detail.filter((r) => r.schedule === "open").length);
        expect(item.restricted).toBe(detail.filter((r) => r.schedule === "restricted").length);
        expect(item.check).toBe(detail.filter((r) => r.schedule === "check").length);
        if (q.species) expect(item.schedule).toBe(detail[0].schedule);
      }
    }
  });

  it("withholds affected dates on a confirmed source change or failed update", () => {
    const bulletin = guide.bulletin!;
    const changed = new HuntingCalendar(
      new Rulebook({
        ...guide,
        bulletin: {
          ...bulletin,
          checks: {
            ...bulletin.checks,
            turkey: { pending: true, previouslyReviewed: true, approved: false, checkedAt: now / 1000 },
          },
        },
      }),
      now,
    );
    const q = select("Wild Turkey", "73", "2026-10-20");
    expect(changed.unit(q)[0]).toMatchObject({ status: "check", schedule: "check", issue: "changed" });
    expect(changed.province(q).every((r) => r.schedule === "check")).toBe(true);
    expect(changed.unit(select("White-tailed Deer", "73", "2026-11-03"))[0].schedule).toBe("open");
    const held = new HuntingCalendar(new Rulebook({ ...guide, bulletin: { ...bulletin, held: true } }), now);
    expect(held.unit(q)[0]).toMatchObject({ status: "check", schedule: "check", issue: "held" });
    expect(held.unit(q)[0].seasons.every((s) => s.schedule === "check")).toBe(true);
  });

  it("contains only active guide files, scopes and local rules", () => {
    const index = file("catalog");
    expect(index.schema).toBe(2);
    expect(Object.keys(index.files).join(" ")).not.toMatch(/fishing|fmz|trapping|waters|access/);
    expect(sources.every((s) => !/fishing|trapping|fmz|map:access/.test(s.scope))).toBe(true);
    expect(
      guide.authorities.flatMap((a) => a.rules).every((r) => ["hunting", "both"].includes(r.activity)),
    ).toBe(true);
    expect(
      guide.hunting.rules
        .filter((r) => r.mode === "open")
        .every((r) => r.methods?.length && r.methods.every((m) => methods.includes(m))),
    ).toBe(true);
    expect(guide.hunting.rules.filter((r) => r.yearRound)).toHaveLength(4);
  });

  it("accounts for all WMUs without inventing a federal district for 51", () => {
    expect(calendar.species.size).toBe(38);
    for (const residency of ["ontario", "canada", "visitor"] as const) {
      const province = calendar.province({ date: "2026-10-20", residency, method: "", species: "" });
      expect(province).toHaveLength(151);
      for (const zone of book.units.hunting) {
        const rows = calendar.unit({ zone, date: "2026-10-20", residency, method: "", species: "" });
        expect(rows).toHaveLength(38);
        expect(
          rows.every((r) => r.rules.length || (r.federal && zone === "51" && r.status === "check")),
        ).toBe(true);
        expect(province.find((v) => v.zone === zone)?.open).toBe(
          rows.filter((r) => r.status === "open").length,
        );
      }
    }
    expect(query("Ducks", "51", "2026-10-20").status).toBe("check");
  });

  it("shows overlapping turkey dates independently, including October 25", () => {
    const a = query("Wild Turkey", "73", "2026-10-20");
    expect(a.rules).toHaveLength(3);
    expect(a.method("bow")).toMatchObject({ status: "open", current: ["2026-10-01", "2026-10-31"] });
    expect(a.method("crossbow").current).toEqual(a.method("bow").current);
    expect(a.method("shotgun")).toMatchObject({ status: "open", current: ["2026-10-13", "2026-10-25"] });
    expect(a.method("muzzle").current).toEqual(a.method("shotgun").current);
    expect(a.method("rifle").status).toBe("none");
    expect(query("Wild Turkey", "73", "2026-10-25").method("shotgun").status).toBe("restricted");
    const b = query("Wild Turkey", "73", "2026-10-26", { method: "shotgun" });
    expect(b.status).toBe("closed");
    expect(b.method("bow").status).toBe("open");
    expect(b.method("shotgun").next).toBeUndefined();
    expect(query("Wild Turkey", "73", "2026-10-12").method("shotgun").next?.[0]).toBe("2026-10-13");
    expect(query("Wild Turkey", "73", "2026-11-01").method("bow").last?.[1]).toBe("2026-10-31");
  });

  it("respects classes, area footnotes, residency and method-specific seasons", () => {
    const deer = query("White-tailed Deer", "73", "2026-11-03");
    expect(deer.method("rifle").status).toBe("none");
    expect(deer.method("shotgun").status).toBe("open");
    expect(deer.method("muzzle").next?.[0]).toBe("2026-11-30");
    const bear = query("Black Bear", "7A", "2026-05-05");
    expect(bear.method("rifle").status).toBe("none");
    expect(bear.method("shotgun").status).toBe("none");
    expect(bear.method("muzzle").status).toBe("open");
    expect(query("Black Bear", "82A", "2026-05-05").status).toBe("restricted");
    expect(query("White-tailed Deer", "82C", "2026-10-12").status).toBe("check");
    expect(query("White-tailed Deer", "76A", "2026-11-03", { residency: "canada" }).status).toBe("none");
    expect(query("Elk", "57", "2026-09-24", { residency: "canada" }).status).toBe("none");
    expect(query("Elk", "57", "2026-09-24").status).toBe("restricted");
    expect(query("Ring-necked Pheasant", "73", "2026-09-03").method("rifle").status).toBe("none");
    expect(query("Ruffed Grouse", "73", "2026-09-03").method("falconry").status).toBe("restricted");
    expect(query("Ruffed Grouse", "73", "2026-09-03").method("shotgun").status).toBe("closed");
    expect(query("Double-crested Cormorant", "73", "2026-10-20").method("bow").status).toBe("none");
    expect(query("Woodland Caribou", "1A", "2026-11-18").status).toBe("none");
  });

  it("keeps adjacent controlled seasons and consecutive goose limits distinct without false closures", () => {
    const a = query("Moose", "65", "2026-10-06");
    expect(a.method("bow")).toMatchObject({
      current: ["2026-10-05", "2026-10-14"],
      change: "2026-10-08",
      status: "restricted",
    });
    expect(a.method("shotgun").status).toBe("none");
    expect(a.rules).toHaveLength(2);
    expect(query("Canada and Cackling Geese", "93A", "2026-10-12").method("shotgun")).toMatchObject({
      current: ["2026-10-03", "2026-12-30"],
      change: "2026-10-31",
      next: ["2027-02-27", "2027-03-05"],
    });
    expect(query("Canada and Cackling Geese", "65", "2026-10-12").method("shotgun").change).toBeUndefined();
    expect(query("Wolf", "30", "2026-12-24").method("bow").change).toBe("2027-01-01");
    expect(query("Wolf", "73", "2026-12-24").method("bow").change).toBeUndefined();
    expect(query("Moose", "11B", "2026-10-07").method("rifle").status).toBe("restricted");
    const r = a.rules[0];
    expect(
      calendarWindows([...a.rules, { ...r, mode: "closed", windows: [["2026-10-08", "2026-10-10"]] }]),
    ).toEqual([
      ["2026-10-05", "2026-10-07"],
      ["2026-10-11", "2026-10-14"],
    ]);
  });

  it("keeps confirmation, no season, special administration and annual guide boundaries separate", () => {
    const year = query("Red Fox", "73", "2026-11-12").method("bow");
    expect(year.yearRound).toBe(true);
    expect(query("Ruffed Grouse", "73", "2027-04-01").status).toBe("check");
    expect(query("Wild Turkey", "73", "2027-04-25").status).toBe("check");
    expect(query("Ducks", "73", "2026-07-31").status).toBe("check");
    expect(query("Ducks", "73", "2027-08-01").status).toBe("check");
    expect(query("Yellow Rail", "73", "2026-10-20").status).toBe("none");
    expect(query("King Rail", "73", "2026-10-20").status).toBe("none");
    expect(query("Sandhill Crane", "25", "2026-09-14").status).toBe("check");
    expect(query("Sandhill Crane", "25", "2026-09-14", { point: [-84, 50] }).status).toBe("none");
    expect(query("Sandhill Crane", "23", "2026-09-14", { residency: "visitor" }).status).toBe("none");
    expect(query("Sandhill Crane", "23", "2026-09-14", { residency: "canada" }).status).toBe("restricted");
    const hold = new HuntingCalendar(book, now + maxAge).unit(select("Wild Turkey", "73", "2026-10-20"))[0];
    expect(hold.status).toBe("check");
    expect(hold.seasons.every((m) => m.status === "check")).toBe(true);
    expect(hold.rules).toHaveLength(3);
    expect(new HuntingCalendar(book, now + maxAge).unit(select("Elk", "73", "2026-10-20"))[0].status).toBe(
      "check",
    );
  });

  it("does not turn missing records or tentative dates into confirmed seasons", () => {
    const edited = new Rulebook({
      ...guide,
      hunting: {
        ...guide.hunting,
        rules: guide.hunting.rules.filter((r) => r.id !== "hunt-26-none-elk"),
        tentative: [
          {
            species: "White-tailed Deer",
            zone: "73",
            methods: ["bow"],
            source: "hunt-tentative",
            windows: [["2027-10-01", "2027-10-02"]],
          },
        ],
      },
    });
    const test = new HuntingCalendar(edited, now);
    expect(test.unit(select("Elk", "73", "2026-10-20"))[0].status).toBe("check");
    const result = test.unit(select("White-tailed Deer", "73", "2027-10-01"))[0];
    expect(result.tentative).toHaveLength(1);
    expect(result.status).toBe("check");
    expect(result.seasons.every((s) => !s.current && !s.next)).toBe(true);
  });

  it("handles firearm, township and summer licence exceptions only where they apply", () => {
    const cormorant = query("Double-crested Cormorant", "73", "2026-10-20");
    expect(cormorant.method("muzzle").status).toBe("restricted");
    expect(cormorant.method("rifle").status).toBe("none");
    expect(query("Wolf", "75", "2026-10-20").status).toBe("restricted");
    expect(query("Wolf", "73", "2026-10-20").status).toBe("open");
    expect(query("Coyote", "53B", "2026-10-20").status).toBe("open");
    expect(query("Coyote", "53A", "2026-10-20").status).toBe("restricted");
    expect(query("White-tailed Deer", "77A", "2026-10-20").status).toBe("restricted");
    expect(query("White-tailed Deer", "54", "2026-10-20").status).toBe("restricted");
    expect(query("White-tailed Deer", "50", "2026-10-20").status).toBe("open");
    expect(query("Red Fox", "36", "2026-06-15").method("bow")).toMatchObject({
      yearRound: false,
      current: ["2026-04-01", "2026-06-15"],
      next: ["2026-09-01", "2027-03-31"],
    });
    expect(query("Red Fox", "36", "2026-06-16").method("bow").status).toBe("closed");
    expect(query("Red Fox", "36", "2026-08-31").method("bow").status).toBe("closed");
    expect(query("Red Fox", "36", "2026-09-01").method("bow").status).toBe("open");
    expect(query("Red Fox", "73", "2026-07-10").method("bow")).toMatchObject({
      yearRound: true,
      status: "open",
    });
    expect(query("Skunk", "76A", "2026-07-10").status).toBe("restricted");
    expect(query("Snowshoe Hare", "42", "2026-12-01", { method: "snare", residency: "canada" }).status).toBe(
      "none",
    );
    expect(query("Snowshoe Hare", "73", "2026-12-01", { method: "snare" }).status).toBe("none");
    expect(query("Snowshoe Hare", "25", "2026-12-01", { method: "snare" }).status).toBe("restricted");
  });

  it("does not infer a bird opening or block unrelated methods for an uncertain firearm", () => {
    const birds = query("Ducks", "73", "2026-08-02");
    expect(birds.status).toBe("closed");
    expect(birds.method("muzzle").next).toBeUndefined();
    expect(query("Ducks", "73", "2026-10-22").method("falconry").status).toBe("check");
    expect(query("Ducks", "73", "2026-10-22").method("shotgun").status).toBe("restricted");
    expect(query("Ducks", "73", "2026-10-22").method("bow").status).toBe("open");
    expect(query("Ducks", "73", "2026-12-24").method("shotgun").status).toBe("open");
    expect(query("Ruffed Grouse", "73", "2026-12-24").method("rifle").status).toBe("open");
    const sunday = select("Wild Turkey", "73", "2026-10-25");
    expect(calendar.unit(sunday)[0].seasons.find((s) => s.method === "shotgun")?.status).toBe("restricted");
    const bulletin = guide.bulletin!;
    const held = new HuntingCalendar(
      new Rulebook({
        ...guide,
        bulletin: {
          ...bulletin,
          checks: { ...bulletin.checks, "hunt-sunday": { approved: false, pending: true, checkedAt: null } },
        },
      }),
      now,
    );
    const row = held.unit(sunday)[0];
    expect(row.status).toBe("open");
    expect(row.seasons.find((s) => s.method === "shotgun")?.status).toBe("check");
    expect(row.seasons.find((s) => s.method === "bow")?.status).toBe("open");
    expect(held.unit({ ...sunday, method: "shotgun" })[0].status).toBe("check");
  });

  it("never lists an unverified bird method by borrowing another method's dates in preview", () => {
    const preview = new HuntingCalendar(new Rulebook({ ...guide, bulletin: null }), now);
    for (const date of ["2026-08-02", "2026-10-22", "2027-08-01"]) {
      for (const method of ["muzzle", "falconry"] as const) {
        const q = select("Ducks", "73", date, { method });
        const row = preview.unit(q)[0];
        const season = row.seasons.find((s) => s.method === method)!;
        expect(season.status).toBe("check");
        expect(season.windows).toEqual([]);
        expect([season.current, season.last, season.next, season.change].every((w) => !w)).toBe(true);
        expect(preview.province(q).find((u) => u.zone === "73")?.listed).toBe(0);
      }
    }
    const q = select("Ducks", "73", "2026-10-22", { method: "shotgun" });
    expect(preview.province(q).find((u) => u.zone === "73")).toMatchObject({ listed: 1, status: "check" });
  });

  it("preserves older offline dates and withholds classifications until methods are installed", () => {
    const legacy = new HuntingCalendar(new Rulebook({ ...guide, hunting: file("hunting") }), now);
    const row = legacy.unit(select("Wild Turkey", "73", "2026-10-20"))[0];
    expect(row.status).toBe("check");
    expect(row.reason).toMatch(/Reconnect/);
    expect(row.rules).toHaveLength(3);
    const patch = guide.hunting.rules.map((r) =>
      r.id === "hunt-26-034" ? { ...r, windows: [["2026-04-01", "2026-11-02"]] as typeof r.windows } : r,
    );
    const edited = new HuntingCalendar(
      new Rulebook({ ...guide, hunting: { ...guide.hunting, rules: patch } }),
      now,
    );
    const fox = edited.unit(select("Red Fox", "73", "2026-10-20"))[0];
    expect(fox.seasons.some((s) => s.yearRound)).toBe(false);
  });

  it("keeps a site closure and boundary uncertainty separate from the unit season", () => {
    const q = select("Wild Turkey", "73", "2026-10-20", {
      local: [book.authorities.get("park-hardy-lake")!],
    });
    expect(siteStatus(book, q, now).status).toBe("closed");
    const park = { ...q, local: [book.authorities.get("park-algonquin")!] };
    expect(siteStatus(book, park, now)).toMatchObject({ status: "check", restriction: true });
    expect(siteStatus(book, park, now).text).toMatch(/prohibited/);
    expect(siteStatus(book, q, now + maxAge).status).toBe("check");
    expect(siteStatus(book, { ...q, uncertain: true }, now).status).toBe("check");
    expect(calendar.unit({ ...q, uncertain: true })[0].status).toBe("check");
    expect(calendar.unit(q)[0].status).toBe("open");
  });
});
