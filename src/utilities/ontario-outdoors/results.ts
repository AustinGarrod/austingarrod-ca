import {
  formatDate,
  methodLabels,
  statusText,
  type Authority,
  type Method,
  type Query,
  type Rule,
  type Span,
} from "./model";
import {
  type HuntResult,
  type HuntSelection,
  type HuntStatus,
  type Issue,
  type MethodSeason,
  leadingSeason,
  selectedMethods,
  transitionDate,
  townshipExclusions,
  sunday,
  gun,
} from "./hunting";
import { localRules, recent, type Rulebook, applies } from "./rules";
import { seasonLabel } from "./seasons";
import type { Favourites } from "./favourites";
import { defaults } from "./library";
import {
  button,
  checked,
  dated,
  disclosure,
  div,
  element,
  external,
  fine,
  flag,
  icon,
  sourceLink,
} from "./ui";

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
    if (check?.pending && check.previouslyReviewed !== false)
      section.append(fine("Source changed · review pending"));
    else if (check?.approved && !recent(check, Date.now()))
      section.append(fine("Saved local rule · source check expired"));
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
      const state =
        check?.pending && check.previouslyReviewed !== false
          ? "Source changed · awaiting review"
          : !check?.approved
            ? check?.checkedAt
              ? "Review pending · " + checked(check.checkedAt)
              : "Awaiting first check"
            : (recent(check, Date.now()) ? "" : "Check expired · ") + checked(check.checkedAt);
      return [div("od-source", sourceLink(src), fine(state))];
    }),
  );
}

const concise = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric", timeZone: "UTC" });
const short = (s: string) => concise.format(new Date(s + "T12:00:00Z"));
export const statusOrder = ["open", "restricted", "closed", "none", "check"] as const;
const groupName: Record<HuntStatus, string> = {
  open: "Open seasons",
  restricted: "Open with conditions",
  closed: "Closed",
  none: "No open season",
  check: "More information needed",
};

const issueText: Record<Issue, string> = {
  outside: "Outside guide",
  boundary: "Boundary unclear",
  missing: "No record",
  legacy: "Update needed",
  special: "Special hunt",
  district: "Pin location",
  method: "Check method",
  gap: "Dates unclear",
  changed: "Source changed",
  held: "Update pending",
};

const calendarText: Record<HuntStatus, string> = {
  open: "Open by date",
  restricted: "Conditional",
  closed: "Closed by date",
  none: "No season",
  check: "Unclear",
};

type CalendarEntry = Pick<HuntResult, "status" | "schedule" | "issue">;
export function seasonText(row: CalendarEntry, method = false) {
  if (row.issue) return issueText[row.issue];
  if (row.status === row.schedule && row.status !== "check") return statusText[row.status];
  if (row.schedule === "none" && method) return "Not listed";
  return calendarText[row.schedule];
}
export function seasonFlag(row: CalendarEntry, method = false) {
  const node = flag(seasonText(row, method), row.schedule);
  if (row.status !== row.schedule && row.schedule !== "check") node.dataset.basis = "calendar";
  return node;
}
export function legend(calendar = false, visible: HuntStatus[] = [...statusOrder]) {
  return div(
    "od-key",
    ...statusOrder
      .filter((s) => visible.includes(s))
      .map((s) =>
        element(
          "span",
          "od-key-item " + s,
          element("i"),
          calendar || s === "check" ? calendarText[s] : s === "open" ? "Open" : statusText[s],
        ),
      ),
  );
}
const label = (m: Method, row: HuntResult) =>
  m === "muzzle" && ["Wild Turkey", "Ring-necked Pheasant", "Double-crested Cormorant"].includes(row.name)
    ? "Muzzle-loading shotgun"
    : methodLabels[m];

