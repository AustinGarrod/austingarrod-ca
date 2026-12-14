/** Natural Earth (public domain) and OHN (Open Government Licence – Ontario).
 * Planning context only. These outlines never determine the applicable rules.
 * Input directory: natural-earth-vector/geojson at ca96624a56bd078437bca8184e78163e5039ad19.
 * The Git object IDs pin the reviewed source files (including trailing newlines).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const parts = [
  ["ne_50m_admin_1_states_provinces", "1a362ae0bfbe1f2768071e58a2905a5561039703", "land"],
  ["ne_10m_lakes", "e48ec603e0943b62f8c81960fb990bb6bab4a4a8", "lake"],
  ["ne_10m_lakes_north_america", "77bcc0e9fbfd65964b38cf9dd2de64cb6bed3ba1", "lake"],
  ["ne_10m_rivers_lake_centerlines", "61a0d7137a6ff1113cc259525e7479c63d5fec86", "river"],
];
const input = process.argv[2];
assert(input, "Provide the Natural Earth geojson directory");
const path = resolve(import.meta.dirname, "../../public/utilities/ontario-outdoors/data/overview.json");
const features = [];
const outlines = new Map([
  ["X16-BELLS", "Bells Lake"],
  ["X17-CROWE", "Crowe Lake"],
  ["X17-BALSAM", "Balsam Lake"],
  ["X17-MITCHELL", "Mitchell Lake"],
  ["X17-SCUGOG", "Lake Scugog"],
]);
const inRegion = (p, base) =>
  typeof p[0] === "number"
    ? base
      ? p[0] >= -107 && p[0] <= -62 && p[1] >= 34 && p[1] <= 64
      : p[0] >= -99 && p[0] <= -71 && p[1] >= 39 && p[1] <= 60
    : p.some((c) => inRegion(c, base));
for (const [name, version, kind] of parts) {
  const raw = readFileSync(resolve(input, name + ".geojson"));
  const hash = createHash("sha1")
    .update("blob " + raw.length + "\0")
    .update(raw)
    .digest("hex");
  assert.equal(hash, version, "Natural Earth input differs · " + name);
  for (const { properties: p, geometry: g } of JSON.parse(raw).features) {
    if (!inRegion(g.coordinates, kind === "land")) continue;
    const row = { name: p.name || p.name_en || "", kind: p.iso_3166_2 === "CA-ON" ? "ontario" : kind };
    if (kind === "lake" && ["Lake Scugog", "Balsam Lake"].includes(row.name)) continue;
    features.push({ type: "Feature", properties: row, geometry: { type: g.type, coordinates: g.coordinates } });
  }
}
const url = "https://data.ontario.ca/en/dataset/ontario-hydro-network-waterbody";
const via =
  "https://github.com/kaso1978/fish-season-finder/blob/65e9767f7f2dcdbeaa00d47e4b43e8b9a09c52ad/index.html";
const raw = readFileSync(resolve(input, "ohn-source.html"));
assert.equal(
  createHash("sha1")
    .update("blob " + raw.length + "\0")
    .update(raw)
    .digest("hex"),
  "757c4cff5ddd5eb7d4ba0be54c63aa40921771b9",
  "Use the pinned OHN extract",
);
// Parse just the polygon coordinates. Do not execute any source code or take
// legal descriptions, labels or rule assignments from the third-party viewer.
for (const line of raw.toString("utf8").split("\n")) {
  const id = /^\s*\{id:'(X(?:16|17)-[A-Z]+)', kind:'waterbody',/.exec(line)?.[1];
  if (!outlines.has(id)) continue;
  assert(line.includes("precision:'drawn'") && line.endsWith("}},"));
  const { type, coordinates } = JSON.parse(line.slice(line.indexOf("geometry:") + 9, -2));
  assert.equal(type, "MultiPolygon");
  // The extract contains two different Bells Lakes. Keep the one at 44°19'N, 80°44'W.
  const polygons = coordinates.filter((p) => id !== "X16-BELLS" || p[0][0][0] < -80);
  assert(polygons.length > 0 && polygons.flat(2).every(([x, y]) => x >= -81 && x <= -77 && y >= 44 && y < 45));
  features.push({
    type: "Feature",
    properties: { name: outlines.get(id), kind: "lake", source: "OHN" },
    geometry: { type, coordinates: polygons },
  });
  outlines.delete(id);
}
assert.equal(outlines.size, 0);
assert.equal(features.filter((r) => r.properties.kind === "ontario").length, 1);
const ohn = { url, via, credit: "Contains information licensed under the Open Government Licence – Ontario." };
writeFileSync(path, JSON.stringify({ type: "FeatureCollection", ohn, features }) + "\n");
for (const kind of ["land", "lake", "river"])
  console.log(kind, features.filter((f) => f.properties.kind === kind).length);
