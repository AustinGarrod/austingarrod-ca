import { buyingStores, isShopifyStore, offersForStores, printingKey, type BuyingStore } from "./buying-offers";
import { batchRetailOffers, freshOfferCheck, freshOffers, offerLifetime, pricingRequest, type PricingTarget, type RetailOffer,
  type RetailOffers } from "./pricing";

interface StoreCheck {
  store: BuyingStore;
  checkedAt: string;
  expiresAt: number;
  incomplete?: boolean;
  offers: RetailOffer[];
}
interface SavedCheck extends StoreCheck { scope: string; key: string }
interface SavedInterest { scope: string; key: string; expiresAt: number }
interface RefreshInterest { due: number; until: number }
interface Snapshot {
  checks: Map<BuyingStore, StoreCheck>;
  failures: Map<BuyingStore, number>;
}
interface LookupOptions { force?: boolean; signal?: AbortSignal; stores?: readonly BuyingStore[] }
interface OfferLookup { target: PricingTarget; stores?: readonly BuyingStore[] }
interface LookupPlan {
  target: PricingTarget;
  key: string;
  missing: BuyingStore[];
  ready: BuyingStore[];
  requestKey: string;
}

const emptyOffers = (): RetailOffers => ({ offers: [], unavailableStores: [] });
const storeName = "checks";
const interestStore = "checkedPrintings";
const interestLifetime = 60 * 60_000;
// HostPapa currently buffers NDJSON. Enable only after HTTPS readback delivers results incrementally.
const progressiveBatches = import.meta.env.PUBLIC_BINDER_OFFER_STREAMING === "true";

function storeChecks(results: RetailOffers, now: number): StoreCheck[] {
  const offers = freshOffers(results.offers, now, results.expiresAt);
  return buyingStores.flatMap(store => {
    const storeOffers = offers.filter(offer => offer.store === store);
    const checkedAt = results.checkedStores?.[store] ?? storeOffers[0]?.checkedAt;
    if (!checkedAt || !freshOfferCheck(checkedAt, now)) return [];
    const validUntil = results.expiresAt?.[store];
    const expiresAt = Math.min(Date.parse(checkedAt) + offerLifetime,
      validUntil ? Date.parse(validUntil) : Infinity,
      ...storeOffers.map(offer => Date.parse(offer.checkedAt) + offerLifetime));
    return expiresAt > now ? [{ store, checkedAt, expiresAt, offers: storeOffers,
      ...(results.incompleteStores?.includes(store) ? { incomplete: true } : {}) }] : [];
  });
}

function acceptCheck(current: StoreCheck | undefined, incoming: StoreCheck, now: number) {
  if (incoming.expiresAt <= now) return false;
  if (!current || current.expiresAt <= now) return true;
  return Date.parse(incoming.checkedAt) > Date.parse(current.checkedAt);
}

function createStorage() {
  let opening: Promise<IDBDatabase> | undefined;
  function open() {
    opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("austingarrod.utilities.pokemon-binder.offers", 3);
      request.onupgradeneeded = event => {
        if (event.oldVersion < 1) {
          const store = request.result.createObjectStore(storeName, { keyPath: ["scope", "key", "store"] });
          store.createIndex("scope", "scope");
          store.createIndex("expiresAt", "expiresAt");
        } else {
          request.transaction!.objectStore(storeName).clear();
        }
        if (event.oldVersion < 2) {
          const interests = request.result.createObjectStore(interestStore, { keyPath: ["scope", "key"] });
          interests.createIndex("scope", "scope");
          interests.createIndex("expiresAt", "expiresAt");
        }
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => { request.result.close(); opening = undefined; };
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("The offer cache is unavailable."));
    });
    return opening;
  }
  function transaction<T>(database: IDBDatabase, use: (tx: IDBTransaction, result: (value: T) => void) => void) {
    return new Promise<T>((resolve, reject) => {
      const tx = database.transaction([storeName, interestStore], "readwrite");
      let value: T;
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
      use(tx, next => { value = next; });
    });
  }
  function deleteExpired(store: IDBObjectStore, now: number) {
    const request = store.index("expiresAt").openKeyCursor(IDBKeyRange.upperBound(now));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      store.delete(cursor.primaryKey);
      cursor.continue();
    };
  }
  return {
    async read(scope: string, now: number) {
      return transaction<{ checks: SavedCheck[]; interests: SavedInterest[] }>(await open(), (tx, result) => {
        const checks = tx.objectStore(storeName), interests = tx.objectStore(interestStore);
        const savedChecks = checks.index("scope").getAll(scope);
        const savedInterests = interests.index("scope").getAll(scope);
        savedInterests.onsuccess = () => result({ checks: savedChecks.result, interests: savedInterests.result });
        deleteExpired(checks, now);
        deleteExpired(interests, now);
      });
    },
    async write(scope: string, key: string, checks: StoreCheck[], until: number) {
      await transaction<void>(await open(), tx => {
        const store = tx.objectStore(storeName), interests = tx.objectStore(interestStore);
        for (const check of checks) {
          const request = store.get([scope, key, check.store]);
          request.onsuccess = () => {
            if (acceptCheck(request.result, check, Date.now())) store.put({ ...check, scope, key } satisfies SavedCheck);
          };
        }
        const existing = interests.get([scope, key]);
        existing.onsuccess = () => {
          if ((existing.result?.expiresAt ?? 0) < until) interests.put({ scope, key, expiresAt: until } satisfies SavedInterest);
        };
      });
    },
    async prune(now: number) {
      await transaction<void>(await open(), tx => {
        deleteExpired(tx.objectStore(storeName), now);
        deleteExpired(tx.objectStore(interestStore), now);
      });
    },
  };
}

