import { describe, expect, it } from "vitest";
import {
  applies,
  districtFor,
  limitsFor,
  maxAge,
  recent,
  Rulebook,
  validDate,
} from "../../src/utilities/ontario-outdoors/rules";
import { ontarioToday, type Query } from "../../src/utilities/ontario-outdoors/model";
import { Places } from "../../src/utilities/ontario-outdoors/places";
import { data, fixture, now, q } from "./fixtures";
import { licenceNotes } from "../../src/utilities/ontario-outdoors/results";

const guide = fixture();
const places = new Places(guide, []);
const decide = (patch: Partial<Query> = {}) => guide.decide({ ...q, ...patch }, now);
describe("Ontario rules engine", () => {
  it("pauses geographic results only for relevant map and directory changes", () => {
    const pin: Query = { ...q, point: [-78.85, 44.17] };
    const boundary = fixture({ "region-fmz-17": { pending: true } });
    expect(boundary.decide(pin, now).status).toBe("check");
    expect(boundary.decide(q, now).status).toBe("open");
    expect(boundary.decide({ ...pin, zone: "18" }, now)).toEqual(decide({ ...pin, zone: "18" }));
    const ramp = fixture({ "fishing-access": { pending: true } });
    expect(ramp.decide({ ...pin, accessSite: true }, now).status).toBe("check");
    expect(ramp.decide(pin, now)).toEqual(decide(pin));
    const municipal = fixture({ municipalities: { pending: true } });
    const local = [data.authorities.find((a) => a.kind === "upper")!];
    expect(municipal.decide({ ...pin, local }, now).status).toBe("check");
    expect(municipal.decide(pin, now)).toEqual(decide(pin));
    expect(decide({ ...pin, zone: "1" }).sources).toContain("region-fmz-north");
    const wmu = fixture({ "wmu-map": { pending: true } });
    expect(
      wmu.decide({ ...pin, activity: "hunting", zone: "73", species: "hunting:wild-turkey" }, now).reason,
    ).toContain("awaiting review");
  });
  it("keeps contacts and bylaw links separate from local authorizations", () => {
    const council = data.authorities.filter((a) => a.kind === "municipality" || a.kind === "upper");
    expect(council).toHaveLength(444);
    expect(council.every((a) => a.research?.source && a.contact.startsWith("https://"))).toBe(true);
    for (const area of council.filter((a) => !a.complete && !a.rules.length)) {
      expect(decide({ local: [area] }).status).toBe("local");
    }
    const brock = council.find((a) => a.name === "Brock, Township of")!;
    const rule = brock.rules.find((r) => r.applies.includes("3(z)"))!;
    expect(rule.text).toContain("municipal clerk");
    expect(decide({ local: [brock] }).status).toBe("local");
    const change = fixture({ [rule.source]: { pending: true } });
    expect(change.decide({ ...q, local: [brock] }, now).status).toBe("check");
    expect(change.decide(q, now).status).toBe("open");
    const draft = council.find((a) => a.name === "Killarney, Municipality of")!;
    expect(draft.rules).toHaveLength(0);
    expect(draft.reference).toContain("by-laws-and-policies");
  });
  it("limits municipal signs, harbour rules and trail notices to the relevant place and activity", () => {
    const cambridge = guide.authorities.get("on-cambridge-city-of")!;
    const harbour = guide.authorities.get("on-the-blue-mountains-town-of")!;
    const mono = guide.authorities.get("on-mono-town-of")!;
    const wetland = guide.authorities.get("on-east-gwillimbury-town-of")!;
    const sign = cambridge.rules.find((r) => r.applies.includes("6(m)"))!;
    const limit = harbour.rules.find((r) => r.applies.includes("38.0(10)"))!;
    expect(sign.text).toContain("signs");
    expect(limit.text).toContain("harbour limits");
    const stormwater = wetland.rules.find((r) => r.applies === "Stormwater management ponds")!;
    expect(stormwater.text).toContain("prohibits fishing");
    expect(guide.sources.get(stormwater.source)?.url).toMatch(/eastgwillimbury\.ca\/.*stormwater-management/);
    for (const local of [cambridge, harbour, wetland]) {
      expect(local.complete).toBe(false);
      expect(decide({ local: [local] }).status).toBe("local");
    }
    const changed = fixture({ [sign.source]: { pending: true } });
    expect(changed.decide({ ...q, local: [cambridge] }, now).status).toBe("check");
    expect(changed.decide({ ...q, local: [harbour] }, now).status).toBe("local");
    expect(decide({ local: [mono] }).sources).not.toContain(mono.rules[0].source);
    expect(
      decide({ activity: "hunting", zone: "80", species: "hunting:wild-turkey", local: [mono] }).sources,
    ).toContain(mono.rules[0].source);
  });
  it("keeps December licence summaries and the 2027 digital tag date separate", () => {
    const text = (date: string, activity: Query["activity"]) => licenceNotes({ ...q, date, activity }).join(" ");
    expect(text("2026-12-09", "fishing")).not.toContain("FishHuntON");
    expect(text("2026-12-10", "fishing")).toContain("FishHuntON");
    expect(text("2026-12-10", "hunting")).toContain("small game licence");
    expect(text("2026-12-31", "hunting")).not.toContain("digital tag");
    expect(text("2027-01-01", "hunting")).toContain("digital tag");
    expect(text("2027-01-01", "fishing")).not.toContain("digital tag");
  });
  it("applies explicit park prohibitions only to the named parks and activity", () => {
    for (const id of ["park-gibson-river", "park-hardy-lake", "park-short-hills"]) {
      const park = guide.authorities.get(id)!;
      const source = id + "-alerts";
      const selection = {
        activity: "hunting" as const,
        species: "hunting:ruffed-grouse",
        zone: "46",
        date: "2026-11-12",
        local: [park],
      };
      expect(decide(selection).status).toBe("closed");
      expect(decide(selection).sources).toContain(source);
      expect(decide({ local: [park] }).sources).not.toContain(source);
      expect(fixture({ [source]: { pending: true } }).decide({ ...q, ...selection }, now).status).toBe("check");
    }
  });
  it("keeps park access schedules separate from season decisions and scopes changes to affected places", () => {
    const rules = data.authorities.flatMap((a) => a.rules);
    expect(rules.filter((r) => r.source === "park-general" && r.applies.includes("Schedule 1, item"))).toHaveLength(
      95,
    );
    expect(rules.filter((r) => r.source === "park-wilderness")).toHaveLength(7);
    expect(rules.filter((r) => r.source === "ca-conduct" && r.activity === "fishing")).toHaveLength(36);
    expect(
      rules
        .filter((r) => ["park-general", "park-wilderness", "ca-conduct"].includes(r.source))
        .every((r) => r.effect === "note"),
    ).toBe(true);
    const park = guide.authorities.get("park-quetico")!;
    const fresh = decide({ local: [park] });
    expect(fresh.sources).toEqual(expect.arrayContaining(["park-general", "park-wilderness", "parks-notices"]));
    const changed = fixture({ "park-wilderness": { pending: true } });
    expect(changed.decide({ ...q, local: [park] }, now).status).toBe("check");
    expect(changed.decide(q, now)).toEqual(guide.decide(q, now));
    const algonquin = guide.authorities.get("park-algonquin")!;
    expect(
      algonquin.rules.find((r) => r.source === "park-general" && r.applies.endsWith("item 5"))?.text,
    ).toContain("Opeongo");
    expect(algonquin.rules.some((r) => r.source === "park-wilderness")).toBe(false);
  });
  it("matches the 2026 notices including retired limits and exceptions during a zone closure", () => {
    const perch = decide({ zone: "6", species: "fishing:yellow-perch", links: ["w125208899"], exactReach: true });
    expect(perch.rules.flatMap((r) => limitsFor(r, "sport"))).toEqual(["S - 50"]);
    expect(perch.rules.find((r) => r.link)?.source).toBe("fish-notices");
    const closed = { zone: "3", species: "fishing:rainbow-trout" };
    expect(decide(closed).status).toBe("closed");
    const swallow = guide.data.fishing.rules.find((r) => r.zone === "3" && r.area?.startsWith("Swallow Lake"))!;
    expect(
      decide({ ...closed, links: [swallow.link!], exactReach: true }).active.some((r) => r.mode === "open"),
    ).toBe(true);
    const pike = decide({ zone: "14", species: "fishing:northern-pike" });
    const c = limitsFor(pike.rules[0], "conservation");
    expect(c).toHaveLength(2);
    expect(c.some((l) => l.startsWith("Possession limit C"))).toBe(true);
    expect(c.join(" ")).not.toMatch(/S -/);
  });
  it("shows Aurora Trout seasons, sanctuary closures and known source conflicts", () => {
    const aurora = {
      zone: "10",
      species: "fishing:aurora-trout",
      date: "2026-08-01",
      links: ["s319532814"],
      exactReach: true,
    };
    expect(decide({ ...aurora, date: "2026-07-31" }).status).toBe("closed");
    expect(decide({ ...aurora, date: "2026-10-16" }).status).toBe("closed");
    expect(decide(aurora).active.map((r) => r.limits)).toEqual([["S - 1", "C - 0"]]);
    expect(guide.waters.get("17-3861-51468")?.links).toContain("s319532814");
    expect(places.all.get("reach:s107035793")?.point).toBeUndefined();
    expect(decide({ ...aurora, links: ["s107035793"] }).reason).toContain("longitude");
    const hold = { zone: "18", species: "fishing:muskellunge" };
    expect(decide(hold).status).toBe("check");
    expect(decide(hold).reason).toContain("minimum size");
    expect(fixture({ "order-17": { pending: true } }).decide(q, now).status).toBe("check");
    expect(places.referencedAreas(places.all.get("water:17-7048-50649"), []).map((a) => a.id)).toContain(
      "park-algonquin",
    );
  });
  it("keeps an access site distinct from water rules and searchable by type", () => {
    const ramp = places.search("Scugog Island boat launch", "fishing")[0];
    expect(ramp.type).toBe("access");
    expect(ramp.links).toBeUndefined();
    expect(places.nearby(ramp.point!, "fishing", 1, true)[0].item.key).toBe(ramp.key);
    expect(places.nearby(ramp.point!, "fishing").every((p) => p.item.type !== "access")).toBe(true);
  });
  it("pauses a location lookup when a boundary source changes without pausing a general season", () => {
    const waiting = fixture({ "municipality-map": { pending: true } });
    const result = waiting.decide({ ...q, point: [-78.857241, 44.183435] }, now);
    expect(result.status).toBe("check");
    expect(result.reason).toMatch(/source changed/i);
    expect(waiting.decide(q, now).status).toBe("open");
  });
  it("distinguishes Ontario water IDs, named areas and unconfirmed sanctuary matches", () => {
    const areas = (key: string) => places.referencedAreas(places.all.get(key), []).map((r) => r.id);
    expect(areas("water:17-6079-48096")).toContain("on-oakville-town-of");
    expect(areas("water:17-6354-47823")).not.toContain("on-oakville-town-of");
    expect(areas("reach:s107035800")).toContain("park-killarney");
    const river = places.all.get("water:17-7167-48696")!;
    expect(areas(river.key)).toContain("on-port-hope-municipality-of");
    expect(
      places
        .similarSanctuaries(river)
        .map((x) => x.id)
        .sort(),
    ).toEqual(["s107035352", "s320590523"]);
    expect(places.lookup(river, "fishing").areas).toEqual([]);
    expect(river.links).not.toContain("s320590523");
  });
  it("combines federal eligibility, summer licence boundaries and special administration", () => {
    const crane = {
      activity: "hunting" as const,
      zone: "42",
      date: "2026-09-13",
      species: "hunting:sandhill-crane",
    };
    expect(decide({ ...crane, residency: "visitor" }).status).toBe("closed");
    expect(decide({ ...crane, residency: "canada" }).status).toBe("restricted");
    const fox = { ...crane, zone: "36", species: "hunting:red-fox" };
    expect(decide({ ...fox, date: "2026-06-15" }).status).toBe("open");
    for (const date of ["2026-06-16", "2026-08-31"]) expect(decide({ ...fox, date }).status).toBe("restricted");
    expect(decide({ ...fox, date: "2026-09-01" }).status).toBe("open");
    expect(decide({ ...crane, zone: "93C", species: "hunting:white-tailed-deer" }).status).toBe("check");
    expect(places.search("WMU 69A-2", "hunting")[0].id).toBe("69A2");
  });
  it("keeps inclusive civil dates through Ontario daylight changes and leap years", () => {
    expect(ontarioToday(new Date("2026-07-02T03:59:59.999Z"))).toBe("2026-07-01");
    expect(ontarioToday(new Date("2026-07-02T04:01:00Z"), [-94, 48])).toBe("2026-07-01");
    expect(ontarioToday(new Date("2026-12-02T05:00:00Z"), [-94, 48])).toBe("2026-12-02");
    expect(validDate("2028-02-29")).toBe(true);
    for (const value of ["", "2026-02-29", "2026-10-32", "2026-5-3"]) expect(validDate(value)).toBe(false);
    expect(decide({ date: "2026-05-08" }).status).toBe("closed");
    expect(decide({ date: "2026-05-09" }).status).toBe("open");
    expect(decide({ date: "2026-11-15" }).status).toBe("open");
    expect(decide({ date: "2026-11-16" }).status).toBe("closed");
  });
  it("handles combined species, licence-specific retention and two bass periods", () => {
    expect(decide({ species: "fishing:sauger" }).status).toBe("open");
    expect(limitsFor(decide().rules[0], "conservation")).toEqual([
      "C - 1, must be between 35 - 50 cm (13.8 - 19.7 in.)",
    ]);
    expect(decide({ species: "fishing:muskellunge", licence: "conservation" }).status).toBe("release");
    expect(decide({ species: "fishing:muskellunge", licence: "sport" }).status).toBe("open");
    const bass = { zone: "20", species: "fishing:largemouth-bass" };
    expect(decide({ ...bass, date: "2026-05-10" }).status).toBe("release");
    expect(decide({ ...bass, date: "2026-05-11" }).status).toBe("closed");
    expect(decide({ ...bass, date: "2026-06-20" }).status).toBe("open");
    for (const r of decide(bass).rules) {
      expect(r.requirements.join()).toContain("bass species combined");
      expect(r.requirements.join()).not.toContain("Trout");
    }
    expect(decide({ species: "fishing:atlantic-salmon", zone: "19" }).rules[0].requirements.join()).toContain(
      "Trout",
    );
  });
  it("reads the named exception, never infers a reach from a lake pin, and keeps methods separate", () => {
    const lake = guide.waters.get("17-6715-48930")!;
    expect(lake.name).toBe("Lake Scugog");
    expect(lake.links).toContain("w125209619");
    expect(decide({ links: lake.links, point: lake.point! }).status).toBe("local");
    expect(decide({ links: ["w125209619"], exactReach: true }).status).toBe("closed");
    expect(
      decide({
        zone: "16",
        species: "fishing:northern-pike",
        links: ["s107036053"],
        exactReach: true,
        date: "2026-09-15",
      }).status,
    ).toBe("restricted");
    expect(
      decide({ zone: "2", species: "fishing:lake-trout", links: ["w125208723"], residency: "visitor" }).rules.some(
        (r) => r.kind === "visitor",
      ),
    ).toBe(true);
    expect(
      decide({ zone: "2", species: "fishing:lake-trout", links: ["w125208723"], residency: "canada" }).rules.some(
        (r) => r.kind === "visitor",
      ),
    ).toBe(false);
    expect(decide({ zone: "10", species: "fishing:bowfin" }).status).toBe("check");
    expect(
      decide({
        zone: "10",
        species: "fishing:brook-trout",
        links: ["w125208369"],
        exactReach: true,
        date: "2026-04-07",
      }).status,
    ).toBe("closed");
  });
  it("prioritizes named periods over general dates in both directions", () => {
    const lake = { zone: "11", species: "fishing:atlantic-salmon", links: ["w125209333"], exactReach: true };
    expect(decide({ ...lake, date: "2026-06-20" }).active.map((r) => r.kind)).toEqual(["water"]);
    expect(decide({ ...lake, date: "2026-06-21" }).status).toBe("local");
    expect(decide({ ...lake, date: "2026-06-27" }).status).toBe("closed");
    expect(decide({ ...lake, date: "2026-06-21", links: [] }).status).toBe("closed");
    const buck = {
      zone: "15",
      species: "fishing:lake-trout",
      links: ["w125208266"],
      exactReach: true,
      date: "2026-01-15",
    };
    expect(decide(buck).active).toHaveLength(0);
    expect(decide(buck).status).toBe("closed");
    expect(decide({ ...buck, links: [] }).status).toBe("open");
  });
  it("shows the dates but withholds status at expiry, failed review, future timestamp or missing evidence", () => {
    expect(guide.decide(q, now + maxAge - 1).status).toBe("open");
    for (const stale of [
      guide.decide(q, now + maxAge),
      guide.decide(q, now - 1),
      new Rulebook(data).decide(q, now),
      decide({ date: "2027-01-01" }),
      fixture({ "fish-notices": { approved: false } }).decide(q, now),
    ]) {
      expect(stale.status).toBe("check");
      expect(stale.rules[0].windows).toEqual([["2026-05-09", "2026-11-15"]]);
    }
    expect(recent({ approved: true, pending: false, checkedAt: NaN }, now)).toBe(false);
    const changed = fixture({ "fmz-17": { pending: true } });
    expect(changed.decide(q, now).status).toBe("check");
    expect(changed.decide({ ...q, zone: "19" }, now).status).toBe("open");
    expect(fixture({ "fish-orders": { pending: true } }).decide({ ...q, zone: "19" }, now).status).toBe("check");
    expect(decide({ uncertain: true }).status).toBe("local");
    const town = guide.authorities.get("on-toronto-city-of")!;
    expect(decide({ local: [town] }).status).toBe("local");
    const localChanged = fixture({ [town.rules[0].source]: { pending: true } });
    expect(localChanged.decide({ ...q, local: [town] }, now).status).toBe("check");
    expect(localChanged.decide(q, now).status).toBe("open");
    const contact = guide.authorities.get("on-chatham-kent-municipality-of")!;
    const candidate = contact.research!.source!;
    const waiting = fixture({ [candidate]: { approved: false, pending: true, previouslyReviewed: false } });
    expect(waiting.decide({ ...q, local: [contact] }, now).status).toBe("local");
    const review = fixture({ [candidate]: { approved: false, pending: true, previouslyReviewed: true } });
    expect(review.decide({ ...q, local: [contact] }, now).status).toBe("check");
  });
  it("keeps subunits and federal district splits distinct across calendar years", () => {
    expect(applies("69A,72-75", "69A3")).toBe(true);
    expect(applies("69A1", "69A2")).toBe(false);
    expect(applies("67-69", "69B")).toBe(true);
    expect(applies("7", "70")).toBe(false);
    expect(districtFor("26")).toBeNull();
    expect(districtFor("26", [-83, 52])).toBe("Hudson–James Bay");
    expect(districtFor("1D", [-84, 50])).toBe("Northern");
    expect(districtFor("25", [-83.75, 51])).toBeNull();
    const ducks = { activity: "hunting" as const, species: "hunting:ducks", zone: "25", date: "2026-10-02" };
    expect(decide(ducks).status).toBe("local");
    expect(decide({ ...ducks, zone: "69A1", date: "2027-01-10" }).active.length).toBeGreaterThan(0);
    expect(decide({ ...ducks, zone: "69A1", date: "2027-01-11" }).status).toBe("closed");
    expect(decide({ ...ducks, zone: "69A1", date: "2026-07-31" }).status).toBe("check");
    const grouse = {
      activity: "hunting" as const,
      species: "hunting:ruffed-grouse",
      zone: "16A",
      date: "2027-03-31",
    };
    expect(decide(grouse).status).toBe("open");
    expect(decide({ ...grouse, date: "2027-04-01" }).status).toBe("check");
    expect(decide({ ...grouse, zone: "51" }).status).toBe("check");
  });
  it("indexes every unit and municipality and finds bilingual names, unsited exceptions and coordinates locally", () => {
    expect(guide.units.hunting).toHaveLength(151);
    expect(places.labels.fishing).toHaveLength(20);
    expect(places.labels.hunting).toHaveLength(49);
    expect(new Set(places.labels.hunting.flatMap((d) => d.zones))).toEqual(new Set(guide.units.hunting));
    expect(places.candidates(places.search("Lambton, County of", "hunting")[0])).toContain("93C");
    expect(places.search("lac Scugog", "fishing").some((p) => p.label === "Lake Scugog")).toBe(true);
    expect(places.search("Lake #65 Valin", "fishing").some((p) => p.id === "w125209216")).toBe(true);
    expect(places.search("WMU69A1", "hunting")[0].id).toBe("69A1");
    expect(places.search("44.18, -78.8", "fishing")[0].point).toEqual([-78.8, 44.18]);
    expect(places.lookup(places.search("44.18, -78.8", "fishing")[0], "fishing").zones).toEqual([]);
    expect(data.authorities.filter((a) => a.kind === "municipality" || a.kind === "upper")).toHaveLength(444);
    expect(data.authorities.every((a) => a.contact.startsWith("https://"))).toBe(true);
  });
});
