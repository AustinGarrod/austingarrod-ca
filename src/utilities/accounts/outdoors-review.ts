import { requestUtilityAdmin } from "../../../packages/accounts/client";
import { methodLabels, type LocalRule, type Rule, type Source } from "../ontario-outdoors/model";
import { seasonLabel } from "../ontario-outdoors/seasons";
import { maxAge, validDate } from "../ontario-outdoors/rules";
import { sha256 } from "../ontario-outdoors/storage";

function ruleLabel(r: Rule) {
  return r.year ? `${r.year} · FMZ ${r.zone} · ${r.kind}` : seasonLabel(r);
}

interface Entry extends Source {
  checked: number | null;
  attempted: number | null;
  pending: number;
  fetched: number;
  hasPrior: number;
  hasComparison: number;
  required: boolean;
  held: number;
  problem: string | null;
}
interface Queue {
  items: Entry[];
  last: { id: number; source: string } | null;
}
interface Snapshot {
  type: "text" | "pdf" | "xlsx";
  content: string | null;
  hash: string;
  bytes: number;
  parts?: number;
}
type Amendment = Pick<
  Rule,
  "mode" | "season" | "windows" | "limits" | "requirements" | "conditional" | "resolved"
>;
type Correction = Omit<LocalRule, "id" | "source">;
interface Comparison {
  source: Entry & { approved: string | null; observed: string | null };
  edition: string;
  release: string;
  rules: Rule[];
  before: Snapshot | null;
  after: Snapshot | null;
  previous: Snapshot | null;
  areas: Record<string, { name: string; rules: LocalRule[] }>;
  history: { id: number; action: string; occurred: number; note: string; reverted: number | null }[];
}
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById("review-" + id) as T;
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  className = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
function button(title: string, click: () => void, primary = false) {
  const b = el("button", title, primary ? "button primary" : "button secondary");
  b.type = "button";
  b.onclick = click;
  return b;
}
function label(text: string, control: HTMLElement) {
  const row = el("label", text);
  if (control instanceof HTMLInputElement && control.type === "checkbox") {
    row.className = "review-check";
    row.prepend(control);
  } else row.append(control);
  return row;
}
const lines = (input: string) =>
  input
    .split(/\r?\n/g)
    .map((s) => s.trim())
    .filter(Boolean);
const when = (seconds: number | null) =>
  seconds ? new Date(seconds * 1000).toLocaleString("en-CA") : "Never";
const overdue = (entry: Entry) => !entry.checked || Date.now() - entry.checked * 1000 >= maxAge;
const statusOf = (entry: Entry) =>
  entry.problem
    ? "Check failed · " + entry.problem
    : !entry.fetched
      ? "Awaiting first check"
      : entry.pending
        ? entry.hasPrior
          ? "Changed"
          : entry.hasComparison
            ? "Changed since first check"
            : entry.required
              ? "First review"
              : "Directory lead"
        : overdue(entry)
          ? "Overdue"
          : entry.held
            ? entry.held + (entry.held === 1 ? " entry paused" : " entries paused")
            : "Approved";

function textPanel(node: HTMLElement, text: string, other?: string | null) {
  const content = el("pre");
  content.tabIndex = 0;
  const original = new Map<string, number>();
  if (other) for (const line of lines(other)) original.set(line, (original.get(line) ?? 0) + 1);
  const part = lines(text);
  // Count occurrences rather than assuming every repeated line is unchanged. The
  // complete document is always shown so a moved provision is also reviewable.
  for (const line of part) {
    const n = original.get(line) || 0;
    if (n) original.set(line, n - 1);
    content.append(!other || n ? line : el("mark", line), "\n");
  }
  node.append(content);
}

