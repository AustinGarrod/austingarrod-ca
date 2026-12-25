import { type Favourites } from "./favourites";
import { defaults, type Filters } from "./library";
import { formatDate, kindName, matches, zoneName, type AccessSite, type Query, type Rule } from "./model";
import { fishingIndex, position, type Place, type Places } from "./places";
import { authorityCard, licenceNotes, official } from "./results";
import { localRules, type Rulebook } from "./rules";
import {
  angling,
  fishLabels,
  fishLinks,
  type FishPeriod,
  type FishSelection,
  type FishResult,
  type FishStatus,
  type FishZone,
} from "./fishing";
import { button, choice, dated, disclosure, div, element, fine, flag, icon, pageable } from "./ui";

const fmz = (id: string) => zoneName("fishing", id);
const order: FishStatus[] = ["open", "release", "restricted", "closed", "none", "check"];
const labels = {
  ...fishLabels,
  open: "open",
  release: "catch and release",
  restricted: "conditional",
  closed: "closed",
  none: "no season",
  check: "unclear",
};
export function fishLegend(zones: FishZone[]) {
  return div(
    "od-key",
    ...order
      .filter((s) => zones.some((z) => z.schedule === s))
      .map((s) => element("span", "od-key-item " + s, element("i"), fishLabels[s])),
  );
}
function totals(rows: { schedule: FishStatus }[], parent: HTMLElement) {
  const counts = div("od-totals");
  for (const status of order) {
    const count = rows.filter((r) => r.schedule === status).length;
    if (!count) continue;
    const label = count + " " + labels[status];
    const jump = button(
      "",
      () => {
        const target = parent.querySelector<HTMLElement>('[data-status="' + status + '"]');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "start" });
      },
      "od-jump-status",
    );
    jump.setAttribute("aria-label", "Jump to " + label);
    const chip = flag(label, status);
    chip.append(icon("down"));
    jump.append(chip);
    counts.append(jump);
  }
  return counts;
}

function change(row: FishResult) {
  if (row.schedule === "check") return row.reason;
  if (!angling(row.schedule)) {
    if (row.nextOpen) return "Opens " + formatDate(row.nextOpen.from);
    if (row.last) return "Last open " + formatDate(row.last.through);
    if (row.schedule === "closed") return "Closed through " + formatDate(row.through);
    return "No zone-wide dates";
  }
  if (!row.next) return "Open through " + formatDate(row.through) + " · End of guide";
  if (row.next.schedule === "check") return "Confirm changes from " + formatDate(row.next.from);
  if (!angling(row.next.schedule)) return "Last day " + formatDate(row.through);
  return (
    (row.schedule !== row.next.schedule ? fishLabels[row.next.schedule] : "Limits change") +
    " from " +
    formatDate(row.next.from)
  );
}

