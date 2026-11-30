import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import retailers from "../public/utilities/pokemon-binder/retailers.json" with { type: "json" };
import { newSetBinder } from "./test-pokedex-helpers.mjs";

const recommended = Object.keys(retailers).filter(store => retailers[store].recommended);
const catalog = JSON.parse(await readFile(new URL("../public/utilities/pokedex-binder/catalog/master-sets/sv03.5.json", import.meta.url), "utf8"))
  .slice(0, 5).map(card => ({ ...card, variants: card.variants.slice(0, 1) }));

export async function testBuyingProgress(browser, origin) {
  for (const [width, ending] of [[390, "stop"], [1440, "interrupt"]]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: width === 390 ? "reduce" : "no-preference" });
    try {
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/api/v1/auth.php") return route.fulfill({ json: { enabled: true, migrationEnabled: false, user: null, csrfToken: "fixture" } });
        if (url.pathname.endsWith("/master-sets/sv03.5.json")) return route.fulfill({ json: catalog });
        if (url.pathname.endsWith("/market.php")) return route.fulfill({ json: { asOf: null, prices: [], points: [] } });
        return route.continue();
      });
      const page = await context.newPage();
      await page.addInitScript(() => {
        const native = window.fetch.bind(window);
        window.fetch = async (input, options) => {
          if (!String(input).endsWith("/offers.php") || options?.method !== "POST") return native(input, options);
          const targets = JSON.parse(options.body).targets;
          const accept = options.headers.Accept;
          window.batches ??= [];
          if (!accept.includes("application/x-ndjson")) {
            return new Promise((resolve, reject) => {
              window.batches.push({ targets, accept, signal: options.signal,
                send(result) { resolve(Response.json({ results: targets.map(() => result) })); },
                interrupt() { reject(new TypeError("The test interrupted the batch.")); },
              });
              options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
            });
          }
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start(controller) {
              window.batches.push({ targets, accept, signal: options.signal,
                send(result) {
                  const event = { type: "result", index: 0, result };
                  const line = JSON.stringify(event) + "\n";
                  controller.enqueue(encoder.encode(line.slice(0, 11)));
                  controller.enqueue(encoder.encode(line.slice(11)));
                },
                interrupt() { controller.close(); },
              });
              options.signal.addEventListener("abort", () => controller.error(options.signal.reason), { once: true });
            },
          });
          return new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } });
        };
      });
      await page.goto(origin + "/utilities/pokemon-binder/");
      await newSetBinder(page);
      await page.locator("#master-set").fill("sv03.5");
      await page.locator("#master-goal").selectOption("numbers");
      await page.getByRole("button", { name: "Save binder", exact: true }).click();
      await page.locator("#buy-cards-open").click();
      const rows = page.locator("#buy-cards-list > li");
      await expect(rows).toHaveCount(5);
      await page.locator("#buy-cards-check-all").click();
      const meter = page.getByRole("progressbar", { name: "Printings checked" });
      await expect(meter).toHaveAttribute("value", "0");
      const active = rows.first().locator(".dex-buying-row-stage");
      await expect(active).toHaveText("Checking");
      assert.equal(await active.evaluate(el => getComputedStyle(el, "::before").animationName), width === 390 ? "none" : "dex-check-spin");
      await expect.poll(() => page.evaluate(() => window.batches?.length)).toBe(1);
      const request = await page.evaluate(() => ({ targets: window.batches[0].targets, accept: window.batches[0].accept }));
      const streamed = request.accept.includes("application/x-ndjson");
      assert.equal(request.targets.length, streamed ? 5 : 3);
      assert.ok(request.targets.every(target => JSON.stringify(target.stores) === JSON.stringify(recommended)));
      await page.evaluate(stores => {
        const checkedAt = new Date().toISOString();
        window.batches[0].send({
          checkedStores: Object.fromEntries(stores.map(store => [store, checkedAt])), unavailableStores: [],
          offers: [{ store: "401 Games", priceCents: 250, currency: "CAD", condition: "Near Mint", conditionRank: 0,
            checkedAt, url: "https://store.401games.ca/products/fixture?variant=1" }],
        });
      }, recommended);
      const complete = streamed ? 1 : 3;
      await expect(meter).toHaveAttribute("value", String(complete));
      await expect(rows.first()).toContainText("$2.50");
      await expect(rows.nth(complete).locator(".dex-buying-row-stage")).toHaveText("Checking");
      await expect.poll(() => page.evaluate(() => window.batches.length)).toBe(streamed ? 1 : 2);

      if (ending === "stop") {
        await page.getByRole("button", { name: "Stop checking" }).click();
        await expect.poll(() => page.evaluate(() => window.batches.at(-1).signal.aborted)).toBe(true);
        await expect(page.locator("#buy-cards-check-status")).toContainText(`Stopped after ${complete} of 5`);
      } else {
        await page.evaluate(() => window.batches.at(-1).interrupt());
        await expect(page.locator("#buy-cards-check-status")).toContainText(`Some stores couldn’t be checked for ${5 - complete} printings`);
      }
      await expect(meter).toBeHidden();
      await expect(rows.first()).toContainText("$2.50");
      await expect(rows.locator(".dex-buying-row-stage")).toHaveCount(0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    } finally {
      await context.close();
    }
  }
  console.log("Passed incremental progress, cancellation, interrupted responses, and reduced motion on desktop and mobile.");
}
