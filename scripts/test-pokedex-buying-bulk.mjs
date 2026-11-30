import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import retailers from "../public/utilities/pokemon-binder/retailers.json" with { type: "json" };
import { newSetBinder, openSettings, returnToBinders } from "./test-pokedex-helpers.mjs";

const stores = Object.keys(retailers);
const smallCatalog = new Map(await Promise.all([["sv03.5", 9], ["sv01", 1], ["base1", 12]].map(async ([set, count]) => {
  const file = new URL("../public/utilities/pokedex-binder/catalog/master-sets/" + set + ".json", import.meta.url);
  const cards = JSON.parse(await readFile(file, "utf8")).slice(0, count);
  return [set, cards.map(card => ({ ...card, variants: card.variants.filter(item => !item.specialty) }))];
})));
const isShopify = store => (retailers[store].provider ?? "shopify") === "shopify";
const independentStores = stores.filter(store => !isShopify(store));
const key = ({ set, number, variant }) => [set, number, variant].join("/");
const initialPrice = 250;

export async function testFullBuyCards(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 390, height: 890 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const start = Date.now();
  await page.clock.install({ time: new Date(start) });
  const lookups = [], requests = [];
  let observed = start, cents = initialPrice, throttle = "none", limitedStore = false, independentLimit = false;
  try {
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/api/v1/auth.php") {
        return route.fulfill({ json: { enabled: true, migrationEnabled: false, user: null, csrfToken: "fixture" } });
      }
      const setFile = url.pathname.match(/\/catalog\/master-sets\/([^/]+)\.json$/)?.[1];
      if (smallCatalog.has(setFile)) return route.fulfill({ json: smallCatalog.get(setFile) });
      if (url.pathname.endsWith("/market.php")) return route.fulfill({ json: { asOf: null, prices: [], points: [] } });
      if (url.pathname.endsWith("/offers.php")) {
        const isBatch = route.request().method() === "POST";
        const targets = isBatch ? route.request().postDataJSON().targets : [Object.fromEntries(url.searchParams)];
        assert.ok(targets.length > 0 && targets.length <= 10);
        assert.equal(new Set(targets.map(key)).size, targets.length, "A single batch must not repeat a printing.");
        const requestedFor = lookup => Array.isArray(lookup.stores) ? lookup.stores : lookup.stores?.split(",") ?? stores;
        const sharedLimit = throttle !== "none" && targets.some(lookup => requestedFor(lookup).some(isShopify));
        if (sharedLimit && throttle === "once") throttle = "none";
        const streamed = isBatch && route.request().headers().accept?.includes("application/x-ndjson");
        requests.push({ isBatch, size: targets.length, throttled: sharedLimit, streamed });
        const results = targets.map(lookup => {
          const requested = requestedFor(lookup);
          const throttled = sharedLimit && requested.some(isShopify);
          const deferred = limitedStore && requested.includes(stores[0]);
          const delays = Object.fromEntries(requested.filter(store => independentLimit && !isShopify(store)).map(store => [store, 2]));
          if (deferred) delays[stores[0]] = 75;
          const checked = requested.filter(store => !(throttled && isShopify(store)) && !delays[store]);
          lookups.push({ ...lookup, stores: requested.join(","), checked, throttled });
          const checkedAt = new Date(observed).toISOString();
          return {
            offers: checked.includes(stores[0]) ? [{ store: stores[0], priceCents: cents, currency: "CAD", condition: "Near Mint", conditionRank: 0,
              checkedAt, url: "https://store.401games.ca/products/example-printing?variant=1" }] : [],
            checkedStores: Object.fromEntries(checked.map(store => [store, checkedAt])),
            unavailableStores: [],
            ...(throttled ? { retryAfter: 4 } : {}),
            ...(Object.keys(delays).length ? { storeRetryAfter: delays } : {}),
          };
        });
        if (streamed) {
          const frames = results.map((result, index) => ({ type: "result", index, result }));
          return route.fulfill({ contentType: "application/x-ndjson",
            body: [...frames, { type: "done" }].map(frame => JSON.stringify(frame) + "\n").join("") });
        }
        return route.fulfill({ json: isBatch ? { results } : results[0] });
      }
      if (url.pathname.endsWith("/watches.php") || url.pathname.endsWith("/retail-feed.php")) {
        errors.push("Expected only the store offer endpoint for pricing.");
        return route.abort();
      }
      return route.continue();
    });

    const buying = page.locator("#buy-cards-workspace");
    const rows = buying.locator("#buy-cards-list > li");
    const buyTab = page.locator("#buy-cards-open"), bindersTab = page.locator("#binders-open");
    const checkAll = buying.locator("#buy-cards-check-all"), stop = buying.locator("#buy-cards-cancel");
    const progress = buying.locator("#buy-cards-progress"), scope = buying.locator("#buy-cards-scope");
    const countdownStatus = buying.getByRole("timer", { includeHidden: true });
    const search = buying.locator("#buy-cards-filter"), availability = buying.locator("#buy-cards-availability");
    const finish = buying.locator("#buy-cards-finish");
    const cardFilter = buying.locator("#buy-cards-card-status");
    const resultsStatus = buying.locator("#buy-cards-status");
    const editStatus = buying.locator("#buy-cards-edit-status");

    await page.goto(origin + "/utilities/pokemon-binder/");
    await openSettings(page);
    await page.locator('[name="retailer-mode"][value="all"]').check();
    await page.locator("#retailer-settings-save").click();
    await returnToBinders(page);
    for (const [set, name] of [["sv03.5", "Main 151"], ["sv03.5", "Spare 151"], ["sv01", "Other expansion"]]) {
      await newSetBinder(page);
      await page.locator("#master-set").fill(set);
      await page.locator("#master-name").fill(name);
      await page.locator("#master-goal").selectOption("numbers");
      await page.getByRole("button", { name: "Save binder", exact: true }).click();
      await expect(page.locator("#master-title")).toContainText(name);
      if (set !== "sv03.5") continue;
      if (await page.locator("#master-checklist").isHidden()) await page.locator("#master-view-checklist").click();
      await page.locator('[data-checklist-row="003:*"]').getByRole("radio", { name: "Have it" }).check();
      await page.locator('[data-checklist-row="006:*"]').getByRole("radio", { name: "Ordered" }).check();
      await expect(page.locator("#master-ordered")).toHaveText("1");
    }

    await buyTab.click();
    await buying.locator("#buy-cards-filters-toggle").click();
    await expect(scope).toHaveValue("");
    await finish.selectOption("Holo");
    await scope.selectOption({ label: "Other expansion" });
    await expect(resultsStatus).toContainText("No cards match the current filters");
    await expect(finish).toHaveValue("Holo");
    await expect(rows).toHaveCount(0);
    await buying.getByRole("button", { name: "Clear filters", exact: true }).click();
    await expect(scope).toHaveValue("");
    await expect(finish).toHaveValue("");
    await search.fill("Ivysaur 002");
    await finish.selectOption("Regular");
    const mainStatus = rows.getByRole("combobox", { name: /status of ivysaur.*in main 151/i });
    const spareStatus = rows.getByRole("combobox", { name: /status of ivysaur.*in spare 151/i });
    await expect(mainStatus).toHaveValue("missing");
    await expect(spareStatus).toHaveValue("missing");
    await mainStatus.selectOption("ordered");
    await expect(editStatus).toHaveText("Ivysaur marked ordered in Main 151.");
    await expect(mainStatus).toHaveCount(0);
    await expect(spareStatus).toHaveValue("missing");
    await expect(cardFilter).toHaveValue("missing");
    await expect(finish).toHaveValue("Regular");
    await cardFilter.selectOption("ordered");
    await expect(mainStatus).toHaveValue("ordered");
    await mainStatus.selectOption("owned");
    await expect(resultsStatus).toContainText("No cards match the current filters");
    await expect(cardFilter).toHaveValue("ordered");
    await cardFilter.selectOption("owned");
    await expect(mainStatus).toHaveValue("owned");
    await mainStatus.selectOption("missing");
    await expect(editStatus).toHaveText("Ivysaur marked missing in Main 151.");
    await cardFilter.selectOption("missing");
    await expect(mainStatus).toHaveValue("missing");
    await expect(spareStatus).toHaveValue("missing");
    await search.fill("");
    await finish.selectOption("");
    await scope.selectOption({ label: "Main 151" });
    // 24 cards per page: the seven missing cards share one page.
    await expect(rows).toHaveCount(7);
    await expect(buying.locator("#buy-cards-pages")).toBeHidden();
    await search.fill("Ivysaur 002");
    await availability.selectOption("stock");
    await expect(rows).toHaveCount(0);
    await expect(checkAll).toBeEnabled();
    assert.deepEqual(lookups, [], "Opening Buy Cards, paging, and filtering must not check previously unchecked printings.");
    await expect(buying.locator("#buy-cards-watches")).toHaveCount(0);

    const freezeAt = await page.evaluate(() => Date.now() + 5_000);
    await page.clock.pauseAt(freezeAt);
    const countdownUpdates = await countdownStatus.evaluateHandle(status => {
      const messages = [];
      new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) messages.push(node.textContent ?? "");
        }
      }).observe(status, { childList: true });
      return messages;
    });
    // The shortened collection has seven missing numbers, with thirteen eligible printings.
    const expected = smallCatalog.get("sv03.5").filter(card => !["003", "006"].includes(card.number))
      .flatMap(card => card.variants.map(printing => key({ set: "sv03.5", number: card.number, variant: printing.id }))).sort();
    throttle = "always";
    independentLimit = true;
    await checkAll.dispatchEvent("click");
    await expect(countdownStatus).toHaveText(independentStores[0] + " checks will resume in 2 seconds.");
    independentLimit = false;
    await page.clock.runFor(2_000);
    await expect(countdownStatus).toHaveText("Shopify checks will resume in 2 seconds.");
    const beforeStop = lookups.slice();
    assert.ok(beforeStop.some(lookup => lookup.stores === independentStores.join(",")),
      "Later printings must continue at independent stores while Shopify is paused.");
    assert.deepEqual(beforeStop.filter(lookup => independentStores.every(store => lookup.checked.includes(store))).map(key).sort(), expected);
    await page.clock.runFor(1_000);
    await expect(countdownStatus).toHaveText("Shopify checks will resume in 1 second.");
    await expect(stop).toBeVisible();
    await stop.dispatchEvent("click");
    await expect(progress).toContainText(/stopped/i);
    await expect(countdownStatus).toBeEmpty();
    await expect(checkAll).toBeEnabled();
    const afterStop = lookups.length;
    await page.clock.runFor(4_000);
    assert.equal(lookups.length, afterStop, "Cancel must stop the paused work when its retry time arrives.");

    throttle = "once";
    const scopedStart = lookups.length;
    const requestStart = requests.length;
    await checkAll.dispatchEvent("click");
    await expect(countdownStatus).toHaveText("Shopify checks will resume in 4 seconds.");
    const throttledPrinting = lookups.slice(scopedStart).find(lookup => lookup.throttled);
    assert.ok(throttledPrinting);
    for (const countdown of ["3 seconds", "2 seconds", "1 second"]) {
      await page.clock.runFor(1_000);
      await expect(countdownStatus).toHaveText("Shopify checks will resume in " + countdown + ".");
    }
    await page.clock.runFor(999);
    const triedAgain = lookups.slice(scopedStart).some(lookup => !lookup.throttled && key(lookup) === key(throttledPrinting));
    assert.equal(triedAgain, false, "The browser must wait for the full server delay.");
    await expect(countdownStatus).toHaveText("Shopify checks will resume in 1 second.");
    await page.clock.runFor(1);
    await expect(progress).toContainText("Checked " + expected.length + " of " + expected.length + " printings");
    await expect(countdownStatus).toBeEmpty();
    const messages = await countdownUpdates.jsonValue();
    assert.ok(messages.some(message => message.includes("resume in 1 second.")));
    assert.ok(!messages.some(message => /resume in 0 second/.test(message)), "The countdown must never show zero.");
    await countdownUpdates.dispose();
    await page.clock.resume();
    await expect(checkAll).toBeEnabled();
    const scoped = lookups.slice(scopedStart);
    const deferred = scoped.filter(lookup => lookup.throttled);
    const batches = requests.slice(requestStart).filter(request => request.isBatch);
    const limit = batches[0]?.streamed ? 10 : 3;
    assert.ok(batches.every(request => request.size <= limit) && batches.some(request => request.size === limit),
      `Bulk lookups must use bounded groups of up to ${limit} printings.`);
    assert.equal(requests.slice(requestStart).filter(request => request.throttled).length, 1,
      "The test should exercise resuming one throttled batch.");
    assert.ok(deferred.every(lookup => scoped.some(retry => key(retry) === key(lookup) && retry.checked.some(isShopify))),
      "Every printing waiting for Shopify should resume at Shopify.");
    const completed = new Map();
    for (const lookup of [...beforeStop, ...scoped]) {
      const confirmed = completed.get(key(lookup)) ?? new Set();
      for (const store of lookup.checked) {
        assert.ok(!confirmed.has(store), "A fresh completed store must not be fetched again for the same printing.");
        confirmed.add(store);
      }
      completed.set(key(lookup), confirmed);
    }
    assert.deepEqual([...completed.keys()].sort(), expected);
    for (const confirmed of completed.values()) assert.deepEqual([...confirmed].sort(), [...stores].sort(),
      "A completed printing must include all enabled retailers across the partial responses.");

    const other = smallCatalog.get("sv01").flatMap(card => card.variants.map(printing =>
      key({ set: "sv01", number: card.number, variant: printing.id }))).sort();
    const combinedStart = lookups.length;
    await scope.selectOption("");
    await expect(checkAll).toBeEnabled();
    await checkAll.click();
    const total = expected.length + other.length;
    await expect(progress).toContainText("Checked " + total + " of " + total + " printings");
    assert.deepEqual(lookups.slice(combinedStart).map(key).sort(), other,
      "All binders should deduplicate overlapping printings and reuse complete fresh checks.");

    await finish.selectOption({ label: "Regular" });
    await expect(availability).toHaveValue("stock");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("$2.50");
    const beforeCachedChecks = requests.length;
    // A checked row opens Price details. The page check can refresh it.
    await expect(rows.first().locator("[data-buy-check]")).toHaveCount(0);
    await buying.locator("#buy-cards-check").click();
    await expect(progress).toContainText("Checked 1 of 1 printing.");
    assert.equal(requests.length, beforeCachedChecks, "A fresh price and fresh empty retailer checks must satisfy a page check.");
    const beforeExpiry = lookups.length;
    observed += 606_000;
    cents = 325;
    await page.clock.fastForward(601_000);
    await expect(rows.first()).toContainText("$3.25");
    const visiblePrinting = "sv03.5/002/normal";
    assert.deepEqual(lookups.slice(beforeExpiry).map(key), [visiblePrinting],
      "Only the visible previously checked printing should refresh on expiration.");

    await bindersTab.click();
    await expect(buying).toBeHidden();
    const whileHidden = lookups.length;
    observed += 602_000;
    cents = 450;
    await page.clock.fastForward(602_000);
    assert.equal(lookups.length, whileHidden, "The app should not refresh retailer offers while the Buy Cards view is closed.");
    await buyTab.click();
    await expect(rows.first()).toContainText("$4.50");
    assert.deepEqual(lookups.slice(whileHidden).map(key), [visiblePrinting],
      "Reopening the Buy Cards view should refresh expired visible checks.");
    // Simulate the browser backgrounding this document without changing the dashboard route.
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const whileBackgrounded = lookups.length;
    observed += 602_000;
    cents = 525;
    await page.clock.fastForward(602_000);
    assert.equal(lookups.length, whileBackgrounded, "A backgrounded tab must leave expired offers alone.");
    await page.evaluate(() => {
      Reflect.deleteProperty(document, "hidden");
      Reflect.deleteProperty(document, "visibilityState");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(rows.first()).toContainText("$5.25");
    assert.deepEqual(lookups.slice(whileBackgrounded).map(key), [visiblePrinting]);
    await bindersTab.click();
    const beforeReload = lookups.length;
    observed += 602_000;
    cents = 640;
    await page.clock.fastForward(602_000);
    await page.reload();
    await expect(buying).toBeHidden();
    assert.equal(lookups.length, beforeReload, "Reloading in Binders must not start any retailer checks.");
    await buyTab.click();
    await buying.locator("#buy-cards-filters-toggle").click();
    await scope.selectOption({ label: "Main 151" });
    await search.fill("Ivysaur 002");
    await finish.selectOption({ label: "Regular" });
    await expect(rows.first()).toContainText("$6.40");
    assert.ok(lookups.slice(beforeReload).some(lookup => key(lookup) === visiblePrinting),
      "A previously checked printing can refresh after reopening an expired dashboard in a new document.");
    await bindersTab.click();
    await newSetBinder(page);
    await page.locator("#master-set").fill("base1");
    await page.locator("#master-name").fill("Base Set cooldown test");
    await page.locator("#master-goal").selectOption("numbers");
    await page.getByRole("button", { name: "Save binder", exact: true }).click();
    await expect(page.locator("#master-title")).toContainText("Base Set cooldown test");
    await buyTab.click();
    await scope.selectOption({ label: "Base Set cooldown test" });
    await search.fill("");
    await finish.selectOption("");
    await availability.selectOption("");
    await expect(checkAll).toBeEnabled();

    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 5_000));
    observed = await page.evaluate(() => Date.now());
    limitedStore = true;
    const storeStart = lookups.length;
    const basePrintings = smallCatalog.get("base1").flatMap(card => card.variants.map(printing =>
      key({ set: "base1", number: card.number, variant: printing.id }))).sort();
    await checkAll.dispatchEvent("click");
    await expect(countdownStatus).toHaveText("401 Games checks will resume in 1m 15s.");
    const firstPass = lookups.slice(storeStart);
    assert.deepEqual(firstPass.map(key).sort(), basePrintings, "Healthy retailers should finish every printing before the wait.");
    assert.ok(firstPass.some(lookup => lookup.stores === stores.slice(1).join(",")),
      "Later printings should skip the retailer with a known cooldown.");
    await expect(rows.first().locator(".dex-buying-offers")).toContainText("No matching offer");

    await page.clock.runFor(74_999);
    assert.deepEqual(lookups.slice(storeStart), firstPass, "A retailer delay longer than 60 seconds must be honored.");
    await expect(countdownStatus).toHaveText("401 Games checks will resume in 1 second.");
    limitedStore = false;
    await page.clock.runFor(1);
    await expect(progress).toContainText(`Checked ${basePrintings.length} of ${basePrintings.length} printings`);
    const retries = lookups.slice(storeStart + firstPass.length);
    assert.deepEqual(retries.map(key).sort(), basePrintings);
    assert.ok(retries.every(lookup => lookup.stores === stores[0]), "Retry only the retailer that reported a cooldown.");
    await bindersTab.dispatchEvent("click");
    await page.clock.fastForward(3_601_000);
    observed = await page.evaluate(() => Date.now());
    await buyTab.dispatchEvent("click");
    await expect(rows.first()).toBeVisible();
    const pricingStatus = buying.locator("#buy-card-pricing #card-retail-status");
    const detailStart = lookups.length;
    throttle = "always";
    independentLimit = true;
    await rows.first().locator("[data-buy-card]").dispatchEvent("click");
    await expect(pricingStatus).toContainText("Shopify checks are busy.");
    await expect(pricingStatus).toContainText("Waiting to check " + independentStores[0]);
    independentLimit = false;
    await page.clock.runFor(2_000);
    await expect(pricingStatus).toContainText(independentStores.length + " of " + stores.length + " stores checked");
    assert.equal(lookups.at(-1).stores, independentStores.join(","), "The dialog must retry independently due stores first.");
    throttle = "none";
    await page.clock.runFor(2_000);
    await expect(pricingStatus).toContainText(stores.length + " of " + stores.length + " stores checked");
    assert.equal(lookups.at(-1).stores, stores.filter(isShopify).join(","), "The dialog must keep previous independent results.");
    assert.equal(lookups.length - detailStart, 3);
    await page.clock.resume();

    assert.deepEqual(errors, []);
    console.log("Passed full-binder store checks, global and per-retailer rate-limit recovery, cancellation, and visible offer refresh.");
  } finally {
    await context.close();
  }
}
