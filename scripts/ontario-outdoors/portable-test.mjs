/** Check the exact artifact without a web server, external resources, storage or account cookies. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const file = pathToFileURL(resolve(process.argv[2] ?? "output/ontario-outdoors/Ontario Outdoors.html")).href;
const ledger = pathToFileURL(resolve(process.argv[3] ?? "output/ontario-outdoors/jurisdictions.html")).href;
const total = JSON.parse(
  readFileSync("public/utilities/ontario-outdoors/data/authorities.json", "utf8"),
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
    await page.goto(file);
    await expect(page.locator("#od-zone option")).toHaveCount(21);
    await expect(page.locator("#od-map")).toBeHidden();
    await page.locator('[data-tab="map"]').click();
    await expect(page.locator("#od-canvas")).toHaveAttribute("data-loaded", "true");
    await page.locator('[data-tab="explore"]').click();
    await expect(page.locator("#outdoors-account")).toHaveText("Local preview");
    await page.locator("#od-search").fill("Lake Scugog");
    await page.locator("#od-suggestions button").first().click();
    await expect(page.locator("#od-zone")).toHaveValue("17");
    await page.locator("#od-species").selectOption("fishing:walleye");
    await expect(page.locator("#od-results")).toContainText("Check current rules");
    await expect(page.locator("#od-results .od-rule").first()).toContainText(
      /Closed · Jan 1, 2026 – Dec 31, 2026/,
    );
    await page.locator("#od-search").fill("Earl Rowe Provincial Park");
    await page.locator("#od-suggestions button").first().click();
    const area = page.locator("#od-results .od-authority").first();
    await expect(area).toContainText("Named water rules");
    await area
      .getByRole("button", { name: /Boyne River/ })
      .first()
      .click();
    await expect(page.locator("#od-results")).toContainText("Tosorontio");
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
    await page.locator('[data-tab="explore"]').click();
    await page.locator("#od-hunting").click();
    await expect(page.locator("#od-zone option")).toHaveCount(152);
    await page.locator("#od-species").selectOption("hunting:moose");
    await expect(page.locator("#od-results")).toContainText("151 wildlife units");
    await page.locator("#od-season").selectOption("archery");
    await page.locator("#od-zone").selectOption("3");
    await expect(page.locator("#od-results")).toContainText("Bows only");
    await page.locator("#od-trapping").click();
    await expect(page.locator("#od-zone")).toHaveValue("3");
    await page.locator("#od-species").selectOption("trapping:beaver");
    await expect(page.locator(".od-event").first()).toContainText("Trapping");
    await expect(page.locator(".od-outcome")).toContainText("Check current rules");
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
    await page.locator("#query").fill("Old Ausable Channel");
    await expect(shown).toHaveText("1 of " + total + " records");
    const entry = page.locator("tbody tr:not([hidden])");
    await entry.locator("summary").click();
    await expect(entry).toContainText("Pinery Provincial Park");
    await expect(entry.getByRole("link", { name: "Contact" })).toHaveAttribute("href", /^https:/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false);
    await context.close();
    assert.deepEqual(errors, []);
    console.log(width, "px · Offline file opened, drawn and searched without a network request");
  }
} finally {
  await browser.close();
}
