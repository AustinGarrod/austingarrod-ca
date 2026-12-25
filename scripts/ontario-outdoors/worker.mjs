import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";

const dist = resolve(import.meta.dirname, "../../dist");
const app = "/utilities/ontario-outdoors/";
const path = join(dist, app);
const release = JSON.parse(await readFile(join(path, "utility-release.json"), "utf8"));
const urls = new Set([
  app,
  app + "manifest.webmanifest",
  ...release.assets,
  "/fonts/inter-latin.var.woff2",
  "/fonts/jetbrains-mono-latin.var.woff2",
]);
for (const sub of ["vendor", "icons"]) {
  for (const file of await readdir(join(path, sub), { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || !/\.(js|css|svg|png)$/.test(file.name)) continue;
    const rel = join(file.parentPath, file.name).slice(path.length).replaceAll("\\", "/").replace(/^\//, "");
    urls.add(app + rel);
  }
}
const assets = [...urls].sort();
const hashes = {};
for (const url of assets) {
  if (!url.startsWith(app) && !/^\/(?:fonts|_astro)\/[\w.-]+$/.test(url))
    throw new Error("Unsafe offline asset " + url);
  const body = await readFile(join(dist, url === app ? url + "index.html" : url));
  hashes[url] = createHash("sha256").update(body).digest("hex");
}
const source = await readFile(resolve(import.meta.dirname, "shell.js"), "utf8");
const version = createHash("sha256").update(source).update(JSON.stringify(hashes)).digest("hex");
const body =
  "const APP = " +
  JSON.stringify(app) +
  ", VERSION = " +
  JSON.stringify(version) +
  ", RELEASE = " +
  JSON.stringify(release.version) +
  ";\n" +
  "const SHELL = " +
  JSON.stringify(hashes, null, 2) +
  ";\n" +
  source;
await writeFile(join(path, "sw.js"), body);
console.log("Ontario Hunting & Fishing Map shell · " + assets.length + " files · " + version.slice(0, 12));