const management: Record<string, string> = {
  2: "Northwest south of 51°48′11″N and east of 89°00′W",
  3: "Northeast",
  4: "Northwest",
  5: "Northwest",
  6: "Northwest except St. Ignace and Simpson islands",
  7: "Northwest",
  8: "Northeast",
  10: "Northeast except Cockburn, Michipicoten, St. Joseph and Manitoulin islands",
  11: "Northeast",
  15: "Central",
  16: "Southern",
  17: "Southern",
  18: "Southern",
};
export function gearNotes(q: FishSelection, requirements: string[], book: Rulebook) {
  const { zone, method, date } = q;
  const oneLine = requirements.some((r) => /only (?:one|1) line/i.test(r));
  const notes: string[] = [];
  if (method === "ice") {
    notes.push(
      oneLine
        ? "One line through the ice on this water."
        : "Most waters allow two ice lines. Stay within 60 m of every line or tip-up and keep each in clear view. One-line exceptions take priority.",
    );
    notes.push(
      "No spring-loaded hook setters within 30 m of water, except a rod under tension.",
      "Season dates do not indicate ice conditions. Check ice locally and follow the hut registration and removal rules.",
    );
  } else if (zone === "19") notes.push("Up to two lines from a boat in open water. One from shore.");
  else if (
    ["9", "13"].includes(zone) ||
    (zone === "14" && date >= "2027-01-01") ||
    requirements.some((r) => /two lines.*trolling/i.test(r))
  ) {
    notes.push("Up to two lines while trolling from a boat in open water. Otherwise one line.");
  } else if (zone === "20") {
    const rule = book.byLink.get("w125209646")?.find((r) => r.year === Number(date.slice(0, 4)));
    notes.push("One line from shore. Two lines from a boat in the following open water only.");
    if (rule?.area) notes.push(rule.area);
  } else notes.push("One line for open-water angling unless a listed exception applies.");
  if (zone !== "1") notes.push("Maximum four hooks per line unless a lower limit applies.");
  notes.push(
    ...(book.data.fishing.notes[zone] ?? []).filter(
      (t) => q.residency === "visitor" || !/Non-Canadian/i.test(t),
    ),
  );
  if (management[zone])
    notes.push(
      "Bait management zone · " +
        management[zone] +
        ". Keep baitfish and leeches within their zone unless dead and preserved or covered by an exception.",
      "Outside your home bait zone, buy baitfish and leeches from a licensed seller, carry the receipt and use them within two weeks. Preserved dead bait is exempt.",
    );
  else if (zone !== "1")
    notes.push(
      (zone === "20" ? "Except Prince Edward County, this zone is part of the Great Lakes. " : "") +
        "You can bring baitfish and leeches from an adjacent bait zone into the Great Lakes or Ottawa River. " +
        "Use locally harvested bait in the same water. Only take it out for immediate disposal more than 30 m from water, unless dead and preserved.",
    );
  if (Number(zone) >= 12)
    notes.push(
      "Targeting common carp only? Up to three lines with plant bait or artificial corn. Keep shore lines within 2 m of each other or all lines aboard your boat. Release other species immediately.",
    );
  notes.push(
    "Never release live bait into the water. Dispose of bait and its water more than 30 m from any waterbody.",
  );
  return notes;
}

function quotaPanel(period: FishPeriod, selected: Filters["licence"]) {
  const panel = div("od-quota");
  for (const licence of ["sport", "conservation"] as const) {
    const values = period.limits[licence];
    const rows = div(
      "od-quota-line" + (selected === licence ? " is-selected" : ""),
      element("strong", "", licence === "sport" ? "Sport" : "Conservation"),
    );
    if (!values.length)
      rows.append(fine((licence === "sport" && period.sportWarning) || "No limit specified in this entry."));
    for (const value of values) {
      const label = /daily.*and possession/i.test(value)
        ? "Daily and possession"
        : /Daily Catch|in one day/i.test(value)
          ? "Daily"
          : /Possession Limit/i.test(value) || values.some((s) => /in one day/i.test(s))
            ? "Possession"
            : "Daily and possession";
      const text = value
        .replace(/^(?:Possession limit\s+)?[SC]\s*[-–:]\s*/i, "")
        .replace(/\s*\((?:Daily Catch and Retain(?: and Possession)?|Possession) Limit\)$/i, "")
        .replace(/ in one day$/i, "")
        .replace(/;\s*/g, ", ");
      rows.append(element("span", "", label + " · " + text));
    }
    panel.append(rows);
  }
  return panel;
}

