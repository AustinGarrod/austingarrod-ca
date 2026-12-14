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
  const fishing = q.activity === "fishing";
  const proof =
    q.date >= "2026-12-10"
      ? [
          "Your current printed licence summary or the digital summary in FishHuntON can show your valid Outdoors Card. This map cannot serve as licence proof.",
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
function firstSeason(d: Decision) {
  const r =
    d.active.find((r) => r.mode === "closed") ??
    d.active.find((r) => r.mode === "open") ??
    d.rules.find((r) => r.link && r.mode === "open" && r.species !== "All species") ??
    d.rules.find((r) => r.windows.length);
  return r ? windows(r) : "No applicable period in this edition";
}
const status = (d: Decision) => flag(statusText[d.status], d.status);
function ruleText(r: Rule, q: Query, book: Rulebook) {
  const node = element("article", "od-rule");
  const when = windows(r);
  const type = [
    kindName[r.kind],
    r.district,
    r.resident === "resident" ? "Ontario residents" : r.resident ? "Non-residents" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  node.append(element("h4", "", type));
  if (r.review && !r.resolved) node.append(div("od-note", flag("Check current rules", "check"), fine(r.review)));
  if (r.area) node.append(element("p", "od-area", r.area));
  node.append(element("p", "od-period", when));
  if (r.mode === "open" && r.season !== when && q.activity === "fishing") node.append(fine(r.season));
  if (r.species.includes("combination")) node.append(fine(r.species));
  const selected = limitsFor(r, q.licence);
  for (const limit of r.limits) node.append(element("p", selected.includes(limit) ? "od-limit" : "od-fine", limit));
  for (const text of r.requirements) node.append(element("p", "", text));
  const source = book.sources.get(r.source);
  if (source) node.append(sourceLink(source));
  return node;
}

export function authorityCard(a: Authority, q: Query, book: Rulebook) {
  const active = localRules(a, q.activity, q.date);
  const node = div("od-authority", element("h4", "", a.name));
  if (!a.complete) node.append(flag("Check local rules", "local"));
  if (!active.length)
    node.append(
      fine(
        "Confirm access, temporary closures and applicable " +
          (q.activity === "hunting" ? "hunting" : "fishing") +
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
      q.activity === "hunting"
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
  const links = div("od-actions", external("Contact", a.contact));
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
  node.append(links);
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
      if (p && p.id !== s.place?.id) body.append(button("Use this description", () => s.choose(p), "od-link"));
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
  if (q.activity !== "fishing" || !place?.point || (place.type !== "point" && place.type !== "access")) return [];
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
    fine("The dates below cover the zone. Check the exact water and sanctuary boundaries for local exceptions."),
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
        div("od-actions", external("Ministry contacts", mnr.contact), external("Ontario Parks", parks.contact)),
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
  const card = authorityCard(area, q, places.book);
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
  const clear = button(q.species ? "Compare all zones" : "All places", s.clear, "od-link");
  clear.prepend(icon("back"));
  if (place?.origin) {
    const back = button(
      place.origin.type === "access" ? "Back to access site" : "Back to map pin",
      () => s.choose(place.origin!),
      "od-link",
    );
    back.prepend(icon("back"));
    node.append(div("od-actions", back, clear));
  } else node.append(clear);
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
          fine(site.verified ? "Inventory date · " + formatDate(site.verified) : "No site inspection date listed."),
          ...(source ? [sourceLink(source)] : []),
        ),
      );
    }
    const candidates = places.lookup(place, q.activity);
    if (candidates.near)
      node.append(fine("Near a mapped boundary. Confirm your exact position against the official description."));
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
    const units = q.activity === "hunting" ? places.candidates(place) : [];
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
          ? [fine(place.hint), fine("The pin marks one point on the water. Check the description for each reach.")]
          : []),
        ...(location ? [fine(location)] : []),
        ...(source ? [sourceLink(source)] : []),
      );
      node.append(div("od-place-options", info, save));
    } else {
      if (location) node.append(fine("Area index · " + location));
      if (source) node.append(sourceLink(source));
    }
  }
  return node;
}
const heading = (text: string) => element("h3", "od-heading", text);
function summaryRow(label: string, d: Decision, action: () => unknown, showStatus: boolean) {
  const b = choice(label, firstSeason(d), action);
  if (showStatus) b.insertBefore(status(d), b.lastChild);
  return b;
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
  const matching = rows.filter((r) => seasonMatch(r.d));
  const filtered = q.onlyActive ? matching : rows;
  const checkedAll = rows.every((r) => r.d.status === "check");
  const node = div(
    "od-section",
    title(book.species[q.activity].get(q.species) ?? "Species"),
    fine(
      "Zone seasons for " +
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
    heading(filtered.length + " " + (q.activity === "fishing" ? "fishing zones" : "wildlife units")),
    pageable(
      filtered,
      ({ code, d }) => summaryRow(zoneName(q.activity, code), d, () => s.zone(code), !checkedAll),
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
    node.append(div("od-row", heading(name(q.species)), status(d)));
    if (d.rules.length)
      node.append(
        div(
          "od-summary",
          element("strong", "", firstSeason(d)),
          fine(
            q.links?.length
              ? "Published dates · Check the exact reach and nearby sanctuaries."
              : "Published dates · " + formatDate(q.date),
          ),
        ),
      );
    node.append(fine(d.reason + " " + checked(d.checkedAt) + "."));

    if (d.rules.length === 0)
      node.append(fine("No matching rule is available for these filters. Check residency and the official guide."));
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
    if (general.length)
      node.append(
        heading(q.activity === "fishing" ? "Zone dates and limits" : "Season dates and requirements"),
        ...general.map((r) => ruleText(r, q, book)),
      );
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
    const sorted = entries.slice().sort((a, b) => Number(seasonMatch(b.d)) - Number(seasonMatch(a.d)));
    const selected = q.onlyActive ? sorted.filter((r) => seasonMatch(r.d)) : sorted;
    node.append(
      heading("Species · " + formatDate(q.date)),
      fine(
        q.onlyActive
          ? "Only species with matching published dates are shown."
          : "Species with matching dates appear first. Select a species for limits and conditions.",
      ),
      pageable(selected, ({ id, d }) => summaryRow(name(id), d, () => s.species(id), !allCheck)),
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
  const notes = book.data[q.activity].notes[q.zone] ?? [];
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
            fine("The guide lists closed areas with this name. Select the matching description to see its dates."),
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
  node.append(
    localSection(s),
    ...nearby(s),
    disclosure("Official rules and source checks", official(book, sources)),
  );
  return node;
}

function suggestions(s: Selection) {
  const { places, query: q } = s;
  const node = div(
    "od-section",
    title("Where are you going?"),
    fine("Select a place on the map or choose a species to compare dates across Ontario."),
  );
  const examples =
    q.activity === "fishing"
      ? ["Lake Scugog", "Lake of the Woods", "Lake Nipissing", "Lake Simcoe", "Lake Erie"]
      : ["Algonquin Provincial Park", "Kenora, City of", "Timmins, City of", "Thunder Bay, City of"];
  const sample = examples
    .map((n) =>
      [...places.all.values()].find(
        (p) => p.label === n && p.type === (q.activity === "fishing" ? "water" : "area"),
      ),
    )
    .filter((p): p is Place => !!p)
    .slice(0, 3);
  if (sample.length)
    node.append(
      heading(q.activity === "fishing" ? "Explore a named water" : "Explore a place"),
      ...sample.map((p) => choice(p.label, p.hint, () => s.choose(p))),
    );
  node.append(heading(q.activity === "fishing" ? "All fishing zones" : "All wildlife units"));
  const grid = div("od-zones");
  for (const code of places.book.units[q.activity]) {
    const b = button(zoneName(q.activity, code).slice(4), () => s.zone(code));
    b.setAttribute("aria-label", zoneName(q.activity, code));
    grid.append(b);
  }
  node.append(grid, directory(s));
  return node;
}
export function results(s: Selection) {
  const { query: q, places, place } = s;
  const states: Record<string, Status> = {};
  const root = div("od-content");
  const active = places.book.data[q.activity];
  if (q.zone || place) root.append(placeHeader(s));
  root.append(...confirmWater(s));
  if (place?.area) root.append(selectedArea(s, place.area));
  if (q.zone) root.append(details(s));
  else if (place) {
    root.append(
      div(
        "od-note",
        fine("Confirm the zone in the official map, then choose its number above. No boundary has been assumed."),
      ),
      localSection(s),
      ...nearby(s),
    );
  } else if (q.species) root.append(compare(s, states));
  else root.append(suggestions(s));
  const common = places.book.common[q.activity];
  const notices = places.book.sources.get(q.activity === "fishing" ? "fish-notices" : "hunt-notices");
  root.append(
    disclosure(
      "Licences and requirements",
      ...licenceNotes(q).map((t) => element("p", "", t)),
      ...(notices ? [sourceLink(notices)] : []),
    ),
    ...(!q.zone ? [disclosure("Official guides and notices", official(places.book, common))] : []),
    fine("Guide period · " + dated(active.from, active.through)),
    fine(
      "For planning only. Check official rules, posted signs and land access. A season date does not authorize an activity.",
    ),
    button("Coverage and map sources", s.about, "od-link"),
  );
  return { root, states };
}

export function mapLegend(layers: Boundary[], activity: Activity, states: Record<string, Status>, book: Rulebook) {
  const label = activity === "fishing" ? "FMZ" : "WMU";
  if (!layers.some((f) => f.properties.kind === zoneKind(activity))) {
    const source = book.sources.get(activity === "fishing" ? "fmz-map" : "wmu-map");
    const note = div(
      "od-map-key",
      element("strong", "", label + " index · no boundaries"),
      element("span", "", activity === "fishing" ? "Select a number" : "Select an area"),
    );
    if (activity === "fishing") for (const t of new Set(Object.values(states))) note.append(flag(statusText[t], t));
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
