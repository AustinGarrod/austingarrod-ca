import { initializeUtilityUpdate } from "../utility-update";
import { inactive, cached, corrected, refresh, version, type Catalogue } from "./catalog";
import { Favourites } from "./favourites";
import { layerNames, ontarioExtent, within, zoneBounds, type MapTone } from "./geo";
import { defaults, type Filters } from "./library";
import { fieldMap, type View } from "./map";
import { formatDate, methodLabels, methods, ontarioToday, zoneName, type Method } from "./model";
import {
  HuntingCalendar,
  type HuntSelection,
  type UnitSummary,
  type HuntStatus,
  reviewState,
  siteStatus,
} from "./hunting";
import { Offline } from "./offline";
import { referenceSources, roadSources, trailSources, reliefSources, type ReferenceLayer } from "./reference";
import { Places, pointPlace, type Place } from "./places";
import {
  authorityCard,
  dateSummary,
  legend,
  official,
  results,
  seasonFlag,
  seasonText,
  statusOrder,
} from "./results";
import { maxAge, Rulebook, validDate } from "./rules";
import {
  button,
  choice,
  dated,
  disclosure,
  div,
  element,
  errorText,
  external,
  fine,
  flag,
  get,
  icon,
  title,
} from "./ui";

type Tab = "map" | "saved" | "offline" | "about";
const huntingFilters = (f = defaults): Filters => ({
  ...f,
  activity: "hunting",
  seasonType: "",
  species: f.activity === "hunting" ? f.species : "",
  onlyActive: false,
  showWaters: false,
  showAccess: false,
});
const unitName = (zone: string) => zoneName("hunting", zone);
const countNames: Record<HuntStatus, string> = {
  open: "open",
  restricted: "conditional",
  closed: "closed",
  none: "no season",
  check: "unclear",
};
function totals(rows: { schedule: HuntStatus }[], directory: HTMLElement) {
  const group = div("od-totals");
  for (const status of statusOrder) {
    const count = rows.filter((row) => row.schedule === status).length;
    if (!count) continue;
    const label = count + " " + countNames[status];
    const jump = button(
      "",
      () => {
        const target = directory.querySelector<HTMLElement>('[data-status="' + status + '"]');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "start" });
      },
      "od-jump-status",
    );
    jump.setAttribute("aria-label", "Jump to " + label);
    const chip = flag(label, status);
    chip.append(icon("down"));
    jump.append(chip);
    group.append(jump);
  }
  return group;
}
/** The file preview contains the public, unreviewed guide only. It never contacts an account. */
export function startOutdoors(file?: {
  catalogue: Omit<Catalogue, keyof typeof inactive>;
  worker: string;
  reference: ReferenceLayer;
  roads: ArrayBuffer;
  trails: ArrayBuffer;
  relief: ArrayBuffer;
}) {
  const app = get("outdoors"),
    search = get<HTMLInputElement>("od-search"),
    suggestions = get("od-suggestions"),
    date = get<HTMLInputElement>("od-date"),
    species = get<HTMLSelectElement>("od-species"),
    method = get<HTMLSelectElement>("od-method"),
    residency = get<HTMLSelectElement>("od-residency"),
    output = get("od-results"),
    expand = get<HTMLButtonElement>("od-expand"),
    mapEdit = get<HTMLButtonElement>("od-map-edit");
  const tabs = Array.from(app.querySelectorAll<HTMLButtonElement>("[data-tab]"));
  const markers = ["showParks"] as const;
  const layers = ["roads", "trails", "relief", "algonquin"] as const;
  const menu = get("od-layer-list"),
    layerToggle = get<HTMLButtonElement>("od-layers");
  let tab: Tab = "map",
    data: Catalogue | undefined,
    places: Places | undefined,
    place: Place | undefined;
  let filters = huntingFilters(),
    selectedMethod: Method | "" = "",
    zone = "",
    day = ontarioToday(),
    today = true,
    stored = false,
    loading = false;
  let summaries: UnitSummary[] = [],
    stamp = "",
    optionsFor: Rulebook | undefined;
  let states: Record<string, MapTone> = {},
    timing = 0,
    lastAttempt = 0,
    storageFailed = false,
    nextExpiry = Infinity,
    lastDraw = 0;
  let previousFilters = JSON.stringify(null);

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

  // A saved unit can be chosen before the renderer has a visible viewport.
  let map: View | undefined;
  let camera: ((view: View) => void) | undefined;
  function position(move: (view: View) => void) {
    if (map && tab === "map") move(map);
    else camera = move;
  }
  function editMap(show: boolean) {
    mapEdit.setAttribute("aria-expanded", String(show));
    app.classList.toggle("od-editing", show);
    if (show) {
      layerMenu(false);
      closeSearch();
    }
  }
  function expandSheet(show: boolean) {
    expand.setAttribute("aria-expanded", String(show));
    app.classList.toggle("od-expanded", show);
    output.inert = !show && compact.matches;
  }
  const compact = window.matchMedia("(max-width: 780px)");
  compact.addEventListener("change", () => {
    editMap(false);
    expandSheet(!!zone);
  });
  expand.onclick = () => expandSheet(!app.classList.contains("od-expanded"));
  let start: number | undefined;
  expand.addEventListener(
    "touchstart",
    (event) => {
      start = event.touches[0]?.clientY;
    },
    { passive: true },
  );
  expand.addEventListener("touchend", (event) => {
    const motion = event.changedTouches[0].clientY - (start ?? event.changedTouches[0].clientY);
    if (Math.abs(motion) > 18) {
      event.preventDefault();
      expandSheet(motion < 0);
    }
    start = undefined;
  });
  mapEdit.onclick = () => editMap(!app.classList.contains("od-editing"));
  get("od-compact").onclick = () => editMap(true);
  get("od-done").onclick = () => {
    editMap(false);
    mapEdit.focus();
  };
  expandSheet(false);
  const offline = new Offline(
    () => {
      if (tab === "offline") display();
      redrawMap();
    },
    (bounds) => {
      switchTab("map");
      position((m) => m.frame(bounds));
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
          filters = huntingFilters(next ?? defaults);
          if (!next) {
            zone = "";
            place = undefined;
            selectedMethod = "";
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
  if (!file) {
    const blocker = () =>
      offline.busy()
        ? "Pause the map download before updating."
        : favourites.busy()
          ? "Finish syncing your favourites before updating."
          : null;
    initializeUtilityUpdate(async (version) => {
      const reason = blocker();
      if (reason) return reason;
      if (!(await offline.shell.prepare(version)))
        return "Couldn’t save the offline update. Stay online and try again.";
      return blocker();
    });
  }

  function setFilters(patch: Partial<Filters>) {
    filters = huntingFilters({ ...filters, ...patch });
    favourites.filters({ ...patch, activity: "hunting", species: filters.species, seasonType: "" });
    render();
  }
  function redrawMap() {
    if (!data || !places || tab !== "map") return;
    if (!map)
      map = fieldMap(
        get("od-canvas"),
        (p, key) => {
          const object = key && places?.all.get(key);
          if (object) choose(object, false);
          else if (within(p, ontarioExtent)) choose(pointPlace(p), false);
          else mapNote("Select a point in Ontario.");
        },
        mapNote,
        file?.worker,
      );
    if (camera) {
      camera(map);
      camera = undefined;
    }
    const packs = offline.visible(filters.contours);
    const detail = offline.algonquin.visible();
    for (const key of markers) {
      const input = get<HTMLInputElement>("od-" + key);
      input.checked = filters[key];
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
      labels: places.zoneLabels.hunting,
      packs,
    });
    get("od-legend").replaceChildren(
      Object.keys(states).length
        ? legend(
            reviewState(summaries) !== "verified",
            summaries.map((s) => s.schedule),
          )
        : div("od-key", icon("map"), "Wildlife management units"),
    );
  }
  function about(book: Rulebook) {
    const guide = book.data.hunting;
    return div(
      "od-content",
      button("Back to map", () => switchTab("map"), "od-link"),
      title("Guide and sources"),
      element(
        "p",
        "",
        "Choose a unit to see each method and the dates it covers. The map compares general seasons for recreational hunting. Check the official notices, exact boundaries, licences, land access, protected areas and municipal bylaws before hunting.",
      ),
      fine("Ontario · " + dated(guide.from, guide.through)),
      fine("Federal migratory birds · " + dated(guide.federalFrom, guide.federalThrough)),
      fine(
        book.units.hunting.length +
          " WMUs · " +
          book.species.hunting.size +
          " species and groups · " +
          book.data.authorities.length +
          " local authorities and sites",
      ),
      legend(true),
      fine(
        "Open by date means the guide lists a season for the selected day. Conditional means a period matches but extra restrictions apply. Closed by date means the day falls outside that season or a closure applies. No season means there is no regular season listed for your selection.",
      ),
      fine(
        "The map shows the least restrictive matching season when several species or methods are selected. Open a unit to check each method. Unclear entries need more information, such as a precise location or special hunt rules.",
      ),
      fine(
        "The published calendar is for planning. Source checks expire after 48 hours. Dates remain available while reviews are pending or checks expire. A change to a previously reviewed source pauses affected results. Always confirm current rules and land access before hunting.",
      ),
      fine(
        "Search and location lookup run on this device. Exact coordinates are never added to your account.",
      ),
      fine(
        "The map covers the listed recreational seasons. Separate rules apply to treaty rights, licensed game bird preserves, special authorizations and out-of-season permissions.",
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
      fine("Park symbols are reference points. This map is unsuitable for navigation."),
      ...[
        ...new Map(
          offline.visible(filters.contours).map((p) => [p.attribution + " " + p.license, p]),
        ).values(),
      ].map((p) => external(p.attribution, p.license)),
      external("© OpenStreetMap contributors", "https://www.openstreetmap.org/copyright"),
      fine(
        "Algonquin water and trail reference · Adapted from OpenStreetMap under the Open Database Licence.",
      ),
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
      external(
        "Open Government Licence – Ontario",
        "https://www.ontario.ca/page/open-government-licence-ontario",
      ),
      external(
        "Open Government Licence – Canada",
        "https://open.canada.ca/en/open-government-licence-canada",
      ),
      ...Object.entries({
        hunting: "Provincial rules",
        birds: "Migratory birds",
        map: "Government maps",
        directory: "Directories",
        sunday: "Sunday gun hunting",
        planning: "Tentative dates",
      }).map(([scope, label]) =>
        disclosure(
          label,
          official(
            book,
            book.data.sources
              .filter(
                (s) =>
                  (s.scope.split(":")[0] === scope && !["map:fmz", "map:access"].includes(s.scope)) ||
                  (scope === "hunting" && (s.scope.startsWith("species:") || s.id === "park-seasons")),
              )
              .map((s) => s.id),
          ),
        ),
      ),
      element("a", "od-link", "Account privacy"),
    );
  }
  function display() {
    tabs.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === tab)));
    app.dataset.view = tab;
    get("od-loading").hidden = !!places;
    get("od-workspace").hidden = tab !== "map" || !places;
    for (const name of ["saved", "offline", "about"]) get("od-" + name).hidden = name !== tab || !places;
    if (!places) return;
    if (file && (tab === "saved" || tab === "offline")) {
      get("od-" + tab).replaceChildren(
        div(
          "od-content",
          button("Back to map", () => switchTab("map"), "od-link"),
          title(tab === "saved" ? "Account features" : "Offline preview"),
          element(
            "p",
            "",
            tab === "saved"
              ? "Saving WMUs, species and filters requires the website account service."
              : "This file includes the rules, place index, Ontario roads and trails, and Algonquin water and trails. Open the website to download detailed regional maps and terrain contours.",
          ),
          ...(tab === "offline"
            ? [offline.roads.card(), offline.trails.card(), offline.relief.card(), offline.algonquin.card()]
            : []),
          fine(
            "This copy cannot check for changes. Confirm dates and local rules with the official sources.",
          ),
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
    layerMenu(false);
    closeSearch(true);
    editMap(false);
    display();
    if (next === "map") redrawMap();
    else get("od-" + tab).scrollTop = 0;
  }
  function showControls(book: Rulebook) {
    if (optionsFor !== book) {
      species.replaceChildren(
        new Option("All species", ""),
        ...[...book.species.hunting].map(([id, name]) => new Option(name, id)),
      );
      method.replaceChildren(
        new Option("All methods", ""),
        ...methods.map((key) => new Option(methodLabels[key], key)),
      );
      optionsFor = book;
    }
    if (!book.species.hunting.has(filters.species)) filters.species = "";
    species.value = filters.species;
    method.value = selectedMethod;
    residency.value = filters.residency;
    if (date.value !== day) date.value = day;
    get<HTMLButtonElement>("od-today").disabled = today;
    const brief = [
      species.selectedOptions[0]?.text,
      method.selectedOptions[0]?.text,
      today ? "Today" : formatDate(day),
      filters.residency !== "ontario" && residency.selectedOptions[0]?.text,
    ]
      .filter(Boolean)
      .join(" · ");
    get("od-compact").textContent = brief;
    get("od-compact").title = brief;
  }

  function selectZone(code: string, frame = true) {
    if (!places) return;
    place = undefined;
    zone = code;
    expandSheet(!!code);
    if (frame) {
      const box = zoneBounds(places.layers, "hunting", code) ?? ontarioExtent;
      position((m) => m.frame(box));
    }
    render();
    announce(code ? unitName(code) : "All Ontario units");
  }
  function choose(item: Place, frame = true) {
    if (!places) return;
    closeSearch(true);
    if (tab !== "map") switchTab("map");
    if (item.type === "species") {
      setFilters({ species: item.id });
      return;
    }
    if (item.type === "zone") return selectZone(item.id, frame);
    place = item;
    const match = places.lookup(place, "hunting");
    zone = match.zones.length === 1 ? match.zones[0] : "";
    expandSheet(true);
    if (frame && item.point) position((m) => m.focus(item.point!));
    render();
    announce([item.label, zone && unitName(zone)].filter(Boolean).join(" · "));
  }

  function guideDates(book: Rulebook) {
    const guide = book.data.hunting;
    const name = book.species.hunting.get(filters.species);
    const federal = name && guide.rules.find((r) => r.species === name)?.kind === "bird";
    const panel = div("od-coverage");
    function range(label: string, from: string, through: string) {
      const nearest = day < from ? from : through;
      const choose = button(
        "View " + formatDate(nearest),
        () => {
          day = nearest;
          today = false;
          render();
          output.focus({ preventScroll: true });
        },
        "od-link",
      );
      choose.append(icon("next"));
      panel.append(div("od-coverage-row", element("strong", "", label), fine(dated(from, through)), choose));
    }
    if (!federal) range("Ontario seasons", guide.from, guide.through);
    if (!name || federal) range("Federal migratory birds", guide.federalFrom, guide.federalThrough);
    return panel;
  }

  function unitList(book: Rulebook, codes?: string[]) {
    const name = book.species.hunting.get(filters.species);
    const header = element(
      "h2",
      "",
      name || (selectedMethod ? methodLabels[selectedMethod] : "Wildlife management units"),
    );
    const list = div("od-units");
    const rows = summaries.filter((s) => !codes || codes.includes(s.zone));
    const compare = Object.keys(states).length > 0;
    const summary = div(
      "od-section-head",
      div(
        "od-row",
        header,
        ...(name
          ? [favourites.save("species", filters.species, name)]
          : [element("span", "od-count", String(rows.length))]),
      ),
    );
    if (compare) {
      summary.append(totals(rows, list));
      summary.append(
        fine(
          (selectedMethod ? methodLabels[selectedMethod] + " · " : "") +
            formatDate(day) +
            " · " +
            rows.length +
            " WMUs",
        ),
      );
      rows.sort((a, b) => statusOrder.indexOf(a.schedule) - statusOrder.indexOf(b.schedule));
    } else
      summary.append(
        fine("Choose a unit on the map or in the list. Filter by species or method to compare seasons."),
      );
    for (const row of rows) {
      const action = button("", () => selectZone(row.zone), "od-unit");
      action.dataset.zone = row.zone;
      action.dataset.status = row.schedule;
      action.dataset.review = row.review;
      const areas = book.data.hunting.districts[row.zone].join(", ");
      const selection = element("span", "od-unit-id", unitName(row.zone));
      const details = element("span", "od-unit-areas", areas);
      details.title = areas;
      const result = element("span", "od-numbers");
      if (row.issue === "outside") {
        // The coverage panel explains the gap once for the entire directory.
        result.hidden = true;
      } else if (name || row.check === book.species.hunting.size) {
        result.append(seasonFlag(row, !!selectedMethod));
        const hint = row.transition && dateSummary(row.transition, day);
        if (hint) result.append(element("small", "", hint));
      } else {
        result.append(
          element("span", "open", row.open + " open"),
          element("span", "restricted", row.restricted + " conditional"),
        );
        if (row.check) result.append(element("span", "od-verify", row.check + " unclear"));
      }
      action.append(div("od-unit-copy", selection, details), result, icon("next"));
      list.append(action);
    }
    if (!rows.length) list.append(fine("Choose a numbered unit or another point on the map."));
    return div("od-province", summary, list);
  }
  function unitHeading(book: Rulebook) {
    const back = button("All units", () => selectZone(""), "od-link");
    back.prepend(icon("back"));
    const actions = div("od-head-actions", back);
    if (filters.species) {
      const reset = button("All species", () => setFilters({ species: "" }), "od-link");
      reset.prepend(icon("back"));
      actions.append(reset);
    }
    const heading = div(
      "od-section-head",
      div("od-row", actions, favourites.save("zones", "wmu:" + zone, unitName(zone))),
    );
    const select = element("select", "od-jump");
    select.setAttribute("aria-label", "Wildlife management unit");
    select.id = "od-zone";
    for (const id of book.units.hunting) select.add(new Option(unitName(id), id));
    select.value = zone;
    select.onchange = () => selectZone(select.value);
    const title = element("h2", "od-title", unitName(zone), icon("down"), select);
    const fit = button(
      "Zoom to unit",
      () => {
        const box = zoneBounds(places!.layers, "hunting", zone);
        if (box) position((m) => m.frame(box));
        expandSheet(false);
      },
      "od-link",
    );
    fit.prepend(icon("map"));
    heading.append(div("od-row", title, fit), fine(book.data.hunting.districts[zone].join(" · ")));
    return heading;
  }
  function localPanel(
    book: Rulebook,
    q: HuntSelection,
    missing: string[],
    site: ReturnType<typeof siteStatus>,
  ) {
    const panel = div("od-local");
    if (place) {
      panel.append(
        div(
          "od-row",
          element("strong", "", place.label),
          button("Clear place", () => selectZone(zone, false), "od-link"),
        ),
      );
      if (place.type === "area")
        panel.append(fine("This marker is a reference point. A place can cross several units."));
      if (place.accuracy) panel.append(fine(place.hint));
      panel.append(div("od-advice " + site.status, icon("alert"), element("span", "", site.text)));
      if (missing.length) panel.append(fine("Unmatched boundary · " + missing.join(", ")));
      if (q.local?.length) {
        const cards = q.local.map((a) => authorityCard(a, { ...defaults, ...q, activity: "hunting" }, book));
        panel.append(disclosure("Local rules and contacts (" + cards.length + ")", ...cards));
      }
    } else
      panel.append(
        div("od-advice", icon("info"), element("span", "", "Unit seasons only. Pin a spot for local rules.")),
      );
    if (zone) for (const note of book.data.hunting.notes[zone] ?? []) panel.append(fine(note));
    return panel;
  }

  function civilToday() {
    return ontarioToday(
      new Date(),
      place?.point ?? places?.zoneLabels.hunting.find((p) => p.zones[0] === zone)?.point,
    );
  }
  function render(preserve = false) {
    if (!places || !data) {
      display();
      return;
    }
    const book = places.book;
    const hit = places.lookup(place, "hunting");
    if (today) day = civilToday();
    showControls(book);
    const q: HuntSelection = {
      date: day,
      zone,
      species: filters.species,
      method: selectedMethod,
      residency: filters.residency,
      point: place?.type === "point" ? place.point : undefined,
      local: hit.areas,
      uncertain: place?.type === "point" && hit.uncertain,
    };
    const now = Date.now();
    const calendar = new HuntingCalendar(book, now);
    const key = JSON.stringify([version(data), day, q.species, q.method, q.residency]);
    if (key !== stamp || now >= nextExpiry || now < lastDraw) {
      stamp = key;
      summaries = calendar.province(q);
      states =
        (q.species || q.method) && summaries.some((r) => r.issue !== "outside")
          ? Object.fromEntries(summaries.map((r) => [r.zone, r.schedule]))
          : {};
    }
    const cardState = [...output.querySelectorAll<HTMLDetailsElement>(".od-animal[open]")].map(
      (c) => c.dataset.species,
    );
    const scroll = output.scrollTop;
    const state = get("od-guide-state");
    const guide = book.data.hunting;
    const fallback = !guide.rules[0]?.methods;
    const rows = zone ? calendar.unit(q) : [];
    const review = reviewState(zone ? rows : summaries);
    const outside = summaries.every((r) => r.issue === "outside");
    const notices = {
      verified: "",
      unreviewed: file ? "Offline calendar · unverified dates." : "Guide dates only · source review pending.",
      expired: "Saved dates · source checks expired.",
      changed: "Source changed · affected seasons on hold.",
      held: "Guide update pending. Reconnect to refresh.",
    };
    const warning = fallback
      ? "Reconnect to update the method guide."
      : outside
        ? "Date outside the guide. Choose another date."
        : notices[review];
    state.hidden = !warning;
    state.dataset.review = outside || fallback ? "held" : review;
    if (warning)
      state.replaceChildren(
        icon(state.dataset.review === "unreviewed" ? "calendar" : "alert"),
        element("span", "", warning),
        button("Sources", () => switchTab("about"), "od-link"),
      );
    const body = div("od-directory");
    if (zone) body.append(unitHeading(book));
    const site = siteStatus(book, q, now);
    if (place || zone) body.append(localPanel(book, q, hit.missing, site));
    if (outside && !fallback) body.append(guideDates(book));
    const open = rows.filter((r) => r.schedule === "open").length;
    const restricted = rows.filter((r) => r.schedule === "restricted").length;
    let caption = zone ? unitName(zone) : place?.label || "All " + summaries.length + " units";
    if (zone) {
      const overview = div("od-unit-overview");
      if (!outside || q.species) {
        const directory = results(rows, q, book, favourites);
        if (!q.species) overview.append(totals(rows, directory));
        overview.append(directory);
      }
      if (place && (site.closure || site.restriction)) {
        const closed = site.status === "closed";
        const warning = closed ? "Closed here" : site.closure ? "Check closure" : "Check local restrictions";
        caption = warning + " · " + unitName(zone);
        body.append(
          div(
            "od-site-closed",
            flag(warning, site.status),
            ...(overview.childElementCount
              ? [
                  disclosure(
                    "General " +
                      unitName(zone) +
                      (site.closure
                        ? " seasons outside this closure"
                        : " seasons · local restrictions apply"),
                    overview,
                  ),
                ]
              : []),
          ),
        );
      } else body.append(overview);
      if (q.species) caption += " · " + rows[0].name;
    } else {
      const codes = place ? (hit.zones.length ? hit.zones : places.candidates(place)) : undefined;
      if (place && !hit.zones.length)
        body.append(fine("No single unit confirmed at this point. Choose a WMU to see its general seasons."));
      body.append(unitList(book, codes?.length ? codes : undefined));
    }
    const note =
      place && (site.closure || site.restriction)
        ? "Local rules take priority"
        : zone
          ? q.species
            ? seasonText(rows[0], !!selectedMethod)
            : outside
              ? "Outside guide"
              : open + " open · " + restricted + " conditional"
          : "Browse wildlife management units";
    get("od-caption").replaceChildren(element("strong", "", caption), element("small", "", note));
    output.replaceChildren(body);
    if (preserve || (!q.species && cardState.length && output.dataset.zone === zone)) {
      for (const card of output.querySelectorAll<HTMLDetailsElement>(".od-animal"))
        if (cardState.includes(card.dataset.species)) card.open = true;
    }
    output.dataset.zone = zone;
    output.scrollTop = preserve ? scroll : 0;
    display();
    redrawMap();
    scheduleExpiry();
  }

  tabs.forEach((b) => (b.onclick = () => switchTab(b.dataset.tab as Tab)));
  species.onchange = () => setFilters({ species: species.value });
  method.onchange = () => {
    selectedMethod = method.value as Method | "";
    render();
  };
  residency.onchange = () => setFilters({ residency: residency.value as Filters["residency"] });
  // WebKit can defer change until focus leaves the date field. Keep the
  // displayed map in sync as soon as the picker supplies a complete date.
  function chooseDate(event: Event) {
    if (!validDate(date.value)) {
      if (event.type === "change") {
        date.value = day;
        notify("Choose a valid date.");
      }
      return;
    }
    if (!today && day === date.value) return;
    today = false;
    day = date.value;
    render();
  }
  date.oninput = chooseDate;
  date.onchange = chooseDate;
  get("od-today").onclick = () => {
    today = true;
    render();
  };
  get("od-reset").onclick = () => {
    selectedMethod = "";
    today = true;
    setFilters({ species: "", residency: "ontario" });
  };
  get("od-info").onclick = get("od-credits").onclick = () => switchTab("about");
  get("od-in").onclick = () => map?.zoom(1);
  get("od-out").onclick = () => map?.zoom(-1);
  get("od-fit").onclick = () => {
    expandSheet(false);
    position((m) => m.frame(ontarioExtent));
  };

  function layerMenu(show: boolean) {
    menu.hidden = !show;
    layerToggle.setAttribute("aria-expanded", String(show));
  }
  layerToggle.onclick = () => layerMenu(!!menu.hidden);
  get("od-layer-link").onclick = () => {
    layerMenu(false);
    switchTab("offline");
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
    if (
      !menu.hidden &&
      e.target instanceof Node &&
      !menu.contains(e.target) &&
      !layerToggle.contains(e.target)
    )
      layerMenu(false);
  }
  document.addEventListener("pointerdown", outsideLayers);
  document.addEventListener("focusin", outsideLayers);

  function closeSearch(clear = false) {
    suggestions.hidden = true;
    search.setAttribute("aria-expanded", "false");
    if (clear) {
      search.value = "";
      get("od-clear-search").hidden = true;
    }
  }
  function suggest() {
    const term = search.value.trim();
    get("od-clear-search").hidden = !term;
    if (!places || !term) return closeSearch();
    const hits = places.search(term, "hunting", 18);
    suggestions.replaceChildren(...hits.map((p) => choice(p.label, p.hint, () => choose(p))));
    if (!hits.length) suggestions.append(fine("No match. Try WMU 73, a town or latitude, longitude."));
    suggestions.hidden = false;
    search.setAttribute("aria-expanded", "true");
    announce(hits.length + " search results");
  }
  search.oninput = suggest;
  search.onfocus = () => {
    editMap(false);
    suggest();
  };
  get("od-search-form").onsubmit = (e) => {
    e.preventDefault();
    suggest();
    if (!suggestions.hidden) suggestions.querySelector("button")?.click();
    search.blur();
  };
  get("od-clear-search").onclick = () => {
    closeSearch(true);
    search.focus();
  };
  document.addEventListener("pointerdown", (e) => {
    if (e.target instanceof Element && !e.target.closest("#od-search-wrap")) closeSearch();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!suggestions.hidden) {
        search.focus();
        closeSearch();
      } else if (!menu.hidden) {
        layerMenu(false);
        layerToggle.focus();
      } else if (app.classList.contains("od-editing")) {
        editMap(false);
        mapEdit.focus();
      } else if (tab !== "map") switchTab("map");
      else if (compact.matches && app.classList.contains("od-expanded")) {
        expandSheet(false);
        expand.focus();
      }
      return;
    }
    if (
      e.key === "/" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !(e.target instanceof Element && e.target.closest("input,select,textarea"))
    ) {
      e.preventDefault();
      if (tab !== "map") switchTab("map");
      search.focus();
      return;
    }
    if (suggestions.hidden || !["ArrowDown", "ArrowUp"].includes(e.key)) return;
    if (e.target instanceof HTMLElement && !get("od-search-wrap").contains(e.target)) return;
    const buttons = [...suggestions.querySelectorAll("button")];
    const at = buttons.findIndex((n) => n === document.activeElement);
    const move = at + (e.key === "ArrowDown" ? 1 : -1);
    e.preventDefault();
    if (move < 0) search.focus();
    else buttons[move]?.focus();
  });

  const locate = get<HTMLButtonElement>("od-locate");
  const locationMessage = (msg: string) => (tab === "map" ? mapNote(msg) : notify(msg));
  locate.onclick = () => {
    if (!navigator.geolocation) {
      locationMessage("Location unavailable. Enter coordinates instead.");
      return;
    }
    locate.disabled = true;
    locationMessage("Requesting your location…");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        locate.disabled = false;
        locationMessage("");
        const pin = pointPlace([coords.longitude, coords.latitude], coords.accuracy);
        if (pin.point && within(pin.point, ontarioExtent)) choose(pin);
        else locationMessage("This position is outside the Ontario map. Enter a place or coordinates.");
      },
      () => {
        locate.disabled = false;
        locationMessage("Location unavailable. Search by name or enter coordinates.");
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
    if (boundary.length)
      timing = window.setTimeout(() => render(true), Math.min(...boundary, 2147483646) + 1);
  }
  function accept(next: Catalogue) {
    if (!data || version(data) !== version(next)) {
      places = new Places(new Rulebook(corrected(next)), next.boundaries, next.overview);
      if (place && place.type !== "point") {
        const origin =
          place.origin?.type === "point" ? place.origin : places.all.get(place.origin?.key ?? "");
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
    if (data && (Date.now() >= nextExpiry || Date.now() < lastDraw || (today && day !== civilToday())))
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
      el.textContent = "Opening the hunting map…";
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
      else if (forced)
        notify(changed ? "Guide updated." : "No newer guide was confirmed. Check the source dates.");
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
    accept({ ...inactive, ...file.catalogue, bulletin: null });
    const link = get<HTMLAnchorElement>("outdoors-account");
    link.textContent = "Local preview";
    link.removeAttribute("href");
    return;
  }
  channel?.addEventListener("message", () => {
    void cached().then((next) => {
      if (!next || loading || (data && !stored)) return;
      if (data?.edition === next.edition && (data.bulletin?.revision ?? 0) > (next.bulletin?.revision ?? 0))
        return;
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
    if (Date.now() < lastDraw || Date.now() >= nextExpiry || (today && day !== civilToday())) render(true);
    if (navigator.onLine && Date.now() - lastAttempt >= 15 * 60000) void update();
  }, 30000);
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