function speciesDetails(row: FishResult, q: FishSelection, book: Rulebook, favourites: Favourites) {
  const card = div(
    "od-breakdown",
    div("od-row", element("h4", "", row.name), favourites.save("species", row.key, row.name)),
  );
  if (row.schedule !== "open" && !row.sportWarning) card.append(element("p", "", row.reason));
  if (row.schedule !== "check" && row.schedule !== "none")
    card.append(
      element("strong", "od-range", fishLabels[row.schedule] + " · " + dated(row.from, row.through)),
    );
  const quota = angling(row.schedule) || row.sportWarning ? row : row.nextOpen;
  if (quota) {
    if (quota !== row) card.append(element("strong", "", "Next opening · " + formatDate(quota.from)));
    card.append(quotaPanel(quota, q.licence));
    if (row.name.includes("Bass")) card.append(fine("Largemouth and smallmouth bass count together."));
    if (row.name === "Walleye" || row.name === "Sauger")
      card.append(fine("Walleye and sauger count together unless the water lists separate limits."));
  }
  if (row.next && angling(row.schedule)) card.append(fine(change(row)));
  if (row.nextOpen && row.next && !angling(row.next.schedule) && angling(row.schedule))
    card.append(fine("Reopens " + formatDate(row.nextOpen.from)));
  for (const item of new Set([...row.requirements, ...(quota?.requirements ?? [])]))
    card.append(element("p", "od-condition", item));
  const query: Query = { ...defaults, ...q, activity: "fishing" };
  const periods = row.periods.map((p) =>
    div(
      "od-period",
      element("h5", "", fishLabels[p.schedule]),
      element("span", "od-range", dated(p.from, p.through)),
      ...(angling(p.schedule) ? [quotaPanel(p, q.licence)] : [fine(p.reason)]),
    ),
  );
  card.append(disclosure("Season calendar · inclusive dates", ...periods));
  const legal = row.rules.filter((r) => r.link);
  if (legal.length)
    card.append(
      disclosure(
        "Named-water rules",
        ...legal.map((r) =>
          div(
            "od-period",
            element("h5", "", kindName[r.kind]),
            fine(r.area || ""),
            fine(r.season),
            ...r.limits.map((s) => fine(s)),
            ...r.requirements.map((s) => fine(s)),
          ),
        ),
      ),
    );
  card.append(
    disclosure(
      "Bait, lines and licence rules",
      ...[...gearNotes(q, row.requirements, book), ...licenceNotes(query)].map((t) => element("p", "", t)),
    ),
    disclosure(
      "Official sources and checks",
      official(book, [
        "fmz-" + q.zone,
        "order-" + q.zone,
        q.date.startsWith("2027") ? "fish-pdf-2027" : "fish-pdf",
        ...row.sources,
      ]),
    ),
  );
  return card;
}

function speciesList(rows: FishResult[], q: FishSelection, book: Rulebook, favourites: Favourites) {
  const list = div("od-groups");
  const cards = new Map<string, HTMLDetailsElement>();
  const changes = rows
    .filter((r) => r.next && r.schedule !== "check")
    .sort((a, b) => a.next!.from.localeCompare(b.next!.from) || a.name.localeCompare(b.name));
  if (changes.length) {
    const events = element(
      "details",
      "od-changes",
      element(
        "summary",
        "",
        icon("calendar"),
        element("strong", "", "Next changes (" + changes.length + ")"),
        element("span", "", "From " + formatDate(changes[0].next!.from)),
        icon("down"),
      ),
    );
    for (const r of changes) {
      const next = r.next!;
      const date = element("time", "", formatDate(next.from));
      date.dateTime = next.from;
      const action = button(
        "",
        () => {
          const card = cards.get(r.key)!;
          card.open = true;
          card.querySelector("summary")?.focus({ preventScroll: true });
          card.scrollIntoView({ block: "start" });
        },
        "od-event",
      );
      action.append(
        date,
        div(
          "od-event-body",
          element("strong", "", r.name),
          element(
            "small",
            "",
            next.schedule === r.schedule ? "Limits or conditions change" : fishLabels[next.schedule],
          ),
        ),
        icon("next"),
      );
      events.append(action);
    }
    list.append(events);
  }
  for (const s of order) {
    const group = rows.filter((r) => r.schedule === s);
    if (!group.length) continue;
    if (!q.species) {
      const heading = element(
        "h3",
        "od-group " + s,
        element("i"),
        fishLabels[s],
        element("span", "", String(group.length)),
      );
      heading.dataset.status = s;
      heading.tabIndex = -1;
      list.append(heading);
    }
    for (const r of group) {
      const line = div("od-species-line", element("strong", "", r.name), element("small", "", change(r)));
      const node = element(
        "details",
        "od-animal",
        element("summary", "", line, flag(fishLabels[s], s), icon("down")),
      );
      node.dataset.species = r.key;
      node.dataset.status = s;
      node.dataset.review = r.review;
      const open = () => {
        if (node.open && !node.querySelector(".od-breakdown"))
          node.append(speciesDetails(r, q, book, favourites));
      };
      node.ontoggle = open;
      if (q.species) {
        node.open = true;
        open();
      }
      cards.set(r.key, node);
      list.append(node);
    }
  }
  if (!q.species) list.prepend(totals(rows, list));
  return list;
}

