import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { huntingAuthorities, huntingMap, huntingSources } from "./hunting.mjs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { fishingCatalogue } from "./fishing-catalog.mjs";

const path = resolve(import.meta.dirname, "../../public/utilities/ontario-outdoors/data");
const digest = (data) => createHash("sha256").update(data).digest("hex");
const files = {};
for (const name of ["roads", "trails", "relief"]) {
  const info = JSON.parse(
    await readFile(resolve(import.meta.dirname, "../../src/utilities/ontario-outdoors/" + name + ".json")),
  );
  const content = await readFile(resolve(path, "../reference/" + name + ".pmtiles"));
  assert.equal(content.length, info.bytes);
  assert.equal(digest(content), info.sha256);
  assert.equal(content.toString("ascii", 0, 7), "PMTiles");
}
async function register(name) {
  const bytes = await readFile(resolve(path, name));
  files[name] = { bytes: bytes.length, sha256: digest(bytes) };
  return JSON.parse(bytes);
}
function index(rows) {
  const ids = new Set();
  for (const row of rows) {
    assert.match(row.id, /^[a-z0-9-]{1,150}$/);
    assert(!ids.has(row.id), "Duplicate " + row.id);
    ids.add(row.id);
  }
  return ids;
}
const check = process.argv.includes("--check");
const fishing = await fishingCatalogue(path, check);
if (!check) await mkdir(resolve(path, "hunt"), { recursive: true });
// Keep the previous guide's source inputs separate from the public hunting
// edition. Only the authenticated entries below are installed or monitored.
async function publish(name, project) {
  const content = JSON.stringify(project(JSON.parse(await readFile(resolve(path, name))))) + "\n";
  const file = resolve(path, "hunt", name);
  if (check) assert.equal(digest(await readFile(file)), digest(content), "Rebuild hunt/" + name);
  else await writeFile(file, content);
  return register("hunt/" + name);
}
const hunting = await publish("hunting.json", huntingMap);
const authorities = await publish("authorities.json", huntingAuthorities);
const sources = await publish("sources.json", huntingSources);
const atlas = await publish("atlas.json", (a) => ({
  ...a,
  layers: a.layers.filter((l) => l.kind !== "fmz"),
}));
await register("overview.json");
const sourceIds = index(sources);
const sourceById = new Map(sources.map((s) => [s.id, s]));
const authorityIds = index(authorities);
assert.equal(authorities.filter((a) => ["upper", "municipality"].includes(a.kind)).length, 444);
assert.equal(new Set(hunting.units).size, hunting.units.length);
assert.equal(hunting.units.length, 151);
assert.deepEqual(new Set(Object.keys(hunting.districts)), new Set(hunting.units));
const districts = new Set(authorities.filter((a) => a.kind === "municipality").map((a) => a.area));
assert.deepEqual(new Set(Object.values(hunting.districts).flat()), districts);
const rules = hunting.rules;
assert(
  rules.every((r) => r.mode !== "open" || r.methods.length),
  "Missing hunting method",
);
assert(
  hunting.rules.every((r) => r.seasonType && (!r.huntCode || r.controlled)),
  "Missing season classification",
);
index(rules);
for (const s of sources) {
  const url = new URL(s.url);
  assert(url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash, s.id);
}
for (const a of authorities) {
  assert(a.contact.startsWith("https://"), a.id);
  assert(!a.parent || authorityIds.has(a.parent), a.id);
  assert(!a.research.source || sourceIds.has(a.research.source), a.id);
  if (["municipality", "upper", "authority"].includes(a.kind)) {
    assert.equal(sourceById.get(a.research.source)?.scope, "local:" + a.id, "Wrong jurisdiction for " + a.id);
  }
  for (const phone of [a.phone, a.secondPhone?.number].filter(Boolean)) {
    assert.match(phone, /^[\d ()-]+$/, a.id);
    assert.match(phone.replace(/\D/g, ""), /^(?:311|1?\d{10})$/, a.id);
  }
  if (a.extension) assert.match(a.extension, /^\d{1,6}$/, a.id);
  for (const rule of a.rules) assert(sourceIds.has(rule.source), rule.id);
}
for (const rule of rules) {
  assert(sourceIds.has(rule.source), rule.id);
  assert(rule.mode !== "open" || rule.windows.length, rule.id);
  for (const [a, b] of rule.windows) {
    assert(
      a <= b && new Date(a).toISOString().startsWith(a) && new Date(b).toISOString().startsWith(b),
      rule.id,
    );
  }
}
for (const layer of atlas.layers) {
  assert.match(layer.file, /^boundaries\/[a-z-]+\.geojson$/);
  const data = await register(layer.file);
  assert.equal(files[layer.file].sha256, layer.sha256);
  assert.equal(data.features.length, layer.features);
  if (layer.kind === "wmu")
    assert.deepEqual(new Set(data.features.map((f) => f.properties.code)), new Set(hunting.units));
  for (const feature of data.features) {
    const id = feature.properties.authority;
    if (id) assert(authorityIds.has(id), id);
  }
}
const edition = digest(JSON.stringify(files));
const profile = JSON.parse(
  await readFile(resolve(import.meta.dirname, "../../src/data/profile.json"), "utf8"),
);
const utility = profile.utilities.find((u) => u.slug === "ontario-outdoors");
assert(utility, "Missing Ontario Hunting & Fishing Map entry");
const mapIndex = await readFile(resolve(path, "../maps.json"));
const regions = JSON.parse(mapIndex);
if (utility.status !== "Preview" || regions.regions.length || regions.packs.length) {
  const gate = JSON.parse(await readFile(resolve(path, "../launch.json"), "utf8").catch(() => "null"));
  // The preview can reuse the existing published archives while the new
  // guide awaits review, only with the original map index and geometry.
  let reuse = false;
  if (utility.status === "Preview" && gate && (gate.edition !== edition || gate.fishingEdition !== fishing.edition)) {
    const legacy = JSON.parse(await readFile(resolve(import.meta.dirname, "legacy-catalog.json")));
    reuse =
      gate.edition === digest(JSON.stringify(legacy.files)) &&
      [...atlas.layers, ...fishing.atlas.layers].every((l) => legacy.files[l.file]?.sha256 === l.sha256);
  }
  assert(
    gate &&
      ((gate.edition === edition && gate.fishingEdition === fishing.edition) || reuse) &&
      gate.maps === digest(mapIndex) &&
      regions.regions.length > 0,
    "Complete npm run outdoors:readiness with the current boundaries, source review and HostPapa checks first",
  );
}
const json = JSON.stringify({ schema: 2, edition, files }) + "\n";
const file = resolve(path, "catalog.json");
if (process.argv.includes("--check"))
  assert.equal(await readFile(file, "utf8"), json, "Build the catalogue after data changes");
else await writeFile(file, json);
console.log(
  "Hunting " +
    edition.slice(0, 12) +
    " · " +
    rules.length +
    " rules · " +
    authorities.length +
    " authorities and sites · " +
    sources.length +
    " source records",
);
