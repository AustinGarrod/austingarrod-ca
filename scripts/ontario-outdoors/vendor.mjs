// Runtime assets are local so the map can load without a connection or a third-party tile service.
// MapLibre dist files: cdnjs/cdnjs, ajax/libs/maplibre-gl/5.7.3 (unmodified).
// PMTiles input: https://github.com/protomaps/PMTiles/blob/3b10e67edb65c6b04549f74c0279cef8328d859c/js/src/index.ts
// To reproduce the native gzip build, pass that source file as the only argument.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const folder = resolve(import.meta.dirname, "../../public/utilities/ontario-outdoors/vendor");
const hash = (text) => createHash("sha256").update(text).digest("hex");
const script = "pmtiles-4.5.0/pmtiles.js";
const known = {
  "maplibre-5.7.3/maplibre-gl-csp.js": "1cfc43c1efc96199b5a76b055084a86a61682a8351ee6ed13ffd2271dfc882ee",
  "maplibre-5.7.3/maplibre-gl-csp-worker.js": "50c2677e0289262d4cbf21086c171fa273e01f634e1eef90b3e0a5bb628ffe96",
  "maplibre-5.7.3/maplibre-gl.css": "43c1d886b5fdf0aac4e7135bd6f84b823d9f48283a648012665f9be52c01389f",
  "maplibre-5.7.3/LICENSE.txt": "ee5fc05a0677eaf69601d2c7db0d9ecd6cc27c3abc1d0733bc9ed34707cf8ef2",
  [script]: "1be5423525e55ba4e784bebd6ddb76103c885637ae45d6f8e964469c30203de7",
  "pmtiles-4.5.0/LICENSE.txt": "c5430dc019512cc4f4fe8c89e9f57bc5cd3096916847fba4bb7e632d55f86579",
};
if (process.argv[2]) {
  const original = (await readFile(process.argv[2], "utf8")).replaceAll("\r\n", "\n");
  assert.equal(
    hash(original),
    "87e78ce79858e74d70a23fe2f91a8008803d531416077666159b43c6a4ac09ee",
    "Unexpected PMTiles source",
  );
  const contents = original
    .replace('import { decompressSync } from "fflate";', "")
    .replace('export * from "./adapters";', "")
    .replace(
      "return decompressSync(new Uint8Array(buf));",
      'throw new Error("This browser does not support gzip map archives.");',
    );
  const { build } = await import("esbuild");
  const output = await build({
    stdin: {
      contents: "export {PMTiles,FileSource,FetchSource} from './index';",
      loader: "ts",
      resolveDir: import.meta.dirname,
    },
    plugins: [
      {
        name: "reader",
        setup(b) {
          b.onResolve({ filter: /^\.\/index$/ }, () => ({ path: "index.ts", namespace: "reader" }));
          b.onLoad({ filter: /.*/, namespace: "reader" }, () => ({ contents, loader: "ts" }));
        },
      },
    ],
    tsconfigRaw: { compilerOptions: { strict: true } },
    bundle: true,
    format: "iife",
    globalName: "pmtiles",
    minify: true,
    target: "es2022",
    write: false,
    banner: { js: "/** PMTiles 4.5.0 (BSD-3-Clause) Protomaps LLC. Native gzip build. See LICENSE.txt. */" },
  });
  const result = output.outputFiles[0].text;
  assert.equal(hash(result), known[script], "Unexpected build output. Use the locked version of esbuild.");
  await writeFile(resolve(folder, script), result);
}
for (const [path, digest] of Object.entries(known)) {
  assert.equal(hash(await readFile(resolve(folder, path))), digest, "Review vendor change in " + path);
}
console.log("Verified MapLibre GL JS 5.7.3 and PMTiles 4.5.0");
