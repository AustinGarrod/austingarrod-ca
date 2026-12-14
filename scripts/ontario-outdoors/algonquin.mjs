/** Extract an independent ODbL reference layer. Parse JSON only. Do not run upstream JavaScript. */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const hash = (t) => createHash("sha256").update(t).digest("hex");
const project = resolve(import.meta.dirname, "../..");
const folder = resolve(project, "public/utilities/ontario-outdoors/reference");
const manifest = resolve(project, "src/utilities/ontario-outdoors/algonquin.json");
const file = resolve(folder, "algonquin.geojson");
const credit = "© OpenStreetMap contributors";
const license = "https://opendatacommons.org/licenses/odbl/1-0/";
const via = "https://github.com/stefanfal08-hue/Algonquin-Map/tree/8f66567d2e93bf6b1b7f0044d0245ccd3fe02b48";
const extent = [-79.16, 45.15, -77.39, 46.26];
function line(points) {
  assert(points.length >= 4 && points.length % 2 === 0);
  const out = [];
  for (let j = 0; j < points.length; j += 2) {
    const y = points[j],
      x = points[j + 1];
    assert(
      Number.isFinite(x) &&
        Number.isFinite(y) &&
        x >= extent[0] &&
        x <= extent[2] &&
        y >= extent[1] &&
        y <= extent[3],
    );
    out.push([x, y]);
  }
  return out;
}
function ring(flat, i) {
  const coords = line(flat);
  assert(coords.length >= 4);
  assert.deepEqual(coords[0], coords.at(-1));
  const twiceArea = coords.slice(1).reduce((a, [x, y], n) => a + coords[n][0] * y - coords[n][1] * x, 0);
  return (i === 0) === twiceArea > 0 ? coords : coords.reverse();
}
function feature(type, coordinates, kind, name) {
  assert(typeof name === "string" && name.length <= 180);
  return { type: "Feature", geometry: { type, coordinates }, properties: { kind, name } };
}
if (process.argv[2]) {
  const raw = readFileSync(process.argv[2], "utf8").replaceAll("\r\n", "\n");
  assert.equal(hash(raw), "4f7eef25dc3896f74da244bcc765a65ab5ab68573cb475735ca15cd66955e8e2");
  const data = JSON.parse(raw.slice(raw.indexOf('{"v"'), raw.lastIndexOf("}") + 1));
  assert.equal(data.park, "algonquin");
  // Keep only mapped shorelines, waterways, trail and portage geometry plus names.
  // Never use this reference for species, access rights, regulations or routing.
  const features = [
    ...data.lakes.map((t) =>
      feature(
        "MultiPolygon",
        t.r.map((p) => p.map(ring)),
        "lake",
        t.n,
      ),
    ),
    ...data.rivers.map((t) => feature("LineString", line(t.g), "river", t.n)),
    ...data.trails.map((t) => feature("MultiLineString", t.g.map(line), "trail", t.n)),
    ...data.net.filter((t) => t.k === "p").map((t) => feature("LineString", line(t.g), "portage", t.n)),
  ];
  const note =
    "Algonquin water and trail reference · Converted to GeoJSON and filtered by feature type. Open Database Licence 1.0.";
  const body =
    JSON.stringify({
      type: "FeatureCollection",
      bbox: extent,
      credit,
      license,
      via,
      note,
      date: data.built,
      features,
    }) + "\n";
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, body);
  writeFileSync(
    manifest,
    JSON.stringify(
      {
        date: data.built,
        sha256: hash(body),
        bytes: Buffer.byteLength(body),
        credit,
        license,
        via,
        bounds: extent,
        features: features.length,
      },
      null,
      2,
    ) + "\n",
  );
}
const meta = JSON.parse(readFileSync(manifest));
const geo = readFileSync(file);
assert.equal(geo.length, meta.bytes);
assert.equal(hash(geo), meta.sha256);
const doc = JSON.parse(geo);
assert.equal(doc.license, license);
assert.equal(doc.credit, credit);
assert.equal(doc.features.length, meta.features);
assert.equal(meta.features, 8412);
console.log("Verified Algonquin reference · " + meta.features + " features · " + meta.bytes + " bytes");
