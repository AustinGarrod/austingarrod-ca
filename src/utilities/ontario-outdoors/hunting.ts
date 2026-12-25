import type { Filters } from "./library";
import {
  type Authority,
  type Hunting,
  type Method,
  type Point,
  type Rule,
  type Span,
  type Status,
  methods,
  speciesId,
} from "./model";
import { applies, districtFor, inWindow, localRules, recent, Rulebook, validDate } from "./rules";

export interface HuntSelection {
  zone: string;
  date: string;
  residency: Filters["residency"];
  species: string;
  method: Method | "";
  point?: Point;
  local?: Authority[];
  uncertain?: boolean;
}

export type HuntStatus = Extract<Status, "open" | "restricted" | "closed" | "none" | "check">;
export type Review = "verified" | "unreviewed" | "expired" | "changed" | "held";
export type Issue =
  | "outside"
  | "boundary"
  | "missing"
  | "legacy"
  | "special"
  | "district"
  | "method"
  | "gap"
  | "changed"
  | "held";
interface Assessment {
  /** A current decision still requires every applicable source to pass its checks. */
  status: HuntStatus;
  /** The published calendar can answer a date question before the first review. */
  schedule: HuntStatus;
  review: Review;
  issue?: Issue;
}
export interface MethodSeason extends Assessment {
  method: Method;
  reason: string;
  windows: Span[];
  current?: Span;
  next?: Span;
  last?: Span;
  yearRound: boolean;
  change?: string;
}
export interface HuntResult extends Assessment {
  key: string;
  name: string;
  reason: string;
  federal: boolean;
  from: string;
  through: string;
  sources: string[];
  rules: Rule[];
  seasons: MethodSeason[];
  tentative: NonNullable<Hunting["tentative"]>;
}
export interface UnitSummary extends Assessment {
  zone: string;
  open: number;
  restricted: number;
  check: number;
  listed: number;
  transition?: MethodSeason;
}

export const gun = (m: Method) => m === "rifle" || m === "shotgun" || m === "muzzle" || m === "air";
const resident = (r: Pick<Rule, "resident">, who: HuntSelection["residency"]) =>
  !r.resident || r.resident === (who === "ontario" ? "resident" : "visitor");
export const sunday = (date: string) => new Date(date + "T12:00:00Z").getUTCDay() === 0;
const days = new Map<string, string>();
export function dayAfter(date: string): string {
  let next = days.get(date);
  if (!next) {
    next = new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
    days.set(date, next);
  }
  return next;
}
export function dayBefore(date: string) {
  return new Date(Date.parse(date) - 86400000).toISOString().slice(0, 10);
}

// Windows are inclusive civil dates. Union the effective periods, leaving
// the original rows intact for limits, simultaneous opportunities and codes.
export function calendarWindows(rows: Rule[]): Span[] {
  let result: Span[] = [];
  const spans = rows
    .filter((r) => r.mode === "open" || r.mode === "restricted")
    .flatMap((r) => r.windows)
    .sort(([a], [b]) => a.localeCompare(b));
  for (const [a, b] of spans) {
    const prev = result.at(-1);
    if (!prev || dayAfter(prev[1]) < a) result.push([a, b]);
    else if (prev[1] < b) prev[1] = b;
  }
  for (const row of rows) {
    if (row.mode !== "closed") continue;
    if (!row.windows.length) return [];
    for (const [start, end] of row.windows) {
      const rest: Span[] = [];
      for (const [a, b] of result) {
        if (end < a || start > b) rest.push([a, b]);
        else {
          if (start > a) rest.push([a, dayBefore(start)]);
          if (end < b) rest.push([dayAfter(end), b]);
        }
      }
      result = rest;
    }
  }
  return result;
}

export function reviewState(rows: { review: Review }[]): Review {
  for (const state of ["held", "changed", "expired", "unreviewed"] as const)
    if (rows.some((r) => r.review === state)) return state;
  return "verified";
}

