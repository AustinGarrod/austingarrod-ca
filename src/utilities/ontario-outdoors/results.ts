import type { Favourites } from "./favourites";
import type { Activity } from "./library";
import type { Place, Places } from "./places";
import { fishingIndex } from "./places";
import { zoneKind, type Boundary } from "./geo";
import {
  formatDate,
  kindName,
  matches,
  statusText,
  zoneName,
  type Authority,
  type Decision,
  type Query,
  type Rule,
  type Status,
} from "./model";
import { seasonLabel, filterLabel } from "./seasons";
import { limitsFor, localRules, recent, zoneMaps, type Rulebook } from "./rules";
import {
  button,
  checked,
  choice,
  dated,
  disclosure,
  div,
  element,
  external,
  fine,
  flag,
  icon,
  pageable,
  sourceLink,
  title,
} from "./ui";

export interface Selection {
  places: Places;
  place?: Place;
  query: Query;
  missing: string[];
  favourites: Favourites;
  choose: (place: Place) => void;
  clear: () => void;
  zone: (id: string) => void;
  species: (id: string) => void;
  search: () => void;
  map: () => void;
  filterDates: (onlyActive: boolean) => void;
  allSeasons: () => void;
  about: () => void;
}

export function seasonMatch(d: Decision) {
  return (
    d.status !== "closed" &&
    d.active.some((r) => r.mode === "open" && r.kind !== "visitor" && r.species !== "All species") &&
    !d.active.some((r) => r.mode === "closed")
  );
}

export function licenceNotes(q: Query) {
  if (q.activity === "trapping")
    return [
      "Confirm the required training and your trapping licence area, dates and quotas. Get written permission for private land. A hunting licence does not cover trapping.",
      "Record harvest quantities, date and initials within 24 hours of the species closing date. For several licensed areas with different seasons, use the latest closing date. Submit the report by June 10 following licence issuance (O. Reg. 667/98, s. 13).",
    ];
  const fishing = q.activity === "fishing";
  const proof =
    q.date >= "2026-12-10"
      ? [
          "Your current printed licence summary or the digital summary in FishHuntON can show your valid Outdoors Card. This guide cannot serve as licence proof.",
          fishing
            ? "A valid fishing licence printed on the back of your Outdoors Card can also serve as proof."
            : "A valid small game licence can also appear on the back of your plastic Outdoors Card.",
        ]
      : [];
  if (q.activity === "hunting")
    return [
      "Carry your Outdoors Card, proof of the right licence and the tags for your hunt. Check class, draw, validation, reporting and any landowner consent before going.",
      ...proof,
      ...(q.date >= "2027-01-01"
        ? [
            "Ontario lists a FishHuntON digital tag option starting in 2027. Check the current species rules and tagging requirements before choosing your format.",
          ]
        : []),
      q.residency === "ontario"
        ? "Confirm Ontario residency and accreditation."
        : "Non-resident seasons and eligibility can differ. Confirm accreditation and any guide or outfitter requirement.",
      "Migratory game birds have federal permits, stamp, district and species limits in addition to Ontario rules.",
    ];
  return [
    "Check your Outdoors Card and licence before fishing. A one-day Sport licence is a separate option. S means Sport and C means Conservation.",
    ...proof,
    q.residency === "visitor"
      ? "Visitors under 18 may share a licensed adult’s limit when accompanied. Check separate rules for non-Canadian residents and Crown land camps."
      : "Ontario and other Canadian residents under 18 or 65 and over can use qualifying identification. Sport limits apply under that exemption.",
    "Check the combined limits, bait restrictions and special rules for the water. Catch and possession limits include fish kept elsewhere.",
  ];
}

