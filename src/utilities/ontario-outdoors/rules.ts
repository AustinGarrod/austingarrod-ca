import { activities, type Activity } from "./library";
import { seasonMatches, seasonChoices } from "./seasons";
import regions from "./zone-references.json";
import {
  type Authority,
  type Check,
  type Decision,
  type Guide,
  type LocalRule,
  type Point,
  type Query,
  type Rule,
  type Status,
  matches,
  speciesFor,
  speciesId,
} from "./model";

export const maxAge = 48 * 60 * 60 * 1000;
const regionalMaps: Record<string, { source: string }> = regions;
const directories: Partial<Record<Authority["kind"], string[]>> = {
  municipality: ["municipalities"],
  upper: ["municipalities"],
  "municipal-park": ["municipalities"],
  authority: ["authorities"],
  federal: ["federal-reserves", "sanctuaries"],
  park: ["parks-notices"],
};
export function zoneMaps(activity: Activity, code: string): string[] {
  if (activity !== "fishing") return ["wmu-data", "wmu-map"];
  const region = regionalMaps[code];
  return ["fmz-data", "fmz-map", ...(region ? [region.source] : [])];
}
export const validDate = (date: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) &&
  new Date(date).toISOString().slice(0, 10) === date;
export function recent(check: Check | undefined, now: number): boolean {
  if (!check?.approved || check.pending || !check.checkedAt || !Number.isSafeInteger(check.checkedAt))
    return false;
  const age = now - check.checkedAt * 1000;
  return age >= 0 && age < maxAge;
}
export function applies(selector: string, unit: string): boolean {
  if (!/^[1-9]\d?(?:[A-Z]\d?)?$/.test(unit)) return false;
  const parent = parseInt(unit, 10);
  return selector.split(",").some((piece) => {
    const match = /^(\d+)-(\d+)$/.exec(piece);
    if (match) return parent >= Number(match[1]) && parent <= Number(match[2]);
    return (
      piece === unit ||
      (/^\d+$/.test(piece) && Number(piece) === parent) ||
      (/^\d+[A-Z]$/.test(piece) && unit.startsWith(piece))
    );
  });
}
export function districtFor(unit: string, point?: Point): string | null {
  if (["1D", "25", "26"].includes(unit)) {
    if (!point) return null;
    if (point[1] > 51 && point[0] > -83.75) return "Hudson–James Bay";
    if (point[1] < 51 && point[0] < -83.75) return "Northern";
    return null;
  }
  if (applies("1A,1B", unit)) return "Hudson–James Bay";
  if (applies("1C,2-24,27-41,45", unit)) return "Northern";
  if (applies("42-44,46-50,53-59", unit)) return "Central";
  return applies("60-95", unit) ? "Southern" : null;
}
export const inWindow = (r: Rule, date: string) => r.windows.some(([a, b]) => a <= date && date <= b);
const licenceCode = /^(?:Possession limit\s+)?([SC])\s*[-–:]/i;
export function limitsFor(r: Rule, licence: Query["licence"]): string[] {
  return r.limits.filter((l) => {
    const code = licenceCode.exec(l)?.[1].toUpperCase();
    return !code || code === (licence === "sport" ? "S" : "C");
  });
}
export function localRules(a: Authority, activity: Activity, date: string): LocalRule[] {
  return a.rules.filter(
    (r) =>
      ((r.activity === "both" && activity !== "trapping") || r.activity === activity) &&
      (!r.from || r.from <= date) &&
      (!r.through || r.through >= date),
  );
}

export class Rulebook {
  readonly species = {
    fishing: new Map<string, string>(),
    hunting: new Map<string, string>(),
    trapping: new Map<string, string>(),
  };
  readonly units: Record<Activity, string[]>;
  readonly byZone = new Map<string, Rule[]>();
  readonly byLink = new Map<string, Rule[]>();
  readonly waters;
  readonly sources;
  readonly authorities;
  readonly common: Record<Activity, string[]> = { fishing: [], hunting: [], trapping: [] };