function combined(rows: Assessment[]): Assessment {
  const best = (key: "status" | "schedule"): HuntStatus => {
    for (const value of ["open", "restricted", "check", "closed"] as const)
      if (rows.some((r) => r[key] === value)) return value;
    return rows.length ? "none" : "check";
  };
  const schedule = best("schedule");
  return {
    status: best("status"),
    schedule,
    review: reviewState(rows),
    issue: schedule === "check" ? rows.find((r) => r.issue)?.issue : undefined,
  };
}
export function selectedMethods(item: HuntResult, method: HuntSelection["method"]) {
  return item.seasons.filter((s) => !method || s.method === method);
}

// Keep the first comparison distinct from a change to a previously reviewed rule.
// A successful download alone can never promote a calendar entry to verified.
export function verification(book: Rulebook, ids: string[], now: number): Review {
  if (book.data.bulletin?.held) return "held";
  const health = book.health(ids, now);
  if (health.fresh) return "verified";
  if (health.pending) return "changed";
  const expired = ids.some((id) => {
    const check = book.data.bulletin?.checks[id];
    return check?.approved && !recent(check, now);
  });
  return expired ? "expired" : "unreviewed";
}

const issueReason: Record<Issue, string> = {
  outside: "The selected date is outside this edition.",
  boundary: "Confirm the WMU and legal boundary at this point.",
  missing: "No entry covers this selection.",
  legacy: "Reconnect to install the method guide.",
  special: "Special administration or an unresolved rule. Confirm dates and eligibility with the ministry.",
  district: "This WMU spans federal districts. Pin the exact location to identify the district.",
  changed: "A source change is awaiting review. The dates below are from the earlier guide.",
  held: "A guide update could not be verified. Reconnect to update the saved dates.",
  method: "Confirm this method with the authority.",
  gap: "The published closure does not establish dates outside that period.",
};

export const transitionDate = (s: MethodSeason) =>
  s.change ?? (s.yearRound ? undefined : s.current?.[1]) ?? s.next?.[0] ?? "9999";

/** Describe the method behind this badge, never an unrelated method's opening. */
export function leadingSeason(row: HuntResult, method: HuntSelection["method"]) {
  return selectedMethods(row, method)
    .filter((s) => s.schedule === row.schedule)
    .sort(
      (a, b) =>
        transitionDate(a).localeCompare(transitionDate(b)) ||
        Number(!!b.current) - Number(!!a.current) ||
        (b.last?.[1] ?? "").localeCompare(a.last?.[1] ?? ""),
    )[0];
}

function conditionChange(rows: Rule[], date: string, through: string) {
  // A continuous method may cross different tag classes, validations or
  // limits. A nested fall turkey window shares the same tag and quota.
  const relevant = rows.filter(
    (r) =>
      r.mode !== "closed" &&
      (r.controlled || r.kind === "bird" || r.mode === "restricted" || ["deer", "moose"].includes(r.source)),
  );
  const changes = relevant
    .flatMap((r) => r.windows.flatMap(([a, b]) => [a, dayAfter(b)]))
    .filter((d) => date < d && d <= through);
  const signature = (day: string) =>
    JSON.stringify(
      relevant
        .filter((r) => inWindow(r, day))
        .map((r) => [
          r.seasonType,
          r.controlled,
          r.huntCode,
          r.limits,
          r.requirements,
          r.conditional,
          r.mode,
        ]),
    );
  if (rows.some((r) => r.source === "wolf-coyote" && !r.yearRound)) {
    const renewal = String(Number(date.slice(0, 4)) + 1) + "-01-01";
    if (renewal <= through) return renewal;
  }
  if (!changes.length) return;
  const initial = signature(date);
  return changes.sort().find((d) => signature(d) !== initial);
}

export const townshipExclusions = "42,48,50,53A,54,55,56,57,58,60,75";
const northernSummer = "36,37,42,46-50";
const splitSummer = "43-45,53-58,76A";
const summer: Span = ["2026-06-16", "2026-08-31"];
const bigGame = new Set(["deer", "elk", "moose", "bear"]);

interface Conditions {
  review: Review;
  sundayReview: Review;
  overlap: boolean;
  from: string;
  through: string;
}

