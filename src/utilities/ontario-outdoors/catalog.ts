import { root, type Bulletin, type Guide } from "./model";
import type { Atlas, Boundary, Collection } from "./geo";
import { databaseForFieldGuide, checkedJSON, openPublic, put, read, sha256 } from "./storage";

export interface Catalogue extends Guide {
  edition: string;
  overview: Collection;
  overviewHash?: string;
  atlas: Atlas;
  boundaries: Boundary[];
}
interface Index {
  schema: 2;
  edition: string;
  files: Record<string, { bytes: number; sha256: string }>;
}
interface Notice extends Pick<Bulletin, "checks" | "edition" | "revision"> {
  release: string;
}
type Release = Pick<Bulletin, "changes" | "local" | "edition">;
type Verified = Bulletin & { release: string };
const base = root + "data/",
  api = "/api/v1/outdoors.php";
const digest = /^[a-f0-9]{64}$/;

export type MapActivity = "hunting" | "fishing";
const storageKey = (activity: MapActivity) => (activity === "fishing" ? "fish-data" : "data");
export const noHunting: Guide["hunting"] = {
  schema: 1,
  from: "",
  through: "",
  federalFrom: "",
  federalThrough: "",
  rules: [],
  notes: {},
  units: [],
  districts: {},
};

// Preserve the shared rulebook shape without downloading the other activity.
export const inactive: Pick<Guide, "fishing" | "locations" | "access"> = {
  fishing: {
    schema: 1,
    from: "",
    through: "",
    rules: [],
    notes: {},
    sha256: "",
    source: "",
    credit: "",
    sheets: {},
  },
  locations: { schema: 1, edition: "", waters: [], sanctuaries: {} },
  access: { via: "", sites: [] },
};

// Offline can show the other activity's readiness without opening its large snapshot.
export async function isInstalled(activity: MapActivity) {
  const db = await databaseForFieldGuide();
  const request = db.transaction("guide").objectStore("guide").getKey(storageKey(activity));
  return new Promise<boolean>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result !== undefined);
    request.onerror = () => reject(request.error);
  });
}

export async function cached(activity: MapActivity = "hunting"): Promise<Catalogue | undefined> {
  const stored = await read<Catalogue>("guide", storageKey(activity)).catch(() => undefined);
  if (!stored) return;
  if (activity === "fishing" && !stored.fishing?.rules[0]?.year) return;
  stored.bulletin = (await read<Verified>("guide", "bulletin:" + stored.edition).catch(() => null)) ?? null;
  // Older installations may be offline the first time the new shell runs.
  // Keep the original entry until a full v2 download succeeds. Present its
  // hunting dates as reference only and leave map archives untouched.
  if (activity === "hunting" && !stored.hunting.rules[0]?.methods) {
    return {
      ...stored,
      ...inactive,
      trapping: undefined,
      atlas: { ...stored.atlas, layers: stored.atlas.layers.filter((l) => l.kind !== "fmz") },
      boundaries: stored.boundaries.filter((b) => b.properties.kind !== "fmz"),
      sources: stored.sources.filter(
        (s) =>
          !["map:fmz", "map:access", "fishing", "trapping"].includes(s.scope) && !s.scope.startsWith("fmz:"),
      ),
      bulletin: stored.bulletin && { ...stored.bulletin, held: true, checks: {} },
    };
  }
  return stored;
}