  constructor(readonly data: Guide) {
    this.units = {
      fishing: Array.from({ length: 20 }, (_, i) => String(i + 1)),
      hunting: data.hunting.units,
      trapping: data.hunting.units,
    };
    this.waters = new Map(data.locations.waters.map((w) => [w.id, w]));
    this.sources = new Map(data.sources.map((s) => [s.id, s]));
    this.authorities = new Map(data.authorities.map((a) => [a.id, a]));
    for (const activity of activities) {
      const edition = data[activity];
      if (!edition) continue;
      const animals = new Set<string>();
      this.common[activity] = data.sources
        .filter((s) => s.scope === activity || s.scope === "both")
        .map((s) => s.id);
      // This regulation covers both licence eligibility and designated park areas.
      if (activity === "hunting") this.common.hunting.push("park-seasons");
      if (activity === "trapping") this.common.trapping.push("hunt-season", "hunt-areas");
      for (const rule of edition.rules) {
        if (rule.kind !== "other") for (const name of speciesFor(rule)) animals.add(name);
        if (rule.link) {
          if (!this.byLink.has(rule.link)) this.byLink.set(rule.link, []);
          this.byLink.get(rule.link)!.push(rule);
        }
      }
      for (const name of [...animals].sort()) this.species[activity].set(speciesId(activity, name), name);
      for (const zone of this.units[activity]) {
        this.byZone.set(
          activity + zone,
          edition.rules.filter((r) => (activity !== "fishing" ? applies(r.zone, zone) : r.zone === zone)),
        );
      }
    }
  }

  zoneRules(activity: Activity, zone: string) {
    return this.byZone.get(activity + zone) ?? [];
  }

  seasons(q: Pick<Query, "activity" | "species" | "residency">) {
    if (q.activity !== "hunting") return [];
    return seasonChoices(
      this.data.hunting.rules.filter(
        (r) =>
          matches(r, q.species) &&
          (!r.resident || r.resident === (q.residency === "ontario" ? "resident" : "visitor")),
      ),
    );
  }

  names(q: Query) {
    const names = new Set(
      this.zoneRules(q.activity, q.zone)
        .filter(
          (r) =>
            r.kind !== "other" &&
            (!r.link || q.links?.includes(r.link)) &&
            (q.activity !== "hunting" || seasonMatches(r, q.seasonType)) &&
            (!r.resident || r.resident === (q.residency === "ontario" ? "resident" : "visitor")),
        )
        .flatMap(speciesFor),
    );
    return [...names].sort().map((name) => speciesId(q.activity, name));
  }

  health(ids: string[], now: number) {
    const checks = ids.map((id) => this.data.bulletin?.checks[id]);
    const pending = checks.some((c) => c?.pending && c.previouslyReviewed !== false);
    const times = checks.map((c) => c?.checkedAt || 0);
    const checkedAt = times.length ? Math.min(...times) || null : null;
    return { checkedAt, pending, fresh: !!checks.length && checks.every((c) => recent(c, now)) };
  }

