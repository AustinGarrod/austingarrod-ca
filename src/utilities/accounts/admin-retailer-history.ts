import { requestUtilityAdmin } from "../../../packages/accounts/client";
import { facts, item } from "./admin-save-table";

interface HistoryRow {
  id: number; retailer: string; host: string; observedAt: string; provider: string;
  operation: string; http_status: number; outcome: string; hasPayload: boolean;
}
interface ArchiveHealth {
  lastFailure: { at: string; host: string; category: "database" | "encoding" | "storage" } | null;
}
interface HistoryPage {
  summary: ArchiveHealth & { observations: number; payloads: number; compressedBytes: number; databaseBytes: number; latest: string | null; backupCount: number; lastBackup: string | null };
  stores: { host: string; name: string }[]; rows: HistoryRow[]; next: number | null;
}
interface Observation {
  id: number; retailer: string; host: string; observedAt: string; provider: string; operation: string;
  httpStatus: number; outcome: string; requestJson: string; historyPolicy: string | null; retryAfter: string | null;
  retryAt: string | null; payloadBytes: number | null; digest: string | null; payloadJson: string | null;
}

const outcomeLabels: Record<string, string> = {
  ok: "Successful", partial: "Partial response", rate_limited: "Rate limited", http_error: "HTTP error",
  transport_error: "Connection error", invalid_response: "Invalid response", incomplete_response: "Incomplete response",
};
const count = new Intl.NumberFormat();
const timestamp = (value: string) => new Date(value).toISOString().replace("T", " ").replace(".000Z", " UTC");
function failureFact({ lastFailure }: ArchiveHealth): [string, string] {
  const categories = { database: "Database error", encoding: "Data encoding error", storage: "Archive storage error" };
  return ["Latest archive write failure", lastFailure ? [timestamp(lastFailure.at), lastFailure.host, categories[lastFailure.category]].join(" · ")
    : "None recorded"];
}
const bytes = (value: number) => value < 1024 ? count.format(value) + " bytes"
  : value < 1024 * 1024 ? count.format(Math.round(value / 1024)) + " KiB"
    : count.format(Math.round(value / (1024 * 1024) * 10) / 10) + " MiB";
const node = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById("admin-history-" + id) as T;

