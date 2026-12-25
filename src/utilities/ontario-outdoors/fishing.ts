import type { Filters } from "./library";
import { fmz5VisitorDefaults, matches, speciesFor, type Rule, type Status } from "./model";
import { inWindow, limitsFor, Rulebook, validDate } from "./rules";
import { dayAfter, dayBefore, reviewState, verification, type Review } from "./hunting";

export type FishingMethod = "water" | "ice";
export type FishStatus = Exclude<Status, "local">;
export type Licence = Filters["licence"];
export interface FishSelection extends Pick<Filters, "residency" | "species" | "licence"> {
  date: string;
  method: FishingMethod;
  zone: string;
  /** Only explicit whole-water associations or a confirmed legal description. */
  links?: string[];
  uncertain?: boolean;
}
export interface FishPeriod {
  from: string;
  through: string;
  schedule: FishStatus;
  reason: string;
  limits: Record<Licence, string[]>;
  requirements: string[];
  sportWarning?: string;
}
export interface FishResult extends FishPeriod {
  key: string;
  name: string;
  status: FishStatus;
  review: Review;
  sources: string[];
  rules: Rule[];
  periods: FishPeriod[];
  next?: FishPeriod;
  nextOpen?: FishPeriod;
  last?: FishPeriod;
}
export interface FishZone {
  zone: string;
  schedule: FishStatus;
  review: Review;
  open: number;
  release: number;
  restricted: number;
  closed: number;
  check: number;
  listed: number;
  selected?: FishResult;
}
export const fishLabels: Record<FishStatus, string> = {
  open: "Open by date",
  release: "Catch and release",
  restricted: "Conditional",
  closed: "Closed by date",
  none: "No season",
  check: "Needs confirmation",
};
export const angling = (s: FishStatus) => s === "open" || s === "release" || s === "restricted";
const unique = (list: string[]) => Array.from(new Set(list));
const noLimits = () => ({ sport: [] as string[], conservation: [] as string[] });
const zero = /^(?:Possession limit\s+)?[SC]\s*[-–:]\s*0\b/i;
const quota = /^(?:Possession limit\s+)?[SC]\s*[-–:]\s*\d+/i;
const pickerel = "fishing:walleye";
const shared = (r: Rule) => r.species === "All species";
const seasonOf = (r: Rule, year: number) =>
  r.year === year || (!r.year && (!r.windows.length || r.windows.some(([a]) => a.startsWith(String(year)))));

// Gear provisions in the workbook are sometimes repeated on individual species
// rows. A one-line ice restriction on a lake also applies to its other species.
const generalGear = (text: string) =>
  !/while angling for lake trout/i.test(text) &&
  /only one line|live fish may not|use live fish|fish or fish parts|^two lines may|no person shall use stringers|barbless hook|artificial lures|for any species|baitfish less than|possess any live fish|in a livewell|smelt may be used|^no angling at night/i.test(
    text,
  );
function methodText(text: string, method: FishingMethod) {
  if (method === "water" && /through (?:the )?ice/i.test(text)) {
    return text
      .split(/(?<=\.)\s+/)
      .filter((s) => !/through (?:the )?ice/i.test(s))
      .join(" ");
  }
  return method === "ice" && /open water/i.test(text) ? "" : text;
}

// Resolve the dated size/retention clauses in the two annual tables. A quota
// can continue after its size condition ends. An expired zero cap cannot.
function datedLimit(value: string, date: string, alternatives: boolean) {
  const md = date.slice(5);
  const summer = md >= "07-01" && md <= "11-30";
  const basic = () =>
    (value.match(quota)?.[0] ?? value) + (value.match(/\s+\((?:Daily|Possession)[^()]+Limit\)$/i)?.[0] ?? "");
  if (/\bJuly 1\s*-\s*Nov\.? 30/i.test(value)) return summer ? value : "";
  if (/\bJan(?:\.|uary)? 1 (?:-|to) June 30/i.test(value)) {
    if (md <= "06-30" || (md >= "12-01" && /Dec\.? 1 /i.test(value))) return value;
    return zero.test(value) || alternatives ? "" : basic();
  }
  if (/from Sept\.? 1 - Sept\.? 30/i.test(value) && !md.startsWith("09-")) return basic();
  if (/from Mar\.? 1 - June 15/i.test(value) && (md < "03-01" || md > "06-15")) return basic();
  return value;
}

