import { combinedCsv, nationalCsv, setListCsv, type BinderList } from "../lib/list-export";
import { printLists } from "./print-list";
import { binderPages, blankPocket, cardPocket, filterControl, showDetailsSheet, statusControl } from "./binder-pages";
import { binderChecklist } from "./binder-checklist";
import { createMasterUI } from "./master-ui";
import { validateMaster } from "../lib/master";
import { cardStatus, defaultState, exportBackup, hasNationalData, nationalEnabled, nationalRows, importBackup, locationFor, pageCount, pageSlots, record, searchSpecies, sameState, type BinderState, type CardStatus, type Species } from "../lib/model";
import { type BinderSnapshot } from "../lib/sync";
import { combineMigrationSources, createUnifiedBinderController, type BinderAccountState, type MigrationPreview } from "../lib/accounts";
import { accountHref, binderSettingsPath, peekSession, signOut } from "../../../../packages/accounts/client";
import { mountAccountReminder } from "../../../../packages/accounts/reminder";
import { createRetailerPreferences, enabledRetailers, retailerMode, type RetailerMode } from "../lib/retailer-preferences";
import type { BuyingStore } from "../lib/buying-offers";
import { retailerSettingsForm } from "./retailer-settings";
import { createRetailerDistanceSort } from "./retailer-distance";
import { filterChecklist, setLabel, type ChecklistSort } from "../lib/checklist";
import { createCardScanner, type CardScanner, type SetScan } from "./scanner";
import { reportFailure } from "../../../reporting/browser";
import { initializeUtilityUpdate } from "../../utility-update";
import { createTransfers } from "./transfers";
import { createPricingUI } from "./pricing-ui";
import { createBuyCards } from "./buy-cards";
import { createStockAlerts } from "./stock-alerts";
import { binderViews } from "./binder-views";
import { createBinderSharing } from "./share-binder";
import { createCatalogSearch, type MarkTarget } from "./catalog-search";
import { createPrintingArtwork } from "./printing-artwork";
import { catalogArtwork, type CatalogPrinting } from "../lib/catalog-search";
import { addSetImports, groupSetImport, type TransferMatch } from "../lib/card-transfer";
import type { ProductIdentity } from "../lib/transfer-identity";

interface SetInfo { id: string; name: string; code: string | null; releaseDate: string | null; symbol?: string }
interface Printing { id: string; name: string; number: string; setId: string; rarity: string | null; image: string | null }
interface Catalog { schemaVersion: number; generatedAt: string; species: Species[]; sets: Record<string, SetInfo>; setSpecies: Record<string, number[]> }
type CollectorNumbers = Record<string, Record<number, string[]>>;
const root = "/utilities/pokedex-binder/";
const el = <T extends HTMLElement = HTMLElement>(id: string) => {
  const node = document.getElementById(id);
  if (!node) throw new Error("A binder control is missing. Refresh the page.");
  return node as T;
};
const escape = (value: unknown) => String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
const dex = (id: number) => `#${String(id).padStart(4, "0")}`;
const sprite = (item: Species, size = 64) => `<img src="${root}sprites/${item.id}.png" width="${size}" height="${size}" loading="lazy" alt="" />`;
const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