function info(row: HuntResult, q: HuntSelection) {
  const items: string[] = [];
  const primary = row.rules[0]?.source;
  const zone = q.zone;
  if (primary === "turkey")
    items.push(
      "Spring hours run from 30 minutes before sunrise to 7 pm. Fall hours run from 30 minutes before sunrise to 30 minutes after sunset.",
      "Shotgun, including a muzzle-loading shotgun, must be 10 to 20 gauge with shot size 4, 5, 6 or 7.",
    );
  else
    items.push(
      "Hunting hours run from 30 minutes before sunrise to 30 minutes after sunset, subject to local exceptions.",
    );
  if (row.name === "Raccoon")
    items.push(
      "Night exception requires licensed dogs and a rim-fire rifle. Check the lighting and transport rules.",
    );
  if (["moose", "deer", "bear", "elk"].includes(primary)) {
    items.push(
      "Rifles must be centre-fire. Check shotgun gauge, ammunition, bow draw weight, arrow and bolt standards in the Ontario guide.",
    );
    if (primary === "elk" || (primary === "moose" && zone === "65"))
      items.push("Dogs are prohibited for this hunt. See the separate leashed recovery provisions.");
    if (primary === "deer") {
      items.push(
        "Dogs are prohibited in bows-only seasons and classes 5 and 6. For muzzle-loading guns and bows (class 2), only 7A, 18B and 59 allow dogs. For class 3, only 64B, 68B, 69B and 74A allow them. Check section 86, including the leashed recovery exception.",
      );
      if (applies("5,8,10,43,44,45,65,71,72A,73,75,76A,82A,82B,83A,84", zone))
        items.push("The general deer season here also excludes dogs.");
    }
  }
  if (row.name === "Snowshoe Hare")
    items.push(
      "Only a resident small game licence holder north of the French and Mattawa rivers may use a copper or brass snare of 22–24 gauge with a loop no wider than 10 cm.",
    );
  if (row.name === "Ring-necked Pheasant")
    items.push("Rifles are prohibited, including muzzle-loading rifles.");
  if (row.name === "Double-crested Cormorant")
    items.push(
      "Shotguns only, no larger than 10 gauge. Use non-toxic shot and have a way to retrieve downed birds.",
    );
  if (row.federal)
    items.push(
      "Check the federal district. Shotguns must be 10 gauge or smaller with a maximum capacity of three cartridges. Check federal bow and crossbow standards.",
      "Non-toxic shot is required except for woodcock. Lead shot is prohibited for all hunting in National Wildlife Areas.",
    );
  if (row.federal && q.date > "2027-03-31")
    items.push(
      "This federal period extends past the Ontario guide. Check the next provincial edition for licence and method rules.",
    );
  if (primary === "small-game" || primary === "wolf-coyote" || row.federal)
    items.push(
      "During overlapping big game seasons, centre-fire rifles and certain shotgun loads may be prohibited. Check sections 77 and 78 for exceptions and the .275 rifle limit in designated counties.",
    );
  if (row.name !== "Double-crested Cormorant" && (!row.federal || row.name === "Woodcock"))
    items.push(
      "Hunter orange is required during gun seasons for deer, elk or moose. Check the Ontario guide for garment and head cover rules. Bear hunters also have a separate requirement outside those gun seasons.",
    );
  if (zone === "7A")
    items.push(
      "August 15 to December 15 in 7A excludes centre-fire rifles and limits shotgun loads. Check section 67.",
    );
  items.push(
    "South of the French and Mattawa rivers, check the Sunday gun list and municipal discharge bylaws before carrying or firing a gun.",
  );
  return items;
}

export function dateSummary(s: MethodSeason, selectedDate?: string) {
  if (s.schedule === "check") return "";
  const fmt = (date: string) =>
    selectedDate && date.slice(0, 4) === selectedDate.slice(0, 4) ? short(date) : formatDate(date);
  if (s.yearRound) return selectedDate ? "Year-round" : "Year-round in this guide";
  if (s.current) return "Last day " + fmt(s.current[1]);
  if (s.next) return "Opens " + fmt(s.next[0]);
  if (s.last) return "Ended " + fmt(s.last[1]);
  return "";
}

