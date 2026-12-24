import retailers from "../../../../public/utilities/pokemon-binder/retailers.json";
import { isShopifyStore, type BuyingStore, type StoreMatch } from "./buying-offers";
import type { BuyingEntry, PricingTarget, RetailOffer } from "./pricing";

export interface CartRow { entry: BuyingEntry; target: PricingTarget; stores: StoreMatch[] }
export interface CartItem { variant: string; target: PricingTarget; offer: RetailOffer }

// Match the exact links emitted by binder_offer_product_link, including older cached offers.
// Keep IDs as strings. A Shopify variant can exceed JavaScript's safe integer range.
const listing = /^https:\/\/([^/]+)\/(?:(?:en|fr)(?:-ca)?\/)?products\/[a-zA-Z0-9_-]+\/?\?(?:(?:shcgid|shclid)=[^&#]*&)*variant=([1-9][0-9]{0,19})$/;

export function storeCarts(rows: readonly CartRow[]) {
  const carts = new Map<BuyingStore, Map<string, CartItem>>();
  for (const { entry, target, stores } of rows) {
    if (!entry.slots.some(slot => slot.status === "missing")) continue;
    for (const { store, offer, availability } of stores) {
      if (availability !== "stock" || !offer || offer.store !== store || !Object.hasOwn(retailers, store) || !isShopifyStore(store)) continue;
      const match = listing.exec(offer.url);
      if (!match || !retailers[store].hosts.includes(match[1])) continue;
      const variant = match[2];
      const items = carts.get(store) ?? new Map<string, CartItem>();
      if (!items.has(variant)) items.set(variant, { variant, target, offer });
      carts.set(store, items);
    }
  }
  return carts;
}

export function cartLink(store: BuyingStore, items: readonly CartItem[]): string | undefined {
  if (!items.length || !Object.hasOwn(retailers, store) || !isShopifyStore(store)
    || items.some(item => item.offer.store !== store || !/^[1-9][0-9]{0,19}$/.test(item.variant))) return;
  const lines = items.map(item => item.variant + ":1");
  const link = "https://" + retailers[store].host + "/cart/" + lines.join(",") + "?storefront=true";
  // Never silently drop a selection or split it across links that replace one another.
  return link.length <= 2048 ? link : undefined;
}