  decide(q: Query, now = Date.now()): Decision {
    const { activity, zone, date, species } = q,
      fishing = activity === "fishing";
    const district = districtFor(zone, q.point);
    const edition = this.data[activity];
    const all = this.zoneRules(activity, zone).filter(
      (r) =>
        matches(r, species) &&
        (activity !== "hunting" || seasonMatches(r, q.seasonType)) &&
        r.kind !== "other" &&
        (!r.link || q.links?.includes(r.link)) &&
        (r.kind !== "visitor" || q.residency === "visitor") &&
        (!r.resident || r.resident === (q.residency === "ontario" ? "resident" : "visitor")) &&
        (!r.district || !district || r.district === district),
    );
    const rules = all.filter(
      (r) => !fishing || !r.limits.length || limitsFor(r, q.licence).length || r.mode === "closed",
    );
    // A named species exception replaces the general period. A visitor limit or
    // area-wide cap only constrains that period. A sanctuary can still close it.
    const replacement = rules.filter(
      (r) =>
        (r.kind === "water" || r.kind === "opportunity") && r.species !== "All species" && r.mode === "open",
    );
    const effective = replacement.length ? rules.filter((r) => r.kind !== "zone") : rules;
    const active = effective.filter((r) => inWindow(r, date));
    const periods = replacement.length ? replacement : rules.filter((r) => !r.link && r.mode === "open");
    const current = periods.filter((r) => inWindow(r, date));
    const local = (q.local ?? []).flatMap((a) => localRules(a, activity, date));
    const sources = [
      ...new Set([
        ...this.common[activity],
        ...all.map((r) => r.source),
        ...(all.some((r) => r.kind === "bird") ? ["bird-law"] : []),
        ...local.map((r) => r.source),
        ...(fishing ? ["fmz-" + zone, "order-" + zone] : []),
        ...(q.local ?? []).flatMap((a) => [
          // A directory lead is a contact, not an approved rule. An incomplete
          // location must still show Check local rules. Always include sources
          // used by actual local rules and pause previously reviewed changes.
          ...(a.research?.source &&
          (a.complete ||
            this.data.bulletin?.checks[a.research.source]?.previouslyReviewed ||
            this.data.bulletin?.checks[a.research.source]?.approved)
            ? [a.research.source]
            : []),
          ...(a.research?.directory && this.sources.has(a.research.directory) ? [a.research.directory] : []),
          ...(directories[a.kind] ?? []),
        ]),
        ...(q.point
          ? [
              ...zoneMaps(activity, zone),
              ...(q.accessSite ? ["fishing-access"] : []),
              "municipality-map",
              "park-map",
              "reserve-map",
              "reserve-designations",
              "preserve-map",
              "conserved-map",
            ]
          : []),
      ]),
    ];
    const { fresh, pending, checkedAt } = this.health(sources, now);
    const decision = (status: Status, reason: string): Decision => ({
      status,
      reason,
      rules,
      active,
      sources,
      checkedAt,
    });
    if (!edition || (activity === "hunting" && rules.some((r) => !r.seasonType)))
      return decision("check", "Connect to update the season guide on this device.");
    const federal = rules.some((r) => r.kind === "bird");
    const from = federal ? this.data.hunting.federalFrom : edition.from;
    const through = federal ? this.data.hunting.federalThrough : edition.through;
    if (!validDate(date) || date < from || date > through)
      return decision("check", "The selected date falls outside this edition.");
    const hold = all.find((r) => r.review && !r.resolved);
    if (hold) return decision("check", hold.review!);
    if (!fresh)
      return decision(
        "check",
        pending
          ? "A source changed and is awaiting review."
          : checkedAt
            ? "The last confirmed source check is out of date."
            : "Source verification is incomplete.",
      );
    if (q.uncertain || (q.links?.length && !q.exactReach && rules.some((r) => r.link)))
      return decision("local", "Check the legal boundary. More than one rule area may apply.");
    if (local.some((r) => r.effect === "closed"))
      return decision("closed", "A verified local closure applies here.");
    if (federal && !district)
      return decision("local", "Confirm which side of the federal district line applies.");
    if (!species || !rules.length || rules.some((r) => r.mode === "unknown"))
      return decision("check", "There is no complete dated rule for this selection.");
    if (active.some((r) => r.mode === "closed"))
      return decision("closed", "A closure applies during this period.");
    if (effective.some((r) => r.mode === "closed" && !r.windows.length))
      return decision("closed", "No open season is listed.");
    if (!periods.length) return decision("check", "Check the applicable zone season and named-water rules.");
    if (!current.length) return decision("closed", "Outside the published season for this selection.");
    if (q.residency === "visitor" && current.every((r) => r.canadian))
      return decision("closed", "This season is only for Canadian residents.");
    const monthDay = date.slice(5);
    if (current.some((r) => r.summerLicence) && "06-16" <= monthDay && monthDay <= "08-31")
      return decision(
        "restricted",
        "Check the northern summer licence boundary and exception in section 18.",
      );
    if (active.some((r) => r.mode === "restricted") || local.some((r) => r.effect === "restricted"))
      return decision("restricted", "Time, access or activity restrictions apply.");
    if (q.local?.some((a) => !a.complete) || ((q.point || q.links?.length) && !q.local?.length)) {
      return decision("local", "Verify the named reach, park boundaries and municipal rules for this place.");
    }
    if (activity === "trapping")
      return decision(
        "restricted",
        "Check the area and quota on your trapping licence, land permissions and any local closures.",
      );
    // A parallel falconry period does not restrict an independent small-game season.
    if (activity === "hunting" ? current.every((r) => r.conditional) : current.some((r) => r.conditional))
      return decision("restricted", "Special conditions apply to the listed dates.");
    if (fishing) {
      const localLimits = [
        ...active.filter((r) => r.link),
        ...rules.filter((r) => r.mode === "inherit"),
      ].flatMap((r) => limitsFor(r, q.licence));
      const limits = localLimits.length
        ? localLimits
        : rules.filter((r) => !r.link && inWindow(r, date)).flatMap((r) => limitsFor(r, q.licence));
      if (!limits.length) return decision("check", "Confirm your applicable catch and possession limits.");
      const zero = limits.filter((l) => /^[SC]\s*[-–:]\s*0\b/i.test(l));
      if (zero.length === limits.length)
        return decision("release", "The selected licence has a zero retention limit.");
      if (zero.length || limits.some((l) => /(?:except|from|during)\b/i.test(l)))
        return decision("restricted", "Check the dated limits before retaining fish.");
    }
    return decision("open", "Published season only. Check local access and licence conditions.");
  }
}
