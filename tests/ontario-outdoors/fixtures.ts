import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Rulebook } from "../../src/utilities/ontario-outdoors/rules";
import type { Guide, Query, Check } from "../../src/utilities/ontario-outdoors/model";
import { defaults } from "../../src/utilities/ontario-outdoors/library";

export const path = resolve("public/utilities/ontario-outdoors/data");
export const file = (name: string) => JSON.parse(readFileSync(resolve(path, name + ".json"), "utf8"));
export const now = Date.UTC(2026, 6, 4, 12);
export const data: Guide = {
  fishing: file("fishing"),
  hunting: file("hunting"),
  trapping: file("trapping"),
  locations: file("waters"),
  authorities: file("authorities"),
  sources: file("sources"),
  access: file("access"),
  bulletin: null,
};
export const q: Query = { ...defaults, zone: "17", species: "fishing:walleye", date: "2026-07-04" };
export function fixture(exceptions: Record<string, Partial<Check>> = {}) {
  const checks = Object.fromEntries(
    data.sources.map((s) => [
      s.id,
      { checkedAt: now / 1000, approved: true, pending: false, ...exceptions[s.id] },
    ]),
  );
  return new Rulebook({
    ...data,
    bulletin: { edition: file("catalog").edition, revision: 1, checks, changes: {}, local: {} },
  });
}