async function install(index: Index, activity: MapActivity, shared?: Catalogue): Promise<Catalogue> {
  if (
    !index.files ||
    (await sha256(new TextEncoder().encode(JSON.stringify(index.files)).buffer)) !== index.edition
  )
    throw new Error("The guide index changed during download.");
  async function file<T>(name: string) {
    const ref = index.files[name];
    if (!ref || !digest.test(ref.sha256) || !Number.isSafeInteger(ref.bytes) || ref.bytes <= 0)
      throw new Error("Invalid guide file.");
    return checkedJSON<T>(await openPublic(base + name, 90000), ref.sha256, ref.bytes);
  }
  const fishing = activity === "fishing";
  const folder = fishing ? "fish/" : "hunt/";
  const [hunting, authorities, sources, overview, atlas, fish, locations, access] = await Promise.all([
    fishing ? noHunting : file<Guide["hunting"]>("hunt/hunting.json"),
    file<Guide["authorities"]>(folder + "authorities.json"),
    file<Guide["sources"]>(folder + "sources.json"),
    shared?.overviewHash && shared.overviewHash === index.files["overview.json"]?.sha256
      ? shared.overview
      : file<Collection>("overview.json"),
    file<Atlas>(folder + "atlas.json"),
    fishing ? file<Guide["fishing"]>("fish/fishing.json") : inactive.fishing,
    fishing ? file<Guide["locations"]>("fish/waters.json") : inactive.locations,
    fishing ? file<Guide["access"]>("access.json") : inactive.access,
  ]);
  if (
    fishing &&
    (fish.schema !== 1 ||
      !fish.rules.length ||
      !fish.rules.every((r) => r.year && r.kind !== "other") ||
      locations.schema !== 1 ||
      locations.edition !== fish.sha256 ||
      !access.sites.length ||
      !atlas.layers.some((l) => l.kind === "fmz" && l.features === 20))
  )
    throw new Error("The fishing rules, water index and map editions differ.");
  if (hunting.schema !== 1 || atlas.schema !== 1 || !hunting.rules.every((r) => Array.isArray(r.methods)))
    throw new Error("The hunting guide and map editions differ.");
  const boundaries: Boundary[] = [];
  for (const l of atlas.layers) {
    if (!/^boundaries\/[a-z-]+\.geojson$/.test(l.file)) throw new Error("Invalid map layer.");
    if (index.files[l.file]?.sha256 !== l.sha256)
      throw new Error("A boundary file does not match this edition.");
    // Reuse only layers whose checked digest matches the new index. Each
    // stored snapshot remains self-contained if the other mode is removed.
    const reuse = shared?.atlas.layers.some((entry) => entry.file === l.file && entry.sha256 === l.sha256);
    const geo = reuse
      ? { features: shared!.boundaries.filter((b) => b.properties.kind === l.kind) }
      : await file<Collection<Boundary>>(l.file);
    if (geo.features.length !== l.features || !geo.features.every((f) => f.properties.kind === l.kind)) {
      throw new Error("A boundary layer is incomplete.");
    }
    boundaries.push(...geo.features);
  }
  return {
    edition: index.edition,
    fishing: fish,
    locations,
    access,
    overviewHash: index.files["overview.json"].sha256,
    hunting,
    authorities,
    sources,
    overview,
    atlas,
    boundaries,
    bulletin: null,
  };
}

export function corrected(data: Catalogue): Guide {
  const release = data.bulletin;
  if (!release || release.edition !== data.edition) return { ...data, bulletin: null };
  function apply<T extends NonNullable<Guide["trapping"]>>(guide: T) {
    return {
      ...guide,
      rules: guide.rules.map((r) => {
        const correction = release?.changes[r.id];
        if (!correction) return r;
        const updated = { ...r, ...correction };
        if (
          updated.yearRound &&
          (updated.mode !== "open" ||
            updated.windows.length !== 1 ||
            updated.windows[0][0] !== guide.from ||
            updated.windows[0][1] !== guide.through)
        )
          delete updated.yearRound;
        return updated;
      }),
    };
  }
  return {
    ...data,
    fishing: apply(data.fishing),
    hunting: apply(data.hunting),
    trapping: data.trapping && apply(data.trapping),
    authorities: data.authorities.map((a) =>
      release.local[a.id] ? { ...a, rules: release.local[a.id] } : a,
    ),
  };
}

export const version = (data?: Catalogue) =>
  data?.edition + "-" + data?.bulletin?.revision + "-" + !!data?.bulletin?.held;

// A failed update cannot erase the last reviewed dates. Retain the last good
// text and the revision high-water mark, but withhold all positive freshness.
async function hold(
  data: Catalogue,
  storageError: () => void,
  prior = data.bulletin,
  revision?: number,
): Promise<Catalogue> {
  const bulletin = prior
    ? { ...prior, held: true, checks: {}, revision: Math.max(prior.revision, revision ?? 0) }
    : null;
  await put("guide", "bulletin:" + data.edition, bulletin).catch(storageError);
  return { ...data, bulletin };
}
function validChecks(checks: Notice["checks"]) {
  return (
    !!checks &&
    typeof checks === "object" &&
    !Array.isArray(checks) &&
    Object.values(checks).every(
      (c) =>
        !!c &&
        (c.checkedAt === null || Number.isSafeInteger(c.checkedAt)) &&
        typeof c.approved === "boolean" &&
        typeof c.pending === "boolean",
    )
  );
}