function amendments(
  form: HTMLElement,
  info: Comparison,
  staged: Record<string, Amendment>,
  update: () => void,
) {
  if (!info.rules.length) return;
  const query = el("input"),
    choose = el("select"),
    mode = el("select"),
    season = el("input");
  const windows = el("textarea"),
    limits = el("textarea"),
    requirements = el("textarea");
  const restrictions = el("input"),
    scope = el("p"),
    warning = el("p");
  const verified = el("input");
  verified.type = "checkbox";
  const resolution = label(
    "I verified this discrepancy with the authority and recorded the outcome in the review note.",
    verified,
  );
  const order = info.source.id.startsWith("order-");
  const unresolved = (r: Rule) => !!r.review && !r.resolved;
  const holds = info.rules.filter(unresolved);
  if (order && holds.length)
    form.append(
      el(
        "p",
        "Keep disputed entries paused until the authority confirms them. Stage any verified resolutions here. " +
          holds.map((r) => r.id).join(", "),
      ),
    );
  query.type = "search";
  restrictions.type = "checkbox";
  warning.role = "status";
  for (const key of ["open", "closed", "restricted", "unknown"]) mode.add(new Option(key, key));
  if (info.rules.some((r) => r.year && r.link)) mode.add(new Option("Use the zone season", "inherit"));
  const current = () => info.rules.find((r) => r.id === choose.value);
  function show() {
    const r = current();
    const fields = r && (staged[r.id] ?? r);
    scope.textContent = r
      ? [
          r.id,
          ruleLabel(r),
          r.year
            ? r.link
            : r.methods?.length
              ? r.methods.map((m) => methodLabels[m]).join(", ")
              : "No classified method",
          r.area,
          r.district,
          r.resident,
          unresolved(r) && r.review,
          unresolved(r) && !order && "Resolve this entry in order-" + r.zone,
        ]
          .filter(Boolean)
          .join(" · ")
      : "No matching entry";
    resolution.hidden = !order || !r || !unresolved(r);
    verified.checked = !!fields?.resolved;
    season.value = fields?.season ?? "";
    mode.value = fields?.mode ?? "unknown";
    windows.value = fields?.windows.map((pair) => pair.join(" ")).join("\n") ?? "";
    limits.value = fields?.limits.join("\n") ?? "";
    requirements.value = fields?.requirements.join("\n") ?? "";
    restrictions.checked = !!fields?.conditional;
    warning.textContent = "";
  }
  function search() {
    const term = query.value.toLowerCase().trim();
    choose.replaceChildren(
      ...info.rules
        .filter((r) =>
          [
            r.id,
            r.zone,
            r.area,
            r.species,
            r.huntCode,
            ruleLabel(r),
            r.methods?.map((m) => methodLabels[m]).join(" "),
          ]
            .join(" ")
            .toLowerCase()
            .includes(term),
        )
        .sort((a, b) => (order ? Number(unresolved(b)) - Number(unresolved(a)) : 0))
        .map(
          (r) =>
            new Option(
              (unresolved(r) ? "Review · " : "") +
                r.zone +
                " · " +
                [r.species, ruleLabel(r)].filter(Boolean).join(" · ") +
                " · " +
                (r.area || r.season).slice(0, 84) +
                " · " +
                r.id,
              r.id,
            ),
        ),
    );
    show();
  }
  choose.onchange = show;
  query.oninput = search;
  search();
  const actions = el("div", "", "admin-actions");
  actions.append(
    button("Stage correction", () => {
      const r = current();
      if (!r || !season.value.trim()) {
        warning.textContent = "Select a rule and enter its published season.";
        return;
      }
      if (!resolution.hidden && !verified.checked) {
        warning.textContent = "Confirm the discrepancy before staging this entry.";
        return;
      }
      const pairs = lines(windows.value).map((s) => s.split(/\s+/));
      if (
        pairs.some((p) => p.length !== 2 || p.some((s) => !validDate(s)) || p[0] > p[1]) ||
        (["open", "restricted"].includes(mode.value) && !pairs.length) ||
        (r.year &&
          (pairs.some((pair) => pair.some((day) => !day.startsWith(r.year + "-"))) ||
            (mode.value === "closed" && !pairs.length) ||
            (mode.value === "inherit" && (!r.link || r.kind === "sanctuary")) ||
            (["inherit", "unknown"].includes(mode.value) && pairs.length)))
      ) {
        warning.textContent = r.year
          ? "Use inclusive pairs of " +
            r.year +
            " dates. Leave dates empty only for inherited or unknown seasons."
          : "Enter one inclusive pair of ISO dates per line.";
        return;
      }
      staged[r.id] = {
        season: season.value.trim(),
        mode: mode.value as Rule["mode"],
        windows: pairs as Rule["windows"],
        limits: lines(limits.value),
        requirements: lines(requirements.value),
        conditional: restrictions.checked,
        ...(!resolution.hidden && verified.checked ? { resolved: true } : {}),
      };
      warning.textContent = "Staged " + r.id + ". Select another entry or review the staged changes below.";
      update();
    }),
    button("Discard selected correction", () => {
      delete staged[choose.value];
      show();
      update();
    }),
  );
  form.append(
    el("h4", "Affected rules · " + info.rules.length),
    label(
      info.rules[0]?.year ? "Filter by year, FMZ, water or species" : "Filter by WMU, species, method or ID",
      query,
    ),
    label("Entry", choose),
    scope,
    label("Published season", season),
    label("Meaning of these dates", mode),
    label("Date ranges, one YYYY-MM-DD YYYY-MM-DD pair per line", windows),
    label("Limits, one per line", limits),
    label("Requirements, one per line", requirements),
    label("Additional restrictions apply", restrictions),
    resolution,
    actions,
    warning,
  );
}

