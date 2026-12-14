import "fake-indexeddb/auto";
import { data as guide } from "./fixtures";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  SavedSource,
  downloadMap,
  downloads,
  packKey,
  remaining,
  removeMap,
  verifyMaps,
  regionsFor,
  regionNames,
  packsInView,
  type MapIndex,
  type Pack,
  type Region,
} from "../../src/utilities/ontario-outdoors/packs";
import { put, read, write } from "../../src/utilities/ontario-outdoors/storage";

const chunk = 65536;

it("uses named offline reference points without guessing the full extent of a place", () => {
  const west: Region = { id: "west", base: "a", name: "West", bounds: [-82, 44, -80, 46] };
  const east: Region = { id: "east", base: "b", name: "East", bounds: [-80, 44, -78, 46] };
  const water = guide.locations.waters[0];
  const names = regionNames([west, east], {
    locations: {
      ...guide.locations,
      waters: [
        { ...water, name: "Edge Lake", point: [-80, 45], aliases: ["Edge Pond"] },
        { ...water, name: "North Lake", point: [-81, 47] },
        { ...water, name: "16-4000-12345", point: [-81, 45], aliases: [] },
        { ...water, name: "Missing point", point: null },
      ],
    },
    authorities: [{ ...guide.authorities[0], name: "Test Park", point: [-81, 45] }],
    access: { ...guide.access, sites: [{ ...guide.access.sites[0], name: "Town Dock", point: [-79, 45] }] },
  });
  expect(names.get("west")).toEqual(["Test Park", "Edge Lake", "Edge Pond"]);
  expect(names.get("east")).toEqual(["Edge Lake", "Edge Pond", "Town Dock"]);
});

it("lists the selected area ahead of other regions in the same zone without sending a point", () => {
  const region: Region = {
    id: "a",
    base: "one",
    bounds: [-80, 44, -78, 46],
    name: "A",
    zones: ["WMU 69A1", "FMZ 17"],
  };
  const other: Region = { ...region, id: "b", bounds: [-82, 44, -80, 46] };
  const outside = { ...other, id: "c", zones: ["FMZ 16"] };
  expect(regionsFor([outside, other, region], [-79, 45], "WMU 69A-1")).toEqual({
    here: [region],
    nearby: [other],
    rest: [outside],
  });
  expect(regionsFor([outside, other, region], [-80, 45], "FMZ 17").here).toHaveLength(3);
});
const data = Uint8Array.from({ length: chunk * 2 + 507 }, (_, i) => i % 251);
const digest = (d: Uint8Array) => createHash("sha256").update(d).digest("hex");
const describePack = (bytes: Uint8Array): Pack => ({
  kind: "base",
  schema: "protomaps",
  bytes: bytes.length,
  chunkBytes: chunk,
  sha256: digest(bytes),
  date: "2026-09-03",
  attribution: "Example",
  license: "https://example.org/license",
  bounds: [-80, 43, -79, 44],
  minZoom: 0,
  maxZoom: 14,
  chunks: [0, 1, 2].map((i) => digest(bytes.subarray(i * chunk, i * chunk + chunk))),
});
const pack = describePack(data);
it("loads local archives and neighbouring contours at detail zooms only", () => {
  const next: Pack = { ...pack, kind: "contours", bounds: [-79, 43, -78, 44], minZoom: 9 };
  const far: Pack = { ...pack, bounds: [-93, 51, -92, 52] };
  const group = [pack, next, far];
  expect(packsInView(group, [-97, 41, -73, 60], 5)).toEqual([]);
  expect(packsInView(group, [-79.55, 43.5, -79.05, 43.8], 10)).toEqual([pack, next]);
  expect(packsInView(group, [-93.1, 50.8, -92.8, 51.3], 13)).toEqual([far]);
});
const area: Region = { id: "first", name: "First", bounds: pack.bounds, base: pack.sha256 };
const index: MapIndex = { schema: 1, packs: [pack], regions: [area] };
const signal = () => new AbortController().signal;
let log: number[];
function respond(bytes = data, effect?: (i: number) => void) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options: RequestInit) => {
      expect(url).toBe("/ontario-map-files/" + digest(bytes) + ".pmtiles");
      expect(options).toMatchObject({
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        redirect: "error",
      });
      const r = new Headers(options.headers).get("range")!;
      const [, a, b] = r.match(/^bytes=(\d+)-(\d+)$/)!;
      log.push(+a);
      const part = bytes.slice(+a, +b + 1);
      effect?.(+a / chunk);
      return new Response(part, {
        status: 206,
        headers: { "Content-Range": "bytes " + a + "-" + b + "/" + bytes.length },
      });
    }),
  );
}
beforeEach(async () => {
  vi.stubGlobal("navigator", {});
  await write(["chunks", "downloads"], (tx) => {
    tx.objectStore("chunks").clear();
    tx.objectStore("downloads").clear();
  });
  log = [];
  respond();
});
afterEach(() => vi.unstubAllGlobals());