interface FishingActions {
  choose: (place: Place, frame?: boolean) => void;
  zone: (zone: string, frame?: boolean) => void;
  confirmZone: (zone: string) => void;
  clearSpecies: () => void;
  zoom: () => void;
  date: (day: string) => void;
}
type Location = ReturnType<Places["lookup"]>;
const metres = (m: number) => (m < 1000 ? Math.round(m) + " m" : (m / 1000).toFixed(1) + " km");
function accessInfo(site: AccessSite) {
  return [
    site.kind,
    site.parking === undefined ? "" : site.parking ? "Parking listed" : "No parking listed",
    site.accessible ? "Accessible" : "",
    site.fee ? "Fee listed" : "",
    site.surface,
    site.owner,
  ]
    .filter(Boolean)
    .join(" · ");
}

function reachTitle(r: Rule, day: string) {
  if (r.mode === "inherit")
    return r.species === "All species" ? "Local restrictions" : r.species + " · Local limits";
  const subject = r.kind === "sanctuary" ? "Sanctuary" : r.species;
  if (r.review && !r.resolved) return subject + " · " + r.review;
  if (r.mode === "closed" && r.windows.length) {
    const current = r.windows.find(([a, b]) => a <= day && day <= b);
    const next = r.windows.find(([a]) => a > day);
    if (current && current[0].endsWith("-01-01") && current[1].endsWith("-12-31"))
      return subject + " · Closed all year";
    const dates = r.windows.map(([a, b]) => dated(a, b)).join(" and ");
    return (
      subject +
      (current
        ? " · Closed through " + formatDate(current[1])
        : next
          ? " · Closes " + formatDate(next[0])
          : " · Outside the closure") +
      " · " +
      dates
    );
  }
  return subject + " · " + r.season;
}
function activeDescriptions(places: Places, link: string, q: FishSelection) {
  return (places.book.byLink.get(link) ?? []).filter(
    (r) =>
      r.year === Number(q.date.slice(0, 4)) &&
      (!q.zone || r.zone === q.zone) &&
      (r.kind !== "visitor" || q.residency === "visitor"),
  );
}
function scopeChoices(
  places: Places,
  items: Place[],
  q: FishSelection,
  actions: FishingActions,
  origin?: Place,
) {
  const rows = items
    .map((item) => ({ item, rules: activeDescriptions(places, item.id, q) }))
    .filter(({ rules }) => rules.length);
  if (!rows.length) return;
  const list = pageable(
    rows,
    ({ item, rules }) => {
      const label = [...new Set(rules.map((r) => r.area))].join(" / ");
      const primary =
        rules.find((r) => r.kind === "sanctuary" || (q.species && matches(r, q.species))) ?? rules[0];
      const desc = reachTitle(primary, q.date);
      return choice(label, desc + " · Use this section", () =>
        actions.choose(
          {
            ...item,
            label,
            origin,
            confirmed: true,
            point: origin?.point ?? item.point,
            zones: [...new Set(rules.map((r) => r.zone))],
          },
          !origin,
        ),
      );
    },
    { label: "Filter waters and sections", text: ({ item }) => item.label, size: 6 },
  );
  return disclosure(
    (origin ? "Sections and sanctuaries" : "Named-water rules and sanctuaries") + " (" + rows.length + ")",
    fine("Choose a description only if it matches where you’ll fish."),
    list,
  );
}

