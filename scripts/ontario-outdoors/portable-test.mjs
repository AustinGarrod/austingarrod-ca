/** Check the exact artifact without a web server, external resources, storage or account cookies. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit, expect } from "@playwright/test";

const browser =
  process.env.OUTDOORS_WEBKIT === "1"
    ? await webkit.launch()
    : await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const file = pathToFileURL(
  resolve(process.argv[2] ?? "output/ontario-outdoors/Ontario Hunting & Fishing Map.html"),
).href;
const ledger = pathToFileURL(resolve(process.argv[3] ?? "output/ontario-outdoors/jurisdictions.html")).href;
const total = JSON.parse(
  readFileSync("public/utilities/ontario-outdoors/data/hunt/authorities.json", "utf8"),
).length;
try {
  for (const [width, height] of [
    [1420, 895],
    [390, 835],
  ]) {
    const context = await browser.newContext({ offline: true, viewport: { width, height } });
    const page = await context.newPage(),
      errors = [];
    page.setDefaultTimeout(12000);
    page.on("request", (req) => {
      if (/^https?:/.test(req.url())) errors.push("unexpected network");
    });
    page.on("pageerror", (err) => {
      errors.push(err.message);
      console.error(err.message.slice(0, 140));
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        errors.push(msg.text().slice(0, 200));
        console.error(errors.at(-1));
      }
    });
    await page.addInitScript(() => {
      document.addEventListener(
        "DOMContentLoaded",
        () => {
          const lib = window.maplibregl;
          if (!lib) return;
          lib.Map = class extends lib.Map {
            constructor(options) {
              super(options);
              window.field = this;
            }
          };
        },
        { once: true },
      );
    });
    await page.goto(file);
    await expect(page.locator("#od-map")).toBeVisible();
    await expect(page.locator("#od-canvas")).toHaveAttribute("data-loaded", "true");
    await expect(page.locator("#outdoors-account")).toHaveText("Local preview");
    await expect(page.locator(".od-unit")).toHaveCount(151);
    await page.waitForFunction(
      () =>
        window.field?.loaded() && window.field.queryRenderedFeatures({ layers: ["zone-label"] }).length > 0,
    );
    const initialHeight = await page.locator("#od-canvas canvas").evaluate((c) => c.height);
    const mobile = width < 781;
    if (mobile) await page.click("#od-map-edit");
    await page.locator("#od-species").selectOption("hunting:wild-turkey");
    await page.locator("#od-date").fill("2026-10-20");
    // No blur or button press should be needed to commit a complete date.
    await expect(page.locator("#od-legend")).toContainText("Open by date");
    if (mobile) await page.click("#od-done");
    await expect(page.locator("#od-guide-state")).toContainText("Offline calendar");
    await expect(page.locator(".od-province .od-totals")).toContainText("open");
    await expect(page.locator(".od-unit[data-zone='73']")).toHaveAttribute("data-status", "open");
    await expect(page.locator(".od-unit[data-zone='36']")).toHaveAttribute("data-status", "closed");
    await expect(page.locator(".od-unit[data-zone='1A']")).toHaveAttribute("data-status", "none");
    const tones = await page.evaluate(() => {
      const fill = window.field.getPaintProperty("zones", "fill-color");
      return ["73", "36", "1A"].map((zone) => fill[fill.indexOf(zone) + 1]);
    });
    assert.deepEqual(tones, ["#007465", "#b9442d", "#69757c"]);
    await page.locator("#od-search").fill("WMU 73");
    await page.locator("#od-suggestions button").first().click();
    await expect(page.locator("#od-zone")).toHaveValue("73");
    await expect(page.locator("#od-results")).toContainText("Open by date");
    await expect(page.locator(".od-method[data-method=bow]")).toContainText("Oct 31, 2026");
    await expect(page.locator(".od-method[data-method=shotgun]")).toContainText("Oct 25, 2026");
    await expect(page.locator(".od-method .od-flag.open[data-basis=calendar]")).toHaveCount(4);
    await page.waitForFunction(
      () =>
        window.field?.loaded() &&
        window.field
          .queryRenderedFeatures({ layers: ["zone-label"] })
          .some((f) => f.properties.key === "wmu:73"),
    );
    if (mobile) {
      const height = await page.locator("#od-canvas canvas").evaluate((c) => c.height);
      assert.equal(height, initialHeight, "The sheet should not resize the WebGL buffer");
    }
    if (mobile) await page.click("#od-map-edit");
    await page.locator("#od-species").selectOption("hunting:ducks");
    if (mobile) await page.click("#od-done");
    for (const method of ["falconry", "muzzle"]) {
      const row = page.locator(".od-method[data-method=" + method + "]");
      await expect(row).toContainText("Check method");
      await expect(row.locator(".od-dates")).toHaveCount(0);
    }
    await expect(page.locator(".od-method[data-method=shotgun]")).toContainText("Conditional");
    await page.locator("#od-search").fill("Hardy Lake Provincial Park");
    await page.locator("#od-suggestions button").first().click();
    await expect(page.locator("#od-results")).toContainText("lists hunting as prohibited");
    await page.locator('button[data-activity="fishing"]').click();
    await expect(page.locator(".od-unit")).toHaveCount(20);
    if (mobile) await page.click("#od-map-edit");
    await page.locator("#od-species").selectOption("fishing:walleye");
    await page.locator("#od-date").fill("2027-06-01");
    if (mobile) await page.click("#od-done");
    await page.locator("#od-search").fill("Lake Scugog");
    await page.locator("#od-suggestions button").first().click();
    await expect(page.locator("#od-zone")).toHaveValue("17");
    await expect(page.locator(".od-animal")).toHaveAttribute("data-status", "closed");
    await expect(page.locator("#od-guide-state")).toContainText("Offline calendar");
    await page.locator('button[data-activity="hunting"]').click();
    await page.locator('[data-tab="offline"]').click();
    await expect(page.locator("#od-offline")).toContainText("Offline preview");
    await expect(page.getByLabel("Show Ontario roads on map")).toBeChecked();
    await expect(page.getByLabel("Show regional contours on map")).toBeChecked();
    await expect(page.getByLabel("Show Ontario trails on map")).toBeChecked();
    await page.getByLabel("Find a trail by name").fill("Scugog Main");
    await page.getByRole("button", { name: /Scugog Main Trail/ }).click();
    await page.locator('[data-tab="offline"]').click();
    await page.getByLabel("Show Ontario roads on map").uncheck();
    await page.getByLabel("Show Ontario roads on map").check();
    await expect(page.locator("#od-map-note")).toBeHidden();
    await page.getByRole("button", { name: "View Algonquin" }).click();
    await expect(page.locator("#od-base-credit")).toBeVisible();
    await page.locator('[data-tab="saved"]').click();
    await expect(page.locator("#od-saved")).toContainText("requires the website");
    await page.locator('[data-tab="map"]').click();
    await page.locator("#od-search").fill("WMU 3");
    await page.locator("#od-search").press("Enter");
    await expect(page.locator("#od-zone option")).toHaveCount(151);
    if (mobile) await page.click("#od-map-edit");
    await page.locator("#od-species").selectOption("hunting:moose");
    await page.locator("#od-method").selectOption("bow");
    if (mobile) await page.click("#od-done");
    await expect(page.locator("#od-results")).toContainText("Bows only");
    await expect(page.locator("#od-results")).not.toContainText("Trapping");
    await expect(page.locator("#od-map-note")).toBeHidden();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false);
    await page.goto(ledger);
    const shown = page.locator("#shown");
    await expect(shown).toHaveText(total + " of " + total + " records");
    await page.locator("#kind").selectOption({ label: "Local municipality" });
    await expect(shown).toHaveText("414 of " + total + " records");
    await page.locator("#kind").selectOption({ label: "Upper tier" });
    await expect(shown).toHaveText("30 of " + total + " records");
    await page.locator("#kind").selectOption({ label: "Provincial park" });
    await expect(shown).toHaveText("344 of " + total + " records");
    await page.locator("#state").selectOption({ label: "Local summary" });
    await page.locator("#query").fill("Hardy Lake");
    await expect(shown).toHaveText("1 of " + total + " records");
    const entry = page.locator("tbody tr:not([hidden])");
    await entry.locator("summary").click();
    await expect(entry).toContainText("Hardy Lake Provincial Park");
    await expect(entry.getByRole("link", { name: "Contact" })).toHaveAttribute("href", /^https:/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false);
    await context.close();
    assert.deepEqual(errors, []);
    console.log(width, "px · Offline file opened, drawn and searched without a network request");
  }
} finally {
  await browser.close();
}