it("rejects mismatched contours, missing parts, invalid boxes, arbitrary licences and unsafe identifiers", () => {
  expect(verifyMaps(index)).toBe(index);
  for (const delta of [
    { kind: "contours" },
    { chunks: pack.chunks.slice(0, 2) },
    { bounds: [-80, 43, -79.1, 44] },
    { license: "javascript:alert(1)" },
    { maxZoom: 10 },
    { date: "2026-02-30" },
    { sha256: "../test" },
  ]) {
    expect(() => verifyMaps({ ...index, packs: [{ ...pack, ...delta } as Pack] })).toThrow();
  }
  expect(() => verifyMaps({ ...index, regions: [area, area] })).toThrow();
  expect(() => verifyMaps({ ...index, regions: [{ ...area, contours: area.base }] })).toThrow();
});

it("retains and verifies partial bytes before resuming and can read across chunk boundaries", async () => {
  const ctrl = new AbortController();
  await expect(downloadMap(area, pack, ctrl.signal, () => ctrl.abort())).rejects.toThrow();
  expect(log).toEqual([0]);
  expect((await downloads())[0]).toMatchObject({ complete: false, bytes: chunk, key: "partial:first:base" });
  expect(remaining(pack, await downloads())).toBe(data.length - chunk);
  await downloadMap(area, pack, signal(), () => {});
  expect(log).toEqual([0, chunk, chunk * 2]);
  expect(await downloads()).toMatchObject([{ complete: true, key: "first:base" }]);
  const saved = new SavedSource(pack);
  expect(Buffer.from((await saved.getBytes(chunk - 20, chunk + 500)).data)).toEqual(
    Buffer.from(data.subarray(chunk - 20, 2 * chunk + 480)),
  );
  expect((await saved.getBytes(data.length - 12, 100)).data.byteLength).toBe(12);
  await expect(saved.getBytes(-1, 100)).rejects.toThrow();
  await expect(saved.getBytes(0, NaN)).rejects.toThrow();
});

it("retains shared chunks through a regional update and cleans the final reference", async () => {
  const second = { ...area, id: "second" };
  await downloadMap(area, pack, signal(), () => {});
  await downloadMap(second, pack, signal(), () => {});
  expect(log.length).toBe(3);
  const revised = data.slice();
  revised[2]++;
  const next = describePack(revised);
  respond(revised, (i) => {
    if (i === 1) throw new Error("disconnected");
  });
  const changed = { ...area, base: next.sha256 };
  await expect(downloadMap(changed, next, signal(), () => {})).rejects.toThrow("disconnected");
  expect((await downloads()).filter((x) => x.complete).map((x) => x.pack.sha256)).toEqual([
    pack.sha256,
    pack.sha256,
  ]);
  await put("chunks", [next.sha256, 0], new ArrayBuffer(chunk));
  respond(revised);
  await downloadMap(changed, next, signal(), () => {});
  expect(log.slice(-3)).toEqual([0, chunk, 2 * chunk]);
  expect(await read("chunks", [pack.sha256, 0])).toBeTruthy();
  await removeMap(packKey(second.id, pack.kind));
  expect(await read("chunks", [pack.sha256, 0])).toBeUndefined();
  expect(await read("chunks", [next.sha256, 0])).toBeTruthy();
  await removeMap("first:base");
  expect(await read("chunks", [next.sha256, 0])).toBeUndefined();
});

it("refuses whole files, compressed transfers, corrupt pieces and insufficient space", async () => {
  const examples: (Record<string, string> | null)[] = [
    null,
    { "content-range": "bytes 0-10/11" },
    { "content-range": "bytes 0-65535/" + data.length, "Content-Encoding": "gzip" },
    { "content-range": "bytes 0-65535/" + data.length },
  ];
  for (const headers of examples) {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(new Uint8Array(chunk), { status: headers ? 206 : 200, headers: headers ?? {} }),
    );
    await expect(downloadMap(area, pack, signal(), () => {})).rejects.toThrow();
    expect((await downloads()).some((s) => s.complete)).toBe(false);
  }
  vi.stubGlobal("navigator", { storage: { estimate: async () => ({ quota: 100, usage: 90 }) } });
  await expect(downloadMap(area, pack, signal(), () => {})).rejects.toThrow("Free up");
});