function methodsTable(row: HuntResult, q: HuntSelection) {
  const list = div("od-methods");
  const ordered = [...row.seasons].sort(
    (a, b) =>
      Number(b.method === q.method) - Number(a.method === q.method) ||
      statusOrder.indexOf(a.schedule) - statusOrder.indexOf(b.schedule) ||
      Number(!!b.current) - Number(!!a.current) ||
      Number(!!b.next) - Number(!!a.next) ||
      Number(!!b.last) - Number(!!a.last),
  );
  let sundayReminder = false;
  for (const s of ordered) {
    const body = div("od-method" + (s.method === q.method ? " od-selected-method" : ""));
    body.dataset.method = s.method;
    body.dataset.status = s.schedule;
    body.append(div("od-row", element("strong", "", label(s.method, row)), seasonFlag(s, true)));
    if (s.schedule === "check") {
      if (s.reason && s.reason !== row.reason) body.append(fine(s.reason));
      list.append(body);
      continue;
    }
    const lines = [dateSummary(s)];
    if (!s.current && s.next) lines.push("Last day " + formatDate(s.next[1]));
    if (s.change) lines.push("Conditions change " + formatDate(s.change));
    if (s.current && s.next) lines.push("Next opening " + formatDate(s.next[0]));
    if (s.last && s.next && !s.current) lines.push("Previous period ended " + formatDate(s.last[1]));
    if (s.last && !s.current && !s.next) lines.push("No later dates published");
    if (
      gun(s.method) &&
      !applies("1-41", q.zone) &&
      !s.yearRound &&
      [s.current?.[1], s.next?.[0], s.next?.[1]].some((d) => d && sunday(d))
    )
      sundayReminder = true;
    if (lines.some(Boolean)) body.append(element("p", "od-dates", lines.filter(Boolean).join(" · ")));
    if (
      s.reason &&
      s.reason !== row.reason &&
      s.schedule !== "none" &&
      s.reason !== "Outside the published dates."
    )
      body.append(fine(s.reason));
    list.append(body);
  }
  if (sundayReminder)
    list.append(
      fine(
        "A gun season starts or ends on Sunday. South of the French and Mattawa rivers, check whether the municipality allows Sunday gun hunting.",
      ),
    );
  return list;
}

function ruleText(row: HuntResult, q: HuntSelection) {
  const schedule = div("od-periods");
  const applicable = row.rules.filter(
    (r) => !q.method || r.methods?.includes(q.method) || !r.methods?.length,
  );
  const rules = applicable.length ? applicable : row.rules;
  if (!applicable.length && rules.length) schedule.append(fine("These periods cover other methods."));
  const common = rules[0]?.requirements.filter((n) => rules.every((r) => r.requirements.includes(n))) ?? [];
  type Entry = { rule: Rule; span?: Span };
  const entries = rules.flatMap<Entry>((rule) =>
    rule.windows.length ? rule.windows.map((span) => ({ rule, span })) : [{ rule }],
  );
  const stage = (span?: Span) =>
    !span ? "" : span[1] < q.date ? "Past" : span[0] > q.date ? "Upcoming" : "Includes selected date";
  const rank = (span?: Span) => (!span ? 3 : span[1] < q.date ? 2 : span[0] > q.date ? 1 : 0);
  entries.sort((a, b) => rank(a.span) - rank(b.span) || (a.span?.[0] ?? "").localeCompare(b.span?.[0] ?? ""));
  for (const { rule: r, span } of entries) {
    const state = [
      stage(span),
      r.district,
      r.canadian && "Canadian residents only",
      r.mode === "closed" && (row.schedule === "check" ? "Listed exclusion" : "Closed"),
    ]
      .filter(Boolean)
      .join(" · ");
    const node = div(
      "od-period",
      element("span", "od-kicker", state),
      element(
        "h5",
        "",
        row.schedule === "check" && r.seasonType === "none" ? r.season : seasonLabel(r) || r.season,
      ),
    );
    const dates =
      r.yearRound && span?.[0] === row.from && span[1] === row.through
        ? "Year-round in this guide"
        : span
          ? dated(...span)
          : r.season;
    if (dates !== node.querySelector("h5")?.textContent) node.append(element("strong", "od-range", dates));
    if (r.methods?.length) node.append(fine(r.methods.map((m) => label(m, row)).join(" · ")));
    for (const limit of r.limits) node.append(element("p", "od-limit", limit));
    for (const requirement of r.requirements)
      if (!common.includes(requirement)) node.append(fine(requirement));
    schedule.append(node);
  }
  for (const item of common) schedule.append(element("p", "", item));
  if (!entries.length) schedule.append(fine("No dates have been verified for this selection."));
  return schedule;
}