export function attachRetailerHistory(operator: () => string | undefined, accessError: (error: unknown) => boolean,
  errorText: (error: unknown) => string) {
  const form = node<HTMLFormElement>("filters");
  const store = form.elements.namedItem("host") as HTMLSelectElement;
  const controls = node("content"), rows = node("rows"), status = node("status"), detail = node("detail");
  const previous = node<HTMLButtonElement>("previous"), next = node<HTMLButtonElement>("next"), open = node<HTMLButtonElement>("open");
  let query: Record<string, string> = {}, cursors = [0], nextCursor: number | null = null;
  let listingGeneration = 0, detailGeneration = 0, activeRow: HTMLButtonElement | undefined;

  function closeDetails() {
    detailGeneration++;
    detail.hidden = true;
    node("data").replaceChildren();
    node("title").textContent = "Observation details";
    node("detail-status").textContent = "";
    activeRow = undefined;
  }

  async function inspect(id: number, trigger: HTMLButtonElement) {
    const account = operator();
    if (!account) return;
    closeDetails();
    const generation = detailGeneration;
    activeRow = trigger;
    detail.hidden = false;
    node("detail-status").textContent = "Loading observation…";
    node("title").focus();
    try {
      const result = await requestUtilityAdmin<Observation>(account, "retailer-observation", { id });
      if (generation !== detailGeneration || operator() !== account) return;
      node("title").textContent = result.retailer + " · observation " + result.id;
      node("detail-status").textContent = "";
      const fields: [string, string][] = [
        ["Observed", timestamp(result.observedAt)], ["Store", result.host], ["Source", result.provider],
        ["Operation", result.operation], ["HTTP status", result.httpStatus ? String(result.httpStatus) : "No response"],
        ["Outcome", outcomeLabels[result.outcome] ?? result.outcome],
        ["Retention", result.historyPolicy === "full" ? "Public product data" : result.historyPolicy === "metadata"
          ? "Lookup metadata only" : "Policy was not recorded"],
      ];
      if (result.retryAt) fields.push(["Retry permitted", timestamp(result.retryAt)]);
      if (result.retryAfter) fields.push(["Store retry instruction", result.retryAfter]);
      if (result.digest) fields.push(["Payload SHA-256", result.digest], ["Uncompressed payload", bytes(result.payloadBytes!)]);
      const content = node("data");
      content.append(facts(fields), item("h4", "Lookup parameters"), item("pre", result.requestJson));
      content.append(item("h4", "Archived product data"));
      if (result.payloadJson !== null) content.append(item("pre", result.payloadJson));
      else content.append(item("p", result.historyPolicy === "metadata" ? "This source retains lookup metadata only."
        : "This observation has no stored product response."));
    } catch (error) {
      if (generation === detailGeneration && !accessError(error)) node("detail-status").textContent = errorText(error);
    }
  }

  async function load() {
    const account = operator();
    if (!account) return;
    const generation = ++listingGeneration;
    closeDetails();
    rows.replaceChildren();
    node("summary").replaceChildren();
    previous.hidden = next.hidden = true;
    controls.hidden = false;
    open.setAttribute("aria-expanded", "true");
    open.textContent = "Refresh history";
    status.textContent = "Loading observations…";
    try {
      const page = await requestUtilityAdmin<HistoryPage>(account, "retailer-history", { ...query, before: cursors.at(-1) });
      if (generation !== listingGeneration || operator() !== account) return;
      const summary = page.summary;
      node("summary").replaceChildren(facts([
        ["Observations", count.format(summary.observations)], ["Distinct payloads", count.format(summary.payloads)],
        ["Compressed payloads", bytes(summary.compressedBytes)], ["Database and write-ahead log", bytes(summary.databaseBytes)],
        ["Latest observation", summary.latest ? timestamp(summary.latest) : "None recorded"],
        failureFact(summary),
        ["Rotating backups", count.format(summary.backupCount) + " of 7"], ["Latest backup", summary.lastBackup ? timestamp(summary.lastBackup) : "None found"],
      ]));
      store.replaceChildren(new Option("All observed retailers", ""), ...page.stores.map(s => new Option(s.name, s.host)));
      store.value = query.host ?? "";
      for (const row of page.rows) {
        const li = item("li"), description = item("div"), button = item("button", "Inspect", "admin-link");
        description.append(item("strong", row.retailer), item("p", timestamp(row.observedAt) + " · " + row.operation + " · "
          + (outcomeLabels[row.outcome] ?? row.outcome) + (row.http_status ? " · HTTP " + row.http_status : ""), "admin-record-meta"));
        button.type = "button";
        button.setAttribute("aria-label", "Inspect observation " + row.id + " from " + row.retailer);
        button.addEventListener("click", () => void inspect(row.id, button));
        li.append(description, button);
        rows.append(li);
      }
      nextCursor = page.next;
      previous.hidden = cursors.length < 2;
      next.hidden = nextCursor === null;
      status.textContent = page.rows.length ? "Page " + cursors.length + " · " + count.format(page.rows.length) + " observations"
        : "No observations match these filters.";
    } catch (error) {
      if (generation !== listingGeneration || operator() !== account || accessError(error)) return;
      status.textContent = errorText(error);
      // The marker has its own private store and remains readable if SQLite is offline.
      try {
        const health = await requestUtilityAdmin<ArchiveHealth>(account, "retailer-archive-health");
        if (generation === listingGeneration && operator() === account) node("summary").replaceChildren(facts([failureFact(health)]));
      } catch (healthError) {
        if (generation === listingGeneration && operator() === account && !accessError(healthError)) {
          node("summary").textContent = "Archive health is unavailable.";
        }
      }
    }
  }

  open.addEventListener("click", () => void load());
  form.addEventListener("submit", event => {
    event.preventDefault();
    query = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, String(value)]));
    cursors = [0];
    void load();
  });
  previous.addEventListener("click", () => { if (cursors.length > 1) { cursors.pop(); void load(); } });
  next.addEventListener("click", () => { if (nextCursor !== null) { cursors.push(nextCursor); void load(); } });
  node("close").addEventListener("click", () => { const trigger = activeRow; closeDetails(); trigger?.focus(); });
  return function reset() {
    listingGeneration++;
    closeDetails();
    query = {};
    cursors = [0];
    nextCursor = null;
    controls.hidden = true;
    open.textContent = "Browse history";
    open.setAttribute("aria-expanded", "false");
    form.reset();
    store.replaceChildren(new Option("All observed retailers", ""));
    rows.replaceChildren();
    node("summary").replaceChildren();
    status.textContent = "";
  };
}