function applicableLimits(rows: Rule[], day: string, licence: Licence) {
  const result: string[] = [];
  for (const r of rows) {
    const limits = limitsFor(r, licence);
    const alternatives = limits.some((v) => /July 1\s*-\s*Nov/i.test(v));
    for (const l of limits) {
      const value = datedLimit(l, day, alternatives);
      if (value) result.push(value);
    }
  }
  return unique(result);
}

function retention(rows: Rule[], zone: Rule[], day: string, licence: Licence) {
  const specific = rows.filter((r) => r.link && r.kind !== "visitor");
  const visitors = rows.filter((r) => r.kind === "visitor");
  const water = applicableLimits(specific, day, licence);
  const visitor = applicableLimits(visitors, day, licence);
  // An extension can be open while its parent zone period is inactive.
  const general = zone.filter((r) => inWindow(r, day));
  let fallback = applicableLimits(general.length ? general : zone, day, licence);
  // A local size-only rule replaces the general size clause, not the quota.
  if (
    specific.some((r) =>
      r.requirements.some((t) => /^(?:Must be|None between|Not more than|Only \d)/i.test(t)),
    )
  ) {
    fallback = fallback.map((value) => value.match(quota)?.[0] ?? value);
  }
  if (water.some((l) => zero.test(l))) return water;
  if (visitor.length) {
    // A visitor daily cap can accompany a stricter named-water slot.
    if (water.length && visitors.every((r) => r.link === fmz5VisitorDefaults.lakeTrout))
      return water.some((l) => /daily|one day/i.test(l))
        ? water
        : unique([...visitor.filter((l) => /daily/i.test(l)), ...water]);
    return visitor;
  }
  return water.length ? water : fallback;
}

// Equivalent reach descriptions in separate visitor and all-angler tables.
const equivalents: Record<string, string> = { s107035357: "w125209619" };
for (const [general, visitor] of [
  ["w125208827", "w125208777"],
  ["w125208828", "w322135950"],
  ["w125432051", "w125208849"],
  ["w125208844", "w322135988"],
  ["w125208796", "w322135938"],
  ["w125208822", "w322122313"],
  ["w125208837", "w322135959"],
  ["w125208784", "w322135853"],
  ["w125208787", "w322135873"],
]) {
  equivalents[general] = visitor;
  equivalents[visitor] = general;
}
for (const link of ["w125208780", "w125208801", "w125208807", "w125208811", "w125208813", "w125208840"])
  equivalents[link] = "w322135988";
export function fishLinks(book: Rulebook, water?: string, section?: string): string[] {
  const links = new Set(water ? book.waters.get(water)?.whole : []);
  if (section) links.add(section);
  for (const link of [...links]) if (equivalents[link]) links.add(equivalents[link]);
  return Array.from(links);
}

function legalRows(book: Rulebook, q: FishSelection) {
  const links = new Set(q.links);
  const rows = book
    .zoneRules("fishing", q.zone)
    .filter((r) => r.kind !== "other" && (r.kind !== "visitor" || q.residency === "visitor"));
  if (q.zone === "5" && q.residency === "visitor") {
    links.add(fmz5VisitorDefaults.lakeTrout); // All waters, lake trout
    if (
      !rows.some(
        (r) =>
          r.link &&
          links.has(r.link) &&
          (r.area?.startsWith("Shoal Lake") || (r.kind === "visitor" && matches(r, pickerel))),
      )
    )
      links.add(fmz5VisitorDefaults.walleyeSauger); // FMZ 5's residual walleye and sauger table
  }
  return rows.filter((r) => !r.link || links.has(r.link));
}

