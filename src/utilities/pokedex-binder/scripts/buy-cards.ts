import { buyingStores, canCheckPrinting, combinedAvailability, isCrossBorder, matchesByStore, offerRetryDelay, offersForStores, printingKey,
  type Availability, type BuyingStore, type StoreMatch } from "../lib/buying-offers";
import { createBuyOfferCache } from "../lib/buying-offer-cache";
import { catalogArtwork } from "../lib/catalog-search";
import { binderCards, binderSetIds } from "../lib/binder-catalog";
import type { MasterState, SetCard, SetSummary } from "../lib/master";
import { cardStatusLabel, type CardStatus } from "../lib/model";
import { buyingSlots, cad, calendarDate, groupBuyingEntries, marketPrices, matchesBuyingEntry,
  type BuyingEntry, type BuyingSlot, type MarketPrice, type PricingTarget, type RetailOffer, type RetailOffers } from "../lib/pricing";
import { escape } from "./binder-pages";
import { createBuyingCart } from "./buying-cart";
import { showSelectedStore } from "./retailer-distance";
import type { RetailerMode } from "../lib/retailer-preferences";
import { orderStores, storeLocation, storeOptionLabel, type StoreDistances } from "../lib/retailer-locations";

interface Options {
  collection(): { sets: readonly SetSummary[]; cards(setId: string): Promise<SetCard[]> };
  binders(): Promise<MasterState>;
  setStatus(slot: BuyingSlot, status: CardStatus): Promise<void>;
  offerScope(): string;
  enabledStores(): readonly BuyingStore[] | undefined;
  inspect(target: PricingTarget): void;
  closeDetail(): void;
}

type Finishes = SetCard["variants"];
interface Row {
  id: string;
  entry: BuyingEntry;
  target: PricingTarget;
  choices: Finishes;
  price?: MarketPrice;
  stores: StoreMatch[];
  availability: Availability;
  cheapest: number;
}

type CheckKind = "manual" | "all" | "refresh";

interface CheckWork {
  key: string;
  target: PricingTarget;
  stores: readonly BuyingStore[];
  unavailable?: boolean;
}

interface CheckJob {
  kind: CheckKind;
  controller: AbortController;
  keys: Set<string>;
  active: Set<string>;
  waiting: Set<string>;
  total: number;
  completed: number;
  unavailable: number;
}

// Display only: rows are not checked until the person asks.
const pageSize = 24;
const node = <T extends HTMLElement = HTMLElement>(part: string) => document.getElementById("buy-cards-" + part) as T;
const select = (id: string) => node<HTMLSelectElement>(id);
const button = (id: string) => node<HTMLButtonElement>(id);
const byName = new Intl.Collator("en-CA", { numeric: true });
const time = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const cardStatuses = ["missing", "ordered", "owned"] as const;
const slotId = (slot: BuyingSlot) => JSON.stringify([slot.binderId, slot.key]);

function setFilterOptions(field: HTMLSelectElement, defaultLabel: string, choices: HTMLOptionElement[], unavailableLabel?: string) {
  const previous = field.selectedOptions[0];
  const value = field.value;
  if (value && !choices.some(choice => choice.value === value)) {
    choices.push(new Option(unavailableLabel ?? previous.text, value));
  }
  field.replaceChildren(new Option(defaultLabel, ""), ...choices);
  field.value = value;
}

function listingLink(offer: RetailOffer, key: string) {
  return `<a href="${escape(offer.url)}" target="_blank" rel="noopener noreferrer" data-buy-store-link="${escape(key)}"
    aria-label="View ${escape(offer.store)} listing for ${cad(offer.priceCents)} CAD (opens in new tab)">${cad(offer.priceCents)} CAD</a>`;
}

function storeCell({ store, availability, offer, incomplete }: StoreMatch, checking: boolean, rowId: string) {
  const state = { unchecked: "Needs a check", none: "No matching offer", unavailable: "Couldn’t check", stock: "In stock" };
  const pending = checking && availability === "unchecked";
  const description = pending ? "Checking…" : incomplete ? "Only some listings checked" : state[availability];
  const price = offer
    ? `${listingLink(offer, JSON.stringify([rowId, store]))}<small>${escape(offer.condition)} · In stock</small>${incomplete ? "<small>Only some listings checked</small>" : ""}`
    : escape(description);
  const checked = offer ? `<small>Checked ${escape(time.format(new Date(offer.checkedAt)))}</small>` : "";
  return `<div data-availability="${pending ? "checking" : availability}"><dt>${escape(store)}<small>${escape(storeLocation(store))}</small>${isCrossBorder(store) ? "<small>Cross-border</small>" : ""}</dt><dd>${price}${checked}</dd></div>`;
}

function priceOrder(a: number, b: number) {
  return a === b ? 0 : a < b ? -1 : 1;
}

function formatWait(seconds: number) {
  if (seconds < 60) return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor(seconds % 3_600 / 60);
  return hours > 0 ? `${hours}h ${minutes}m ${seconds % 60}s` : `${minutes}m ${seconds % 60}s`;
}

