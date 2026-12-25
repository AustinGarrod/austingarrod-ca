import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const ontario = "https://www.ontario.ca/";
const resources = [
  [
    "fish-pdf-2027",
    "2027 Ontario Fishing Regulations Summary",
    "files/2026-12/mnr-2027-fishing-regulations-summary-en-2026-12-11.pdf",
  ],
  ["fish-bait", "Bait management zones and exceptions", "document/ontario-fishing-regulations-summary/bait"],
  ["fish-ice", "Ice fishing rules, lines and huts", "page/ice-fishing"],
  [
    "fish-sanctuaries",
    "Fish sanctuary variation order",
    "page/fish-sanctuary-variation-order-including-special-waters-closed-sport-and-commercial-fishing",
  ],
].map(([id, title, path]) => ({ id, title, url: ontario + path, scope: "fishing" }));

// The annual zone chapter is the authority for the winter closure.
// Use the same inclusive spans on the park card and in the angling calendar.
function algonquinRules(guide) {
  const winter = guide.rules.find((r) => r.year === 2027 && r.link === "s107036007");
  assert.equal(winter.area, "Algonquin Park.");
  return [
    ...winter.windows.map(([from, through], i) => ({
      id: "park-algonquin-fish-2027-" + i,
      activity: "fishing",
      from,
      through,
      effect: "closed",
      applies: "Winter sanctuary",
      source: "fmz-15",
      text:
        "Fishing is closed throughout Algonquin Park through " +
        through +
        ". Individual waters may have longer closures.",
    })),
    {
      id: "park-algonquin-fish-2027-2",
      activity: "fishing",
      from: "2027-01-01",
      through: "2027-12-31",
      effect: "restricted",
      applies: "Bait collection",
      source: "fmz-15",
      text: "No dip nets or baitfish traps for collecting baitfish in the park.",
    },
  ];
}

// The two catalogues reference the same overview and local geometry by digest.
// A new fishing year never changes the hunting monitor or its corrections.
export async function fishingCatalogue(path, check) {
  const files = {};
  const read = async (name) => readFile(resolve(path, name));
  async function register(name) {
    const content = await read(name);
    files[name] = { bytes: content.length, sha256: hash(content) };
    return JSON.parse(content);
  }
  async function project(name, select) {
    const target = "fish/" + name;
    const content = JSON.stringify(select(JSON.parse(await read(name)))) + "\n";
    if (check) assert.equal(hash(await read(target)), hash(content), "Rebuild " + target);
    else await writeFile(resolve(path, target), content);
    return register(target);
  }
  const guide = await register("fish/fishing.json");
  const locations = await register("fish/waters.json");
  const access = await register("access.json");
  const authorities = await project("authorities.json", (rows) =>
    rows.map((a) => ({
      ...a,
      research: { ...a.research, screened: a.research?.screened?.filter((x) => x === "fishing") },
      rules: [
        ...a.rules.filter((r) => r.activity === "both" || r.activity === "fishing"),
        ...(a.id === "park-algonquin" ? algonquinRules(guide) : []),
      ],
    })),
  );
  const sources = await project("sources.json", (rows) => [
    ...rows.filter((s) => /^(?:fishing$|fmz:|map:(?!wmu)|directory:|local:)/.test(s.scope)),
    ...resources,
  ]);
  const atlas = await project("atlas.json", (a) => ({
    ...a,
    layers: a.layers.filter((layer) => layer.kind !== "wmu"),
  }));
  await register("overview.json");
  const zones = new Set(Array.from({ length: 20 }, (_, i) => String(i + 1)));
  for (const layer of atlas.layers) {
    assert.match(layer.file, /^boundaries\/[a-z-]+\.geojson$/);
    const data = await register(layer.file);
    assert.equal(files[layer.file].sha256, layer.sha256);
    assert.equal(data.features.length, layer.features);
    if (layer.kind === "fmz") assert.deepEqual(new Set(data.features.map((f) => f.properties.code)), zones);
  }
  assert(atlas.layers.some((layer) => layer.kind === "fmz"));
  const identifiers = (entries) => {
    const ids = new Set(entries.map((r) => r.id));
    assert.equal(ids.size, entries.length, "Duplicate identifier");
    return ids;
  };
  const ids = identifiers(sources);
  for (const s of sources) {
    const u = new URL(s.url);
    assert(u.protocol === "https:" && !u.port && !u.username && !u.password && !u.hash, s.id);
  }
  for (const area of authorities) {
    for (const rule of area.rules) assert(ids.has(rule.source), rule.id);
    if (area.research?.source) assert(ids.has(area.research.source), area.id);
  }
  assert.equal(locations.edition, guide.sha256);
  assert(identifiers(locations.waters).size >= 12850);
  assert.equal(access.sites.length, 2427);
  identifiers(guide.rules);
  for (const r of guide.rules) {
    assert.match(r.id, /^[a-z0-9-]{1,150}$/);
    assert(zones.has(r.zone) && ids.has(r.source), r.id);
    assert(["water", "zone", "visitor", "opportunity", "sanctuary"].includes(r.kind), r.id);
    assert([2026, 2027].includes(r.year) && r.id.includes("-" + r.year + "-"), r.id);
    assert(["open", "inherit", "closed", "restricted"].includes(r.mode), r.id);
    assert(r.mode === "inherit" ? !r.windows.length && r.link : r.windows.length, r.id);
    for (const [a, b] of r.windows) {
      assert(
        a <= b &&
          a >= r.year + "-01-01" &&
          b <= r.year + "-12-31" &&
          new Date(a).toISOString().startsWith(a) &&
          new Date(b).toISOString().startsWith(b),
        r.id,
      );
    }
  }
  for (const year of [2026, 2027]) {
    const general = guide.rules.filter((r) => r.kind === "zone" && r.year === year);
    assert.deepEqual(new Set(general.map((r) => r.zone)), zones);
    assert.equal(general.length, 344);
  }
  const edition = hash(JSON.stringify(files));
  const json = JSON.stringify({ schema: 2, edition, files }) + "\n";
  if (check)
    assert.equal(
      await readFile(resolve(path, "fish/catalog.json"), "utf8"),
      json,
      "Rebuild the fishing catalogue",
    );
  else await writeFile(resolve(path, "fish/catalog.json"), json);
  console.log(
    "Fishing " +
      edition.slice(0, 12) +
      " · " +
      guide.rules.length +
      " angling records · " +
      locations.waters.length +
      " waters · " +
      sources.length +
      " sources",
  );
  return { edition, atlas };
}