function localPanel(
  places: Places,
  q: FishSelection,
  place: Place | undefined,
  hit: Location,
  favourites: Favourites,
  actions: FishingActions,
) {
  const panel = div("od-local");
  const book = places.book;
  let closure = false;
  if (place) {
    const water = place.type === "water" ? place : place.origin?.type === "water" ? place.origin : undefined;
    const back = place.origin;
    const clear = button(
      back ? "Back" : "Clear place",
      () => (back ? actions.choose(back, false) : actions.zone(q.zone, false)),
      "od-link",
    );
    const name =
      place.type === "reach" ? (place.confirmed ? "Selected section" : "Confirm section") : place.label;
    panel.append(
      div(
        "od-row",
        element("strong", "", name),
        clear,
        ...(water ? [favourites.save("waters", water.id, water.label)] : []),
      ),
    );
    if (place.type === "reach") {
      const rules = activeDescriptions(places, place.id, q);
      const area = rules[0]?.area ?? place.label;
      panel.append(fine(area));
      for (const r of rules.filter((item) => item.kind === "sanctuary"))
        panel.append(element("strong", "od-range", reachTitle(r, q.date)));
      if (!rules.length)
        panel.append(
          fine("This description has no entry for the selected year and residency. Zone rules are shown."),
        );
      else if (!place.confirmed) {
        panel.append(
          fine("The zone calendar below excludes this section until you select it."),
          button("Use this section", () => actions.choose({ ...place, label: area, confirmed: true }, false)),
        );
      }
    }
    if (place.type === "water") {
      const whole = new Set(q.links);
      const options = [
        ...(place.links ?? []).flatMap((id) => (whole.has(id) ? [] : (places.all.get("reach:" + id) ?? []))),
        ...places.similarSanctuaries(place),
      ];
      const choices = scopeChoices(places, options, q, actions, place);
      const matched = (q.links ?? []).flatMap((id) => activeDescriptions(places, id, q));
      if (matched.length) {
        const titles = [
          ...new Set(
            matched
              .filter((r) => r.mode === "closed" || r.mode === "restricted")
              .map((r) => reachTitle(r, q.date)),
          ),
        ];
        panel.append(fine("Whole-water rules included" + (titles.length ? " · " + titles.join(" · ") : ".")));
      } else panel.append(fine("Zone calendar only. A water marker cannot identify your section."));
      if (choices) {
        const important = options.filter((o) =>
          activeDescriptions(places, o.id, q).some((r) => r.kind === "sanctuary"),
        );
        if (important.length) panel.append(fine("A fish sanctuary may apply. Confirm the section below."));
        choices.open = !!important.length && options.length <= 2;
        panel.append(choices);
      }
    }
    if (place.type === "access" && place.access)
      panel.append(
        fine(accessInfo(place.access)),
        fine(position(place.access.point) + " · Confirm access and fees with the operator."),
      );
    if (place.type === "point" || place.type === "access") {
      if (place.accuracy) panel.append(fine(place.hint));
      if (hit.uncertain) {
        panel.append(
          fine(
            q.uncertain || !q.zone
              ? "Near a boundary or unmapped area. Confirm your fishing zone."
              : "Using the zone you selected. Local boundaries may still be uncertain.",
          ),
        );
        if (q.zone && q.uncertain)
          panel.append(button("Use " + fmz(q.zone), () => actions.confirmZone(q.zone)));
      }
      const hints = places
        .waterHints(place)
        .filter(({ place: p }) => p.type !== "reach" || activeDescriptions(places, p.id, q).length);
      panel.append(
        fine(
          "A pin or launch does not establish a legal reach. Select the water or section you intend to fish.",
        ),
      );
      if (hints.length) {
        const options = disclosure(
          "Waters and sanctuaries nearby",
          ...hints.map(({ place: p, metres: m, shoreline }) =>
            choice(p.label, (shoreline ? "Shoreline match" : metres(m) + " to marker") + " · " + p.hint, () =>
              actions.choose({ ...p, origin: place }, false),
            ),
          ),
        );
        panel.append(options);
      }
    }
    if (place.point) {
      const access = places
        .nearby(place.point, "fishing", 7, true)
        .filter(({ item }) => item.key !== place.key)
        .slice(0, 6);
      if (access.length)
        panel.append(
          disclosure(
            "Nearby fishing access (" + access.length + ")",
            fine(
              "Distances are straight-line estimates. A listed launch, shore or parking area does not guarantee public access or permission to fish.",
            ),
            ...access.map(({ item, metres: m }) =>
              choice(item.label, metres(m) + " · " + accessInfo(item.access!), () => actions.choose(item)),
            ),
          ),
        );
    }
    const areaRef = places.referencedAreas(place, hit.areas);
    const areas = [...hit.areas, ...areaRef];
    const applied = hit.areas.flatMap((a) => localRules(a, "fishing", q.date));
    const closed = applied.find((r) => r.effect === "closed");
    const exact = place.type === "point" || place.type === "access" || place.type === "area";
    if (closed) {
      closure = exact;
      panel.append(
        div(
          "od-advice closed",
          icon("alert"),
          element(
            "span",
            "",
            (exact ? "Listed site closure · " : "Closure near the reference point · ") + closed.text,
          ),
        ),
      );
    }
    if (areas.length) {
      const query: Query = { ...defaults, ...q, activity: "fishing" };
      panel.append(
        disclosure(
          "Local rules and contacts (" + areas.length + ")",
          fine(
            "Local rules can restrict fishing or access. Confirm boundaries, including those of nearby sites.",
          ),
          ...areas.map((a) => authorityCard(a, query, book)),
        ),
      );
    }
    if (hit.missing.length) panel.append(fine("Unmatched boundary · " + hit.missing.join(", ")));
  }
  if (q.zone) {
    const links = new Set(
      book
        .zoneRules("fishing", q.zone)
        .filter(
          (r) =>
            r.link &&
            r.year === Number(q.date.slice(0, 4)) &&
            (!q.species || matches(r, q.species)) &&
            !q.links?.includes(r.link),
        )
        .map((r) => r.link!),
    );
    const choices = scopeChoices(
      places,
      [...links].flatMap((id) => places.all.get("reach:" + id) ?? []),
      q,
      actions,
    );
    if (choices) panel.append(choices);
    if (!place) panel.prepend(fine("Zone-wide dates. Search a lake or river for exceptions."));
    if (!q.species) {
      const requirements = (q.links ?? [])
        .flatMap((id) => activeDescriptions(places, id, q))
        .flatMap((r) => r.requirements);
      const query: Query = { ...defaults, ...q, activity: "fishing" };
      panel.append(
        disclosure(
          "Bait, lines and licence rules",
          ...[...gearNotes(q, requirements, book), ...licenceNotes(query)].map((text) =>
            element("p", "", text),
          ),
        ),
      );
    }
    if (q.method === "ice")
      panel.append(fine("Ice fishing uses angling dates. The map does not assess ice safety."));
    if (q.residency === "visitor" && ["2", "4", "5", "6"].includes(q.zone))
      panel.append(
        fine(
          q.zone === "5"
            ? book.data.fishing.notes["5"][0]
            : "Non-Canadian residents camping on Crown land must use Conservation limits.",
        ),
      );
  }
  return { panel, closure };
}