function periodFor(
  rows: Rule[],
  gear: string[],
  day: string,
  q: FishSelection,
): Omit<FishPeriod, "from" | "through"> {
  const active = rows.filter((r) => r.mode === "inherit" || inWindow(r, day));
  const general = rows.filter((r) => !r.link);
  const specific = rows.filter((r) => r.link && !shared(r) && r.kind !== "visitor" && r.mode === "open");
  const periods = specific.length ? specific : general.filter((r) => r.mode === "open");
  const closure = active.find((r) => r.mode === "closed" && (r.link || !specific.length));
  const conditions = active.filter((r) => r.mode === "restricted");
  const requirements = unique(
    [
      ...general.flatMap((r) => r.requirements),
      ...active.filter((r) => r.link).flatMap((r) => r.requirements),
      ...gear,
    ]
      .filter(
        (text) =>
          q.residency === "visitor" ||
          !/non-Canadian residents need a free special tag|on board the vessel than the daily limit/i.test(
            text,
          ),
      )
      .map((s) => methodText(s, q.method))
      .filter(Boolean),
  );
  const answer = (schedule: FishStatus, reason: string, limits = noLimits()) => ({
    schedule,
    reason,
    limits,
    requirements,
  });
  const conflict = rows.find((r) => r.review && !r.resolved);
  // FMZ 18 (minimum size) and FMZ 19 (Sport quota) have matching
  // C-0 and season dates in the summary and order. Keep the disputed
  // Sport value out of both panels, even for a Conservation user.
  const sportOnly =
    conflict &&
    ((conflict.zone === "18" && conflict.species === "Muskellunge") ||
      (conflict.zone === "19" && conflict.species === "Atlantic Salmon"));
  if (conflict && !sportOnly) return answer("check", conflict.review!);
  if (rows.some((r) => r.mode === "unknown"))
    return answer("check", "The dates in this entry need clarification from the ministry.");
  if (closure)
    return answer(
      "closed",
      closure.kind === "sanctuary"
        ? "Fish sanctuary in effect. No fishing in this section."
        : shared(closure)
          ? "All fishing is closed here."
          : "A published closure covers this species.",
    );
  if (!periods.length)
    return answer("none", "No angling season is listed for this species in the selected waters.");
  const open = periods.filter((r) => inWindow(r, day));
  if (!open.length) return answer("closed", "Outside the listed angling season.");
  const limits = {
    sport: retention(active, general, day, "sport"),
    conservation: retention(active, general, day, "conservation"),
  };
  if (
    sportOnly &&
    !active.some(
      (r) =>
        r.link &&
        !shared(r) &&
        (r.limits.some((limit) => /^S/i.test(limit)) ||
          r.requirements.some((t) => /^Must be greater than/i.test(t))),
    )
  ) {
    limits.sport = [];
    const warning = conflict.review!;
    return {
      ...answer(
        q.licence === "sport" ? "check" : "release",
        q.licence === "sport" ? warning : "Release immediately. The Conservation limit is zero.",
        limits,
      ),
      sportWarning: warning,
    };
  }
  const selected = limits[q.licence];
  if (!selected.length)
    return answer("restricted", "This entry does not specify a retention limit for your licence.", limits);
  if (conditions.length) return answer("restricted", conditions.map((r) => r.season).join(" · "), limits);
  if (
    selected.some((l) => /except for tag/i.test(l)) ||
    active.some((r) => r.conditional) ||
    requirements.some((t) => /special tag|tag is required/i.test(t))
  )
    return answer("restricted", "Additional tag or eligibility conditions apply.", limits);
  if (selected.some((l) => zero.test(l)))
    return answer(
      "release",
      "The selected licence allows no retention. Release the fish immediately.",
      limits,
    );
  return answer("open", "A listed angling season covers this date.", limits);
}