function details(row: HuntResult, q: HuntSelection, book: Rulebook, favourites: Favourites) {
  const data = div("od-breakdown");
  const hasMethods =
    row.seasons.some((s) => s.schedule !== "check") && row.rules.some((rule) => rule.methods?.length);
  const heading = div(
    "od-row",
    element("h4", "", hasMethods ? "Methods" : "Season details"),
    favourites.save("species", row.key, row.name),
  );
  data.append(heading);
  if (row.reason) data.append(fine(row.reason));
  if (hasMethods) data.append(methodsTable(row, q));
  if (["Wolf", "Coyote"].includes(row.name) && applies(townshipExclusions, q.zone))
    data.append(
      disclosure(
        "Closed geographic townships",
        element(
          "p",
          "",
          "The provincial list covers all affected WMUs. Verify the geographic township using the legal boundaries, which can differ from today’s municipality.",
        ),
        element(
          "p",
          "",
          "Airy, Alice, Allen, Anson, Anstruther, Attlee, Ballantyne, Bevin, Boulter, Boyd, Bruton, Burleigh, Burns, Burwash, Butt, Caen, Calvin, Cameron, Cardiff, Carlyle, Cavendish, Chandos, Chisholm, Clancy, Clara, Clyde, Cox, Curtin, Dalton, Dickens, Dieppe, Digby, Dudley, Eden, Eyre, Finlayson, Foster, Franklin, Fraser, Goschen, Hagarty, Halifax, Hansen, Harburn, Harcourt, Harvey, Havelock, Head, Herschel, Humboldt, Killarney, Kilpatrick, Lauder, Laura, Livingstone, Longford, Lutterworth, Maria, McClintock, McClure, McCraney, McKay, Minden, Monmouth, Murchison, Papineau, Paxton, Petawawa, Richards, Rolph, Roosevelt, Ryde, Sabine, Sale, Secord, Servos, Sinclair, Struthers, Tilton, Truman, Waldie and Wylie.",
        ),
        official(book, ["wolf-coyote", "hunt-areas"]),
      ),
    );
  if (row.name === "Ducks") data.append(fine("Harlequin Duck is excluded."));
  if (row.name === "Rails, Coots and Gallinules")
    data.append(fine("King Rail and Yellow Rail are excluded."));
  if (row.name === "Wild Turkey" && row.rules.some((r) => r.seasonType === "fall-mixed"))
    data.append(fine("One fall turkey across both periods."));
  const mainSource = book.sources.get(row.rules[0]?.source);
  data.append(
    element("h4", "", "Season calendar"),
    fine((row.federal ? "Federal" : "Ontario") + " guide · " + dated(row.from, row.through)),
    ...(mainSource ? [sourceLink(mainSource)] : []),
    ruleText(row, q),
  );
  for (const entry of row.tentative) {
    const source = book.sources.get(entry.source);
    if (source)
      data.append(
        div(
          "od-warning",
          element("strong", "", "Tentative dates for planning only"),
          fine(entry.methods.map((m) => methodLabels[m]).join(" · ")),
          ...entry.windows.map((w) => fine(dated(...w))),
          sourceLink(source),
        ),
      );
  }
  const query: Query = { ...defaults, ...q, activity: "hunting" };
  data.append(
    disclosure(
      "Hours, methods and licences",
      ...[...info(row, q), ...licenceNotes(query)].map((t) => element("p", "", t)),
    ),
    disclosure(
      "Official sources and checks",
      official(book, [
        ...row.sources,
        "hunt-sunday",
        ...(["Moose", "White-tailed Deer"].includes(row.name) ? ["hunt-tentative"] : []),
      ]),
    ),
  );
  return data;
}