function localChanges(
  form: HTMLElement,
  info: Comparison,
  guide: string,
  staged: Record<string, Correction[]>,
  update: () => void,
) {
  const all = Object.entries(info.areas).sort((a, b) => a[1].name.localeCompare(b[1].name, "en-CA"));
  if (!all.length) return;
  const chooser = el("select"),
    display = el("div");
  const panels = new Map<string, HTMLElement>();
  for (const [id, area] of all) chooser.add(new Option(area.name, id));
  if (all.length > 1) form.append(label("Affected site · " + all.length + " listed", chooser));
  form.append(display);
  // A shared law can apply in hundreds of places. Instantiate only inspected
  // forms and retain each draft while the reviewer moves between sites.
  function show() {
    const id = chooser.value,
      area = info.areas[id];
    if (!area) return;
    const prior = panels.get(id);
    if (prior) {
      display.replaceChildren(prior);
      return;
    }
    const group = el("div", "", "review-site");
    panels.set(id, group);
    display.replaceChildren(group);
    const own = area.rules.filter((r) => r.source === info.source.id);
    const entries = el("div");
    const inputs = new Map<HTMLElement, () => Correction>();
    function append(r?: LocalRule) {
      const fields = el("fieldset"),
        scope = el("input"),
        text = el("textarea");
      const activity = el("select"),
        effect = el("select"),
        from = el("input"),
        through = el("input");
      activity.add(new Option(guide === "hunting" ? "Hunting" : "Fishing", guide));
      for (const k of ["note", "restricted", "closed"]) effect.add(new Option(k, k));
      from.type = through.type = "date";
      if (r) {
        scope.value = r.applies;
        text.value = r.text;
        effect.value = r.effect;
        from.value = r.from || "";
        through.value = r.through || "";
      }
      fields.append(
        label("Area and exceptions", scope),
        label("Activity", activity),
        label("Effect", effect),
        label("Rule", text),
        label("Effective date, if specified", from),
        label("Expiry, if specified", through),
        button("Remove rule", () => {
          inputs.delete(fields);
          fields.remove();
        }),
      );
      entries.append(fields);
      inputs.set(fields, () => ({
        activity: activity.value as Correction["activity"],
        effect: effect.value as Correction["effect"],
        applies: scope.value,
        text: text.value,
        ...(from.value && { from: from.value }),
        ...(through.value && { through: through.value }),
      }));
    }
    own.forEach(append);
    group.append(
      el("h4", area.name),
      el(
        "p",
        "Only use Closed for a closure covering the whole selected site. Use a note for a smaller reach.",
      ),
      entries,
      button("Add rule", () => append()),
      button("Stage these local rules", () => {
        staged[id] = [...inputs.values()].map((fn) => fn());
        update();
      }),
    );
  }
  chooser.onchange = show;
  show();
}

