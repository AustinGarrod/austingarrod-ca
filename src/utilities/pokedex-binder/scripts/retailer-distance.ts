import type { BuyingStore } from "../lib/buying-offers";
import { orderStores, retailerSearch, storeDistances, storeLocation, storeOptionTitle, storePlaces, type StoreDistances } from "../lib/retailer-locations";

// Keep all branches readable in the closed control without changing the native menu.
export function showSelectedStore(select: HTMLSelectElement, detail: HTMLElement,
  { distances, summary }: { distances?: StoreDistances; summary?: string } = {}) {
  const shop = select.value as BuyingStore;
  const location = shop ? storeLocation(shop, distances?.get(shop)) : "";
  const label = select.selectedOptions[0]?.text ?? "";
  const name = detail.previousElementSibling!;
  const title = shop ? storeOptionTitle(shop, summary) : "";
  if (name.textContent !== title) name.textContent = title;
  if (detail.textContent !== location) detail.textContent = location;
  detail.hidden = !location;
  const complete = label.endsWith(location);
  detail.classList.toggle("dex-store-short", complete && label.length <= 42);
  if (complete) select.removeAttribute("aria-describedby");
  else select.setAttribute("aria-describedby", detail.id);
}

// One opt-in controls all three store pickers for the current Binder session.
export function createRetailerDistanceSort(updateFilter: (distances?: StoreDistances) => void) {
  let distances: StoreDistances | undefined;
  let pending = false, generation = 0;
  const controls = [...document.querySelectorAll<HTMLElement>("[data-store-sort]")].map(control => {
    const button = control.querySelector("button")!;
    const status = control.querySelector<HTMLElement>('[role="status"]')!;
    return { button, status, hint: status.textContent };
  });
  const lists = [...document.querySelectorAll<HTMLElement>("[data-store-list]")].map(list => {
    const rows = new Map([...list.querySelectorAll<HTMLElement>("[data-store-row]")].map(row =>
      [row.dataset.storeRow as BuyingStore, row] as const));
    // A match can be a secondary branch. Restore manual disclosures after clearing the search.
    const search = list.parentElement!.querySelector<HTMLInputElement>(".dex-store-search input")!;
    const branches = [...list.querySelectorAll<HTMLDetailsElement>(".dex-store-branches")];
    let expanded: Set<HTMLDetailsElement> | undefined;
    function showMatches() {
      if (search.value.trim()) {
        expanded ??= new Set(branches.filter(item => item.open));
        const matches = retailerSearch(search.value);
        const primaryMatches = retailerSearch(search.value, { primaryOnly: true, distances });
        for (const item of branches) {
          const store = item.closest<HTMLElement>("[data-store-row]")!.dataset.storeRow as BuyingStore;
          item.open = expanded.has(item) || (matches(store) && !primaryMatches(store));
        }
      } else if (expanded) {
        for (const item of branches) item.open = expanded.has(item);
        expanded = undefined;
      }
    }
    search.addEventListener("input", showMatches);
    return { list, rows, initial: [...rows.keys()], showMatches };
  });

  function message(text?: string, busy = false) {
    pending = busy;
    for (const { button, status, hint } of controls) {
      // Keep keyboard focus on the toggle while the browser asks for permission.
      if (busy) button.setAttribute("aria-disabled", "true");
      else button.removeAttribute("aria-disabled");
      button.setAttribute("aria-pressed", String(!!distances));
      button.title = distances ? "Restore original order" : "Sort by distance using your location once";
      status.classList.toggle("sr-only", !!distances || !text);
      status.textContent = text ?? hint;
    }
  }

  function apply(next?: StoreDistances) {
    distances = next;
    const focused = document.activeElement;
    for (const { list, rows, initial, showMatches } of lists) {
      list.toggleAttribute("data-nearest", !!distances);
      // Move the original controls so hidden rows, unsaved choices and alert limits survive.
      for (const store of orderStores(initial, distances)) {
        const row = rows.get(store)!;
        const nearest = distances?.get(store);
        const { place, others, distance } = storePlaces(store, nearest);
        row.querySelector<HTMLElement>("[data-store-location]")!.textContent = place;
        row.querySelectorAll<HTMLElement>("[data-store-others] > span").forEach((city, i) => {
          city.textContent = others[i];
        });
        const metric = row.querySelector<HTMLElement>("[data-store-distance]")!;
        metric.textContent = distances ? distance || "—" : "";
        if (nearest?.location.cityOnly) {
          const note = document.createElement("span");
          note.textContent = "to city";
          metric.append(note);
        }
        list.append(row);
      }
      showMatches();
      list.scrollTop = 0;
    }
    if (focused instanceof HTMLElement && focused.closest("[data-store-row]")) focused.focus();
    updateFilter(distances);
    message(distances ? "Approximate straight-line distances. Select again to restore the original order." : undefined);
  }

  function reset() {
    generation++;
    if (distances) apply();
    else message();
  }

  function toggle() {
    if (pending) return;
    if (distances) return reset();
    if (!navigator.geolocation) return message("Location is unavailable in this browser. You can still choose stores.");
    const request = ++generation;
    message("Finding your location…", true);
    const failed = (error?: GeolocationPositionError) => {
      if (request !== generation) return;
      message(error?.code === 1 ? "Location access is off. Allow it in your browser to sort by distance."
        : "Couldn’t get your location. You can try again or keep the current order.");
    };
    try {
      navigator.geolocation.getCurrentPosition(({ coords }) => {
        if (request !== generation) return;
        apply(storeDistances({ lat: coords.latitude, lng: coords.longitude }));
      }, failed, { enableHighAccuracy: false, timeout: 10_000 });
    } catch {
      failed();
    }
  }

  for (const { button } of controls) button.addEventListener("click", toggle);
  window.addEventListener("pagehide", reset);
  return { reset };
}
