import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { matchesByStore, type BuyingStore } from "../../src/utilities/pokedex-binder/lib/buying-offers";
import { cartLink, storeCarts } from "../../src/utilities/pokedex-binder/lib/shopify-cart";
import type { RetailOffer } from "../../src/utilities/pokedex-binder/lib/pricing";

const store = "401 Games";
const origin = "https://store.401games.ca";
const product = origin + "/products/printing";
const now = Date.parse("2026-12-24T13:00:00Z");
const target = { name: "Ivysaur", setName: "151", setId: "sv03.5", number: "002", variant: "reverse", finish: "Reverse holo" };
const slot = { binderId: "first", binderName: "First", key: "002:reverse", status: "missing" as const, target };
const entry = { target, slots: [slot, { ...slot, binderId: "second" }] };
const offer = (url: string, shop: BuyingStore = store): RetailOffer => ({
  url, store: shop, priceCents: 125, currency: "CAD", conditionRank: 0, condition: "Near Mint", checkedAt: new Date(now).toISOString(),
});
const row = (quote: RetailOffer, shop: BuyingStore = store) => ({
  entry, target, stores: matchesByStore({ offers: [quote], unavailableStores: [] }, [shop], now, Infinity, Infinity),
});
const exact = offer(origin + "/fr-ca/products/printing?shcgid=group%2F1&shclid=click%261&variant=9876543210987654321");
const second = offer(product + "?variant=123");
const expected = origin + "/cart/9876543210987654321:1,123:1?storefront=true";
const invalid = [
  product, product + "?variant=0", product + "?variant=01", product + "?variant=1&variant=2",
  product + "?variant=12:3", product + "?variant=1%2C2", product + "?variant=1#fragment",
  origin + "/cart/1?variant=2", origin + ".example.test/products/card?variant=1",
  "https://user@store.401games.ca/products/printing?variant=1", "https://deckoutgaming.ca/products/card?variant=1",
].map(url => offer(url));
const woo = offer("https://booyahs.ca/products/card?variant=123", "Utopia Collectibles");
const many = Array.from({ length: 100 }, (_, i) => offer(product + "?variant=123456789012345678" + String(i).padStart(2, "0")));

it("groups missing cards per retailer, deduplicates variants and keeps exact IDs out of numeric conversions", () => {
  const deck = offer("https://www.deckoutgaming.ca/products/printing?variant=123", "Deck Out Gaming");
  const carts = storeCarts([row(exact), row(second), row(second), row(deck, "Deck Out Gaming")]);
  expect(carts.size).toBe(2);
  expect(cartLink(store, [...carts.get(store)!.values()])).toBe(expected);
  expect(cartLink("Deck Out Gaming", [...carts.get("Deck Out Gaming")!.values()])).toBe("https://deckoutgaming.ca/cart/123:1?storefront=true");
  expect(cartLink("Deck Out Gaming", [...carts.get(store)!.values()])).toBeUndefined();
});

it("omits invalid, unsupported, expired and non-missing offers and never truncates a selection", () => {
  const stale = row({ ...exact, checkedAt: new Date(now - 601000).toISOString() });
  const owned = { ...row(second), entry: { target, slots: [{ ...slot, status: "owned" as const }] } };
  const ordered = { ...row(second), entry: { target, slots: [{ ...slot, status: "ordered" as const }] } };
  expect(storeCarts([...invalid.map(item => row(item)), row(woo, "Utopia Collectibles"), stale, owned, ordered]).size).toBe(0);
  const items = storeCarts(many.map(item => row(item))).get(store)!;
  expect(items.size).toBe(100);
  expect(cartLink(store, [...items.values()])).toBeUndefined();
  expect(cartLink(store, [])).toBeUndefined();
});

const php = process.env.PHP_BINARY || "php";
const version = spawnSync(php, ["-r", "echo PHP_VERSION_ID;"], { encoding: "utf8" });
function email(offers: RetailOffer[], retailer = store, minimum = 1): { html: string; text: string } {
  const matches = offers.map((offer, key) => ({ key, offer, checkedAt: now / 1000, binders: { first: "151" } }));
  const targets = offers.map((_, i) => ({
    set: { id: "sv03.5", name: "151", printedTotal: 165 }, variant: { id: "reverse", label: "Reverse holo" },
    card: { name: target.name, number: String(i + 1).padStart(3, "0") },
  }));
  const code = `
    require 'public/utilities/pokemon-binder/api/_offers.php';
    require 'public/api/v1/_binder-stock-email.php';
    $args = json_decode(stream_get_contents(STDIN), true, 32, JSON_THROW_ON_ERROR);
    echo json_encode(binder_stock_email_message(...$args), JSON_THROW_ON_ERROR);
  `;
  return JSON.parse(execFileSync(php, ["-r", code], { encoding: "utf8",
    input: JSON.stringify([retailer, minimum, matches, targets, "https://example.test/alerts"]) }));
}

describe.skipIf(Number(version.stdout || 0) < 80400)("stock email cart links", () => {
  it("preserves individual listing attribution and only shares the exact variant in the cart", () => {
    const { html, text } = email([exact]);
    for (const part of [html, text]) expect(part).toContain("Toronto, ON · Vaughan, ON");
    expect(text).toContain(exact.url);
    expect(html).toContain('href="' + exact.url.replaceAll("&", "&amp;") + '"');
    const url = origin + "/cart/9876543210987654321:1?storefront=true";
    expect(text.split("\n")).toContain(url);
    expect(html).toContain('href="' + url + '"');
    expect(html).toContain("Open cart with 1 card</a>");
  });

  it("uses the same link as Buy Cards in both alternatives and labels excluded listings", () => {
    const { html, text } = email([exact, second, second, offer(product)]);
    for (const part of [html, text]) {
      expect(part).toContain(expected);
      expect(part).toContain("Open cart with 2 cards");
      expect(part).toContain("$2.50 CAD");
      expect(part).toContain("Listing only");
      expect(part).toContain("may replace your current cart");
    }
    expect(html.match(/>View listing<\/a>/g)).toHaveLength(4);
    expect(html).toContain('href="' + expected + '"');
  });

  it("keeps individual links without offering a cart for unverified variants, mixed stores or WooCommerce", () => {
    for (const message of [email(invalid), email([woo], woo.store), email([exact], "Deck Out Gaming")]) {
      expect(message.html).toContain(">View listing</a>");
      expect(message.html + message.text).not.toContain("Open cart");
    }
  });

  it("only links displayed listings and labels any items outside the URL length budget", () => {
    const { html, text } = email(many);
    expect(html).toContain("Open cart with 12 cards");
    expect(text).not.toContain("12345678901234567812");
    expect(text).toContain("+88 more matches");
    const large = email(many, store, 100);
    const url = large.text.split("\n").find(line => line.startsWith(origin + "/cart/"))!;
    expect(url.length).toBeLessThanOrEqual(2048);
    expect(large.html).toContain('href="' + url + '"');
    expect(large.text).toContain("Listing only");
    expect(large.html.match(/>View listing<\/a>/g)).toHaveLength(100);
  });
});
