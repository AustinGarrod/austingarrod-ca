// Local dist only. Synthetic tiles and a signed-out session keep this independent
// of the geocoder, map provider, analytics, saved measurements and user location.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect } from "@playwright/test";

const origin = "http://127.0.0.1:" + Number(process.env.PORT || 4321);
const output = resolve("output/radius-print");
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, serviceWorkers: "block" });
    const errors = [];
    let tiles = 0;
    const modules = new Map();
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.hostname === "tile.openstreetmap.org") {
        tiles++;
        return route.fulfill({ contentType: "image/svg+xml", body:
          '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#edf2f4" stroke="#b0c1d1"/><path d="M0 140L256 120" stroke="#bbc"/></svg>' });
      }
      if (url.origin !== origin || route.request().method() !== "GET") return route.abort();
      if (url.pathname.startsWith("/_astro/") && url.pathname.endsWith(".js")) {
        modules.set(url.pathname, (modules.get(url.pathname) || 0) + 1);
      }
      if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { enabled: true, user: null, csrfToken: "local" } });
      return route.continue();
    });
    await page.goto(origin + "/utilities/radius-map/");
    const toggle = page.locator("#panel-toggle");
    const print = page.getByRole("button", { name: "Print map" });
    await expect(page.locator("#map .leaflet-tile-loaded").first()).toBeAttached();
    const hints = await page.locator('head link[rel="modulepreload"]').evaluateAll(links => links.map(link => new URL(link.href).pathname));
    assert.ok(hints.length, "Discover map imports in the document head");
    for (const path of hints) assert.equal(modules.get(path), 1, `Expected one download of ${path}`);
    await expect(page.locator("#print-map")).toBeDisabled();
    await page.locator("#location-search").fill("43.65, -79.38");
    await page.locator("#location-search").press("Enter");
    await expect(page.locator("#map .leaflet-overlay-pane path")).toBeVisible();
    if (width === 390) await toggle.click();
    await expect(print).toBeEnabled();
    await page.evaluate(() => { window.print = () => { window.printRequested = true; }; });
    await print.click();
    expect(await page.evaluate(() => window.printRequested)).toBe(true);
    await expect(page.locator("#map .leaflet-tile:not(.leaflet-tile-loaded)")).toHaveCount(0);
    const loadedTiles = tiles;
    for (const format of ["A4", "Letter"]) {
      const path = resolve(output, `map-${width}-${format}.pdf`);
      await page.pdf({ path, format, printBackground: true });
      execFileSync(process.env.PYTHON || "python", ["-c", `
from pypdf import PdfReader
import sys
pdf = PdfReader(sys.argv[1])
assert len(pdf.pages) == 1
page = pdf.pages[0]
text = " ".join(page.extract_text().split())
assert all(label in text for label in ["10 km radius", "20 km diameter", "43.65000", "OpenStreetMap contributors", "openstreetmap.org/copyright"]), text
assert not any(label in text for label in ["Sign in", "Save measurement", "Search results", "Print map"]), text
assert abs(float(page.mediabox.width) - (595 if sys.argv[2] == "A4" else 612)) < 2
`, path, format], { stdio: "inherit" });
      await expect(page.locator("#print-measurement")).toHaveText("");
      await expect(page.locator("#map .leaflet-overlay-pane path")).toBeVisible();
      assert.equal(tiles, loadedTiles, "Printing must reuse existing tiles");
    }
    await page.locator("#measurement-value").fill("0");
    await expect(print).toBeDisabled();
    await page.emulateMedia({ media: "print" });
    await expect(page.locator("html")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    expect(errors).toEqual([]);
    console.log(`Print passed at ${width}px for A4 and Letter.`);
    await page.close();
  }
} finally {
  await browser.close();
}
