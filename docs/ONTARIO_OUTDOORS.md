# Ontario Hunting & Fishing Map

The [map](../src/pages/utilities/ontario-outdoors.astro) at `/utilities/ontario-outdoors/` opens in **Hunting** for a first visit. **Fishing** switches from 151 wildlife management units (WMUs) to 20 fisheries management zones (FMZs). Both modes share the camera, date, residency and any coordinate or GPS pin. The last mode is stored on this device. Search for an area, species or coordinates, tap a boundary or label, or request a location once. A pin checks local layers on the device. Choosing a unit without a pin shows general seasons. On a phone, open or collapse the results sheet to switch between details and more space for the map.

Choose a species, method, residency and date to compare units. **Today** resumes automatic dates. With no species or method selected the map shows neutral units and the directory gives species counts. Select a WMU to see the species grouped by season status. Tap a count to jump to that group or open **Next changes** for a chronological list. Expand a species for individual method dates, a calendar of the underlying periods, limits, conditions, hours and source checks. **Saved** contains account favourites. **Offline** lists downloadable map areas and optional reference layers. Check adjacent areas when a property crosses a tile edge.

A WMU season never grants access to a site. Check licences, tags, controlled hunt codes, local bylaws, protected areas, permissions, legal boundaries and current notices. When a pin matches a known closure, the general calendar is separate from the site warning. The map, unit counts and method details use the same calendar. An open date means a listed season covers the selection. Conditional dates have additional restrictions. A closed date falls outside a period or inside a listed closure. No season means there is no applicable listing for that selection. See the individual method for its next opening, last day or most recent closing date. Never extrapolate a new season past the guide’s coverage.

In **Fishing**, choose open water or ice and a Sport or Conservation licence. Both licence limits appear in the detail view. The chosen licence drives the date labels and map colours. A zero retention limit during an open season means **Catch and release**. Closed seasons prohibit targeting the species. The calendar never predicts safe ice. Access markers identify nearby facilities. They provide no assurance about the right to use them.