function zoneList(
  places: Places,
  q: FishSelection,
  summaries: FishZone[],
  codes: string[],
  favourites: Favourites,
  actions: FishingActions,
) {
  const rows = summaries.filter((s) => !codes.length || codes.includes(s.zone));
  const name = places.book.species.fishing.get(q.species);
  const head = div(
    "od-section-head",
    div(
      "od-row",
      element("h2", "", name ?? "Fisheries management zones"),
      name ? favourites.save("species", q.species, name) : element("span", "od-count", String(rows.length)),
    ),
  );
  const list = div("od-units");
  if (codes.length) head.append(fine("Confirm the FMZ for this location to see its calendar."));
  else head.append(fine("Choose a zone, or search for a lake or river. Select a species to compare zones."));
  if (name) {
    head.append(totals(rows, list));
    rows.sort((a, b) => order.indexOf(a.schedule) - order.indexOf(b.schedule));
    const only = places.namedWatersOnly(q.species);
    const named = scopeChoices(places, only, q, actions);
    if (named) head.append(named);
  }
  for (const r of rows) {
    const action = button(
      "",
      () => (codes.length ? actions.confirmZone(r.zone) : actions.zone(r.zone)),
      "od-unit",
    );
    action.dataset.zone = r.zone;
    action.dataset.status = r.schedule;
    action.dataset.review = r.review;
    const result = element("span", "od-numbers");
    if (r.selected)
      result.append(flag(fishLabels[r.schedule], r.schedule), element("small", "", change(r.selected)));
    else {
      if (r.open || !r.check) result.append(element("span", "open", r.open + " open"));
      if (r.release) result.append(element("span", "release", r.release + " release only"));
      if (r.restricted) result.append(element("span", "restricted", r.restricted + " conditional"));
      if (r.closed) result.append(element("span", "closed", r.closed + " closed"));
      if (r.check) result.append(element("span", "restricted", r.check + " need confirmation"));
    }
    action.append(
      div(
        "od-unit-copy",
        element("span", "od-unit-id", fmz(r.zone)),
        element("span", "od-unit-areas", fishingIndex[r.zone].label),
      ),
      result,
      icon("next"),
    );
    list.append(action);
  }
  return div("od-province", head, list);
}

