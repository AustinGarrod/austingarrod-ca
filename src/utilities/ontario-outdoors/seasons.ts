import { normal, type Rule } from "./model";

// These are published season categories. Controlled eligibility is a separate
// dimension. A controlled date can also be a muzzle-loading-only date.
export const seasonLabels = {
  regular: "Regular",
  archery: "Bows only",
  "muzzle-archery": "Muzzle-loading & bows",
  "muzzle-only": "Muzzle-loading only",
  "shotgun-muzzle": "Shotgun & muzzle-loading",
  limited: "Shotgun, muzzle-loading & bows",
  "controlled-gun": "Controlled gun season",
  special: "Special administration",
  none: "No open season",
  draw: "Elk draw",
  spring: "Spring",
  fall: "Fall",
  "spring-mixed": "Spring · Shotgun or bow",
  "fall-archery": "Fall · Bow",
  "fall-mixed": "Fall · Shotgun or bow",
  "small-game": "Small game",
  furbearer: "Furbearer hunting",
  falconry: "Falconry",
  migratory: "Migratory birds",
  early: "Early goose season",
  late: "Late goose season",
  conservation: "Spring conservation",
  trapping: "Trapping",
} as const;
export type SeasonType = keyof typeof seasonLabels;
export type SeasonFilter = SeasonType | "controlled" | "";

export function isSeason(value: unknown): value is SeasonFilter {
  return (
    value === "" ||
    value === "controlled" ||
    (typeof value === "string" && value !== "none" && Object.hasOwn(seasonLabels, value))
  );
}

export function filterLabel(key: SeasonFilter): string {
  if (!key) return "All seasons";
  return key === "controlled" ? "Controlled hunts" : seasonLabels[key];
}

export function seasonSearch(text: string, available: SeasonFilter[]): SeasonFilter[] {
  const fold = (s: string) =>
    normal(s)
      .replace(/\s/g, "")
      .replace(/muzzleload(?:er|ing)s?/g, "muzzle");
  const term = fold(text);
  if (term.length < 3) return [];
  return [...available, "trapping" as const].filter((t) =>
    [filterLabel(t), t].some((part) => fold(part).includes(term)),
  );
}

export function seasonLabel(rule: Rule): string {
  const label = rule.seasonType && seasonLabels[rule.seasonType];
  if (!label) return "";
  return [
    rule.kind === "trap" && rule.seasonType !== "trapping" && "Trapping",
    rule.period,
    rule.controlled && rule.seasonType !== "controlled-gun" && "Controlled",
    label,
    rule.huntCode && "Hunt " + rule.huntCode,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function seasonMatches(rule: Rule, filter: SeasonFilter | undefined): boolean {
  if (!filter) return true;
  return filter === "controlled" ? !!rule.controlled : rule.seasonType === filter;
}

export function seasonChoices(rules: Rule[]): SeasonFilter[] {
  const available = new Set(rules.map((r) => r.seasonType));
  const values: SeasonFilter[] = (Object.keys(seasonLabels) as SeasonType[]).filter((t) => available.has(t));
  if (rules.some((r) => r.controlled)) values.unshift("controlled");
  return values;
}
