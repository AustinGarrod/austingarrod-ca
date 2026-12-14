import { root, type Bounds, type Guide, type Point } from "./model";
import { within } from "./geo";
import { list, openPublic, put, read, sha256, write } from "./storage";

export type Detail = "base" | "contours";
export interface Pack {
  sha256: string;
  kind: Detail;
  bytes: number;
  chunkBytes: number;
  chunks: string[];
  bounds: Bounds;
  minZoom: number;
  maxZoom: number;
  attribution: string;
  license: string;
  date: string;
  schema: "openmaptiles" | "protomaps" | "contours";
}
export interface Region {
  id: string;
  name: string;
  bounds: Bounds;
  base: string;
  contours?: string;
  zones?: string[];
}
/** Keep a small apron of neighbouring tiles while panning between saved regions.
 * A province-wide view uses the reference atlas instead of hundreds of sources. */
export function packsInView(packs: Pack[], [west, south, east, north]: Bounds, zoom: number) {
  const dx = (east - west) * 0.15,
    dy = (north - south) * 0.15;
  return packs.filter(
    ({ bounds: [w, s, e, n], minZoom }) =>
      zoom >= Math.max(8, minZoom) - 0.5 &&
      e >= west - dx &&
      w <= east + dx &&
      s <= north + dy &&
      n >= south - dy,
  );
}
export function regionsFor(regions: Region[], point?: Point, zone?: string) {
  const here: Region[] = [],
    nearby: Region[] = [],
    rest: Region[] = [];
  for (const row of regions) {
    if (point && within(point, row.bounds)) here.push(row);
    else if (zone && row.zones?.includes(zone.replace("-", ""))) nearby.push(row);
    else rest.push(row);
  }
  return { here, nearby, rest };
}
/** Index representative points, not legal boundaries. A water or park can
 * extend into neighbouring downloads. Include both tiles for a shared edge. */
export function regionNames(regions: Region[], data: Pick<Guide, "locations" | "authorities" | "access">) {
  const locations = new Map(regions.map((r) => [r.id, new Set<string>()]));
  const add = (point: Point | null | undefined, ...values: (string | undefined)[]) => {
    if (!point) return;
    const names = values.filter((v): v is string => !!v && !/^\d{2}-\d{4}-\d{5}$/.test(v));
    if (!names.length) return;
    for (const region of regions) {
      if (!within(point, region.bounds)) continue;
      for (const value of names) locations.get(region.id)!.add(value);
    }
  };
  for (const area of data.authorities) add(area.point, area.name);
  for (const water of data.locations.waters) add(water.point, water.name, ...water.aliases);
  for (const site of data.access.sites) add(site.point, site.name);
  return new Map(regions.map((r) => [r.id, [...locations.get(r.id)!]]));
}

export interface MapIndex {
  schema: 1;
  packs: Pack[];
  regions: Region[];
}
export interface Installed {
  key: string;
  region: string;
  name: string;
  pack: Pack;
  complete: boolean;
  bytes: number;
}
const digest = /^[a-f0-9]{64}$/;
const validBox = (b: Bounds) =>
  Array.isArray(b) &&
  b.length === 4 &&
  b.every(Number.isFinite) &&
  b[0] < b[2] &&
  b[1] < b[3] &&
  b[0] >= -105 &&
  b[2] <= -68 &&
  b[1] >= 39 &&
  b[3] <= 60;
const covers = (b: Bounds, a: Bounds) =>
  b[0] <= a[0] + 1e-6 && b[1] <= a[1] + 1e-6 && b[2] >= a[2] - 1e-6 && b[3] >= a[3] - 1e-6;
const credit = (p: Pack) => {
  try {
    const url = new URL(p.license);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      typeof p.attribution === "string" &&
      p.attribution.length > 0 &&
      p.attribution.length <= 300 &&
      /^\d{4}-\d\d-\d\d$/.test(p.date) &&
      new Date(p.date).toISOString().startsWith(p.date)
    );
  } catch {
    return false;
  }
};
const integer = (n: number) => Number.isSafeInteger(n) && n > 0;
export const sizeOf = (n: number) =>
  n >= 1024 ** 3
    ? (n / 1024 ** 3).toFixed(2) + " GB"
    : n >= 1024 ** 2
      ? (n / 1024 ** 2).toFixed(1) + " MB"
      : Math.ceil(n / 1024) + " KB";
