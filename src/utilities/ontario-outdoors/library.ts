import {
  createAccountLibrary,
  type LibraryChoice,
  type LibraryView,
} from "../../../packages/accounts/library";

import { isSeason, type SeasonFilter } from "./seasons";

export const activities = ["fishing", "hunting", "trapping"] as const;
export type Activity = (typeof activities)[number];
export interface Filters {
  activity: Activity;
  seasonType: SeasonFilter;
  licence: "sport" | "conservation";
  residency: "ontario" | "canada" | "visitor";
  species: string;
  onlyActive: boolean;
  contours: boolean;
  showWaters: boolean;
  showAccess: boolean;
  showParks: boolean;
}

export const defaults: Filters = {
  activity: "fishing",
  seasonType: "",
  licence: "sport",
  residency: "ontario",
  species: "",
  onlyActive: false,
  contours: false,
  showWaters: true,
  showAccess: true,
  showParks: true,
};
export const categories = ["zones", "waters", "species"] as const;
export type Category = (typeof categories)[number];
export interface Library {
  version: 1;
  zones: string[];
  waters: string[];
  species: string[];
  filters: Filters;
}
export const empty: Library = { version: 1, zones: [], waters: [], species: [], filters: defaults };
export type OutdoorView = LibraryView<Library>;
const patterns = {
  zones: /^(?:fmz:(?:[1-9]|1[0-9]|20)|wmu:[1-9][0-9]?[A-E]?[1-3]?)$/,
  waters: /^[0-9]{2}-[0-9]{4}-[0-9]{5}$/,
  species: /^(?:fishing|hunting|trapping):[a-z][a-z0-9-]{0,78}$/,
};
const keys = Object.keys(defaults) as (keyof Filters)[];
const exact = (value: unknown, fields: string[]) =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === fields.length &&
  fields.every((field) => Object.hasOwn(value, field));

export function readLibrary(value: unknown): Library {
  const invalid = new Error("The saved favourites could not be verified. Your original copy was kept.");
  if (!exact(value, Object.keys(empty))) throw invalid;
  const v = value as Library,
    f = v.filters;
  if (
    v.version !== 1 ||
    (!exact(f, keys) &&
      !exact(
        f,
        keys.filter((k) => k !== "seasonType"),
      )) ||
    !activities.includes(f.activity) ||
    (Object.hasOwn(f, "seasonType") &&
      (!isSeason(f.seasonType) ||
        f.seasonType === "trapping" ||
        (f.activity !== "hunting" && f.seasonType !== ""))) ||
    !["sport", "conservation"].includes(f.licence) ||
    !["ontario", "canada", "visitor"].includes(f.residency) ||
    typeof f.onlyActive !== "boolean" ||
    typeof f.contours !== "boolean" ||
    typeof f.species !== "string" ||
    typeof f.showWaters !== "boolean" ||
    typeof f.showAccess !== "boolean" ||
    typeof f.showParks !== "boolean" ||
    (f.species && (!patterns.species.test(f.species) || !f.species.startsWith(f.activity + ":")))
  )
    throw invalid;
  for (const category of categories) {
    const list = v[category];
    if (
      !Array.isArray(list) ||
      list.length > 1000 ||
      new Set(list).size !== list.length ||
      !list.every((id) => typeof id === "string" && patterns[category].test(id))
    )
      throw invalid;
  }
  return {
    version: 1,
    zones: v.zones.slice().sort(),
    waters: v.waters.slice().sort(),
    species: v.species.slice().sort(),
    filters: {
      activity: f.activity,
      seasonType: f.seasonType ?? "",
      licence: f.licence,
      residency: f.residency,
      species: f.species,
      onlyActive: f.onlyActive,
      contours: f.contours,
      showWaters: f.showWaters,
      showAccess: f.showAccess,
      showParks: f.showParks,
    },
  };
}

export function toggleFavourite(state: Library, category: Category, id: string): Library {
  const next = new Set(state[category]);
  if (next.has(id)) next.delete(id);
  else if (next.size >= 1000) throw new Error("Remove a favourite before adding another in this category.");
  else next.add(id);
  return readLibrary({ ...state, [category]: [...next] });
}

export function mergeLibraries(
  base: Library,
  device: Library,
  account: Library,
  choices: ReadonlyMap<string, LibraryChoice> = new Map(),
) {
  const document = readLibrary(device);
  const conflicts: string[] = [];
  for (const category of categories) {
    const common = new Set(base[category]),
      local = new Set(device[category]),
      remote = new Set(account[category]);
    // Membership is binary. One side kept the base whenever the two sides differ.
    const union = new Set([...local, ...remote]);
    const merged = [...union].filter((key) => !common.has(key) || (local.has(key) && remote.has(key)));
    if (merged.length <= 1000) document[category] = merged.sort();
    else if (!choices.has(category)) conflicts.push(category);
    else document[category] = choices.get(category) === "browser" ? device[category] : account[category];
  }
  // Keep a species and its activity together, even when another device changed the activity.
  const groups = [
    ["activity", "species", "seasonType"],
    ["residency"],
    ["licence"],
    ["onlyActive"],
    ["contours"],
    ["showWaters"],
    ["showAccess"],
    ["showParks"],
  ] as const;
  for (const group of groups) {
    const same = (a: Library, b: Library) => group.every((k) => a.filters[k] === b.filters[k]);
    const id = "filters." + group[0];
    if (same(device, account) || same(account, base)) continue;
    if (!same(device, base) && !choices.has(id)) conflicts.push(id);
    else if (same(device, base) || choices.get(id) === "account") {
      for (const key of group) Object.assign(document.filters, { [key]: account.filters[key] });
    }
  }
  return { document: readLibrary(document), conflicts };
}

export function createOutdoorsLibrary(render: (view: OutdoorView) => void) {
  return createAccountLibrary<Library>(
    {
      app: "ontario-outdoors",
      documentName: "library",
      database: "austingarrod.ontario-outdoors.accounts.v1",
      empty,
      readDocument: readLibrary,
      mergeLibraries,
      sameLibrary: (a, b) => JSON.stringify(readLibrary(a)) === JSON.stringify(readLibrary(b)),
      signedOutStatus: "Sign in to save favourites and filter preferences.",
      requireDocumentFits(value) {
        if (new TextEncoder().encode(JSON.stringify(readLibrary(value))).length > 131072) {
          throw new Error("The library is too large to sync. Remove some favourites.");
        }
      },
    },
    render,
  );
}
