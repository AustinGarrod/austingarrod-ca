import type { BuyingStore } from "../lib/buying-offers";
import { storeOptionLabel } from "../lib/retailer-locations";
import { cad } from "../lib/pricing";
import { cartLink, storeCarts, type CartItem, type CartRow } from "../lib/shopify-cart";
import { escape } from "./binder-pages";
import { showSelectedStore } from "./retailer-distance";

const node = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById("buy-cards-cart" + id) as T;
const cardCount = (count: number) => count + (count === 1 ? " card" : " cards");

export function createBuyingCart() {
  const panel = node<HTMLDetailsElement>(""), count = node("-count"), store = node<HTMLSelectElement>("-store");
  const all = node<HTMLInputElement>("-all"), list = node("-items"), total = node("-total");
  const open = node<HTMLAnchorElement>("-open"), copy = node<HTMLButtonElement>("-copy");
  const message = node("-message"), manual = node<HTMLInputElement>("-url");
  const location = node("-location");
  // Untouched carts follow incoming offers. After an edit, only explicitly selected variants are included.
  const selections = new Map<BuyingStore, Set<string>>();
  let carts = storeCarts([]);
  let items: CartItem[] = [];
  let link: string | undefined;

  function setLink(next?: string) {
    if (link && link === next) return;
    link = next;
    manual.hidden = true;
    manual.value = "";
    message.textContent = "";
    copy.disabled = !link;
    open.setAttribute("aria-disabled", String(!link));
    if (link) open.href = link;
    else open.removeAttribute("href");
  }

  function showTotal() {
    const shop = store.value as BuyingStore;
    const selected = selections.get(shop);
    const picked = selected ? items.filter(item => selected.has(item.variant)) : items;
    all.checked = picked.length === items.length;
    all.indeterminate = picked.length > 0 && !all.checked;
    const cents = picked.reduce((sum, item) => sum + item.offer.priceCents, 0);
    const summary = cardCount(picked.length) + " · " + cad(cents) + " CAD";
    if (summary !== total.textContent) total.textContent = summary;
    setLink(cartLink(shop, picked));
    if (!link) message.textContent = picked.length ? "Select fewer cards to fit in one cart link." : "Select at least one card.";
    open.setAttribute("aria-label", "Open cart at " + shop + " (opens in new tab)");
  }

  function showItems() {
    const shop = store.value as BuyingStore;
    items = [...carts.get(shop)!.values()];
    showSelectedStore(store, location, { summary: cardCount(items.length) });
    const selected = selections.get(shop);
    const focused = (document.activeElement as HTMLElement | null)?.dataset.cartVariant;
    list.innerHTML = items.map(({ variant, target, offer }) =>
      `<li><label><input type="checkbox" data-cart-variant="${variant}" ${!selected || selected.has(variant) ? "checked" : ""}>
        <span>${escape(target.name)} <small>${escape(target.setName)} · #${escape(target.number)} · ${escape(target.finish)} · ${escape(offer.condition)}</small></span>
        <strong>${cad(offer.priceCents)}</strong></label></li>`).join("");
    if (focused) (list.querySelector<HTMLInputElement>(`[data-cart-variant="${focused}"]`) ?? all).focus({ preventScroll: true });
    showTotal();
  }

  function render() {
    if (!panel.open || !carts.size) return;
    const current = store.value;
    const choices = [...carts].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]));
    store.replaceChildren(...choices.map(([shop, offers]) =>
      new Option(storeOptionLabel(shop, { summary: cardCount(offers.size) }), shop)));
    if (carts.has(current as BuyingStore)) store.value = current;
    showItems();
  }

  panel.addEventListener("toggle", render);
  store.addEventListener("change", () => { list.scrollTop = 0; showItems(); });
  all.addEventListener("change", () => {
    selections.set(store.value as BuyingStore, new Set(all.checked ? items.map(item => item.variant) : []));
    showItems();
  });
  list.addEventListener("change", () => {
    const checked = list.querySelectorAll<HTMLInputElement>("[data-cart-variant]:checked");
    selections.set(store.value as BuyingStore, new Set([...checked].map(item => item.dataset.cartVariant!)));
    showTotal();
  });
  copy.addEventListener("click", async () => {
    const url = link;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      if (link === url) message.textContent = "Cart link copied.";
    } catch {
      if (link !== url) return;
      manual.value = url;
      manual.hidden = false;
      manual.focus();
      manual.select();
      message.textContent = "Link selected. Copy it using your browser or keyboard.";
    }
  });

  function clear() {
    panel.open = false;
    store.replaceChildren();
    showSelectedStore(store, location);
    list.replaceChildren();
    items = [];
    total.textContent = "";
    setLink();
  }

  return {
    update(rows: readonly CartRow[]) {
      carts = storeCarts(rows);
      panel.hidden = !carts.size;
      // Do not silently switch an open link to another retailer when its last offer expires.
      if (store.value && !carts.has(store.value as BuyingStore)) clear();
      count.textContent = carts.size + (carts.size === 1 ? " store" : " stores");
      render();
    },
    reset() {
      panel.hidden = true;
      carts.clear();
      selections.clear();
      clear();
    },
  };
}