export const packKey = (region: string, kind: Detail) => region + ":" + kind;
const draft = (key: string) => "partial:" + key;
export function verifyMaps(value: MapIndex) {
  const invalid = new Error("The regional map list is incomplete.");
  if (value?.schema !== 1 || !Array.isArray(value.packs) || !Array.isArray(value.regions)) throw invalid;
  const lookup = new Map<string, Pack>();
  for (const p of value.packs) {
    if (
      !digest.test(p.sha256) ||
      lookup.has(p.sha256) ||
      !integer(p.bytes) ||
      !integer(p.chunkBytes) ||
      p.chunkBytes < 65536 ||
      p.chunkBytes > 8 * 1024 ** 2 ||
      !Array.isArray(p.chunks) ||
      !p.chunks.every((s) => digest.test(s)) ||
      p.chunks.length !== Math.ceil(p.bytes / p.chunkBytes) ||
      !validBox(p.bounds) ||
      !credit(p) ||
      !Number.isInteger(p.minZoom) ||
      !Number.isInteger(p.maxZoom) ||
      p.minZoom < 0 ||
      p.minZoom > p.maxZoom ||
      p.maxZoom > 22 ||
      p.maxZoom < (p.kind === "base" ? 14 : 11) ||
      !(
        (p.kind === "base" && ["protomaps", "openmaptiles"].includes(p.schema)) ||
        (p.kind === "contours" && p.schema === "contours")
      )
    )
      throw invalid;
    lookup.set(p.sha256, p);
  }
  const ids = new Set<string>();
  for (const area of value.regions) {
    const base = lookup.get(area.base),
      contour = area.contours ? lookup.get(area.contours) : undefined;
    if (
      !/^[a-z0-9][a-z0-9-]{0,59}$/.test(area.id) ||
      ids.has(area.id) ||
      typeof area.name !== "string" ||
      !area.name.trim() ||
      (area.zones !== undefined &&
        (!Array.isArray(area.zones) ||
          area.zones.length > 171 ||
          !area.zones.every((z) => typeof z === "string" && /^(FMZ|WMU) [1-9]\d?[A-E]?[1-3]?$/.test(z)))) ||
      area.name.length > 120 ||
      !validBox(area.bounds) ||
      base?.kind !== "base" ||
      !covers(base.bounds, area.bounds) ||
      (area.contours !== undefined && (contour?.kind !== "contours" || !covers(contour.bounds, area.bounds)))
    )
      throw invalid;
    ids.add(area.id);
  }
  const used = new Set(value.regions.flatMap((area) => [area.base, area.contours]));
  if (value.packs.some((p) => !used.has(p.sha256))) throw invalid;
  return value;
}

export async function availableMaps(): Promise<MapIndex> {
  try {
    const r = await openPublic(root + "maps.json");
    if (r.ok) {
      const maps = verifyMaps(await r.json());
      await put("guide", "maps", maps).catch(() => {});
      return maps;
    }
  } catch {
    /* Show the last catalogue offline. */
  }
  return verifyMaps(
    (await read<MapIndex>("guide", "maps").catch(() => undefined)) ?? { schema: 1, packs: [], regions: [] },
  );
}

export const downloads = () => list<Installed>("downloads");
export const spaceLeft = async () => {
  const space = await navigator.storage?.estimate?.().catch(() => undefined);
  return space?.quota === undefined || space.usage === undefined
    ? undefined
    : Math.max(0, space.quota - space.usage);
};
async function exclusive<T>(fn: () => Promise<T>) {
  return navigator.locks ? navigator.locks.request("ontario-outdoors:maps", fn) : fn();
}