function period(
  method: Method,
  rules: Rule[],
  q: HuntSelection,
  pause: Issue | undefined,
  federal: boolean,
  conditions: Conditions,
): MethodSeason {
  const { date, residency, zone } = q;
  const snare = method === "snare";
  const eligible = rules.filter(
    (r) =>
      (!r.canadian || residency !== "visitor") &&
      (!snare || (residency === "ontario" && !applies("46-95", zone))) &&
      (r.methods?.includes(method) || (r.mode === "closed" && !r.methods?.length)),
  );
  // A bird season bounds the potential use of raptors and qualifying
  // muzzle-loading shotguns. These are not independently verified methods.
  const potential =
    federal &&
    (method === "falconry" || method === "muzzle") &&
    !eligible.some((r) => r.mode === "open") &&
    rules.some((r) => r.mode === "open" && (!r.canadian || residency !== "visitor"));
  const seasons = potential ? rules.filter((r) => !r.canadian || residency !== "visitor") : eligible;
  // O. Reg. 665/98 s.18. The general licence is invalid during this
  // interval north/west of the statutory line, even in year-round tables.
  const seasonalLimit = seasons.find((r) => r.summerLicence && method !== "falconry");
  const summerBreak = seasonalLimit && applies(northernSummer, zone);
  const windows = calendarWindows(
    summerBreak ? [...seasons, { ...seasonalLimit, mode: "closed", windows: [summer] }] : seasons,
  );
  const current = windows.find(([a, b]) => a <= date && date <= b);
  const next = windows.find(([a]) => date < a);
  const last = windows.findLast(([, b]) => b < date);
  const active = current ? eligible.filter((r) => inWindow(r, date) && r.mode !== "closed") : [];
  const yearRound = active.some(
    (r) =>
      r.yearRound &&
      r.windows.length === 1 &&
      current?.[0] === conditions.from &&
      current[1] === conditions.through,
  );
  const change = current && conditionChange(eligible, date, current[1]);
  const sundayApplies = !!current && gun(method) && !potential;
  const review = sundayApplies
    ? reviewState([conditions, { review: conditions.sundayReview }])
    : conditions.review;
  const issue = pause ?? (review === "held" || review === "changed" ? review : undefined);
  const result = (schedule: HuntStatus, reason = "", issue?: Issue): MethodSeason => ({
    method,
    status: review === "verified" ? schedule : "check",
    schedule,
    review,
    issue,
    reason,
    windows,
    current,
    next,
    last,
    yearRound,
    change,
  });
  if (potential) {
    const reason =
      method === "falconry"
        ? "Confirm the provincial raptor designation and federal permit for this area."
        : "Only qualifying shotguns are listed. Confirm this firearm with the authority.";
    // A general bird period is never a listing for an unverified method,
    // even when the whole guide is on hold or opened as a portable file.
    const unknown = issue || current;
    return {
      ...result(
        unknown ? "check" : "closed",
        issue ? issueReason[issue] : reason,
        issue ?? (current ? "method" : undefined),
      ),
      windows: [],
      current: undefined,
      next: undefined,
      last: undefined,
      change: undefined,
      yearRound: false,
    };
  }
  if (issue) return result("check", issueReason[issue], issue);
  if (snare && (!eligible.length || !rules.some((r) => r.species === "Snowshoe Hare")))
    return result(
      "none",
      "Only resident snowshoe hare hunters north of the French and Mattawa rivers qualify.",
    );
  if (!windows.length) {
    const closure = eligible.find((r) => r.mode === "closed" && r.windows.length);
    if (closure)
      return inWindow(closure, date)
        ? result("closed", "A closure is in effect on this date.")
        : result("check", issueReason.gap, "gap");
    if (residency === "visitor" && rules.some((r) => r.canadian))
      return result("none", "The Canadian residency requirement excludes this selection.");
    return result(
      "none",
      rules.every((r) => r.mode === "closed")
        ? "No regular open season for this unit and residency."
        : "No published season for this method.",
    );
  }
  if (summerBreak && summer[0] <= date && date <= summer[1])
    return result(
      "closed",
      "The ordinary small game licence is invalid here June 16 to August 31, even for a year-round season. See section 18.",
    );
  if (!current) return result("closed", "Outside the published dates.");
  const restrictions = [];
  if (snare)
    restrictions.push(
      "Resident small game licence and a site north of the French and Mattawa rivers required. See section 92.",
    );
  if (gun(method) && sunday(date) && !applies("1-41", zone))
    restrictions.push(
      "Sunday gun hunting south of the French and Mattawa rivers requires a listed municipality. Check the local bylaw.",
    );
  if (
    zone === "7A" &&
    date.slice(5) >= "08-15" &&
    date.slice(5) <= "12-15" &&
    ["rifle", "shotgun"].includes(method)
  )
    restrictions.push("No centre-fire rifle. Special shotgun ammunition limits apply in 7A.");
  if (seasonalLimit && applies(splitSummer, zone) && summer[0] <= date && date <= summer[1])
    restrictions.push(
      "The ordinary small game licence is invalid north and west of the Muskoka–Nipissing line. Verify your exact location under section 18.",
    );
  if (active.some((r) => r.source === "wolf-coyote") && applies(townshipExclusions, zone))
    restrictions.push("Some geographic townships are closed year-round. Check the township list.");
  if (active.some((r) => r.source === "deer")) {
    if (zone === "77A") restrictions.push("Military base access requires separate permission.");
    if (applies("43,44", zone))
      restrictions.push("Written permission is required for private land. Check the ministry consent form.");
    if (zone === "54" && active.some((r) => r.seasonType === "archery"))
      restrictions.push("This archery season excludes Algonquin Provincial Park.");
  }
  if (
    conditions.overlap &&
    (method === "rifle" || method === "shotgun" || method === "muzzle") &&
    active.some((r) => r.source === "small-game" || r.kind === "bird")
  )
    restrictions.push(
      "An overlapping big game season can restrict centre-fire rifles and shotgun loads. Check section 77 and licence exceptions.",
    );
  if (residency !== "ontario" && active.some((r) => r.source === "bear" || r.source === "moose"))
    restrictions.push("Non-resident validation or operator conditions apply.");
  if (restrictions.length) return result("restricted", restrictions.join(" "));
  if (active.every((r) => r.conditional || r.controlled || r.mode === "restricted"))
    return result(
      "restricted",
      active.some((r) => r.controlled)
        ? "Controlled hunt. Check the matching validation."
        : "Additional eligibility or area restrictions apply.",
    );
  return result("open");
}

