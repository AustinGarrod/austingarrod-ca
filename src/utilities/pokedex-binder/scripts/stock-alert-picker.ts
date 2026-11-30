import type { BinderStockCard, BinderStockSelection } from "../../../../packages/accounts/client";
import { matchesBuyingEntry } from "../lib/pricing";

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById("stock-alerts-" + id) as T;
const pageSize = 24;

export function createStockAlertPicker(fetchCards: () => Promise<BinderStockCard[]>) {
  const all = element<HTMLInputElement>("all"), selected = element<HTMLInputElement>("selected");
  const picker = element("picker"), search = element<HTMLInputElement>("card-search"), chosenOnly = element<HTMLInputElement>("chosen-only");
  const status = element("card-status"), count = element("selection-count"), retry = element<HTMLButtonElement>("card-retry");
  const results = element("card-results"), list = element("card-list"), pages = element("pages"), pageLabel = element("page");
  const add = element<HTMLButtonElement>("select-results"), remove = element<HTMLButtonElement>("clear-results");
  const prev = element<HTMLButtonElement>("prev"), next = element<HTMLButtonElement>("next");
  let choices: BinderStockCard[] | undefined, matches: BinderStockCard[] = [];
  let keys = new Set<string>(), page = 0, generation = 0, loading = false, reconcile = false;

  function draw() {
    picker.hidden = !selected.checked;
    count.textContent = keys.size ? keys.size + (keys.size === 1 ? " card selected." : " cards selected.")
      : "No cards selected. Emails are paused in Selected cards mode.";
    results.hidden = !choices;
    if (!choices) return;
    const query = search.value.trim();
    matches = choices.filter(card => (!chosenOnly.checked || keys.has(card.key)) && (!query || matchesBuyingEntry({ target: card }, query)));
    const pageCount = Math.ceil(matches.length / pageSize);
    page = Math.min(page, Math.max(0, pageCount - 1));
    pages.hidden = pageCount <= 1;
    pageLabel.textContent = `Page ${page + 1} of ${pageCount}`;
    prev.disabled = page === 0;
    next.disabled = page + 1 >= pageCount;
    add.disabled = !matches.some(card => card.missing && !keys.has(card.key));
    remove.disabled = !matches.some(card => keys.has(card.key));
    status.textContent = matches.length ? `${matches.length} ${matches.length === 1 ? "result" : "results"}`
      : choices.length ? "No cards match these filters." : "Your synced set binders have no eligible missing cards.";
    const lines = matches.slice(page * pageSize, (page + 1) * pageSize).map(card => {
      const label = document.createElement("label"), input = document.createElement("input");
      const text = document.createElement("span"), details = document.createElement("small");
      label.className = "dex-stock-alert-store";
      input.type = "checkbox";
      input.value = card.key;
      input.checked = keys.has(card.key);
      text.textContent = card.name;
      details.textContent = [card.setName, "#" + card.number, card.finish].join(" · ") + (card.missing ? "" : " · No longer missing");
      text.append(details);
      label.append(input, text);
      return label;
    });
    list.replaceChildren(...lines);
  }

  async function load() {
    if (choices || loading || (!selected.checked && !reconcile)) return;
    const ticket = ++generation;
    loading = true;
    retry.hidden = true;
    status.textContent = "Loading cards from your synced set binders…";
    try {
      const cards = await fetchCards();
      if (ticket !== generation) return;
      choices = cards;
      if (reconcile) keys = new Set(cards.filter(card => keys.has(card.key)).map(card => card.key));
      reconcile = false;
      draw();
    } catch {
      if (ticket !== generation) return;
      status.textContent = "Couldn’t load your binder cards.";
      retry.hidden = false;
    } finally {
      if (ticket === generation) loading = false;
    }
  }
  function reset() {
    generation++;
    choices = undefined;
    matches = [];
    keys = new Set();
    loading = false;
    reconcile = false;
    page = 0;
    search.value = "";
    chosenOnly.checked = selected.checked = false;
    all.checked = true;
    retry.hidden = true;
    status.textContent = "";
    list.replaceChildren();
    draw();
  }
  function changeScope() { draw(); void load(); }
  all.addEventListener("change", changeScope);
  selected.addEventListener("change", changeScope);
  search.addEventListener("input", () => { page = 0; draw(); });
  chosenOnly.addEventListener("change", () => { page = 0; draw(); });
  retry.addEventListener("click", () => void load());
  prev.addEventListener("click", () => { page--; draw(); });
  next.addEventListener("click", () => { page++; draw(); });
  add.addEventListener("click", () => { for (const card of matches) if (card.missing) keys.add(card.key); draw(); });
  remove.addEventListener("click", () => { for (const card of matches) keys.delete(card.key); draw(); });
  list.addEventListener("change", event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input.checked) keys.add(input.value);
    else keys.delete(input.value);
    const previousIndex = [...list.querySelectorAll("input")].indexOf(input);
    draw();
    const inputs = [...list.querySelectorAll("input")];
    const nextFocus = inputs.find(item => item.value === input.value) ?? inputs[Math.min(previousIndex, inputs.length - 1)] ?? search;
    nextFocus.focus({ preventScroll: true });
  });
  return {
    reset,
    reload() { choices = undefined; loading = false; reconcile = true; draw(); void load(); },
    show(selection?: BinderStockSelection) {
      selected.checked = selection?.mode === "selected";
      all.checked = !selected.checked;
      keys = new Set(selection?.slots);
      changeScope();
    },
    value(): BinderStockSelection { return { mode: selected.checked ? "selected" : "all", slots: [...keys].sort() }; },
    changed(original?: BinderStockSelection) {
      return selected.checked !== (original?.mode === "selected") || keys.size !== (original?.slots.length ?? 0)
        || !!original?.slots.some(key => !keys.has(key));
    },
  };
}