function timeline(rows: Rule[], q: FishSelection, key: string, from: string, through: string) {
  const relevant = rows.filter((r) => matches(r, key));
  const result: FishPeriod[] = [];
  const boundaries = new Set<string>([from, dayAfter(through)]);
  for (const r of relevant) {
    for (const [a, b] of r.windows) {
      boundaries.add(a);
      boundaries.add(dayAfter(b));
    }
    if (r.limits.some((l) => /\b(?:Jan\.|January|July|Mar\.|Sept\.)/i.test(l))) {
      const year = r.year ?? Number(from.slice(0, 4));
      for (const md of ["03-01", "06-16", "07-01", "09-01", "10-01", "12-01"])
        boundaries.add(year + "-" + md);
    }
  }
  for (let year = Number(from.slice(0, 4)) + 1; year <= Number(through.slice(0, 4)); year++)
    boundaries.add(year + "-01-01");
  const dates = [...boundaries].sort();
  let signature = "";
  for (let i = 0; i < dates.length - 1; i++) {
    const date = dates[i];
    const year = Number(date.slice(0, 4));
    const annual = relevant.filter((r) => seasonOf(r, year));
    const gear = rows
      .filter((r) => r.link && seasonOf(r, year) && !matches(r, key))
      .flatMap((r) => r.requirements.filter(generalGear));
    const value = periodFor(annual, gear, date, q);
    const next = JSON.stringify(value);
    const end = dayBefore(dates[i + 1]);
    if (signature === next) result.at(-1)!.through = end;
    else result.push({ ...value, from: date, through: end });
    signature = next;
  }
  return result;
}

export class FishingCalendar {
  constructor(
    readonly book: Rulebook,
    readonly now: number,
  ) {}

  zone(q: FishSelection): FishResult[] {
    const { book } = this;
    const { from, through } = book.data.fishing;
    const all = legalRows(book, q);
    const year = Number(q.date.slice(0, 4));
    const annual = all.filter((r) => seasonOf(r, year));
    const names = new Set(all.flatMap(speciesFor));
    const sources = unique([
      ...book.common.fishing.filter(
        (id) =>
          id !== (year === 2026 ? "fish-pdf-2027" : "fish-pdf") && (q.method === "ice" || id !== "fish-ice"),
      ),
      "fmz-" + q.zone,
      "order-" + q.zone,
    ]);
    const review = verification(book, sources, this.now);
    const result: FishResult[] = [];
    for (const [key, name] of book.species.fishing) {
      if (q.species ? q.species !== key : !names.has(name)) continue;
      const rules = annual.filter((r) => matches(r, key));
      const periods = timeline(all, q, key, from, through);
      const current = periods.find((p) => p.from <= q.date && p.through >= q.date);
      const error =
        !current || !validDate(q.date)
          ? "Choose a date within the published fishing guide."
          : !book.units.fishing.includes(q.zone)
            ? "Choose a fisheries management zone."
            : q.uncertain
              ? "Confirm the FMZ boundary before using this calendar."
              : review === "held"
                ? "A fishing update could not be verified. These dates are from the saved edition."
                : review === "changed"
                  ? "A previously reviewed fishing source changed. The prior dates are shown below."
                  : "";
      const schedule = error ? "check" : current!.schedule;
      const next = periods.find((p) => p.from > q.date);
      result.push({
        ...(current ?? { from, through, limits: noLimits(), requirements: [] }),
        key,
        name,
        sources,
        review,
        rules,
        schedule,
        reason: error || current!.reason,
        status: review === "verified" ? schedule : "check",
        periods,
        next: error ? undefined : next,
        nextOpen: error ? undefined : periods.find((p) => p.from > q.date && angling(p.schedule)),
        last: periods.findLast((p) => p.through < q.date && angling(p.schedule)),
      });
    }
    return result;
  }

  province(q: Omit<FishSelection, "links" | "zone" | "uncertain">): FishZone[] {
    return this.book.units.fishing.map((zone) => {
      const rows = this.zone({
        zone,
        date: q.date,
        licence: q.licence,
        method: q.method,
        residency: q.residency,
        species: q.species,
      });
      const count = (s: FishStatus) => rows.filter((r) => r.schedule === s).length;
      const priority: FishStatus[] = ["open", "release", "restricted", "check", "closed", "none"];
      return {
        zone,
        schedule: priority.find((s) => count(s)) ?? "none",
        review: reviewState(rows),
        open: count("open"),
        release: count("release"),
        restricted: count("restricted"),
        closed: count("closed"),
        check: count("check"),
        listed: rows.filter((r) => angling(r.schedule)).length,
        selected: q.species ? rows[0] : undefined,
      };
    });
  }
}