// One instance per calculation time. The province comparison and the detail
// panel share exactly the same eligibility, source checks and window logic.
export class HuntingCalendar {
  readonly species;
  private readonly byName = new Map<string, Rule[]>();
  private readonly health = new Map<string, ReturnType<typeof verification>>();
  constructor(
    readonly book: Rulebook,
    readonly now: number,
  ) {
    this.species = book.species.hunting;
    for (const r of book.data.hunting.rules) {
      const key = speciesId("hunting", r.species);
      if (!this.byName.has(key)) this.byName.set(key, []);
      this.byName.get(key)!.push(r);
    }
  }

  unit(q: HuntSelection, detail = true): HuntResult[] {
    const guide = this.book.data.hunting;
    const district = districtFor(q.zone, q.point);
    const bySpecies = new Map<string, Rule[]>();
    const inUnit = this.book.zoneRules("hunting", q.zone);
    const overlap = inUnit.some(
      (r) =>
        bigGame.has(r.source) &&
        r.mode !== "closed" &&
        inWindow(r, q.date) &&
        !(r.source === "deer" && r.seasonType === "archery" && applies("46-95", q.zone)),
    );
    const sundayCheck = sunday(q.date) && !applies("1-41", q.zone);
    const sundayReview = sundayCheck ? verification(this.book, ["hunt-sunday"], this.now) : "verified";
    for (const rule of inUnit) {
      if (!resident(rule, q.residency) || (rule.district && district && rule.district !== district)) continue;
      if (!bySpecies.has(rule.species)) bySpecies.set(rule.species, []);
      bySpecies.get(rule.species)!.push(rule);
    }
    const results: HuntResult[] = [];
    for (const [key, name] of this.species) {
      if (q.species && q.species !== key) continue;
      const all = this.byName.get(key)!;
      const rules = bySpecies.get(name) ?? [];
      const federal = all[0].kind === "bird";
      const from = federal ? guide.federalFrom : guide.from;
      const through = federal ? guide.federalThrough : guide.through;
      const sources = [
        ...new Set([
          ...this.book.common.hunting,
          "hunt-general",
          "wmu-data",
          "wmu-map",
          all[0].source,
          ...(federal ? ["bird-law", "small-game"] : []),
        ]),
      ];
      const signature = sources.join(",");
      if (!this.health.has(signature)) this.health.set(signature, verification(this.book, sources, this.now));
      const review = this.health.get(signature)!;
      let pause: Issue | undefined;
      if (!validDate(q.date) || q.date < from || q.date > through) pause = "outside";
      else if (q.uncertain) pause = "boundary";
      else if (!rules.length) pause = "missing";
      else if (
        rules.some(
          (r) =>
            !r.methods ||
            ((r.mode === "open" || r.mode === "restricted") && (!r.methods.length || !r.windows.length)),
        )
      )
        pause = "legacy";
      else if (rules.some((r) => r.mode === "unknown" || r.mode === "inherit" || (r.review && !r.resolved)))
        pause = "special";
      else if (rules.some((r) => r.district) && !district) pause = "district";
      const options =
        !detail && q.method
          ? [q.method]
          : methods.filter((method) => method !== "snare" || name === "Snowshoe Hare" || method === q.method);
      const seasons = options.map((m) =>
        period(m, rules, q, pause, federal, { review, sundayReview, overlap, from, through }),
      );
      const selected = q.method ? seasons.filter((m) => m.method === q.method) : seasons;
      const assessment = combined(selected);
      const reason = selected.find((r) => r.schedule === assessment.schedule)?.reason || "";
      const tentative = detail
        ? (guide.tentative ?? []).filter(
            (r) =>
              r.species === name &&
              applies(r.zone, q.zone) &&
              resident(r, q.residency) &&
              (!q.method || r.methods.includes(q.method)) &&
              r.windows.some(([, b]) => b > through && b >= q.date) &&
              verification(this.book, [r.source], this.now) === "verified",
          )
        : [];
      if (sundayCheck && selected.some((s) => gun(s.method) && s.current)) sources.push("hunt-sunday");
      results.push({
        key,
        name,
        ...assessment,
        reason,
        federal,
        from,
        through,
        rules,
        sources,
        seasons,
        tentative,
      });
    }
    return results;
  }

