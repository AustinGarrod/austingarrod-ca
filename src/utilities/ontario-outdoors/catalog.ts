import { root, type Bulletin, type Guide } from "./model";
import type { Atlas, Boundary, Collection } from "./geo";
import { checkedJSON, openPublic, put, read, sha256 } from "./storage";

export interface Catalogue extends Guide {
  edition: string;
  overview: Collection;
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

// Only the v1 storage and account readers still share these collections.
// No retired activity files are needed to install or refresh the map.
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

export async function cached(): Promise<Catalogue | undefined> {
  const stored = await read<Catalogue>("guide", "data").catch(() => undefined);
  if (!stored) return;
  stored.bulletin = (await read<Verified>("guide", "bulletin:" + stored.edition).catch(() => null)) ?? null;
  // Older installations may be offline the first time the new shell runs.
  // Keep the original entry until a full v2 download succeeds. Present its
  // hunting dates as reference only and leave map archives untouched.
  if (!stored.hunting.rules[0]?.methods) {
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

async function install(index: Index): Promise<Catalogue> {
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
  const [hunting, authorities, sources, overview, atlas] = await Promise.all([
    file<Guide["hunting"]>("hunt/hunting.json"),
    file<Guide["authorities"]>("hunt/authorities.json"),
    file<Guide["sources"]>("hunt/sources.json"),
    file<Collection>("overview.json"),
    file<Atlas>("hunt/atlas.json"),
  ]);
  if (hunting.schema !== 1 || atlas.schema !== 1 || !hunting.rules.every((r) => Array.isArray(r.methods)))
    throw new Error("The hunting guide and map editions differ.");
  const boundaries: Boundary[] = [];
  for (const l of atlas.layers) {
    if (!/^boundaries\/[a-z-]+\.geojson$/.test(l.file)) throw new Error("Invalid map layer.");
    if (index.files[l.file]?.sha256 !== l.sha256)
      throw new Error("A boundary file does not match this edition.");
    const geo = await file<Collection<Boundary>>(l.file);
    if (geo.features.length !== l.features || !geo.features.every((f) => f.properties.kind === l.kind)) {
      throw new Error("A boundary layer is incomplete.");
    }
    boundaries.push(...geo.features);
  }
  return {
    edition: index.edition,
    ...inactive,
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

async function loadNotice(data: Catalogue, storageError: () => void): Promise<Catalogue> {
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
    const response = await openPublic(api);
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
      reviewed = await checkedJSON<Release>(await openPublic(api + "?release=" + note.release), note.release);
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
      const r = await openPublic(base + "catalog.json");
      if (r.ok) index = await r.json();
    } catch {
      /* Lost coverage. Keep the provider's timestamp. */
    }
    if (index && index.schema === 2 && digest.test(index.edition) && current?.edition !== index.edition) {
      try {
        // Replace the cached snapshot only after every file and geometry passed verification.
        current = await install(index);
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
      await put("guide", "data", { ...current, bulletin: null }).catch(failedWrite);
    const next =
      index && index.edition !== current.edition ? current : await loadNotice(current, failedWrite);
    if (retryStorage && next.bulletin && next.bulletin === current.bulletin)
      await put("guide", "bulletin:" + current.edition, next.bulletin).catch(failedWrite);
    if (failed) {
      // Replacing the older bulletin with a smaller hold can still fit when
      // there isn't room for a new correction or the next annual edition.
      const old = await cached();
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
  return navigator.locks ? navigator.locks.request("ontario-outdoors:guide", work) : work();
}