export function createBuyCards(options: Options) {
  const workspace = node("workspace"), list = node("list"), status = node("status"), editStatus = node("edit-status");
  const empty = node("empty"), progress = node("check-status"), countdown = node("countdown");
  const progressPanel = node("progress"), progressTrack = node("progress-track"), meter = node<HTMLProgressElement>("progress-bar");
  const missing = node("missing"), detail = document.getElementById("buy-card-pricing")!;
  const binderFilters = node("binder-filters"), binderActions = node("binder-actions");
  const search = node<HTMLInputElement>("filter"), maxPrice = node<HTMLInputElement>("max-price");
  const scope = select("scope"), cardFilter = select("card-status"), finish = select("finish");
  const availability = select("availability"), store = select("store");
  const storeDetails = node("store-location");
  const storeSort = node("distance").closest<HTMLElement>("[data-store-sort]")!;
  let distances: StoreDistances | undefined;

  // Sorting changes the picker only. Keep the selected store, active lookups and card order.
  function orderStoreFilter(next?: StoreDistances) {
    distances = next;
    const choices = orderStores(options.enabledStores() ?? [], distances);
    setFilterOptions(store, "All enabled stores", choices.map(shop => new Option(storeOptionLabel(shop, { distances }), shop)),
      store.value ? storeOptionLabel(store.value as BuyingStore, { distances }) : undefined);
    storeSort.hidden = !choices.length;
    showSelectedStore(store, storeDetails, { distances });
  }
  const condition = select("condition"), sort = select("sort"), next = button("next"), prev = button("prev");
  const checkPage = button("check"), checkAll = button("check-all"), cancel = button("cancel"), clear = button("clear");
  const filters = [search, cardFilter, finish, availability, store, maxPrice, condition, sort];
  const filterDefault = (field: HTMLElement) => field === sort ? "binder" : field === cardFilter ? "missing" : "";
  // On phones the filters other than search sit behind one button that says how many are applied.
  const filtersToggle = button("filters-toggle"), filterCount = node("filter-count"), offerFilterCount = node("offer-filter-count");
  filtersToggle.addEventListener("click", () => {
    const open = !binderFilters.classList.contains("is-open");
    binderFilters.classList.toggle("is-open", open);
    filtersToggle.setAttribute("aria-expanded", String(open));
  });
  function showFilterCount() {
    const applied = [scope, cardFilter, finish, availability, store, maxPrice, condition]
      .filter(field => field.value !== filterDefault(field)).length;
    filterCount.textContent = applied ? String(applied) : "";
    filterCount.hidden = !applied;
    filtersToggle.setAttribute("aria-label", applied ? `Filters, ${applied} applied` : "Filters");
    const offerFilters = [store, maxPrice, condition].filter(field => field.value).length;
    offerFilterCount.textContent = `${offerFilters} applied`;
    offerFilterCount.hidden = !offerFilters;
  }
  const picks = new Map<string, string>();
  const statusEdits = new Map<string, { value: CardStatus }>();
  const expandedStores = new Set<string>();
  const cart = createBuyingCart();
  const quotes = createBuyOfferCache(options.offerScope, draw);
  let entries: BuyingEntry[] = [], visible: Row[] = [], setErrors = 0, page = 0, version = 0;
  let sets = new Map<string, SetSummary>(), cards = new Map<string, Map<string, Finishes>>();
  let values = new Map<string, MarketPrice>(), marketPending = new Set<string>();
  let loading = false, failedToLoad = false, needsReload = false, hasBinders = true;
  let catalogState: "loading" | "ready" | "error" = "loading";
  let visited = false;
  let job: CheckJob | undefined;
  let binderTargets = new Map<string, PricingTarget>();
  let refreshPaused = false;
  let expiration: ReturnType<typeof setTimeout> | undefined;
  let inspectedRow: string | undefined;
  let restoreCatalogFocus: (() => void) | undefined;
  const isActive = () => !workspace.hidden;

  function choicesFor(entry: BuyingEntry): Finishes {
    return entry.target.variant === "*" ? cards.get(entry.target.setId)?.get(entry.target.number) ?? [] : [];
  }

  function targetsFor(target: PricingTarget, choices: Finishes) {
    return target.variant === "*"
      ? choices.map(choice => ({ ...target, variant: choice.id, finish: choice.label }))
      : [target];
  }

  function checkableTargets(targets: readonly PricingTarget[]) {
    return new Map(targets.filter(canCheckPrinting).map(target => [printingKey(target), target]));
  }

  function fillFinishes() {
    const labels = new Set(entries.flatMap(entry => [entry.target.finish, ...choicesFor(entry).map(item => item.label)]));
    setFilterOptions(finish, "All finishes", [...labels].sort(byName.compare).map(item => new Option(item, item)));
  }

  function getRow(entry: BuyingEntry, now: number, shops: readonly BuyingStore[], budget: number, grade: number): Row {
    const id = printingKey(entry.target);
    const availableChoices = choicesFor(entry);
    const matchingChoices = availableChoices.filter(item => item.label === finish.value);
    const choices = matchingChoices.length ? matchingChoices : availableChoices;
    const selected = choices.find(item => item.id === picks.get(id)) ?? (choices.length === 1 ? choices[0] : undefined);
    const priceSort = sort.value === "retail" || sort.value === "retail-desc";
    const targetFor = (choice: Finishes[number]) => ({ ...entry.target, variant: choice.id, finish: choice.label });
    function match(target: PricingTarget, results: RetailOffers | undefined) {
      const stores = matchesByStore(results, shops, now, budget, grade, priceSort);
      return { target, stores, cheapest: Math.min(...stores.map(item => item.offer?.priceCents ?? Infinity)) };
    }
    const target = selected ? targetFor(selected) : entry.target;
    let matched = match(target, quotes.peek(printingKey(target), now));
    if (!selected) {
      const alternatives: StoreMatch[][] = [];
      for (const choice of choices) {
        const exact = targetFor(choice), results = quotes.peek(printingKey(exact), now);
        if (!results) continue;
        const candidate = match(exact, results);
        alternatives.push(candidate.stores);
        if (candidate.cheapest >= matched.cheapest) continue;
        matched = candidate;
        if (!priceSort) break;
      }
      if (matched.target.variant === "*" && alternatives.length) {
        matched.stores = shops.map((store, index) => {
          const checks = alternatives.map(matches => matches[index]);
          const observed = combinedAvailability(checks);
          const availability = observed === "none" && alternatives.length < choices.length ? "unchecked" : observed;
          const checkedAt = availability === "none"
            ? checks.flatMap(check => check.checkedAt ?? []).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
            : undefined;
          return { store, availability, checkedAt };
        });
      }
    }
    return { id, entry, choices, ...matched, price: values.get(printingKey(matched.target)), availability: combinedAvailability(matched.stores) };
  }

  function rowMarkup(row: Row) {
    const { target, choices, entry, price, stores } = row;
    const id = escape(row.id);
    const keys = targetsFor(target, choices).map(printingKey);
    const checking = keys.some(key => job?.active.has(key));
    const pending = keys.some(key => job?.keys.has(key));
    const stage = checking ? "Checking" : keys.some(key => job?.waiting.has(key)) ? "Waiting to retry" : pending ? "Queued" : "";
    const set = sets.get(target.setId);
    const image = set && catalogArtwork(set, target.number);
    const title = escape(target.name + " #" + target.number + " " + target.finish);
    const enabled = options.enabledStores();
    const canCheck = !!enabled?.length && canCheckPrinting(target);
    const manualCheck = job && job.kind !== "refresh";
    const picker = choices.length > 1
      ? `<label>Printing <select data-buy-finish="${id}" aria-label="Choose a finish for ${escape(target.name)}">
       <option value="">Choose a finish</option>${choices.map(choice =>
         `<option value="${escape(choice.id)}" ${choice.id === target.variant ? "selected" : ""}>${escape(choice.label)}</option>`).join("")}</select></label>`
      : "";
    const market = price ? `<strong>${cad(price.cents)} CAD</strong>
      <small>TCGplayer sales · <time class="dex-price-date">${escape(calendarDate(price.observedAt))}</time></small>`
      : marketPending.has(target.setId) ? "Loading…" : "No estimate";
    // Store checks stay manual: they share a server-wide lookup limit.
    const checkButton = (text: string, inline = false) =>
      `<button type="button" ${inline ? 'class="dex-link"' : ""} data-buy-check="${id}" aria-label="${escape(text)} for ${title}" ${!canCheck || manualCheck ? "disabled" : ""}>${escape(text)}</button>`;
    const unchecked = stores.every(item => item.availability === "unchecked");
    const allFailed = stores.length > 0 && stores.every(item => item.availability === "unavailable");
    const someUnchecked = stores.some(item => item.availability === "unchecked");
    const failed = stores.filter(item => item.availability === "unavailable");
    const retryLabel = failed.length === 1 && stores.length === enabled?.length ? `Retry ${failed[0].store}` : "Retry stores";
    const recheck = canCheck && !pending && !unchecked && (someUnchecked || failed.length)
      ? checkButton(someUnchecked ? "Check remaining stores" : retryLabel) : "";
    const checkedCount = stores.filter(item => item.checkedAt || item.offer).length;
    const stocked = stores.flatMap(item => item.offer ? [item.offer] : []);
    const byPrice = sort.value === "retail" || sort.value === "retail-desc";
    const best = stocked.sort((a, b) => byPrice
      ? a.priceCents - b.priceCents || a.conditionRank - b.conditionRank
      : a.conditionRank - b.conditionRank || a.priceCents - b.priceCents)[0];
    const resultLabel = allFailed ? "Stores unavailable" : someUnchecked || failed.length
      ? "No matching offer so far" : "No matching offer";
    const storeOrder = { stock: 0, unavailable: 1, unchecked: 2, none: 3 };
    const ordered = stores.slice().sort((a, b) => storeOrder[a.availability] - storeOrder[b.availability]);
    const coverage = `${checkedCount} of ${stores.length} checked${failed.length ? ` · ${failed.length} couldn’t be checked` : ""}`;
    const comparison = `<details class="dex-buying-compare" data-buy-stores="${id}" ${expandedStores.has(row.id) ? "open" : ""}>
      <summary data-buy-compare-stores="${id}">Compare stores <small>${coverage}</small></summary>
      <dl class="dex-buying-offers">${ordered.map(item => storeCell(item, checking, row.id)).join("")}</dl>
    </details>`;
    const storeResults = !enabled?.length ? "" : !canCheck && unchecked
      ? `<p class="dex-buying-store-line">${target.variant === "*" ? "Choose a finish to check stores." : "Store lookup is unavailable for this finish."}</p>`
      : unchecked && stage ? ""
      : unchecked ? `<p class="dex-buying-store-line">Stores: Needs a check · ${checkButton("Check stores", true)}</p>`
      : `${best ? `<div class="dex-buying-best"><div><small>${byPrice ? "Lowest price" : "Best condition"}</small><strong>${escape(best.store)}</strong>
        <small>${escape(storeLocation(best.store))}</small>
        <small>${escape(best.condition)} · In stock${isCrossBorder(best.store) ? " · Cross-border" : ""}</small></div>
        ${listingLink(best, JSON.stringify([row.id, "best"]))}</div>`
        : `<p class="dex-buying-store-line" data-availability="${allFailed ? "unavailable" : "none"}">${resultLabel}</p>`}
        ${comparison}`;
    const statusControls = entry.slots.map(slot => {
      const key = slotId(slot);
      const value = statusEdits.get(key)?.value ?? slot.status;
      return `<label>Status in ${escape(slot.binderName)}
        <select data-buy-status="${escape(key)}" aria-label="Status of ${title} in ${escape(slot.binderName)}">
          ${cardStatuses.map(state => `<option value="${state}" ${state === value ? "selected" : ""}>${cardStatusLabel[state]}</option>`).join("")}
        </select></label>`;
    }).join("");
    return `<li class="dex-buying-row" data-buy-row="${id}">
      <div class="dex-buying-identity">${image ? `<img src="${escape(image)}" width="42" height="59" alt="" loading="lazy">` : ""}
        <div><strong>${escape(target.name)}</strong><small>${escape(target.setName)} · #${escape(target.number)} · ${escape(target.finish)}
        ${entry.slots.length > 1 ? " · " + entry.slots.length + (cardFilter.value === "missing" ? " needed" : " binder slots") : ""}</small>
        <p class="dex-buying-market"><span>Market estimate</span> ${market}</p>
        <div class="dex-buying-slot-status">${statusControls}</div></div>
      </div>
      <div>${stage ? `<p class="dex-buying-row-stage${checking ? " dex-checking" : ""}">${stage}</p>` : ""}${storeResults}
        <div class="dex-actions">${picker}${recheck}
          <button type="button" data-buy-card="${id}" aria-controls="buy-card-pricing" aria-expanded="${row.id === inspectedRow}" aria-label="Price details for ${title}">Price details</button>
        </div>
      </div>
    </li>`;
  }

  function canRefresh() {
    return !!options.enabledStores()?.length && isActive() && !document.hidden && !loading && catalogState === "ready" && !job && !refreshPaused;
  }

  function visibleTargets() {
    return checkableTargets(visible.flatMap(row => targetsFor(row.target, row.choices)));
  }

  function refreshVisible() {
    const now = Date.now();
    if (canRefresh()) {
      const due = new Map([...visibleTargets()].filter(([key]) => quotes.refreshAt(key, now, options.enabledStores() ?? []) <= now));
      if (due.size) {
        void check(due, "refresh");
        return;
      }
    }
    draw();
  }

  function scheduleExpiration(now: number, quoteExpiry: number) {
    clearTimeout(expiration);
    let earliest = quoteExpiry;
    if (canRefresh()) {
      for (const key of visibleTargets().keys()) {
        earliest = Math.min(earliest, quotes.refreshAt(key, now, options.enabledStores() ?? []));
      }
    }
    if (Number.isFinite(earliest)) expiration = setTimeout(refreshVisible, Math.max(1, earliest - now));
  }

  function draw() {
    const now = Date.now();
    const quoteExpiry = quotes.expire(now);
    if (!isActive() || document.hidden || loading || catalogState !== "ready") {
      scheduleExpiration(now, quoteExpiry);
      return;
    }
    const enabled = options.enabledStores() ?? [];
    showSelectedStore(store, storeDetails, { distances });
    for (const field of [store, maxPrice, condition, availability]) field.disabled = !enabled.length && !field.value;
    const shops = store.value ? enabled.filter(item => item === store.value) : enabled;
    const budget = Number.isFinite(maxPrice.valueAsNumber) ? Math.max(0, Math.round(maxPrice.valueAsNumber * 100)) : Infinity;
    const grade = condition.value !== "" ? Number(condition.value) : Infinity;
    const requiresOffer = Number.isFinite(budget) || Number.isFinite(grade);
    const filteringOffers = !!(store.value || availability.value || requiresOffer);
    const matching = entries
      .filter(entry => matchesBuyingEntry(entry, search.value)
        && (!finish.value || entry.target.finish === finish.value || choicesFor(entry).some(item => item.label === finish.value)))
      .flatMap(entry => {
        const slots = cardFilter.value ? entry.slots.filter(slot => slot.status === cardFilter.value) : entry.slots;
        return slots.length ? [getRow({ ...entry, slots }, now, shops, budget, grade)] : [];
      })
      .filter(row => !filteringOffers || (shops.length > 0
        && (availability.value ? row.availability === availability.value : !requiresOffer || row.availability === "stock")));
    if (sort.value === "name") matching.sort((a, b) => byName.compare(a.target.name, b.target.name));
    if (sort.value === "market") matching.sort((a, b) => priceOrder(a.price?.cents ?? Infinity, b.price?.cents ?? Infinity));
    if (sort.value === "stock") matching.sort((a, b) => Number(b.availability === "stock") - Number(a.availability === "stock"));
    if (sort.value === "retail") matching.sort((a, b) => priceOrder(a.cheapest, b.cheapest));
    if (sort.value === "retail-desc") matching.sort((a, b) =>
      Number(!Number.isFinite(a.cheapest)) - Number(!Number.isFinite(b.cheapest)) || priceOrder(b.cheapest, a.cheapest));

    cart.update(matching);
    const pages = Math.max(1, Math.ceil(matching.length / pageSize));
    page = Math.min(page, pages - 1);
    visible = matching.slice(page * pageSize, (page + 1) * pageSize);
    const count = matching.reduce((sum, row) => sum + row.entry.slots.length, 0);
    const cardCount = `${count.toLocaleString()} ${count === 1 ? "card" : "cards"}`;
    const countLabel = cardFilter.value === "missing" ? cardCount + " still to find"
      : cardFilter.value === "owned" ? cardCount + " collected"
      : cardFilter.value === "ordered" ? cardCount + " ordered" : cardCount;
    const filtersHideAll = scope.value || (entries.length > 0 && (cardFilter.value !== "missing"
      || entries.some(entry => entry.slots.some(slot => slot.status === "missing"))));
    const summary = failedToLoad ? "The binders couldn’t load. Switch to Binders and return to try again."
      : !hasBinders ? "You don’t have any set binders yet."
      : count ? countLabel
      : filtersHideAll ? "No cards match the current filters."
      : "No catalog cards still to find.";
    status.textContent = summary + (setErrors ? " Some set checklists couldn’t load." : "");
    empty.hidden = hasBinders || failedToLoad;
    binderFilters.hidden = binderActions.hidden = !hasBinders || failedToLoad;
    node("pages").hidden = pages <= 1;
    node("page").textContent = `Page ${page + 1} of ${pages}`;
    prev.disabled = page === 0;
    next.disabled = page >= pages - 1;
    const manualCheck = !!job && job.kind !== "refresh";
    checkPage.disabled = !enabled.length || manualCheck || !visible.some(row => canCheckPrinting(row.target));
    checkAll.disabled = !enabled.length || manualCheck || !binderTargets.size;
    cancel.hidden = !manualCheck;
    clear.hidden = binderActions.hidden || [scope, ...filters].every(field => field.value === filterDefault(field));
    showFilterCount();

    const active = document.activeElement as HTMLElement | null;
    const attribute = ["data-buy-check", "data-buy-card", "data-buy-finish", "data-buy-status", "data-buy-compare-stores",
      "data-buy-store-link"].find(name => active?.hasAttribute(name));
    const focused = attribute && active?.getAttribute(attribute);
    const focusedRow = active?.closest<HTMLElement>("[data-buy-row]")?.dataset.buyRow;
    for (const details of list.querySelectorAll<HTMLDetailsElement>("details[data-buy-stores]")) {
      const id = details.dataset.buyStores!;
      if (details.open) expandedStores.add(id);
      else expandedStores.delete(id);
    }
    list.innerHTML = visible.map(rowMarkup).join("");
    if (attribute && focused && active && !active.isConnected) {
      const replacement = list.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(focused)}"]:not(:disabled)`);
      const alternative = focusedRow ? list.querySelector<HTMLElement>(`[data-buy-card="${CSS.escape(focusedRow)}"]`) : null;
      const fallback = attribute === "data-buy-status" ? list.querySelector<HTMLElement>("[data-buy-status]") ?? search
        : manualCheck ? cancel : checkPage;
      (replacement ?? alternative ?? fallback).focus({ preventScroll: true });
    }
    scheduleExpiration(now, quoteExpiry);
  }

  function showProgress(message: string, seconds = 0, retailer?: BuyingStore) {
    const timer = seconds > 0 ? `${retailer ?? "Shopify"} checks will resume in ${formatWait(seconds)}. ` : "";
    if (countdown.textContent !== timer) countdown.textContent = timer;
    if (progress.textContent !== message) progress.textContent = message;
    const manual = job && job.kind !== "refresh" ? job : undefined;
    progressPanel.hidden = !message && !manual;
    progressTrack.hidden = !manual;
    progressTrack.classList.toggle("is-active", !seconds && !!manual?.active.size);
    if (manual) {
      meter.max = manual.total;
      meter.value = manual.completed;
    }
  }

  function cancelChecks() {
    job?.controller.abort();
    job = undefined;
    cancel.hidden = true;
    showProgress("");
  }

  async function check(targets: Map<string, PricingTarget>, kind: CheckKind = "manual") {
    const enabled = options.enabledStores();
    if (!enabled?.length || !targets.size || job && job.kind !== "refresh") return;
    if (job) cancelChecks();
    if (kind !== "refresh") refreshPaused = false;

    const work = [...targets].map(([key, target]): CheckWork => ({ key, target, stores: enabled }));
    const deferred: (CheckWork & { resumeAt: number; retailer?: BuyingStore })[] = [];
    const lookup: CheckJob = {
      kind, controller: new AbortController(), keys: new Set(targets.keys()),
      active: new Set(), waiting: new Set(),
      total: work.length, completed: 0, unavailable: 0,
    };
    const signal = lookup.controller.signal;
    const focusStop = kind !== "refresh" && (document.activeElement === checkPage || document.activeElement === checkAll);
    job = lookup;
    let cursor = 0;

    function report(wait = 0, retailer?: BuyingStore) {
      if (kind === "refresh") return;
      const seconds = Math.ceil(wait / 1_000);
      const count = `${lookup.completed} of ${lookup.total} ${lookup.total === 1 ? "printing" : "printings"}`;
      showProgress(`${lookup.active.size ? "Checking stores · " : ""}${count} checked.`, seconds, retailer);
    }

    async function waitUntil(resumeAt: number, retailer?: BuyingStore) {
      const wait = resumeAt - Date.now();
      if (wait <= 0 || signal.aborted) return;
      report(wait, retailer);
      const delay = kind === "refresh" ? Math.min(wait, 2_147_483_647) : wait % 1_000 || 1_000;
      await new Promise<void>(resolve => {
        const finishWaiting = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", finishWaiting);
          resolve();
        };
        const timer = setTimeout(finishWaiting, delay);
        signal.addEventListener("abort", finishWaiting, { once: true });
      });
    }

    report();
    draw();
    if (focusStop) cancel.focus({ preventScroll: true });

    while (job === lookup) {
      const batchSize = quotes.batchSize();
      const batch = work.slice(cursor, cursor + batchSize);
      cursor += batch.length;
      if (!batch.length && !deferred.length) break;
      const now = Date.now();
      if (!batch.length) {
        for (let index = 0; index < deferred.length && batch.length < batchSize;) {
          if (deferred[index].resumeAt > now) index++;
          else batch.push(deferred.splice(index, 1)[0]);
        }
      }
      if (!batch.length) {
        const next = Math.min(...deferred.map(candidate => candidate.resumeAt));
        const first = deferred.find(candidate => candidate.resumeAt === next)!;
        await waitUntil(next, first.retailer);
        continue;
      }
      for (const { key } of batch) {
        lookup.waiting.delete(key);
        lookup.active.add(key);
      }
      report();
      draw();
      let render = 0;
      function receive(index: number, result?: RetailOffers) {
        const item = batch[index];
        if (job !== lookup || !lookup.active.delete(item.key)) return;
        const unavailable = item.unavailable || !result || result.unavailableStores.length > 0;
        const waiting = result ? item.stores.filter(shop => offerRetryDelay(result, shop) > 0) : [];
        if (result && waiting.length) {
          const seconds = Math.min(...waiting.map(shop => offerRetryDelay(result, shop)));
          const retailer = waiting.find(shop => result.storeRetryAfter?.[shop] === seconds && offerRetryDelay(result, shop) === seconds);
          deferred.push({ ...item, stores: waiting, resumeAt: Date.now() + seconds * 1_000, retailer, unavailable });
          lookup.waiting.add(item.key);
        } else {
          if (unavailable) lookup.unavailable++;
          lookup.keys.delete(item.key);
          lookup.completed++;
        }
        if (!render) render = requestAnimationFrame(() => {
          render = 0;
          if (job === lookup) { report(); draw(); }
        });
      }
      await quotes.checkMany(batch, signal, receive).catch(() => batch.forEach((_, index) => receive(index)));
      if (render) cancelAnimationFrame(render);
      if (job !== lookup) return;
      report();
      draw();
    }
    if (job !== lookup) return;
    const restoreFocus = document.activeElement === cancel;
    job = undefined;
    if (kind !== "refresh") {
      showProgress(`Checked ${lookup.completed} of ${lookup.total} ${lookup.total === 1 ? "printing" : "printings"}.`
        + (lookup.unavailable ? ` Some stores couldn’t be checked for ${lookup.unavailable} ${lookup.unavailable === 1 ? "printing" : "printings"}.` : ""));
    }
    draw();
    if (restoreFocus) (kind === "all" ? checkAll : checkPage).focus({ preventScroll: true });
  }

  async function load(keepRows = false) {
    const ticket = ++version;
    const current = () => isActive() && version === ticket;
    if (!keepRows) cancelChecks();
    needsReload = false;
    loading = true;
    failedToLoad = false;
    setErrors = 0;
    values = new Map();
    marketPending = new Set();
    scope.disabled = true;
    if (!keepRows) {
      cart.reset();
      entries = visible = [];
      binderTargets.clear();
      checkPage.disabled = checkAll.disabled = true;
      empty.hidden = true;
      list.replaceChildren();
      node("pages").hidden = true;
      status.textContent = "Loading cards from your set binders…";
    }
    try {
      const [state] = await Promise.all([options.binders(), quotes.hydrate()]);
      if (!current()) return;
      hasBinders = state.binders.length > 0;
      setFilterOptions(scope, "All binders", state.binders.map(binder => new Option(binder.name, binder.id)), "Unavailable binder");
      const selected = state.binders.filter(binder => !scope.value || binder.id === scope.value);
      const catalog = options.collection();
      sets = new Map(catalog.sets.map(set => [set.id, set]));
      const setIds = [...new Set(selected.flatMap(binder => binderSetIds(binder)))];
      const results = await Promise.allSettled(setIds.map(async id => [id, await catalog.cards(id)] as const));
      if (!current()) return;
      const loaded = new Map(results.flatMap(result => result.status === "fulfilled" ? [result.value] : []));
      setErrors = results.length - loaded.size;
      cards = new Map([...loaded].map(([id, data]) => [id, new Map(data.map(card => [card.number, card.variants]))]));
      entries = groupBuyingEntries(selected.flatMap(binder => {
        const set = sets.get(binder.setId), data = loaded.get(binder.setId);
        return set && data ? buyingSlots(binder, set, binderCards(binder, id => loaded.get(id) ?? []), sets) : [];
      }));
      binderTargets = checkableTargets(entries.filter(entry => entry.slots.some(slot => slot.status === "missing"))
        .flatMap(entry => targetsFor(entry.target, choicesFor(entry))));
      fillFinishes();
      const ids = [...new Set(entries.map(entry => entry.target.setId))];
      marketPending = new Set(ids);
      let index = 0;
      async function pullMarket() {
        while (index < ids.length && current()) {
          const setId = ids[index++];
          try {
            const market = await marketPrices(setId);
            if (!current()) return;
            for (const price of market.prices) values.set(JSON.stringify([setId, price.number, price.variant]), price);
          } catch {
            if (!current()) return;
          } finally {
            if (current()) { marketPending.delete(setId); draw(); }
          }
        }
      }
      for (let worker = 0; worker < Math.min(4, ids.length); worker++) void pullMarket();
    } catch {
      if (current()) {
        failedToLoad = true;
        entries = visible = [];
        binderTargets.clear();
        cancelChecks();
      }
    } finally {
      if (current()) { loading = false; scope.disabled = false; draw(); }
    }
  }

  function resetFilters() {
    for (const field of [scope, ...filters]) field.value = filterDefault(field);
    node<HTMLDetailsElement>("offer-filters").open = false;
    page = 0;
  }

  function activate() {
    if (catalogState !== "ready") {
      status.textContent = catalogState === "error" ? "The set catalog couldn’t load. Reload to try again." : "Loading your set binders…";
      return;
    }
    if (!visited) {
      visited = true;
      void load();
    } else if (needsReload || marketPending.size || failedToLoad) {
      void load();
    } else {
      refreshVisible();
    }
  }

  function deactivate() {
    needsReload ||= loading;
    loading = false;
    version++;
    cancelChecks();
    clearInspection();
    options.closeDetail();
  }
  function clearInspection() {
    inspectedRow = undefined;
    restoreCatalogFocus = undefined;
    list.querySelector('[data-buy-card][aria-expanded="true"]')?.setAttribute("aria-expanded", "false");
  }
  function changeVisibleRows() {
    if (job?.kind === "refresh") cancelChecks();
    draw();
  }

  for (const field of filters) {
    field.addEventListener(field instanceof HTMLInputElement ? "input" : "change", () => { page = 0; changeVisibleRows(); });
  }
  scope.addEventListener("change", () => {
    if (catalogState !== "ready") return;
    if (!restoreCatalogFocus) {
      clearInspection();
      options.closeDetail();
    }
    page = 0;
    void load();
  });
  checkPage.addEventListener("click", () => void check(checkableTargets(visible.map(row => row.target))));
  checkAll.addEventListener("click", () => void check(binderTargets, "all"));
  cancel.addEventListener("click", () => {
    if (!job || job.kind === "refresh") return;
    const { kind, completed, total } = job;
    refreshPaused = true;
    cancelChecks();
    showProgress(`Stopped after ${completed} of ${total} ${total === 1 ? "printing" : "printings"}.`);
    draw();
    (kind === "all" ? checkAll : checkPage).focus({ preventScroll: true });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && job?.kind === "refresh") cancelChecks();
    refreshVisible();
  });
  clear.addEventListener("click", () => {
    const changeScope = !!scope.value;
    resetFilters();
    if (changeScope) void load();
    else changeVisibleRows();
    search.focus();
  });
  function turnPage(offset: number) {
    page += offset;
    changeVisibleRows();
    list.querySelector<HTMLElement>("[data-buy-card]")?.focus();
  }
  next.addEventListener("click", () => turnPage(1));
  prev.addEventListener("click", () => turnPage(-1));
  async function saveStatus(control: HTMLSelectElement, key: string) {
    const pending = statusEdits.get(key);
    if (pending) { control.value = pending.value; return; }
    const rowId = control.closest<HTMLElement>("[data-buy-row]")?.dataset.buyRow;
    const slot = visible.find(row => row.id === rowId)?.entry.slots.find(item => slotId(item) === key);
    if (!slot) return;
    const value = control.value as CardStatus;
    const edit = { value };
    statusEdits.set(key, edit);
    editStatus.textContent = "";
    let message: string;
    try {
      await options.setStatus(slot, value);
      message = `${slot.target.name} marked ${cardStatusLabel[value].toLowerCase()} in ${slot.binderName}.`;
    } catch (error) {
      message = error instanceof Error ? error.message : "Couldn’t save the card status. Try again.";
    }
    if (statusEdits.get(key) !== edit) return;
    statusEdits.delete(key);
    editStatus.textContent = message;
    draw();
  }

  list.addEventListener("change", event => {
    const control = (event.target as Element).closest<HTMLSelectElement>("[data-buy-finish], [data-buy-status]");
    if (control?.dataset.buyStatus) { void saveStatus(control, control.dataset.buyStatus); return; }
    if (!control?.dataset.buyFinish) return;
    if (control.value) picks.set(control.dataset.buyFinish, control.value);
    else picks.delete(control.dataset.buyFinish);
    changeVisibleRows();
  });
  list.addEventListener("click", event => {
    const control = (event.target as Element).closest<HTMLButtonElement>("[data-buy-check], [data-buy-card]");
    const row = control && visible.find(item => item.id === (control.dataset.buyCheck ?? control.dataset.buyCard));
    if (!row || !control) return;
    if (control.hasAttribute("data-buy-check")) { void check(checkableTargets([row.target])); return; }
    clearInspection();
    inspectedRow = row.id;
    control.setAttribute("aria-expanded", "true");
    if (detail.nextElementSibling !== list) list.before(detail);
    options.inspect(row.target);
  });

  return {
    async readOffers(target: PricingTarget, expanded = false) {
      const stores = expanded ? buyingStores : options.enabledStores();
      if (!stores?.length) return;
      const data = await quotes.read(target);
      return data && offersForStores(data, stores);
    },
    checkOffers(target: PricingTarget, lookup: { force?: boolean; signal?: AbortSignal; stores?: readonly BuyingStore[]; expanded?: boolean } = {}) {
      const enabled = lookup.expanded ? buyingStores : options.enabledStores() ?? [];
      return quotes.check(target, { ...lookup, stores: lookup.stores?.filter(store => enabled.includes(store)) ?? enabled });
    },
    orderStoreFilter,
    retailersChanged(mode?: RetailerMode) {
      cancelChecks();
      const enabled = options.enabledStores();
      node("store-status-text").textContent = !enabled ? "Retailer choices are loading or unavailable."
        : !enabled.length ? "Retailer checks are off."
        : mode === "recommended" ? `${enabled.length} recommended stores`
        : mode === "all" ? `All ${enabled.length} stores`
        : `${enabled.length} selected ${enabled.length === 1 ? "store" : "stores"}`;
      orderStoreFilter(distances);
      draw();
    },
    inspectCatalog(target: PricingTarget, restoreFocus: () => void) {
      clearInspection();
      restoreCatalogFocus = restoreFocus;
      if (detail.nextElementSibling !== missing) missing.before(detail);
      options.inspect(target);
    },
    enter() {
      refreshPaused = false;
      activate();
    },
    leave: deactivate,
    catalogReady() {
      catalogState = "ready";
      if (isActive()) activate();
    },
    catalogUnavailable() {
      catalogState = "error";
      if (isActive()) activate();
    },
    detailClosed() {
      const id = inspectedRow;
      const restoreFocus = restoreCatalogFocus;
      clearInspection();
      if (!isActive()) return;
      if (restoreFocus) { restoreFocus(); return; }
      const row = id ? list.querySelector<HTMLElement>(`[data-buy-card="${CSS.escape(id)}"]`) : null;
      (row ?? document.getElementById("binder-view-title"))?.focus();
    },
    bindersChanged() {
      needsReload = true;
      if (isActive() && catalogState === "ready" && visited) void load(true);
    },
    scopeChanged() {
      deactivate();
      page = 0;
      entries = visible = [];
      binderTargets.clear();
      sets.clear();
      cards.clear();
      picks.clear();
      statusEdits.clear();
      editStatus.textContent = "";
      expandedStores.clear();
      cart.reset();
      quotes.reset();
      values.clear();
      marketPending.clear();
      setFilterOptions(scope, "All binders", [], "Unavailable binder");
      list.replaceChildren();
      empty.hidden = true;
      binderFilters.hidden = binderActions.hidden = true;
      node("pages").hidden = true;
      checkPage.disabled = checkAll.disabled = true;
      clear.hidden = true;
      status.textContent = "Loading your set binders…";
      needsReload = true;
    },
  };
}
