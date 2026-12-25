/** Export the baseline jurisdiction register for offline review. Live sign-off is in utility admin. */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const base = resolve(import.meta.dirname, "../../public/utilities/ontario-outdoors/data");
const out = resolve(import.meta.dirname, "../../output/ontario-outdoors");
const cat = JSON.parse(readFileSync(resolve(base, "catalog.json")));
const fishing = JSON.parse(readFileSync(resolve(base, "fish/catalog.json")));
const read = (name, folder = "hunt") => {
  const content = readFileSync(resolve(base, folder, name + ".json"));
  assert.equal(
    createHash("sha256").update(content).digest("hex"),
    (folder === "hunt" ? cat : fishing).files[folder + "/" + name + ".json"].sha256,
  );
  return JSON.parse(content);
};
const kinds = {
  municipality: "Local municipality",
  upper: "Upper tier",
  park: "Provincial park",
  "municipal-park": "Municipal park",
  reserve: "Conservation reserve",
  authority: "Conservation authority",
  federal: "Federal area",
  preserve: "Crown game preserve",
  other: "Provincial authority",
};
const sources = new Map(read("sources").map((r) => [r.id, r]));
for (const source of read("sources", "fish")) {
  if (sources.has(source.id)) assert.equal(sources.get(source.id).url, source.url);
  sources.set(source.id, source);
}
const fisheries = new Map(read("authorities", "fish").map((r) => [r.id, r]));
const areas = read("authorities").map((area) => {
  const fish = fisheries.get(area.id);
  assert(fish && fish.name === area.name);
  const rules = new Map();
  for (const [guide, entries] of [
    ["hunting", area.rules],
    ["fishing", fish.rules],
  ]) {
    for (const r of entries) {
      const key = JSON.stringify(r);
      rules.set(key, { ...r, guide: rules.has(key) ? "hunting and fishing" : guide });
    }
  }
  return { ...area, rules: [...rules.values()], huntCount: area.rules.length, fishCount: fish.rules.length };
});
const shared = new Set([
  "protected-areas-act",
  "park-seasons",
  "reserve-designations",
  "park-general",
  "national-wildlife",
  "wildlife-areas",
  "ca-conduct",
  "park-wilderness",
]);
const fields = [
  "Authority",
  "Type",
  "Region",
  "Coverage",
  "Research date",
  "Hunting entries",
  "Fishing entries",
  "Contact",
  "Phone",
  "Phone description",
  "Extension",
  "Other phone",
  "Other phone description",
  "Reference",
  "Principal record",
  "Additional sources",
  "Public identifier",
];
const rows = areas
  .map((a) => {
    const urls = [
      ...new Set(
        [a.research.source, a.research.directory, ...a.rules.map((r) => r.source)]
          .filter(Boolean)
          .map((id) => sources.get(id)?.url)
          .filter(Boolean),
      ),
    ];
    const state = a.complete
      ? "Complete in baseline"
      : a.rules.some((r) => !shared.has(r.source))
        ? "Local summary"
        : a.rules.some(
              (r) =>
                r.source === "park-seasons" ||
                r.source === "park-wilderness" ||
                (r.source === "park-general" && r.applies.includes("Schedule 1,")),
            )
          ? "Park schedule"
          : a.rules.length
            ? "General law only"
            : a.research.coverage === "candidate"
              ? "Source located"
              : "Contact only";
    return [
      a.name,
      kinds[a.kind],
      a.area ?? "",
      state,
      a.research.date,
      a.huntCount,
      a.fishCount,
      a.contact,
      a.phone ?? "",
      a.phoneLabel ?? "",
      a.extension ?? "",
      a.secondPhone?.number ?? "",
      a.secondPhone?.label ?? "",
      a.reference ?? "",
      sources.get(a.research.source)?.url ?? "",
      urls.filter((t) => t !== a.reference && t !== a.contact).join(" "),
      a.id,
    ];
  })
  .sort((a, b) => a[1].localeCompare(b[1], "en-CA") || a[0].localeCompare(b[0], "en-CA"));