export function attachOutdoorReview(
  identity: () => string | undefined,
  access: (e: unknown) => boolean,
  message: (e: unknown) => string,
) {
  const panel = document.querySelector<HTMLDetailsElement>("#outdoors-review")!;
  const detail = get("detail"),
    list = get("list"),
    guide = get<HTMLSelectElement>("activity"),
    filter = get<HTMLSelectElement>("filter"),
    query = get<HTMLInputElement>("search");
  const prev = get<HTMLButtonElement>("prev"),
    next = get<HTMLButtonElement>("next"),
    status = get("status");
  let queue: Queue | null = null,
    start = 0,
    ticket = 0,
    selected = "";
  const page = 10;
  function reset() {
    ++ticket;
    panel.open = false;
    guide.value = "hunting";
    queue = null;
    selected = "";
    start = 0;
    detail.replaceChildren();
    list.replaceChildren();
    status.textContent = "";
    query.value = "";
  }
  function render() {
    if (!queue) return;
    const directoryChanges = queue.items.filter((r) => !r.required && !r.hasPrior && r.hasComparison).length;
    const directoryOption = filter.querySelector('option[value="contact-changes"]');
    if (directoryOption) directoryOption.textContent = "Changed directory leads (" + directoryChanges + ")";
    const term = query.value.toLowerCase().trim();
    const shown = queue.items.filter((r) => {
      if (term && ![r.title, r.id, r.scope].join(" ").toLowerCase().includes(term)) return false;
      switch (filter.value) {
        case "attention":
          return !!((r.required || r.hasPrior) && (r.pending || r.held || r.problem || overdue(r)));
        case "contacts":
          return !r.required && !r.hasPrior;
        case "contact-changes":
          return !r.required && !r.hasPrior && !!r.hasComparison;
        case "held":
          return !!r.held;
        case "changed":
          return !!(r.pending && r.hasPrior);
        case "initial":
          return !r.hasPrior;
        case "failed":
          return !!r.problem || overdue(r);
        case "active":
          return !r.pending;
        default:
          return true;
      }
    });
    if (start >= shown.length) start = 0;
    const rows = shown.slice(start, start + page);
    list.replaceChildren(
      ...rows.map((row) => {
        const b = button(row.title, () => {
          void open(row.id);
        });
        b.append(el("span", statusOf(row)));
        b.setAttribute("aria-current", String(selected === row.id));
        return b;
      }),
    );
    prev.disabled = !start;
    next.disabled = start + page >= shown.length;
    status.textContent = shown.length
      ? start + 1 + "–" + (start + rows.length) + " of " + shown.length + " sources"
      : "No matching sources.";
    if (filter.value === "attention" && !term && directoryChanges) {
      status.textContent += " · " + directoryChanges + " changed directory leads in a separate list";
    }
  }
  async function load() {
    const id = identity();
    if (!panel.open || !id) return;
    const own = ++ticket;
    detail.replaceChildren();
    list.replaceChildren();
    selected = "";
    queue = null;
    status.textContent = "Checking the source queue…";
    try {
      const value = await requestUtilityAdmin<Queue>(id, "outdoors-queue", { activity: guide.value });
      if (ticket !== own || identity() !== id) return;
      queue = value;
      render();
    } catch (e) {
      if (ticket === own && !access(e)) status.textContent = message(e);
    }
  }
  async function open(source: string) {
    const id = identity();
    if (!id) return;
    const own = ++ticket;
    const activity = guide.value;
    const current = () => ticket === own && identity() === id && guide.value === activity;
    selected = source;
    render();
    detail.replaceChildren(el("p", "Opening source comparison…"));
    try {
      const value = await requestUtilityAdmin<Comparison>(id, "outdoors-compare", { id: source, activity });
      if (!current()) return;
      const row = value.source,
        link = el("a", "Open official source");
      link.href = row.url;
      link.target = "_blank";
      link.rel = "noreferrer noopener";
      const columns = el("div", "", "review-compare");
      const notice = el("p");
      notice.role = "status";
      const evidence = [value.before, value.after];
      if (value.previous) evidence.push(value.previous);
      for (const [index, page] of evidence.entries()) {
        const section = el("section");
        section.append(el("h4", ["Last approved", "Latest check", "Earlier change awaiting review"][index]));
        if (!page) section.append(el("p", index ? "Awaiting a successful check." : "No approved copy."));
        else {
          section.append(el("p", page.hash.slice(0, 14) + " · " + page.bytes.toLocaleString() + " bytes"));
          if (page.type === "text")
            textPanel(section, page.content || "", index ? value.before?.content : value.after?.content);
          else {
            const download = button("Download " + page.type.toUpperCase(), async () => {
              download.disabled = true;
              try {
                const file = new Uint8Array(page.bytes);
                let offset = 0;
                for (let part = 0; part < (page.parts ?? 0); part++) {
                  notice.textContent =
                    "Reading " + page.type.toUpperCase() + " · Part " + (part + 1) + " of " + page.parts;
                  const data = await requestUtilityAdmin<{ file: string }>(id, "outdoors-file", {
                    activity,
                    id: source,
                    hash: page.hash,
                    part,
                  });
                  if (!current()) return;
                  const bytes = atob(data.file);
                  for (let n = 0; n < bytes.length; n++) file[offset++] = bytes.charCodeAt(n);
                }
                if (offset !== page.bytes || (await sha256(file.buffer)) !== page.hash)
                  throw new Error("Document verification failed. Reopen the comparison.");
                if (!current()) return;
                notice.textContent = "Verified " + page.type.toUpperCase() + " against the source check.";
                const a = el("a");
                a.href = URL.createObjectURL(new Blob([file], { type: "application/octet-stream" }));
                a.download = row.id + "-" + page.hash.slice(0, 12) + "." + page.type;
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 30000);
              } catch (e) {
                if (current() && !access(e)) notice.textContent = message(e);
              } finally {
                download.disabled = false;
              }
            });
            section.append(download);
          }
        }
        columns.append(section);
      }
      const form = el("form"),
        reason = el("input"),
        verified = el("input"),
        summary = el("pre");
      const changes: Record<string, Amendment> = {},
        local: Record<string, Correction[]> = {};
      const holds = source.startsWith("order-") ? value.rules.filter((r) => r.review && !r.resolved) : [];
      const keepPaused = () => holds.filter((r) => !changes[r.id]?.resolved).map((r) => r.id);
      const update = () => {
        summary.textContent = JSON.stringify(
          { changes, local, ...(holds.length ? { keepPaused: keepPaused() } : {}) },
          null,
          2,
        );
      };
      form.onsubmit = (e) => e.preventDefault();
      verified.type = "checkbox";
      reason.maxLength = 500;
      const allow = (row.pending || holds.length) && !row.problem && !overdue(row) && row.observed;
      if (allow) {
        amendments(form, row.pending ? value : { ...value, rules: holds }, changes, update);
        localChanges(form, value, activity, local, update);
        update();
        form.append(
          el("h4", "Staged changes"),
          summary,
          el(
            "p",
            holds.length
              ? "Entries listed under keepPaused will keep their specific warnings. You can resolve them later under Paused entries."
              : "Only staged edits will publish. Leave both sets empty if the source has no effect on the guide.",
          ),
        );
      }
      const last = queue?.last;
      const actions = el("div", "", "admin-actions");
      async function decide(rollback: boolean) {
        if (!id || !current()) return;
        if (!reason.value.trim() || !verified.checked) {
          notice.textContent = "Add a note and confirm your review.";
          return;
        }
        if (!rollback && !row.pending && keepPaused().length === holds.length) {
          notice.textContent = "Stage a verified resolution for at least one paused entry.";
          return;
        }
        actions.inert = true;
        try {
          await requestUtilityAdmin(id, rollback ? "outdoors-rollback" : "outdoors-approve", {
            activity,
            id: source,
            observed: row.observed,
            approved: row.approved,
            edition: value.edition,
            previous: value.previous?.hash,
            release: value.release,
            note: reason.value,
            verified: true,
            keepPaused: keepPaused(),
            changes,
            local,
            review: last?.id,
          });
          if (current()) {
            await load();
            if (identity() === id && guide.value === activity)
              status.textContent =
                (rollback ? "Rolled back and paused. " : "Review approved. ") + status.textContent;
          }
        } catch (e) {
          if (current() && !access(e)) notice.textContent = message(e);
        } finally {
          actions.inert = false;
        }
      }
      if (allow) actions.append(button("Approve and publish", () => void decide(false), true));
      if (last?.source === source) actions.append(button("Roll back last approval", () => void decide(true)));
      if (actions.childElementCount)
        form.append(
          label("Review note", reason),
          label("I verified the official source, scope and staged changes.", verified),
          actions,
        );
      else form.hidden = true;
      const history = el("ul");
      for (const h of value.history)
        history.append(
          el(
            "li",
            [when(h.occurred), h.action, h.note, h.reverted ? "Reverted" : ""].filter(Boolean).join(" · "),
          ),
        );
      detail.replaceChildren(
        el("h3", row.title),
        link,
        el(
          "p",
          row.scope +
            " · Last checked " +
            when(row.checked) +
            " · " +
            (row.problem || (row.pending ? "Review pending" : "Approved")),
        ),
        columns,
        form,
        notice,
        history,
      );
      detail.focus();
    } catch (e) {
      if (current() && !access(e)) detail.replaceChildren(el("p", message(e)));
    }
  }
  prev.onclick = () => {
    start = Math.max(0, start - page);
    render();
  };
  next.onclick = () => {
    start += page;
    render();
  };
  query.oninput = filter.onchange = () => {
    start = 0;
    render();
  };
  guide.onchange = () => {
    start = 0;
    query.value = "";
    filter.value = "attention";
    void load();
  };
  get("refresh").onclick = () => void load();
  panel.ontoggle = () => {
    if (panel.open && !queue) void load();
  };
  return {
    reset,
    refresh: () => {
      if (panel.open) void load();
    },
  };
}