async function loadNotice(
  data: Catalogue,
  storageError: () => void,
  activity: MapActivity,
): Promise<Catalogue> {
  const url = activity === "fishing" ? api + "?activity=fishing" : api;
  const key = "bulletin:" + data.edition;
  const saved = await read<Verified>("guide", key).catch(() => undefined);
  // Another tab can have learned about a change while this tab was asleep.
  if (
    saved &&
    (!data.bulletin ||
      saved.revision > data.bulletin.revision ||
      (saved.revision === data.bulletin.revision && saved.held))
  )
    data = { ...data, bulletin: saved };
  let note: Notice;
  try {
    const response = await openPublic(url);
    if (!response.headers.get("content-type")?.includes("application/json")) return data;
    const value = await response.json();
    if (!response.ok) return value?.error?.code === "edition_pending" ? hold(data, storageError) : data;
    note = value;
  } catch {
    return data;
  }
  const prior = data.bulletin;
  const pause = () =>
    hold(
      data,
      storageError,
      prior,
      note?.edition === data.edition && Number.isSafeInteger(note.revision) ? note.revision : undefined,
    );
  if (
    note?.edition !== data.edition ||
    !digest.test(note.release) ||
    !Number.isSafeInteger(note.revision) ||
    !validChecks(note.checks) ||
    note.revision < (prior?.revision ?? 0)
  )
    return pause();
  let reviewed: Release;
  try {
    if (saved?.release === note.release) reviewed = saved;
    else
      reviewed = await checkedJSON<Release>(
        await openPublic(url + (activity === "fishing" ? "&" : "?") + "release=" + note.release),
        note.release,
      );
    if (!reviewed.changes || !reviewed.local || reviewed.edition !== note.edition) return pause();
  } catch {
    // Once a new version is known, a cached positive label on an old version is unsafe.
    return pause();
  }
  const bulletin: Verified = { ...note, changes: reviewed.changes, local: reviewed.local };
  await put("guide", key, bulletin).catch(storageError);
  return { ...data, bulletin };
}

export async function refresh(
  previous: Catalogue | undefined,
  storageError: () => void,
  retryStorage = false,
  activity: MapActivity = "hunting",
  shared?: Catalogue,
) {
  const work = async () => {
    let current = previous;
    let failed = false;
    const failedWrite = () => {
      if (!failed) storageError();
      failed = true;
    };
    let index: Index | undefined;
    try {
      const r = await openPublic(base + (activity === "fishing" ? "fish/" : "") + "catalog.json");
      if (r.ok) index = await r.json();
    } catch {
      /* Lost coverage. Keep the provider's timestamp. */
    }
    if (index && index.schema === 2 && digest.test(index.edition) && current?.edition !== index.edition) {
      try {
        // Replace the cached snapshot only after every file and geometry passed verification.
        current = await install(index, activity, shared);
      } catch (e) {
        if (!current) throw e;
        current = await hold(current, failedWrite);
        if (!retryStorage) return current;
      }
    }
    if (!current) throw new Error("Connect to download the guide on this device for the first time.");
    // A successful source check doesn't prove that the large edition fitted.
    // Retry the entire snapshot after a failed IndexedDB transaction, even when
    // the server still publishes the same edition.
    if (retryStorage || current.edition !== previous?.edition)
      await put("guide", storageKey(activity), { ...current, bulletin: null }).catch(failedWrite);
    const next =
      index && index.edition !== current.edition ? current : await loadNotice(current, failedWrite, activity);
    if (retryStorage && next.bulletin && next.bulletin === current.bulletin)
      await put("guide", "bulletin:" + current.edition, next.bulletin).catch(failedWrite);
    if (failed) {
      // Replacing the older bulletin with a smaller hold can still fit when
      // there isn't room for a new correction or the next annual edition.
      const old = await cached(activity);
      if (old?.bulletin && version(old) !== version(next))
        await hold(
          old,
          failedWrite,
          old.bulletin,
          old.edition === next.edition ? next.bulletin?.revision : undefined,
        );
    }
    return next;
  };
  return navigator.locks
    ? navigator.locks.request(
        activity === "fishing" ? "ontario-outdoors:fish" : "ontario-outdoors:guide",
        work,
      )
    : work();
}