async function initialize() {
  const navigation = binderViews();
  const response = await fetch(`${root}catalog/index.json`, { cache: "no-cache" });
  if (!response.ok) throw new Error("The Pokémon catalog could not load. Reload to try again; your saved binder is safe.");
  const catalog = await response.json() as Catalog;
  if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.species) || !catalog.species.length) throw new Error("The Pokémon catalog needs updating. Your saved binder is safe.");
  const species = catalog.species;
  for (const count of document.querySelectorAll("[data-species-count]")) count.textContent = species.length.toLocaleString("en-CA");
  const controller = createUnifiedBinderController({ species });
  let account: BinderAccountState = controller.accountState();
  const guest = () => account.mode === "guest" && !account.user && !account.retainedAccount && !peekSession()?.user;
  const reminder = mountAccountReminder(el("binder-account-reminder"), {
    title: "Sync your collection",
    description: "Use a free account to sync your binders across devices.",
    returnTo: "/utilities/pokemon-binder/",
    offered: () => guest() && account.enabled && account.migrationEnabled && !!navigator.locks
      && !el("binders-workspace").hidden,
    fallbackFocus: () => el("binder-view-title"),
  });
  function guestEditSaved() {
    if (guest()) reminder.recordChange();
  }
  async function recordEdit(run: () => Promise<boolean>): Promise<void> {
    const startedAsGuest = guest();
    if (await run() && startedAsGuest) guestEditSaved();
  }
  let migrationPreview: MigrationPreview | null = null;
  let snapshot: BinderSnapshot = { state: defaultState(), status: "loading", error: null, storageWarning: null, connected: false, key: null, layoutConflict: null };
  let currentPage = 1, selected: number | null = null, printingQuery = "";
  const view = { checklist: false };
  let loadedPrintings: Printing[] | null = null, detailLoading = false, detailError = false;
  let renderedSpecies: number | null = null;
  let hasRendered = false;
  let collectorNumbers: CollectorNumbers | null = null;
  let numberStatus: "idle" | "loading" | "error" = "idle";
  let scanner: CardScanner | null = null;
  const printingCache = new Map<number, Printing[]>();
  const printingRequests = new Map<number, Promise<Printing[]>>();
  let printingWarmTimer: number | undefined;
  const search = el<HTMLInputElement>("dex-search");
  const filter = el<HTMLSelectElement>("dex-filter");
  const generation = el<HTMLSelectElement>("dex-generation");
  const checklistSet = el<HTMLInputElement>("checklist-set");
  const checklist = binderChecklist("", filter, render);
  const showFilterCount = filterControl("", [filter, generation]);
  el("checklist-sets").innerHTML = Object.values(catalog.sets).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))
    .map(set => `<option value="${escape(setLabel(set))}"></option>`).join("");
  const details = el("pokemon-details");
  const printingArtwork = createPrintingArtwork(details, el<HTMLDialogElement>("printing-artwork-dialog"));
  const statusLabels = { loading: "Loading your binder…", local: "Saved locally · Sync is optional", syncing: "Syncing your binder…", synced: "Synced · Saved on this device", pending: "Saved locally · Waiting to sync", error: "Saved locally · Sync needs attention", conflict: "Saved locally · Choose a binder layout" };
  let pendingActions = 0;

  async function tracked<T>(run: () => Promise<T>): Promise<T> {
    pendingActions++;
    try { return await run(); }
    finally { pendingActions--; }
  }

  const action = async (run: () => Promise<unknown>, control?: HTMLButtonElement) => {
    if (control) control.disabled = true;
    el("sync-error").textContent = "";
    try { await tracked(run); } catch (error) {
      const message = error instanceof Error ? error.message : "That action could not finish. Your local binder is safe.";
      el("sync-error").textContent = message;
      el("dex-warning").textContent = message;
      el("dex-warning").hidden = false;
    } finally { if (control) control.disabled = false; }
  };
  function download(text: string, name: string, type: string) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const drawPages = binderPages("", page => { currentPage = page; selected = null; render(); });
  function closeNationalDetails() {
    if (selected === null) return false;
    const id = selected;
    selected = null;
    render();
    document.getElementById("open-grid-" + id)?.focus({ preventScroll: true });
    return true;
  }
  const scanDialog = el<HTMLDialogElement>("scan-dialog");
  function closeScanner() { scanner?.close(); }
  function openScanner(target?: SetScan) {
    try {
      scanner ??= createCardScanner({ species, getSnapshot: () => snapshot, markOwned: (id, signal) => tracked(() => recordEdit(() => controller.setOwned(id, true, signal))) });
      scanner.open(target);
    } catch {
      scanDialog.dataset.phase = "load-error";
      el("scan-status").textContent = "The scanner could not open. Reload the binder to try again.";
      if (!scanDialog.open) scanDialog.showModal();
      reportFailure(new Error("Scanner window could not open"), "binder.scanner.open", { binder: target ? "set" : "national" });
    }
  }
  const master = createMasterUI(controller.masters, openScanner, closeScanner, view, renderNationalView, catalog.sets, {
    openPrinting(target) { pricing.openPrinting(target); },
    bindersChanged() { dashboard.bindersChanged(); },
    binderChanged() { sharing.contextChanged(); },
    guestEditSaved,
    confirm: confirmAction,
    deleted() {
      const target = ["set-overview-title", "first-set"].map(id => document.getElementById(id)).find(node => node?.getClientRects().length);
      target?.focus();
    },
  });
  const sharing = createBinderSharing({
    binder() {
      if (!master.inBinder()) return null;
      const key = master.currentId();
      return { key: key || "national", name: el(key ? "master-title" : "national-title").textContent ?? "" };
    },
    account: () => account,
    reconnect: controller.recheckConnection,
    sync: (id, binder) => binder === "national" ? controller.syncedBinderRevision(id) : master.syncedBinderRevision(id, binder),
  });
  let allowedStores: readonly BuyingStore[] | undefined;
  let lookupMode: RetailerMode | undefined;
  let preferencesReady = false;
  const preferences = createRetailerPreferences(settings => {
    updateRetailerForm(settings);
    const next = settings.value ? enabledRetailers(settings.value) : undefined;
    const mode = settings.value && retailerMode(settings.value);
    if (mode === lookupMode && JSON.stringify(next) === JSON.stringify(allowedStores)) return;
    allowedStores = next;
    lookupMode = mode;
    dashboard.retailersChanged(mode);
    pricing.retailersChanged();
  });
  const updateRetailerForm = retailerSettingsForm(preferences.save, preferences.sync);
  function setPreferenceScope() {
    const owner = account.boundAccountId;
    preferences.setScope(owner ?? "guest", !!owner && owner === account.user?.id && !account.offline && !account.retainedAccount);
  }
  const dashboard = createBuyCards({
    collection: master.collection,
    binders: master.backup,
    offerScope: controller.restoreScope,
    enabledStores: () => allowedStores,
    setStatus: (slot, status) => master.setBuyingSlotStatus(slot.binderId, slot.key, status),
    inspect: target => pricing.openBuyingPrinting(target),
    closeDetail: () => pricing.closeBuyingPrinting(),
  });
  const distanceSort = createRetailerDistanceSort(dashboard.orderStoreFilter);
  const pricing = createPricingUI({
    collection: master.collection,
    readOffers: dashboard.readOffers,
    checkOffers: dashboard.checkOffers,
    enabledStores: () => allowedStores,
    onBuyingClose: dashboard.detailClosed,
  });
  const buyCatalogSearch = createCatalogSearch({
    inline: true,
    cards: master.collection().cards,
    openPrinting: target => dashboard.inspectCatalog(target, () => buyCatalogSearch.focus()),
  });
  const stockAlerts = createStockAlerts(controller.recheckConnection);
  let restoreStatusRequest = 0;
  function refreshBackupActions() {
    const ticket = ++restoreStatusRequest;
    const scope = controller.restoreScope();
    const setVisibility = (id: string, value: unknown) => {
      if (ticket === restoreStatusRequest && scope === controller.restoreScope()) el(id).hidden = !value;
    };
    el("previous-restore").hidden = el("resume-restore").hidden = true;
    void controller.previousRestore().then(value => setVisibility("previous-restore", value)).catch(() => {});
    void controller.pendingRestore().then(value => setVisibility("resume-restore", value)).catch(() => {});
  }
  let enteredView = false;
  navigation.subscribe(selected => {
    reminder.refresh();
    if (enteredView || selected !== "binders") {
      closeScanner();
      for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) dialog.close();
    }
    enteredView = true;
    if (selected === "buy-cards") {
      dashboard.enter();
      stockAlerts.enter();
    } else {
      dashboard.leave();
      stockAlerts.leave();
      if (selected === "binders") void master.fromHistory();
      else {
        renderSync();
        refreshBackupActions();
        void preferences.sync();
      }
    }
  });
  // Choosing the Binders tab while already on it returns to the list of binders.
  navigation.onHome(() => void master.goHome().then(() => el("set-overview-title").focus()));
  /** Which Pokémon a set card counts for in the National Pokédex, from the collector-number catalog. */
  async function speciesIndex() {
    if (speciesLookup) return speciesLookup;
    const data = await getCollectorNumbers();
    const index = new Map<string, number[]>();
    for (const [setId, entries] of Object.entries(data)) {
      for (const [id, numbers] of Object.entries(entries)) {
        for (const number of numbers) {
          const key = `${setId}:${number}`;
          if (!index.has(key)) index.set(key, []);
          index.get(key)!.push(Number(id));
        }
      }
    }
    return speciesLookup = (match: TransferMatch) => index.get(`${match.set.id}:${match.card.number}`) ?? [];
  }
  /** The catalog card behind a search result printing, as an import match. */
  async function printingMatch(printing: CatalogPrinting): Promise<TransferMatch | undefined> {
    const { sets, cards } = master.collection();
    const set = sets.find(item => item.id === printing.setId);
    const card = set && (await cards(set.id)).find(item => item.number === printing.number && item.name === printing.name);
    return set && card ? { set, card, variant: card.variants.find(item => item.id === printing.variant) } : undefined;
  }
  function accountReady() {
    if (account.pendingMigration || account.retainedAccount) throw new Error("Finish reviewing the account connection before marking cards.");
  }
  const catalogSearch = createCatalogSearch({
    cards: master.collection().cards, openPrinting: pricing.openPrinting,
    // Search cards can mark a printing collected, but only in a binder that already holds that card.
    async markTargets(printing) {
      const match = await printingMatch(printing);
      if (!match) return [];
      const targets: MarkTarget[] = (groupSetImport([match], await master.backup())[0]?.options ?? [])
        .map(binder => ({ id: binder.id, name: binder.name }));
      if (nationalEnabled(snapshot.state) && (await speciesIndex())(match).length) targets.push({ id: "national", name: "National Pokédex" });
      return targets;
    },
    markCollected: (printing, targetId) => tracked(async () => {
      accountReady();
      const match = await printingMatch(printing);
      if (!match) throw new Error("This printing is not in the catalog.");
      const label = `${printing.name} (${printing.finish})`;
      if (targetId === "national") {
        const ids = (await speciesIndex())(match);
        if (!ids.length || !nationalEnabled(snapshot.state)) throw new Error("The National Pokédex can't hold this card.");
        await recordEdit(async () => {
          let changed = false;
          for (const id of ids) if (await controller.setStatus(id, "owned")) changed = true;
          return changed;
        });
        return `Marked ${label} collected in the National Pokédex.`;
      }
      let name = "";
      await master.applyCollection(state => {
        const group = groupSetImport([match], state)[0];
        const binder = group?.options.find(item => item.id === targetId);
        if (!group || !binder) throw new Error("That binder changed. Search for the card again.");
        name = binder.name;
        addSetImports(state, [group], new Map([[match.set.id, binder.id]]));
      });
      return `Marked ${label} collected in ${name}.`;
    }),
  });
  const searchCards = el<HTMLButtonElement>("catalog-search-open");
  searchCards.addEventListener("click", () => catalogSearch.open());
  searchCards.disabled = false;
  let accountTicket = 0, accountKey = "", onboardingReady = false, onboardingTicket = 0;
  let productLookup: Promise<Record<string, ProductIdentity>> | undefined;
  let speciesLookup: ((match: TransferMatch) => readonly number[]) | undefined;
  const transfers = createTransfers({
    catalog: () => ({ ...master.collection(), products() {
      productLookup ??= fetch(`${root}catalog/tcgplayer-products.json`, { cache: "no-cache" }).then(async response => {
        if (!response.ok) throw new Error("The TCGplayer card lookup could not load. Try again.");
        return (await response.json()).products as Record<string, ProductIdentity>;
      }).catch(cause => { productLookup = undefined; throw cause; });
      return productLookup;
    } }),
    scope: () => `${controller.restoreScope()}:${accountTicket}`,
    sets: master.backup, dex: () => snapshot.state,
    species: speciesIndex,
    saveSets(apply) {
      if (account.pendingMigration || account.retainedAccount) throw new Error("Finish reviewing the account connection before importing.");
      return master.applyCollection(apply);
    },
    async saveDex(ids, expected, current) {
      if (account.pendingMigration || account.retainedAccount) throw new Error("Finish reviewing the account connection before importing.");
      await tracked(() => recordEdit(() => controller.importSpecies(ids, expected, current)));
      if (current()) await master.showNational();
    },
    selected: () => master.currentId(),
    download,
  });
  async function backup() {
    const state = snapshot.state, scope=controller.restoreScope();
    let sets;
    try { sets=await master.backup(); } catch {
      download(exportBackup(state),"pokedex-national-dex-backup.json","application/json");
      throw new Error("National Dex backup downloaded. Set binder storage could not be read.");
    }
    if(scope!==controller.restoreScope()) throw new Error("The account changed. Download the current backup again.");
    download(JSON.stringify({utility:"pokedex-binder",schemaVersion:2,exportedAt:new Date().toISOString(),state,masterSets:sets}), "pokedex-binder-backup.json", "application/json");
  }
  function confirmAction(title: string, text: string, label: string, tone?: "danger"): Promise<boolean> {
    const dialog = el<HTMLDialogElement>("confirm-dialog");
    el("confirm-title").textContent = title; el("confirm-text").textContent = text; el("confirm-accept").textContent = label;
    el("confirm-accept").classList.toggle("dex-primary", tone !== "danger");
    el("confirm-accept").classList.toggle("dex-danger", tone === "danger");
    return new Promise(resolve => {
      let result = false;
      const accept = () => { result = true; dialog.close(); };
      const cancel = () => dialog.close();
      const closed = () => { el("confirm-accept").removeEventListener("click", accept); el("confirm-cancel").removeEventListener("click", cancel); dialog.removeEventListener("close", closed); resolve(result); };
      el("confirm-accept").addEventListener("click", accept); el("confirm-cancel").addEventListener("click", cancel); dialog.addEventListener("close", closed); dialog.showModal();
      el("confirm-cancel").focus();
    });
  }
  function matches(item: Species) {
    const status = cardStatus(snapshot.state.ownedDexIds.includes(item.id), snapshot.state.orderedDexIds?.includes(item.id) ?? false);
    return (filter.value === "all" || filter.value === status) && (generation.value === "all" || item.generation === Number(generation.value));
  }
  function filteredSpecies() { return searchSpecies(species, search.value).filter(matches); }
  function locationText(id: number) {
    const loc = locationFor(id, snapshot.state.settings, species);
    return `Page ${loc.page} · Row ${loc.row}, column ${loc.column}`;
  }
  function renderFeedback() {
    el("dex-status").textContent = snapshot.storageWarning ? "Kept in this page · Export a backup before leaving" : statusLabels[snapshot.status];
    const warning = [snapshot.storageWarning, snapshot.error].filter(Boolean).join(" ");
    el("dex-warning").textContent = warning; el("dex-warning").hidden = !warning;
    el("dex-conflict").hidden = !snapshot.layoutConflict;
  }
  function render() {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.id : "";
    const activeInput = document.activeElement instanceof HTMLInputElement && document.activeElement.type === "search" ? document.activeElement : null;
    const selection = activeInput ? [activeInput.selectionStart, activeInput.selectionEnd] : null;
    const scrollPositions = ["page-overview", "results-list", ...(selected === renderedSpecies ? ["printing-list"] : [])]
      .map(id => ({ id, top: document.getElementById(id)?.scrollTop ?? 0 }));
    const owned = new Set(snapshot.state.ownedDexIds), count = owned.size, ordered = new Set(snapshot.state.orderedDexIds);
    master.dex(nationalEnabled(snapshot.state), count, species.length, ordered.size);
    const settings = snapshot.state.settings, pages = pageCount(species.length, settings);
    currentPage = Math.max(1, Math.min(currentPage, pages));
    renderFeedback();
    el("owned-count").textContent = count.toLocaleString();
    el("ordered-count").textContent = ordered.size.toLocaleString();
    el("missing-count").textContent = (species.length - count - ordered.size).toLocaleString();
    el<HTMLProgressElement>("completion-bar").value = count / species.length * 100;
    el("completion-label").textContent = `${(count / species.length * 100).toFixed(1)}% complete`;
    el("completion-detail").textContent = `${count.toLocaleString()} of ${species.length.toLocaleString()} Pokémon · Any card counts`;
    // Phones show progress as one line beside a thin bar.
    el("progress-line").textContent = `${count.toLocaleString()} of ${species.length.toLocaleString()} · ${ordered.size.toLocaleString()} ordered · ${(count / species.length * 100).toFixed(1)}%`;
    showFilterCount();
    el("binder-view").classList.toggle("has-details", selected !== null);
    details.hidden = selected === null;
    const pageCounts = new Map<number, { total: number; owned: number }>();
    for (const item of species) {
      const page = locationFor(item.id, settings).page, entry = pageCounts.get(page) ?? { total: 0, owned: 0 };
      entry.total++; if (owned.has(item.id)) entry.owned++; pageCounts.set(page, entry);
    }
    el("generation-progress").innerHTML = [...new Set(species.map(item => item.generation))].map(number => {
      const group = species.filter(item => item.generation === number);
      return `<div class="dex-generation-row"><span>Generation ${number}</span><span>${group.filter(item => owned.has(item.id)).length}/${group.length}</span></div>`;
    }).join("");
    const searched = new Set(searchSpecies(species, search.value).map(item => item.id));
    const cells = pageSlots(currentPage, species, settings).map(slot => {
      const item = slot.species;
      if (!item) return blankPocket(slot.pocket, slot.reserved ? "Reserved" : "Empty pocket");
      return cardPocket({ id: item.id, number: dex(item.id), name: item.name, image: root + "sprites/" + item.id + ".png",
        owned: owned.has(item.id), ordered: ordered.has(item.id), selected: selected === item.id, dimmed: !matches(item) || !searched.has(item.id),
        row: slot.row, column: slot.column });
    });
    drawPages(currentPage, pages, settings, pageCounts, cells);
    renderNationalView(); renderDetails(); renderSync();
    for (const { id, top } of scrollPositions) { const node = document.getElementById(id); if (node) node.scrollTop = top; }
    renderedSpecies = selected;
    if (focused && document.getElementById(focused) && document.activeElement?.id !== focused) document.getElementById(focused)?.focus({ preventScroll: true });
    if (selection && focused === "printing-search") el<HTMLInputElement>(focused).setSelectionRange(selection[0], selection[1]);
  }
  function renderNationalView() {
    if (el("national-workspace").hidden) return;
    // While a search is active its results replace the page grid.
    el("binder-view").hidden = view.checklist || !!search.value.trim();
    el("checklist-view").hidden = !view.checklist;
    el("view-binder").setAttribute("aria-pressed", String(!view.checklist));
    el("view-checklist").setAttribute("aria-pressed", String(view.checklist));
    renderResults();
    renderChecklist();
  }
  function renderResults() {
    const active = (!!search.value.trim() || filter.value === "ordered") && !view.checklist;
    el("dex-results").hidden = !active;
    if (!active) return;
    const results = filteredSpecies();
    el("results-count").textContent = results.length
      ? `${results.length} Pokémon found${results.length > 60 ? " · Showing the first 60" : ""}`
      : "No Pokémon match. Try a name, Pokédex number, or another filter.";
    el("results-list").innerHTML = results.slice(0, 60).map(item => `<li class="dex-result"><span class="dex-result-number">${dex(item.id)}</span><strong class="dex-result-name">${escape(item.name)}</strong><span class="dex-result-finish"></span><span class="dex-result-place">${locationText(item.id)}</span><button data-goto="${item.id}" aria-label="Go to ${escape(item.name)} on its page">Go to page</button></li>`).join("");
  }
  let collectorRequest: Promise<CollectorNumbers> | undefined;
  function getCollectorNumbers(): Promise<CollectorNumbers> {
    if (collectorNumbers) return Promise.resolve(collectorNumbers);
    collectorRequest ??= fetch(`${root}catalog/collector-numbers.json`).then(async response => {
      if (!response.ok) throw new Error("Card numbers could not load. Try again.");
      const data: unknown = await response.json();
      if (!record(data)) throw new Error("The card number catalog needs updating.");
      return collectorNumbers = data as CollectorNumbers;
    }).finally(() => { collectorRequest = undefined; });
    return collectorRequest;
  }
  async function loadCollectorNumbers() {
    numberStatus = "loading";
    try {
      await getCollectorNumbers();
      numberStatus = "idle";
    } catch {
      numberStatus = "error";
    }
    renderChecklist();
  }
  function renderChecklist() {
    if (!view.checklist || el("national-workspace").hidden) return;
    const sort = checklist.sort.value as ChecklistSort;
    const { species: results, sets } = filterChecklist(filteredSpecies(), catalog.sets, catalog.setSpecies, checklistSet.value, sort, collectorNumbers);
    const showNumbers = sets.length === 1 && results.length > 0;
    if (showNumbers && !collectorNumbers && numberStatus === "idle") void loadCollectorNumbers();
    const numbers = showNumbers ? collectorNumbers?.[sets[0].id] : undefined;
    const status = el("checklist-number-status");
    const sortByCards = sort === "collector" || sort === "collector-desc";
    let message = "";
    if (showNumbers && numberStatus === "loading") message = "Loading card numbers…";
    else if (showNumbers && numberStatus === "error") message = "Card numbers couldn’t load.";
    else if (sortByCards && sets.length !== 1) message = "Choose one set to sort by its card numbers.";
    else if (sortByCards && numbers) message = "Pokémon with multiple cards sort by their lowest number.";
    else if (sets.length > 1 && results.length) message = "Choose one set to see its card numbers.";
    if (status.textContent !== message) status.textContent = message;
    status.hidden = !message;
    el("checklist-number-retry").hidden = !showNumbers || numberStatus !== "error";
    const owned = new Set(snapshot.state.ownedDexIds);
    const ordered = new Set(snapshot.state.orderedDexIds);
    el("checklist-clear-filters").hidden = !search.value && filter.value === "all" && generation.value === "all" && !checklistSet.value;
    checklist.render(results, item => {
      const cardNumbers = numbers?.[item.id];
      const detail = cardNumbers?.length
        ? `${cardNumbers.length === 1 ? "Card" : "Cards"} ${cardNumbers.map(number => `#${number}`).join(", ")}`
        : "";
      return {
        key: item.id, name: item.name, number: dex(item.id), owned: owned.has(item.id), ordered: ordered.has(item.id), detail,
        image: `${root}sprites/${item.id}.png`, ...locationFor(item.id, snapshot.state.settings, species),
      };
    });
  }
  function renderDetails() {
    const item = species.find(candidate => candidate.id === selected);
    if (!item) { printingArtwork.observeThumbnails(); return; }
    const loc = locationFor(item.id, snapshot.state.settings, species);
    details.innerHTML = `<div class="dex-detail-hero">${sprite(item, 80)}<div><p class="dex-eyebrow">${dex(item.id)} · Generation ${item.generation}</p><h2>${escape(item.name)}</h2></div><button type="button" class="dex-details-close" data-close-details aria-label="Close details for ${escape(item.name)}">×</button></div><div class="dex-detail-body"><div class="dex-location"><div><span class="dex-label">Page</span><strong>${loc.page}</strong></div><div><span class="dex-label">Row</span><strong>${loc.row}</strong></div><div><span class="dex-label">Column</span><strong>${loc.column}</strong></div><div><span class="dex-label">Sheet</span><strong>${loc.sheet} · ${titleCase(loc.side)}</strong></div></div>${statusControl(item.id, cardStatus(snapshot.state.ownedDexIds.includes(item.id), snapshot.state.orderedDexIds?.includes(item.id) ?? false), item.name)}<h3>Find a card</h3><p class="dex-help">English physical printings. Any version can fill this species’ slot.</p><label class="sr-only" for="printing-search">Filter printings by set name, code, or card number</label><input id="printing-search" type="search" placeholder="Filter by set name, code, or number" value="${escape(printingQuery)}" /><div id="printing-list" class="dex-printings" aria-live="polite"></div></div>`;
    renderPrintings();
  }
  function renderPrintings() {
    const list = document.getElementById("printing-list"); if (!list) return;
    list.innerHTML = printingRows();
    printingArtwork.observeThumbnails(list);
  }
  function printingRows() {
    if (detailLoading) return '<p class="dex-help">Loading card references…</p>';
    if (detailError) return '<p class="dex-help">Card references could not load. You can still update your checklist.</p><button id="retry-printings">Try again</button>';
    const query = printingQuery.trim().toLocaleLowerCase();
    const cards = (loadedPrintings ?? []).filter(card => {
      const set = catalog.sets[card.setId]; return !query || `${set?.name ?? ""} ${set?.code ?? ""} ${card.number} ${card.name}`.toLocaleLowerCase().includes(query);
    }).sort((a, b) => (catalog.sets[b.setId]?.releaseDate ?? "").localeCompare(catalog.sets[a.setId]?.releaseDate ?? "") || a.setId.localeCompare(b.setId) || a.number.localeCompare(b.number, undefined, { numeric: true }));
    if (!cards.length) return `<p class="dex-help">${query ? "No printings match this filter." : "No indexed English printings in this catalog."}</p>`;
    let previous = "", artworkCount = 0;
    return cards.map(card => {
      const set = catalog.sets[card.setId];
      const heading = previous !== card.setId ? `<div class="dex-set-heading"><span>${escape(set?.name ?? "Unknown set")}</span><code>${escape(set?.code ?? "Code not provided")}</code></div>` : ""; previous = card.setId;
      const image = catalogArtwork({ id: card.setId }, card.number)
        ?? (card.image?.startsWith("https://assets.tcgdex.net/") ? card.image : null);
      let artwork = "";
      if (image) {
        const index = artworkCount++;
        const source = index < 2 ? `src="${escape(image)}"${index === 0 ? ' fetchpriority="high"' : ""}`
          : printingArtwork.canObserve ? `data-artwork-src="${escape(image)}"` : `src="${escape(image)}" loading="lazy"`;
        artwork = `<a href="${escape(image.replace(/\/low\.webp$/, "/high.webp"))}" target="_blank" rel="noopener noreferrer" aria-haspopup="dialog" aria-label="View ${escape(card.name)} ${escape(card.number)} card artwork" data-printing-artwork="${escape(card.id)}" data-artwork-title="${escape(card.name)} · #${escape(card.number)}"><img ${source} alt="${escape(card.name)} card" width="58" height="81" /></a>`;
      }
      return `${heading}<article class="dex-card-printing">${artwork}<div><p class="dex-card-title">${escape(card.name)}</p><p>Collector #${escape(card.number)}</p><small>${escape(card.rarity ?? "Rarity not provided")}</small><small>${escape(set?.releaseDate ?? "Release date not provided")}</small>
        <button type="button" data-printing-prices="${escape(card.id)}" aria-haspopup="dialog">Prices and offers</button></div></article>`;
    }).join("");
  }
  function loadPrintings(id: number) {
    const cached = printingCache.get(id);
    if (cached) return Promise.resolve(cached);
    const pending = printingRequests.get(id);
    if (pending) return pending;
    const request = fetch(`${root}catalog/printings/${id}.json`).then(async response => {
      if (!response.ok) throw new Error("Catalog unavailable");
      const data = await response.json() as Printing[];
      if (!Array.isArray(data)) throw new Error("Catalog unavailable");
      printingCache.set(id, data);
      return data;
    }).finally(() => printingRequests.delete(id));
    printingRequests.set(id, request);
    return request;
  }
  function schedulePrintingWarm(event: FocusEvent | PointerEvent) {
    if (event instanceof PointerEvent && event.pointerType !== "mouse") return;
    const control = (event.target as Element).closest<HTMLButtonElement>("button[data-pokemon], button[data-goto]");
    if (!control || (event.relatedTarget instanceof Node && control.contains(event.relatedTarget))) return;
    window.clearTimeout(printingWarmTimer);
    const id = Number(control.dataset.pokemon ?? control.dataset.goto);
    if (id === selected || printingCache.has(id) || printingRequests.has(id)) return;
    printingWarmTimer = window.setTimeout(() => {
      if (control.getClientRects().length && control.matches(":hover, :focus-visible")) {
        void loadPrintings(id).catch(() => {});
      }
    }, 120);
  }
  async function selectPokemon(id: number, focusSheet = true) {
    if (!species.some(item => item.id === id)) return;
    selected = id; printingQuery = ""; detailError = false;
    loadedPrintings = printingCache.get(id) ?? null; detailLoading = !loadedPrintings;
    render();
    if (focusSheet) showDetailsSheet(details, "open-grid-" + id);
    if (loadedPrintings) return;
    try {
      const data = await loadPrintings(id);
      if (selected === id) { loadedPrintings = data; detailLoading = false; renderPrintings(); }
    } catch { if (selected === id) { detailLoading = false; detailError = true; renderPrintings(); } }
  }
  function goToPokemon(id: number) {
    currentPage = locationFor(id, snapshot.state.settings, species).page; view.checklist = false;
    // Leaving the search shows the page grid again.
    search.value = "";
    void selectPokemon(id, false);
    el("page-heading").scrollIntoView({ behavior: "smooth", block: "start" });
    el("open-grid-" + id).focus({ preventScroll: true });
  }
  function renderSync() {
    el("binder-account-panel").hidden = !account.enabled;
    el<HTMLAnchorElement>("binder-account-link").href = accountHref(binderSettingsPath);
    el("binder-account-link").textContent = account.user ? "Manage account & recovery" : "Sign in with email or Google";
    el("binder-account-status").textContent = account.retainedAccount ? `This open binder belongs to ${account.retainedAccount.email}. Your account changed, and this binder has changes that could not be saved on this device. Export its JSON backup before leaving, or retry saving to finish switching accounts.` : account.offline ? `Saved on this device for ${account.user?.email ?? "your account"}. Reconnect and sign in before syncing.` : account.mode === "account" ? `Syncing with ${account.user?.email ?? "your account"}.` : account.user
      ? `Signed in as ${account.user.email}. Review your device and account copies before connecting them.`
      : "An account can sync this binder and Idle Slayer Companion. You can also keep using this device without an account.";
    el("binder-account-review").hidden = !account.user || !account.migrationEnabled || account.mode === "account" || account.pendingMigration;
    el("binder-account-resume").hidden = !account.user || !account.pendingMigration;
    el("binder-account-sync").hidden = account.mode !== "account";
    el("binder-account-recheck").hidden = !account.storageNeedsRecovery && !account.offline;
    el("binder-account-recheck").textContent = account.offline ? "Reconnect account" : "Retry saving & account connection";
    el("binder-recovery-download").hidden = !account.user;
    el("binder-account-sign-out").hidden = !account.user || account.offline;
    el<HTMLButtonElement>("binder-account-sync").disabled = account.offline || !!account.retainedAccount;
    el("sync-message").textContent = snapshot.error ?? (snapshot.storageWarning ? "Browser storage is unavailable. Export a backup before leaving this page." : statusLabels[snapshot.status]);
  }
  async function updateOnboarding() {
    const ticket = ++onboardingTicket;
    if (account.mode === "account" || !account.user || !account.migrationEnabled) {
      master.onboarding("device");
      return;
    }
    const message = el("binder-account-onboarding-message");
    if (account.pendingMigration) {
      message.textContent = "Finish connecting your saved account binders, or keep working on this device.";
      master.onboarding("account");
      return;
    }
    master.onboarding("pending");
    try {
      const exists = await controller.accountHasBinders();
      if (ticket !== onboardingTicket) return;
      message.textContent = "Review the binders saved to your account before connecting them to this device.";
      master.onboarding(exists ? "account" : "device");
    } catch {
      if (ticket !== onboardingTicket) return;
      message.textContent = "We couldn't check your account binders. Try connecting again or keep working on this device.";
      master.onboarding("account");
    }
  }
  controller.subscribe(value => {
    const changed = !sameState(snapshot.state, value.state); snapshot = value;
    if (changed || !hasRendered) { render(); hasRendered = true; }
    else { renderFeedback(); renderSync(); }
    if (!nationalEnabled(value.state)) {
      if (scanDialog.open && scanner?.isNational()) closeScanner();
      el<HTMLDialogElement>("layout-dialog").close();
    }
    scanner?.refresh();
  });
  controller.subscribeAccount(value => {
    if (value.boundAccountId !== account.boundAccountId || value.user?.id !== account.user?.id) distanceSort.reset();
    const key = JSON.stringify([value.mode, value.boundAccountId, value.user?.id, value.pendingMigration, value.migrationEnabled, value.retainedAccount?.id]);
    const changed = accountKey !== key;
    if (changed) {
      accountKey = key;
      accountTicket++;
      el("print-content").replaceChildren();
      el("transfer-message").textContent = "";
      transfers.scopeChanged();
      pricing.scopeChanged();
      dashboard.scopeChanged();
    }
    account = value;
    reminder.refresh();
    sharing.contextChanged(); master.account(value); stockAlerts.account(value); renderSync();
    if (preferencesReady) setPreferenceScope();
    if (changed && !el("binder-settings").hidden) refreshBackupActions();
    if (changed) dashboard.bindersChanged();
    if (onboardingReady && changed) void updateOnboarding();
  });
  await controller.start();
  preferencesReady = true;
  setPreferenceScope();
  window.addEventListener("online", () => {
    if (account.offline) void controller.recheckConnection().catch(() => {});
  });
  onboardingReady = true;
  void updateOnboarding();
  void master.start().then(dashboard.catalogReady).catch(error => {
    el("master-message").textContent = error.message;
    dashboard.catalogUnavailable();
  });
  el("dex-app").setAttribute("aria-busy", "false");
  el("scan-open").addEventListener("click", () => openScanner());
  // The binder menu: a <details> that closes after a choice, on Escape and on a click elsewhere.
  const menu = el<HTMLDetailsElement>("binder-menu"), menuButton = menu.querySelector("summary")!;
  menu.addEventListener("click", event => { if ((event.target as Element).closest(".dex-menu-list button")) menu.open = false; });
  document.addEventListener("click", event => { if (menu.open && !menu.contains(event.target as Node)) menu.open = false; });
  menu.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !menu.open) return;
    event.preventDefault();
    menu.open = false;
    menuButton.focus();
  });
  // A dialog opened from the menu cannot return focus to its hidden button, so focus goes back to the menu.
  for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog")) dialog.addEventListener("close", () => {
    queueMicrotask(() => {
      if (document.querySelector("dialog[open]")) return;
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused !== document.body && focused.getClientRects().length) return;
      (menuButton.getClientRects().length ? menuButton : el("binder-view-title")).focus({ preventScroll: true });
    });
  });
  // Import and export: one dialog that leads to import, export, card lists and the JSON backup.
  const transferDialog = el<HTMLDialogElement>("transfer-dialog");
  for (const id of ["transfer-open", "home-transfer-open"]) el(id).addEventListener("click", () => {
    el("export-message").textContent = "";
    transferDialog.showModal();
  });
  transferDialog.addEventListener("click", event => {
    // Import, export and backup open their own dialogs; this one steps aside.
    if ((event.target as Element).closest("#import-cards, #import-collectr, #export-cards, #transfer-backup")) transferDialog.close();
  });
  el("transfer-backup").addEventListener("click", () => {
    transferDialog.close();
    navigation.openSettings();
    const heading = el("binder-backup-title");
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "nearest" });
  });
  if (scanDialog.open && scanDialog.dataset.phase === "loading" && nationalEnabled(snapshot.state)) openScanner();
  else { scanDialog.close(); scanDialog.dataset.phase = "closed"; }
  el("catalog-note").textContent = `English physical-card catalog · Updated ${new Date(catalog.generatedAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" })} · Community data may have gaps.`;

  el("national-workspace").addEventListener("pointerover", schedulePrintingWarm);
  el("national-workspace").addEventListener("focusin", schedulePrintingWarm);

  document.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-page],[data-pokemon],[data-goto],[data-close-dialog],[data-close-details]");
    if (!button) return;
    if (button.hasAttribute("data-pokemon")) {
      const id = Number(button.dataset.pokemon);
      if (id === selected) closeNationalDetails(); else void selectPokemon(id);
    }
    if (button.hasAttribute("data-close-details")) {
      if (details.contains(button)) closeNationalDetails(); else master.closeDetails();
    }
    if (button.hasAttribute("data-goto")) goToPokemon(Number(button.dataset.goto));
    if (button.hasAttribute("data-close-dialog")) button.closest("dialog")?.close();
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
    const target = event.target;
    // Escape in a filled search field clears the field first.
    if (target instanceof HTMLInputElement && target.type === "search" && target.value) return;
    if (closeNationalDetails() || master.closeDetails()) event.preventDefault();
  });
  document.addEventListener("change", event => {
    const input = event.target as HTMLInputElement;
    if (input.matches("[data-dex-status]")) {
      if (input.checked) void action(() => recordEdit(() => controller.setStatus(Number(input.dataset.dexStatus), input.value as CardStatus)));
      return;
    }
    if (input.matches("[data-owned]")) void action(() => recordEdit(() => controller.setOwned(Number(input.dataset.owned), input.checked)));
  });
  details.addEventListener("input", event => { if ((event.target as HTMLElement).id === "printing-search") { printingQuery = (event.target as HTMLInputElement).value; renderPrintings(); } });
  details.addEventListener("click", event => {
    const element = event.target as Element;
    if (element.id === "retry-printings" && selected) void selectPokemon(selected, false);
    const id = element.closest<HTMLElement>("[data-printing-prices]")?.dataset.printingPrices;
    const card = id && loadedPrintings?.find(item => item.id === id);
    if (card) pricing.openPrinting({ ...card, setName: catalog.sets[card.setId]?.name ?? card.setId, variant: "*", finish: "" });
  });
  document.addEventListener("error", event => { if (event.target instanceof HTMLImageElement && el("dex-app").contains(event.target)) { event.target.hidden = true; } }, true);
  search.addEventListener("input", () => { checklist.resetLimit(); render(); });
  for (const node of [filter, generation]) node.addEventListener("change", () => { checklist.resetLimit(); render(); });
  checklistSet.addEventListener("input", () => { checklist.resetLimit(); renderChecklist(); });
  el("checklist-number-retry").addEventListener("click", () => { numberStatus = "idle"; renderChecklist(); });
  el("checklist-clear-set").addEventListener("click", () => { checklistSet.value = ""; checklist.resetLimit(); renderChecklist(); checklistSet.focus(); });
  el("checklist-clear-filters").addEventListener("click", () => {
    search.value = ""; filter.value = generation.value = "all"; checklistSet.value = "";
    checklist.resetLimit(); render(); checklistSet.focus();
  });
  el("view-binder").addEventListener("click", () => { view.checklist = false; renderNationalView(); });
  el("view-checklist").addEventListener("click", () => { view.checklist = true; renderNationalView(); });

  el("layout-open").addEventListener("click", () => {
    const form = el<HTMLFormElement>("layout-form");
    for (const [key, value] of Object.entries(snapshot.state.settings)) (form.elements.namedItem(key) as HTMLInputElement).value = String(value);
    el("layout-error").textContent = ""; el<HTMLDialogElement>("layout-dialog").showModal();
  });
  for (const id of ["first-dex", "national-add"]) el(id).addEventListener("click", event => void action(async () => {
    await recordEdit(() => controller.setEnabled(true));
    await master.showNational();
    el("binder-view-title").focus();
  }, event.currentTarget as HTMLButtonElement));
  el("national-hide").addEventListener("click", event => void action(async () => {
    await recordEdit(() => controller.setEnabled(false));
    el<HTMLDialogElement>("layout-dialog").close();
    if (!nationalEnabled(snapshot.state)) await master.goHome();
    el(nationalEnabled(snapshot.state) ? "binder-view-title" : el("binder-onboarding").hidden ? "set-overview-title" : "first-dex").focus();
  }, event.currentTarget as HTMLButtonElement));
  el("first-device").addEventListener("click", () => {
    onboardingTicket++;
    master.onboarding("device");
    el("first-set").focus();
  });
  el("first-connect").addEventListener("click", () => {
    if (account.pendingMigration) { navigation.openSettings(); el("binder-account-resume").focus(); }
    else el("binder-account-review").click();
  });
  el("layout-form").addEventListener("submit", event => {
    event.preventDefault(); const data = new FormData(event.target as HTMLFormElement);
    void action(async () => {
      await recordEdit(() => controller.setSettings({ columns: Number(data.get("columns")), rows: Number(data.get("rows")), useBackSides: data.get("useBackSides") === "true", leadingBlankPockets: Number(data.get("leadingBlankPockets")) }));
      el<HTMLDialogElement>("layout-dialog").close();
    });
  });
  el("previous-restore").addEventListener("click",()=>void action(async()=>{const backup=await controller.previousRestore();if(backup)download(JSON.stringify(backup),"pokedex-before-restore.json","application/json");}));
  el("resume-restore").addEventListener("click",()=>void action(async()=>{await controller.resumeRestore();await master.restored();refreshBackupActions();}));
  el("binder-account-review").addEventListener("click", event => void action(async () => {
    migrationPreview = await controller.previewMigration();
    const preview = migrationPreview;
    const describeDex = (state: BinderState | null) => {
      if (state && nationalEnabled(state)) return `${state.ownedDexIds.length} collected`;
      return state && hasNationalData(state) ? `Pokédex hidden (${state.ownedDexIds.length} collected)` : "Pokédex inactive";
    };
    el("binder-migration-summary").textContent = `This device: ${describeDex(preview.device)}, ${preview.sets?.device.binders.length ?? 0} set binders. Account: ${describeDex(preview.account)}, ${preview.sets?.account.binders.length ?? 0} set binders.`;
    const layout = el<HTMLSelectElement>("binder-migration-layout"), collection = el<HTMLSelectElement>("binder-migration-collection");
    layout.querySelector<HTMLOptionElement>('option[value="account"]')!.disabled = !preview.account;
    collection.querySelector<HTMLOptionElement>('option[value="account"]')!.disabled = !preview.account;
    layout.value = preview.layoutConflict ? "" : "device"; collection.value = "combine";
    el("binder-migration-error").textContent = "";
    el<HTMLDialogElement>("binder-migration-dialog").showModal();
  }, event.currentTarget as HTMLButtonElement));
  el("binder-migration-form").addEventListener("submit", event => {
    event.preventDefault();
    const button = (event.target as HTMLFormElement).querySelector<HTMLButtonElement>('button[type="submit"]')!;
    void action(async () => {
      if (!migrationPreview) throw new Error("Review your binder copies again before connecting.");
      try {
        const selectedState = combineMigrationSources(migrationPreview, el<HTMLSelectElement>("binder-migration-layout").value as "device" | "legacy" | "account", el<HTMLSelectElement>("binder-migration-collection").value as "combine" | "device" | "account");
        await controller.migrate(migrationPreview, selectedState);
        el<HTMLDialogElement>("binder-migration-dialog").close();
      } catch (error) { el("binder-migration-error").textContent = error instanceof Error ? error.message : "Migration could not finish. Your original copies are preserved."; throw error; }
    }, button);
  });
  el("binder-account-resume").addEventListener("click", event => void action(() => controller.resumeMigration(), event.currentTarget as HTMLButtonElement));
  el("binder-account-sync").addEventListener("click", event => void action(() => Promise.all([controller.sync(), master.sync(), preferences.sync()]), event.currentTarget as HTMLButtonElement));
  el("binder-account-sign-out").addEventListener("click", event => void action(async () => {
    await signOut();
    el("binder-account-link").focus();
  }, event.currentTarget as HTMLButtonElement));
  el("binder-account-recheck").addEventListener("click", event => void action(() => controller.recheckConnection(), event.currentTarget as HTMLButtonElement));
  el("binder-recovery-download").addEventListener("click", event => void action(async () => download(await controller.recoveryBackups(), "pokedex-binder-migration-backups.json", "application/json"), event.currentTarget as HTMLButtonElement));
  el("conflict-local").addEventListener("click", () => void action(() => controller.resolveLayout("local")));
  el("conflict-remote").addEventListener("click", () => void action(() => controller.resolveLayout("remote")));
  el("export-json").addEventListener("click", () => void action(backup)); el("confirm-backup").addEventListener("click", () => void action(backup));
  el("import-json").addEventListener("change", event => void action(async () => {
    const input = event.target as HTMLInputElement, file = input.files?.[0]; if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("This file is too large for a Pokémon Binder Tracker backup.");
      const scope=controller.restoreScope();
      const text = await file.text();
      const parsed = JSON.parse(text);
      const combined = parsed?.utility === "pokedex-binder" && parsed.schemaVersion === 2;
      const sets = combined ? validateMaster(parsed.masterSets) : null;
      const state: BinderState = combined ? importBackup(JSON.stringify({utility:"pokedex-binder",schemaVersion:1,state:parsed.state}),species) : importBackup(text,species);
      if(sets) await master.checkBackup(sets);
      if (await confirmAction("Restore this backup?", "Replace your current collection and layout with this backup. If connected, the restored collection will also sync to your other devices. Download your current backup first if needed.", "Restore backup")) {
        if(scope!==controller.restoreScope()) throw new Error("The active account changed. Review the backup again.");
        state.enabled ??= nationalEnabled(state);
        if (sets) {
          await recordEdit(() => controller.restoreCollections(state, sets, scope));
          await master.restored();
        } else await recordEdit(() => controller.replaceState(state));
        refreshBackupActions();
      }
    } finally { input.value = ""; }
  }));
  const exportButton = el<HTMLButtonElement>("export-csv");
  const printButton = el<HTMLButtonElement>("print-missing");
  const scopeSelect = el<HTMLSelectElement>("export-scope");

  const positionList = el<HTMLSelectElement>("position-list");
  positionList.addEventListener("change", () => {
    const ordered = positionList.value === "ordered";
    exportButton.lastChild!.textContent = ordered ? " Export ordered CSV" : " Export missing CSV";
    printButton.textContent = ordered ? "Print ordered list" : "Print missing list";
    el("export-message").textContent = "";
  });
  async function outputList(print: boolean) {
    const all = scopeSelect.value === "all";
    const selectedId = master.currentId();
    const scope = controller.restoreScope();
    const status = positionList.value === "ordered" ? "ordered" : "missing";
    const lists: BinderList[] = [];
    exportButton.disabled = printButton.disabled = true;
    const message = el("export-message");
    message.textContent = `Preparing ${status} list…`;
    try {
      if ((all || !selectedId) && nationalEnabled(snapshot.state)) {
        lists.push({ name: "National Pokédex", setName: "", settings: snapshot.state.settings,
          rows: nationalRows(species, snapshot.state, status) });
      }
      if (all || selectedId) lists.push(...await master.positionLists(all ? null : selectedId, status));
      if (!lists.length) throw new Error("Choose an active binder first.");
      if (controller.restoreScope() !== scope || status !== positionList.value || all !== (scopeSelect.value === "all") || (!all && selectedId !== master.currentId())) {
        throw new Error("The collection selection changed. Request the list again.");
      }
      if (print) printLists(lists, all, status);
      else {
        const text = all ? combinedCsv(lists) : selectedId ? setListCsv(lists[0].rows) : nationalCsv(lists[0].rows);
        const filename = all ? "all-binders" : selectedId ? lists[0].name : "pokedex";
        download(text, filename + "-" + status + ".csv", "text/csv;charset=utf-8");
      }
      message.textContent = "";
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : "The card list could not load. Try again.";
    } finally {
      exportButton.disabled = printButton.disabled = false;
    }
  }
  exportButton.addEventListener("click", () => void outputList(false));
  printButton.addEventListener("click", () => void outputList(true));
  window.addEventListener("pagehide", event => {
    dashboard.leave();
    if (!event.persisted) { master.close(); controller.stop(); }
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    if (!el("buy-cards-workspace").hidden) dashboard.enter();
    void controller.sync();
  });
  initializeUtilityUpdate(() => {
    if (document.querySelector("dialog[open]")) return "Finish or close the current binder dialog before updating.";
    if (pendingActions || master.hasPendingEdits() || sharing.hasPendingChanges()) return "Wait for the binder to finish its current action before updating.";
    if (snapshot.storageWarning) return "Your binder couldn’t be saved on this device. Export a backup before leaving this page.";
    return stockAlerts.updateBlocker();
  });
}

void initialize().catch(error => {
  el("scan-open").hidden = false;
  el("scan-dialog").dataset.phase = "load-error";
  el("scan-status").textContent = "The binder could not load. Reload it to open the scanner.";
  reportFailure(new Error("Binder initialization failed"), "binder.start");
  el("dex-app").setAttribute("aria-busy", "false");
  el("dex-status").textContent = "Binder could not start";
  el("buy-cards-status").textContent = "The binder couldn’t load. Reload to try again.";
  el("dex-warning").textContent = error instanceof Error ? error.message : "Reload to try again. Your saved collection is safe.";
  el("dex-warning").hidden = false;
});
