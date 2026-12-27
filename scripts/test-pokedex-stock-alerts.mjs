import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { newSetBinder } from "./test-pokedex-helpers.mjs";

const origin = process.env.POKEDEX_PRICING_ORIGIN || "http://127.0.0.1:4321";
const binder = "/utilities/pokemon-binder/";
const deepLink = binder + "buy-cards/?alerts=1";
const screenshots = "output/pokedex-stock-alerts";
const release = JSON.parse(await readFile(`dist${binder}utility-release.json`, "utf8"));
const buyCardsPage = await readFile(`dist${binder}buy-cards/index.html`, "utf8");
const nextVersion = release.version === "f".repeat(64) ? "e".repeat(64) : "f".repeat(64);
const browser = await chromium.launch({ ...(process.platform === "win32" ? { channel: "msedge" } : {}) });
await mkdir(screenshots, { recursive: true });

try {
  for (const width of [320, 390, 1440]) {
    const context = await browser.newContext({
      baseURL: origin, viewport: { width, height: 890 }, geolocation: { latitude: 43.8581, longitude: -78.8758 },
    });
    await context.grantPermissions(["geolocation"], { origin });
    const page = await context.newPage();
    const signedIn = { id: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", email: "collector@example.test" };
    let user = null;
    let revision = "a".repeat(64);
    let alerts = [
      { store: "401 Games", minimum: 5, lastCheckedAt: "2026-11-27T18:35:00Z" },
      { store: "Deck Out Gaming", minimum: 3, cooldownHours: 48, lastCheckedAt: null },
    ];
    let failRead = false;
    let cardSelection = { mode: "all", slots: [] };
    const cards = Array.from({ length: 30 }, (_, index) => {
      const number = String(index + 1).padStart(3, "0");
      return { key: `sv03.5/${number}:*`, setId: "sv03.5", setName: "151", name: "Fixture card " + number, number, finish: "Any finish", missing: true };
    });
    let conflict = false;
    let version = release.version;
    let waitForSave;
    const writes = [];
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === binder + "utility-release.json") return route.fulfill({ json: { ...release, version } });
      if (url.pathname === binder + "buy-cards/" && !request.isNavigationRequest()) {
        return route.fulfill({ contentType: "text/html", body: buyCardsPage.replace(`data-utility-version="${release.version}"`, `data-utility-version="${version}"`) });
      }
      if (url.pathname === "/api/v1/auth.php") {
        return route.fulfill({ json: { enabled: true, migrationEnabled: false, user, csrfToken: "fixture" } });
      }
      if (url.pathname === "/api/v1/sync.php") {
        if (url.searchParams.get("action") === "binder-stock-cards") {
          assert.equal(request.headers()["x-account-id"], user.id);
          return route.fulfill({ json: { cards } });
        }
        if (url.searchParams.get("action") !== "binder-stock-alerts") return route.fulfill({ json: { document: null } });
        assert.equal(request.headers()["x-account-id"], user.id);
        if (request.method() === "POST") {
          if (waitForSave) await waitForSave;
          assert.equal(request.headers()["x-csrf-token"], "fixture");
          const body = request.postDataJSON();
          assert.equal(body.revision, revision);
          writes.push(body.alerts);
          revision = revision === "a".repeat(64) ? "b".repeat(64) : "a".repeat(64);
          if (conflict) return route.fulfill({ status: 409, json: { error: { code: "alerts_changed" } } });
          alerts = body.alerts.map(alert => ({ ...alert, lastCheckedAt: null }));
          cardSelection = body.cardSelection;
        } else if (failRead) {
          return route.fulfill({ status: 503, json: { error: { code: "service_unavailable" } } });
        }
        return route.fulfill({ json: { revision, alerts, cardSelection, hasSyncedBinders: true } });
      }
      if (url.pathname.endsWith("/market.php")) return route.fulfill({ json: { asOf: null, prices: [] } });
      return route.continue();
    });

    await page.goto(binder);
    await newSetBinder(page);
    await page.locator("#master-set").fill("sv03.5");
    await page.locator("#master-name").fill("Scarlet & Violet—151");
    await page.getByRole("button", { name: "Save binder", exact: true }).click();
    await expect(page.locator("#master-title")).toHaveText("Scarlet & Violet—151");
    await page.getByRole("link", { name: "Buy cards" }).click();
    const toggle = page.getByRole("button", { name: "Stock alerts", exact: true });
    const panel = page.getByRole("region", { name: "Back-in-stock emails" });
    const signIn = page.getByRole("link", { name: "Sign in to set up stock alerts" });
    await expect(page.locator(".dex-buying-row").first()).toBeVisible();
    await expect(panel).toBeHidden();
    await page.screenshot({ path: `${screenshots}/${width}-closed.png` });
    await toggle.press("Enter");
    await expect(signIn).toHaveAttribute("href", "/account/?returnTo=" + encodeURIComponent(deepLink));
    await page.screenshot({ path: `${screenshots}/${width}-guest.png` });

    user = signedIn;
    failRead = true;
    await page.goto(width === 390 ? binder + "?view=buy-cards&alerts=1" : deepLink);
    await expect(page).toHaveURL(new URL(deepLink, origin).href);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(panel.getByText("Couldn’t load stock alerts.")).toBeVisible();
    failRead = false;
    await panel.getByRole("button", { name: "Retry" }).click();
    const first = panel.getByRole("checkbox", { name: "401 Games" });
    const third = panel.getByRole("checkbox", { name: "Skyfox Games" });
    const firstMinimum = panel.locator('input[aria-label="Minimum missing cards at 401 Games"]');
    const thirdMinimum = panel.locator('input[aria-label="Minimum missing cards at Skyfox Games"]');
    const firstCooldown = panel.locator('input[aria-label="Hours between emails at 401 Games"]');
    const secondCooldown = panel.getByRole("spinbutton", { name: "Hours between emails at Deck Out Gaming" });
    const thirdCooldown = panel.locator('input[aria-label="Hours between emails at Skyfox Games"]');
    await expect(firstMinimum).toHaveValue("5");
    await expect(firstCooldown).toHaveValue("24");
    await expect(secondCooldown).toHaveValue("48");
    await expect(thirdCooldown).toBeDisabled();
    await expect(thirdCooldown).toBeHidden();
    await expect(thirdMinimum).toBeDisabled();
    await expect(thirdMinimum).toBeHidden();
    await expect(panel.getByText("Waiting for the first check")).toBeVisible();
    await expect(panel.getByText("Cross-border").first()).toBeVisible();
    await expect(first).toHaveAccessibleDescription(/Toronto, ON.*Vaughan, ON/);
    const storeSearch = panel.getByRole("searchbox", { name: "Find alert stores" });
    const nearest = panel.getByRole("button", { name: "Nearest first" });
    const firstVisible = panel.locator("[data-store-row]:visible").first();
    await storeSearch.fill("Quebec");
    await expect(panel.getByRole("checkbox", { name: "Abyss Game Store" })).toBeVisible();
    await expect(first).toBeHidden();
    await panel.getByRole("searchbox", { name: "Find alert stores" }).fill("skyfox");
    await expect(first).toBeHidden();
    await expect(third).toBeVisible();
    await panel.getByRole("checkbox", { name: "Show enabled stores only" }).check();
    await expect(panel.getByText("No alert stores match these filters.")).toBeVisible();
    await panel.getByRole("searchbox", { name: "Find alert stores" }).fill("");
    await expect(first).toBeVisible();
    await firstMinimum.fill("8");
    await firstCooldown.fill("64");
    await nearest.click();
    await expect(nearest).toHaveAttribute("aria-pressed", "true");
    await expect(firstVisible).toHaveAttribute("data-store-row", "Deck Out Gaming");
    await expect(firstVisible.locator("[data-store-location]")).toHaveText("Oshawa, ON");
    await expect(firstVisible.locator("[data-store-distance]")).toHaveText("<1 km");
    await expect(firstMinimum).toHaveValue("8");
    await expect(firstCooldown).toHaveValue("64");
    await expect(secondCooldown).toHaveValue("48");
    await expect(third).toBeHidden();
    await firstMinimum.fill("5");
    await firstCooldown.fill("24");
    await panel.getByRole("checkbox", { name: "Show enabled stores only" }).uncheck();
    await expect(page.locator(".dex-buying-row").first()).toBeVisible();
    await page.screenshot({ path: `${screenshots}/${width}-settings.png` });
    await panel.screenshot({ path: `${screenshots}/${width}-panel.png` });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);

    await page.locator("#settings-open").click();
    await page.getByRole("radio", { name: "Custom" }).check();
    await expect(page.locator("#retailer-settings-stores [data-store-row]").first()).toHaveAttribute("data-store-row", "Deck Out Gaming");
    await page.locator('#retailer-settings-stores input[value="401 Games"]').uncheck();
    const saveChoices = page.locator("#retailer-settings-save");
    await saveChoices.click();
    await expect(saveChoices).toBeEnabled();
    await page.getByRole("link", { name: "Stock alerts" }).click();
    await expect(panel).toBeVisible();
    await expect(first).toBeChecked();
    await expect(firstMinimum).toHaveValue("5");
    await expect(nearest).toHaveAttribute("aria-pressed", "true");
    assert.deepEqual(writes, [], "Price lookup settings must not write email alert preferences.");

    const update = page.getByRole("button", { name: "Update now", exact: true });
    const updateMessage = page.locator("[data-utility-update-message]");
    let finishSave;
    await panel.getByRole("radio", { name: "Selected cards" }).check();
    const cardSearch = panel.getByRole("searchbox", { name: "Find cards" });
    await expect(panel.getByText("No cards selected.", { exact: false })).toBeVisible();
    await panel.getByRole("button", { name: "Select all results", exact: true }).click();
    await expect(panel.getByText("30 cards selected.")).toBeVisible();
    await expect(panel.locator("#stock-alerts-card-list small").first()).toHaveCSS("display", "block");
    await panel.getByRole("button", { name: "Next cards" }).click();
    await expect(panel.getByRole("checkbox", { name: "Fixture card 030", exact: false })).toBeChecked();
    await panel.getByRole("button", { name: "Deselect all results", exact: true }).click();
    await cardSearch.fill("#30");
    await panel.getByRole("checkbox", { name: "Fixture card 030", exact: false }).check();
    await expect(panel.getByText("1 card selected.")).toBeVisible();
    if (width === 1440) {
      await firstCooldown.fill("8");
      version = nextVersion;
      await expect.poll(async () => {
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        return update.isVisible();
      }).toBe(true);
      await update.click();
      await expect(updateMessage).toHaveText("Save your stock alert changes before updating.");
      await firstCooldown.fill("24");
      waitForSave = new Promise(resolve => { finishSave = resolve; });
    }
    await first.uncheck();
    await expect(firstMinimum).toBeDisabled();
    await expect(firstMinimum).toBeHidden();
    await expect(firstCooldown).toBeDisabled();
    await expect(firstCooldown).toBeHidden();
    await third.check();
    await expect(thirdMinimum).toBeEnabled();
    await expect(thirdCooldown).toHaveValue("24");
    await thirdMinimum.fill("7");
    await thirdCooldown.fill("0");
    assert.equal(await thirdCooldown.evaluate(input => input.validity.rangeUnderflow), true);
    await storeSearch.fill("Vaughan");
    const branches = panel.locator('[data-store-row="401 Games"] details');
    await expect(branches).toHaveJSProperty("open", true);
    await expect(thirdCooldown).toBeHidden();
    await panel.getByRole("button", { name: "Save alerts" }).click();
    await expect(storeSearch).toHaveValue("");
    await expect(branches).toHaveJSProperty("open", false);
    await expect(thirdCooldown).toBeFocused();
    assert.deepEqual(writes, [], "The invalid filtered store should be revealed before saving.");
    await thirdCooldown.fill("6");
    await panel.getByRole("button", { name: "Save alerts" }).click();
    if (finishSave) {
      try {
        await expect(panel.getByText("Saving stock alerts…")).toBeVisible();
        await update.click();
        await expect(updateMessage).toHaveText("Wait for stock alerts to finish saving before updating.");
      } finally {
        finishSave();
        waitForSave = undefined;
        version = release.version;
      }
    }
    await expect(panel.getByText("Stock alerts saved.")).toBeVisible();
    assert.deepEqual(writes[0], [
      { store: "Deck Out Gaming", minimum: 3, cooldownHours: 48 },
      { store: "Skyfox Games", minimum: 7, cooldownHours: 6 },
    ]);
    await page.reload();
    await expect(panel.getByRole("radio", { name: "Selected cards" })).toBeChecked();
    await panel.getByRole("checkbox", { name: "Show selected cards only" }).check();
    await expect(panel.getByRole("checkbox", { name: "Fixture card 030", exact: false })).toBeChecked();
    assert.deepEqual(cardSelection, { mode: "selected", slots: ["sv03.5/030:*"] });
    await expect(thirdMinimum).toHaveValue("7");
    await expect(thirdCooldown).toHaveValue("6");
    await expect(secondCooldown).toHaveValue("48");
    await expect(first).not.toBeChecked();

    conflict = true;
    await thirdCooldown.fill("9");
    await panel.getByRole("button", { name: "Save alerts" }).click();
    await expect(panel.getByText("Alerts changed on another device.", { exact: false })).toBeVisible();
    await expect(thirdCooldown).toHaveValue("6");
    await toggle.click();
    await expect(panel).toBeHidden();
    await context.close();
  }
  console.log("Stock alert settings passed at 320, 390 and 1440 px.");
} finally {
  await browser.close();
}
