import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import retailers from "../public/utilities/pokemon-binder/retailers.json" with { type: "json" };
import { testFullBuyCards } from "./test-pokedex-buying-bulk.mjs";
import { testBuyingProgress } from "./test-pokedex-buying-progress.mjs";
import { binderAction, newSetBinder, openSettings, returnToBinders } from "./test-pokedex-helpers.mjs";

const origin = process.env.POKEDEX_PRICING_ORIGIN || "http://127.0.0.1:4321";
const binderUrl = origin + "/utilities/pokemon-binder/";
const buyingUrl = binderUrl + "buy-cards/";
const buyingPath = new URL(buyingUrl).pathname;
const browser = await chromium.launch({ headless: true, ...(process.platform === "win32" ? { channel: "msedge" } : {}) });
const date = "2026-11-24";
const market = { asOf: date, prices: [
  { number: "001", variant: "normal", cents: 123, observedAt: date },
  { number: "001", variant: "reverse", cents: 525, observedAt: date },
  { number: "002", variant: "normal", cents: 349, observedAt: date },
  { number: "002", variant: "reverse", cents: 105, observedAt: date },
] };
const historyPoints = cents => cents ? [
  { date: "2026-11-19", cents: cents - 1 }, { date: "2026-11-21", cents: cents + 7 }, { date, cents },
] : [];
const stores = Object.keys(retailers);
const recommended = stores.filter(store => retailers[store].recommended);
const screenshotDir = process.env.POKEDEX_PRICING_SCREENSHOTS;
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
const account = { id: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", email: "buying@example.test" };

async function screenshot(page, width, state, anchor) {
  if (!screenshotDir) return;
  if (anchor) await anchor.evaluate(element => element.scrollIntoView({ block: "start", behavior: "instant" }));
  await page.screenshot({ path: join(screenshotDir, `${state}-${width}.png`), animations: "disabled", fullPage: state === "settings" });
}

async function screenshotElement(element, width, state) {
  if (!screenshotDir || width === 320) return;
  await element.screenshot({ path: join(screenshotDir, `${state}-${width}.png`), animations: "disabled" });
}

async function notifySessionChange(page) {
  await page.evaluate(() => {
    const channel = new BroadcastChannel("austingarrod.accounts.session.v1");
    channel.postMessage("session-changed");
    channel.close();
  });
}

function retailerFixture(number, variant, now, skyfoxPrice) {
  const quote = (store, priceCents, condition, conditionRank, age = 0) => ({
    store, priceCents, currency: "CAD", condition, conditionRank,
    checkedAt: new Date(now - age).toISOString(),
    url: `https://${retailers[store].host}/products/test-printing?variant=${Number(number)}${variant === "reverse" ? 1 : 0}${conditionRank}`,
  });
  const samplePrinting = number === "001" || number === "002" && variant === "normal";
  const unavailableStores = samplePrinting ? ["401 Games"] : [];
  const checkedStores = Object.fromEntries(stores.filter(store => !unavailableStores.includes(store))
    .map(store => [store, new Date(now).toISOString()]));
  const offers = samplePrinting ? [
    quote("Deck Out Gaming", 180, "Lightly Played", 1),
    quote("Skyfox Games", skyfoxPrice, "Near Mint", 0),
    quote("Skyfox Games", 195, "Heavily Played", 3),
    quote("Skyfox Games", 15, "Near Mint", 0, 601_000),
    quote("Pokemon Plug", 410, "Heavily Played", 3),
  ] : number === "002" ? [] : [
    quote("401 Games", 2500 - Number(number), "Near Mint", 0),
  ];
  const expiresAt = samplePrinting ? { "Deck Out Gaming": new Date(now + 300_000).toISOString() } : {};
  return { offers, unavailableStores, checkedStores, expiresAt };
}

try {
  const staticPage = await browser.newPage({ javaScriptEnabled: false });
  try {
    await staticPage.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await staticPage.goto(binderUrl);
    await staticPage.getByRole("link", { name: "Buy cards" }).click();
    await expect(staticPage).toHaveURL(buyingUrl);
    await expect(staticPage.getByRole("heading", { name: "Buy cards", level: 1 })).toBeVisible();
    await expect(staticPage.locator("#binders-workspace")).toBeHidden();
    await expect(staticPage.locator("#buy-cards-open")).toHaveAttribute("aria-current", "page");
  } finally {
    await staticPage.close();
  }

  const emptyContext = await browser.newContext({ viewport: { width: 390, height: 890 } });
  try {
    const page = await emptyContext.newPage();
    const offers = [];
    let catalogReads = 0, marketReads = 0, deferStore = false;
    await emptyContext.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/api/v1/auth.php") return route.fulfill({ json: { enabled: true, migrationEnabled: false, user: null, csrfToken: "fixture" } });
      if (url.pathname.endsWith("/catalog/cards.json")) catalogReads++;
      if (url.pathname.endsWith("/market.php")) {
        assert.equal(url.searchParams.get("source"), "tcgplayer");
        marketReads++;
        return route.fulfill({ json: url.searchParams.has("days") ? { asOf: date, points: historyPoints(999) } : {
          ...market, prices: [{ number: "003", variant: "holo", cents: 999, observedAt: date }],
        } });
      }
      if (url.pathname.endsWith("/offers.php")) {
        const target = Object.fromEntries(url.searchParams);
        offers.push({ method: route.request().method(), ...target });
        const requested = target.stores?.split(",") ?? stores;
        if (deferStore) {
          const checkedAt = await page.evaluate(() => new Date().toISOString());
          const deferred = requested.length > 1 && requested.includes("Deck Out Gaming");
          const names = deferred ? requested.filter(store => store !== "Deck Out Gaming") : requested;
          return route.fulfill({ json: { offers: [], unavailableStores: [],
            checkedStores: Object.fromEntries(names.map(store => [store, checkedAt])),
            ...(deferred ? { storeRetryAfter: { "Deck Out Gaming": 2 } } : {}) } });
        }
        const fixture = retailerFixture(target.number, target.variant, Date.now(), 250);
        return route.fulfill({ json: { ...fixture, offers: fixture.offers.filter(offer => requested.includes(offer.store)),
          checkedStores: Object.fromEntries(Object.entries(fixture.checkedStores).filter(([store]) => requested.includes(store))) } });
      }
      return route.continue();
    });
    await page.goto(buyingUrl);
    const buying = page.locator("#buy-cards-workspace");
    await expect(buying.getByRole("heading", { name: "Buy cards", level: 1 })).toBeVisible();
    await expect(page.locator("h1:visible")).toHaveCount(1);
    await expect(page).toHaveTitle(/^Pokémon Card Prices in Canada/);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /Canadian dollars before shipping/);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://austingarrod.ca" + buyingPath);
    await expect(page.locator("#buy-cards-open")).toHaveAttribute("href", buyingPath);
    await expect(page.locator("#buy-cards-open")).toHaveAttribute("aria-current", "page");
    await expect(page.locator("#buy-cards-store-status")).toContainText("8 recommended stores");
    const setup = buying.getByRole("link", { name: "Go to Binders" });
    await expect(setup).toBeVisible();
    await expect(buying.locator("#buy-cards-check")).toBeDisabled();
    await expect(buying.locator("#buy-cards-check-all")).toBeDisabled();
    await expect(buying.locator("dialog[open]")).toHaveCount(0);
    await page.reload();
    await expect(setup).toBeVisible();
    assert.equal(offers.length, 0, "A fresh dashboard opening and reload must not fetch retailer offers.");
    assert.equal(catalogReads, 0, "The search index should load when the visitor starts to search.");

    const catalogQuery = buying.locator("#buy-catalog-search-query");
    const catalogSet = buying.locator("#buy-catalog-search-set");
    const inlineDetails = buying.locator("#buy-card-pricing");
    await expect(buying.getByRole("heading", { name: "Find any card" })).toBeVisible();
    await catalogSet.focus();
    await catalogSet.selectOption("sv03.5");
    await catalogQuery.fill("Venusaur ex");
    await buying.getByRole("button", { name: /^Choose printing for Venusaur ex,/ }).click();
    const printing = buying.getByRole("button", { name: "View Venusaur ex, Holo", exact: true });
    await expect(printing).toBeVisible();
    assert.equal(catalogReads, 1);
    assert.equal(marketReads + offers.length, 0, "Choosing a card must wait for an exact printing before requesting prices.");
    await printing.click();
    await expect(inlineDetails.getByRole("heading", { name: "Venusaur ex" })).toBeFocused();
    await expect(inlineDetails.locator("#card-market-current")).toHaveText("$9.99 CAD");
    await expect(inlineDetails.locator("#card-retail-offers")).toContainText("$24.97 CAD");
    assert.deepEqual(offers, [{ method: "GET", set: "sv03.5", number: "003", variant: "holo", stores: recommended.join(",") }]);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
    await inlineDetails.locator("#card-pricing-back").click();
    await expect(inlineDetails).toBeHidden();
    await expect(printing).toBeFocused();
    await printing.click();
    await expect(inlineDetails.locator("#card-retail-offers")).toContainText("$24.97 CAD");
    const refresh = inlineDetails.locator("#card-retail-refresh");
    await refresh.click();
    await expect(refresh).toBeEnabled();
    assert.equal(offers.length, 1, "A repeat catalog lookup should reuse fresh retailer checks.");
    await inlineDetails.getByRole("button", { name: "Search 94 more stores" }).click();
    await expect(inlineDetails.locator("#card-retail-status")).toContainText(`${stores.length} of ${stores.length} stores checked`);
    assert.deepEqual(offers[1].stores.split(","), stores.filter(store => !recommended.includes(store)));
    await inlineDetails.locator("#card-pricing-back").click();
    await printing.click();
    await expect(inlineDetails.getByRole("button", { name: "Search 94 more stores" })).toBeEnabled();
    await expect(inlineDetails.locator("#card-retail-status")).toContainText("8 of 8 stores checked");
    await page.clock.install();
    await page.clock.fastForward(600_001);
    await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
    await expect(inlineDetails.locator("#card-retail-offers li")).toHaveCount(0);
    deferStore = true;
    await refresh.click();
    await expect(inlineDetails.locator("#card-retail-status")).toContainText("Waiting to check Deck Out Gaming");
    await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, value: true }));
    await page.clock.fastForward(2_001);
    const beforeResume = offers.length;
    await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event("visibilitychange")); });
    await expect(inlineDetails.locator("#card-retail-status")).toContainText("8 of 8 stores checked");
    assert.deepEqual(offers.slice(beforeResume).map(item => item.stores), ["Deck Out Gaming"]);
    await inlineDetails.locator("#card-pricing-back").click();

    await setup.press("Enter");
    await expect(page).toHaveURL(binderUrl);
    await expect(page.getByRole("heading", { name: "Pokémon Binder Tracker", level: 1 })).toBeVisible();
    await expect(page.locator("#binder-onboarding")).toBeVisible();
    console.log("Passed signed-out Buy Cards catalog lookup without a binder, caching, and focus restoration.");
  } finally {
    await emptyContext.close();
  }

  const legacyPage = await browser.newPage();
  try {
    await legacyPage.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/api/v1/auth.php") return route.fulfill({
        json: { enabled: true, migrationEnabled: false, user: null, csrfToken: "fixture" },
      });
      return route.continue();
    });
    await legacyPage.goto(binderUrl);
    await legacyPage.goto(binderUrl + "?view=buy-cards&ref=bookmark#buy-cards-missing");
    const updatedUrl = buyingUrl + "?ref=bookmark#buy-cards-missing";
    await expect(legacyPage).toHaveURL(updatedUrl);
    await expect(legacyPage.getByRole("heading", { name: "Buy cards", level: 1 })).toBeVisible();
    await expect(legacyPage.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://austingarrod.ca" + buyingPath);
    await expect(legacyPage.locator('meta[property="og:url"]')).toHaveAttribute("content", "https://austingarrod.ca" + buyingPath);
    await legacyPage.goBack();
    await expect(legacyPage).toHaveURL(binderUrl);
    await expect(legacyPage.locator("#binders-open")).toHaveAttribute("aria-current", "page");
    await expect(legacyPage.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://austingarrod.ca" + new URL(binderUrl).pathname);
    await legacyPage.goForward();
    await expect(legacyPage).toHaveURL(updatedUrl);
    await expect(legacyPage.locator("#buy-cards-open")).toHaveAttribute("aria-current", "page");
  } finally {
    await legacyPage.close();
  }

  for (const width of [320, 390, 1440]) {
    const context = await browser.newContext({
      viewport: { width, height: 890 }, geolocation: { latitude: 43.85810721, longitude: -78.87581105 },
    });
    await context.grantPermissions(["geolocation"], { origin });
    const page = await context.newPage();
    const locationLeaks = [];
    page.on("request", request => {
      if (/43\.85810721|78\.87581105/.test(request.url() + request.postData())) locationLeaks.push(request.method());
    });
    await page.addInitScript(reject => {
      const geo = window.__storeGeo = { requests: 0, hold: false, failure: 0 };
      const locate = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
      navigator.geolocation.getCurrentPosition = (success, error, options) => {
        geo.requests++;
        if (geo.hold) {
          geo.finish = () => success({ coords: { latitude: 43.85810721, longitude: -78.87581105 } });
          return;
        }
        if (geo.failure) return error({ code: geo.failure });
        return locate(success, error, options);
      };
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { async writeText(text) {
        if (reject) throw new Error("Clipboard unavailable");
        window.copiedCart = text;
      } } });
    }, width === 320);
    const now = Date.now();
    await page.clock.install({ time: new Date(now) });
    let fixtureCheckedAt = now;
    let skyfoxPrice = 250, retailerFailure = false;
    let marketGate, offerGate, user = null, catalogReads = 0;
    const documents = new Map(), staged = new Map();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const lookups = [], requestedStores = [];
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.endsWith("/catalog/cards.json")) catalogReads++;
      if (url.pathname === "/api/v1/auth.php") return route.fulfill({ json: { enabled: true, migrationEnabled: true, user, csrfToken: "fixture" } });
      if (url.pathname === "/api/v1/sync.php") {
        if (!user) return route.fulfill({ status: 401, json: { error: { code: "auth_required" } } });
        const action = url.searchParams.get("action");
        const body = route.request().postDataJSON();
        if (action === "read") return route.fulfill({ json: { document: documents.get(url.searchParams.get("document")) ?? null } });
        if (action === "migration-stage") {
          if (body.variant === "selected") staged.set(body.document, body.state);
          return route.fulfill({ json: { staged: true } });
        }
        if (action === "migration-commit") {
          for (const [document, state] of staged) {
            documents.set(document, { app: "pokedex-binder", document, resourceId: user.id, schemaVersion: 1, revision: 1, acknowledgedSequence: 0, state });
          }
          return route.fulfill({ json: { documents: [...documents.values()] } });
        }
        if (action === "write") {
          const document = documents.get(body.document);
          if (body.mutationSequence > document.acknowledgedSequence) {
            document.revision++;
            document.state = body.state;
            document.acknowledgedSequence = body.mutationSequence;
          }
          return route.fulfill({ json: { document } });
        }
        return route.fulfill({ status: 400, json: { error: { code: "unknown_action" } } });
      }
      if (url.pathname.endsWith("/market.php")) {
        assert.equal(url.searchParams.get("source"), "tcgplayer");
        if (url.searchParams.has("days")) {
          const price = url.searchParams.get("set") === "sv03.5" && market.prices.find(item =>
            item.number === url.searchParams.get("number") && item.variant === url.searchParams.get("variant"));
          return route.fulfill({ json: { asOf: date, points: historyPoints(price && price.cents) } });
        }
        await marketGate;
        return route.fulfill({ json: market });
      }
      if (url.pathname.endsWith("/offers.php")) {
        const batch = route.request().method() === "POST";
        const targets = batch ? route.request().postDataJSON().targets : [Object.fromEntries(url.searchParams)];
        lookups.push(...targets.map(({ set, number, variant }) => ({ set, number, variant })));
        if (offerGate) {
          await offerGate;
          return route.abort().catch(() => {});
        }
        const results = targets.map(target => {
          const requested = Array.isArray(target.stores) ? target.stores : target.stores?.split(",") ?? stores;
          requestedStores.push(requested);
          if (retailerFailure) return { offers: [], unavailableStores: requested };
          const fixture = retailerFixture(target.number, target.variant, fixtureCheckedAt, skyfoxPrice);
          return {
            offers: fixture.offers.filter(offer => requested.includes(offer.store)),
            unavailableStores: fixture.unavailableStores.filter(store => requested.includes(store)),
            checkedStores: Object.fromEntries(Object.entries(fixture.checkedStores).filter(([store]) => requested.includes(store))),
            expiresAt: fixture.expiresAt,
          };
        });
        return route.fulfill({ json: batch ? { results } : results[0] });
      }
      return route.continue();
    });
    await page.goto(binderUrl);
    await expect(page.locator("#binder-onboarding")).toBeVisible();
    await openSettings(page);
    const storesPanel = page.locator("#retailer-settings-stores");
    const distance = storesPanel.getByRole("button", { name: "Nearest first" });
    const shopFilter = storesPanel.getByRole("searchbox", { name: "Find a store" });
    const visibleStores = storesPanel.locator("[data-store-row]:visible");
    await page.locator('[name="retailer-mode"][value="selected"]').check();
    await expect(visibleStores).toHaveCount(stores.length);
    const results = storesPanel.locator("[data-store-list]");
    await results.evaluate(list => { list.scrollTop = list.scrollHeight; });
    assert.ok(await results.evaluate(list => list.scrollTop > 0));
    const selectedCount = page.locator("#retailer-settings-count");
    await expect(selectedCount).toHaveText(`${recommended.length} of ${stores.length} selected`);
    const firstCity = visibleStores.first().locator("[data-store-location]");
    const moreCities = visibleStores.first().locator("[data-store-others]");
    await expect(firstCity).toHaveText("Toronto, ON");
    await expect(moreCities).toBeHidden();
    await visibleStores.first().locator("summary").click();
    await expect(moreCities).toBeVisible();
    await expect(moreCities).toHaveText("Vaughan, ON");
    await expect(selectedCount).toHaveText(`${recommended.length} of ${stores.length} selected`);
    await visibleStores.first().locator("summary").click();
    await shopFilter.fill("terrebonne qc");
    await expect(visibleStores).toHaveCount(1);
    await expect(visibleStores.first()).toBeInViewport();
    await expect(visibleStores.first()).toContainText("Le Coin du Jeu");
    await expect(moreCities.getByText("Terrebonne, QC")).toBeVisible();
    await shopFilter.fill("oshawa");
    await expect(visibleStores).toHaveCount(3);
    const skyfox = storesPanel.locator('[value="Skyfox Games"]');
    await skyfox.check();
    await expect(selectedCount).toHaveText(`${recommended.length + 1} of ${stores.length} selected`);
    assert.equal(await page.evaluate(() => window.__storeGeo.requests), 0);
    if (width === 390) {
      for (const [code, message] of [[1, "Location access is off"], [3, "Couldn’t get your location"]]) {
        await page.evaluate(code => { window.__storeGeo.failure = code; }, code);
        await distance.click();
        await expect(distance).toHaveAttribute("aria-pressed", "false");
        await expect(storesPanel.getByRole("status")).toContainText(message);
        await expect(skyfox).toBeChecked();
        await expect(shopFilter).toHaveValue("oshawa");
      }
      await page.evaluate(() => { Object.assign(window.__storeGeo, { failure: 0, hold: true }); });
      await distance.press("Enter");
      await expect(distance).toBeFocused();
      await expect(distance).toBeDisabled();
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(() => window.__storeGeo.requests), 3);
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        window.__storeGeo.finish();
        window.__storeGeo.hold = false;
      });
      await expect(distance).toBeEnabled();
      await expect(distance).toHaveAttribute("aria-pressed", "false");
      await expect(visibleStores.first()).not.toContainText(" km");
    }
    await distance.click();
    await expect(distance).toHaveAttribute("aria-pressed", "true");
    await expect(visibleStores.first()).toContainText("Deck Out Gaming");
    await expect(firstCity).toHaveText("Oshawa, ON");
    await expect(visibleStores.first().locator("[data-store-distance]")).toHaveText("<1 km");
    await expect(visibleStores.nth(1)).toContainText("MyPops.ca");
    await expect(visibleStores.nth(1).locator("[data-store-others]")).toBeHidden();
    await expect(skyfox).toBeChecked();
    await shopFilter.clear();
    await expect(visibleStores.nth(1).locator("[data-store-others]")).toBeHidden();
    await expect(visibleStores.nth(1).locator("[data-store-location]")).toHaveText("Oshawa, ON");
    await expect(visibleStores.nth(1).locator("[data-store-distance]")).toHaveText("4 km");
    await expect(visibleStores.last()).toContainText("City unavailable");
    await expect(storesPanel).toBeVisible();
    assert.equal(await results.evaluate(list => list.scrollWidth > list.clientWidth + 1), false);
    const misplaced = await visibleStores.evaluateAll(rows => rows.filter(row => {
      const name = row.querySelector(".dex-store-title").getBoundingClientRect();
      const city = row.querySelector(".dex-store-place").getBoundingClientRect();
      const distance = row.querySelector("[data-store-distance]").getBoundingClientRect();
      return Math.max(name.right, city.right) > distance.left + 1 || distance.right > row.getBoundingClientRect().right + 1;
    }).map(row => row.dataset.storeRow));
    assert.deepEqual(misplaced, [], "Store names and locations must leave room for distances.");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await storesPanel.evaluate(panel => panel.scrollIntoView({ block: "start", behavior: "instant" }));
    await screenshot(page, width, "settings-nearest");
    await expect(page.locator("#retailer-settings-save")).toBeInViewport();
    await distance.click();
    await expect(visibleStores.first()).toContainText("401 Games");
    await expect(skyfox).toBeChecked();
    await page.locator('[name="retailer-mode"][value="all"]').check();
    await page.locator("#retailer-settings-save").click();
    await returnToBinders(page);
    await binderAction(page, "#catalog-search-open");
    await page.locator("#catalog-search-query").fill("Bulbasaur 001/165");
    await page.locator("#catalog-search-set").selectOption("sv03.5");
    await page.locator("#catalog-search-results li").filter({ hasText: "Bulbasaur" }).getByRole("button").first().click();
    await page.locator("#catalog-search-printings li").filter({ hasText: /^Regular/ }).getByRole("button").first().click();
    const priceDialog = page.locator("#card-pricing-dialog");
    await expect(priceDialog).toBeVisible();
    await expect(page.locator("#card-market-current")).toHaveText("$1.23 CAD");
    await expect(page.locator("#card-market-source")).toContainText("TCGplayer sales");
    await expect(page.locator("#card-pricing-variants")).toBeVisible();
    await expect(page.locator("#card-pricing-finish")).toBeHidden();
    await expect(page.locator("#card-market-chart-region")).toBeHidden();
    await expect(page.locator("#card-retail-offers li").first()).toContainText("Skyfox Games");
    await screenshot(page, width, "market-dialog");
    await priceDialog.getByText("Price history", { exact: true }).click();
    await expect(page.locator("#card-market-chart-region")).toBeVisible();
    await page.locator("#card-market-point").press("ArrowLeft");
    await expect(page.locator("#card-market-point-value")).toContainText("$1.30 CAD");
    await page.locator("#card-market-range").selectOption("90");
    await expect(page.locator("#card-market-history-status")).toHaveText("3 prices recorded");
    await expect(page.locator("#card-retail-offers li").first()).toContainText("Skyfox Games");
    await expect(page.locator("#card-retail-offers")).not.toContainText("$0.15");
    await expect(page.locator("#card-retail-status")).toContainText("401 Games");
    assert.equal(await priceDialog.evaluate(dialog => dialog.scrollWidth > dialog.clientWidth + 1), false);
    await screenshot(page, width, "market-history");
    await priceDialog.getByText("Price history", { exact: true }).click();
    await priceDialog.locator("#card-pricing-variant").selectOption("reverse");
    await expect(priceDialog.locator("#card-market-current")).toHaveText("$5.25 CAD");
    assert.equal(await priceDialog.evaluate(dialog => {
      dialog.querySelector("summary").click();
      return dialog.querySelector("#card-market-chart-region").hidden;
    }), true, "Opening history after switching finishes must hide the previous chart immediately.");
    await expect(priceDialog.locator("#card-market-point-value")).toContainText("$5.25 CAD");
    await priceDialog.getByRole("button", { name: "Close card prices" }).click();

    for (const name of ["First 151", "Second 151"]) {
      await newSetBinder(page);
      await page.locator("#master-set").fill("sv03.5");
      await page.locator("#master-name").fill(name);
      await page.getByRole("button", { name: "Save binder", exact: true }).click();
      await expect(page.locator("#master-title")).toContainText(name);
      if (await page.locator("#master-checklist").isHidden()) await page.locator("#master-view-checklist").click();
      await page.locator('[data-checklist-row="001:normal"]').getByRole("radio", { name: "Have it" }).check();
      await page.locator('[data-checklist-row="001:reverse"]').getByRole("radio", { name: "Ordered" }).check();
      if (name === "Second 151") await page.locator('[data-checklist-row="003:holo"]').getByRole("radio", { name: "Have it" }).check();
      await expect(page.locator("#master-ordered")).toHaveText("1");
    }
    const buying = page.locator("#buy-cards-workspace");
    const buyTab = page.locator("#buy-cards-open");
    const bindersTab = page.locator("#binders-open");
    const scope = buying.locator("#buy-cards-scope");
    const inlineDetails = buying.locator("#buy-card-pricing");
    // The open binder is kept in history.state, not in the URL.
    const activeBinder = await page.evaluate(() => history.state?.binder);
    assert.ok(activeBinder);
    await screenshot(page, width, "binders", page.locator(".dex-binder-nav"));
    await buyTab.press("Enter");
    await expect(page).toHaveURL(buyingUrl);
    await expect(buyTab).toHaveAttribute("aria-current", "page");
    await expect(buying.getByRole("heading", { name: "Buy cards" })).toBeFocused();
    const filtersToggle = buying.locator("#buy-cards-filters-toggle");
    await expect(buying.locator("#buy-cards-filter")).toBeVisible();
    await screenshot(page, width, "buy-cards", page.locator(".dex-binder-nav"));
    if (await filtersToggle.isVisible()) {
      // On phones the filters sit behind one button that counts the applied filters.
      await expect(filtersToggle).toHaveAttribute("aria-label", "Filters");
      await screenshot(page, width, "mobile-filters-collapsed", buying.locator("#buy-cards-missing"));
      await filtersToggle.click();
      await expect(filtersToggle).toHaveAttribute("aria-expanded", "true");
    }
    await expect(scope).toHaveValue("");
    await scope.selectOption(activeBinder);
    await expect(scope.locator("option:checked")).toHaveText("Second 151");
    await expect(page.locator("#master-title")).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL(binderUrl);
    await expect(bindersTab).toHaveAttribute("aria-current", "page");
    await expect(page.locator("#master-title")).toContainText("Second 151");
    await expect(page.locator("#master-checklist")).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(buyingUrl);
    await expect(scope).toBeVisible();
    await expect(scope).toHaveValue(activeBinder);
    // The Binders tab lands on the list of binders.
    await bindersTab.click();
    await expect(page).toHaveURL(binderUrl);
    await expect(page.locator("#set-overview")).toBeVisible();
    await expect(page.locator("#set-overview-totals [data-value-amount]")).toHaveText("$2.46 CAD");
    await expect(page.locator("#set-overview-totals [data-value-coverage]")).toContainText("2 of 3 collected cards priced");
    await expect(page.locator("#set-overview-totals [data-value-source]")).toContainText("TCGplayer sales");
    await expect(page.locator("#set-overview-list [data-value-amount]")).toHaveText(["$1.23 CAD", "$1.23 CAD"]);
    await screenshotElement(page.locator("#set-overview"), width, "market-binder-totals");
    await buyTab.click();
    const search = buying.locator("#buy-cards-filter");
    const finish = buying.locator("#buy-cards-finish");
    const availability = buying.locator("#buy-cards-availability");
    const sort = buying.locator("#buy-cards-sort");
    const store = buying.locator("#buy-cards-store");
    const maxPrice = buying.locator("#buy-cards-max-price");
    const condition = buying.locator("#buy-cards-condition");
    const checkPage = buying.locator("#buy-cards-check");
    const rows = buying.locator("#buy-cards-list > li");
    const cart = buying.locator("#buy-cards-cart");
    const cartStore = cart.locator("#buy-cards-cart-store");
    const cartItems = cart.locator("[data-cart-variant]");
    const cartLink = cart.locator("#buy-cards-cart-open");
    const copyLink = cart.getByRole("button", { name: "Copy link" });
    await expect(buying).toBeVisible();
    await expect(page.locator("#set-overview")).toBeHidden();
    if (width !== 320) {
      await expect(scope).toBeEnabled();
      const beforeLookup = lookups.length;
      const binderScope = await scope.inputValue();
      const catalogQuery = buying.locator("#buy-catalog-search-query");
      const catalogSet = buying.locator("#buy-catalog-search-set");
      await catalogQuery.fill("Alakazam");
      await catalogSet.selectOption("base1");
      await buying.getByRole("button", { name: /^Choose printing for Alakazam, #1 · Base Set/ }).click();
      const printing = buying.getByRole("button", { name: "View Alakazam, Holo · Unlimited", exact: true });
      await printing.click();
      await expect(inlineDetails.getByRole("heading", { name: "Alakazam" })).toBeFocused();
      await expect(inlineDetails.locator("#card-pricing-identity")).toContainText("Base Set");
      await expect(inlineDetails.locator("#card-market-current")).toHaveText("No market estimate for this printing.");
      await inlineDetails.getByText("Price history", { exact: true }).click();
      await expect(inlineDetails.locator("#card-market-history-status")).toHaveText("No recorded prices in this date range.");
      await expect(inlineDetails.locator("#card-retail-offers")).toContainText("$24.99 CAD");
      assert.deepEqual(lookups.slice(beforeLookup), [{ set: "base1", number: "1", variant: "holo+subtype=unlimited" }]);
      assert.equal(catalogReads, 1, "Binder and Buy Cards search should share the loaded catalog.");
      await expect(page.locator("dialog[open]")).toHaveCount(0);
      await screenshotElement(inlineDetails.getByRole("region", { name: "Market estimate" }), width, "market-unavailable");
      await inlineDetails.locator("#card-pricing-back").press("Enter");
      await expect(printing).toBeFocused();
      await expect(scope).toHaveValue(binderScope);
    }
    const lookupCount = lookups.length;
    await scope.selectOption("");
    await search.fill("Bulbasaur 001");
    await expect(rows).toHaveCount(0);
    await search.fill("Ivysaur 002");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("2 needed");
    await expect(rows.first()).toContainText("$3.49");
    await sort.selectOption("market");
    await expect(rows.first()).toContainText("Reverse holo");
    await sort.selectOption("binder");
    await finish.selectOption("Regular");
    await expect(rows).toHaveCount(1);
    const filtersBox = buying.locator("#buy-cards-binder-filters");
    await expect(buying.locator("#buy-cards-clear")).toBeVisible();
    const filtersBottom = await filtersBox.evaluate(element => element.getBoundingClientRect().bottom);
    const actionsTop = await buying.locator(".dex-buying-summary").evaluate(element => element.getBoundingClientRect().top);
    assert.ok(actionsTop - filtersBottom >= 12, "Leave at least 12 px between the filter panel and action row.");
    if (width === 320) {
      const actionWidth = await buying.locator("#buy-cards-binder-actions").evaluate(element => element.clientWidth);
      const buttonWidths = await buying.locator("#buy-cards-binder-actions button:visible")
        .evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().width));
      assert.deepEqual(buttonWidths, [actionWidth, actionWidth], "Stack the check buttons at full width on narrow screens.");
    }
    await screenshot(page, width, "buy-cards-actions", buying.locator("#buy-cards-missing"));
    await expect(cart).toBeHidden();
    assert.equal(lookups.length, lookupCount, "Browsing and filtering a binder must not fetch retailer offers.");
    await rows.first().locator("[data-buy-check]").click();
    await expect(rows.first()).toContainText("Skyfox Games");
    await expect(rows.first()).toContainText("$2.50");
    await expect(rows.first()).not.toContainText("$0.15");
    assert.deepEqual(lookups.slice(lookupCount), [{ set: "sv03.5", number: "002", variant: "normal" }]);
    const compare = rows.first().getByText("Compare stores", { exact: false });
    await expect(compare).toContainText(`${stores.length - 1} of ${stores.length} checked · 1 couldn’t be checked`);
    await expect(rows.first().locator(".dex-buying-best")).toContainText("Skyfox Games");
    await expect(rows.first().locator(".dex-buying-best")).toContainText("Oshawa, ON");
    await expect(rows.first().locator(".dex-buying-best")).toContainText("Best condition");
    await expect(rows.first().locator(".dex-buying-offers")).toBeHidden();
    await cart.locator("summary").click();
    await expect(cartStore.locator("option")).toHaveCount(3);
    await cartStore.selectOption("Skyfox Games");
    await expect(cartItems).toHaveCount(1); // Two binders need the same printing.
    await expect(cart).toContainText("1 card · $2.50 CAD");
    await expect(cartLink).toHaveAttribute("href", "https://skyfoxgames.com/cart/200:1?storefront=true");
    await expect(cartLink).toHaveAttribute("target", "_blank");
    await expect(cartLink).toHaveAttribute("rel", "noopener noreferrer");
    await cartStore.selectOption("Deck Out Gaming");
    await expect(cartStore.locator("option:checked")).toContainText("Oshawa, ON");
    await expect(cart.locator("#buy-cards-cart-location")).toHaveText("Oshawa, ON");
    const deckLink = "https://deckoutgaming.ca/cart/201:1?storefront=true";
    await expect(cartLink).toHaveAttribute("href", deckLink);
    assert.deepEqual(await cartLink.evaluate(link => ({ ...link.dataset })), {
      umamiEvent: "outbound-link-click", umamiEventDestination: "shopify-cart",
    }, "Outbound event properties must not include the retailer, selected variants or cart URL.");
    await copyLink.click();
    if (width === 320) {
      await expect(cart.getByLabel("Cart link")).toHaveValue(deckLink);
      await expect(cart.getByLabel("Cart link")).toBeFocused();
    } else {
      await expect(cart).toContainText("Cart link copied.");
      assert.equal(await page.evaluate(() => window.copiedCart), deckLink);
    }
    await cartItems.first().uncheck();
    await expect(cartLink).not.toHaveAttribute("href");
    await expect(copyLink).toBeDisabled();
    await expect(cart.locator("#buy-cards-cart-url")).toBeHidden();
    await cart.getByLabel("Select all").check();
    await expect(cartLink).toHaveAttribute("href", deckLink);
    if (width === 1440) {
      // Exercise the actual click without contacting a retailer or touching a real browser cart.
      await context.route(deckLink, route => route.fulfill({ contentType: "text/html", body: "<h1>Store cart fixture</h1>" }));
      const [popup] = await Promise.all([page.waitForEvent("popup"), cartLink.click()]);
      await expect(popup.getByRole("heading")).toHaveText("Store cart fixture");
      assert.equal(popup.url(), deckLink);
      assert.ok(await popup.evaluate(() => window.opener === null && document.referrer === ""));
      await popup.close();
      await context.unroute(deckLink);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await cart.locator("summary").click();
    await screenshot(page, width, "collapsed", width < 600 ? buying.locator("#buy-cards-list") : undefined);
    await compare.click();
    await expect(rows.first().locator(".dex-buying-offers")).toBeVisible();
    await expect(rows.first().locator(".dex-buying-offers")).toContainText("Cross-border");
    await expect(rows.first().locator(".dex-buying-offers")).toContainText("Fairfield, CT");
    await expect(rows.first().locator(".dex-buying-offers")).toContainText("Couldn’t check");
    await expect(rows.first().getByRole("link", { name: /Pokemon Plug listing for \$4\.10 CAD/ })).toBeVisible();
    if (screenshotDir && width !== 320) {
      await rows.first().screenshot({ path: join(screenshotDir, `expanded-${width}.png`), animations: "disabled" });
    }
    await compare.click();

    await availability.selectOption("stock");
    await buying.locator("#buy-cards-offer-filters summary").click();
    await expect(store.locator("option").filter({ hasText: "Pokemon Plug" })).toHaveText("Pokemon Plug (cross-border) · Fairfield, CT · Online only");
    await screenshot(page, width, "filters", width < 600 ? buying.locator("#buy-cards-offer-filters") : undefined);
    await store.selectOption("Deck Out Gaming");
    await expect(rows.first()).toContainText("$1.80");
    const distanceFilter = buying.locator("#buy-cards-offer-filters [data-store-sort] button");
    const lookupBeforeSort = lookups.length;
    await distanceFilter.click();
    await expect(store.locator("option").nth(1)).toHaveAttribute("value", "Deck Out Gaming");
    await expect(store).toHaveValue("Deck Out Gaming");
    await expect(store).toHaveAccessibleName("Store");
    await expect(buying.locator("#buy-cards-store-location")).toContainText("Oshawa, ON (<1 km)");
    if (width < 600) {
      await expect(buying.locator("#buy-cards-store-location")).toBeVisible();
      const caption = buying.locator(".dex-buying-store-filter .dex-store-caption");
      await expect(caption.locator("span")).toHaveText("Deck Out Gaming");
      await expect(caption.locator("span")).toHaveCSS("text-transform", "none");
      assert.equal(await caption.evaluate(elem => elem.scrollWidth > elem.clientWidth + 1), false);
    }
    await distanceFilter.hover();
    await expect(distanceFilter).toHaveCSS("background-color", "rgb(0, 106, 97)");
    await expect(rows.first()).toContainText("$1.80");
    await screenshot(page, width, "filters-nearest", buying.locator("#buy-cards-offer-filters"));
    await distanceFilter.click();
    await expect(store.locator("option").nth(1)).toHaveAttribute("value", "401 Games");
    await expect(store).toHaveValue("Deck Out Gaming");
    assert.equal(lookups.length, lookupBeforeSort);
    await maxPrice.fill("1.79");
    await expect(rows).toHaveCount(0);
    await expect(cart).toBeHidden();
    await maxPrice.fill("1.80");
    await expect(rows).toHaveCount(1);
    await expect(cart).toBeVisible();
    await condition.selectOption("0");
    await expect(rows).toHaveCount(0);
    await expect(cart).toBeHidden();
    await condition.selectOption("");
    await maxPrice.fill("");
    await store.selectOption("Skyfox Games");
    await expect(buying.locator("#buy-cards-offer-filters summary")).toContainText("1 applied");
    await expect(rows).toHaveCount(1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);

    const beforeCompare = lookups.length;
    await rows.first().locator("[data-buy-card]").click();
    await expect(inlineDetails).toBeVisible();
    await expect(inlineDetails.getByRole("heading", { name: "Ivysaur" })).toBeFocused();
    await expect(inlineDetails.locator("#card-market-current")).toHaveText("$3.49 CAD");
    await expect(inlineDetails.locator("#card-market-chart-region")).toBeHidden();
    await expect(inlineDetails.locator("#card-retail-offers li")).toHaveCount(4);
    await expect(inlineDetails.locator("#card-retail-offers")).toContainText("In stock · Cross-border");
    await expect(inlineDetails.locator("#card-retail-offers")).toContainText("Fairfield, CT");
    await screenshot(page, width, "pricing", inlineDetails);
    await inlineDetails.getByText("Price history", { exact: true }).click();
    await expect(inlineDetails.locator("#card-market-chart-region")).toBeVisible();
    await expect(inlineDetails.locator("#card-market-point-value")).toContainText("$3.49 CAD");
    assert.equal(lookups.length, beforeCompare, "Opening a partially successful check should reuse fresh quotes.");
    retailerFailure = true;
    await inlineDetails.locator("#card-retail-refresh").click();
    await expect.poll(() => lookups.length).toBe(beforeCompare + 1);
    await expect(inlineDetails.locator("#card-retail-refresh")).toBeEnabled();
    assert.deepEqual(requestedStores.at(-1), ["401 Games"], "Refresh should retry only the retailer without a fresh check.");
    await expect(inlineDetails.locator("#card-retail-offers li")).toHaveCount(4);
    retailerFailure = false;
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(search).toBeVisible();
    await expect(rows.first()).toBeVisible();
    await inlineDetails.locator("#card-pricing-back").press("Enter");
    await expect(inlineDetails).toBeHidden();
    await expect(rows.first().locator("[data-buy-card]")).toBeFocused();
    await expect(search).toHaveValue("Ivysaur 002");
    await expect(finish).toHaveValue("Regular");
    await expect(availability).toHaveValue("stock");
    await expect(store).toHaveValue("Skyfox Games");
    await expect(rows.first()).toContainText("$2.50");
    await bindersTab.click();
    await expect(page.locator("#set-overview")).toBeVisible();
    await buyTab.click();
    await expect(search).toHaveValue("Ivysaur 002");
    await expect(store).toHaveValue("Skyfox Games");
    await expect(rows.first()).toContainText("$2.50");

    await availability.selectOption("");
    await store.selectOption("");
    await finish.selectOption("");
    await expect(rows).toHaveCount(2);
    const narrowedCount = lookups.length;
    await checkPage.click();
    await expect.poll(() => lookups.slice(narrowedCount).some(lookup => lookup.number === "002" && lookup.variant === "reverse")).toBe(true);
    await availability.selectOption("none");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Reverse holo");
    await store.selectOption("401 Games");
    await availability.selectOption("unavailable");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Regular");

    await availability.selectOption("");
    await store.selectOption("");
    await search.fill("");
    const nextPage = buying.locator("#buy-cards-next");
    const beforePage = lookups.length;
    const firstCardText = await rows.first().innerText();
    await nextPage.click();
    await expect(rows.first()).not.toHaveText(firstCardText);
    await expect(rows).toHaveCount(24);
    const secondPageLabel = await buying.locator("#buy-cards-page").textContent();
    await page.goBack();
    await expect(page).toHaveURL(binderUrl);
    await expect(page.locator("#set-overview")).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(buyingUrl);
    await expect(rows).toHaveCount(24);
    await expect(buying.locator("#buy-cards-page")).toHaveText(secondPageLabel);
    const visibleCards = await rows.allTextContents();
    assert.equal(lookups.length, beforePage, "Changing pages must not fetch retailer offers.");
    await checkPage.click();
    await expect.poll(() => lookups.length - beforePage).toBe(24);
    await expect(checkPage).toBeEnabled();
    const pageRequests = lookups.slice(beforePage);
    assert.equal(new Set(pageRequests.map(lookup => JSON.stringify(lookup))).size, 24);
    assert.ok(pageRequests.every(({ set, number }) => set === "sv03.5" && visibleCards.some(text => text.includes("#" + number))));
    await cart.locator("summary").click();
    await cartStore.selectOption("401 Games");
    await expect(cartStore.locator("option:checked")).toHaveText("401 Games · 24 cards · Toronto, ON +1");
    await expect(cartStore).toHaveAccessibleDescription("Toronto, ON · Vaughan, ON");
    await expect(cartItems).toHaveCount(24);
    const variants = await cartItems.evaluateAll(items => items.map(item => item.dataset.cartVariant));
    await expect(cartLink).toHaveAttribute("href", "https://store.401games.ca/cart/" + variants.map(id => id + ":1").join(",") + "?storefront=true");
    await cartItems.first().uncheck();
    await distanceFilter.click();
    await expect(distanceFilter).toHaveAttribute("aria-pressed", "true");
    await expect(cartStore).toHaveValue("401 Games");
    await expect(cartItems.first()).not.toBeChecked();
    await distanceFilter.click();
    await expect(buying.locator("#buy-cards-page")).toHaveText(secondPageLabel);
    await expect(cart).toContainText("23 cards ·");
    await expect(cartLink).toHaveAttribute("href", "https://store.401games.ca/cart/" + variants.slice(1).map(id => id + ":1").join(",") + "?storefront=true");
    await expect(cart.getByLabel("Select all")).toHaveJSProperty("indeterminate", true);
    await screenshot(page, width, "store-cart", cart);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await cartStore.selectOption("Deck Out Gaming"); // Ivysaur is on a different page.
    await expect(cartLink).toHaveAttribute("href", deckLink);
    await cartStore.selectOption("401 Games");
    await expect(cart).toContainText("23 cards ·");
    await sort.selectOption("retail");
    await expect(rows.first()).toContainText("Ivysaur");
    await expect(rows.first()).toContainText("$1.80");
    await expect(rows.first().locator(".dex-buying-best")).toContainText("$1.80");
      await expect(rows.first().locator(".dex-buying-best")).toContainText("Lowest price");
    await rows.first().locator("summary").click();
    const cheapestSkyfox = rows.first().getByRole("link", { name: /Skyfox Games listing for \$1\.95/ });
    await expect(cheapestSkyfox).toHaveAttribute("href", /variant=203$/);
    await cartStore.selectOption("Skyfox Games");
    await expect(cartLink).toHaveAttribute("href", "https://skyfoxgames.com/cart/203:1?storefront=true");
    await sort.selectOption("retail-desc");
    await expect(rows.first()).not.toContainText("Ivysaur");
    await sort.selectOption("stock");
    await expect(rows.first()).toContainText("In stock");

    await search.fill("Ivysaur 002");
    await availability.selectOption("stock");
    await expect(rows).toHaveCount(1);
    await cartStore.selectOption("Deck Out Gaming");
    await rows.first().locator(".dex-buying-offers").getByRole("link", { name: /Deck Out Gaming listing/ }).focus();
    await page.clock.fastForward(301_000);
    await expect(cart).toHaveJSProperty("open", false);
    await expect(cartLink).not.toHaveAttribute("href");
    await expect(rows.first().locator(".dex-buying-offers > div").filter({ hasText: "Deck Out Gaming" })).not.toContainText("$1.80");
    await expect(rows.first().locator(".dex-buying-offers > div").filter({ hasText: "Skyfox Games" })).toContainText("$2.50");
    await expect(rows.first().locator("[data-buy-card]")).toBeFocused();
    await page.clock.fastForward(300_000);
    await expect(rows).toHaveCount(0);
    await expect(cart).toBeHidden();
    await availability.selectOption("");
    await expect(rows).toHaveCount(2);
    const expiredRow = rows.filter({ hasText: "Regular" });
    await expect(expiredRow).not.toContainText("$2.50");
    await expect(expiredRow).not.toContainText("In stock");
    await expect(rows.filter({ hasText: "Reverse holo" })).toContainText("Needs a check");

    if (width === 1440) {
      let releaseMarket;
      marketGate = new Promise(resolve => { releaseMarket = resolve; });
      await bindersTab.click();
      await newSetBinder(page);
      await page.locator("#master-set").fill("sv03.5");
      await page.locator("#master-name").fill("Any finish 151");
      await page.locator("#master-goal").selectOption("numbers");
      await page.getByRole("button", { name: "Save binder", exact: true }).click();
      await expect(page.locator("#master-title")).toContainText("Any finish 151");
      const beforeChoice = lookups.length;
      await buyTab.click();
      await scope.selectOption({ label: "Any finish 151" });
      await availability.selectOption("");
      await search.fill("Ivysaur 002");
      await expect(rows).toHaveCount(1);
      await expect(rows.first().locator("[data-buy-check]")).toHaveCount(0); // A row without an exact finish cannot be checked.
      await expect(checkPage).toBeDisabled();
      await rows.first().locator("[data-buy-finish]").selectOption("normal");
      await finish.selectOption("Reverse holo");
      await expect(rows.first()).toContainText("Reverse holo");
      await expect(rows.first().locator("[data-buy-finish]")).toHaveCount(0);
      await finish.selectOption("");
      await expect(rows.first().locator("[data-buy-finish]")).toHaveValue("normal");
      assert.equal(lookups.length, beforeChoice, "Choosing a finish must not fetch retailer offers.");
      fixtureCheckedAt = await page.evaluate(() => Date.now());
      await expect(rows.first().locator(".dex-buying-market")).toContainText("Loading");
      await rows.first().locator("[data-buy-card]").click();
      await expect(inlineDetails).toBeVisible();
      await expect(inlineDetails.locator("#card-retail-offers li")).toHaveCount(4);
      await inlineDetails.locator("#card-pricing-back").click();
      releaseMarket();
      await expect(rows.first().locator(".dex-buying-market")).toContainText("$3.49");
      const beforeInlineCheck = lookups.length;
      await checkPage.click(); // Once a row has offers, the page check refreshes it.
      await expect.poll(() => lookups.length).toBe(beforeInlineCheck + 1);
      await expect(rows.first()).toContainText("$2.50");
      assert.deepEqual(lookups.slice(beforeInlineCheck), [{ set: "sv03.5", number: "002", variant: "normal" }]);

      const beforeReload = lookups.length;
      await page.reload();
      await expect(page).toHaveURL(buyingUrl);
      await expect(scope).toHaveValue("");
      await expect(scope.locator("option")).toHaveCount(4);
      await expect(search).toHaveValue("");
      await expect(rows).toHaveCount(24);
      await search.fill("Ivysaur 002");
      await expect(rows.first()).toContainText("$2.50");
      await expect(rows.first()).toContainText("Checked");
      assert.ok(!lookups.slice(beforeReload).some(({ set, number, variant }) =>
        set === "sv03.5" && number === "002" && variant === "normal"), "A dashboard reload should reuse a fresh store check.");

      await bindersTab.click();
      user = account;
      documents.set("preferences", { app: "pokedex-binder", document: "preferences", schemaVersion: 1,
        revision: 1, acknowledgedSequence: 0, state: { schemaVersion: 1, mode: "all", stores: [] } });
      await notifySessionChange(page);
      await openSettings(page);
      await page.locator("#binder-account-review").click();
      await page.locator("#binder-migration-layout").selectOption("device");
      await page.locator("#binder-migration-form button[type=submit]").click();
      await expect(page.locator("#dex-status")).toHaveText("Synced · Saved on this device");
      await expect(page.locator("#binder-migration-dialog")).toBeHidden();
      await returnToBinders(page);
      await newSetBinder(page);
      await page.locator("#master-set").fill("sv03.5");
      await page.locator("#master-name").fill("Account only 151");
      await page.getByRole("button", { name: "Save binder", exact: true }).click();
      await expect(page.locator("#master-title")).toContainText("Account only 151");
      await buyTab.click();
      await scope.selectOption({ label: "Account only 151" });
      await search.fill("Ivysaur 002");
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).not.toContainText("$2.50");
      fixtureCheckedAt = await page.evaluate(() => Date.now());
      skyfoxPrice = 280;
      await rows.first().locator("[data-buy-check]").click();
      await expect(rows.first()).toContainText("$2.80");
      await rows.first().locator("[data-buy-card]").click();
      await expect(inlineDetails.locator("#card-retail-offers li")).toHaveCount(4);
      const accountBinder = await scope.inputValue();

      user = null;
      await notifySessionChange(page);
      await expect(page).toHaveURL(buyingUrl);
      await expect(inlineDetails).toBeHidden();
      await expect(scope.locator("option").filter({ hasText: "Account only 151" })).toHaveCount(0);
      await expect(scope.locator("option:checked")).toHaveText("Unavailable binder");
      await expect(scope).toHaveValue(accountBinder);
      await expect(search).toHaveValue("Ivysaur 002");
      await expect(buying.locator("#buy-cards-status")).toContainText("No cards match the current filters");
      await expect(cart).toBeHidden();
      await scope.selectOption("");
      await expect(rows.first()).toContainText("$2.50");
      await expect(rows.first()).not.toContainText("$2.80");
      await page.clock.fastForward(601_000);
      await expect(rows.first()).toContainText("Needs a check");
      await expect(rows.first()).not.toContainText("$2.50");

      let releaseOffer;
      offerGate = new Promise(resolve => { releaseOffer = resolve; });
      try {
        const beforeCheck = lookups.length;
        await rows.filter({ hasText: "Regular" }).first().locator("[data-buy-check]").click();
        await expect.poll(() => lookups.length).toBe(beforeCheck + 1);
        const aborted = page.waitForEvent("requestfailed", {
          predicate: request => new URL(request.url()).pathname.endsWith("/offers.php"),
          timeout: 5000,
        });
        await Promise.all([aborted, bindersTab.click()]);
        await expect(buying).toBeHidden();
        await buyTab.click();
        await expect(search).toHaveValue("Ivysaur 002");
        await expect(rows.filter({ hasText: "Regular" }).first()).toContainText("Needs a check");
      } finally {
        releaseOffer();
        offerGate = undefined;
      }
    }
    if (width !== 320) {
      await openSettings(page);
      await expect(page).toHaveURL(binderUrl + "settings/");
      const choice = page.locator('[name="retailer-mode"][value="selected"]');
      const save = page.locator("#retailer-settings-save");
      await choice.check();
      const retailerSearch = page.getByRole("searchbox", { name: "Find a store" });
      await retailerSearch.fill("deck out");
      await expect(page.locator('[name="retailer"]:visible')).toHaveCount(1);
      await expect(page.locator('[name="retailer"][value="Deck Out Gaming"]')).toBeChecked();
      await retailerSearch.fill("no such shop here");
      await expect(page.locator("#retailer-settings-empty")).toBeVisible();
      await retailerSearch.fill("");
      const shops = await page.locator('[name="retailer"]').all();
      for (const shop of shops) if (await shop.getAttribute("value") !== "Deck Out Gaming") await shop.uncheck();
      await save.click();
      await expect(save).toBeEnabled();
      await expect(page.locator("#retailer-settings-status")).toHaveText("Saved on this device");
      await screenshot(page, width, "settings");
      await page.goBack();
      await expect(buying).toBeVisible();
      await expect(search).toHaveValue("Ivysaur 002");
      await page.goForward();
      await expect(page.locator("#binder-settings")).toBeVisible();
      await page.reload();
      await expect(choice).toBeChecked();
      await expect(distance).toHaveAttribute("aria-pressed", "false");
      assert.equal(await page.evaluate(() => window.__storeGeo.requests), 0);
      await expect(page.locator('[name="retailer"]:checked')).toHaveCount(1);

      const firstRequest = requestedStores.length;
      fixtureCheckedAt = await page.evaluate(() => Date.now());
      await buyTab.click();
      await search.fill("Ivysaur 002");
      if (width === 390) await buying.locator("#buy-cards-filters-toggle").click();
      await finish.selectOption("Regular");
      await expect(store.locator("option")).toHaveCount(2);
      await expect(store.locator("option").last()).toHaveText("Deck Out Gaming · Oshawa, ON");
      await rows.first().locator("[data-buy-card]").click();
      await expect(inlineDetails.locator("#card-retail-status")).toContainText("1 of 1 store checked");
      await expect(inlineDetails.locator("#card-retail-offers li")).toHaveCount(1);
      await expect(inlineDetails.locator("#card-retail-offers")).toContainText("Deck Out Gaming");
      await inlineDetails.locator("#card-pricing-back").click();
      await finish.selectOption("Reverse holo");
      await checkPage.click();
      await expect(checkPage).toBeEnabled();
      assert.ok(requestedStores.length > firstRequest);
      assert.ok(requestedStores.slice(firstRequest).every(selection => JSON.stringify(selection) === '["Deck Out Gaming"]'));

      await finish.selectOption("Regular");
      await buying.locator("#buy-cards-offer-filters summary").click();
      await store.selectOption("Deck Out Gaming");
      await openSettings(page);
      await page.locator('[name="retailer"][value="Deck Out Gaming"]').uncheck();
      await save.click();
      await expect(save).toBeEnabled();
      await buyTab.click();
      await expect(buying.locator("#buy-cards-store-status")).toContainText("Retailer checks are off");
      await expect(store).toHaveValue("Deck Out Gaming");
      await expect(buying.locator("#buy-cards-status")).toContainText("No cards match the current filters");
      await store.selectOption("");
      await expect(search).toHaveValue("Ivysaur 002");
      await expect(finish).toHaveValue("Regular");
      await expect(checkPage).toBeDisabled();
      await expect(buying.locator("#buy-cards-check-all")).toBeDisabled();
      await expect(distanceFilter).toBeHidden();
      const beforeOff = requestedStores.length;
      await rows.first().locator("[data-buy-card]").click();
      await expect(inlineDetails.locator("#card-retail-status")).toHaveText("Retailer checks are off.");
      await expect(inlineDetails.locator("#card-retail-refresh")).toBeDisabled();
      await expect(inlineDetails.locator("#card-market-current")).toContainText("CAD");
      assert.equal(requestedStores.length, beforeOff);
    }
    assert.deepEqual(locationLeaks, []);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`Passed ${width}px card search, pricing, and purchasing dashboard navigation, filters, lookups, and expiry.`);
  }
  await testFullBuyCards(browser, origin);
  await testBuyingProgress(browser, origin);
} finally { await browser.close(); }
