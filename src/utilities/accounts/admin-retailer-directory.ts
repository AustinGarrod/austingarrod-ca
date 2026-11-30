import { requestUtilityAdmin } from "../../../packages/accounts/client";
import { facts, item, saveTable } from "./admin-save-table";

interface Store {
  host: string;
  hosts: string[];
  country: string;
  provider?: string;
  history?: string;
  recommended?: boolean;
}
interface Lead {
  name: string;
  host: string;
  country: string;
  status: "qualified" | "existing" | "alternate" | "deferred";
  reason: string;
  sourceUrl: string;
  snapcasterName?: string;
  sample?: { set: string; number: string; variant: string; url: string; available: boolean };
}
interface Directory {
  retailers: Record<string, Store>;
  discovery: { checkedOn: string; sources: { name: string; url: string }[]; candidates: Lead[] };
}
const labels = { qualified: "Qualified", existing: "Previously supported", alternate: "Alternate storefront", deferred: "Deferred" };
const provider = (store: Store) => store.provider === "woocommerce" ? "WooCommerce" : "Shopify";
const retention = (store: Store) => (store.history ?? (provider(store) === "Shopify" ? "full" : "metadata")) === "full"
  ? "Full product data" : "Lookup metadata";
const hostKey = (host: string) => host.toLowerCase().replace(/^www\./, "");

function sourceLink(label: string, url: string): HTMLElement {
  const link = item("a", label, "admin-link");
  try {
    if (new URL(url).protocol !== "https:") return item("span", label);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  } catch {
    return item("span", label);
  }
}

function renderDirectory(container: HTMLElement, data: Directory) {
  const { discovery, retailers } = data;
  const details = item("div");
  const tabs = item("label", "View");
  const choice = item("select");
  choice.append(new Option(`Live stores (${Object.keys(retailers).length})`, "live"),
    new Option(`Discovery results (${discovery.candidates.length})`, "discovery"));
  tabs.append(choice);
  const toolbar = item("div", "", "admin-record-controls");
  toolbar.append(tabs);
  const table = item("div");
  const byHost = new Map(Object.values(retailers).flatMap(store => store.hosts.map(host => [hostKey(host), store] as const)));
  const byLead = new Map(discovery.candidates.map(lead => [hostKey(lead.host), lead] as const));

  function inspect(name: string, store?: Store, lead?: Lead) {
    const heading = item("h3", name);
    heading.tabIndex = -1;
    const entries: Array<[string, string]> = [["Country", store?.country ?? lead!.country]];
    if (store) entries.push(["Storefront", store.host], ["Accepted hosts", store.hosts.join(", ")],
      ["Platform", provider(store)], ["Archive policy", retention(store)], ["Default lookup", store.recommended ? "Recommended" : "Available"]);
    if (lead) entries.push(["Qualification", labels[lead.status]], ["Checked on", discovery.checkedOn], ["Outcome", lead.reason]);
    if (lead?.snapcasterName) entries.push(["Snapcaster entry", lead.snapcasterName]);
    if (lead?.sample) entries.push(["Sample printing", `${lead.sample.set} #${lead.sample.number} · ${lead.sample.variant}`],
      ["At qualification", lead.sample.available ? "In stock" : "Out of stock"]);
    const links = item("div", "", "admin-actions");
    if (store) links.append(sourceLink("Storefront", "https://" + store.host));
    if (lead) links.append(sourceLink("Research source", lead.sourceUrl));
    if (lead?.sample) links.append(sourceLink("Sample listing", lead.sample.url));
    details.replaceChildren(heading, facts(entries), links);
    heading.focus();
  }

  function draw() {
    details.replaceChildren();
    const live = choice.value === "live";
    const rows = live
      ? Object.entries(retailers).map(([name, store]) => ({ cells: [name, store.host, store.country, retention(store), store.recommended ? "Recommended" : "Available"],
          group: provider(store), action: { label: "Inspect " + name,
            open: () => inspect(name, store, byLead.get(hostKey(store.host))) } }))
      : discovery.candidates.map(lead => ({ cells: [lead.name, lead.host, lead.country, lead.reason], group: labels[lead.status],
          action: { label: "Inspect " + lead.name, open: () => inspect(lead.name, byHost.get(hostKey(lead.host)), lead) } }));
    table.replaceChildren(saveTable({ title: live ? "Live retailers" : "Store discovery", search: "Search retailers",
      columns: ["Retailer", "Host", "Country", ...(live ? ["Archive policy", "Default lookup"] : ["Outcome"])], rows,
      filter: { label: live ? "Platform" : "Qualification", choices: [...new Set(rows.map(row => row.group))].sort() },
      empty: "No stores are listed." }));
  }
  choice.addEventListener("change", draw);
  const sources = item("div", "", "admin-actions");
  for (const source of discovery.sources) sources.append(sourceLink(source.name, source.url));
  container.replaceChildren(item("p", `Discovery checked on ${discovery.checkedOn}.`), sources, toolbar, table, details);
  draw();
}

export function createRetailerDirectory(owner: () => string | undefined, handleAccess: (error: unknown) => boolean) {
  const panel = document.querySelector<HTMLDetailsElement>("#admin-retailer-directory")!;
  const content = document.getElementById("admin-retailer-directory-content")!;
  const status = document.getElementById("admin-retailer-directory-status")!;
  const retry = document.querySelector<HTMLButtonElement>("#admin-retailer-directory-retry")!;
  let generation = 0, loaded = false, loading = false;
  async function load() {
    const account = owner(), ticket = generation;
    if (!panel.open || !account || loaded || loading) return;
    loading = true;
    retry.hidden = true;
    status.textContent = "Loading retailers…";
    try {
      const result = await requestUtilityAdmin<Directory>(account, "retailer-directory");
      if (ticket !== generation || owner() !== account) return;
      renderDirectory(content, result);
      loaded = true;
      status.textContent = "";
    } catch (error) {
      if (ticket !== generation || handleAccess(error)) return;
      status.textContent = "The retailer directory could not be loaded.";
      retry.hidden = false;
    } finally {
      if (ticket === generation) loading = false;
    }
  }
  function clear() {
    generation++;
    loaded = loading = false;
    retry.hidden = true;
    status.textContent = "";
    content.replaceChildren();
  }
  panel.addEventListener("toggle", () => { if (panel.open) void load(); });
  retry.addEventListener("click", () => void load());
  return {
    reset() { clear(); panel.open = false; },
    refresh() { clear(); if (panel.open) void load(); },
  };
}
