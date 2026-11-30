import { setSlots, type SetBinder, type SetCard, type SetSummary } from "./master";
import { normalizeSearch, type CardStatus } from "./model";
import { numberKey } from "./transfer-identity";
import { binderSetIds } from "./binder-catalog";

export interface PricingTarget {
  setId: string;
  setName: string;
  number: string;
  name: string;
  variant: string;
  finish: string;
  image?: string | null;
}
export interface MarketPrice { number: string; variant: string; cents: number; observedAt: string }
export interface MarketSet { asOf: string | null; prices: MarketPrice[] }
export interface PricePoint { date: string; cents: number }
export interface PriceHistory { asOf: string | null; points: PricePoint[] }
export interface RetailOffer {
  store: string;
  priceCents: number;
  currency: "CAD";
  condition: string;
  conditionRank: number;
  checkedAt: string;
  url: string;
}
export interface RetailOffers {
  offers: RetailOffer[];
  unavailableStores: string[];
  incompleteStores?: string[];
  checkedStores?: Record<string, string>;
  expiresAt?: Record<string, string>;
  retryAfter?: number;
  storeRetryAfter?: Record<string, number>;
}
export interface BinderValue { cents: number; priced: number; collected: number; asOf: string | null }

const formatter = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD", currencyDisplay: "symbol" });
export const cad = (cents: number) => formatter.format(cents / 100);
export const calendarDate = (date: string) => new Intl.DateTimeFormat("en-CA", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
}).format(new Date(date));
export const offerLifetime = 10 * 60_000;

export function valueBinder(binder: SetBinder, market?: MarketSet, markets?: ReadonlyMap<string, MarketSet | undefined>): BinderValue {
  const ids = binderSetIds(binder);
  const related = ids.slice(1);
  const marks = binder.owned.filter(key => !key.slice(0, key.indexOf(":")).includes("/") || related.some(id => key.startsWith(id + "/")));
  const exact = new Set(marks.filter(key => !key.startsWith("extra:") && !key.endsWith(":*")));
  const identifiedNumbers = new Set([...exact].map(key => key.slice(0, key.indexOf(":"))));
  const collected = marks.filter(key => !key.endsWith(":*") || !identifiedNumbers.has(key.slice(0, -2))).length;
  let cents = 0, priced = 0;
  let asOf = market?.asOf ?? null;
  for (const id of ids) {
    const source = id === binder.setId ? market : markets?.get(id);
    const prefix = id === binder.setId ? "" : id + "/";
    for (const row of source?.prices ?? []) {
      if (!exact.delete(prefix + row.number + ":" + row.variant)) continue;
      cents += row.cents;
      priced++;
    }
    if (source?.asOf && (!asOf || source.asOf < asOf)) asOf = source.asOf;
  }
  return { cents, priced, collected, asOf };
}

export function sumBinderValues(values: readonly BinderValue[]): BinderValue {
  return values.reduce((total, value) => ({
    cents: total.cents + value.cents,
    priced: total.priced + value.priced,
    collected: total.collected + value.collected,
    asOf: !value.asOf || (total.asOf && total.asOf < value.asOf) ? total.asOf : value.asOf,
  }), { cents: 0, priced: 0, collected: 0, asOf: null } as BinderValue);
}

export interface BuyingSlot {
  binderId: string;
  binderName: string;
  key: string;
  status: CardStatus;
  target: PricingTarget;
}

export interface BuyingEntry { target: PricingTarget; slots: BuyingSlot[] }
export function buyingSlots(binder: SetBinder, set: SetSummary, cards: SetCard[], sets?: ReadonlyMap<string, SetSummary>): BuyingSlot[] {
  return setSlots(binder, cards).flatMap(slot => {
    if (!slot.required || slot.key.startsWith("extra:")) return [];
    const source = slot.sourceSetId ? sets?.get(slot.sourceSetId) : set;
    if (!source) return [];
    const target = { setId: source.id, setName: source.name, number: slot.number, name: slot.name,
      variant: slot.key.slice(slot.key.indexOf(":") + 1), finish: slot.finish };
    return [{ binderId: binder.id, binderName: binder.name, key: slot.key, status: slot.status, target }];
  });
}

