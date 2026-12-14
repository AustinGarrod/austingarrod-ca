# Ontario Outdoors

The [utility](../src/pages/utilities/ontario-outdoors.astro) is available at [Ontario Outdoors](https://austingarrod.ca/utilities/ontario-outdoors/). Anyone can browse. **Guide** opens first without starting the map. Choose **Fishing**, **Hunting** or **Trapping**. Search for a place, named water, species, zone or hunting season. Open **More species** below the first five entries to browse the rest. Choose a species and date without a place to compare Ontario zones. For fish listed only on named waters, choose the exact water or river section. Under **Hunting**, use **Season type** to separate overlapping dates or compare controlled hunts. **Matching dates** narrows the list. Use **Today** to resume automatic local dates.

**Map** opens a separate full-height view. Set the filters there or keep the guide selection, pick a point and choose **View rules**. A map pin never sends coordinates to a search service. **Saved** contains account favourites. **Offline** opens the searchable area downloads first, with roads, trails, regional contours and Algonquin under **Reference layers**. Names in the area search come from reference points. Check adjacent areas where a lake or park crosses a tile edge.

A season is only one part of eligibility. Check the licence, tag, area, dates, aggregate and size limits, sanctuary boundaries, access restrictions and current notices. A point represents a search result. It cannot establish which side of a legal boundary a person occupies. The overview and the removable reference layers are planning aids. Ask the named authority when information is missing.

## Run and verify

Use the normal site dependencies in [README](../README.md). The data tools use Python 3.11+, the monitor uses PHP 8.4 with PDO SQLite, cURL, mbstring and zlib, and browser verification uses Playwright Chromium. The account service still uses MySQL. The checked-in data and pinned browser libraries support a build without contacting a map provider.

~~~powershell
$env:OUTDOORS_WORKBOOK = 'C:\data\fishingregs.xls'
npm run build
npm run test:outdoors
php tests/accounts/validators.test.php
npm run test:outdoors:browser
npm run outdoors:register
npm run outdoors:preview
npm run test:outdoors:preview
~~~

The workbook variable enables the import comparison against the original download. The browser tests route local build files in memory and use temporary PHP/SQLite fixtures. They cover desktop and mobile browsing, map rendering, a cold offline reload, downloads, removal, simulated account sessions and the review workflow. Use the [account verification steps](../server/accounts/README.md) separately for real account and MySQL tests.

`output/ontario-outdoors/` receives a portable HTML guide, a searchable HTML research register and CSV. The portable file contains the public baseline and planning layers. It does not connect to accounts, request map tiles or confer a verified status. External links still require a connection. The register describes the source files in the checkout. Review live corrections in the admin as well.

## What is saved

- `packages/accounts/library.ts` is the shared account library used by Radius Map and this utility. The two have separate namespaces and validators. Ontario Outdoors saves favourite zone, water and species identifiers plus filter preferences, including the activity, species, hunting season type and visible map layers. Older version 1 saves without a season type open with all seasons selected. A sync conflict treats activity, species and season type as a single choice. It never saves the device position, map pins, entered coordinates, search history or offline archives to the account. An account previously opened on this device can queue changes offline. Resolve opposing edits before retrying sync.
- The service worker is scoped to this utility. It caches the public shell and same-origin assets. The browser stores the verified guide, source state and downloaded layers in a separate IndexedDB database. The worker excludes private and account traffic. Clearing site storage removes local copies and unsynced changes.
- Open **Offline** while connected. Wait for **On device**, save the layers needed for the area, then test in airplane mode. The app checks the active service worker against the page version and checks for missing files. On an interrupted update, the previous verified shell stays available. Reconnect and select **Check for updates** to retry. The installer can reuse a cached file only when its SHA-256 matches the new build. If the device refuses a write, free space and retry. The app rechecks the complete snapshot before claiming the guide is saved.
- `Check current rules` replaces season labels when a required source has no approval, is pending review, is outside its edition, or reaches 48 hours since its last successful check. Reopening the app does not refresh that timestamp. Dates and the last reviewed text remain readable. `Check local rules` and the authority contact remain visible for incomplete local records. No general date can override a site closure.

## Maintain the guide

All public baselines are in `public/utilities/ontario-outdoors/data/`. `catalog.json` binds the edition to the exact bytes of the input files and each boundary layer. Keep original worksheets, source snapshots and operator records outside the document root. Treat downloads as data. Never run embedded content.

~~~powershell
python -B -X utf8 scripts/ontario-outdoors/import_fishing.py $env:OUTDOORS_WORKBOOK --year 2026
python -B -X utf8 scripts/ontario-outdoors/parks.py
npm run outdoors:catalog
npm run outdoors:register
~~~

1. Check the effective period, column headings, sheet structure and source checksum. The supplied `.xls` is an Open XML workbook. The importer reads ZIP/XML, validates sheet relationships and keeps water and exception identifiers separate from display names. Never roll a year forward by relabelling the previous one.
2. Reconcile all 20 [fishing guide chapters](https://www.ontario.ca/document/ontario-fishing-regulations-summary), the [variation orders](https://www.ontario.ca/page/ontario-fishery-regulations-variation-orders), [notices](https://www.ontario.ca/page/fishing-notices-and-updates) and applicable federal rules. `fishing_2026.py` records edition-specific changes, omitted closures and conflicts. This edition holds two Carol Lake locations, the Zone 18 muskellunge size discrepancy, and Zone 19 Atlantic salmon and brook trout questions. Document the authoritative resolution for each held row in its order review. Keep locations without a reliable match unlinked.
3. Rebuild the hunting rows and date windows from the applicable [provincial summary](https://www.ontario.ca/document/ontario-hunting-regulations-summary), [unit descriptions](https://www.ontario.ca/laws/regulation/980663), current notices and the [federal migratory bird summary](https://www.canada.ca/en/environment-climate-change/services/migratory-game-bird-hunting/regulations-provincial-territorial-summaries/ontario.html). The federal and provincial editions start on different dates. Keep split districts, partial units, controlled hunts, exceptions and licence classes explicit. Use the actual column or table heading for each `seasonType` in [seasons.ts](../src/utilities/ontario-outdoors/seasons.ts). Store the `controlled` flag and `huntCode` independently of the period category. Keep overlapping periods as separate rows even if they share a unit and species. Recheck [deer](https://www.ontario.ca/document/ontario-hunting-regulations-summary/white-tailed-deer), [moose](https://www.ontario.ca/document/ontario-hunting-regulations-summary/moose), and the small-game and falconry tables and notes.
4. Reconcile [Ontario’s trapping summary](https://www.ontario.ca/page/ontario-trapping-regulations-summary), [open seasons](https://www.ontario.ca/laws/regulation/980670), [the trapping regulation](https://www.ontario.ca/laws/regulation/980667) and [licence guidance](https://www.ontario.ca/page/trapping-ontario). The trapping edition uses its own dates, species identifiers, licence and quota conditions and reporting rules. Check the special geographic township exclusions and bear periods. A shared WMU never carries a hunting status into trapping. The review scopes for the open seasons and area regulations cover both catalogues.
5. Check updated [park legislation](https://www.ontario.ca/laws/statute/06p12), [park schedules](https://www.ontario.ca/laws/regulation/980665), [park rules](https://www.ontario.ca/laws/regulation/070347), [wilderness areas](https://www.ontario.ca/laws/regulation/070346), [conservation reserves](https://www.ontario.ca/laws/regulation/070315) and [conservation authority land rules](https://www.ontario.ca/laws/regulation/210688). Review park-specific management rules, posted closures, federal sites, each lower or single tier and any upper tier separately. `parks.py` and `park_access.py` encode schedule matches. Inspect their diffs after regeneration.
6. Keep stable IDs in `authorities.json` and `sources.json`. Record the authority contact, research date, scope, a direct HTTPS source and the applicable place or section for each summary. The register distinguishes local summaries, park schedules, general law, possible sources and contact-only leads. Screen all 444 municipalities and the other jurisdictions in the register for all three activities. Legacy local records marked `both` apply to fishing and hunting. Add separate `trapping` records with a verified source, and re-check those records after running any park or municipal importer. A draft, directory page or lack of results cannot establish permission. Keep `complete` false until all relevant local records have been verified.

   A `screened` activity records a search, including searches that found only a directory or an unavailable bylaw. It never authorizes an activity. Check scanned pages against the original. Put limits for municipal parks, forest tracts and partial preserve overlaps in a named site note. A municipality-wide search cannot establish that the user is inside that site. Check trapping permit applications separately from hunting applications.

   Check [national parks](https://laws-lois.justice.gc.ca/eng/regulations/SOR-81-401/FullText.html), [Rouge National Urban Park](https://parks.canada.ca/pn-np/on/rouge/securite-safety/-/media/634510ebfa4f401081e43f53ee787a7a.ashx) and [national wildlife areas](https://laws-lois.justice.gc.ca/eng/regulations/C.R.C.%2C_c._1609/FullText.html) independently. Verify Schedule I.1, Part IV and any visitor closures for a wildlife area. Keep a national park closure off marine conservation areas and check separate rights and authorizations.
7. Integrate any approved live corrections into the next baseline, run the data checks, inspect the catalogue diff and back up the old monitor and its matching site files. Every changed edition starts a new review. A guide and a monitor from different editions will pause labels.

## Daily checks and admin decisions

The private checker is separate from Astro and the account database. Keep `server/ontario-outdoors/{sources,monitor}.php` and the database outside `public_html`. Use the same private directory for PHP CLI and the web account handler. The default is `ontario-outdoors` next to the private account configuration. `OUTDOORS_HOME` can specify an existing absolute owner-only directory. Use the HostPapa PHP 8.4 CLI with SQLite, secure TLS and access to the enrolled HTTPS sources. Check available disk, private backups, resource limits and the ability to run a scheduled command first.

~~~sh
# Run from the checkout for a private rehearsal. Use absolute paths under
# the hosting account when provisioning the release.
export OUTDOORS_HOME="$HOME/private/ontario-outdoors"
umask 077
mkdir -p "$OUTDOORS_HOME"
php server/ontario-outdoors/sources.php init public
php server/ontario-outdoors/sources.php check public 60 165
php server/ontario-outdoors/sources.php status public > "$OUTDOORS_HOME/status.json"
~~~

- On this HostPapa account, use `/opt/alt/php84/usr/bin/php` and the deployed `public_html` path. Set `OUTDOORS_HOME` to the private directory. The default CLI can differ from the PHP handler for web requests. Schedule `check` in cPanel every 30 minutes, with a private log and `umask 077`. Never schedule `init`. The CLI lock prevents overlap. Each run can attempt 60 URLs within a 165-second soft deadline. The checker targets a 23-hour interval, starting earlier if many checks would come due together. It plans for 48 successful checks per batch and retries failures after six hours. Inspect `attemptedToday`, `overdue`, `unready` and `contactsToCheck` for missed checks and directory issues.
- The monitor pins public HTTPS destinations, bounds transfers and compares normalized visible text, links and binary digests. A shared document is fetched once for multiple scopes. A moved host, challenge page, missed run or unavailable file needs investigation. A failed request never advances a source timestamp. A changed document pauses affected labels even if the next check sees the former version again. For Ontario e-Laws, verify the current consolidation and its identifier. The federal adapter reads the [Department of Justice legislative XML](https://github.com/justicecanada/laws-lois-xml). A daily display date on Ontario Parks alerts, generated accordion identifiers and masked email tokens are excluded from comparison. Advisory dates, document links and legal effective dates are retained.
- Open `/account/admin/` with an existing allowlisted utility administrator. **Needs attention** highlights changes to reviewed sources, missing verification for published rules, and unresolved entries. **Changed directory leads** shows updates to other incomplete listings. Check **Failed or overdue** for retrieval problems. Compare the previous approved version, intervening observation and latest copy against the authority's current publication. Binary PDFs and spreadsheets are fetched in authenticated parts and verified before saving. Open untrusted documents in a protected viewer. Confirm that the captured evidence actually contains the relevant material.
- Verify every affected row, stage any date, limit, requirement or local changes, enter a review note and approve that exact comparison. Approval is scoped. It cannot create a new jurisdiction, remap a boundary or silently resolve a disputed row. If the place, scope or rule is missing from the editor, correct the baseline and start a new edition. For disputed variation orders you can approve unaffected material while keeping named entries paused. Resolving a held entry requires separate verification and a recorded change.
- Stale comparisons require a reload. Rolling back the most recent eligible decision restores the previous published text and pauses the source again. The audit trail and evidence stay private. `/api/v1/outdoors.php` serves only public check state and the digest-addressed correction set for the current edition.
- Before an edition change, stop checks and review writes briefly. Save a consistent backup of `review.sqlite` with SQLite's backup facility and keep the matching code and public data. Rehearse restore separately. Initializing the same edition is safe. Initializing a different edition resets the live queue and published corrections. To recover, restore the matching site, configuration and private database together, confirm the edition, recheck status and resume checks.

## Boundaries and reference layers

The map uses simplified official polygons for the main layers. The two supplemental site overlays are for planning. The municipal park layer includes only features in the provincial inventory. Inspect the provenance, tolerances, unmatched names and licence notices in `atlas.json`. Coverage includes all 20 FMZs and 151 WMU codes. Some small islands and shorelines are omitted. Point uncertainty, multiple hits and unmapped locations must stay explicit. Conservation authority property polygons cannot substitute for full jurisdiction boundaries.

~~~sh
# Refresh all ten provincial layers using Shapely 2.1 and the actual retrieval date.
python -B scripts/ontario-outdoors/geohub.py output/ontario-outdoors/geohub --download --date 2026-12-14

# Alternatively, import a complete replacement from a local export.
python -B scripts/ontario-outdoors/boundaries.py fmz=/data/fmz.zip wmu=/data/wmu.zip
npm run outdoors:catalog
npm run test:outdoors
~~~

Check [GeoHub fishing zones](https://data.ontario.ca/en/dataset/fisheries-management-zone), [wildlife units](https://data.ontario.ca/dataset/wildlife-management-units) and [municipal boundaries](https://data.ontario.ca/dataset/municipal-boundaries) against the current legal descriptions. Use GeoJSON in longitude/latitude order or polygon SHP with DBF and projection metadata. Install `pyproj` for projected files. Use `--field KIND=FIELD`, `--member KIND=SHPNAME` and `--crosswalk file.json` when necessary. The crosswalk maps `kind:normalized-name` to a registered authority ID. Review unmatched properties, split units, islands, shared waters, GPS uncertainty and border points before attesting the edition.

| Layer | Source and regeneration |
| --- | --- |
| Planning polygons | `reference_maps.py` records the pinned extracts from [Fish Season Finder](https://github.com/kaso1978/fish-season-finder/tree/65e9767f7f2dcdbeaa00d47e4b43e8b9a09c52ad), [OpenWoodsMap](https://github.com/OpenWoodsMap/open-woods-map/tree/519f016ef205a2e984d28cb538fc4ef310d1ad82/data/on/overlays) and [MMAH Hub](https://github.com/yangg1224/MMAH-Hub/tree/e6b0668b76f7495fd1fa8477b591a86447998422). Only the supplemental conservation property and federal site layers remain in the published set. Run in a separate staging directory to avoid overwriting the official layers. |
| Overview and water references | `overview.mjs` reads pinned [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) data plus specific [Ontario Hydro Network](https://data.ontario.ca/en/dataset/ontario-hydro-network-waterbody) geometry. [Fishing access points](https://data.ontario.ca/en/dataset/fishing-access-points) are leads to sites. Check current access, fees and closures. |
| Roads | `roads.py` processes the [Ontario Road Network](https://open.canada.ca/data/en/dataset/f61ce160-e432-4f4d-a06c-508b3da384f9) coordinates from [Ontario Road Connectivity](https://github.com/asage101/Ontario-Road-Connectivity/tree/f8cce898126cac545b54b55b0e49e0bf9475c271). Ferry and virtual links may appear. |
| Trails | `trails.py` processes [Ontario Trail Network](https://data.ontario.ca/en/dataset/ontario-trail-network) names and geometry from this [GeoJSON extract](https://github.com/acnice1/OntarioTrails/blob/ad0cfa452322058a8286978afcef022f920a9012/data/OTN.geojson). A trail line does not establish public access. |
| Algonquin detail | `algonquin.mjs` extracts public geographic data from the [pinned map export](https://github.com/stefanfal08-hue/Algonquin-Map/tree/8f66567d2e93bf6b1b7f0044d0245ccd3fe02b48). Keep the separate GeoJSON and [OpenStreetMap credit and ODbL](https://www.openstreetmap.org/copyright) available for redistribution. |
| Map renderer | `npm run outdoors:vendor` checks the locally hosted MapLibre CSP build, worker, CSS, PMTiles browser code and licences. Use the pinned source and build instructions in `vendor.mjs` for upgrades. |

Contains information licensed under the [Open Government Licence – Ontario](https://www.ontario.ca/page/open-government-licence-ontario). Preserve the individual source terms, attributions and notices with every export.

## Detailed offline maps

The included regional relief layer is separate from close-zoom terrain. `relief.py` converts six [pinned heightmaps](https://github.com/jaanga/terrain-srtm30-plus-data-10degree/tree/46eaad165957807c27702b0fe3bd27fbe1a8f89a/images) into 100 m interval contours using only [NASA / USGS SRTM30 land heights](https://github.com/jaanga/terrain-srtm30-plus/blob/654a0d5fb615bbff0f905831bb6cc5c4e1a490e1/srtm-license-copyright/README.V9.0.txt). The source grid has 30 arc seconds between samples. It omits lake interiors, areas near mapped shores and short lines. Use `python -B scripts/ontario-outdoors/relief.py /data/heights` with the filenames listed in `PINS`. At close zoom the coarse layer disappears.

The full basemap workflow runs **on the build workstation**. Regional files live outside Git, `public` and the normal deployment. The site never pulls maps from external tile servers on behalf of users.

1. Run `npm run outdoors:regions`. This enumerates every zoom-9 cell touched by the management areas and mapped water points. Check `output/ontario-outdoors/regions.json`, `regions-base.geojson` and `regions-terrain.geojson`. The terrain mask has a one-cell collar for shared edges. Recreate these after any boundary change.
2. Use a dated [Protomaps v4 basemap build](https://maps.protomaps.com/builds/) and the [Mapterhorn planet archive](https://mapterhorn.com/data-access/). Check redistribution terms and preserve [all terrain credits](https://mapterhorn.com/attribution/). Consult the [PMTiles CLI](https://docs.protomaps.com/pmtiles/cli) and [basemap download instructions](https://docs.protomaps.com/basemaps/downloads). Obtain one extract per source, not one network request per tile. Preview the size before transferring data. Replace the environment variables with the original source URL and actual edition dates.

~~~sh
work=output/ontario-outdoors
pmtiles extract "$BASE_URL" "$work/base.pmtiles" --region="$work/regions-base.geojson" --maxzoom=14 --dry-run
pmtiles extract https://download.mapterhorn.com/planet.pmtiles "$work/terrain.pmtiles" --region="$work/regions-terrain.geojson" --maxzoom=12 --dry-run
# After checking the estimates and available disk, repeat without --dry-run.
npm run outdoors:regions -- --base "$work/base.pmtiles" --date "$BASE_DATE" --native --elevation "$work/terrain.pmtiles" --terrain-date "$TERRAIN_DATE"
npm run outdoors:maps -- "$work/regions.json"
~~~

3. Python's native cropper reads PMTiles v3. Terrain generation uses Pillow with WebP, NumPy and contourpy. Terrarium heights become metre contours at zooms 9–12 with 100, 50, 20 and 10 m intervals. Alternatively, use `--schema openmaptiles` for a compatible basemap or `--contours FILE --terrain-date DATE --terrain-credit TEXT --terrain-license URL` for reviewed vector contours. A single `--region ID` is useful for testing but cannot satisfy coverage checks.
4. Inspect `uploads/maps.json` and the content-addressed files under `uploads/ontario-map-files/`. Review roads, mapped trails, waterways, shorelines, labels, terrain, all sources and zooms on the actual devices. The client requests same-origin byte ranges, validates individual chunks and keeps partial files resumable. Test pause, restart, offline launch, switching and removing layers and deleting a stored area. Keep previously advertised archives available while clients may be resuming downloads.

## Release on HostPapa

For the next guide edition, use a staging copy with status `Preview`, an empty map index and no previous launch record. This allows a local build before the release checks. Keep the current public edition available until its replacement is ready. Preview routes omit the sitemap entry and use noindex. Never put operator evidence, quota snapshots, raw sources, SQLite files or backups in the repository or webroot.

- Prepare a private JSON record with `domain` set to `austingarrod.ca`, `scope` set to `account`, a zoned `checkedAt` less than seven days old and `availableInodes`. Include `observed.inodesUsed` and `observed.inodeLimit` when provided by cPanel. Verify use with [HostPapa's usage policy](https://www.hostpapa.com/terms/usage-policy/) and [service terms](https://www.hostpapa.com/terms/). For counters without numeric limits, document a conservative operating budget, the traffic assumptions and the date of the plan review. These estimates are not provider guarantees.
- Set `mapsAllowed` to true only after reviewing the current plan and confirming that the files are permitted components of the website. Record the remaining service budget in `storageBudgetBytes`, `transferBudgetBytes` per month, `fileLimitBytes`, `reservedBytes` for database growth, backups and staging, `fullAreaDownloadsPerMonth` and `retryPercent`. The estimate uses the uncompressed utility plus the largest area with terrain for each download. Allow headroom for existing traffic and shared hosting resources.
- Record the exact `catalog.json` edition in `jurisdictionsReviewedForEdition` after checking the register. Record `unmatchedReviewedForEdition` after investigating any unlinked polygons. Set `coverageReviewedForMaps` to the lower-case SHA-256 of the staged `uploads/maps.json` only after inspecting the coverage and attribution. Keep evidence in the private review record.
- Build the current preview first. Capture a fresh monitor `status` for the same edition after a complete check of the enrolled sources. Every enrolled source needs an attempt in the previous day. Every source used by a published rule requires fresh evidence and approval. Incomplete contacts can remain flagged. Recheck the lists after a guide rollover.

~~~sh
npm run outdoors:readiness -- --capacity-only --evidence "$EVIDENCE" --status "$STATUS"
npm run outdoors:readiness -- --evidence "$EVIDENCE" --status "$STATUS"
# Once authorized, stage the verified ontario-map-files/ directory including
# its .htaccess at the HostPapa web root. Keep the index private for now.
npm run outdoors:readiness -- --evidence "$EVIDENCE" --status "$STATUS" --probe
npm run outdoors:readiness -- --evidence "$EVIDENCE" --status "$STATUS" --probe --publish-index
~~~

The first command estimates capacity before upload. The second reports every outstanding release condition including the range probe. The probe checks first and last chunks for exact HTTP 206 ranges and matching bytes on the host. Only a successful final command updates the **local** public map index and launch record. These commands never deploy or alter account settings. Rebuild and rerun validation, change the catalogue status only when the release is approved, then follow the normal site release procedure and verify the published service worker, headers, mobile offline restart, live sign-in, account isolation and source checks.

## December 2026 release

- The 2026 guide contains 2,778 fishing entries, 289 hunting entries and 43 trapping records across 18 trapping species. The hunting entries include 78 controlled deer hunt codes. Fishing dates end on December 31, 2026. The provincial hunting edition runs through March 31, 2027 and the federal migratory bird summary through July 31, 2027. The trapping edition covers July 1, 2026 through June 30, 2027. A new edition requires a new review. A successful daily check alone cannot extend those dates.
- The register covers 1,181 authorities and sites, including 444 municipalities. All have an incomplete local coverage flag. The flag remains visible alongside verified local material because a single guide, bylaw or notice cannot establish all the conditions for a location. The register distinguishes 202 local summaries, 151 park schedule matches, 497 general law records, 313 leads and 18 contact-only records.
- For the season guide, 303 of the 1,311 registered sources support decisions, boundaries or published local notes. The initial review used the operator label `codex-initial-publication-review`. The season update uses `codex-season-publication-review` with the reviewed edition and exact source hashes, preserving the initial audit and unresolved entries. The other 1,008 are directory leads. Five disputed fishing entries stay paused. The production monitor can record observations but has no automatic approval path.
- The index describes 500 downloadable areas, each with a basemap through zoom 14 and an optional contour layer through zoom 12. The 1,000 PMTiles files total 1,712,758,454 bytes. The largest combined area is 26,377,497 bytes before the shared guide. Keep these outside the normal site distribution so older indexed versions can finish downloads.
- Basemap tiles use the December 12 Protomaps build and terrain uses the September 11 Mapterhorn release. Credit, licensing and individual dates are in the index. A missing trail, name or property boundary does not establish public access.
