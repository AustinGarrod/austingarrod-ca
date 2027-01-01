type Asset = { url: string; bytes: number };
type Release = { version: string; download: Asset; portable?: Asset; checksum?: Asset };
type Releases = { windows?: Release; macos?: Release; stale: boolean };

const downloadRoot = "https://github.com/AustinGarrod/diskglint/releases/download/";

// Leave the platform's installation guide in place until a usable package arrives.
function isAsset(asset?: Asset): asset is Asset {
  return typeof asset?.url === "string" && asset.url.startsWith(downloadRoot)
    && Number.isSafeInteger(asset.bytes) && asset.bytes > 0;
}

function displayRelease(platform: "windows" | "macos", release: Release | undefined, stale: boolean) {
  if (!release || !/^\d+\.\d+\.\d+$/.test(release.version) || !isAsset(release.download)) return;
  const section = document.querySelector<HTMLElement>(`[data-platform="${platform}"]`)!;
  for (const kind of ["download", "portable", "checksum"] as const) {
    const link = section.querySelector<HTMLAnchorElement>(`[data-package="${kind}"]`);
    const asset = release[kind];
    if (!link || !isAsset(asset)) continue;
    link.href = asset.url;
    link.dataset.umamiEvent = "file-download";
    link.dataset.umamiEventFile = asset.url.split("/").pop();
    delete link.dataset.umamiEventUrl;
    link.hidden = false;
  }
  const mb = (release.download.bytes / 1_000_000).toFixed(1);
  section.querySelector("[data-version]")!.textContent = `${release.version} · `;
  section.querySelector("[data-size]")!.textContent = ` · ${mb} MB${stale ? " · Last known release" : ""}`;
}

export async function loadDownloads() {
  try {
    const response = await fetch("/utilities/diskglint/api/releases.php", {
      credentials: "omit",
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return;
    const releases: Releases = await response.json();
    displayRelease("windows", releases.windows, releases.stale);
    displayRelease("macos", releases.macos, releases.stale);
  } catch {
    // Offline, timed out or invalid JSON. The static links still work without the API.
  }
}