export function groupBuyingEntries(slots: readonly BuyingSlot[]): BuyingEntry[] {
  const rows = new Map<string, BuyingEntry>();
  for (const slot of slots) {
    const { target } = slot;
    const id = JSON.stringify([target.setId, target.number, target.variant]);
    const row = rows.get(id);
    if (row) row.slots.push(slot);
    else rows.set(id, { target, slots: [slot] });
  }
  return [...rows.values()];
}

export function matchesBuyingEntry({ target }: { target: Pick<PricingTarget, "setName" | "setId" | "number" | "name" | "finish"> }, query: string) {
  const words = query.trim().replace(/\s*\/\s*/g, "/").split(/\s+/);
  const fields = [target.setName, target.setId, target.number, target.name, target.finish].map(normalizeSearch);
  return words.every(word => {
    const collector = word.match(/^#?([a-z]*\d+[a-z]*)(?:\/[a-z]*\d+[a-z]*)?$/i);
    if (collector && numberKey(collector[1]) === numberKey(target.number)) return true;
    const normalized = normalizeSearch(word);
    return fields.some(field => field.includes(normalized));
  });
}

export function freshOfferCheck(checkedAt: string, now: number) {
  const age = now - Date.parse(checkedAt);
  return age >= -60_000 && age < offerLifetime;
}

export function freshOffers(offers: readonly RetailOffer[], now: number, expiresAt?: Record<string, string>) {
  return offers.filter(offer => freshOfferCheck(offer.checkedAt, now)
    && (!expiresAt?.[offer.store] || Date.parse(expiresAt[offer.store]) > now))
    .sort((a, b) => a.conditionRank - b.conditionRank || a.priceCents - b.priceCents || a.store.localeCompare(b.store));
}

const api = "/utilities/pokemon-binder/api/";

async function requestPrices<T>(path: string, signal?: AbortSignal, body?: string): Promise<T> {
  const response = await fetch(api + path, {
    credentials: "omit", signal, headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { method: "POST", body } : {}),
  });
  if (!response.ok) throw new Error("Pricing is temporarily unavailable.");
  return await response.json() as T;
}

export function pricingRequest<T>(endpoint: "market" | "offers", query: Record<string, string>, signal?: AbortSignal) {
  const params = new URLSearchParams(query);
  if (endpoint === "market") params.set("source", "tcgplayer");
  return requestPrices<T>(endpoint + ".php?" + params, signal);
}

export async function batchRetailOffers(targets: readonly { set: string; number: string; variant: string; stores?: readonly string[] }[],
  signal: AbortSignal, stream: boolean, deliver: (index: number, result: RetailOffers) => Promise<void>): Promise<"json" | "stream"> {
  const response = await fetch(api + "offers.php", {
    method: "POST", credentials: "omit", signal, body: JSON.stringify({ targets }),
    headers: { Accept: stream ? "application/x-ndjson, application/json" : "application/json", "Content-Type": "application/json" },
  });
  if (!response.ok) throw new Error("Pricing is temporarily unavailable.");
  if (!response.headers.get("Content-Type")?.startsWith("application/x-ndjson")) {
    const { results } = await response.json() as { results: RetailOffers[] };
    if (!Array.isArray(results) || results.length !== targets.length) throw new Error("Pricing returned an incomplete batch.");
    for (const [index, result] of results.entries()) await deliver(index, result);
    return "json";
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error("Pricing returned an unreadable stream.");
  const decoder = new TextDecoder(), received = new Set<number>();
  let remainder = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Pricing stream ended before completion.");
      remainder += decoder.decode(value, { stream: true });
      const lines = remainder.split("\n");
      remainder = lines.pop()!;
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type === "done" && received.size === targets.length) return "stream";
        if (event.type !== "result" || !Number.isInteger(event.index) || event.index < 0 || event.index >= targets.length
          || received.has(event.index) || !Array.isArray(event.result?.offers) || !Array.isArray(event.result?.unavailableStores)) {
          throw new Error("Pricing returned an invalid stream event.");
        }
        received.add(event.index);
        await deliver(event.index, event.result);
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

const requests = new Map<string, { deadline: number; prices: Promise<MarketSet> }>();
export function marketPrices(setId: string) {
  const now = Date.now(), cached = requests.get(setId);
  if (cached && cached.deadline > now) return cached.prices;
  const prices = pricingRequest<MarketSet>("market", { set: setId }, AbortSignal.timeout(10_000));
  const request = { prices, deadline: now + 600_000 };
  void prices.catch(() => { request.deadline = Date.now() + 10_000; });
  requests.set(setId, request);
  return prices;
}
