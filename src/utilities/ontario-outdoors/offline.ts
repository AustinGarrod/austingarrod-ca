import type { Bounds, Guide, Point } from "./model";
import { OfflineShell } from "./shell";
import {
  Reference,
  algonquin,
  ontarioRoads,
  ontarioTrails,
  ontarioRelief,
  type ReferenceLayer,
} from "./reference";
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
  regionNames,
  type Installed,
  type MapIndex,
  type Pack,
  type Region,
} from "./packs";
import {
  button,
  disclosure,
  div,
  external,
  element,
  errorText,
  fine,
  flag,
  icon,
  pageable,
  title,
  dated,
} from "./ui";

export class Offline {
  private showLayers = false;
  private areaQuery = "";
  private searchIndex?: { regions: Region[]; locations: Guide["locations"]; names: Map<string, string[]> };
  private context?: string;
  private stored: Installed[] = [];
  private maps?: MapIndex;
  private free?: number;
  private channel?: BroadcastChannel;
  private current?: AbortController;
  private progress?: { name: string; bytes: number; total: number };
  private message = "";
  readonly shell = new OfflineShell(() => this.draw());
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
    this.shell.start();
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
  private region(r: Region, names: string[], context: string) {
    const row = div("od-map-file od-area-file");
    if (context) row.append(flag(context, "open"));
    row.append(
      div(
        "od-row",
        element("strong", "", r.name),
        button("View bounds", () => this.focus(r.bounds), "od-link"),
      ),
    );
    const zones = r.zones?.map((z) => z.replace(/([A-E])(\d)$/, "$1-$2")) ?? [];
    const terms = this.areaQuery.toLowerCase().trim();
    const found = names.filter((n) => n.toLowerCase().includes(terms)).slice(0, 2);
    if (found.length) row.append(fine(found.join(" · ")));
    if (zones.length)
      row.append(fine(zones.slice(0, 4).join(" · ") + (zones.length > 4 ? " +" + (zones.length - 4) : "")));
    const credits = div("od-stack");
    for (const hash of [r.base, r.contours]) {
      const p = this.maps?.packs.find((p) => p.sha256 === hash);
      if (!p) continue;
      const prior = this.stored.find((s) => s.key === packKey(r.id, p.kind));
      const installed = prior?.pack.sha256 === p.sha256;
      const bytes = remaining(p, this.stored);
      const label = p.kind === "base" ? "Basemap" : "Optional contours";
      const action = bytes < p.bytes ? "Resume" : prior ? "Update" : "Download";
      const b = button(
        action + " · " + sizeOf(bytes),
        () => this.startDownload(r, p),
        p.kind === "base" ? "od-button od-primary" : "od-button",
      );
      b.prepend(icon("download"));
      b.setAttribute("aria-label", action + " " + r.name + " " + label.toLowerCase() + ", " + sizeOf(bytes));
      b.disabled =
        !!this.current ||
        this.disabled ||
        (this.free !== undefined && this.free < bytes) ||
        !navigator.onLine;
      row.append(div("od-row", fine(label), installed ? flag("On device", "open") : b));
      if (!installed && this.free !== undefined && bytes > this.free)
        row.append(fine("This device needs more free space."));
      credits.append(fine(label + " · " + p.date), external(p.attribution, p.license));
    }
    row.append(
      disclosure("Zones and map credits", ...(zones.length ? [fine(zones.join(" · "))] : []), credits),
    );
    return row;
  }
  panel(
    data: Guide,
    guideSaved: boolean,
    guides: HTMLElement,
    contours: boolean,
    settings: (value: boolean) => void,
    point?: Point,
    zone?: string,
  ) {
    const ready =
      this.shell.state === "ready" &&
      guideSaved &&
      (!!data.hunting.rules[0]?.methods || !!data.fishing.rules[0]?.year) &&
      !this.disabled;
    const saving = this.shell.state === "saving" && !this.disabled;
    const different = this.shell.state === "different";
    const root = div(
      "od-content",
      div(
        "od-row",
        title("Offline guide"),
        flag(ready ? "On device" : saving ? "Saving…" : "Not ready", ready ? "open" : "check"),
      ),
    );
    const context = JSON.stringify([point, zone]);
    if (context !== this.context) {
      this.context = context;
      this.areaQuery = "";
    }
    const details = disclosure(
      "Guide dates and storage",
      ...(data.fishing.rules.length
        ? [fine("Fishing · " + dated(data.fishing.from, data.fishing.through))]
        : [
            fine("Hunting · " + dated(data.hunting.from, data.hunting.through)),
            fine("Migratory birds · " + dated(data.hunting.federalFrom, data.hunting.federalThrough)),
          ]),
      fine(
        "After 48 hours without a successful source check, the map shows saved calendar dates with an expiry notice. Reconnect to check for changes before your trip.",
      ),
      ...(this.free !== undefined ? [fine("Estimated space available · " + sizeOf(this.free))] : []),
      ...(this.persistence === false
        ? [fine("Your browser can clear downloads when space runs low. Check them before heading out.")]
        : []),
    );
    const refresh = button(
      "Check for updates",
      () => {
        this.refresh();
        this.shell.retry();
        void availableMaps()
          .then((m) => {
            this.maps = m;
            this.draw();
          })
          .catch(() => {
            this.message = "The area list could not be refreshed. Check your connection.";
            this.draw();
          });
      },
      "od-link",
    );
    refresh.disabled = !navigator.onLine;
    const areas = button("Area maps", () => switchTo(false));
    const layers = button("Reference layers", () => switchTo(true));
    const toggles = div("od-switch od-download-tabs", areas, layers);
    toggles.setAttribute("role", "group");
    toggles.setAttribute("aria-label", "Offline maps");
    const switchTo = (show: boolean) => {
      this.showLayers = show;
      this.draw();
      document
        .querySelector<HTMLButtonElement>("#od-offline .od-download-tabs [aria-pressed=true]")
        ?.focus({ preventScroll: true });
    };
    areas.setAttribute("aria-pressed", String(!this.showLayers));
    layers.setAttribute("aria-pressed", String(this.showLayers));
    areas.prepend(icon("map"));
    layers.prepend(icon("layers"));
    root.append(
      fine(
        ready
          ? "The guide is ready offline. Download detailed maps below."
          : saving
            ? "Stay online until this version finishes saving."
            : !navigator.onLine
              ? "Reconnect to finish saving this version. Previously downloaded maps are still listed below."
              : different
                ? "The saved layout differs from this one. Check for updates before going offline."
                : "Check for updates to retry. Private browsing or limited space can prevent saving.",
      ),
      guides,
      div("od-about-storage", details, refresh),
      toggles,
    );
    if (this.message) root.append(div("od-note", this.message));
    if (this.showLayers) {
      root.append(
        fine("Save province-wide roads and trails, regional contours or a detailed Algonquin layer."),
        div(
          "od-download-grid",
          this.roads.card(this.busy() || this.disabled),
          this.trails.card(this.busy() || this.disabled),
          this.relief.card(this.busy() || this.disabled),
          this.algonquin.card(this.busy() || this.disabled),
        ),
      );
      return root;
    }
    root.append(
      fine(
        "Basemaps include roads, mapped trails, shorelines, waterways and place names. Download contours separately for elevation.",
      ),
    );
    const input = element("input");
    input.type = "checkbox";
    input.checked = contours;
    input.onchange = () => settings(input.checked);
    root.append(element("label", "od-check", input, "Show detailed area contours"));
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
      root.append(
        element("h3", "od-heading", "On this device"),
        div("od-download-grid", ...this.stored.map((item) => this.saved(item))),
      );
    root.append(element("h3", "od-heading", "Available areas"));
    if (!this.maps) root.append(fine("The regional list is unavailable. Connect to refresh it."));
    else if (!this.maps.regions.length)
      root.append(
        fine("Detailed area maps and closer contour intervals are awaiting coverage and hosting checks."),
      );
    else {
      const maps = this.maps;
      if (this.searchIndex?.regions !== maps.regions || this.searchIndex?.locations !== data.locations) {
        this.searchIndex = {
          regions: maps.regions,
          locations: data.locations,
          names: regionNames(maps.regions, data),
        };
      }
      const { names } = this.searchIndex;
      const { here, nearby, rest } = regionsFor(maps.regions, point, zone);
      if (point && !here.length) root.append(fine("No available area contains this point."));
      const list = pageable(
        [...here, ...nearby, ...rest],
        (region) => {
          const label = here.includes(region)
            ? "At your selected point"
            : nearby.includes(region)
              ? "Overlaps " + zone
              : "";
          return this.region(region, names.get(region.id) ?? [], label);
        },
        {
          label: "Search by area, park, water or zone",
          text: (r) =>
            [
              r.name,
              ...(r.zones ?? []),
              ...(r.zones ?? [])
                .filter((z) => z.startsWith("WMU "))
                .map((z) => z.replace(/([A-E])(\d)$/, "$1-$2")),
              ...(names.get(r.id) ?? []),
            ].join(" "),
          size: 6,
          search: this.areaQuery,
          onSearch: (value) => {
            this.areaQuery = value;
          },
        },
      );
      list.classList.add("od-area-list");
      root.append(fine("Names use reference points. Check the bounds for larger waters and parks."), list);
    }
    return root;
  }
}
