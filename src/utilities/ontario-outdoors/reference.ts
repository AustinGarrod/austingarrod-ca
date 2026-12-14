import reference from "./algonquin.json";
import type { Collection } from "./geo";
import { root, type Bounds } from "./model";
import {
  openLines,
  roadInfo as roads,
  trailInfo as trails,
  reliefInfo as relief,
  trailKeys,
} from "./reference-tiles";
import { sha256, checkedJSON, openPublic, put, read, write } from "./storage";
import { button, div, element, external, fine, flag, errorText, choice, pageable } from "./ui";
import { sizeOf } from "./packs";

export type ReferenceLayer = Collection & {
  bbox: Bounds;
  credit: string;
  via: string;
  license: string;
  date: string;
};
const url = root + "reference/algonquin.geojson";

async function waterData() {
  const data = await checkedJSON<ReferenceLayer>(await openPublic(url, 90000), reference.sha256, reference.bytes);
  if (data.license !== reference.license || data.features.length !== reference.features)
    throw new Error("The water and trail reference does not match this edition.");
  return data;
}
async function lines(name: "roads" | "trails" | "relief") {
  const info = { roads, trails, relief }[name];
  const r = await openPublic(root + "reference/" + name + ".pmtiles", 90000);
  if (!r.ok || r.redirected) throw new Error("This Ontario reference layer is unavailable.");
  const buffer = await r.arrayBuffer();
  if (buffer.byteLength !== info.bytes || (await sha256(buffer)) !== info.sha256)
    throw new Error("The reference file was incomplete. Try the download again.");
  return buffer;
}
export function trailSources() {
  return div("od-actions", external("Ontario Trail Network", trails.url), external("Trail extract", trails.via));
}

export function reliefSources() {
  return div("od-actions", external("SRTM30 land data", relief.url), external("Elevation grid", relief.via));
}

type Trail = [string, string, number, number, number, number, number, number, number];
const trailIndex = new WeakMap<ArrayBuffer, Promise<Trail[]>>();
async function trailRows(data: ArrayBuffer): Promise<Trail[]> {
  const archive = openLines(data, trails);
  const metadata = (await archive?.getMetadata()) as { trails?: Trail[] } | undefined;
  const rows = metadata?.trails;
  if (
    !Array.isArray(rows) ||
    rows.length !== trails.features ||
    rows.some(
      (row) =>
        row.length !== 9 ||
        typeof row[0] !== "string" ||
        !(row[1] in trailKeys) ||
        !row.slice(2).every(Number.isFinite),
    )
  )
    throw new Error("Unable to load the trail index.");
  return rows;
}

type SelectLine = (box?: Bounds, record?: number) => void;
function findTrail(data: ArrayBuffer, focus: SelectLine, selected: number) {
  const container = div("od-trail-index", fine("Reading trail names…"));
  const rows = trailIndex.get(data) ?? trailRows(data);
  trailIndex.set(data, rows);
  void rows
    .then((all) => {
      const picked = all.find((row) => row[2] === selected);
      const options = pageable(
        all,
        ([name, kind, record, x, y, w, s, e, n]) =>
          choice(name, trailKeys[kind] + " · " + y.toFixed(3) + ", " + x.toFixed(3), () => {
            // Frame short routes and show a segment of long routes at a readable scale.
            const span = Math.max(0.006, Math.min(0.04, Math.max(e - w, (n - s) * 1.5) * 0.85));
            focus([x - span, y - span * 0.65, x + span, y + span * 0.65], record);
          }),
        { size: 3, label: "Find a trail by name", text: ([name, kind]) => name + " " + trailKeys[kind] },
      );
      container.replaceChildren();
      if (picked) {
        container.append(
          div(
            "od-note",
            element("strong", "", picked[0]),
            fine(trailKeys[picked[1]] + " · Highlighted in teal"),
            button("Clear trail highlight", () => focus(), "od-link"),
          ),
        );
        const input = options.querySelector("input")!;
        input.value = picked[0];
        input.dispatchEvent(new Event("input"));
      }
      container.append(options);
    })
    .catch(() => container.replaceChildren(fine("Trail search is unavailable in this browser.")));
  return container;
}

export function roadSources() {
  return div("od-actions", external("Ontario Road Network", roads.url), external("Road extract", roads.via));
}

export function referenceSources(layer?: ReferenceLayer) {
  const links = div(
    "od-actions",
    external("Algonquin map extract", reference.via),
    external("ODbL 1.0", reference.license),
  );
  if (layer) {
    const save = button(
      "Export GeoJSON",
      () => {
        const a = element("a");
        a.href = URL.createObjectURL(new Blob([JSON.stringify(layer) + "\n"], { type: "application/geo+json" }));
        a.download = "algonquin.geojson";
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      },
      "od-link",
    );
    links.append(save);
  } else {
    const a = element("a", "od-link", "GeoJSON");
    a.href = url;
    a.download = "algonquin.geojson";
    links.append(a);
  }
  return links;
}

interface Layer<T> {
  key: string;
  title: string;
  short: string;
  description: string;
  credit: string;
  meta: { sha256: string; bytes: number };
  fetch: () => Promise<T>;
  sources: (data?: T) => HTMLElement;
  view?: { label: string; bounds: Bounds };
  explore?: (data: T, focus: SelectLine, selected: number) => HTMLElement;
}