assert(rows.every((row) => row.length === fields.length && row[1] && row[4] && row[7]));
function cell(item) {
  let text = String(item);
  if (/^[\s]*[+=@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
mkdirSync(out, { recursive: true });
writeFileSync(
  resolve(out, "jurisdictions.csv"),
  "\uFEFF" + [fields, ...rows].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n",
);

const escape = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
function link(s, url) {
  if (!url?.startsWith("https://")) return "";
  return '<a href="' + escape(url) + '" target="_blank" rel="noopener noreferrer">' + escape(s) + "</a>";
}
function select(label, id, col) {
  const options = [...new Set(rows.map((r) => r[col]))].sort();
  return (
    "<label>" +
    label +
    '<select id="' +
    id +
    '"><option value="">All</option>' +
    options.map((v) => "<option>" + escape(v) + "</option>").join("") +
    "</select></label>"
  );
}
function markup(row) {
  const [
    name,
    kind,
    area,
    state,
    date,
    hunt,
    fish,
    contact,
    phone,
    description,
    ext,
    other,
    season,
    ref,
    principal,
    urls,
    id,
  ] = row;
  const details = areas.find((r) => r.id === id);
  const records = details.rules
    .map(
      (r) =>
        "<li><strong>" +
        escape(r.applies) +
        "</strong> · " +
        escape(r.guide) +
        (r.from || r.through ? " · " + escape((r.from || "…") + " – " + (r.through || "…")) : "") +
        "<p>" +
        escape(r.text) +
        "</p>" +
        link(sources.get(r.source).title, sources.get(r.source).url) +
        "</li>",
    )
    .join("");
  const seen = new Set([contact]);
  const links = [];
  for (const uri of [ref, principal, ...urls.split(" ")])
    if (uri && !seen.has(uri)) {
      links.push(link(links.length ? "Additional record" : "Authority record", uri));
      seen.add(uri);
    }
  return (
    '<tr><th scope="row">' +
    escape(name) +
    "<small>" +
    escape(kind) +
    "</small><small>" +
    escape(area) +
    "</small></th>" +
    "<td>" +
    escape(state) +
    "<small>" +
    escape(date) +
    "</small></td><td>" +
    hunt +
    " hunting · " +
    fish +
    " fishing" +
    (records ? "<details><summary>Read entries</summary><ul>" + records + "</ul></details>" : "") +
    "</td>" +
    "<td>" +
    link("Contact", contact) +
    "<small>" +
    escape([description, phone, ext && "ext. " + ext].filter(Boolean).join(" ")) +
    "</small><small>" +
    escape([season, other].filter(Boolean).join(" ")) +
    "</small>" +
    links.join(" · ") +
    "</td></tr>"
  );
}
function filter() {
  const rows = [...document.querySelectorAll("tbody tr")];
  const get = (id) => document.getElementById(id);
  const simplify = (value) =>
    value
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
  const search = rows.map((t) => simplify(t.textContent));
  const terms = () => simplify(get("query").value).trim().split(/\s+/);
  function update() {
    const q = terms(),
      kind = get("kind").value,
      state = get("state").value;
    let shown = 0;
    rows.forEach((r, i) => {
      r.hidden = !!(
        (kind && kind !== r.querySelector("small").textContent) ||
        (state && state !== r.cells[1].firstChild.nodeValue) ||
        !q.every((k) => search[i].includes(k))
      );
      if (!r.hidden) shown++;
    });
    get("shown").textContent = shown + " of " + rows.length + " records";
  }
  for (const id of ["query", "state", "kind"]) get(id).oninput = update;
  update();
}
const content =
  '<!doctype html><html lang="en-CA"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">' +
  "<title>Ontario Hunting &amp; Fishing Map · Jurisdiction register</title><style>" +
  "body{margin:28px auto;padding:0 4%;max-width:1200px;color:#0b1c30;font:16px/1.5 system-ui,sans-serif}h1{line-height:1.15}h1 span{display:block;font:14px monospace;letter-spacing:0}small{display:block;font-size:14px;color:#425164}a,summary,h1 span{color:#00675d;font-weight:600}summary{cursor:pointer}td,th{text-align:left;border-top:1px solid #c3cbd4;padding:14px 10px;vertical-align:top;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse;table-layout:fixed}p{max-width:85ch}ul{padding-left:16px}li{margin:10px 0}li p{margin:3px 0}nav{display:flex;gap:12px;flex-wrap:wrap}input,select{display:block;font:inherit;max-width:100%;padding:9px;border:1px solid #687687;background:#fff}label{font-size:15px;font-weight:600}thead tr{background:#0b1c30;color:white}tr[hidden]{display:none}tr:nth-child(even){background:#f6f8fc}strong{font-weight:600}th:nth-child(1){width:21%}th:nth-child(2){width:16%}th:nth-child(3){width:38%}@media(max-width:720px){thead{display:none}table,tr,tbody,td,th{display:block!important;width:auto!important}td{border:none}tr[hidden]{display:none!important}label{width:100%}nav input,nav select{width:100%;box-sizing:border-box}}" +
  "</style></head><body><h1><span>ONTARIO OUTDOORS / " +
  "HUNTING " +
  escape(cat.edition.slice(0, 12)) +
  " / FISHING " +
  escape(fishing.edition.slice(0, 12)) +
  "</span>Jurisdiction register</h1><p>Research baseline for " +
  rows.length.toLocaleString("en-CA") +
  " authorities and sites, including 444 municipalities. Entry counts include shared laws. An empty record means the guide has no summary for that activity. Confirm local rules with the authority.</p>" +
  "<p>Review changes, approvals and current source checks in the utility admin. This copy contains no account information or live approvals.</p>" +
  '<nav><label>Find a place or rule<input type="search" id="query"></label>' +
  select("Authority type", "kind", 1) +
  select("Coverage", "state", 3) +
  '</nav><p role="status" id="shown"></p><table><thead><tr><th>Authority</th>' +
  "<th>Research</th><th>Guide entries</th><th>Contacts and records</th></tr></thead><tbody>" +
  rows.map(markup).join("") +
  "</tbody></table><p>Contains information licensed under the Open Government Licence – Ontario and the Open Government Licence – Canada.</p><script>(" +
  filter.toString() +
  ")()</script></body></html>";
writeFileSync(resolve(out, "jurisdictions.html"), content);
console.log(rows.length + " records exported");
for (const state of new Set(rows.map((r) => r[3])))
  console.log(state, rows.filter((t) => t[3] === state).length);
