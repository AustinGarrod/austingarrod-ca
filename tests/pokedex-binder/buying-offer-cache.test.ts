import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { createBuyOfferCache } from "../../src/utilities/pokedex-binder/lib/buying-offer-cache";
import { buyingStores, isShopifyStore, offerRetryDelay, printingKey } from "../../src/utilities/pokedex-binder/lib/buying-offers";
import type { RetailOffers } from "../../src/utilities/pokedex-binder/lib/pricing";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("continues independent lookups and their shorter retries while Shopify is paused", async () => {
  const shopify = buyingStores.find(isShopifyStore)!;
  const independent = buyingStores.find(store => !isShopifyStore(store))!;
  const stores = [shopify, independent];
  const first = { setId: "base1", setName: "Base Set", number: "1", name: "Alakazam", variant: "holo", finish: "Holo" };
  const next = { ...first, number: "2" };
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const sent: string[][] = [];
  const responses: Partial<RetailOffers>[] = [
    { retryAfter: 20 },
    { storeRetryAfter: { [independent]: 3 } },
    { checkedStores: { [independent]: new Date(now + 3_000).toISOString() } },
    { checkedStores: { [independent]: new Date(now + 3_000).toISOString() } },
    { checkedStores: { [shopify]: new Date(now + 20_000).toISOString() } },
  ];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    const url = new URL(path, "https://example.test");
    sent.push(url.searchParams.get("stores")!.split(","));
    return Response.json({ offers: [], unavailableStores: [], ...responses.shift() });
  }));
  const cache = createBuyOfferCache(() => "mixed-provider-fixture", () => {});
  const [paused] = await cache.checkMany([{ target: first, stores: [shopify] }]);
  expect(paused.retryAfter).toBe(20);
  const [both] = await cache.checkMany([{ target: next, stores }]);
  expect(offerRetryDelay(both, independent)).toBe(3);
  expect(offerRetryDelay(both, shopify)).toBe(20);
  const [independentOnly] = await cache.checkMany([{ target: first, stores: [independent] }]);
  expect(independentOnly.retryAfter).toBeUndefined();
  expect(independentOnly.storeRetryAfter?.[independent]).toBe(3);
  expect(sent).toEqual([[shopify], [independent]]);
  now += 3_000;
  const [partial] = await cache.checkMany([{ target: next, stores }]);
  expect(partial.checkedStores).toHaveProperty(independent);
  expect(partial.retryAfter).toBe(17);
  expect(offerRetryDelay(partial, independent)).toBe(0);
  expect(cache.refreshAt(printingKey(next), now, stores)).toBe(now + 17_000);
  const [other] = await cache.checkMany([{ target: first, stores: [independent] }]);
  expect(other.checkedStores).toHaveProperty(independent);
  expect(other.retryAfter).toBeUndefined();
  now += 17_000;
  const [complete] = await cache.checkMany([{ target: next, stores }]);
  expect(Object.keys(complete.checkedStores!).sort()).toEqual([...stores].sort());
  expect(complete.retryAfter).toBeUndefined();
  expect(sent).toEqual([[shopify], [independent], [independent], [independent], [shopify]]);
});