  province(filters: Pick<HuntSelection, "method" | "species" | "date" | "residency">): UnitSummary[] {
    const { method, species, date, residency } = filters;
    return this.book.units.hunting.map((zone) => {
      const rows = this.unit({ method, species, date, residency, zone }, false);
      const count = (status: HuntStatus) => rows.filter((r) => r.schedule === status).length;
      const listed = rows.filter((r) => selectedMethods(r, method).some((m) => m.current)).length;
      return {
        zone,
        ...combined(rows),
        open: count("open"),
        restricted: count("restricted"),
        check: count("check"),
        listed,
        transition: species && rows[0] ? leadingSeason(rows[0], method) : undefined,
      };
    });
  }
}

export function siteStatus(book: Rulebook, q: HuntSelection, now: number) {
  const local = q.local ?? [];
  const rules = local.flatMap((a) => localRules(a, "hunting", q.date));
  const ids = [
    ...new Set([
      "wmu-data",
      "municipality-map",
      "park-map",
      "reserve-map",
      "reserve-designations",
      "preserve-map",
      "conserved-map",
      ...rules.map((r) => r.source),
    ]),
  ];
  const verified = verification(book, ids, now) === "verified";
  const closed = rules.find((r) => r.effect === "closed");
  const restricted = rules.find((r) => r.effect === "restricted");
  if (q.uncertain)
    return {
      status: "check",
      restriction: !!(closed || restricted),
      text: "Near a boundary. Verify the legal description before relying on a unit or site rule.",
    };
  if (closed && verified) return { status: "closed", closure: true, text: closed.text };
  if (closed)
    return {
      status: "check",
      closure: true,
      text: "A closure is listed here. Treat it as closed until verified with the authority.",
    };
  if (restricted)
    return {
      status: "check",
      restriction: true,
      text: !verified
        ? "Local restrictions are listed. Verify the rules and any exceptions with the authority before hunting."
        : restricted.text,
    };
  return {
    status: "local",
    text: "Confirm land access, discharge bylaws, park boundaries and local exceptions. A WMU season alone does not authorize hunting here.",
  };
}