export function fishingSelection(places: Places, place?: Place) {
  if (place?.type === "water") return fishLinks(places.book, place.id);
  if (place?.type === "reach" && place.confirmed)
    return fishLinks(places.book, place.origin?.type === "water" ? place.origin.id : undefined, place.id);
  if (place?.type === "area" && place.id === "park-algonquin") return ["s107036007"];
  if (place?.type === "area" && place.id === "park-quetico") return ["w125208815"];
  return [];
}

export function fishingDirectory(
  places: Places,
  place: Place | undefined,
  hit: Location,
  q: FishSelection,
  rows: FishResult[],
  summaries: FishZone[],
  favourites: Favourites,
  actions: FishingActions,
) {
  const body = div("od-directory");
  const guide = places.book.data.fishing;
  const outside = q.date < guide.from || q.date > guide.through;
  if (q.zone) {
    const back = button("All zones", () => actions.zone(""), "od-link");
    back.prepend(icon("back"));
    const buttons = div("od-head-actions", back);
    if (q.species) buttons.append(button("All species", actions.clearSpecies, "od-link"));
    const selected = fmz(q.zone);
    const heading = div(
      "od-section-head",
      div("od-row", buttons, favourites.save("zones", "fmz:" + q.zone, selected)),
    );
    const select = element("select", "od-jump");
    select.setAttribute("aria-label", "Fisheries management zone");
    select.id = "od-zone";
    for (const code of places.book.units.fishing) select.add(new Option(fmz(code), code));
    select.value = q.zone;
    select.onchange = () => actions.zone(select.value);
    const zoom = button("Zoom to zone", actions.zoom, "od-link");
    zoom.prepend(icon("map"));
    heading.append(
      div("od-row", element("h2", "od-title", selected, icon("down"), select), zoom),
      fine(fishingIndex[q.zone].label),
    );
    body.append(heading);
  }
  const { panel, closure } = localPanel(places, q, place, hit, favourites, actions);
  if (
    place &&
    q.species &&
    rows.length === 1 &&
    !outside &&
    !closure &&
    (place.type !== "reach" || place.confirmed)
  ) {
    const row = rows[0];
    const scoped = q.links?.length ? "" : "Zone-wide · ";
    const summary = div(
      "od-focus-result",
      div("od-row", element("strong", "", scoped + row.name), flag(fishLabels[row.schedule], row.schedule)),
      fine(change(row)),
    );
    panel.firstElementChild?.after(summary);
  }
  if (place || q.zone) body.append(panel);
  if (outside) {
    const nearest = q.date < guide.from ? guide.from : guide.through;
    body.append(
      div(
        "od-coverage",
        fine("Fishing · " + dated(guide.from, guide.through)),
        button("View " + formatDate(nearest), () => actions.date(nearest), "od-link"),
      ),
    );
  } else if (q.zone) {
    const items = speciesList(rows, q, places.book, favourites);
    body.append(closure ? disclosure("General seasons outside the listed closure", items) : items);
  } else body.append(zoneList(places, q, summaries, hit.zones, favourites, actions));
  const caption = q.zone
    ? fmz(q.zone) + (q.species && rows.length ? " · " + rows[0].name : "")
    : place?.label || "All 20 fishing zones";
  const note = outside
    ? "Outside guide"
    : closure
      ? "Local closure listed"
      : q.zone
        ? q.species && rows.length
          ? fishLabels[rows[0].schedule]
          : rows.filter((r) => r.schedule === "open").length +
            " open · " +
            rows.filter((r) => r.schedule === "release").length +
            " release only"
        : "Browse fisheries management zones";
  return { body, caption, note, outside };
}