Search for a lake, river, town, park or FMZ. A named water applies only its whole-water rules. Confirm a section when its description matches the fishing spot. For example, Lake Scugog has a whole-lake walleye closure. The sanctuary beside the Highway 7A causeways has its own dates and affects all fishing in just that section. Purple markers and nearby results are references for the selected year. A pin by itself never activates a sanctuary. Refer to [FMZ 17](https://www.ontario.ca/document/ontario-fishing-regulations-summary/fisheries-management-zone-17) and the [sanctuary order](https://www.ontario.ca/page/fish-sanctuary-variation-order-including-special-waters-closed-sport-and-commercial-fishing) for the legal boundaries.

## Run and verify

Use the normal site dependencies in [README](../README.md). The data tools use Python 3.11+, the monitor uses PHP 8.4 with PDO SQLite, cURL, mbstring and zlib, and browser verification uses Playwright Chromium. The account service still uses MySQL. The checked-in data and pinned browser libraries support a build without contacting a map provider.

~~~powershell
npm run build
npm run test:outdoors
php tests/accounts/validators.test.php
npm run test:outdoors:browser
npm run test:utility-updates -- --in-process
npm run outdoors:register
npm run outdoors:preview
npm run test:outdoors:preview
~~~

The browser checks use temporary PHP/SQLite fixtures and local build files. A real loopback server exercises service worker updates where available. If Chromium denies loopback access, Playwright routes the same bytes and triggers installation with a versioned script URL. The tests cover touch and desktop selection, map rendering, interrupted updates, cold offline use, account isolation and review. [Production account verification](../server/accounts/README.md) is separate. Set `OUTDOORS_WEBKIT=1` for the portable checks or run `npm run test:outdoors:browser -- canvas` with that variable to test the rendered map in Playwright WebKit. This check samples the map after switching activities and returning from Offline. The optional `OUTDOORS_WORKBOOK` environment variable enables an archived importer comparison. The hunting build has no workbook dependency.

`npm run outdoors:preview` creates `output/ontario-outdoors/Ontario Hunting & Fishing Map.html`. It includes the public baseline and planning layers, runs without requests to accounts or map servers and labels dates as unverified. Official links require a connection. `npm run outdoors:register` writes the searchable HTML and CSV source register. Compare it with any live admin corrections.

## What is saved

- Account documents keep their existing namespace and validation. Each activity shows its own favourites. Fishing restores saved FMZs, species and waters, including older IDs. The client keeps any earlier trapping favourites hidden. Signed-in users can sync species, residency, fishing licence and layer preferences. The selected date, method, search, exact location, pins and downloaded archives stay off the account. Previously connected accounts can queue edits offline. Resolve conflicting edits before syncing again.
- The service worker is scoped to this utility. It caches the public shell and same-origin assets. The browser stores the verified guide, source state and downloaded layers in a separate IndexedDB database. The worker excludes private and account traffic. Clearing site storage removes local copies and unsynced changes.
- Fishing downloads on first use or when you choose **Save fishing rules** in **Offline**. Hunting and fishing keep separate snapshots, correction sets and readiness labels. Both reuse the map downloads. While connected, wait for **On device** beside each guide you need, save the layers needed for the area, then test in airplane mode. The app checks the active service worker against the page version and checks for missing files. On an interrupted update, the previous verified shell stays available. Reconnect and select **Check for updates** to retry. The installer can reuse a cached file only when its SHA-256 matches the new build. If the device refuses a write, free space and retry. The app rechecks the complete snapshot before claiming the guide is saved.
- The published calendar (`schedule`) is separate from source verification (`status`). During first review, in the portable preview or after a check expires, the calendar shows **Open by date**, **Catch and release** for fishing, **Conditional**, **Closed by date** and **No season**. One notice explains the review state. Verification stays pending until every applicable source is approved and has a successful check less than 48 hours old. Reopening the app does not refresh that timestamp.
- A change to a previously reviewed source or a held guide update pauses affected classifications and upcoming events. Earlier calendar text remains available for reference. Ambiguous boundaries, missing data, unclear methods, split federal districts and dates outside an edition have specific labels. Incomplete local records retain the authority contact. A site closure always takes precedence over a general date.

## Maintain the guide

The schema 2 index in `public/utilities/ontario-outdoors/data/catalog.json` hashes the four files under `data/hunt/`, the overview and all active boundary layers. Regenerate those outputs from the checked-in baselines. Keep raw captures and the private review database out of the repository. The original multi-activity inputs remain available for migration and historical tests. The hunting catalogue stays independent of the [fishing catalogue](../public/utilities/ontario-outdoors/data/fish/catalog.json). The latter hashes the fishing tables, water index, fishing authorities, sources, atlas, FMZ boundaries, access sites and shared reference layers.

~~~powershell
npm run outdoors:catalog
npm run outdoors:register
~~~

1. Reconcile the [open seasons](https://www.ontario.ca/laws/regulation/980670), [hunting regulation](https://www.ontario.ca/laws/regulation/980665), [notices](https://www.ontario.ca/page/hunting-notices-and-updates), [Sunday gun list](https://www.ontario.ca/page/sunday-gun-hunting) and [federal methods](https://laws-lois.justice.gc.ca/eng/regulations/SOR-2022-105/section-37.html) with [the edition compiler](../scripts/ontario-outdoors/hunting.mjs). Review all method assignments and explicit unit exclusions for each residency. A missing row cannot establish a closure. WMU 51 has no assigned federal district. Split districts need an unambiguous point.
2. Maintain the provincial and federal coverage dates independently. Update the edition assertions, summer licensing interval, geographic conditions, fixed notes, method names and tests together. Record only official [tentative dates](https://www.ontario.ca/page/tentative-dates-deer-and-moose-hunting-seasons) beyond the confirmed guide in the separate `tentative` array. Remove superseded dates. Never project a prior year forward.
3. Rebuild the hunting rows and date windows from the applicable [provincial summary](https://www.ontario.ca/document/ontario-hunting-regulations-summary), [unit descriptions](https://www.ontario.ca/laws/regulation/980663), current notices and the [federal migratory bird summary](https://www.canada.ca/en/environment-climate-change/services/migratory-game-bird-hunting/regulations-provincial-territorial-summaries/ontario.html). The federal and provincial editions start on different dates. Keep split districts, partial units, controlled hunts, exceptions and licence classes explicit. Use the actual column or table heading for each `seasonType` in [seasons.ts](../src/utilities/ontario-outdoors/seasons.ts). Store the `controlled` flag and `huntCode` independently of the period category. Keep overlapping periods as separate rows even if they share a unit and species. Recheck [deer](https://www.ontario.ca/document/ontario-hunting-regulations-summary/white-tailed-deer), [moose](https://www.ontario.ca/document/ontario-hunting-regulations-summary/moose), and the small-game and falconry tables and notes.
4. Check the [calendar](../src/utilities/ontario-outdoors/hunting.ts) and its [regression tests](../tests/ontario-outdoors/hunting.test.ts). Effective intervals are inclusive. A method stays open through consecutive periods, with separate changes for eligibility, tags or limits. Keep the underlying records distinct. Example for WMU 73 in 2026, the fall turkey bow period ends October 31 and the shotgun period ends October 25. The fall quota is shared. See [Ontario wild turkey](https://www.ontario.ca/document/ontario-hunting-regulations-summary/wild-turkey).
5. Check updated [park legislation](https://www.ontario.ca/laws/statute/06p12), [park schedules](https://www.ontario.ca/laws/regulation/980665), [park rules](https://www.ontario.ca/laws/regulation/070347), [wilderness areas](https://www.ontario.ca/laws/regulation/070346), [conservation reserves](https://www.ontario.ca/laws/regulation/070315) and [conservation authority land rules](https://www.ontario.ca/laws/regulation/210688). Review park-specific management rules, posted closures, federal sites, each lower or single tier and any upper tier separately. `parks.py` and `park_access.py` encode schedule matches. Inspect their diffs after regeneration.
6. Keep stable IDs in `authorities.json` and `sources.json`. Record the authority contact, research date, scope, a direct HTTPS source and the applicable place or section for each summary. The register distinguishes local summaries, park schedules, general law, possible sources and contact-only leads. Screen all 444 municipalities and the other jurisdictions for hunting. Only `hunting` and shared `both` records enter this edition. A draft, directory page or lack of results cannot establish permission. Keep `complete` false until all relevant local records have been verified.

   A `screened` activity records a search, including searches that found only a directory or an unavailable bylaw. It never authorizes an activity. Check scanned pages against the original. Put limits for municipal parks, forest tracts and partial preserve overlaps in a named site note. A municipality-wide search cannot establish that the user is inside that site.

   Check [national parks](https://laws-lois.justice.gc.ca/eng/regulations/SOR-81-401/FullText.html), [Rouge National Urban Park](https://parks.canada.ca/pn-np/on/rouge/securite-safety/-/media/634510ebfa4f401081e43f53ee787a7a.ashx) and [national wildlife areas](https://laws-lois.justice.gc.ca/eng/regulations/C.R.C.%2C_c._1609/FullText.html) independently. Verify Schedule I.1, Part IV and any visitor closures for a wildlife area. Keep a national park closure off marine conservation areas and check separate rights and authorizations.
7. Integrate any approved live corrections into the next baseline, run the data checks, inspect the catalogue diff and back up the old monitor and its matching site files. Every changed edition starts a new review. A guide and a monitor from different editions will pause labels.

### Fishing editions

The [annual compiler](../scripts/ontario-outdoors/fishing_editions.py) builds the 2026 and 2027 angling calendar from the pinned [provincial dataset](https://data.ontario.ca/en/dataset/recreational-fishing-regulations-data), [2026 summary](https://www.ontario.ca/files/2025-12/mnr-2026-fishing-regulations-summary-en-2025-12-08.pdf) and [2027 summary](https://www.ontario.ca/files/2026-12/mnr-2027-fishing-regulations-summary-en-2026-12-11.pdf). The November workbook covers 2026. Before a new edition, compare each FMZ chapter, the annual PDF, [variation orders](https://www.ontario.ca/page/ontario-fishery-regulations-variation-orders), [notices](https://www.ontario.ca/page/fishing-notices-and-updates) and local overrides. Record unresolved conflicts against individual rules. A calendar rollover alone cannot establish a new season.

~~~powershell
python -B scripts/ontario-outdoors/fishing_editions.py
npm run outdoors:catalog
python -B scripts/ontario-outdoors/fishing_editions.py --check
npm run test:outdoors
~~~

- Keep location IDs stable. The 2027 FMZ 15 brook trout register matches existing water IDs first. New entries use the reserved `00-` prefix with deterministic local IDs. Validate same-name locations against coordinates. Keep clipped workbook descriptions reconciled in `fishing_sections.py`.
- The calendar uses inclusive Ontario civil dates. It evaluates annual changes, visitor limits, combined quotas, named-water exceptions, closure dates and local gear rules. Open-water and ice modes use the same angling seasons. A change in a limit can split a season without closing it. Add regression tests for the day before, first day, last day and day after every changed rule.
- Verify both editions in the scoped public API and operator queue. Keep unresolved locations and conflicting limits visible. Corrections cannot change a rule’s year or apply to another guide. A new source or boundary needs a rebuilt edition.

## Daily checks and admin decisions

The private checker is separate from Astro and the account database. Keep `server/ontario-outdoors/{sources,monitor}.php` and the database outside `public_html`. Use the same private directory for PHP CLI and the web account handler. The default is `ontario-outdoors` next to the private account configuration. `OUTDOORS_HOME` can specify an existing absolute owner-only directory. Use the HostPapa PHP 8.4 CLI with SQLite, secure TLS and access to the enrolled HTTPS sources. Check available disk, private backups, resource limits and the ability to run a scheduled command first.

~~~sh
# Run from the checkout for a private rehearsal. Use absolute paths under
# the hosting account when provisioning the release.
export OUTDOORS_HOME="$HOME/private/ontario-outdoors"
umask 077
mkdir -p "$OUTDOORS_HOME"
php server/ontario-outdoors/sources.php init public
php server/ontario-outdoors/sources.php init public --fishing
php server/ontario-outdoors/sources.php check public 60 165
php server/ontario-outdoors/sources.php status public --fishing > "$OUTDOORS_HOME/fishing-status.json"
php server/ontario-outdoors/sources.php status public > "$OUTDOORS_HOME/status.json"
~~~

- On this HostPapa account, use `/opt/alt/php84/usr/bin/php` and the deployed `public_html` path. Set `OUTDOORS_HOME` to the private directory. The default CLI can differ from the PHP handler for web requests. Schedule `check` in cPanel every 30 minutes, with a private log and `umask 077`. Never schedule `init`. The CLI lock prevents overlap. Each run can attempt 60 URLs within a 165-second soft deadline. The checker targets a 23-hour interval, starting earlier if many checks would come due together. It plans for 48 successful checks per batch and retries failures after six hours. Inspect `attemptedToday`, `overdue`, `unready` and `contactsToCheck` for missed checks and directory issues.
- The monitor pins public HTTPS destinations, bounds transfers and compares normalized visible text, links and binary digests. A shared document is fetched once for multiple scopes. A moved host, challenge page, missed run or unavailable file needs investigation. A failed request never advances a source timestamp. A changed document pauses affected labels even if the next check sees the former version again. For Ontario e-Laws, verify the current consolidation and its identifier. The federal adapter reads the [Department of Justice legislative XML](https://github.com/justicecanada/laws-lois-xml). A daily display date on Ontario Parks alerts, generated accordion identifiers and masked email tokens are excluded from comparison. Advisory dates, document links and legal effective dates are retained.
- Open `/account/admin/` with an existing allowlisted utility administrator. Select **Hunting** or **Fishing** in Source reviews. Search fishing rules by year, FMZ, species or water. The public activity parameter is `?activity=fishing`. Requests without this parameter use hunting. **Needs attention** highlights changes to reviewed sources, missing verification for published rules, and unresolved entries. **Changed directory leads** shows updates to other incomplete listings. Check **Failed or overdue** for retrieval problems. Compare the previous approved version, intervening observation and latest copy against the authority's current publication. Binary PDFs and spreadsheets are fetched in authenticated parts and verified before saving. Open untrusted documents in a protected viewer. Confirm that the captured evidence actually contains the relevant material.
- Verify every affected row, stage any date, limit, requirement or local changes, enter a review note and approve that exact comparison. Approval is scoped. It cannot create a new jurisdiction, remap a boundary or silently resolve a disputed row. If the place, scope or rule is missing from the editor, correct the baseline and start a new edition. Changes to methods, hunt codes, unit assignments, source scope or eligibility classes need a new edition.
- Stale comparisons require a reload. Rolling back the most recent eligible decision restores the previous published text and pauses the source again. The audit trail and evidence stay private. `/api/v1/outdoors.php` serves only public check state and the digest-addressed correction set for the current edition.
- Each schema 2 edition uses a private `review-<edition>.sqlite` file. Keep the matching code and data, take a consistent SQLite backup of the current file, and rehearse restore separately. Pause review writes during a change. The previous mixed guide retains `review.sqlite`. Restoring its code and catalogue selects the original file. Check the edition and source ages again after any rollback.
- The locked check completes hunting first. The CLI-only fishing helper in `_outdoors_check.php` stages the first pinned fishing database beside the hunting store. It can reuse verified snapshots of shared URLs with the original check time. The evidence is checked again when copied. Each batch copies up to 120 observations and checks up to six fishing-only URLs with separate retry and time limits. Neither migration nor subsequent checks confer approval. Later editions need explicit initialization. The `--fishing` status and initialization switches require the updated private CLI. The existing scheduled check works with the previous CLI.
- For the original hunting cutover only, the existing private `sources.php check` command can stage a fresh database while holding the monitor lock. Both catalogue hashes are pinned in `_outdoors.php`. A mismatched predecessor or unincorporated published corrections stop the cutover. The staging file receives a new registration list with no approvals and is renamed only after validation. A web request and the CLI status command cannot create it. Before the first check the API returns `edition_pending` and the client shows unverified dates.
- Subsequent editions use the explicit CLI setup above. Confirm space for the retained prior store as well as the new one. Keep prior versions until the rollback window closes. Repeating setup against the same edition preserves its approval and correction history.

## Boundaries and reference layers

The map uses simplified official polygons for the main layers. The two supplemental site overlays are for planning. The municipal park layer includes only features in the provincial inventory. Inspect the provenance, tolerances, unmatched names and licence notices in `hunt/atlas.json` and `fish/atlas.json`. Coverage includes all 151 WMU codes and 20 FMZs. Some small islands and shorelines are omitted. Point uncertainty, multiple hits and unmapped locations must stay explicit. Conservation authority property polygons cannot substitute for full jurisdiction boundaries.

~~~sh
# The shared source importer also produces the legacy FMZ layer. Only WMUs and local layers enter this edition.
python -B scripts/ontario-outdoors/geohub.py output/ontario-outdoors/geohub --download --date 2026-12-14

# Alternatively, import a complete replacement from a local export.
python -B scripts/ontario-outdoors/boundaries.py fmz=/data/fmz.zip wmu=/data/wmu.zip
npm run outdoors:catalog
npm run test:outdoors
~~~

Check [wildlife units](https://data.ontario.ca/dataset/wildlife-management-units) and [municipal boundaries](https://data.ontario.ca/dataset/municipal-boundaries) against the current legal descriptions. Use GeoJSON in longitude/latitude order or polygon SHP with DBF and projection metadata. Install `pyproj` for projected files. Use `--field KIND=FIELD`, `--member KIND=SHPNAME` and `--crosswalk file.json` when necessary. The crosswalk maps `kind:normalized-name` to a registered authority ID. Review unmatched properties, split units, islands, shared waters, GPS uncertainty and border points before attesting the edition.

| Layer | Source and regeneration |
| --- | --- |
| Planning polygons | `reference_maps.py` records the pinned extracts from [Fish Season Finder](https://github.com/kaso1978/fish-season-finder/tree/65e9767f7f2dcdbeaa00d47e4b43e8b9a09c52ad), [OpenWoodsMap](https://github.com/OpenWoodsMap/open-woods-map/tree/519f016ef205a2e984d28cb538fc4ef310d1ad82/data/on/overlays) and [MMAH Hub](https://github.com/yangg1224/MMAH-Hub/tree/e6b0668b76f7495fd1fa8477b591a86447998422). Only the supplemental conservation property and federal site layers remain in the published set. Run in a separate staging directory to avoid overwriting the official layers. |
| Overview and water references | `overview.mjs` reads pinned [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) data plus specific [Ontario Hydro Network](https://data.ontario.ca/en/dataset/ontario-hydro-network-waterbody) geometry. |
| Roads | `roads.py` processes the [Ontario Road Network](https://open.canada.ca/data/en/dataset/f61ce160-e432-4f4d-a06c-508b3da384f9) coordinates from [Ontario Road Connectivity](https://github.com/asage101/Ontario-Road-Connectivity/tree/f8cce898126cac545b54b55b0e49e0bf9475c271). Ferry and virtual links may appear. |
| Trails | `trails.py` processes [Ontario Trail Network](https://data.ontario.ca/en/dataset/ontario-trail-network) names and geometry from this [GeoJSON extract](https://github.com/acnice1/OntarioTrails/blob/ad0cfa452322058a8286978afcef022f920a9012/data/OTN.geojson). A trail line does not establish public access. |
| Algonquin detail | `algonquin.mjs` extracts public geographic data from the [pinned map export](https://github.com/stefanfal08-hue/Algonquin-Map/tree/8f66567d2e93bf6b1b7f0044d0245ccd3fe02b48). Keep the separate GeoJSON and [OpenStreetMap credit and ODbL](https://www.openstreetmap.org/copyright) available for redistribution. |
| Map renderer | `npm run outdoors:vendor` checks the locally hosted MapLibre CSP build, worker, CSS, PMTiles browser code and licences. Use the pinned source and build instructions in `vendor.mjs` for upgrades. |

Contains information licensed under the [Open Government Licence – Ontario](https://www.ontario.ca/page/open-government-licence-ontario). Preserve the individual source terms, attributions and notices with every export.

## Detailed offline maps

The included regional relief layer is separate from close-zoom terrain. `relief.py` converts six [pinned heightmaps](https://github.com/jaanga/terrain-srtm30-plus-data-10degree/tree/46eaad165957807c27702b0fe3bd27fbe1a8f89a/images) into 100 m interval contours using only [NASA / USGS SRTM30 land heights](https://github.com/jaanga/terrain-srtm30-plus/blob/654a0d5fb615bbff0f905831bb6cc5c4e1a490e1/srtm-license-copyright/README.V9.0.txt). The source grid has 30 arc seconds between samples. It omits lake interiors, areas near mapped shores and short lines. Use `python -B scripts/ontario-outdoors/relief.py /data/heights` with the filenames listed in `PINS`. At close zoom the coarse layer disappears.

The full basemap workflow runs **on the build workstation**. Regional files live outside Git, `public` and the normal deployment. The site never pulls maps from external tile servers on behalf of users.

1. Run `npm run outdoors:regions`. This enumerates every zoom-9 cell touched by a wildlife management unit. Check `output/ontario-outdoors/regions.json`, `regions-base.geojson` and `regions-terrain.geojson`. The terrain mask has a one-cell collar for shared edges. Recreate these after any boundary change.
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

Stage the new edition as `Preview`. The current preview can reuse the previously released archives only if the map index and active boundary digests still match the historical catalogue and launch record. If geometry changes, use an empty staging map index without the prior launch record while preparing new coverage. Enabling reviewed publication for the new edition needs its own complete evidence and matching launch record. Public planning previews keep unreviewed results flagged. Preview routes omit the sitemap entry and use noindex. Keep operator evidence, quota snapshots, raw sources, SQLite files and backups outside the repository and webroot.

- Prepare a private JSON record with `domain` set to `austingarrod.ca`, `scope` set to `account`, a zoned `checkedAt` less than seven days old and `availableInodes`. Include `observed.inodesUsed` and `observed.inodeLimit` when provided by cPanel. Verify use with [HostPapa's usage policy](https://www.hostpapa.com/terms/usage-policy/) and [service terms](https://www.hostpapa.com/terms/). For counters without numeric limits, document a conservative operating budget, the traffic assumptions and the date of the plan review. These estimates are not provider guarantees.
- Set `mapsAllowed` to true only after reviewing the current plan and confirming that the files are permitted components of the website. Record the remaining service budget in `storageBudgetBytes`, `transferBudgetBytes` per month, `fileLimitBytes`, `reservedBytes` for database growth, backups and staging, `fullAreaDownloadsPerMonth` and `retryPercent`. The estimate uses the uncompressed utility plus the largest area with terrain for each download. Allow headroom for existing traffic and shared hosting resources.
- Record the exact `catalog.json` edition in `jurisdictionsReviewedForEdition` after checking the register. Record `unmatchedReviewedForEdition` after investigating any unlinked polygons. Repeat those two fields inside `fishing` for the fishing catalogue and collect a separate `--fishing-status` report. Set `coverageReviewedForMaps` to the lower-case SHA-256 of the staged `uploads/maps.json` only after inspecting the coverage and attribution. Keep evidence in the private review record.
- Build the current preview first. Capture a fresh monitor `status` for the same edition after a complete check of the enrolled sources. Every enrolled source needs an attempt in the previous day. Every source used by a published rule requires fresh evidence and approval. Incomplete contacts can remain flagged. Recheck the lists after a guide rollover.

~~~sh
npm run outdoors:readiness -- --capacity-only --evidence "$EVIDENCE" --status "$STATUS" --fishing-status "$FISHING_STATUS"
npm run outdoors:readiness -- --evidence "$EVIDENCE" --status "$STATUS" --fishing-status "$FISHING_STATUS"
# Once authorized, stage the verified ontario-map-files/ directory including
# its .htaccess at the HostPapa web root. Keep the index private for now.
npm run outdoors:readiness -- --evidence "$EVIDENCE" --status "$STATUS" --fishing-status "$FISHING_STATUS" --probe
npm run outdoors:readiness -- --evidence "$EVIDENCE" --status "$STATUS" --fishing-status "$FISHING_STATUS" --probe --publish-index
~~~

The first command estimates capacity before upload. The second reports every outstanding release condition including the range probe. The probe checks first and last chunks for exact HTTP 206 ranges and matching bytes on the host. Only a successful final command updates the **local** public map index and launch record. These commands never deploy or alter account settings. Rebuild and rerun validation, change the catalogue status only when the release is approved, then follow the normal site release procedure and verify the published service worker, headers, mobile offline restart, live sign-in, account isolation and source checks.

## Hunting and fishing preview

- The baseline contains 289 original records plus 32 explicit exclusions, covering 38 species or groups. The provincial edition runs April 1, 2026 through March 31, 2027. The federal bird edition runs August 1, 2026 through July 31, 2027. The posted 2026 tentative dates have been superseded.
- The register covers 1,181 authorities and sites, including 444 municipalities. All have an incomplete local coverage flag. The flag remains visible alongside verified local material because a single guide, bylaw or notice cannot establish all the conditions for a location. The combined register distinguishes 206 local summaries, 151 park schedule matches, 495 general law records, 311 leads and 18 contact-only records.
- Fishing covers 5,549 annual entries, 12,982 named waters and 2,427 access points. The guide runs from January 1, 2026 through December 31, 2027. It covers recreational angling only.
- Hunting has 1,244 registered sources, and fishing has 1,298. Previous operator approvals remain specific to the superseded guide. Build and browser tests do not approve the replacement. Recheck its enrolled sources and readiness before public release.
- The index describes 500 downloadable areas, each with a basemap through zoom 14 and an optional contour layer through zoom 12. The 1,000 PMTiles files total 1,712,758,454 bytes. The largest combined area is 26,377,497 bytes before the shared guide. Keep these outside the normal site distribution so older indexed versions can finish downloads.
- Basemap tiles use the December 12 Protomaps build and terrain uses the September 11 Mapterhorn release. Credit, licensing and individual dates are in the index. A missing trail, name or property boundary does not establish public access.
