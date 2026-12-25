import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cached, corrected, refresh, version } from "../../src/utilities/ontario-outdoors/catalog";
import { put, read, write } from "../../src/utilities/ontario-outdoors/storage";
import { data, file, now } from "./fixtures";

const sha = (str: string) => createHash("sha256").update(str).digest("hex");
const input = file("hunt/hunting").rules[0];
const publicFiles: Record<string, unknown> = {
  "hunt/hunting.json": { ...data.hunting, rules: [input] },
  "hunt/sources.json": file("hunt/sources").slice(0, 1),
  "hunt/authorities.json": file("hunt/authorities").slice(0, 1),
  "overview.json": { type: "FeatureCollection", features: [] },
  "hunt/atlas.json": { schema: 1, layers: [] },
};
const json = Object.fromEntries(Object.entries(publicFiles).map(([k, v]) => [k, JSON.stringify(v)]));
const files = Object.fromEntries(
  Object.entries(json).map(([k, v]) => [k, { bytes: Buffer.byteLength(v), sha256: sha(v) }]),
);
const edition = sha(JSON.stringify(files));
const checks = { first: { checkedAt: now / 1000, approved: true, pending: false } };
const good = JSON.stringify({ edition, changes: { [input.id]: { limits: ["Reviewed text"] } }, local: {} });
const note = { edition, revision: 2, checks, release: sha(good) };
const failure = () => {
  throw new Error("Storage write failed");
};
const api = "outdoors.php";
let payloads: Record<string, string>;
let requests: string[];
beforeEach(async () => {
  vi.stubGlobal("navigator", {});
  await write(["guide"], (tx) => tx.objectStore("guide").clear());
  payloads = {
    ...json,
    "catalog.json": JSON.stringify({ schema: 2, edition, files }),
    [api]: JSON.stringify(note),
    [api + "?release=" + sha(good)]: good,
  };
  requests = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(init).toMatchObject({
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
    const key = url.includes("/data/") ? url.split("/data/")[1] : url.split("/").at(-1)!;
    requests.push(key);
    if (!Object.hasOwn(payloads, key)) throw new TypeError("offline");
    return new Response(payloads[key], { headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => vi.unstubAllGlobals());

it("keeps a legacy copy through a broken upgrade and replaces only the guide on retry", async () => {
  const old = {
    ...data,
    edition: "v1",
    boundaries: [],
    atlas: { schema: 1, layers: [] },
    overview: publicFiles["overview.json"],
  };
  await put("guide", "data", old);
  await put("guide", "bulletin:v1", { ...note, edition: "v1", changes: {}, local: {} });
  await put("downloads", "upgrade-test", { complete: true });
  await put("chunks", "upgrade-test", new Uint8Array([3, 4]));
  const legacy = await cached();
  expect(legacy?.fishing.rules).toEqual([]);
  expect(legacy?.trapping).toBeUndefined();
  expect(legacy?.bulletin?.held).toBe(true);
  expect(legacy?.hunting.rules).toHaveLength(289);
  payloads["hunt/hunting.json"] = "{}";
  const fallback = await refresh(legacy, failure);
  expect(fallback.edition).toBe("v1");
  expect(fallback.bulletin?.checks).toEqual({});
  expect((await read<typeof old>("guide", "data"))?.fishing.rules.length).toBeGreaterThan(0);
  payloads["hunt/hunting.json"] = json["hunt/hunting.json"];
  const upgraded = await refresh(fallback, failure);
  expect(upgraded.edition).toBe(edition);
  expect((await cached())?.hunting.rules[0].methods).toEqual(input.methods);
  expect(requests.some((url) => /fishing|trapping|fmz|waters|access/.test(url))).toBe(false);
  expect(await read("downloads", "upgrade-test")).toEqual({ complete: true });
  expect(await read("chunks", "upgrade-test")).toEqual(new Uint8Array([3, 4]));
});

it("uses exactly the last provider date offline, including a cached reviewed change", async () => {
  const initial = await refresh(undefined, failure);
  expect(initial.edition).toBe(edition);
  expect(corrected(initial).hunting.rules[0].limits).toEqual(["Reviewed text"]);
  payloads = {};
  const offline = await refresh(await cached(), failure);
  expect(offline.bulletin?.checks).toEqual(checks);
  expect(version(offline)).toBe(version(initial));
  expect(corrected(offline).hunting.rules[0].limits).toEqual(["Reviewed text"]);
});

it("rechecks holds even if the correction digest is the same", async () => {
  const initial = await refresh(undefined, failure);
  requests = [];
  payloads[api] = JSON.stringify({
    ...note,
    revision: 3,
    checks: { first: { ...checks.first, pending: true } },
  });
  const held = await refresh(initial, failure);
  expect(held.bulletin?.checks.first.pending).toBe(true);
  expect((await cached())?.bulletin?.checks.first.pending).toBe(true);
  expect(version(held)).not.toBe(version(initial));
  expect(requests).toEqual(["catalog.json", api]);
});

it("fails closed on a damaged correction, preserves the last dates and will not accept a stale revision", async () => {
  const initial = await refresh(undefined, failure);
  const next = good.replace("Reviewed text", "Corrected again");
  payloads[api] = JSON.stringify({ ...note, revision: 3, release: sha(next) });
  payloads[api + "?release=" + sha(next)] = good;
  const held = await refresh(initial, failure);
  expect(version(held)).not.toBe(version(initial));
  expect(held.bulletin?.held).toBe(true);
  expect((await cached())?.bulletin?.checks).toEqual({});
  expect(corrected(held).hunting.rules[0].limits).toEqual(["Reviewed text"]);
  payloads[api] = JSON.stringify(note);
  expect((await refresh(await cached(), failure)).bulletin?.held).toBe(true);
  payloads[api] = JSON.stringify({ ...note, revision: 3, release: sha(next) });
  payloads[api + "?release=" + sha(next)] = next;
  const okay = await refresh(await cached(), failure);
  expect(!!okay.bulletin?.held).toBe(false);
  expect(corrected(okay).hunting.rules[0].limits).toEqual(["Corrected again"]);
});

it("keeps the entire prior edition on a failed annual import and holds its statuses", async () => {
  const initial = await refresh(undefined, failure);
  const next = { ...files, "hunt/hunting.json": { bytes: 10, sha256: sha("other") } };
  payloads["catalog.json"] = JSON.stringify({ schema: 2, edition: sha(JSON.stringify(next)), files: next });
  const held = await refresh(initial, failure);
  expect(held.edition).toEqual(edition);
  expect(held.bulletin?.held).toBe(true);
  expect((await cached())?.edition).toEqual(edition);
  expect((await cached())?.bulletin?.checks).toEqual({});
  expect(corrected(held).hunting.rules[0].limits).toEqual(["Reviewed text"]);
});

it("rejects incomplete first installs and mismatched editions", async () => {
  payloads["hunt/hunting.json"] = "{}";
  await expect(refresh(undefined, failure)).rejects.toThrow("incomplete");
  expect(await cached()).toBeUndefined();
  payloads["catalog.json"] = JSON.stringify(file("catalog"));
  await expect(refresh(undefined, failure)).rejects.toThrow();
  expect(await cached()).toBeUndefined();
});

it("doesn't report a saved guide after an oversized first install, then retries the same data", async () => {
  const put = IDBObjectStore.prototype.put;
  const quota = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    if (key === "data") throw new DOMException("Full", "QuotaExceededError");
    return put.call(this, value, key);
  });
  const failed = vi.fn();
  try {
    const current = await refresh(undefined, failed);
    expect(failed).toHaveBeenCalledOnce();
    expect(await cached()).toBeUndefined();
    await refresh(current, failed, true);
    expect(failed).toHaveBeenCalledTimes(2);
    expect(await cached()).toBeUndefined();
    quota.mockRestore();
    requests = [];
    const saved = await refresh(current, failure, true);
    expect(version(await cached())).toEqual(version(saved));
    expect(requests).toEqual(["catalog.json", api]);
  } finally {
    quota.mockRestore();
  }
});

it("withholds an older approval across tabs on a storage failure and recovers after space is freed", async () => {
  const initial = await refresh(undefined, failure);
  const next = good.replace("Reviewed text", "New limits");
  payloads[api] = JSON.stringify({ ...note, revision: 3, release: sha(next) });
  payloads[api + "?release=" + sha(next)] = next;
  const put = IDBObjectStore.prototype.put;
  const quota = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    if (value?.revision === 3 && !value.held) throw new DOMException("Full", "QuotaExceededError");
    return put.call(this, value, key);
  });
  const failed = vi.fn();
  try {
    const changed = await refresh(initial, failed);
    expect(failed).toHaveBeenCalledOnce();
    expect(corrected(changed).hunting.rules[0].limits).toEqual(["New limits"]);
    const old = await cached();
    expect(old?.bulletin?.held).toBe(true);
    expect(old?.bulletin?.checks).toEqual({});
    expect(corrected(old!).hunting.rules[0].limits).toEqual(["Reviewed text"]);
    const online = payloads;
    payloads = {};
    expect((await refresh(initial, failure)).bulletin?.held).toBe(true);
    quota.mockRestore();
    payloads = online;
    const saved = await refresh(changed, failure, true);
    expect(corrected(saved).hunting.rules[0].limits).toEqual(["New limits"]);
    expect((await cached())?.bulletin?.held).toBeFalsy();
  } finally {
    quota.mockRestore();
  }
});
