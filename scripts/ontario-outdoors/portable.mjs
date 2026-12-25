/** Make a self-contained, read-only file from a built public route. No accounts or host access. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, dirname, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "../..");
const dir = resolve(root, "dist"),
  route = "/utilities/ontario-outdoors/";
const output = resolve(root, "output/ontario-outdoors/Ontario Hunting & Fishing Map.html");
function asset(path) {
  const target = resolve(dir, "." + path);
  assert(path.startsWith("/") && target.startsWith(dir + sep));
  return readFileSync(target);
}
const text = (path) => asset(path).toString("utf8");
const hash = (data) => createHash("sha256").update(data).digest("hex");
const compress = (data) => gzipSync(data, { level: 9 }).toString("base64");
const catalogue = JSON.parse(text(route + "data/catalog.json"));
assert.equal(catalogue.edition, hash(JSON.stringify(catalogue.files)));
const read = (name, index = catalogue) => {
  const data = asset(route + "data/" + name);
  assert.equal(index.files[name].sha256, hash(data), name);
  return JSON.parse(data);
};
const atlas = read("hunt/atlas.json");
const snapshot = {
  edition: catalogue.edition,
  atlas,
  overview: read("overview.json"),
  sources: read("hunt/sources.json"),
  authorities: read("hunt/authorities.json"),
  hunting: read("hunt/hunting.json"),
  bulletin: null,
  boundaries: atlas.layers.flatMap((l) => read(l.file).features),
};
const fishIndex = JSON.parse(text(route + "data/fish/catalog.json"));
assert.equal(fishIndex.edition, hash(JSON.stringify(fishIndex.files)));
const fishRead = (name) => read(name, fishIndex);
const fishAtlas = fishRead("fish/atlas.json");
for (const [key, meta] of Object.entries(fishIndex.files)) {
  if (catalogue.files[key]) assert.equal(catalogue.files[key].sha256, meta.sha256, key);
}
const fish = {
  edition: fishIndex.edition,
  atlas: fishAtlas,
  bulletin: null,
  fishing: fishRead("fish/fishing.json"),
  locations: fishRead("fish/waters.json"),
  sources: fishRead("fish/sources.json"),
  authorities: fishRead("fish/authorities.json"),
  access: fishRead("access.json"),
  boundaries: fishRead("boundaries/fmz.geojson").features,
};
const bundle = await build({
  absWorkingDir: root,
  entryPoints: ["src/utilities/ontario-outdoors/app.ts"],
  bundle: true,
  format: "iife",
  globalName: "fieldGuide",
  platform: "browser",
  target: "es2022",
  write: false,
  minify: true,
  define: { "import.meta.env.PROD": "false", "import.meta.env.DEV": "false" },
});
const vendor = route + "vendor/";
const gl = vendor + "maplibre-5.7.3/";
const credits = [
  "maplibre-5.7.3/LICENSE.txt",
  "pmtiles-4.5.0/LICENSE.txt",
  "towny/LICENSE.md",
  "openwoodsmap/LICENSE.md",
]
  .map((file) => file + "\n" + text(vendor + file))
  .join("\n\n");
const script = (js) => "<script>" + js.replace(/<\/script/gi, "<\\/script") + "</script>";
// Keep source provenance next to the full public snapshot. Treat all data as bytes or text.
async function boot() {
  function encoded(id) {
    const source = document.getElementById(id);
    const data = atob(source.textContent),
      bytes = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
    source.remove();
    return bytes;
  }
  async function unpack(id) {
    return new Response(new Blob([encoded(id)]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  }
  try {
    const [guide, worker, reference, angling] = await Promise.all([
      unpack("atlas"),
      unpack("field-worker"),
      unpack("algonquin"),
      unpack("angling"),
    ]);
    const url = URL.createObjectURL(new Blob([worker], { type: "text/javascript" }));
    const catalogue = JSON.parse(guide);
    const fish = JSON.parse(angling);
    fish.overview = catalogue.overview;
    fish.boundaries.push(...catalogue.boundaries.filter((b) => b.properties.kind !== "wmu"));
    fieldGuide.startOutdoors({
      catalogue,
      fish,
      worker: url,
      reference: JSON.parse(reference),
      roads: encoded("roads").buffer,
      trails: encoded("trails").buffer,
      relief: encoded("relief").buffer,
    });
  } catch {
    document.querySelector("#od-loading").textContent =
      "This file requires a current browser with gzip support. Reopen the original file in Chrome, Edge, Firefox or Safari.";
  }
}
const policy =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; worker-src blob:; connect-src blob: data:; object-src 'none'; form-action 'none'; base-uri 'none'";
const inline = text(route + "index.html")
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
  .replace(/<link\b[^>]*>/gi, (tag) => {
    if (!tag.includes('rel="stylesheet"')) return "";
    const url = tag.match(/href="([^"]+)"/)[1];
    return (
      "<style>" +
      text(url).replace(
        /url\(["']?(\/fonts\/[\w.-]+\.woff2)["']?\)/g,
        (_, path) => "url(data:font/woff2;base64," + asset(path).toString("base64") + ")",
      ) +
      "</style>"
    );
  })
  .replace(/(<a\b[^>]*?href=")(\/[^"]*)"/g, '$1https://austingarrod.ca$2"')
  .replace(
    /<head\b[^>]*>/,
    (tag) =>
      tag +
      '<meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="' +
      policy +
      '">',
  )
  .replace(/<title>[^<]*<\/title>/, "<title>Ontario Hunting & Fishing Map · Local preview</title>")
  .replace(/<\/body>/, () =>
    [
      '<script type="text/plain" id="licences">' + credits.replaceAll("<", "&lt;") + "</script>",
      '<script type="text/plain" id="atlas">' + compress(JSON.stringify(snapshot)) + "</script>",
      '<script type="text/plain" id="angling">' + compress(JSON.stringify(fish)) + "</script>",
      '<script type="text/plain" id="algonquin">' +
        compress(asset(route + "reference/algonquin.geojson")) +
        "</script>",
      '<script type="text/plain" id="trails">' +
        asset(route + "reference/trails.pmtiles").toString("base64") +
        "</script>",
      '<script type="text/plain" id="relief">' +
        asset(route + "reference/relief.pmtiles").toString("base64") +
        "</script>",
      '<script type="text/plain" id="roads">' +
        asset(route + "reference/roads.pmtiles").toString("base64") +
        "</script>",
      script(text(vendor + "pmtiles-4.5.0/pmtiles.js")),
      '<script type="text/plain" id="field-worker">' +
        compress(asset(gl + "maplibre-gl-csp-worker.js")) +
        "</script>",
      script(text(gl + "maplibre-gl-csp.js")),
      script(bundle.outputFiles[0].text),
      script("(" + boot.toString() + ")()"),
      "</body>",
    ].join("\n"),
  );
assert(!/<(?:script|img)\b[^>]*\bsrc=/.test(inline) && inline.includes('id="atlas"'));
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, inline);
console.log(output, Buffer.byteLength(inline), hash(inline));