// A draft is resumable. It never replaces a working map until every byte is checked.
// Delete unreferenced archives in the same transaction as their final reference.
async function replace(remove: string[], entry?: Installed) {
  await write(["downloads", "chunks"], (tx) => {
    const records = tx.objectStore("downloads"),
      chunks = tx.objectStore("chunks");
    const old = records.getAll();
    old.onsuccess = () => {
      const drop = new Set(remove);
      if (entry) drop.add(entry.key);
      const previous = old.result as Installed[];
      const retained = new Set(previous.filter((row) => !drop.has(row.key)).map((row) => row.pack.sha256));
      if (entry) retained.add(entry.pack.sha256);
      for (const row of previous) {
        const hash = row.pack.sha256;
        if (!retained.has(hash)) chunks.delete(IDBKeyRange.bound([hash, 0], [hash, Number.MAX_SAFE_INTEGER]));
      }
      for (const key of remove) records.delete(key);
      if (entry) records.put(entry, entry.key);
    };
  });
}
export function removeMap(key: string) {
  return exclusive(() => replace([key]));
}
export async function range(pack: Pack, index: number, signal: AbortSignal) {
  const start = index * pack.chunkBytes;
  const end = Math.min(start + pack.chunkBytes, pack.bytes) - 1;
  const response = await fetch("/ontario-map-files/" + pack.sha256 + ".pmtiles", {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
    headers: { Range: "bytes=" + start + "-" + end },
  });
  if (
    response.status !== 206 ||
    response.headers.get("content-range") !== "bytes " + start + "-" + end + "/" + pack.bytes ||
    (response.headers.get("content-encoding") && response.headers.get("content-encoding") !== "identity")
  ) {
    await response.body?.cancel();
    throw new Error("The server did not send the requested map range. The previous download was kept.");
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== end - start + 1 || (await sha256(bytes)) !== pack.chunks[index])
    throw new Error("A map section failed verification. Resume to retry it.");
  return bytes;
}
export function remaining(pack: Pack, saved: Installed[]) {
  return pack.bytes - Math.max(0, ...saved.filter((s) => s.pack.sha256 === pack.sha256).map((s) => s.bytes));
}
export function downloadMap(area: Region, pack: Pack, signal: AbortSignal, report: (n: number) => void) {
  return exclusive(async () => {
    signal.throwIfAborted();
    if (area[pack.kind] !== pack.sha256)
      throw new Error("The download list changed. Refresh the list first.");
    const free = await spaceLeft(),
      needed = remaining(pack, await downloads());
    if (free !== undefined && free < needed)
      throw new Error("Free up " + sizeOf(needed - free) + " or more to continue.");
    const key = packKey(area.id, pack.kind);
    const item: Installed = {
      region: area.id,
      name: area.name,
      key: draft(key),
      pack,
      bytes: 0,
      complete: false,
    };
    const last = await read<Installed>("downloads", item.key);
    if (last?.pack.sha256 !== pack.sha256) await replace([], item);
    for (let i = 0; i < pack.chunks.length; i++) {
      signal.throwIfAborted();
      const part = [pack.sha256, i];
      const cached = await read<ArrayBuffer>("chunks", part);
      const valid =
        cached &&
        cached.byteLength === Math.min(pack.bytes - i * pack.chunkBytes, pack.chunkBytes) &&
        (await sha256(cached)) === pack.chunks[i];
      const data = valid ? cached : await range(pack, i, signal);
      signal.throwIfAborted();
      item.bytes += data.byteLength;
      await write(["chunks", "downloads"], (tx) => {
        if (!valid) tx.objectStore("chunks").put(data, part);
        tx.objectStore("downloads").put(item, item.key);
      });
      report(item.bytes);
    }
    signal.throwIfAborted();
    if (item.bytes !== pack.bytes) throw new Error("The map has missing sections.");
    await replace([item.key], { ...item, key, complete: true });
  });
}

// PMTiles needs arbitrary byte ranges, including directory entries that straddle two chunks.
export class SavedSource {
  constructor(readonly pack: Pack) {}
  getKey() {
    return this.pack.sha256;
  }
  async getBytes(offset: number, length: number, signal?: AbortSignal) {
    const { chunkBytes, bytes, sha256: hash } = this.pack;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= bytes ||
      !integer(length) ||
      length > 32 * 1024 ** 2
    )
      throw new Error("Invalid local tile range.");
    const end = Math.min(offset + length, bytes);
    const data = new Uint8Array(end - offset);
    let cursor = offset;
    while (cursor < end) {
      signal?.throwIfAborted();
      const index = Math.floor(cursor / chunkBytes),
        start = cursor % chunkBytes;
      const part = await read<ArrayBuffer>("chunks", [hash, index]);
      if (!part || part.byteLength <= start) throw new Error("Map section lost. Download the area again.");
      const count = Math.min(end - cursor, part.byteLength - start);
      data.set(new Uint8Array(part, start, count), cursor - offset);
      cursor += count;
    }
    return { data: data.buffer, etag: hash };
  }
}
