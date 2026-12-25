import type { SeasonType } from "./seasons";
import type { Activity, Filters } from "./library";

export const root = "/utilities/ontario-outdoors/";
export type Point = [longitude: number, latitude: number];
export type Bounds = [west: number, south: number, east: number, north: number];
export type Span = [from: string, through: string];
export const methodLabels = {
  rifle: "Rifle",
  shotgun: "Shotgun",
  muzzle: "Muzzle-loader",
  bow: "Bow",
  crossbow: "Crossbow",
  air: "Air or pellet gun",
  falconry: "Falconry",
  snare: "Hare snare",
} as const;
export type Method = keyof typeof methodLabels;
export const methods = Object.keys(methodLabels) as Method[];
// These workbook rows are zone defaults for non-Canadian residents. Their
// water IDs provide FMZ associations but do not describe selectable reaches.
export const fmz5VisitorDefaults = { lakeTrout: "w125209716", walleyeSauger: "w125429627" };

export interface Rule {
  /** Angling expressions and corrections are scoped to a single civil year. */
  year?: number;
  /** Absent in the legacy cache. Never infer a legal method from a title. */
  methods?: Method[];
  yearRound?: boolean;
  id: string;
  zone: string;
  kind: "zone" | "water" | "opportunity" | "sanctuary" | "visitor" | "other" | "hunt" | "bird" | "trap";
  seasonType?: SeasonType;
  controlled?: boolean;
  huntCode?: string;
  period?: string;
  species: string;
  season: string;
  mode: "open" | "closed" | "inherit" | "restricted" | "unknown";
  windows: Span[];
  limits: string[];
  requirements: string[];
  source: string;
  rows?: number[];
  /** An editorial hold needs a separate confirmation for this row of the order. */
  review?: string;
  resolved?: boolean;
  area?: string;
  link?: string;
  conditional?: boolean;
  resident?: "resident" | "visitor";
  canadian?: boolean;
  summerLicence?: boolean;
  district?: string;
}
export interface Edition {
  schema: 1;
  from: string;
  through: string;
  rules: Rule[];
  notes: Record<string, string[]>;
}
export interface Fishing extends Edition {
  sha256: string;
  source: string;
  credit: string;
  sheets: Record<string, number>;
}
export interface Hunting extends Edition {
  units: string[];
  districts: Record<string, string[]>;
  federalFrom: string;
  federalThrough: string;
  tentative?: {
    species: string;
    zone: string;
    methods: Method[];
    windows: Span[];
    source: string;
    resident?: Rule["resident"];
  }[];
}
export interface Water {
  id: string;
  name: string;
  aliases: string[];
  /** Explicit whole-water coverage, distinct from candidate reaches. */
  whole?: string[];
  links: string[];
  point: Point | null;
}
export interface AccessSite {
  id: string;
  name?: string;
  kind: "Boat launch" | "Shore access" | "Dock or pier";
  point: Point;
  owner?: string;
  fee?: boolean;
  surface?: string;
  parking?: boolean;
  accessible?: boolean;
  verified?: string;
}
export interface Locations {
  schema: 1;
  edition: string;
  waters: Water[];
  sanctuaries: Record<string, Point[]>;
}
export interface LocalRule {
  id: string;
  activity: Activity | "both";
  text: string;
  effect: "closed" | "restricted" | "note";
  applies: string;
  source: string;
  from?: string;
  through?: string;
}
export interface Authority {
  id: string;
  name: string;
  kind:
    | "municipality"
    | "upper"
    | "park"
    | "municipal-park"
    | "federal"
    | "reserve"
    | "preserve"
    | "authority"
    | "other";
  point?: Point;
  parent?: string;
  area?: string;
  contact: string;
  phone?: string;
  phoneLabel?: string;
  extension?: string;
  secondPhone?: { number: string; label: string };
  reference?: string;
  complete: boolean;
  research?: { source?: string; coverage: string; date: string; directory?: string; screened?: Activity[] };
  rules: LocalRule[];
}
export interface Source {
  id: string;
  title: string;
  url: string;
  scope: string;
}
export interface Check {
  checkedAt: number | null;
  previouslyReviewed?: boolean;
  pending: boolean;
  approved: boolean;
}
export interface Bulletin {
  /** A newer edition or correction is known but could not be verified. */
  held?: boolean;
  revision: number;
  edition: string;
  checks: Record<string, Check>;
  changes: Record<
    string,
    Partial<
      Pick<Rule, "season" | "mode" | "windows" | "limits" | "requirements" | "conditional" | "resolved">
    >
  >;
  local: Record<string, LocalRule[]>;
}
export interface Guide {
  fishing: Fishing;
  hunting: Hunting;
  /** Devices may still have a verified older snapshot without this edition. */
  trapping?: Edition;
  locations: Locations;
  access: { via: string; sites: AccessSite[] };
  authorities: Authority[];
  sources: Source[];
  bulletin: Bulletin | null;
}
export type Status = "open" | "closed" | "none" | "restricted" | "release" | "check" | "local";
export const statusText: Record<Status, string> = {
  open: "Open season",
  closed: "Closed",
  none: "No open season",
  restricted: "Restricted",
  release: "Catch and release",
  check: "Check current rules",
  local: "Check local rules",
};
export interface Query extends Filters {
  date: string;
  zone: string;
  links?: string[];
  point?: Point;
  accessSite?: boolean;
  local?: Authority[];
  /** Selected on a legal description, as opposed to a representative lake point. */
  exactReach?: boolean;
  uncertain?: boolean;
}
export interface Decision {
  status: Status;
  reason: string;
  rules: Rule[];
  active: Rule[];
  sources: string[];
  checkedAt: number | null;
}
export const kindName: Record<Rule["kind"], string> = {
  zone: "Zone-wide",
  sanctuary: "Fish sanctuary",
  water: "Waterbody exception",
  opportunity: "Additional opportunity",
  visitor: "Non-Canadian residents",
  other: "Non-angling",
  hunt: "Ontario",
  bird: "Federal",
  trap: "Trapping",
};
export function zoneName(activity: Activity, code: string): string {
  return activity === "fishing" ? "FMZ " + code : "WMU " + code.replace(/([A-E])(\d)$/, "$1-$2");
}
export function formatDate(date: string): string {
  return new Date(date + "T12:00:00Z").toLocaleDateString("en-CA", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
export function normal(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
export function speciesId(activity: Activity, name: string): string {
  return activity + ":" + normal(name).replaceAll(" ", "-");
}
export function speciesFor(rule: Rule): string[] {
  switch (rule.species) {
    case "Walleye and Sauger or any combination":
      return ["Walleye", "Sauger"];
    case "Largemouth and Smallmouth Bass or any combination":
      return ["Largemouth Bass", "Smallmouth Bass"];
    case "All species":
      return [];
    default:
      return [rule.species];
  }
}
export function matches(rule: Rule, key: string): boolean {
  const activity =
    rule.kind === "trap" ? "trapping" : rule.kind === "hunt" || rule.kind === "bird" ? "hunting" : "fishing";
  return (
    !key || rule.species === "All species" || speciesFor(rule).some((s) => speciesId(activity, s) === key)
  );
}

export function ontarioToday(now = new Date(), point?: Point): string {
  // Civil date where the selection lies. Never turn the ISO date input into a local midnight.
  const western = !!point && point[0] < -90;
  const timeZone = western
    ? now.getTime() >= Date.UTC(2026, 10, 1, 7)
      ? "Etc/GMT+5"
      : "America/Winnipeg"
    : "America/Toronto";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(now);
  return ["year", "month", "day"].map((k) => parts.find((p) => p.type === k)?.value).join("-");
}
