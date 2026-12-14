/** Real loopback traffic is needed for a service worker's own update requests. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { expect } from "@playwright/test";
import { app } from "./site.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const content = (path) => readFileSync(resolve("dist", "." + path));
const types = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".geojson": "application/geo+json",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

export async function exerciseUpdate(browser) {
  const worker = content(app + "sw.js").toString();
  const shell = JSON.parse(worker.match(/const SHELL = (\{[^;]+\});/)[1]);
  const release = JSON.parse(content(app + "utility-release.json"));
  const version = hash("Ontario Outdoors update test");
  const first = content(app + "index.html").toString();
  const second = first.replace(release.version, version);
  const landmark = app + "icons/icon-maskable-512.png";
  const extra = app + "icons/test-update.svg";
  const bytes = "<svg xmlns='http://www.w3.org/2000/svg'></svg>";
  const update = worker
    .replace(/VERSION = "[a-f0-9]+"/, 'VERSION = "' + hash(second) + '"')
    .replace(release.version, version)
    .replace(
      /const SHELL = \{[^;]+\};/,
      "const SHELL = " +
        JSON.stringify({
          ...shell,
          [app]: hash(second),
          [extra]: hash(bytes),
        }) +
        ";",
    );
  const paths = new Set([
    ...Object.keys(shell),
    app + "maps.json",
    app + "data/catalog.json",
    ...Object.keys(JSON.parse(content(app + "data/catalog.json")).files).map((name) => app + "data/" + name),
  ]);
  let published = false,
    disconnected = false,
    hits = 0;
  const pending = [];
  const host = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    if (disconnected) return res.destroy();
    if (!["GET", "HEAD"].includes(req.method)) return res.writeHead(405).end();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", types[extname(path)] ?? "text/html");
    if (path === app) return res.end(published ? second : first);
    if (path === app + "utility-release.json")
      return res.end(JSON.stringify(published ? { ...release, version } : release));
    if (path === app + "sw.js") return res.end(published ? update : worker);
    if (path === extra) {
      pending.push(res);
      return;
    }
    if (path === "/api/v1/auth.php") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ enabled: false, user: null }));
    }
    if (path === landmark && req.method === "GET") hits++;
    if (paths.has(path)) return res.end(content(path));
    res.writeHead(404).end();
  });
  await new Promise((done) => host.listen(0, "127.0.0.1", done));
  const url = "http://127.0.0.1:" + host.address().port + app;
  const context = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true });
  const page = await context.newPage();
  const offline = page.locator('[data-tab="offline"]');
  const flag = page.locator("#od-offline .od-row .od-flag").first();
  const marker = page.locator("[data-utility-version]");
  const apply = page.locator("[data-utility-update-now]");
  const saved = async (expected) => {
    await expect(marker).toHaveAttribute("data-utility-version", expected);
    await offline.click();
    await expect(flag).toHaveText("On device", { timeout: 15000 });
  };
  const disconnect = async (expected) => {
    disconnected = true;
    await context.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await saved(expected);
  };
  const attempt = async () => {
    disconnected = false;
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => pending.length, { timeout: 15000 }).toBe(1);
    await expect(flag).toHaveText("Saving…");
    await apply.click();
    await expect(apply).toHaveAttribute("aria-disabled", "true");
    await expect(page.locator("[data-utility-update-message]")).toHaveText("Saving update…");
    await expect(marker).toHaveAttribute("data-utility-version", release.version);
  };
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await saved(release.version);
    assert.equal(hits, 1);
    published = true;
    await attempt();
    pending.shift().end("damaged asset");
    await expect(page.locator("[data-utility-update-message]")).toContainText("Couldn’t save", {
      timeout: 15000,
    });
    await disconnect(release.version);
    await attempt();
    pending.shift().end(bytes);
    await expect(marker).toHaveAttribute("data-utility-version", version, { timeout: 15000 });
    await disconnect(version);
    assert.equal(hits, 1, "Unchanged icon should have been reused");
    assert.equal(
      await page.evaluate(
        async () =>
          (await caches.keys()).filter((k) => k.startsWith("austingarrod-ontario-outdoors-")).length,
      ),
      1,
    );
    console.log("Interrupted update kept the old copy. Verified retry survived immediate offline reload.");

    // Losing part of the current version must not leave a false ready label.
    const removed = await page.evaluate(async (path) => {
      const name = (await caches.keys()).find((k) => k.startsWith("austingarrod-ontario-outdoors-"));
      return (await caches.open(name)).delete(path);
    }, landmark);
    assert(removed);
    await page.reload({ waitUntil: "domcontentloaded" });
    await offline.click();
    await expect(flag).toHaveText("Not ready");
    disconnected = false;
    await context.setOffline(false);
    await expect(flag).toHaveText("On device", { timeout: 15000 });
    assert.equal(hits, 2);
    await disconnect(version);
    console.log("A missing offline file cleared readiness and was restored on reconnect.");
  } finally {
    await context.close();
    host.closeAllConnections();
    host.close();
  }
}