function windows(r: Rule) {
  if (!r.windows.length) return r.season;
  const dates = r.windows.map(([a, b]) => dated(a, b)).join(" · ");
  if (r.mode === "closed") return "Closed · " + dates;
  if (r.mode === "restricted") return r.season + " · " + dates;
  return dates;
}
// Every date in the schedule belongs to a specific rule. Highlighting a period
// never overrides a stale source, local closure or licence restriction.
function scheduleRows(rules: Rule[]) {
  return rules
    .flatMap((r) => r.windows.map(([start, end]) => ({ r, start, end })))
    .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

function firstSeason(d: Decision, date: string) {
  if (d.rules.some((r) => r.seasonType)) {
    const dates = scheduleRows(d.rules);
    const onDay = dates.filter(({ start, end }) => start <= date && date <= end);
    const nearest = onDay[0] ?? dates.find((t) => t.start > date) ?? dates.at(-1);
    if (nearest) {
      const other = onDay.length > 1 ? " +" + (onDay.length - 1) : "";
      return seasonLabel(nearest.r) + other + " · " + dated(nearest.start, nearest.end);
    }
    const rule = d.rules[0];
    return seasonLabel(rule) + " · " + rule.season;
  }
  const r =
    d.active.find((r) => r.mode === "closed") ??
    d.active.find((r) => r.mode === "open") ??
    d.rules.find((r) => r.link && r.mode === "open" && r.species !== "All species") ??
    d.rules.find((r) => r.windows.length);
  return r ? windows(r) : "No applicable period in this edition";
}
const status = (d: Decision) =>
  flag(
    d.status === "restricted" && d.rules.some((r) => r.seasonType)
      ? "Dates match · conditions apply"
      : statusText[d.status],
    d.status,
  );

function schedule(d: Decision, q: Query, book: Rulebook) {
  const list = div("od-calendar");
  const all = scheduleRows(d.rules);
  const matching = all.filter(({ start, end }) => start <= q.date && q.date <= end);
  const future = all.filter(({ start }) => start > q.date);
  const past = all.filter(({ end }) => end < q.date).reverse();
  const periods = [...matching, ...future, ...past];
  const hasDate = matching.length > 0;
  for (const { r, start, end } of periods) {
    const includesDay = start <= q.date && q.date <= end;
    const paused = d.status === "check" || d.status === "local";
    const stamp = paused
      ? document.createTextNode("")
      : !includesDay
        ? flag(end < q.date ? "Ended" : "Upcoming", "other")
        : r.canadian && q.residency === "visitor"
          ? flag("Closed", "closed")
          : d.status === "closed"
            ? status(d)
            : r.conditional && d.status === "open"
              ? flag("Conditional", "restricted")
              : flag("On this date", d.status === "restricted" ? "restricted" : "open");
    const summary = element(
      "summary",
      "",
      element(
        "span",
        "od-period-name",
        element("strong", "", seasonLabel(r) || kindName[r.kind]),
        element("span", "od-dates", icon("calendar"), dated(start, end)),
      ),
      stamp,
      icon("next"),
    );
    const context = [
      r.district && r.district + " district",
      r.resident === "resident" ? "Ontario residents" : r.resident ? "Non-residents" : "",
      r.area,
    ]
      .filter(Boolean)
      .join(" · ");
    const contents = div("od-detail");
    if (context) contents.append(fine(context));
    for (const limit of r.limits) contents.append(element("p", "od-limit", limit));
    for (const requirement of r.requirements) contents.append(element("p", "", requirement));
    if (r.kind === "trap") contents.append(...licenceNotes(q).map((t) => element("p", "", t)));
    const source = book.sources.get(r.source);
    if (source) contents.append(sourceLink(source));
    const card = element(
      "details",
      "od-event" + (includesDay && !paused && d.status !== "closed" ? " od-on-date" : ""),
      summary,
      contents,
    );
    card.open = includesDay || (!hasDate && periods.length === 1);
    list.append(card);
  }
  for (const r of d.rules) if (!r.windows.length) list.append(ruleText(r, q, book));
  return list;
}
function ruleText(r: Rule, q: Query, book: Rulebook) {
  const node = element("article", "od-rule");
  const when = windows(r);
  const type = [
    seasonLabel(r) || kindName[r.kind],
    r.district,
    r.resident === "resident" ? "Ontario residents" : r.resident ? "Non-residents" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  node.append(element("h4", "", type));
  if (r.review && !r.resolved)
    node.append(div("od-note", flag("Check current rules", "check"), fine(r.review)));
  if (r.area) node.append(element("p", "od-area", r.area));
  node.append(element("p", "od-period", when));
  if (r.mode === "open" && r.season !== when && q.activity === "fishing") node.append(fine(r.season));
  if (r.species.includes("combination")) node.append(fine(r.species));
  const selected = limitsFor(r, q.licence);
  for (const limit of r.limits)
    node.append(element("p", selected.includes(limit) ? "od-limit" : "od-fine", limit));
  for (const text of r.requirements) node.append(element("p", "", text));
  const source = book.sources.get(r.source);
  if (source) node.append(sourceLink(source));
  return node;
}

export function authorityCard(a: Authority, q: Query, book: Rulebook, selected = false) {
  const active = localRules(a, q.activity, q.date);
  const node = div("od-authority");
  const contact = external("Contact", a.contact);
  if (selected) {
    // The place heading already names the authority. Keep its contact beside the warning.
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", a.name);
  } else node.append(element("h4", "", a.name));
  if (!a.complete) {
    const warning = flag("Check local rules", "local");
    node.append(selected ? div("od-actions", warning, contact) : warning);
  }
  if (!active.length)
    node.append(
      fine(
        "Confirm access, temporary closures and applicable " +
          q.activity +
          " rules directly with the authority.",
      ),
    );
  const shared = new Set(["park-general", "park-wilderness", "ca-conduct"]);
  const groups = new Map<string, typeof active>();
  for (const rule of active) {
    if (!groups.has(rule.source)) groups.set(rule.source, []);
    groups.get(rule.source)!.push(rule);
  }
  const access = div("od-stack");
  for (const [id, rows] of groups) {
    // Keep a site closure prominent even when the underlying law also covers other properties.
    const section = shared.has(id) && rows.every((r) => r.effect === "note") ? access : node;
    const source = book.sources.get(id);
    const check = book.data.bulletin?.checks[id];
    if (!recent(check, Date.now()))
      section.append(
        fine(
          check?.pending && check.previouslyReviewed !== false
            ? "Source changed · review pending"
            : "Check current rules",
        ),
      );
    for (const r of rows) {
      section.append(element("p", "", element("strong", "", r.applies + ". "), r.text));
      if (r.from || r.through)
        section.append(
          fine(
            [r.from && "From " + formatDate(r.from), r.through && "Until " + formatDate(r.through)]
              .filter(Boolean)
              .join(" · "),
          ),
        );
    }
    if (source) section.append(sourceLink(source));
  }
  if (access.childElementCount) {
    const heading =
      q.activity !== "fishing"
        ? "Access and permits"
        : a.kind === "authority"
          ? "Wading, boats and access"
          : "Park access, ice shelters and power boats";
    const panel = disclosure(heading, access);
    panel.open = active.every((r) => shared.has(r.source));
    node.append(panel);
  }
  if (active.some((r) => r.source === "park-seasons")) {
    const areas = book.sources.get("hunt-areas");
    if (areas) node.append(external("Legal area descriptions · Part 3", areas.url));
  }
  if (a.kind === "park") {
    const alerts = book.sources.get("parks-notices");
    if (alerts) node.append(sourceLink(alerts));
  }
  const links = div("od-actions");
  if (!selected || a.complete) links.append(contact);
  if (
    a.reference &&
    a.reference !== a.contact &&
    !active.some((r) => book.sources.get(r.source)?.url === a.reference)
  )
    links.append(external("Authority page", a.reference));
  const telephone = (number: string, label?: string, ext?: string) => {
    const digits = number.replace(/\D/g, "");
    const tel = element("a", "od-link", (label ? label + " · " : "") + number + (ext ? " ext. " + ext : ""));
    tel.href =
      "tel:" +
      (digits.length === 10 ? "+1" : digits.length === 11 ? "+" : "") +
      digits +
      (ext ? ";ext=" + ext : "");
    links.append(tel);
  };
  if (a.phone) telephone(a.phone, a.phoneLabel, a.extension);
  if (a.secondPhone) telephone(a.secondPhone.number, a.secondPhone.label);
  if (links.childElementCount) node.append(links);
  return node;
}

export function official(book: Rulebook, ids: string[]) {
  return div(
    "od-links",
    ...[...new Set(ids)].flatMap((id) => {
      const src = book.sources.get(id);
      if (!src) return [];
      const check = book.data.bulletin?.checks[id];
      const state = check?.pending
        ? "Awaiting review"
        : !check?.approved
          ? "Verification incomplete"
          : checked(check.checkedAt);
      return [div("od-source", sourceLink(src), fine(state))];
    }),
  );
}

function reachList(rows: Rule[], s: Selection) {
  const { places, query: q } = s;
  return pageable(
    rows,
    (r) => {
      const p = r.link && places.all.get("reach:" + r.link);
      const body = ruleText(r, q, places.book);
      if (p && p.id !== s.place?.id)
        body.append(button("Use this description", () => s.choose(p), "od-link"));
      return disclosure((r.area ? r.area.split(" - ")[0].slice(0, 90) + " · " : "") + r.species, body);
    },
    {
      label: "Filter exceptions by place or species",
      text: (r) => [r.area, r.species, kindName[r.kind]].join(" "),
      size: 8,
    },
  );
}

function directory(s: Selection) {
  const choices = [...s.places.all.values()].filter((t) => t.type === "area");
  return disclosure(
    "Find a park or municipality",
    pageable(choices, (p) => choice(p.label, p.hint, () => s.choose(p)), {
      label: "Park, municipality or authority",
      text: (p) => [p.label, p.hint].join(" "),
      size: 5,
    }),
  );
}

function confirmWater(s: Selection) {
  const { place, places, query: q } = s;
  if (q.activity !== "fishing" || !place?.point || (place.type !== "point" && place.type !== "access"))
    return [];
  const choices = places.waterHints(place).map(({ place: item, shoreline, metres }) => {
    const kind = item.type === "reach" ? "Sanctuary" : "Named water";
    const hint = shoreline
      ? "Mapped shoreline"
      : kind + " · " + (metres / 1000).toFixed(1) + " km to reference point";
    return choice(item.label, hint, () => s.choose({ ...item, origin: place }));
  });
  const node = div(
    "od-note od-water-check",
    heading("Confirm the water"),
    fine(
      "The dates below cover the zone. Check the exact water and sanctuary boundaries for local exceptions.",
    ),
  );
  if (choices.length) node.append(choices[0]);
  if (choices.length > 1) node.append(disclosure("Other nearby rules", ...choices.slice(1)));
  if (!choices.length) node.append(button("Search for a named water", s.search, "od-link"));
  return [node];
}

function nearby(s: Selection) {
  const { place, places, query: q } = s;
  if (!place?.point) return [];
  const matches = places.nearby(place.point, q.activity, 8).filter((r) => r.item.key !== place.key);
  const access =
    q.activity === "fishing"
      ? places.nearby(place.point, q.activity, 6, true).filter((r) => r.item.key !== place.key)
      : [];
  const group = (title: string, items: typeof matches, note: string) =>
    items.length
      ? [
          disclosure(
            title,
            fine(note),
            ...items.map(({ item, metres }) =>
              choice(item.label, (metres / 1000).toFixed(1) + " km · " + item.hint, () => s.choose(item)),
            ),
          ),
        ]
      : [];
  return [
    ...group(
      "Nearby launches and shore access",
      access,
      "Orange dots show mapped sites. Check signs, permission and fees. Distances are straight lines from the pin.",
    ),
    ...group(
      "Nearby places",
      matches,
      "Distances are to reference points. Proximity does not establish which rule applies.",
    ),
  ];
}
function localSection(s: Selection) {
  const { places, query: q } = s;
  const focus = s.place?.area;
  const areas = (q.local ?? []).filter((a) => a.id !== focus?.id);
  const related = places.referencedAreas(s.place, q.local ?? []);
  const content = div("od-local", element("h3", "od-heading", "Local rules"));
  if (s.missing.length) content.append(fine("Unmatched areas · " + s.missing.join(", ")));
  if (!focus && !areas.length && !related.length) {
    content.append(
      flag("Check local rules", "local"),
      fine(
        "Search for the municipality, park or conservation authority. Access rules and site closures can change within a zone.",
      ),
    );
    const mnr = places.book.authorities.get("mnr-ontario"),
      parks = places.book.authorities.get("ontario-parks");
    if (mnr && parks)
      content.append(
        div(
          "od-actions",
          external("Ministry contacts", mnr.contact),
          external("Ontario Parks", parks.contact),
        ),
      );
  } else content.append(...areas.map((a) => authorityCard(a, q, places.book)));
  if (related.length)
    content.append(
      heading("Along this water"),
      fine(
        "These authorities cover parts of the water or appear in its legal description. Confirm the exact section and any other local rules.",
      ),
      ...related.map((a) => authorityCard(a, q, places.book)),
    );
  content.append(directory(s));
  return content;
}

function selectedArea(s: Selection, area: Authority) {
  const { places, query: q } = s;
  const card = authorityCard(area, q, places.book, true);
  const reaches = q.activity === "fishing" ? places.mentionedReaches(area) : [];
  if (reaches.length)
    card.append(
      heading("Named water rules"),
      fine("These descriptions mention the area. Select a reach to see its own dates and limits."),
      pageable(reaches, (p) => choice(p.label, p.hint, () => s.choose(p)), {
        label: "Filter named water rules",
        text: (p) => p.label,
        size: 4,
      }),
    );
  return card;
}

function placeHeader(s: Selection) {
  const { query: q, place, places, favourites } = s;
  const node = div("od-place");
  const label = place && place.type !== "zone" ? place.label : zoneName(q.activity, q.zone);
  const row = div("od-row", title(label));
  if (place?.type === "water") row.append(favourites.save("waters", place.id, place.label));
  const clear = button(
    q.species ? (q.activity === "fishing" ? "All zones" : "All units") : "All places",
    s.clear,
    "od-link",
  );
  clear.prepend(icon("back"));
  const map = button("Map", s.map, "od-link");
  map.prepend(icon("map"));
  if (place?.origin) {
    const back = button(
      place.origin.type === "access" ? "Back to access site" : "Back to map pin",
      () => s.choose(place.origin!),
      "od-link",
    );
    back.prepend(icon("back"));
    node.append(div("od-actions", back, clear, map));
  } else node.append(div("od-actions", clear, map));
  node.append(row);
  if (place && place.type !== "zone") {
    if (place.type !== "water" || !q.zone) node.append(fine(place.hint));
    if (place.type === "water" && !q.zone)
      node.append(fine("Check each reach description. The pin marks one point on the water."));
    if (place.type === "area")
      node.append(fine("The location is a reference point for this authority. Confirm the specific site."));
    if (place.access) {
      const site = place.access;
      const facts = [
        site.owner && "Ownership · " + site.owner,
        site.surface && "Surface · " + site.surface,
        ...(
          [
            ["Parking", site.parking],
            ["Fees", site.fee],
            ["Accessible", site.accessible],
          ] as const
        ).map(([key, known]) => (known === undefined ? undefined : key + " · " + (known ? "yes" : "no"))),
      ].filter(Boolean);
      const source = places.book.sources.get("fishing-access");
      node.append(
        div(
          "od-note",
          fine(
            "Confirm permission, hours and fees at the site. A launch symbol does not establish access or a fishing season.",
          ),
          ...(facts.length ? [fine(facts.join(" / "))] : []),
          fine(
            site.verified
              ? "Inventory date · " + formatDate(site.verified)
              : "No site inspection date listed.",
          ),
          ...(source ? [sourceLink(source)] : []),
        ),
      );
    }
    const candidates = places.lookup(place, q.activity);
    if (candidates.near)
      node.append(
        fine("Near a mapped boundary. Confirm your exact position against the official description."),
      );
    if (place.type === "water" && !place.links?.some((id) => places.book.byLink.has(id)))
      node.append(
        fine(
          "No exception is linked to this reference point in the workbook. Check the reach description and sanctuary list.",
        ),
      );
    if (place.type !== "district" && candidates.zones.length > 1)
      node.append(
        fine("Several zones may apply. Choose the one covering your location."),
        div("od-actions", ...candidates.zones.map((z) => button(zoneName(q.activity, z), () => s.zone(z)))),
      );
    const units = q.activity !== "fishing" ? places.candidates(place) : [];
    if (units.length && (!q.zone || place.type === "district")) {
      node.append(
        fine("These units overlap the broader geographic area. Confirm your unit on the official map."),
        div("od-zones", ...units.map((u) => button(u, () => s.zone(u)))),
        sourceLink(places.book.sources.get("wmu-map")!),
      );
    }
  }
  if (q.zone) {
    const name = zoneName(q.activity, q.zone);
    const save = favourites.save("zones", zoneKind(q.activity) + ":" + q.zone, name);
    if (!place || place.type === "zone") row.append(save);
    const location =
      q.activity === "fishing"
        ? fishingIndex[q.zone].label
        : places.book.data.hunting.districts[q.zone]?.join(" / ");
    const ref = q.activity === "fishing" ? fishingIndex[q.zone].source : "hunt-areas";
    const source = places.book.sources.get(ref);
    if (place && place.type !== "zone") {
      const info = disclosure(
        name + " · Map and location",
        ...(place.type === "water"
          ? [
              fine(place.hint),
              fine("The pin marks one point on the water. Check the description for each reach."),
            ]
          : []),
        ...(location ? [fine(location)] : []),
        ...(source ? [sourceLink(source)] : []),
      );
      node.append(div("od-place-options", info, save));
    } else {
      node.classList.add("od-simple");
      node.replaceChildren(row);
      row.append(div("od-actions", clear, map));
    }
  }
  return node;
}
const heading = (text: string) => element("h3", "od-heading", text);
function summaryRow(label: string, d: Decision, date: string, action: () => unknown, showStatus: boolean) {
  const b = choice(label, firstSeason(d, date), action);
  if (showStatus) b.insertBefore(status(d), b.lastChild);
  return b;
}

function dateFilter(s: Selection, count: number, label: string, paused: boolean) {
  const row = div("od-row od-match-row", heading(label));
  if (!paused) {
    const active = s.query.onlyActive;
    const toggle = button(
      active ? "Show all" : "Matching dates (" + count + ")",
      () => s.filterDates(!active),
      "od-button od-date-toggle",
    );
    toggle.prepend(icon("calendar"));
    row.append(toggle);
  }
  return row;
}

function waterPicker(s: Selection, waters: Place[]) {
  return div(
    "od-section",
    fine(
      "The rules for this species cover specific waters. Select a water or river section to see its dates and limits.",
    ),
    div("od-list", ...waters.map((p) => choice(p.label, p.hint, () => s.choose(p)))),
  );
}

function compare(s: Selection, states: Record<string, Status>) {
  const { places, query: q } = s,
    book = places.book;
  const rows = book.units[q.activity].map((code) => {
    const d = book.decide({
      ...q,
      zone: code,
      links: undefined,
      local: [],
      point: undefined,
      uncertain: false,
      exactReach: false,
    });
    // A stale boundary can invalidate the map colour while a lookup by number stays useful.
    states[code] = book.health(zoneMaps(q.activity, code), Date.now()).fresh ? d.status : "check";
    return { code, d };
  });
  if (q.activity === "fishing" && rows.every(({ d }) => !d.rules.length)) {
    const waters = places.namedWatersOnly(q.species);
    if (waters.length) {
      return div("od-section", title(book.species.fishing.get(q.species)!), waterPicker(s, waters));
    }
  }
  const applicable = q.seasonType ? rows.filter(({ d }) => d.rules.length) : rows;
  const checkedAll = !!applicable.length && applicable.every((r) => r.d.status === "check");
  const matching = applicable.filter(({ d }) => d.status !== "check" && seasonMatch(d));
  const ordered = [
    ...matching,
    ...applicable.filter(({ d }) => d.status !== "check" && !seasonMatch(d)),
    ...applicable.filter(({ d }) => d.status === "check"),
  ];
  const filtered = q.onlyActive && !checkedAll ? matching : ordered;
  const locate = button("Compare on map", s.map, "od-link");
  locate.prepend(icon("map"));
  const node = div(
    "od-section",
    div("od-row", title(book.species[q.activity].get(q.species) ?? "Species"), locate),
    fine(
      (q.seasonType
        ? filterLabel(q.seasonType)
        : q.activity === "trapping"
          ? "Trapping seasons"
          : "Zone seasons") +
        " for " +
        formatDate(q.date) +
        ". " +
        (q.activity === "fishing"
          ? "Named waters and local restrictions can change these dates."
          : "Confirm local access, licence class and any special conditions."),
    ),
  );
  if (checkedAll)
    node.append(
      div(
        "od-note",
        flag("Check current rules", "check"),
        fine("Published periods are shown below. Confirm current notices before you go."),
      ),
    );
  if (rows.some(({ code, d }) => states[code] !== d.status)) {
    node.append(
      fine("Some boundaries need review. Check the official map before using the seasons listed by number."),
    );
  }
  node.append(
    dateFilter(
      s,
      matching.length,
      filtered.length + " " + (q.activity === "fishing" ? "fishing zones" : "wildlife units"),
      checkedAll,
    ),
    pageable(
      filtered,
      ({ code, d }) => summaryRow(zoneName(q.activity, code), d, q.date, () => s.zone(code), !checkedAll),
      {
        label: "Filter by zone number",
        text: (row) => zoneName(q.activity, row.code),
        size: 20,
      },
    ),
  );
  return node;
}

function bySpecies(s: Selection) {
  const { places, query: q } = s,
    book = places.book;
  const name = (id: string) => book.species[q.activity].get(id) ?? id;
  const entries = (q.species ? [q.species] : book.names(q)).map((id) => ({
    id,
    d: book.decide({ ...q, species: id }),
  }));
  const allCheck = entries.length > 0 && entries.every((e) => e.d.status === "check");
  const node = div("od-section");
  if (q.species) {
    const { d } = entries[0];
    const animal = element("h3", "od-animal", name(q.species));
    node.append(div("od-row od-outcome", animal, status(d)));
    if (q.activity === "fishing" && d.rules.length)
      node.append(
        div(
          "od-summary",
          element("strong", "", firstSeason(d, q.date)),
          fine(
            q.links?.length
              ? "Published dates · Check the exact reach and nearby sanctuaries."
              : "Published dates · " + formatDate(q.date),
          ),
        ),
      );
    const verification = fine(d.reason + " " + checked(d.checkedAt) + ".");
    if (
      q.activity === "fishing" ||
      d.status === "check" ||
      d.status === "local" ||
      d.status === "closed" ||
      !d.rules.length
    )
      node.append(verification);

    if (d.rules.length === 0) {
      const waters = !q.links?.length ? places.namedWatersOnly(q.species, q.zone) : [];
      node.append(
        waters.length
          ? waterPicker(s, waters)
          : fine(
              "No matching rule is available for these filters. Check the official guide for this selection.",
            ),
      );
      if (q.seasonType) node.append(button("Show all season types here", s.allSeasons, "od-link"));
    }
    const special = d.rules.filter((r) => r.link);
    if (special.length)
      node.append(heading("Rules for the selected water"), ...special.map((r) => ruleText(r, q, book)));
    if (special.some((r) => r.mode === "open" && r.species !== "All species" && r.kind !== "visitor"))
      node.append(
        fine(
          "Use the named period for the described reach. Other zone limits and sanctuary closures still apply unless an exception changes them.",
        ),
      );
    const general = d.rules.filter((r) => !r.link);
    if (general.length && q.activity !== "fishing") {
      const summary = fine("Season calendar · " + formatDate(q.date));
      summary.classList.add("od-calendar-day");
      node.append(summary, schedule(d, q, book));
      if (!verification.parentElement) node.append(verification);
    } else if (general.length)
      node.append(heading("Zone dates and limits"), ...general.map((r) => ruleText(r, q, book)));
    node.append(button("See all species here", () => s.species(""), "od-button od-wide"));
  } else {
    if (allCheck)
      node.append(
        div(
          "od-note",
          flag("Check current rules", "check"),
          fine(entries[0].d.reason + " The published dates remain available below."),
        ),
      );
    const rank = (d: Decision) => (d.status === "check" ? 2 : seasonMatch(d) ? 0 : 1);
    const sorted = entries.slice().sort((a, b) => rank(a.d) - rank(b.d));
    const matching = sorted.filter((r) => rank(r.d) === 0);
    const selected = q.onlyActive && !allCheck ? matching : sorted;
    if (!entries.length && q.seasonType)
      node.append(
        fine("No species listed here for " + filterLabel(q.seasonType) + "."),
        button("Show all season types here", s.allSeasons, "od-link"),
      );
    node.append(
      dateFilter(s, matching.length, "Species · " + formatDate(q.date), allCheck || !entries.length),
      fine(
        q.onlyActive && !allCheck
          ? "Only species with matching published dates are shown."
          : allCheck
            ? "Select a species for published dates, limits and conditions."
            : "Species with matching dates appear first. Select a species for limits and conditions.",
      ),
      pageable(selected, ({ id, d }) => summaryRow(name(id), d, q.date, () => s.species(id), !allCheck)),
    );
  }
  const sources = [...new Set(entries.flatMap((e) => e.d.sources))];
  if (!sources.length)
    sources.push(
      ...book.common[q.activity],
      ...(q.activity === "fishing" ? ["fmz-" + q.zone, "order-" + q.zone] : []),
    );
  return { node, sources };
}
function details(s: Selection) {
  const { places, query: q } = s,
    book = places.book;
  const { node, sources } = bySpecies(s);
  const notes = book.data[q.activity]?.notes[q.zone] ?? [];
  if (notes.length) node.prepend(div("od-zone-notes", ...notes.map((t) => fine(t))));
  if (q.activity === "fishing") {
    const all = book.zoneRules("fishing", q.zone);
    const selected = all.filter((r) => r.link && q.links?.includes(r.link));
    const other = all.filter((r) => r.kind === "other");
    const exceptions = all.filter((r) => r.link && r.kind !== "sanctuary" && matches(r, q.species));
    const sanctuaries = all.filter((r) => r.kind === "sanctuary");
    const similar = s.place ? places.similarSanctuaries(s.place) : [];
    if (similar.length)
      node.prepend(
        div(
          "od-note",
          disclosure(
            "Check sanctuary boundaries (" + similar.length + ")",
            fine(
              "The guide lists closed areas with this name. Select the matching description to see its dates.",
            ),
            ...similar.map((p) => choice(p.label, p.hint, () => s.choose(p))),
          ),
        ),
      );
    const categories: [string, Rule[]][] = [
      ["All rules for this water", selected],
      ["Named exceptions and additional opportunities", exceptions],
      ["Fish sanctuaries", sanctuaries],
      ["Non-angling limits", other],
    ];
    node.append(heading("Exceptions and closures"));
    for (const [label, items] of categories)
      if (items.length) {
        const section = disclosure(label + " (" + items.length + ")", reachList(items, s));
        if (label === "All rules for this water" && !q.species) section.open = true;
        node.append(section);
      }
    if (!categories.some(([, items]) => items.length))
      node.append(fine("Check the official zone guide and variation orders for special waters."));
  }
  if (!s.place || s.place.type === "zone") {
    const fishing = q.activity === "fishing";
    const place = fishing ? fishingIndex[q.zone].label : book.data.hunting.districts[q.zone]?.join(" / ");
    const source = book.sources.get(fishing ? fishingIndex[q.zone].source : "hunt-areas");
    node.append(
      disclosure(
        zoneName(q.activity, q.zone) + " · Map and location",
        ...(place ? [fine("Area index · " + place)] : []),
        ...(source ? [sourceLink(source)] : []),
      ),
    );
  }
  node.append(
    localSection(s),
    ...nearby(s),
    disclosure("Official rules and source checks", official(book, sources)),
  );
  return node;
}

function suggestions(s: Selection) {
  const { places, query: q } = s;
  const book = places.book;
  const fishing = q.activity === "fishing";
  const picks = {
    fishing: ["Walleye", "Northern Pike", "Lake Trout", "Largemouth Bass", "Yellow Perch"],
    hunting: ["White-tailed Deer", "Moose", "Wild Turkey", "Black Bear", "Ruffed Grouse"],
    trapping: ["Beaver", "Otter", "Fisher", "Muskrat", "Marten"],
  }[q.activity];
  const names = [...book.species[q.activity]].sort(
    ([, a], [, b]) =>
      (picks.includes(a) ? picks.indexOf(a) : picks.length) -
      (picks.includes(b) ? picks.indexOf(b) : picks.length),
  );
  const units = book.units[q.activity];
  const left = div(
    "od-section",
    title("Browse species"),
    fine(
      "Choose a species to compare " +
        (fishing ? "zones" : "wildlife units") +
        " for " +
        formatDate(q.date) +
        ".",
    ),
  );
  function* options() {
    for (const [id, name] of names) {
      if (q.seasonType && !book.seasons({ ...q, species: id }).includes(q.seasonType)) continue;
      const matches = units
        .map((zone) => book.decide({ ...q, zone, species: id }))
        .filter((d) => d.rules.length > 0);
      if (!matches.length) {
        if (!q.onlyActive && places.namedWatersOnly(id).length)
          yield choice(name, "Named waters only", () => s.species(id));
        continue;
      }
      const current = matches.filter((d) => d.status !== "check" && seasonMatch(d));
      if (q.onlyActive && !current.length && matches.some((d) => d.status !== "check")) continue;
      const known = matches.every((d) => d.status !== "check");
      const hint = known
        ? current.length
          ? "Dates match in " +
            current.length +
            " " +
            (fishing ? "zone" : "unit") +
            (current.length === 1 ? "" : "s")
          : "No matching dates on " + formatDate(q.date)
        : "View published dates";
      yield choice(name, hint, () => s.species(id));
    }
  }
  // Only calculate the remaining province-wide comparisons on demand.
  const species = div("od-list");
  left.append(species);
  const choices = options();
  let next = choices.next();
  while (!next.done && species.childElementCount < 5) {
    species.append(next.value);
    next = choices.next();
  }
  if (!next.done) {
    const rest = div("od-list", next.value);
    const more = disclosure("More species", rest);
    more.addEventListener("toggle", () => {
      if (more.open) rest.append(...choices);
    });
    left.append(more);
  }
  if (!species.childElementCount)
    species.append(fine("No matching dates. Try a different date or clear your filters."));
  const examples = fishing
    ? ["Lake Scugog", "Lake of the Woods", "Lake Nipissing", "Lake Simcoe", "Lake Erie"]
    : ["Algonquin Provincial Park", "Kenora, City of", "Timmins, City of", "Thunder Bay, City of"];
  const all = [...places.all.values()];
  const sample = examples
    .map((n) => all.find((p) => p.label === n && p.type === (fishing ? "water" : "area")))
    .filter((p): p is Place => !!p)
    .slice(0, 3);
  const find = button(
    fishing ? "Find a fishing zone" : "Find a wildlife unit",
    s.map,
    "od-button od-primary",
  );
  find.prepend(icon("map"));
  const right = div(
    "od-section",
    title("Browse places"),
    fine(
      fishing ? "Select a water or find its zone on the map." : "Select a place or find its unit on the map.",
    ),
    find,
  );
  if (sample.length)
    right.append(div("od-list", ...sample.map((p) => choice(p.label, "", () => s.choose(p)))));
  const grid = div("od-zones");
  for (const code of units) {
    const label = zoneName(q.activity, code);
    const b = button(label.slice(4), () => s.zone(code));
    b.setAttribute("aria-label", label);
    grid.append(b);
  }
  right.append(
    disclosure("All " + units.length + (fishing ? " fishing zones" : " wildlife units"), grid),
    directory(s),
  );
  return div("od-browse", left, right);
}
export function results(s: Selection) {
  const { query: q, places, place } = s;
  const states: Record<string, Status> = {};
  const root = div("od-content");
  const active = places.book.data[q.activity];
  if (!active) {
    root.append(
      div(
        "od-note",
        flag("Check current rules", "check"),
        fine("This saved edition does not include trapping. Connect to update the guide."),
        external(
          "Ontario trapping regulations",
          "https://www.ontario.ca/page/ontario-trapping-regulations-summary",
        ),
      ),
    );
    return { root, states };
  }
  if (q.zone || place) root.append(placeHeader(s));
  root.append(...confirmWater(s));
  if (place?.area) root.append(selectedArea(s, place.area));
  if (q.zone) root.append(details(s));
  else if (place) {
    root.append(
      div(
        "od-note",
        fine(
          "Confirm the zone in the official map, then choose its number above. No boundary has been assumed.",
        ),
      ),
      localSection(s),
      ...nearby(s),
    );
  } else if (q.species) root.append(compare(s, states));
  else root.append(suggestions(s));
  const common = places.book.common[q.activity];
  const notices = (
    q.activity === "trapping"
      ? ["trap-licence", "trap-law"]
      : [q.activity === "fishing" ? "fish-notices" : "hunt-notices"]
  ).flatMap((id) => {
    const ref = places.book.sources.get(id);
    return ref ? [sourceLink(ref)] : [];
  });
  root.append(
    disclosure("Licences and requirements", ...licenceNotes(q).map((t) => element("p", "", t)), ...notices),
    ...(!q.zone ? [disclosure("Official guides and notices", official(places.book, common))] : []),
    fine(
      "Guide period · " +
        dated(active.from, active.through) +
        (q.activity === "hunting"
          ? " · Federal birds " +
            dated(places.book.data.hunting.federalFrom, places.book.data.hunting.federalThrough)
          : ""),
    ),
    fine(
      "For planning only. Check official rules, posted signs and land access. A season date does not authorize an activity.",
    ),
    button("Coverage and map sources", s.about, "od-link"),
  );
  return { root, states };
}

export function mapLegend(
  layers: Boundary[],
  activity: Activity,
  states: Record<string, Status>,
  book: Rulebook,
) {
  const label = activity === "fishing" ? "FMZ" : "WMU";
  if (!layers.some((f) => f.properties.kind === zoneKind(activity))) {
    const source = book.sources.get(activity === "fishing" ? "fmz-map" : "wmu-map");
    const note = div(
      "od-map-key",
      element("strong", "", label + " index · no boundaries"),
      element("span", "", activity === "fishing" ? "Select a number" : "Select an area"),
    );
    if (activity === "fishing")
      for (const t of new Set(Object.values(states))) note.append(flag(statusText[t], t));
    if (source) note.append(external("Official map", source.url));
    return note;
  }
  const unique = new Set(Object.values(states));
  const rough = layers.some((f) => f.properties.kind === zoneKind(activity) && f.properties.marginMetres);
  return div(
    "od-map-key",
    element("strong", "", label + (rough ? " · approximate" : " boundaries")),
    ...[...unique].map((t) => flag(statusText[t], t)),
  );
}