export const algonquin: Layer<ReferenceLayer> = {
  key: "algonquin",
  title: "Algonquin water and trails",
  short: "Algonquin",
  meta: reference,
  description:
    "Explore lake outlines and rivers. Brown dashes mark trails and purple dashes mark portages. Zoom in for labels. Check access and carry a navigation map.",
  credit: reference.date + " · " + reference.credit,
  fetch: waterData,
  sources: referenceSources,
  view: { label: "View Algonquin", bounds: reference.bounds as Bounds },
};
export const ontarioRoads: Layer<ArrayBuffer> = {
  key: "roads",
  title: "Ontario road reference",
  short: "Ontario roads",
  meta: roads,
  description:
    "Zoom in to see grey road lines. These simplified lines can include private roads, ferries and virtual connections. They do not establish public access or a navigable route.",
  credit: roads.credit,
  fetch: () => lines("roads"),
  sources: roadSources,
};

export const ontarioTrails: Layer<ArrayBuffer> = {
  key: "trails",
  title: "Ontario Trail Network",
  short: "Ontario trails",
  meta: trails,
  description:
    trails.features.toLocaleString("en-CA") +
    " mapped segments. Zoom in for dashed lines. Brown shows trails, red shows on-road sections, blue shows paddling routes and purple shows portages. Check signs and closures before using a route.",
  credit: trails.credit,
  fetch: () => lines("trails"),
  sources: trailSources,
  explore: findTrail,
};

export const ontarioRelief: Layer<ArrayBuffer> = {
  key: "relief",
  title: "Regional terrain",
  short: "regional contours",
  meta: relief,
  description:
    "Brown lines show 100 m elevation intervals from a grid spaced about 1 km apart. They fade at close zoom. Expect gaps near water. Use a detailed topographic map to plan a route.",
  credit: relief.credit,
  fetch: () => lines("relief"),
  sources: reliefSources,
  view: { label: "View highlands", bounds: [-79.25, 45.1, -77.9, 45.9] },
};

export class Reference<T> {
  private busy = false;
  private message = "";
  private revision = 0;
  private show = true;
  selected = 0;
  constructor(
    private config: Layer<T>,
    readonly draw: () => void,
    readonly focus: (bounds: Bounds) => void,
    readonly changed: () => void,
    public layer?: T,
    private embedded = !!layer,
  ) {}
  visible() {
    return this.show ? this.layer : undefined;
  }
  setVisible(show: boolean) {
    this.show = show;
    this.draw();
  }
  async load() {
    if (this.embedded || this.busy) return;
    const token = ++this.revision;
    const cached = await read<{ sha256: string; geo: T }>("guide", this.config.key).catch(() => undefined);
    const layer = cached?.sha256 === this.config.meta.sha256 ? cached.geo : undefined;
    if (token === this.revision && !!this.layer !== !!layer) {
      this.layer = layer;
      this.selected = 0;
      this.draw();
    }
  }
  pending() {
    return this.busy;
  }
  private async change() {
    if (this.busy || this.embedded) return;
    ++this.revision;
    this.busy = true;
    this.message = "";
    this.draw();
    try {
      const key = this.config.key;
      if (this.layer) {
        await write(["guide"], (tx) => {
          tx.objectStore("guide").delete(key);
        });
        this.layer = undefined;
        this.selected = 0;
      } else {
        await navigator.storage?.persist?.().catch(() => false);
        const geo = await this.config.fetch();
        await put("guide", key, { sha256: this.config.meta.sha256, geo });
        this.layer = geo;
        this.show = true;
      }
      this.changed();
    } catch (e) {
      this.message = errorText(e);
    } finally {
      this.busy = false;
      this.draw();
    }
  }
  card(disabled = false) {
    const { title, description, credit, short, meta, sources, view } = this.config;
    const node = div(
      "od-authority",
      div(
        "od-row",
        element("h3", "od-heading", title),
        ...(this.layer ? [flag(this.embedded ? "In this file" : "On device", "open")] : []),
      ),
      fine(description),
      fine(credit),
    );
    if (this.layer) {
      const toggle = element("input");
      toggle.type = "checkbox";
      toggle.checked = this.show;
      toggle.onchange = () => this.setVisible(toggle.checked);
      node.append(element("label", "od-check", toggle, "Show " + short + " on map"));
      if (this.config.explore && this.show)
        node.append(
          this.config.explore(
            this.layer,
            (box, id = 0) => {
              this.selected = id;
              if (box) {
                this.show = true;
                toggle.checked = true;
                this.focus(box);
              }
              this.draw();
            },
            this.selected,
          ),
        );
      if (view)
        node.append(
          button(view.label, () => {
            this.show = true;
            this.draw();
            this.focus(view.bounds);
          }),
        );
    }
    if (!this.embedded) {
      const control = button(
        this.busy
          ? "Updating…"
          : this.layer
            ? "Remove " + short + " layer"
            : "Download " + short + " · " + sizeOf(meta.bytes),
        () => {
          if (!this.layer) void this.change();
        },
      );
      control.disabled = this.busy || disabled || (!this.layer && !navigator.onLine);
      if (this.layer) {
        const confirm = div(
          "od-row",
          button("Cancel", () => {
            control.hidden = false;
            confirm.hidden = true;
          }),
          button("Confirm removal", () => void this.change(), "od-button od-danger"),
        );
        confirm.hidden = true;
        control.onclick = () => {
          control.hidden = true;
          confirm.hidden = false;
        };
        node.append(confirm);
      }
      node.append(control);
    }
    if (this.message) node.append(div("od-note", this.message));
    node.append(sources(this.layer));
    return node;
  }
}