function speciesCard(row: HuntResult, q: HuntSelection, book: Rulebook, favourites: Favourites) {
  const line = div("od-species-line", element("strong", "", row.name));
  const first = leadingSeason(row, q.method);
  // Group only methods with the same effective dates and conditions. Otherwise
  // a shorter season (such as the fall shotgun hunt) can hide the later end.
  const highlights = new Map<string, string[]>();
  if (first && row.schedule !== "check") {
    for (const s of selectedMethods(row, q.method)) {
      if (s.schedule === "check" || s.schedule === "none") continue;
      if (first.current && !s.current) continue;
      if (!first.current && (first.next ? s.next?.[0] !== first.next[0] : s.last?.[1] !== first.last?.[1]))
        continue;
      const when = dateSummary(s, q.species ? undefined : q.date);
      if (!when) continue;
      const key = (s.schedule === "restricted" && row.schedule === "open" ? "Conditional · " : "") + when;
      if (!highlights.has(key)) highlights.set(key, []);
      highlights.get(key)!.push(label(s.method, row));
    }
  }
  for (const [when, names] of highlights)
    line.append(element("small", "", (q.method ? "" : names.join(", ") + " · ") + when));
  const node = element(
    "details",
    "od-animal",
    element("summary", "", line, seasonFlag(row, !!q.method), icon("down")),
  );
  node.dataset.species = row.key;
  node.dataset.status = row.schedule;
  node.dataset.review = row.review;
  const expand = () => {
    if (node.open && !node.querySelector(".od-breakdown")) node.append(details(row, q, book, favourites));
  };
  node.ontoggle = expand;
  if (q.species) {
    node.open = true;
    expand();
  }
  return node;
}

function nextChanges(rows: HuntResult[], q: HuntSelection, cards: Map<string, HTMLDetailsElement>) {
  const events = new Map<
    string,
    { date: string; key: string; name: string; event: string; methods: string[] }
  >();
  for (const row of rows)
    for (const s of selectedMethods(row, q.method)) {
      if (s.schedule === "check" || s.schedule === "none") continue;
      const changes = [
        [s.change, "Conditions change"],
        [!s.yearRound && s.current?.[1], "Last day"],
        [s.next?.[0], "Opens"],
      ] as const;
      for (const [date, event] of changes) {
        if (!date) continue;
        const key = row.key + date + event;
        if (!events.has(key)) events.set(key, { date, event, key: row.key, name: row.name, methods: [] });
        events.get(key)!.methods.push(label(s.method, row));
      }
    }
  const sorted = [...events.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name),
  );
  if (!sorted.length) return;
  const first = sorted[0].date;
  const next = first.slice(0, 4) === q.date.slice(0, 4) ? short(first) : formatDate(first);
  const panel = element(
    "details",
    "od-changes",
    element(
      "summary",
      "",
      icon("calendar"),
      element("strong", "", "Next changes (" + sorted.length + ")"),
      element("span", "", "From " + next),
      icon("down"),
    ),
  );
  for (const c of sorted) {
    const b = button(
      "",
      () => {
        const card = cards.get(c.key)!;
        card.open = true;
        card.querySelector("summary")?.focus({ preventScroll: true });
        card.scrollIntoView({ block: "start" });
      },
      "od-event",
    );
    const stamp = element("time", "", short(c.date));
    stamp.dateTime = c.date;
    if (c.date.slice(0, 4) !== q.date.slice(0, 4)) stamp.append(" " + c.date.slice(0, 4));
    const what = div(
      "od-event-body",
      element("strong", "", c.event + " · " + c.name),
      element("small", "", c.methods.join(", ")),
    );
    b.append(stamp, what, icon("next"));
    panel.append(b);
  }
  return panel;
}

export function results(rows: HuntResult[], q: HuntSelection, book: Rulebook, favourites: Favourites) {
  const root = div("od-groups");
  const cards = new Map(rows.map((r) => [r.key, speciesCard(r, q, book, favourites)]));
  const changes = nextChanges(rows, q, cards);
  if (changes && !q.species) root.append(changes);
  for (const status of statusOrder) {
    const group = rows
      .filter((r) => r.schedule === status)
      .sort(
        (a, b) =>
          transitionDate(leadingSeason(a, q.method)).localeCompare(
            transitionDate(leadingSeason(b, q.method)),
          ) || a.name.localeCompare(b.name),
      );
    if (!group.length) continue;
    if (!q.species) {
      const heading = element(
        "h3",
        "od-group " + status,
        element("i"),
        groupName[status],
        element("span", "", String(group.length)),
      );
      heading.dataset.status = status;
      heading.tabIndex = -1;
      root.append(heading);
    }
    root.append(...group.map((r) => cards.get(r.key)!));
  }
  if (changes && q.species) root.append(changes);
  return root;
}
