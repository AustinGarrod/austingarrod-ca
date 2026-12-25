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
  await expect(p.locator("#od-workspace")).toBeVisible();
  await expect(p.locator("#od-map")).toBeVisible();
  await expect(p.locator(".od-unit")).toHaveCount(151);
  await expect(p.locator("#od-species option")).toHaveCount(39);
}
async function searchFor(p, value) {
  await p.locator("#od-search").fill(value);
  await p.locator("#od-search").press("Enter");
}
async function setHunt(p, name = "wild-turkey", method = "", day = "2026-10-20") {
  const mobile = await p.locator("#od-map-edit").isVisible();
  if (mobile) await p.click("#od-map-edit");
  await p.locator("#od-date").fill(day);
  await p.locator("#od-species").selectOption(name ? "hunting:" + name : "");
  await p.locator("#od-method").selectOption(method);
  if (mobile) await p.click("#od-done");
}
async function exercisePreview() {
  for (const [width, height] of [
    [1440, 910],
    [900, 790],
    [390, 844],
    [320, 650],
    [740, 365],
  ]) {
    const { p, state, close } = await environment(width, height, {
      guide: width === 900 ? false : "pending",
    });
    await visit(p);
    await p.waitForFunction(() => window.field?.loaded());
    await fits(p);
    await expect(p.locator("#od-guide-state")).toContainText("source review pending");
    await expect(p.locator("#od-species")).toHaveValue("");
    await expect(p.locator("#od-residency")).toHaveValue("ontario");
    await expect(p.locator(".od-unit[data-zone='73'] .od-numbers")).toContainText("open");
    await expect(p.locator(".od-unit[data-zone='73'] .od-numbers")).toContainText("conditional");
    await expect(p.locator("#od-results")).not.toContainText("Check current rules");
    await expect(p.locator("#outdoors")).not.toContainText(/FMZ|Fishing|Trapping|Walleye/);
    assert(
      !state.requests.some((req) => /\/(?:fishing|trapping|waters|access)\.json|fmz\.geojson/.test(req)),
    );
    await capture(p, "overview-" + width);
    for (const selector of ["#od-fit", "#od-layers", "#od-in", "#od-out"]) {
      assert(
        await p.locator(selector).evaluate((n) => {
          const { x, y, width, height } = n.getBoundingClientRect();
          return n.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }),
        selector + " must be reachable at " + width,
      );
    }
    await setHunt(p, "wild-turkey", "shotgun");
    const unit = (code) => p.locator('.od-unit[data-zone="' + code + '"]');
    await expect(unit("73")).toHaveAttribute("data-status", "open");
    await expect(unit("73")).toContainText("Last day Oct 25");
    await expect(unit("36")).toHaveAttribute("data-status", "closed");
    await expect(unit("1A")).toHaveAttribute("data-status", "none");
    await expect(p.locator("#od-legend")).toContainText("Open by date");
    await expect(p.locator("#od-legend")).toContainText("Closed by date");
    await capture(p, "pending-compare-" + width);
    if (width <= 780) await p.click("#od-expand[aria-expanded=false]");
    await p.locator(".od-totals button:has(.closed)").click();
    await expect(p.locator(".od-unit[data-status=closed]").first()).toBeFocused();
    await setHunt(p, "", "", "2026-12-24");
    await p.fill("#od-search", "Walleye");
    await expect(p.locator("#od-suggestions button")).toHaveCount(0);
    await p.keyboard.press("Escape");
    await p.fill("#od-search", "69A-2");
    await p.keyboard.press("ArrowDown");
    await p.keyboard.press("Enter");
    await expect(p.locator("#od-zone")).toHaveValue("69A2");
    await setHunt(p);
    await searchFor(p, "WMU 73");
    await expect(p.locator("#od-zone")).toHaveValue("73");
    await expect(p.locator("#od-zone option")).toHaveCount(151);
    await expect(p.locator(".od-method[data-method=bow]")).toContainText("Oct 31, 2026");
    await expect(p.locator(".od-method[data-method=shotgun]")).toContainText("Oct 25, 2026");
    await expect(p.locator(".od-animal > summary .od-flag")).toHaveText("Open by date");
    await expect(p.locator(".od-animal > summary")).toContainText("Last day Oct 25, 2026");
    await expect(p.locator(".od-animal > summary")).toContainText("Last day Oct 31, 2026");
    await expect(p.locator(".od-method[data-method=rifle]")).toContainText("Not listed");
    await expect(p.locator(".od-event")).toHaveCount(2);
    await expect(p.locator(".od-method .od-flag.open:not([data-basis=calendar])")).toHaveCount(0);
    await capture(p, "pending-turkey-" + width);
    await setHunt(p, "wild-turkey", "shotgun", "2026-10-26");
    await expect(p.locator(".od-animal > summary .od-flag")).toHaveText("Closed by date");
    await expect(p.locator(".od-method[data-method=bow]")).toContainText("Open by date");
    await expect(p.locator(".od-method[data-method=shotgun]")).toContainText("Ended Oct 25");
    await setHunt(p, "wild-turkey", "shotgun", "2026-10-12");
    await expect(p.locator(".od-animal > summary")).toContainText("Opens Oct 13");
    await setHunt(p, "", "", "2026-12-24");
    await expect(p.locator(".od-animal")).toHaveCount(38);
    await expect(p.locator(".od-animal[data-status=open]").first()).toBeVisible();
    await expect(p.locator(".od-animal[data-status=closed]").first()).toBeVisible();
    await expect(p.locator(".od-animal[data-status=none]").first()).toBeVisible();
    await expect(p.locator("#od-results")).not.toContainText("Check current rules");
    await capture(p, "pending-unit-" + width);
    await expect(p.locator(".od-changes summary")).toContainText("Next changes");
    await expect(p.locator(".od-event").first()).not.toBeVisible();
    await p.locator(".od-totals button:has(.closed)").click();
    await expect(p.locator(".od-group.closed")).toBeFocused();
    await expect(p.locator(".od-animal[data-status=closed]").first()).toBeInViewport();
    await fits(p);
    if (width <= 780) {
      await expect(p.locator("#od-expand")).toHaveAttribute("aria-expanded", "true");
      await p.click("#od-expand");
      await expect(p.locator("#od-results")).toBeHidden();
      await p.click("#od-expand");
    }
    await searchFor(p, "Hardy Lake Provincial Park");
    await expect(p.locator("#od-results")).toContainText("lists hunting as prohibited");
    await p.locator(".od-local summary").first().click();
    await expect(p.locator(".od-authority a").first()).toHaveAttribute("href", /^https:/);
    await fits(p);
    await searchFor(p, "44.11124,-78.813622");
    await expect(p.locator("#od-zone")).toHaveValue("73");
    await expect(p.locator(".od-local")).toContainText("44.11124");
    await p.click("#od-locate");
    await expect(p.locator(".od-local")).toContainText("within about 20 m");
    assert(
      !state.requests.some((req) =>
        /44\.11124|78\.813622|Hardy|69A|Walleye/i.test(
          decodeURI(req)
            .split("?")[0]
            .replace(/[a-f\d]{16,}/gi, ""),
        ),
      ),
    );
    await tab(p, "saved");
    await expect(p.locator("#od-saved")).toContainText("Sign in to save");
    await tab(p, "offline");
    await expect(p.locator("#od-offline")).toContainText("Offline guide");
    await expect(p.locator("#od-offline")).not.toContainText(/Fishing|Trapping|FMZ/);
    await fits(p);
    await action(p, "Guide and sources");
    await expect(p.locator("#od-about")).toContainText("Migratory birds");
    await fits(p);
    await close();
    console.log(width, "px · Map-first preview, privacy, unit search, GPS, directory and compact layout");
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
  await cold.locator("#od-showParks").uncheck();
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
  await cold.locator("#od-showParks").check();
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
  await tab(cold, "map");
  await searchFor(cold, "WMU 73");
  await setHunt(cold);
  const status = cold.locator(".od-animal > summary .od-flag");
  await expect(status).toHaveText("Open season");
  const checked = state.status().checks["turkey"].checkedAt * 1000;
  await cold.clock.setFixedTime(checked + 48 * 3600000 - 1);
  await cold.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(status).toHaveText("Open season");
  await cold.clock.setFixedTime(checked + 48 * 3600000);
  await cold.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(status).toHaveText("Open by date");
  await expect(cold.locator("#od-guide-state")).toContainText("checks expired");
  await expect(cold.locator("#od-results")).toContainText("Oct 31, 2026");
  await expect(cold.locator("#od-results")).toContainText("One fall turkey");
  await expect(cold.locator(".od-method .od-flag.open:not([data-basis=calendar])")).toHaveCount(0);
  await close();
  console.log("Verified same-origin ranges, actual PMTiles vector layers, removal and a cold offline launch");
}

const user = { id: "user-fixture-1", email: "fixture@example.org" };
async function exerciseAccount() {
  const { p, context, state, close } = await environment(1340, 890, { user });
  state.documents.set(user.id, {
    resourceId: "outdoors-fixture",
    app: "ontario-outdoors",
    document: "library",
    schemaVersion: 1,
    revision: 1,
    acknowledgedSequence: 0,
    state: {
      version: 1,
      waters: ["17-6715-48930"],
      zones: ["fmz:17"],
      species: ["fishing:walleye", "trapping:beaver"],
      filters: {
        activity: "fishing",
        species: "fishing:walleye",
        licence: "conservation",
        residency: "ontario",
        seasonType: "",
        showWaters: true,
        showAccess: true,
        showParks: true,
        onlyActive: false,
        contours: false,
      },
    },
  });
  await visit(p);
  await expect(p.locator("#outdoors-account")).toHaveText("Account");
  await tab(p, "saved");
  await expect(p.locator("#od-saved")).not.toContainText(
    /17-6715|Scugog|FMZ|Walleye|Beaver|fishing|trapping/i,
  );
  await tab(p, "map");
  await searchFor(p, "WMU 73");
  await setHunt(p);
  await action(p, "Save WMU 73");
  await action(p, "Save Wild Turkey");
  await expect.poll(() => state.documents.get(user.id)?.state.species.length, { timeout: 12000 }).toBe(3);
  await expect(p.locator("#od-zone")).toHaveValue("73");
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
  await action(p, "Map layers");
  await p.locator("#od-showParks").uncheck();
  await p.keyboard.press("Escape");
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
  await p.locator("#od-species").selectOption("hunting:white-tailed-deer");
  await p.evaluate(async () => {
    window.allowFirstWrite();
    await window.firstWriteComplete;
  });
  await expect(p.locator("#od-residency")).toHaveValue("canada");
  await expect(p.locator("#od-species")).toHaveValue("hunting:white-tailed-deer");
  await p.evaluate(() => window.allowLaterWrites());
  await tab(p, "saved");
  await expect(p.locator("#od-saved")).toContainText("WMU 73");
  await expect(p.locator("#od-saved")).toContainText("Wild Turkey");
  await expect
    .poll(() => state.documents.get(user.id)?.state.filters.species, { timeout: 12000 })
    .toBe("hunting:white-tailed-deer");
  const document = state.documents.get(user.id);
  assert.deepEqual(document.state.waters, ["17-6715-48930"]);
  assert.deepEqual(document.state.zones, ["fmz:17", "wmu:73"]);
  assert.deepEqual(document.state.species, ["fishing:walleye", "hunting:wild-turkey", "trapping:beaver"]);
  assert.equal(document.state.filters.activity, "hunting");
  assert.equal(document.state.filters.licence, "conservation");
  assert.equal(document.state.filters.residency, "canada");
  assert.equal(document.state.filters.showParks, false);
  assert.equal(document.state.filters.showWaters, true);
  assert.equal(document.state.filters.showAccess, true);
  assert(!/Scugog|44\.183|78\.857|latitude|longitude/.test(JSON.stringify(state.writes)));
  await p.reload();
  await expect(p.locator("#od-species")).toHaveValue("hunting:white-tailed-deer");
  await expect(p.locator("#od-showParks")).not.toBeChecked();
  await tab(p, "saved");
  await p.locator("#od-saved .od-choice").filter({ hasText: "WMU 73" }).click();
  await expect(p.locator("#od-zone")).toHaveValue("73");
  await tab(p, "saved");
  await p.locator("#od-saved .od-choice").filter({ hasText: "Wild Turkey" }).click();
  await expect(p.locator("#od-zone")).toHaveValue("73");
  await expect(p.locator("#od-species")).toHaveValue("hunting:wild-turkey");
  await tab(p, "saved");
  await action(p, "Remove WMU 73");
  await expect.poll(() => state.documents.get(user.id)?.state.zones, { timeout: 12000 }).toEqual(["fmz:17"]);
  state.user = { ...user, id: "user-fixture-2" };
  const second = await context.newPage();
  await visit(second);
  await tab(second, "saved");
  await expect(second.locator("#od-saved")).toContainText("Use the bookmark");
  await expect(second.locator("#od-saved")).not.toContainText("Wild Turkey");
  await expect(p.locator("#od-saved")).not.toContainText("Wild Turkey");
  await close();
  console.log(
    "Verified anonymous access, authenticated saves, filter restoration, removal and two-user isolation",
  );
}

async function exerciseSeasons() {
  for (const [width, height] of [
    [1440, 910],
    [390, 844],
  ]) {
    const { p, state, close } = await environment(width, height, { guide: true });
    await visit(p);
    await p.waitForFunction(() => window.field?.loaded());
    await capture(p, "directory-" + width);
    const method = (name) => p.locator('.od-animal .od-method[data-method="' + name + '"]');
    const status = p.locator(".od-animal > summary .od-flag");
    await setHunt(p, "wild-turkey", "shotgun");
    const unit = (code) => p.locator('.od-unit[data-zone="' + code + '"]');
    await expect(unit("73")).toHaveAttribute("data-status", "open");
    await expect(unit("36")).toHaveAttribute("data-status", "closed");
    await expect(unit("1A")).toHaveAttribute("data-status", "none");
    await capture(p, "compare-" + width);
    const palette = () => p.evaluate(() => window.field.getPaintProperty("zones", "fill-color"));
    const comparison = await palette();
    assert(comparison.length > 300, "All WMUs must have a colour");
    await searchFor(p, "WMU 73");
    await expect(p.locator("#od-zone")).toHaveValue("73");
    assert.deepEqual(await palette(), comparison, "Selecting a unit must preserve province comparison");
    await expect(status).toHaveText("Open season");
    await expect(method("shotgun")).toContainText("Last day Oct 25, 2026");
    await expect(method("rifle")).toContainText("No open season");
    await expect(method("bow")).toContainText("Last day Oct 31, 2026");
    await setHunt(p);
    await expect(p.locator(".od-event")).toHaveCount(2);
    await expect(p.locator(".od-animal .od-period")).toHaveCount(3);
    await expect(p.locator(".od-animal")).toContainText("One fall turkey across both periods");
    await expect(p.locator(".od-animal")).toContainText("30 minutes before sunrise");
    await fits(p);
    await capture(p, "turkey-" + width);
    await setHunt(p, "wild-turkey", "shotgun", "2026-10-26");
    await expect(status).toHaveText("Closed");
    await expect(method("bow")).toContainText("Open season");
    await expect(method("shotgun")).toContainText("Ended Oct 25, 2026");
    await expect(method("shotgun")).toContainText("No later dates published");
    await p.locator(".od-animal > summary").evaluate((n) => n.scrollIntoView());
    await capture(p, "methods-" + width);
    await setHunt(p, "white-tailed-deer", "rifle", "2026-11-03");
    await expect(status).toHaveText("No open season");
    await expect(method("shotgun")).toContainText("Open season");
    await searchFor(p, "WMU 76A");
    await setHunt(p, "white-tailed-deer", "", "2026-11-03");
    await expect(status).toHaveText("Restricted");
    await expect(p.locator(".od-period").first()).toContainText("Hunt ");
    await expect(p.locator(".od-animal")).toContainText("matching validation");
    await searchFor(p, "65");
    await setHunt(p, "moose", "bow", "2026-10-05");
    await expect(status).toHaveText("Restricted");
    await expect(method("bow")).toContainText("Conditions change Oct 8, 2026");
    await expect(method("bow")).toContainText("Last day Oct 14, 2026");
    await expect(p.locator(".od-periods")).toContainText("Lower-limb disability");
    await setHunt(p, "moose", "bow", "2027-10-08");
    await expect(status).toHaveText("Outside guide");
    await expect(p.locator(".od-event")).toHaveCount(0);
    await expect(p.locator(".od-coverage")).toContainText("Ontario seasons");
    await expect(p.locator(".od-coverage-row")).toHaveCount(1);
    await p.locator(".od-coverage button").click();
    await expect(p.locator("#od-date")).toHaveValue("2027-03-31");
    await expect(status).toHaveText("Closed");
    await setHunt(p, "", "", "2027-10-08");
    await expect(p.locator(".od-coverage-row")).toHaveCount(2);
    await expect(p.locator(".od-animal")).toHaveCount(0);
    await p.locator(".od-coverage button").last().click();
    await expect(p.locator("#od-date")).toHaveValue("2027-07-31");
    await setHunt(p, "", "", "2026-10-20");
    await searchFor(p, "73");
    await expect(p.locator(".od-animal")).toHaveCount(38);
    await expect(p.locator(".od-group")).toContainText([
      /Open seasons/,
      /Open with conditions/,
      /Closed/,
      /No open season/,
    ]);
    await p.locator(".od-changes summary").click();
    await expect(p.locator(".od-event").first()).toBeVisible();
    await capture(p, "unit-" + width);
    await p.locator(".od-event").first().click();
    await expect(p.locator(".od-animal[open] .od-methods").first()).toBeVisible();
    await p.locator(".od-section-head .od-link").first().click();
    await expect(p.locator(".od-unit")).toHaveCount(151);
    await p.evaluate(() => window.field.jumpTo({ center: [-78.813622, 44.11124], zoom: 8 }));
    await p.waitForFunction(() => window.field.loaded());
    const canvas = p.locator("#od-canvas canvas").first();
    await canvas.click();
    await expect(p.locator("#od-zone")).toHaveValue("73");
    await expect(p.locator(".od-local")).toContainText("44.11");
    if (width < 781) await p.click("#od-expand");
    await p.evaluate(() => window.field.jumpTo({ center: [-78.67, 44.24], zoom: 8.5 }));
    await p.waitForFunction(
      () =>
        window.field.loaded() &&
        window.field
          .queryRenderedFeatures({ layers: ["zone-label"] })
          .some((f) => f.properties.key === "wmu:73"),
    );
    const point = await p.evaluate(() => {
      const m = window.field,
        feature = m
          .queryRenderedFeatures({ layers: ["zone-label"] })
          .find((f) => f.properties.key === "wmu:73");
      const { x, y } = m.project(feature.geometry.coordinates);
      return { x, y };
    });
    await canvas.click({ position: point });
    await expect(p.locator("#od-zone")).toHaveValue("73");
    await expect(p.locator(".od-local")).toContainText("Unit seasons only");
    await searchFor(p, "Hardy Lake Provincial Park");
    await expect(p.locator(".od-local .od-advice")).toContainText("hunting as prohibited");
    await expect(p.locator(".od-site-closed > .od-flag")).toHaveText("Closed here");
    await expect(p.locator(".od-site-closed .od-animal").first()).not.toBeVisible();
    await p.locator(".od-site-closed > details > summary").click();
    await expect(p.locator(".od-site-closed .od-animal").first()).toBeVisible();
    await fits(p);
    assert(!state.requests.some((req) => /44\.11124|78\.813622|wild-turkey/.test(req)));
    await close();
    console.log(
      width,
      "px · Confirmed seasons, overlapping methods, controlled hunts, map selections and expiry",
    );
  }
}

async function exerciseReview() {
  const { p, state, context, close } = await environment(1320, 840, { user, guide: true });
  await visit(p);
  const status = p.locator(".od-animal > summary .od-flag");
  await searchFor(p, "WMU 73");
  await setHunt(p);
  await expect(status).toHaveText("Open season");
  assert(state.change("turkey").checks.turkey.pending);
  await p.reload();
  await expect(p.locator("#od-workspace")).toBeVisible();
  await searchFor(p, "WMU 73");
  await setHunt(p);
  await expect(status).toHaveText("Source changed");
  await expect(p.locator(".od-event")).toHaveCount(0);
  await expect(p.locator("#od-results")).toContainText("awaiting review");
  await setHunt(p, "white-tailed-deer", "bow", "2026-11-03");
  await expect(status).toHaveText("Open season");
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
  assert(state.status().checks["turkey"].approved);
  await admin.setViewportSize({ width: 345, height: 690 });
  await admin.locator("#review-filter").selectOption({ label: "All sources" });
  await admin.locator("#review-search").fill("turkey");
  await admin.locator("#review-list button").first().click();
  await expect(detail).toContainText("Roll back last approval");
  await fits(admin);
  await admin.getByLabel("Review note", { exact: true }).fill("Check the rollback path");
  await admin.getByLabel(/I verified the official source/).check();
  await action(admin, "Roll back last approval");
  await expect(admin.locator("#review-status")).toContainText("Rolled back and paused");
  assert(state.status().checks["turkey"].pending);
  assert(state.change("moose").checks.moose.pending);
  await admin.reload();
  const panel = admin.locator("#outdoors-review");
  if (!(await panel.evaluate((p) => p.open))) await panel.locator("summary").first().click();
  await admin.locator("#review-search").fill("moose");
  await admin.locator("#review-list button").first().click();
  await expect(detail).toContainText("Rifle, Shotgun, Muzzle-loader, Bow, Crossbow");
  await admin.getByLabel("Limits, one per line").fill("Fixture correction");
  await action(admin, "Stage correction");
  await expect(detail).toContainText("Staged hunt-26-187");
  await fits(admin);
  await admin.getByLabel("Review note", { exact: true }).fill("Test-only method and season review");
  await admin.getByLabel(/I verified the official source/).check();
  await action(admin, "Approve and publish");
  await expect(admin.locator("#review-status")).toContainText("Review approved");
  assert(state.status().checks.moose.approved);
  await p.reload();
  await p.locator("#od-workspace").waitFor();
  await searchFor(p, "WMU 1A");
  await setHunt(p, "moose", "rifle", "2026-10-01");
  await expect(p.locator(".od-periods")).toContainText("Fixture correction");
  await close();
  console.log(
    "Verified changed-source hold, unaffected species, review, approval and rollback in test SQLite",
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
      if (data[i] === 41 && data[i + 1] === 75 && data[i + 2] === 78)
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
  await searchFor(p, "44.11124, -78.813622");
  await p.waitForFunction(() => window.roadStroke);
  await action(p, "Show Ontario");
  await expect(p.locator("#od-zone option")).toHaveCount(151);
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