export function createBuyOfferCache(scope: () => string, changed: () => void) {
  const storage = createStorage();
  const snapshots = new Map<string, Snapshot>();
  const deadlines = new Set<number>();
  const refreshes = new Map<string, RefreshInterest>();
  const pending = new Map<string, { controller: AbortController; signal: AbortSignal; result: Promise<void> }>();
  const storeRetryAt = new Map<BuyingStore, number>();
  let hydration: Promise<void> | undefined;
  let generation = 0, retryAt = 0;
  let streaming = progressiveBatches && typeof ReadableStream !== "undefined";
  const batchSize = () => streaming ? 10 : 3;

  function snapshot(key: string) {
    let value = snapshots.get(key);
    if (!value) {
      value = { checks: new Map(), failures: new Map() };
      snapshots.set(key, value);
    }
    return value;
  }

  function refreshAt(key: string, now: number, stores: readonly BuyingStore[]) {
    const interest = refreshes.get(key);
    if (!interest || interest.until <= now) return Infinity;
    const checks = snapshots.get(key)?.checks;
    const earliest = Math.min(...stores.map(store => Math.max(checks?.get(store)?.expiresAt ?? 0,
      storeRetryAt.get(store) ?? 0, isShopifyStore(store) ? retryAt : 0)));
    return Math.max(interest.due, earliest);
  }

  function nextExpiry(key: string, now: number) {
    return Math.min(...[...snapshot(key).checks.values()].map(check => check.expiresAt).filter(at => at > now));
  }

  function hydrate() {
    const ticket = generation, owner = scope();
    hydration ??= storage.read(owner, Date.now()).then(({ checks, interests }) => {
      if (ticket !== generation || owner !== scope()) return;
      const now = Date.now();
      for (const { key, expiresAt } of interests) {
        if (expiresAt > now) refreshes.set(key, { due: now, until: expiresAt });
      }
      for (const { scope: _scope, key, ...check } of checks) {
        const { checks: saved } = snapshot(key);
        if (acceptCheck(saved.get(check.store), check, now)) {
          saved.set(check.store, check);
          deadlines.add(check.expiresAt);
          const until = Math.max(refreshes.get(key)?.until ?? 0, Date.parse(check.checkedAt) + interestLifetime);
          refreshes.set(key, { due: nextExpiry(key, now), until });
        }
      }
    }).catch(() => {});
    return hydration;
  }

  function peek(key: string, now: number): RetailOffers | undefined {
    const snapshot = snapshots.get(key);
    if (!snapshot) return;
    const checks = [...snapshot.checks.values()].filter(check => check.expiresAt > now);
    const unavailableStores = [...snapshot.failures].filter(([store, expiresAt]) =>
      expiresAt > now && !checks.some(check => check.store === store)).map(([store]) => store);
    if (!checks.length && !unavailableStores.length) return;
    return {
      offers: checks.flatMap(check => check.offers),
      incompleteStores: checks.filter(check => check.incomplete).map(check => check.store),
      checkedStores: Object.fromEntries(checks.map(check => [check.store, check.checkedAt])),
      expiresAt: Object.fromEntries(checks.map(check => [check.store, new Date(check.expiresAt).toISOString()])),
      unavailableStores,
    };
  }

  async function record(target: PricingTarget, results: RetailOffers) {
    const key = printingKey(target), now = Date.now();
    const accepted: StoreCheck[] = [], state = snapshot(key);
    const observations = storeChecks(results, now);
    for (const check of observations) {
      state.failures.delete(check.store);
      if (!acceptCheck(state.checks.get(check.store), check, now)) continue;
      state.checks.set(check.store, check);
      deadlines.add(check.expiresAt);
      accepted.push(check);
    }
    for (const store of buyingStores) {
      if (results.unavailableStores.includes(store) && (state.checks.get(store)?.expiresAt ?? 0) <= now) {
        state.failures.set(store, now + offerLifetime);
      }
    }
    const until = Math.max(refreshes.get(key)?.until ?? 0,
      ...observations.map(check => Date.parse(check.checkedAt) + interestLifetime));
    if (until > now) {
      const expiry = nextExpiry(key, now);
      const retryDelay = Math.min(results.retryAfter ?? Infinity, ...Object.values(results.storeRetryAfter ?? {}));
      const due = Number.isFinite(retryDelay) ? Math.min(expiry, now + retryDelay * 1000)
        : Number.isFinite(expiry) ? expiry : now + offerLifetime;
      refreshes.set(key, { due, until });
      if (observations.length) await storage.write(scope(), key, accepted, until).catch(() => {});
    }
  }

  async function read(target: PricingTarget) {
    const ticket = generation;
    await hydrate();
    if (ticket === generation) return peek(printingKey(target), Date.now());
  }

  function shopifyWait(stores: readonly BuyingStore[], now: number) {
    return retryAt > now && stores.some(isShopifyStore) ? Math.ceil((retryAt - now) / 1_000) : undefined;
  }

  function retailerWait(stores: readonly BuyingStore[], now: number) {
    const delays: Record<string, number> = {};
    for (const store of stores) {
      const delay = Math.ceil(((storeRetryAt.get(store) ?? 0) - now) / 1000);
      if (delay > 0) delays[store] = delay;
    }
    return Object.keys(delays).length ? delays : undefined;
  }

  function validateLookup(ticket: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (ticket !== generation) throw new DOMException("The binder account changed.", "AbortError");
  }

  async function fetchOffers(plans: LookupPlan[], signal: AbortSignal, deliver: (index: number, result: RetailOffers) => Promise<void>) {
    const query = ({ target }: LookupPlan) => ({ set: target.setId, number: target.number, variant: target.variant });
    if (plans.length === 1) {
      const plan = plans[0];
      const params: Record<string, string> = query(plan);
      if (plan.ready.length !== buyingStores.length) params.stores = plan.ready.join(",");
      await deliver(0, await pricingRequest<RetailOffers>("offers", params, AbortSignal.any([signal, AbortSignal.timeout(20_000)])));
      return;
    }
    const format = await batchRetailOffers(plans.map(plan => ({
      ...query(plan), ...(plan.ready.length !== buyingStores.length ? { stores: plan.ready } : {}),
    })), AbortSignal.any([signal, AbortSignal.timeout(65_000)]), streaming, deliver);
    if (format === "json") streaming = false;
  }

  function saveRetryTime(data: RetailOffers, stores: readonly BuyingStore[], received: number) {
    const delay = data.retryAfter;
    const retryAfter = typeof delay === "number" && Number.isSafeInteger(delay) && delay > 0 ? Math.min(delay, 60) : undefined;
    if (retryAfter && stores.some(isShopifyStore)) retryAt = Math.max(retryAt, received + retryAfter * 1_000);
    for (const store of stores) {
      const seconds = data.storeRetryAfter?.[store];
      if (typeof seconds !== "number" || seconds <= 0 || !Number.isSafeInteger(seconds)) continue;
      const resume = received + seconds * 1_000;
      if (Number.isSafeInteger(resume)) storeRetryAt.set(store, Math.max(storeRetryAt.get(store) ?? 0, resume));
    }
  }

  async function checkMany(lookups: readonly OfferLookup[], signal?: AbortSignal,
    onResult?: (index: number, result: RetailOffers) => void): Promise<RetailOffers[]> {
    const ticket = generation;
    await hydrate();
    validateLookup(ticket, signal);

    const now = Date.now();
    const plans: LookupPlan[] = lookups.map(({ target, stores = buyingStores }) => {
      const key = printingKey(target);
      const cached = peek(key, now);
      const missing = buyingStores.filter(store => stores.includes(store) && !cached?.checkedStores?.[store]);
      const waiting = retailerWait(missing, now);
      const ready = missing.filter(store => !waiting?.[store] && (retryAt <= now || !isShopifyStore(store)));
      return { target, key, missing, ready, requestKey: JSON.stringify([key, ready]) };
    });
    const requests = new Map<string, Promise<void>>();
    const outgoing = new Map<string, LookupPlan>();
    let completion: Promise<void> | undefined;
    for (const plan of plans) {
      if (!plan.ready.length) continue;
      const existing = pending.get(plan.requestKey);
      if (existing && !existing.signal.aborted) requests.set(plan.requestKey, existing.result);
      else outgoing.set(plan.requestKey, plan);
    }
    if (outgoing.size) {
      const controller = new AbortController();
      const network = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
      const sent = [...outgoing.values()];
      const arrivals = sent.map(() => Promise.withResolvers<void>());
      const delivered = new Set<number>();
      async function deliver(index: number, data: RetailOffers) {
        validateLookup(ticket, network);
        const plan = sent[index], received = Date.now();
        saveRetryTime(data, plan.ready, received);
        const missing = plan.missing.filter(store => !data.checkedStores?.[store]);
        await record(plan.target, { ...data, retryAfter: shopifyWait(missing, received), storeRetryAfter: retailerWait(missing, received) });
        validateLookup(ticket, network);
        delivered.add(index);
        arrivals[index].resolve();
      }
      completion = fetchOffers(sent, network, deliver).catch(async () => {
        for (const [index, plan] of sent.entries()) {
          if (delivered.has(index)) continue;
          try { await deliver(index, { offers: [], unavailableStores: plan.ready }); }
          catch (error) { arrivals[index].reject(error); }
        }
      }).finally(() => {
        for (const plan of sent) {
          if (pending.get(plan.requestKey)?.controller === controller) pending.delete(plan.requestKey);
        }
        changed();
      });
      sent.forEach((plan, index) => {
        const result = arrivals[index].promise;
        pending.set(plan.requestKey, { controller, signal: network, result });
        requests.set(plan.requestKey, result);
      });
    }
    const results = await Promise.all(plans.map(async (plan, index) => {
      await requests.get(plan.requestKey);
      validateLookup(ticket, signal);
      const finished = Date.now();
      const snapshot = peek(plan.key, finished) ?? emptyOffers();
      const missing = plan.missing.filter(store => !snapshot.checkedStores?.[store]);
      const retryAfter = shopifyWait(missing, finished);
      const result = offersForStores({ ...snapshot, retryAfter, storeRetryAfter: retailerWait(missing, finished) },
        lookups[index].stores ?? buyingStores);
      onResult?.(index, result);
      return result;
    }));
    await completion;
    return results;
  }

  async function check(target: PricingTarget, { force = false, signal, stores = buyingStores }: LookupOptions = {}): Promise<RetailOffers> {
    // Opening a comparison can render the current partial result. An explicit check fills its missing retailers.
    const ticket = generation;
    const previous = await read(target);
    validateLookup(ticket, signal);
    if (!force && previous && stores.some(store => previous.checkedStores?.[store])) return offersForStores(previous, stores);
    const [result] = await checkMany([{ target, stores }], signal);
    return result;
  }

  function expire(now: number) {
    let next = Infinity, expired = false;
    for (const at of deadlines) {
      if (at > now) next = Math.min(next, at);
      else { deadlines.delete(at); expired = true; }
    }
    for (const [key, { checks, failures }] of snapshots) {
      for (const [store, check] of checks) {
        if (check.expiresAt <= now) checks.delete(store);
      }
      for (const [store, expiresAt] of failures) {
        if (expiresAt > now) next = Math.min(next, expiresAt);
        else failures.delete(store);
      }
      if (!checks.size && !failures.size) snapshots.delete(key);
    }
    for (const [key, interest] of refreshes) {
      if (interest.until > now) next = Math.min(next, interest.until);
      else { refreshes.delete(key); expired = true; }
    }
    if (expired) void storage.prune(now).catch(() => {});
    return next;
  }

  function reset() {
    generation++;
    hydration = undefined;
    for (const { controller } of pending.values()) controller.abort();
    pending.clear();
    snapshots.clear();
    refreshes.clear();
  }

  return { hydrate, peek, read, check, checkMany, batchSize, expire, refreshAt, reset };
}
