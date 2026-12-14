import { initializeUtilityUpdate } from "../utility-update";
import { cached, corrected, refresh, version, type Catalogue } from "./catalog";
import { Favourites } from "./favourites";
import { layerNames, ontarioExtent, within, zoneBounds, zoneKind } from "./geo";
import { defaults, type Activity, type Filters } from "./library";
import { fieldMap } from "./map";
import { ontarioToday, zoneName, type Query, type Status } from "./model";
import { Offline } from "./offline";
import { referenceSources, roadSources, trailSources, reliefSources, type ReferenceLayer } from "./reference";
import { Places, pointPlace, type Place } from "./places";
import { mapLegend, official, results } from "./results";
import { maxAge, Rulebook, validDate } from "./rules";
import { button, choice, disclosure, div, element, errorText, external, fine, get, title } from "./ui";

type Tab = "explore" | "saved" | "offline" | "about";
/** The file preview contains the public, unreviewed guide only. It never contacts an account. */
export function startOutdoors(file?: {
  catalogue: Catalogue;
  worker: string;
  reference: ReferenceLayer;
  roads: ArrayBuffer;
  trails: ArrayBuffer;
  relief: ArrayBuffer;
}) {
  const app = get("outdoors"),
    scroll = get("od-scroll"),
    search = get<HTMLInputElement>("od-search"),
    suggestions = get("od-suggestions"),
    date = get<HTMLInputElement>("od-date"),
    zones = get<HTMLSelectElement>("od-zone"),
    species = get<HTMLSelectElement>("od-species"),
    licence = get<HTMLSelectElement>("od-licence"),
    residency = get<HTMLSelectElement>("od-residency"),
    active = get<HTMLInputElement>("od-active"),
    expand = get<HTMLButtonElement>("od-expand");
  const tabs = Array.from(app.querySelectorAll<HTMLButtonElement>("[data-tab]"));
  const markers = ["showWaters", "showAccess", "showParks"] as const;
  const layers = ["roads", "trails", "relief", "algonquin"] as const;
  const menu = get("od-layer-list"),
    layerToggle = get<HTMLButtonElement>("od-layers");
  let tab: Tab = "explore",
    data: Catalogue | undefined,
    places: Places | undefined,
    place: Place | undefined;
  let filters = { ...defaults },
    zone = "",
    day = ontarioToday(),
    today = true,
    stored = false,
    loading = false;
  let states: Record<string, Status> = {},
    timing = 0,
    lastAttempt = 0,
    storageFailed = false,
    nextExpiry = Infinity,
    lastDraw = 0;
  let previousFilters = JSON.stringify(null);
  const narrow = matchMedia("(max-width: 800px)");
  const channel =
    !file && "BroadcastChannel" in window ? new BroadcastChannel("ontario-outdoors:catalogue") : undefined;
  const announce = (text: string) => {
    get("od-announce").textContent = text;
  };
  function notify(message: string) {
    const el = get("od-feedback");
    el.hidden = !message;
    el.textContent = message;
    if (message) el.append(button("Dismiss", () => notify(""), "od-link"));
  }
  function mapNote(message: string) {
    const el = get("od-map-note");
    el.hidden = !message;
    el.textContent = message;
    if (message) el.append(button("Dismiss", () => mapNote(""), "od-link"));
  }

  function full(on: boolean) {
    app.classList.toggle("od-full", on);
    expand.setAttribute("aria-expanded", String(on));
    expand.setAttribute("aria-label", on ? "Show map" : "Expand guide");
  }
  expand.onclick = () => full(!app.classList.contains("od-full"));
  const map = fieldMap(
    get("od-canvas"),
    (p, key) => {
      const object = key && places?.all.get(key);
      if (object) choose(object);
      else if (within(p, ontarioExtent)) choose(pointPlace(p), false);
      else mapNote("Select a point in Ontario.");
    },
    mapNote,
    file?.worker,
  );
  const offline = new Offline(
    () => {
      if (tab === "offline") display();
      redrawMap();
    },
    (bounds) => {
      full(false);
      map.frame(bounds);
    },
    () => void update(true),
    file?.reference,
    file?.roads,
    file?.trails,
    file?.relief,
  );
  const favourites = new Favourites(
    (next) => {
      if (next !== undefined) {
        const stamp = JSON.stringify(next);
        if (stamp !== previousFilters || (next && stamp !== JSON.stringify(filters))) {
          previousFilters = stamp;
          if (!next || filters.activity !== next.activity) {
            zone = "";
            place = undefined;
          }
          filters = { ...(next ?? defaults) };
          if (!next) {
            day = ontarioToday();
            today = true;
          }
        }
        render();
      } else if (tab === "saved" && !get("od-saved").querySelector("form:focus-within")) display();
    },
    notify,
    () => switchTab("saved"),
  );
  if (!file)
    initializeUtilityUpdate(() =>
      offline.busy()
        ? "Pause the map download before updating."
        : favourites.busy()
          ? "Finish syncing your favourites before updating."
          : null,
    );

  function setFilters(patch: Partial<Filters>) {
    filters = { ...filters, ...patch };
    favourites.filters(patch);
    render();
  }
  function redrawMap() {
    if (!data || !places) return;
    const haveGeometry = data.boundaries.some((f) => f.properties.kind === zoneKind(filters.activity));
    const packs = offline.visible(filters.contours);
    const detail = offline.algonquin.visible();
    for (const key of markers) {
      const input = get<HTMLInputElement>("od-" + key);
      input.checked = filters[key];
      input.parentElement!.hidden = filters.activity !== "fishing" && key !== "showParks";
    }
    for (const key of layers) {
      const input = get<HTMLInputElement>("od-visible-" + key);
      input.parentElement!.hidden = !offline[key].layer;
      input.checked = !!offline[key].visible();
    }
    const osm = !!detail || packs.some((p) => p.kind === "base");
    get("od-base-credit").hidden = !osm;
    get("od-overview-credit").hidden = osm;
    map.update({
      data,
      detail,
      relief: offline.relief.visible(),
      roads: offline.roads.visible(),
      trails: offline.trails.visible(),
      selectedTrail: offline.trails.selected,
      zone,
      activity: filters.activity,
      status: states,
      point: place?.point,
      showWaters: filters.showWaters,
      showAccess: filters.showAccess,
      showParks: filters.showParks,
      labels: haveGeometry ? places.zoneLabels[filters.activity] : places.labels[filters.activity],
      packs,
    });
    get("od-legend").replaceChildren(mapLegend(data.boundaries, filters.activity, states, places.book));
  }
  function showControls(book: Rulebook) {
    const fishing = filters.activity === "fishing";
    get("od-fishing").setAttribute("aria-pressed", String(fishing));
    get("od-hunting").setAttribute("aria-pressed", String(!fishing));
    get("od-zone-label").textContent = fishing ? "Fishing zone" : "Wildlife unit";
    const units = book.units[filters.activity],
      animals = book.species[filters.activity];
    if (!units.includes(zone)) zone = "";
    if (filters.species && !animals.has(filters.species)) filters = { ...filters, species: "" };
    if (zones.dataset.activity !== filters.activity || zones.dataset.edition !== data?.edition) {
      zones.replaceChildren(
        new Option(fishing ? "All zones" : "All units", ""),
        ...units.map((c) => new Option(zoneName(filters.activity, c), c)),
      );
      species.replaceChildren(
        new Option("All species", ""),
        ...[...animals].map(([id, name]) => new Option(name, id)),
      );
      zones.dataset.activity = filters.activity;
      zones.dataset.edition = data?.edition;
    }
    zones.value = zone;
    species.value = filters.species;
    const saved = get("od-species-save");
    saved.replaceChildren();
    saved.hidden = !filters.species;
    if (filters.species) saved.append(favourites.save("species", filters.species, animals.get(filters.species)!));
    if (today) day = ontarioToday(new Date(), place?.point);
    date.value = day;
    get("od-licence-label").hidden = !fishing;
    licence.value = filters.licence;
    residency.value = filters.residency;
    active.checked = filters.onlyActive;
    get("od-options-label").textContent = [
      ...(fishing ? [licence.selectedOptions[0].text] : []),
      residency.selectedOptions[0].text,
      filters.onlyActive ? "Dates in season" : "All dates",
    ].join(" · ");
  }
  function about(book: Rulebook) {
    const back = button("Back to guide", () => switchTab("explore"), "od-link");
    const counts = book.data.authorities.reduce<Record<string, number>>((v, t) => {
      v[t.kind] = (v[t.kind] ?? 0) + 1;
      return v;
    }, {});
    return div(
      "od-content",
      back,
      title("Coverage and sources"),
      element(
        "p",
        "",
        "This preview is a planning aid. Legal descriptions and current official notices take precedence.",
      ),
      fine(
        book.units.fishing.length +
          " fishing zones · " +
          book.units.hunting.length +
          " wildlife units and subunits · " +
          book.waters.size.toLocaleString("en-CA") +
          " water identifiers",
      ),
      fine(
        "Directory · " +
          (counts.upper + counts.municipality) +
          " municipalities, " +
          counts.park +
          " provincial parks and " +
          counts.reserve +
          " conservation reserves. A directory entry does not confirm all local rules are on file.",
      ),
      element("h3", "od-heading", "Map coverage"),
      ...(data?.atlas.layers.length
        ? [
            fine(
              data.atlas.layers.some((l) => l.marginMetres)
                ? "Simplified outlines can omit small islands and shift shorelines. Check the official boundary before you go."
                : "Use the official description at boundaries.",
            ),
            disclosure(
              "Map layers on this device (" + data.atlas.layers.length + ")",
              ...data.atlas.layers.map((l) =>
                div(
                  "od-source",
                  element("strong", "", layerNames[l.kind]),
                  fine(
                    l.features +
                      " mapped features" +
                      (l.marginMetres
                        ? " · Within " + l.marginMetres + " m of a boundary, the guide flags uncertainty."
                        : ""),
                  ),
                  ...(l.url ? [external("Original source", l.url)] : []),
                  ...(l.via ? [external("Map extract", l.via)] : []),
                ),
              ),
            ),
            ...[...new Set(data.atlas.layers.map((l) => l.credit).filter((s): s is string => !!s))].map(fine),
          ]
        : [
            fine(
              "Boundary layers are not installed. Use the numbered list and confirm the legal area on the official map.",
            ),
          ]),
      fine(
        "Water and park symbols are reference points. Nearby places may have different restrictions. This map is unsuitable for navigation.",
      ),
      fine(
        "Blue dots mark waters, green dots mark parks and protected areas, and orange dots mark launches and shore access. Access information may be incomplete or out of date.",
      ),
      external(
        book.data.access.sites.length.toLocaleString("en-CA") + " mapped access points · Ontario extract",
        book.data.access.via,
      ),
      ...[
        ...new Map(offline.visible(filters.contours).map((p) => [p.attribution + " " + p.license, p])).values(),
      ].map((p) => external(p.attribution, p.license)),
      external("© OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"),
      fine("Algonquin water and trail reference · Adapted from OpenStreetMap under the Open Database Licence."),
      referenceSources(offline.algonquin.layer),
      fine(
        "Ontario road reference · Simplified road geometry only. Some lines represent ferries and virtual connections.",
      ),
      roadSources(),
      fine(
        "Regional terrain · NASA / USGS SRTM30 land elevation. The 100 m interval lines show broad relief only.",
      ),
      reliefSources(),
      fine(
        "Ontario Trail Network · Simplified trail geometry and names. Confirm the permitted activity and current conditions with the trail manager.",
      ),
      trailSources(),
      fine(
        "Ontario Hydro Network · Shoreline detail for Scugog, Crowe, Mitchell, Balsam and Bells. Other lakes can have much coarser outlines.",
      ),
      div(
        "od-actions",
        external("Waterbodies", "https://data.ontario.ca/en/dataset/ontario-hydro-network-waterbody"),
        external(
          "Shoreline extract",
          "https://github.com/kaso1978/fish-season-finder/blob/65e9767f7f2dcdbeaa00d47e4b43e8b9a09c52ad/index.html",
        ),
      ),
      external("Natural Earth", "https://www.naturalearthdata.com/"),
      external("Municipality locations · gt towny", "https://gt.rstudio.com/reference/towny.html"),
      ...(!data?.atlas.layers.some((l) => l.credit === book.data.fishing.credit)
        ? [fine(book.data.fishing.credit)]
        : []),
      external("Open Government Licence – Ontario", "https://www.ontario.ca/page/open-government-licence-ontario"),
      external("Open Government Licence – Canada", "https://open.canada.ca/en/open-government-licence-canada"),
      ...["map", "fishing", "hunting", "birds", "directory"].map((scope) =>
        disclosure(
          scope === "map"
            ? "Government maps"
            : scope === "directory"
              ? "Local directories"
              : scope === "birds"
                ? "Migratory birds"
                : scope === "fishing"
                  ? "Fishing"
                  : "Hunting",
          official(
            book,
            book.data.sources
              .filter(
                (s) => s.scope.split(":")[0] === scope || (scope === "hunting" && s.scope.startsWith("species:")),
              )
              .map((s) => s.id),
          ),
        ),
      ),
      element("h3", "od-heading", "Location privacy"),
      fine(
        "Search and GPS lookup happen on this device. Your account can save selected zone, species and water identifiers and filter settings. Anyone using this browser profile can see downloaded areas. The server receives the requested map file when you download it.",
      ),
      element("a", "od-link", "Account privacy"),
    );
  }
  function display() {
    tabs.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === tab)));
    for (const name of ["explore", "saved", "offline", "about"]) get("od-" + name).hidden = name !== tab || !places;
    if (!places) return;
    if (file && (tab === "saved" || tab === "offline")) {
      get("od-" + tab).replaceChildren(
        div(
          "od-content",
          button("Back to guide", () => switchTab("explore"), "od-link"),
          title(tab === "saved" ? "Account features" : "Offline preview"),
          element(
            "p",
            "",
            tab === "saved"
              ? "Saving zones, waters, species and filters requires the website account service."
              : "This file includes the rules, place index, Ontario roads and trails, and Algonquin water and trails. Detailed regional basemaps and terrain contours are pending.",
          ),
          ...(tab === "offline"
            ? [offline.roads.card(), offline.trails.card(), offline.relief.card(), offline.algonquin.card()]
            : []),
          fine("This copy cannot check for changes. Confirm dates and local rules with the official sources."),
          button("Coverage and sources", () => switchTab("about")),
        ),
      );
      return;
    }
    if (tab === "saved") get("od-saved").replaceChildren(favourites.panel(places, choose));
    if (tab === "offline")
      get("od-offline").replaceChildren(
        offline.panel(
          places.book.data,
          stored,
          filters.contours,
          (value) => setFilters({ contours: value }),
          place?.point,
          zone ? zoneName(filters.activity, zone) : undefined,
        ),
      );
    if (tab === "about") {
      const node = about(places.book);
      node
        .querySelector("a:last-child:not([href])")
        ?.setAttribute("href", file ? "https://austingarrod.ca/account/privacy/" : "/account/privacy/");
      get("od-about").replaceChildren(node);
    }
  }
  function switchTab(next: Tab) {
    tab = next;
    display();
    scroll.scrollTop = 0;
  }
  function render(preserve = false) {
    if (!data || !places) return;
    const prior = get("od-results");
    const open = preserve ? [...prior.querySelectorAll("details[open] > summary")].map((s) => s.textContent) : [];
    const reading = preserve && scroll.contains(document.activeElement) ? document.activeElement : null;
    const input = reading instanceof HTMLInputElement && reading.type === "search" ? reading : undefined;
    const top = scroll.scrollTop;
    const snapshot = places.lookup(place, filters.activity);
    showControls(places.book);
    const q: Query = {
      ...filters,
      zone,
      date: day,
      point: place?.point,
      accessSite: place?.type === "access" || place?.origin?.type === "access",
      local: snapshot.areas,
      links: place?.links,
      exactReach: place?.type === "reach",
      uncertain: snapshot.uncertain,
    };
    const result = results({
      places,
      place,
      query: q,
      missing: snapshot.missing,
      favourites,
      choose,
      clear,
      zone: selectZone,
      species: selectSpecies,
      search: () => search.focus(),
      about: () => switchTab("about"),
    });
    states = result.states;
    prior.replaceChildren(result.root);
    get("od-loading").hidden = true;
    display();
    redrawMap();
    if (preserve) {
      for (const summary of prior.querySelectorAll("details > summary")) {
        if (open.includes(summary.textContent)) summary.parentElement?.setAttribute("open", "");
      }
      if (input && !input.isConnected) {
        const replacement = [...scroll.querySelectorAll<HTMLInputElement>('input[type="search"]')].find(
          (t) => t.placeholder === input.placeholder && t.closest("[hidden]") === null,
        );
        if (replacement) {
          replacement.value = input.value;
          replacement.dispatchEvent(new Event("input"));
          replacement.focus({ preventScroll: true });
          replacement.setSelectionRange(input.selectionStart, input.selectionEnd);
        }
      }
      scroll.scrollTop = top;
    }
    scheduleExpiry();
  }
  function scrollResults() {
    switchTab("explore");
    const target = get("od-results");
    const y = target.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    if ((zone || place || filters.species) && y > scroll.clientHeight * 0.53)
      scroll.scrollTop = Math.max(0, y - 10);
    announce(target.querySelector("h2")?.textContent ?? "Guide updated");
  }
  function clear() {
    zone = "";
    place = undefined;
    day = today ? ontarioToday() : day;
    map.frame(ontarioExtent);
    render();
    scrollResults();
  }
  function selectZone(code: string) {
    if (!code) {
      clear();
      return;
    }
    if (!places) return;
    const related = places.lookup(place, filters.activity).zones;
    if (
      place?.type === "zone" ||
      place?.type === "district" ||
      (related.length && !related.includes(code)) ||
      (!related.length && zone && zone !== code)
    )
      place = undefined;
    zone = code;
    if (!place) {
      const bounds = zoneBounds(places.layers, filters.activity, zone);
      if (bounds) map.frame(bounds);
      else {
        // Frame the directory references without passing them into the geographic lookup.
        const anchors = places.labels[filters.activity].filter((l) => l.zones.includes(code)).map((l) => l.point);
        if (anchors.length) {
          const x = anchors.map((p) => p[0]),
            y = anchors.map((p) => p[1]);
          map.frame([Math.min(...x) - 0.8, Math.min(...y) - 0.55, Math.max(...x) + 0.8, Math.max(...y) + 0.55]);
        }
      }
    }
    render();
    scrollResults();
  }
  function selectSpecies(id: string) {
    setFilters({ species: id });
    scrollResults();
  }
  function activity(next: Activity) {
    if (next === filters.activity) return;
    zone = "";
    place = undefined;
    setFilters({ activity: next, species: "" });
    map.frame(ontarioExtent);
    scrollResults();
  }
  function choose(item: Place, focus = true) {
    if (!places) return;
    closeSearch(true);
    const old = filters.activity;
    if (item.activity && item.activity !== old) {
      const change = { activity: item.activity, species: "" };
      filters = { ...filters, ...change };
      if (item.type !== "species") favourites.filters(change);
    }
    zone = "";
    place = undefined;
    if (item.type === "species") {
      setFilters({ activity: item.activity ?? old, species: item.id });
      map.frame(ontarioExtent);
      scrollResults();
      return;
    }
    if (item.type === "zone") {
      selectZone(item.id);
      return;
    }
    place = item;
    const located = places.lookup(place, filters.activity);
    if (item.type !== "district" && located.zones.length === 1) zone = located.zones[0];
    if (item.point && focus) map.focus(item.point);
    if (today) day = ontarioToday(new Date(), item.point);
    render();
    scrollResults();
  }
  get("od-fishing").onclick = () => activity("fishing");
  get("od-hunting").onclick = () => activity("hunting");
  active.onchange = () => setFilters({ onlyActive: active.checked });
  licence.onchange = () => setFilters({ licence: licence.value as Filters["licence"] });
  residency.onchange = () => setFilters({ residency: residency.value as Filters["residency"] });
  zones.onchange = () => selectZone(zones.value);
  species.onchange = () => selectSpecies(species.value);
  get("od-today").onclick = (e) => {
    e.preventDefault();
    today = true;
    render();
  };
  date.onchange = () => {
    if (!validDate(date.value)) {
      date.value = day;
      notify("Choose a valid calendar date.");
      return;
    }
    today = false;
    day = date.value;
    render();
  };
  tabs.forEach((b) => {
    b.onclick = () => switchTab(b.dataset.tab as Tab);
  });
  get("od-credits").onclick = () => switchTab("about");
  get("od-in").onclick = () => map.zoom(1);
  get("od-out").onclick = () => map.zoom(-1);
  get("od-fit").onclick = () => map.frame(ontarioExtent);
  function layerMenu(show: boolean) {
    menu.hidden = !show;
    layerToggle.setAttribute("aria-expanded", String(show));
  }
  layerToggle.onclick = () => layerMenu(!!menu.hidden);
  get("od-layer-link").onclick = () => {
    layerMenu(false);
    switchTab("offline");
    full(true);
  };
  for (const key of markers) {
    const input = get<HTMLInputElement>("od-" + key);
    input.onchange = () => {
      const patch = { [key]: input.checked };
      filters = { ...filters, ...patch };
      favourites.filters(patch);
      redrawMap();
    };
  }
  for (const key of layers) {
    const input = get<HTMLInputElement>("od-visible-" + key);
    input.onchange = () => offline[key].setVisible(input.checked);
  }
  function outsideLayers(e: Event) {
    if (!menu.hidden && e.target instanceof Node && !menu.contains(e.target) && !layerToggle.contains(e.target))
      layerMenu(false);
  }
  document.addEventListener("pointerdown", outsideLayers);
  document.addEventListener("focusin", outsideLayers);

  let matches: Place[] = [];
  function closeSearch(clear = false) {
    suggestions.hidden = true;
    if (clear) {
      search.value = "";
      get("od-clear-search").hidden = true;
      matches = [];
    }
  }
  function suggest() {
    const term = search.value.trim();
    get("od-clear-search").hidden = !term;
    if (!places || !term) {
      closeSearch();
      return;
    }
    matches = places.search(term, filters.activity);
    const choices = matches.map((item) => choice(item.label, item.hint, () => choose(item)));
    suggestions.replaceChildren(...choices);
    if (!matches.length)
      suggestions.append(fine("No match. Try a zone number, a water name or latitude, longitude."));
    else if (matches.length === 25)
      suggestions.append(fine("Showing the first 25 matches. Type more to narrow them down."));
    suggestions.hidden = false;
  }
  get("od-search-form").onsubmit = (e) => {
    e.preventDefault();
    suggest();
    if (matches.length === 1) choose(matches[0]);
    else suggestions.querySelector("button")?.focus();
  };
  search.oninput = suggest;
  search.onfocus = suggest;
  get("od-clear-search").onclick = () => {
    closeSearch(true);
    search.focus();
  };
  document.addEventListener("pointerdown", (e) => {
    if (e.target instanceof Element && !e.target.closest("#od-search-wrap")) closeSearch();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.hidden) {
      layerMenu(false);
      layerToggle.focus();
      return;
    }
    if (
      e.key === "/" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !(e.target instanceof Element && e.target.closest("input,select,textarea"))
    ) {
      e.preventDefault();
      full(false);
      search.focus();
      return;
    }
    if (suggestions.hidden) return;
    if (e.key === "Escape") {
      search.focus();
      closeSearch();
    }
    if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
    if (e.target instanceof HTMLElement && !get("od-search-wrap").contains(e.target)) return;
    const buttons = [...suggestions.querySelectorAll("button")];
    const selected = buttons.findIndex((n) => n === document.activeElement);
    const move = selected + (e.key === "ArrowDown" ? 1 : -1);
    e.preventDefault();
    if (move < 0) search.focus();
    else buttons[move]?.focus();
  });
  const locate = get<HTMLButtonElement>("od-locate");
  locate.onclick = () => {
    if (!navigator.geolocation) {
      mapNote("Location unavailable. Enter coordinates instead.");
      return;
    }
    locate.disabled = true;
    mapNote("Requesting your location…");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        locate.disabled = false;
        mapNote("");
        const pin = pointPlace([coords.longitude, coords.latitude], coords.accuracy);
        if (pin.point && within(pin.point, ontarioExtent)) choose(pin);
        else mapNote("This position is outside the Ontario map. Enter a place or coordinates.");
      },
      () => {
        locate.disabled = false;
        mapNote("Location unavailable. Search by name or enter coordinates.");
      },
      { maximumAge: 0, enableHighAccuracy: true, timeout: 15000 },
    );
  };

  function scheduleExpiry() {
    clearTimeout(timing);
    const now = (lastDraw = Date.now());
    const boundary = Object.values(data?.bulletin?.checks ?? {}).flatMap((c) => {
      if (!c.checkedAt || c.pending || !c.approved) return [];
      const delay = c.checkedAt * 1000 + maxAge - now;
      return delay > 0 ? [delay] : [];
    });
    nextExpiry = now + Math.min(...boundary);
    if (boundary.length) timing = window.setTimeout(() => render(true), Math.min(...boundary, 2147483646) + 1);
  }
  function accept(next: Catalogue) {
    if (!data || version(data) !== version(next)) {
      places = new Places(new Rulebook(corrected(next)), next.boundaries, next.overview);
      if (place && place.type !== "point") {
        const origin = place.origin?.type === "point" ? place.origin : places.all.get(place.origin?.key ?? "");
        const target = places.all.get(place.key);
        place = target && origin ? { ...target, origin } : target;
      }
    }
    const preserve = !!data;
    data = next;
    render(preserve);
    if (document.activeElement === search) suggest();
  }
  function wake() {
    if (document.hidden) return;
    if (
      data &&
      (Date.now() >= nextExpiry ||
        Date.now() < lastDraw ||
        (today && day !== ontarioToday(new Date(), place?.point)))
    )
      render(true);
    if (navigator.onLine && Date.now() - lastAttempt > 60000) void update();
  }
  async function update(forced = false) {
    if (loading) return;
    loading = true;
    lastAttempt = Date.now();
    const el = get("od-loading");
    if (!data) {
      el.hidden = false;
      el.textContent = "Opening the field guide…";
    }
    try {
      const prior = version(data);
      storageFailed = false;
      const wasStored = stored;
      const next = await refresh(
        data,
        () => {
          storageFailed = true;
        },
        !!data && !stored,
      );
      stored = !storageFailed;
      const changed = prior !== version(next);
      if (!data || changed || forced || wasStored !== stored) accept(next);
      if (changed || wasStored !== stored) channel?.postMessage("changed");
      if (storageFailed) notify("Unable to save the latest guide on this device. Keep the page online.");
      else if (forced) notify(changed ? "Guide updated." : "No newer guide was confirmed. Check the source dates.");
    } catch (e) {
      if (!data)
        el.replaceChildren(
          fine(errorText(e)),
          button("Try again", () => update(true)),
        );
      else if (forced) notify("The update couldn’t finish. The previous guide is available.");
    } finally {
      loading = false;
    }
  }
  if (file) {
    accept({ ...file.catalogue, bulletin: null });
    const link = get<HTMLAnchorElement>("outdoors-account");
    link.textContent = "Local preview";
    link.removeAttribute("href");
    narrow.addEventListener("change", () => full(false));
    return;
  }
  channel?.addEventListener("message", () => {
    void cached().then((next) => {
      if (!next || loading || (data && !stored)) return;
      if (data?.edition === next.edition && (data.bulletin?.revision ?? 0) > (next.bulletin?.revision ?? 0)) return;
      stored = true;
      accept(next);
    });
  });
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("focus", wake);
  window.addEventListener("online", () => {
    if (tab === "offline") display();
    void update(true);
  });
  window.addEventListener("offline", () => {
    render(true);
    announce("Offline. Saved rules remain available.");
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) wake();
  });
  window.setInterval(() => {
    if (document.hidden) return;
    if (
      Date.now() < lastDraw ||
      Date.now() >= nextExpiry ||
      (today && day !== ontarioToday(new Date(), place?.point))
    )
      render(true);
    if (navigator.onLine && Date.now() - lastAttempt >= 15 * 60000) void update();
  }, 30000);
  narrow.addEventListener("change", () => full(false));
  favourites.start();
  void offline.start();
  void cached()
    .then((local) => {
      if (local) {
        stored = true;
        accept(local);
      }
      if (navigator.onLine || !local) void update();
    })
    .catch(() => void update());
}
