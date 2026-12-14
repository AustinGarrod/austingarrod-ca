/** Exercise the built site, real service worker, local SQLite review service and PMTiles reader.
 * The Playwright transport is restricted to dist/ and temporary test data. No live account writes.
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { app, fixtures, origin } from "../../tests/ontario-outdoors/site.mjs";
import { exerciseUpdate } from "../../tests/ontario-outdoors/shell.mjs";

const dir = resolve("output/ontario-outdoors/browser");
mkdirSync(dir, { recursive: true });
const url = origin + app;
const enabled = (name) => process.argv.length < 3 || process.argv.slice(2).includes(name);
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
let current;
async function environment(
  width = 1400,
  height = 910,
  { user = null, terrain = false, guide = false, disableGL = false } = {},
) {
  const state = fixtures(terrain);
  Object.assign(state, { user, terrain, guide });
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    timezoneId: "America/Toronto",
    isMobile: width < 800,
    hasTouch: width < 800,
    geolocation: { longitude: -78.813622, latitude: 44.11124, accuracy: 20 },
    permissions: ["geolocation"],
  });
  await state.attach(context);
  context.setDefaultTimeout(8500);
  await context.addInitScript((noGL) => {
    if (noGL) {
      const stroke = CanvasRenderingContext2D.prototype.stroke;
      CanvasRenderingContext2D.prototype.stroke = function (...args) {
        if (args[0] instanceof Path2D && this.strokeStyle === "#86857b") window.roadStroke = true;
        if (args[0] instanceof Path2D && this.strokeStyle === "#007465") window.trailStroke = true;
        return stroke.apply(this, args);
      };
      const canvas = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        return type.includes("webgl") ? null : canvas.call(this, type, ...args);
      };
    }
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        const library = window.maplibregl;
        if (!library) return;
        library.Map = class extends library.Map {
          constructor(opts) {
            super(opts);
            window.field = this;
            this.on("error", (e) => console.error("Map error", e.error?.message ?? "unknown"));
          }
        };
      },
      { once: true },
    );
  }, disableGL);
  const p = await context.newPage();
  const close = async () => {
    await context.close();
    state.dispose();
    current = null;
    assert.deepEqual(state.errors, []);
  };
  current = { p, context, state, close };
  return current;
}
async function capture(p, name) {
  await p.evaluate(() => document.fonts.ready);
  if (name !== "failure") {
    await p.waitForFunction(() => !window.field || window.field.loaded());
    await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  }
  await p.screenshot({ path: resolve(dir, name + ".png"), animations: "disabled" });
}
async function fits(p) {
  const overflow = await p.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll(
        "#outdoors,#od-controls,#od-results,#od-saved,#od-offline,#review-detail,#review-list",
      ),
    ]
      .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 2)
      .map((el) => [el.id || el.tagName, el.clientWidth, el.scrollWidth]),
  );
  assert.deepEqual(overflow, [], "Unexpected overflow " + JSON.stringify(overflow));
}
const tab = (p, id) => p.locator('[data-tab="' + id + '"]').click();
const action = (p, name) => p.getByRole("button", { name, exact: true }).click();
async function openMap(p) {
  await tab(p, "map");
  await p.waitForFunction(() => window.field?.loaded() === true);
}
async function visit(p) {
  await p.goto(url);
  await expect(p.locator("#od-explore")).toBeVisible();
  await expect(p.locator("#od-map")).toBeHidden();
  assert.equal(
    await p.evaluate(() => !!window.field),
    false,
    "Reading the guide should not require a WebGL map",
  );
  await expect(p.locator("#od-zone option")).toHaveCount(21);
}
async function selectLake(p) {
  await p.locator("#od-search").fill("Lake Scugog");
  await p.locator("#od-suggestions button").first().click();
  await expect(p.locator("#od-zone")).toHaveValue("17");
  await p.locator("#od-species").selectOption("fishing:walleye");
  await expect(p.locator("#od-results .od-rule").first()).toContainText("Lake Scugog");
}
async function exercisePreview() {
  for (const [name, width, height] of [
    ["desktop", 1400, 910],
    ["mobile", 393, 840],
    ["small", 320, 568],
    ["landscape", 760, 360],
  ]) {
    const { p, state, close } = await environment(width, height);
    await visit(p);
    await fits(p);
    await capture(p, name);
    await openMap(p);
    await capture(p, name + "-map");
    const unreachable = await p.locator(".od-map button.od-icon:visible").evaluateAll((buttons) =>
      buttons
        .filter((b) => {
          const box = b.getBoundingClientRect();
          return ![0.2, 0.5, 0.8].every((part) =>
            b.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height * part)),
          );
        })
        .map((b) => b.id),
    );
    assert.deepEqual(unreachable, [], name + " map controls must be reachable");
    await action(p, "Map layers");
    await p.locator("#od-showParks").uncheck();
    await p.locator("#od-showParks").check();
    await p.keyboard.press("Escape");
    await expect(p.locator("#od-layers")).toBeFocused();
    await p.locator("#od-map-edit").click();
    await expect(p.locator("#od-controls")).toBeVisible();
    await p.locator("#od-apply-map").click();
    await expect(p.locator("#od-controls")).toBeHidden();
    await tab(p, "explore");
    await selectLake(p);
    await expect(p.locator("#od-results")).toContainText("Check current rules");
    await fits(p);
    if (width > 320) await capture(p, name + "-water");
    await action(p, "Sign in to save Lake Scugog");
    await expect(p.locator("#od-saved a")).toHaveAttribute(
      "href",
      "/account/?returnTo=%2Futilities%2Fontario-outdoors%2F",
    );
    await tab(p, "offline");
    await expect(p.locator("#od-offline")).toContainText("On device", { timeout: 12000 });
    await fits(p);
    await tab(p, "explore");
    await p.locator("#od-hunting").click();
    await expect(p.locator("#od-zone option")).toHaveCount(152);
    await p.locator("#od-species").selectOption("hunting:moose");
    await expect(p.locator("#od-results")).toContainText("151 wildlife units");
    await fits(p);
    if (name === "desktop") {
      await capture(p, "hunting-compare");
      await openMap(p);
      await p.evaluate(() => {
        window.field.jumpTo({ center: [-78.857241, 44.183435], zoom: 12 });
      });
      await p.waitForFunction(() => window.field.loaded());
      await p.locator("#od-canvas canvas").click();
      await expect(p.locator("#od-zone")).toHaveValue("73");
      await p.locator("#od-see-rules").click();
      await expect(p.locator("#od-results")).toContainText("Scugog");
      await expect(p.locator("#od-results")).toContainText("Durham");
      await openMap(p);
      await p.locator("#od-credits").click();
      await p.locator("#od-about summary").filter({ hasText: "Map layers on this device" }).click();
      await expect(p.locator("#od-about")).toContainText("Wildlife management units");
      await expect(p.locator("#od-about")).toContainText("Open Government Licence – Canada");
      await expect(p.locator("#od-about")).toContainText("2,427 mapped access points");
      await tab(p, "explore");
      await p.locator("#od-zone").selectOption("69A2");
      await expect(p.locator("#od-results")).toContainText("WMU 69A-2");
      await p.locator("#od-locate").click();
      await expect(p.locator("#od-results")).toContainText("44.11124");
      await p.locator("#od-search").fill("44.12345, -78.12345");
      await p.locator("#od-search").press("Enter");
      await expect(p.locator("#od-results")).toContainText("44.12345");
      await p.locator("#od-search").fill("Algonquin Provincial");
      await p.locator("#od-suggestions button").first().click();
      await expect(p.locator("#od-results")).toContainText("Check local rules");
      await expect(
        p
          .locator("#od-results a")
          .filter({ hasText: /^Contact/ })
          .first(),
      ).toBeVisible();
      await expect(p.locator('#od-results a[href="tel:+17056335572"]').first()).toBeVisible();
      await p.locator("#od-search").fill("Scugog Island boat launch");
      await p.locator("#od-suggestions button").first().click();
      await expect(p.locator("#od-results")).toContainText("Scugog Island Crown Land");
      await expect(p.locator("#od-results")).toContainText("Confirm permission");
      await expect(p.locator("#od-fishing")).toHaveAttribute("aria-pressed", "true");
      await expect(p.locator("#od-zone")).toHaveValue("17");
      await expect(p.locator(".od-water-check")).toContainText("Confirm the water");
      await p.locator("#od-search").fill("44.183435, -78.857241");
      await p.locator("#od-search").press("Enter");
      await p
        .locator(".od-water-check")
        .getByRole("button", { name: /Lake Scugog.*Mapped shoreline/ })
        .click();
      await expect(p.locator("#od-results h2")).toHaveText("Lake Scugog");
      await action(p, "Back to map pin");
      await expect(p.locator(".od-water-check")).toContainText("Mapped shoreline");
      assert(
        !state.requests.some((x) =>
          /44\.12345|78\.813|44\.11124|Scugog|Algonquin|reports\.|analytics\./i.test(x),
        ),
      );
    }
    assert.equal(state.writes.length, 0);
    await close();
    console.log(name, "guide, privacy, comparison, account entry and offline readiness passed");
  }
}

async function exerciseMaps() {
  const { p, context, state, close } = await environment(1280, 880, { terrain: true, guide: true });
  await visit(p);
  await tab(p, "offline");
  const offline = p.locator("#od-offline");
  await expect(offline).toContainText("On device", { timeout: 12000 });
  assert(!state.requests.some((h) => h.includes("algonquin.geojson")));
  assert(!state.requests.some((h) => h.includes("roads.pmtiles")));
  assert(!state.requests.some((h) => h.includes("trails.pmtiles")));
  assert(!state.requests.some((h) => h.includes("relief.pmtiles")));
  await action(p, "Reference layers");
  await offline.getByRole("button", { name: /Download regional contours/ }).click();
  await expect(offline.getByLabel("Show regional contours on map")).toBeChecked();
  assert.equal(state.requests.filter((h) => h.includes("relief.pmtiles")).length, 1);
  await offline.getByRole("button", { name: /Download Ontario roads/ }).click();
  await expect(offline.getByLabel("Show Ontario roads on map")).toBeChecked();
  assert.equal(state.requests.filter((h) => h.includes("roads.pmtiles")).length, 1);
  await offline.getByRole("button", { name: /Download Ontario trails/ }).click();
  await expect(offline.getByLabel("Show Ontario trails on map")).toBeChecked();
  assert.equal(state.requests.filter((h) => h.includes("trails.pmtiles")).length, 1);
  await offline.getByRole("button", { name: /Download Algonquin/ }).click();
  await expect(offline.getByRole("button", { name: "View Algonquin" })).toBeVisible();
  assert.equal(state.requests.filter((h) => h.includes("algonquin.geojson")).length, 1);
  await action(p, "Area maps");
  await offline.getByRole("button", { name: /Download Test terrain basemap/ }).click();
  await expect(offline).toContainText("Test terrain · Basemap");
  await offline.getByRole("button", { name: /Download Test terrain optional contours/ }).click();
  await expect(offline).toContainText("Test terrain · Contours");
  await p.getByLabel("Show detailed area contours").check();
  await offline.getByRole("button", { name: "Show area" }).first().click();
  const visible = async (page) =>
    page.waitForFunction(() => {
      const map = window.field;
      if (!map?.loaded()) return false;
      const layers = new Set(
        map
          .queryRenderedFeatures()
          .filter((f) => f.layer.id.startsWith("map-"))
          .map((f) => f.layer.id.split("-").at(-1)),
      );
      return ["road", "trail", "lines", "water", "names", "streams"].every((id) => layers.has(id));
    });
  await visible(p);
  assert(
    !(await p.evaluate(() =>
      window.field
        .queryRenderedFeatures()
        .some((f) => f.layer.id.startsWith("map-") && f.properties.kind === "rail"),
    )),
  );
  await p.locator("#od-fit").click();
  await p.waitForFunction(() => !window.field.getStyle().layers.some((l) => l.id.startsWith("map-")));
  await tab(p, "offline");
  await offline.getByRole("button", { name: "Show area" }).first().click();
  await visible(p);
  await fits(p);
  const cache = await p.evaluate(async () => {
    const s = await navigator.serviceWorker.ready;
    const keys = await caches.keys();
    const items = await (
      await caches.open(keys.find((k) => k.startsWith("austingarrod-ontario-outdoors-")))
    ).keys();
    return { scope: s.scope, urls: items.map((x) => x.url) };
  });
  assert.equal(cache.scope, url);
  assert(cache.urls.includes(url));
  assert(
    !cache.urls.some((h) =>
      /accounts|\/api\/|ontario-map-files|\/data\/|\/reference\/|maps\.json|\?/.test(h),
    ),
  );
  assert.equal(state.requests.filter((h) => h.includes("/ontario-map-files/")).length, 2);
  await p.close();
  state.offline = true;
  await context.setOffline(true);
  const cold = await context.newPage();
  current.p = cold;
  await visit(cold);
  await tab(cold, "offline");
  await expect(cold.locator("#od-offline")).toContainText("Test terrain · Contours");
  await action(cold, "Reference layers");
  await action(cold, "View highlands");
  const contour = () =>
    window.field.loaded() &&
    window.field
      .queryRenderedFeatures()
      .some((t) => t.layer.id === "reference-relief" && /^[1-7]00 m$/.test(t.properties.name));
  await cold.waitForFunction(contour);
  await cold.evaluate(() => {
    window.field.jumpTo({ center: [-78.5, 45.5], zoom: 8.7 });
  });
  await cold.waitForFunction(
    () =>
      window.field.loaded() &&
      window.field.queryRenderedFeatures().some((t) => t.layer.id === "reference-relief-labels"),
  );
  await action(cold, "Map layers");
  await cold.locator("#od-showWaters").uncheck();
  await cold.locator("#od-showAccess").uncheck();
  await cold.keyboard.press("Escape");
  await cold.waitForFunction(
    () =>
      window.field.loaded() &&
      !window.field
        .queryRenderedFeatures()
        .some((t) => ["water-label", "water-point", "access-point"].includes(t.layer.id)),
  );
  await capture(cold, "highlands");
  await action(cold, "Map layers");
  await cold.locator("#od-showWaters").check();
  await cold.locator("#od-showAccess").check();
  await cold.keyboard.press("Escape");
  await tab(cold, "offline");
  const terrainCheck = cold.getByLabel("Show regional contours on map");
  await terrainCheck.uncheck();
  await openMap(cold);
  await cold.waitForFunction(() => !window.field.getSource("reference-relief"));
  await tab(cold, "offline");
  await terrainCheck.check();
  await openMap(cold);
  await cold.waitForFunction(contour);
  await tab(cold, "offline");
  await action(cold, "View Algonquin");
  await cold.waitForFunction(
    () =>
      window.field.loaded() &&
      window.field.queryRenderedFeatures().some((t) => t.layer.id === "algonquin-shore"),
  );
  await cold.evaluate(() => {
    window.field.jumpTo({ center: [-78.44, 45.6], zoom: 10.65 });
  });
  await cold.waitForFunction(() => {
    if (!window.field.loaded()) return false;
    const visible = new Set(window.field.queryRenderedFeatures().map((t) => t.layer.id));
    return ["shore", "stream", "trail", "portage", "lake-name"].every((id) => visible.has("algonquin-" + id));
  });
  assert(
    !(await cold.evaluate(() =>
      window.field.queryRenderedFeatures().some((t) => t.layer.id === "reference-relief"),
    )),
  );
  await capture(cold, "algonquin");
  await tab(cold, "offline");
  await action(cold, "Remove regional contours layer");
  await cold.getByRole("button", { name: "Confirm removal" }).filter({ visible: true }).click();
  await openMap(cold);
  await cold.waitForFunction(() => !window.field.getSource("reference-relief"));
  console.log("Verified real SRTM land contours and overzoom suppression after offline restart");
  await cold.evaluate(() => {
    window.field.jumpTo({ center: [-78.94, 44.12], zoom: 10.8 });
  });
  const hasRoads = () =>
    window.field.loaded() &&
    window.field.queryRenderedFeatures().some((t) => t.layer.id === "reference-roads");
  await cold.waitForFunction(hasRoads);
  await capture(cold, "roads");
  await tab(cold, "offline");
  const roadCheck = cold.getByLabel("Show Ontario roads on map");
  await roadCheck.uncheck();
  await openMap(cold);
  await cold.waitForFunction(() => !window.field.getSource("reference-roads"));
  await tab(cold, "offline");
  await roadCheck.check();
  await openMap(cold);
  await cold.waitForFunction(hasRoads);
  await tab(cold, "offline");
  await action(cold, "Remove Ontario roads layer");
  await cold.getByRole("button", { name: "Confirm removal" }).filter({ visible: true }).click();
  await openMap(cold);
  await cold.waitForFunction(() => !window.field.getSource("reference-roads"));
  await tab(cold, "offline");
  await expect(roadCheck).toHaveCount(0);
  await expect(cold.getByRole("button", { name: /Download Ontario roads/ })).toBeDisabled();
  const trailSearch = cold.getByLabel("Find a trail by name");
  await trailSearch.fill("Scugog Main");
  await cold.getByRole("button", { name: /Scugog Main Trail/ }).click();
  await cold.waitForFunction(
    () =>
      window.field.loaded() &&
      window.field
        .queryRenderedFeatures()
        .some(
          (t) =>
            t.layer.id === "trail-highlight" &&
            t.properties.name === "Scugog Main Trail" &&
            t.properties.kind === "on-road",
        ),
  );
  await tab(cold, "offline");
  await expect(trailSearch).toHaveValue("Scugog Main Trail");
  await openMap(cold);
  await capture(cold, "trails");
  await tab(cold, "offline");
  await action(cold, "Clear trail highlight");
  await openMap(cold);
  await cold.waitForFunction(
    () =>
      window.field.loaded() &&
      !window.field.queryRenderedFeatures().some((t) => t.layer.id === "trail-highlight"),
  );
  await tab(cold, "offline");
  await action(cold, "Remove Ontario trails layer");
  await cold.getByRole("button", { name: "Confirm removal" }).filter({ visible: true }).click();
  await openMap(cold);
  await cold.waitForFunction(() => !window.field.getSource("reference-trails"));
  await tab(cold, "offline");
  await expect(trailSearch).toHaveCount(0);
  await action(cold, "Remove Algonquin layer");
  await expect(cold.getByRole("button", { name: "View Algonquin" })).toBeVisible();
  await action(cold, "Confirm removal");
  await openMap(cold);
  await expect(cold.getByRole("button", { name: "View Algonquin" })).toHaveCount(0);
  await cold.waitForFunction(
    () =>
      window.field.loaded() &&
      !window.field.queryRenderedFeatures().some((t) => t.layer.id.startsWith("algonquin-")),
  );
  console.log(
    "Verified Ontario roads, named trail search, Algonquin shorelines, rivers, trails, portages and labels offline",
  );
  await tab(cold, "offline");
  await action(cold, "Area maps");
  await cold.getByLabel("Show detailed area contours").check();
  await cold.getByRole("button", { name: "Show area" }).first().click();
  await visible(cold);
  if (state.generated) {
    const elevations = await cold.evaluate(() =>
      window.field
        .queryRenderedFeatures()
        .filter((f) => f.layer.id.endsWith("-lines"))
        .map((f) => f.properties.ele),
    );
    assert(elevations.length && elevations.every((v) => typeof v === "number" && v >= 100 && v < 228));
    console.log(
      "Verified locally generated Terrarium contours and tile-aligned basemap after offline restart",
    );
  }
  await tab(cold, "offline");
  await cold.getByRole("button", { name: "Remove", exact: true }).first().click();
  await action(cold, "Confirm removal");
  await expect(cold.getByRole("button", { name: "Remove", exact: true })).toHaveCount(1);
  await tab(cold, "explore");
  await cold.locator("#od-date").fill("2026-07-04");
  await cold.locator("#od-zone").selectOption("17");
  await cold.locator("#od-species").selectOption("fishing:walleye");
  const status = cold.locator("#od-results .od-flag").first();
  await expect(status).toHaveText("Open season");
  const checked = state.status().checks["fmz-17"].checkedAt * 1000;
  await cold.clock.setFixedTime(checked + 48 * 3600000 - 1);
  await cold.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(status).toHaveText("Open season");
  await cold.clock.setFixedTime(checked + 48 * 3600000);
  await cold.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(status).toHaveText("Check current rules");
  await expect(cold.locator("#od-results .od-summary")).toContainText("2026");
  await expect(cold.locator("#od-results")).toContainText("35 - 50 cm");
  await selectLake(cold);
  await close();
  console.log("Verified same-origin ranges, actual PMTiles vector layers, removal and a cold offline launch");
}

const user = { id: "user-fixture-1", email: "fixture@example.org" };
async function exerciseAccount() {
  const { p, context, state, close } = await environment(1340, 890, { user });
  await visit(p);
  await expect(p.locator("#outdoors-account")).toHaveText("Account");
  await selectLake(p);
  await action(p, "Save Lake Scugog");
  await action(p, "Save FMZ 17");
  await action(p, "Save Walleye");
  await openMap(p);
  await action(p, "Map layers");
  await p.locator("#od-showAccess").uncheck();
  await p.keyboard.press("Escape");
  await expect(p.locator("#od-layer-list")).toBeHidden();
  await tab(p, "explore");
  await expect(p.locator("#od-results")).toContainText("Lake Scugog");
  await p.locator("#od-options summary").click();
  // Give the first write an opportunity to repaint the form before the newer
  // writes commit, as on a busy device or when another tab holds the lock.
  const lock = "austingarrod.ontario-outdoors.accounts.v1:storage:" + user.id;
  await p.evaluate(
    (name) =>
      new Promise((ready) => {
        void navigator.locks.request(
          name,
          () =>
            new Promise((release) => {
              window.allowFirstWrite = release;
              ready();
            }),
        );
      }),
    lock,
  );
  await p.locator("#od-licence").selectOption("conservation");
  await p.evaluate((name) => {
    window.firstWriteComplete = new Promise((ready) => {
      void navigator.locks.request(
        name,
        () =>
          new Promise((release) => {
            window.allowLaterWrites = release;
            ready();
          }),
      );
    });
  }, lock);
  await p.locator("#od-residency").selectOption("canada");
  await p.locator("#od-active").check();
  await p.evaluate(async () => {
    window.allowFirstWrite();
    await window.firstWriteComplete;
  });
  assert.equal(await p.locator("#od-active").isChecked(), true, "A slow save must not undo a newer filter");
  assert.equal(await p.locator("#od-residency").inputValue(), "canada");
  await p.evaluate(() => window.allowLaterWrites());
  await tab(p, "saved");
  await expect(p.locator("#od-saved")).toContainText("Lake Scugog");
  await expect
    .poll(() => state.documents.get(user.id)?.state.filters.onlyActive, { timeout: 12000 })
    .toBe(true);
  const document = state.documents.get(user.id);
  assert.deepEqual(document.state.waters, ["17-6715-48930"]);
  assert.deepEqual(document.state.zones, ["fmz:17"]);
  assert.deepEqual(document.state.species, ["fishing:walleye"]);
  assert.equal(document.state.filters.licence, "conservation");
  assert.equal(document.state.filters.residency, "canada");
  assert.equal(document.state.filters.showAccess, false);
  assert(!/Scugog|44\.183|78\.857|latitude|longitude/.test(JSON.stringify(state.writes)));
  await p.reload();
  await expect(p.locator("#od-species")).toHaveValue("fishing:walleye");
  await openMap(p);
  await expect(p.locator("#od-showAccess")).not.toBeChecked();
  await expect(p.locator("#od-showWaters")).toBeChecked();
  await tab(p, "saved");
  await expect(p.locator("#od-saved")).toContainText("Lake Scugog");
  await action(p, "Remove Lake Scugog");
  await expect.poll(() => state.documents.get(user.id)?.state.waters.length, { timeout: 12000 }).toBe(0);
  state.user = { ...user, id: "user-fixture-2" };
  const second = await context.newPage();
  await visit(second);
  await tab(second, "saved");
  await expect(second.locator("#od-saved")).toContainText("Use the bookmark");
  await expect(second.locator("#od-saved")).not.toContainText("Walleye");
  await expect(p.locator("#od-saved")).not.toContainText("Walleye");
  await close();
  console.log(
    "Verified anonymous access, authenticated saves, filter restoration, removal and two-user isolation",
  );
}

async function exerciseSeasons() {
  for (const width of [1366, 390, 320]) {
    const { p, state, close } = await environment(width, width === 320 ? 650 : 848, { guide: true });
    await visit(p);
    await expect(p.locator("#od-results")).toContainText("Browse species");
    await expect(p.locator("#od-results")).toContainText("Browse places");
    const zone = p.locator("#od-zone"),
      species = p.locator("#od-species"),
      type = p.locator("#od-season");
    const schedule = p.locator("#od-results .od-event");
    const outcome = p.locator(".od-outcome .od-flag");
    const day = async (value) => {
      await p.locator("#od-date").fill(value);
      await p.locator("#od-date").blur();
    };
    const browse = p.locator(".od-browse > .od-section").first();
    const more = browse.getByText("More species", { exact: true });
    const all = browse.locator(".od-choice:visible");
    await expect(all).toHaveCount(5);
    await more.click();
    await expect(all).toHaveCount((await species.locator("option").count()) - 1);
    await more.click();
    await expect(all).toHaveCount(5);
    await more.click();
    await expect(all).toHaveCount((await species.locator("option").count()) - 1);
    await browse.getByRole("button", { name: /Aurora Trout.*Named waters only/ }).click();
    await expect(p.locator("#od-results .od-choice")).toHaveCount(3);
    expect(await p.evaluate(() => document.documentElement.scrollTop)).toBe(0);
    await p.locator("#od-results .od-choice").filter({ hasText: "Carol Lake" }).click();
    await expect(zone).toHaveValue("10");
    await day("2026-07-15");
    await expect(outcome).toHaveText("Check current rules");
    await p.locator("#od-reset").click();
    await p.locator("#od-trapping").click();
    await more.click();
    await expect(all).toHaveCount(18);
    await fits(p);
    await p.locator("#od-hunting").click();
    await p.locator("#od-search").fill("muzzleloading only");
    await p.locator("#od-suggestions button").filter({ hasText: "Muzzle-loading only" }).first().click();
    await expect(type).toHaveValue("muzzle-only");
    await expect(browse).toContainText("White-tailed Deer");
    await expect(browse).not.toContainText("Wild Turkey");
    await expect(more).toHaveCount(0);
    await type.selectOption("");
    await zone.selectOption("69A3");
    await expect(zone.locator("option:checked")).toHaveText("WMU 69A-3");
    const unit = p.locator("#od-zone-text");
    await expect(unit).toHaveText(/69A-3$/, { useInnerText: true });
    const clipped = await unit.evaluate((label) => label.scrollWidth > label.clientWidth + 1);
    assert(!clipped, "Wildlife unit suffix must be legible on small screens");
    await zone.selectOption("");
    await p.locator("#od-species").selectOption("hunting:white-tailed-deer");
    await day("2026-11-19");
    await expect(p.locator(".od-date-toggle")).toHaveText(/Matching dates \([1-9]/);
    await p.locator(".od-date-toggle").click();
    await expect(p.locator("#od-active")).toBeChecked();
    await p.locator(".od-date-toggle").click();
    await expect(p.locator("#od-active")).not.toBeChecked();
    await p.locator("#od-species").selectOption("");
    await zone.selectOption("91A");
    await p.locator("#od-search").fill("white-tailed deer");
    await p.locator("#od-suggestions button").first().click();
    await expect(zone).toHaveValue("91A");
    await expect(species).toHaveValue("hunting:white-tailed-deer");
    await day("2026-11-19");
    await expect(schedule.first().locator("summary")).toContainText(
      "Controlled · Muzzle-loading only · Hunt 354",
    );
    await expect(schedule.first()).toHaveAttribute("open", "");
    await expect(schedule.first()).toContainText("Nov 16, 2026 – Nov 22, 2026");
    await expect(schedule.first().locator("a")).toHaveAttribute("href", /ontario\.ca.*white-tailed-deer/);
    await expect(outcome).toContainText("conditions apply");
    await fits(p);
    await capture(p, "seasons-" + width);
    await p.locator("#od-search").fill("muzzle loading");
    await p.locator("#od-suggestions button").filter({ hasText: "Muzzle-loading only" }).first().click();
    await expect(type).toHaveValue("muzzle-only");
    await expect(zone).toHaveValue("91A");
    await expect(schedule).toHaveCount(1);
    await day("2026-11-23");
    await expect(outcome).toHaveText("Closed");
    await type.selectOption("controlled");
    await expect(schedule).toHaveCount(3);
    await type.selectOption("archery");
    await expect(p.locator("#od-results")).not.toContainText("Hunt 354");
    await species.selectOption("hunting:wild-turkey");
    await expect(type).toHaveValue("");
    await day("2026-10-20");
    await zone.selectOption("73");
    await expect(p.locator(".od-event[open]")).toHaveCount(2);
    await expect(p.locator(".od-calendar")).toContainText("Fall · Bow");
    await expect(p.locator(".od-calendar")).toContainText("Fall · Shotgun or bow");
    await type.selectOption("fall-archery");
    await expect(schedule).toHaveCount(1);
    await species.selectOption("hunting:red-fox");
    await p.locator("#od-trapping").click();
    await expect(zone).toHaveValue("73");
    await expect(species).toHaveValue("trapping:red-fox");
    await expect(type).toBeHidden();
    await expect(p.locator("#od-residency-label")).toBeHidden();
    await day("2027-01-05");
    await species.selectOption("trapping:beaver");
    await expect(schedule.first()).toContainText("Licence-specific quota");
    await expect(schedule.first()).toContainText("Trapping");
    await expect(outcome).toContainText("conditions apply");
    await fits(p);
    await openMap(p);
    const hintFits = await p.locator("#od-search").evaluate((input) => {
      const text = getComputedStyle(input, "::placeholder");
      const measure = document.createElement("canvas").getContext("2d");
      measure.font = text.fontWeight + " " + text.fontSize + " " + text.fontFamily;
      const style = getComputedStyle(input);
      return (
        measure.measureText(input.placeholder).width <=
        input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      );
    });
    assert(hintFits, "The map search hint must fit on small screens");
    await expect(p.locator("#od-map-selection")).toContainText("Beaver");
    await expect(p.locator("#od-map-selection")).toContainText("Trapping");
    await p.locator("#od-see-rules").click();
    await expect(p.locator("#od-map")).toBeHidden();
    const checked = state.status().checks["trap-guide"].checkedAt * 1000;
    await p.clock.setFixedTime(checked + 48 * 3600000);
    await p.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(outcome).toHaveText("Check current rules");
    await expect(p.locator(".od-calendar .od-flag")).toHaveCount(0);
    await expect(schedule.first()).toContainText("2027");
    await expect(schedule.first()).toContainText("Licence-specific quota");

    await p.locator("#od-search").fill("Plympton-Wyoming");
    await p.locator("#od-suggestions button").filter({ hasText: "Plympton-Wyoming, Town of" }).click();
    const parks = p.locator(".od-authority").filter({ hasText: "Town parks · section 13.3(a)" });
    await expect(parks).toHaveAccessibleName("Plympton-Wyoming, Town of");
    await expect(parks.locator("h4")).toHaveCount(0);
    await expect(parks.getByRole("link", { name: /^Contact/ })).toHaveCount(1);
    await expect(parks.locator(".od-actions").first()).toContainText("Contact");
    await expect(parks.locator(".od-actions").first()).toContainText("Check local rules");
    await expect(parks).toContainText("Check current rules");
    await expect(parks).toContainText("hunting and trapping animals in parks");
    await expect(parks.locator('a[href^="tel:"]').first()).toBeVisible();
    await fits(p);
    await close();
    console.log(
      width,
      "px · Selected dates, season categories, trapping, overlap, map return and stale checks passed",
    );
  }
}

async function exerciseReview() {
  const { p, state, context, close } = await environment(1320, 840, { user, guide: true });
  await visit(p);
  const zone = p.locator("#od-zone"),
    status = p.locator("#od-results .od-flag").first();
  await p.locator("#od-date").fill("2026-07-04");
  await zone.selectOption("17");
  await p.locator("#od-species").selectOption("fishing:walleye");
  await expect(status).toHaveText("Open season");
  assert(state.change().checks["fmz-17"].pending);
  await p.reload();
  await expect(p.locator("#od-explore")).toBeVisible();
  await p.locator("#od-date").fill("2026-07-04");
  await zone.selectOption("17");
  await expect(status).toHaveText("Check current rules");
  await expect(p.locator("#od-results")).toContainText("awaiting review");
  await zone.selectOption("18");
  await expect(status).not.toHaveText("Check current rules");
  const admin = await context.newPage();
  current.p = admin;
  await admin.goto(origin + "/account/admin/");
  await admin.locator("#outdoors-review summary").first().click();
  await admin.locator("#review-list button").first().click();
  const detail = admin.locator("#review-detail");
  await expect(detail).toContainText("Earlier text");
  await expect(detail).toContainText("Revised text");
  await expect(detail.locator("mark")).toHaveCount(2);
  await fits(admin);
  await action(admin, "Approve and publish");
  await expect(detail).toContainText("Add a note");
  await admin.getByLabel("Review note", { exact: true }).fill("Offline fixture review");
  await admin.getByLabel(/I verified the official source/).check();
  await action(admin, "Approve and publish");
  await expect(admin.locator("#review-status")).toContainText("Review approved");
  assert(state.status().checks["fmz-17"].approved);
  await admin.setViewportSize({ width: 345, height: 690 });
  await admin.locator("#review-filter").selectOption({ label: "All sources" });
  await admin.locator("#review-search").fill("fmz-17");
  await admin.locator("#review-list button").first().click();
  await expect(detail).toContainText("Roll back last approval");
  await fits(admin);
  await admin.getByLabel("Review note", { exact: true }).fill("Check the rollback path");
  await admin.getByLabel(/I verified the official source/).check();
  await action(admin, "Roll back last approval");
  await expect(admin.locator("#review-status")).toContainText("Rolled back and paused");
  assert(state.status().checks["fmz-17"].pending);
  assert(state.change("order-18").checks["order-18"].pending);
  await admin.reload();
  const panel = admin.locator("#outdoors-review");
  if (!(await panel.evaluate((p) => p.open))) await panel.locator("summary").first().click();
  await admin.locator("#review-search").fill("order-18");
  await admin.locator("#review-list button").first().click();
  await expect(detail).toContainText("minimum size");
  await action(admin, "Stage correction");
  await expect(detail).toContainText("Confirm the discrepancy");
  await admin.getByLabel(/I verified this discrepancy/).check();
  await action(admin, "Stage correction");
  await expect(detail).toContainText("Staged fish-2026-1-507");
  await fits(admin);
  await admin.getByLabel("Review note", { exact: true }).fill("Test-only conflict and source resolution");
  await admin.getByLabel(/I verified the official source/).check();
  await action(admin, "Approve and publish");
  await expect(admin.locator("#review-status")).toContainText("Review approved");
  assert(state.status().checks["order-18"].approved);
  await close();
  console.log(
    "Verified changed-source hold, adjacent unaffected zone, review, approval and rollback in test SQLite",
  );
}

async function exerciseFallback() {
  const { p, close } = await environment(1040, 790, { disableGL: true });
  await visit(p);
  await tab(p, "map");
  await expect(p.locator("#od-map-note")).toContainText("Reference map only");
  const canvas = p.locator("#od-canvas canvas");
  const target = await canvas.evaluate((c) => {
    const ctx = c.getContext("2d");
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 0 && data[i + 1] === 103 && data[i + 2] === 93)
        return { x: ((i / 4) % c.width) + 8, y: Math.floor(i / 4 / c.width) + 8 };
    }
  });
  assert(target);
  await p.locator("#od-map-note button").click();
  await canvas.click({ position: target });
  await expect(p.locator("#od-zone")).not.toHaveValue("");
  await tab(p, "offline");
  await action(p, "Reference layers");
  await p.getByRole("button", { name: /Download Ontario roads/ }).click();
  await expect(p.getByLabel("Show Ontario roads on map")).toBeChecked();
  await p.getByRole("button", { name: /Download Ontario trails/ }).click();
  await p.getByLabel("Find a trail by name").fill("Scugog Main");
  await p.getByRole("button", { name: /Scugog Main Trail/ }).click();
  await p.waitForFunction(() => window.trailStroke);
  await tab(p, "explore");
  await p.locator("#od-search").fill("Lake Scugog");
  await p.locator("#od-suggestions button").first().click();
  await tab(p, "map");
  await p.waitForFunction(() => window.roadStroke);
  await action(p, "Show Ontario");
  await tab(p, "explore");
  await p.locator("#od-hunting").click();
  await expect(p.locator("#od-zone option")).toHaveCount(152);
  await close();
  console.log("Verified non-WebGL map, road geometry, labels and zone selection");
}
async function exerciseSite() {
  for (const width of [1440, 375]) {
    const { p, close } = await environment(width, 845);
    for (const path of [
      "/",
      "/about/",
      "/projects/",
      "/utilities/",
      "/utilities/radius-map/",
      "/contact/",
      "/404.html",
    ]) {
      const response = await p.goto(origin + path);
      assert(response.ok(), path);
      await fits(p);
      if (path === "/utilities/") {
        await expect(p.locator('a[href="' + app + '"]').first()).toBeVisible();
        await capture(p, "utilities-" + width);
      }
      if (path === "/contact/") await expect(p.locator("form").first()).toBeVisible();
      if (width === 375 && path === "/") {
        await p.locator(".menu-toggle").click();
        await expect(p.locator("#mobile-nav")).toBeVisible();
        await fits(p);
        await p.locator(".menu-toggle").click();
      }
    }
    await close();
  }
  console.log(
    "Verified desktop and mobile portfolio routes, utility listing, Radius Map, 404 and mobile menu",
  );
}

try {
  for (const [name, run] of Object.entries({
    preview: exercisePreview,
    maps: exerciseMaps,
    account: exerciseAccount,
    seasons: exerciseSeasons,
    update: () => exerciseUpdate(browser),
    review: exerciseReview,
    site: exerciseSite,
    fallback: exerciseFallback,
  }))
    if (enabled(name)) await run();
} catch (e) {
  if (current) {
    const { p, state } = current;
    console.log("Route errors", state.errors.slice(0, 4));
    console.log(
      "Page",
      await p
        .locator("body")
        .innerText()
        .then((t) => t.slice(0, 640))
        .catch(() => "-"),
    );
    await capture(p, "failure").catch(() => {});
  }
  throw e;
} finally {
  await browser.close();
  current?.state.dispose();
}
