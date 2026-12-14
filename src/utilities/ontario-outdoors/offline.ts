import { type Bounds, type Guide, type Point, root } from "./model";
import { Reference, algonquin, ontarioRoads, ontarioTrails, ontarioRelief, type ReferenceLayer } from "./reference";
import {
  availableMaps,
  downloadMap,
  downloads,
  packKey,
  remaining,
  removeMap,
  sizeOf,
  spaceLeft,
  regionsFor,
  type Installed,
  type MapIndex,
  type Pack,
  type Region,
} from "./packs";
import { button, div, external, element, errorText, fine, flag, icon, pageable, title, dated } from "./ui";

export class Offline {
  private stored: Installed[] = [];
  private maps?: MapIndex;
  private free?: number;
  private channel?: BroadcastChannel;
  private current?: AbortController;
  private progress?: { name: string; bytes: number; total: number };
  private message = "";
  private shell = false;
  private persistence?: boolean;
  private disabled = false;
  private rendered?: HTMLProgressElement;
  private readSerial = 0;
  readonly algonquin: Reference<ReferenceLayer>;
  readonly roads: Reference<ArrayBuffer>;
  readonly relief: Reference<ArrayBuffer>;
  readonly trails: Reference<ArrayBuffer>;
  constructor(
    readonly draw: () => void,
    readonly focus: (box: Bounds) => void,
    readonly refresh: () => void,
    embedded?: ReferenceLayer,
    roadFile?: ArrayBuffer,
    trailFile?: ArrayBuffer,
    reliefFile?: ArrayBuffer,
  ) {
    const changed = () => {
      this.channel?.postMessage("updated");
      void this.load();
    };
    this.algonquin = new Reference(algonquin, draw, focus, changed, embedded);
    this.trails = new Reference(ontarioTrails, draw, focus, changed, trailFile);
    this.relief = new Reference(ontarioRelief, draw, focus, changed, reliefFile);
    this.roads = new Reference(ontarioRoads, draw, focus, changed, roadFile);
  }
  async start() {
    if ("BroadcastChannel" in window) {
      this.channel = new BroadcastChannel("ontario-outdoors:areas");
      this.channel.addEventListener("message", () => {
        void this.load();
        void this.algonquin.load();
        void this.roads.load();
        void this.trails.load();
        void this.relief.load();
      });
    }
    if (import.meta.env.PROD && "serviceWorker" in navigator) {
      void navigator.serviceWorker
        .register(root + "sw.js", { scope: root, updateViaCache: "none" })
        .then(async (r) => {
          const worker = r.installing ?? r.waiting ?? r.active;
          if (!worker) return;
          const update = () => {
            this.shell = r.active?.state === "activated";
            this.draw();
          };
          worker.addEventListener("statechange", update);
          update();
        })
        .catch(() => {
          this.shell = false;
          this.draw();
        });
    }
    await Promise.all([
      this.load(),
      this.algonquin.load(),
      this.roads.load(),
      this.trails.load(),
      this.relief.load(),
    ]);
    this.maps = await availableMaps().catch(() => undefined);
    this.draw();
  }
  private async load() {
    const serial = ++this.readSerial;
    try {
      const [stored, free, persistent] = await Promise.all([
        downloads(),
        spaceLeft(),
        navigator.storage?.persisted?.().catch(() => undefined),
      ]);
      if (serial !== this.readSerial) return;
      this.stored = stored;
      this.free = free;
      this.persistence = persistent;
    } catch {
      this.disabled = true;
    }
    this.draw();
  }
  busy() {
    return (
      !!this.current ||
      this.algonquin.pending() ||
      this.roads.pending() ||
      this.trails.pending() ||
      this.relief.pending()
    );
  }
  visible(contours: boolean) {
    return this.stored.filter((s) => s.complete && (s.pack.kind === "base" || contours)).map((s) => s.pack);
  }
  private async startDownload(region: Region, pack: Pack) {
    if (this.current) return;
    const controller = (this.current = new AbortController());
    this.message = "";
    this.progress = { name: region.name, bytes: 0, total: pack.bytes };
    this.draw();
    try {
      await navigator.storage?.persist?.().catch(() => false);
      await downloadMap(region, pack, controller.signal, (n) => {
        if (this.progress) this.progress.bytes = n;
        if (this.rendered) this.rendered.value = n;
      });
      this.message = region.name + " is ready on this device.";
    } catch (e) {
      this.message = controller.signal.aborted ? "Paused. Resume when you’re ready." : errorText(e);
    } finally {
      this.progress = undefined;
      this.current = undefined;
      this.channel?.postMessage("updated");
      await this.load();
    }
  }
  private async discard(item: Installed) {
    if (this.current) return;
    try {
      await removeMap(item.key);
      this.channel?.postMessage("updated");
      this.message = "Removed the " + (item.pack.kind === "base" ? "map" : "contours") + " from this device.";
    } catch (e) {
      this.message = errorText(e);
    }
    await this.load();
  }
  private saved(item: Installed) {
    const { pack, complete } = item;
    const remove = button(complete ? "Remove" : "Discard partial", () => {
      confirm.hidden = false;
      remove.hidden = true;
    });
    const confirm = div(
      "od-row",
      button("Cancel", () => {
        confirm.hidden = true;
        remove.hidden = false;
      }),
      button("Confirm removal", () => this.discard(item), "od-button od-danger"),
    );
    confirm.hidden = true;
    const row = div("od-actions");
    if (complete)
      row.append(
        button("Show area", () =>
          this.focus(
            this.maps?.regions.find((r) => r.id === item.region && r[pack.kind] === pack.sha256)?.bounds ??
              pack.bounds,
          ),
        ),
      );
    remove.disabled = !!this.current;
    row.append(remove, confirm);
    return div(
      "od-map-file",
      element("strong", "", item.name + " · " + (pack.kind === "base" ? "Basemap" : "Contours")),
      fine((complete ? "On device" : "Partial download") + " · " + sizeOf(item.bytes) + " · " + pack.date),
      external(pack.attribution, pack.license),
      row,
    );
  }
  private region(r: Region) {
    const row = div("od-map-file", element("strong", "", r.name));
    if (r.zones?.length) row.append(fine(r.zones.map((z) => z.replace(/([A-E])(\d)$/, "$1-$2")).join(" · ")));
    row.append(button("View bounds", () => this.focus(r.bounds), "od-link"));
    for (const hash of [r.base, r.contours]) {
      const p = this.maps?.packs.find((p) => p.sha256 === hash);
      if (!p) continue;
      const prior = this.stored.find((s) => s.key === packKey(r.id, p.kind));
      const installed = prior?.pack.sha256 === p.sha256;
      const bytes = remaining(p, this.stored);
      const label = p.kind === "base" ? "Basemap" : "Optional contours";
      const action = bytes < p.bytes ? "Resume" : prior ? "Update" : "Download";
      const b = button(action + " · " + sizeOf(bytes), () => this.startDownload(r, p));
      b.prepend(icon("download"));
      b.setAttribute("aria-label", action + " " + r.name + " " + label.toLowerCase() + ", " + sizeOf(bytes));
      b.disabled =
        !!this.current || this.disabled || (this.free !== undefined && this.free < bytes) || !navigator.onLine;
      row.append(div("od-row", fine(label + " · " + p.date), installed ? flag("On device", "open") : b));
      if (!installed && this.free !== undefined && bytes > this.free)
        row.append(fine("This device needs more free space."));
      if (!installed) row.append(external(p.attribution, p.license));
    }
    return row;
  }
  panel(
    data: Guide,
    guideSaved: boolean,
    contours: boolean,
    settings: (value: boolean) => void,
    point?: Point,
    zone?: string,
  ) {
    const ready = this.shell && guideSaved && !this.disabled;
    const root = div(
      "od-content",
      div("od-row", title("Offline guide"), flag(ready ? "On device" : "Check storage", ready ? "open" : "check")),
    );
    root.append(
      fine(
        ready
          ? "Reopen this page without a connection. Keep the browser’s site data to retain the guide."
          : "Keep this page online while the guide and offline app install. Private browsing may prevent storage.",
      ),
      element("h3", "od-heading", "Rules and reference map"),
      fine("Fishing · " + dated(data.fishing.from, data.fishing.through)),
      fine("Hunting · " + dated(data.hunting.from, data.hunting.through)),
      fine(
        "The dates remain readable offline. After 48 hours without a successful source check, season labels change to “Check current rules”.",
      ),
      button("Check for updates", () => {
        this.refresh();
        void availableMaps().then((m) => {
          this.maps = m;
          this.draw();
        });
      }),
      this.roads.card(this.busy() || this.disabled),
      this.trails.card(this.busy() || this.disabled),
      this.relief.card(this.busy() || this.disabled),
      this.algonquin.card(this.busy() || this.disabled),
      element("h3", "od-heading", "Detailed area maps"),
      fine(
        "Choose an area to save roads, mapped trails, shorelines, waterways and place names. Terrain contours are a separate download.",
      ),
    );
    const input = element("input");
    input.type = "checkbox";
    input.checked = contours;
    input.onchange = () => settings(input.checked);
    root.append(element("label", "od-check", input, "Show detailed area contours"));
    if (this.free !== undefined) root.append(fine("Estimated space available · " + sizeOf(this.free)));
    if (this.persistence === false)
      root.append(fine("Your browser can clear downloads when space runs low. Check them before heading out."));
    if (this.message) root.append(div("od-note", this.message));
    if (this.progress) {
      const progress = (this.rendered = element("progress"));
      progress.max = this.progress.total;
      progress.value = this.progress.bytes;
      progress.setAttribute("aria-label", "Downloading " + this.progress.name);
      root.append(
        div(
          "od-row",
          element("strong", "", this.progress.name),
          button("Pause", () => this.current?.abort()),
        ),
        progress,
      );
    }
    if (this.stored.length)
      root.append(element("h3", "od-heading", "On this device"), ...this.stored.map((item) => this.saved(item)));
    root.append(element("h3", "od-heading", "Available areas"));
    if (!this.maps) root.append(fine("The regional list is unavailable. Connect to refresh it."));
    else if (!this.maps.regions.length)
      root.append(
        fine("Detailed area maps and closer contour intervals are awaiting coverage and hosting checks."),
      );
    else {
      const { here, nearby, rest } = regionsFor(this.maps.regions, point, zone);
      const section = (list: Region[], label: string) => {
        if (!list.length) return;
        root.append(
          element("h4", "od-heading", label),
          pageable(list, (r) => this.region(r), {
            label: "Filter by area or zone",
            text: (r) => r.name + " " + (r.zones ?? []).join(" "),
            size: 8,
          }),
        );
      };
      section(here, "At your selected point");
      if (point && !here.length) root.append(fine("No available area contains this point."));
      section(nearby, "Overlapping " + zone);
      section(rest, here.length || nearby.length ? "Other areas" : "All areas");
    }
    return root;
  }
}
