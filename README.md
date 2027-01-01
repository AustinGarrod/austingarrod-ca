# AustinGarrod.ca

Personal and professional portfolio site for Austin Garrod. Built as a static Astro site for basic HostPapa/cPanel hosting, with narrowly scoped PHP endpoints copied into the production output.

Read [how the portfolio runs on shared hosting](https://austingarrod.ca/projects/austingarrod-ca/) and [the other engineering case studies](https://austingarrod.ca/projects/).

## Stack

- Astro static output
- JSON content data with TypeScript validation
- CSS with the light International Precision visual direction from the proper Stitch export
- PHP contact and utility handlers for cPanel shared hosting
- GitHub Actions for CI and FTPS deployment
- GlitchTip browser/PHP errors, logs and performance traces at reports.garrod.house

Reporting setup, source-map uploads, local verification and operational limits are documented in [docs/OBSERVABILITY.md](docs/OBSERVABILITY.md). Install the PHP bundle with `composer install --no-dev --prefer-dist` before building a deployment.

## Design Source

`DESIGN.md` is copied from the proper Stitch export sent for this project:

`C:\Users\Austin\Downloads\stitch_austin_garrod_developer_portfolio.zip` -> `personal_site/DESIGN.md`

The current visual system is light, precise, and Swiss/corporate: sharp corners, 1px borders, black primary actions, teal accents, Inter, JetBrains Mono labels, no shadows, and no placeholder Stitch copy. See `AGENTS.md` for implementation guidance for AI agents.

## Local Development

```powershell
npm install
npm run install:companion
python -m pip install -r requirements.txt
npm run generate:assets
npm test
npm run dev
```

Build the production site:

```powershell
npm run build:deploy
```

`build:deploy` regenerates the resume and social image, builds Astro, the Radius Map and Ontario Hunting & Fishing Map offline shells, and the independently validated Idle Slayer Companion, uploads source maps with `SENTRY_AUTH_TOKEN`, writes `dist/deployment-manifest.json`, and runs the deployment verifier across every route and generated artifact. Install the Composer bundle first; ordinary `npm run build` remains available without reporting credentials.

Preview the built output:

```powershell
npm run preview
```

## Content

Profile and project data live in `src/data/profile.json`; `src/data/profile.ts` supplies the TypeScript contract used by Astro. The Python asset generator reads the same JSON file so site copy, the resume, social artwork, and sitemap metadata cannot drift independently. Private project material is intentionally sanitized: the public site can describe the work, stack, and engineering shape without publishing private repository URLs or sensitive household/client details.

The generated resume lives at `public/austin-garrod-resume.pdf`. Regenerate it with:

```powershell
npm run generate:assets
```

## Utilities

Accounts at `/account/` provide emailed-code or Google sign-in and a shared session for Pokémon Binder Tracker, Idle Slayer Companion, Radius Map, and Ontario Hunting & Fishing Map. Account synchronization uses HostPapa PHP/MySQL. Binder and Idle Slayer retain their guest saves and review them during first connection. See [server/accounts/README.md](server/accounts/README.md) for recovery and local verification.

`/utilities/` lists browser tools and desktop downloads. Each utility has a public route and an entry in `src/data/profile.json`.

[Diskglint](https://austingarrod.ca/utilities/diskglint/) links directly to the [GitHub releases](https://github.com/AustinGarrod/diskglint/releases). On the first visit after 15 minutes, `public/utilities/diskglint/api/releases.php` refreshes a shared cache outside the webroot. Windows tags use `vX.Y.Z` and Mac tags use `macos-vX.Y.Z`. Each button follows the highest stable version for its platform. Keep the [package names](https://github.com/AustinGarrod/diskglint/blob/main/docs/releasing.md) consistent and update the page notes if signing or OS requirements change. GitHub outages can use the last successful lookup for up to 24 hours. Missing files and static previews fall back to the installation guide.

Run `npm run test:php` for release selection and cache checks. After building, run `node scripts/serve-dist.mjs` and `npm run test:diskglint:browser` in separate terminals for the browser checks. Both suites use local fixtures.

[Ontario Hunting & Fishing Map](https://austingarrod.ca/utilities/ontario-outdoors/) compares seasons across 151 wildlife management units and all 20 fisheries management zones. Search for a lake or river, choose a species and date, and compare open seasons, methods, licence limits and closures. Save favourite units, zones, waters and species with an account or keep the guides and maps on the device for offline use. See the [map runbook](docs/ONTARIO_OUTDOORS.md) for review and release checks.

Radius Map is available at `/utilities/radius-map/`. It uses Leaflet and OpenStreetMap. Anyone can draw a measurement. Sign in to open your account library and save measurements. After the library opens on a device, the account copy works offline in IndexedDB. Sync merges independent edits and asks for a choice when devices change or delete the same measurement. The installable worker caches only the public application shell.

Pokémon Binder Tracker at `/utilities/pokemon-binder/` tracks National Dex species and named English set binders. Collect by number or printing, customize specialty finishes and extras, and use physical pockets, ordered and missing lists, scan confirmation, and JSON backups. IndexedDB keeps guest collections on the device. Optional account sync uses the same-origin PHP/MySQL service. [Private-key retirement and local verification](server/pokedex-binder/README.md).


Run `npm run refresh:pokedex` explicitly to rebuild the committed species/card catalog and local sprites from the source revisions pinned in `scripts/refresh-pokedex-catalog.mjs`. It requires Node, the existing TypeScript dependency, `tar` for source archive extraction, and network access. Ordinary builds use the committed snapshot. Source revisions, asset hash, snapshot timestamp, omitted unmapped cards, and unknown set codes are recorded in the catalog index; source/artwork notices ship beside it. Review the audit before accepting a refreshed snapshot. Run `npm run test:pokedex:api` against an isolated localhost MySQL/MariaDB for transaction tests.

The checklist supports Pokédex-number and alphabetical sorting in either direction, plus set name/code filtering using a compact index derived from the committed printing shards. These combine with search, ownership, and generation filters without moving binder slots. After building, start `npm run preview` and run `npm run test:pokedex:checklist` (set `POKEDEX_CHECKLIST_ORIGIN` if needed) for focused desktop/mobile checks without MySQL; the script rejects remote origins and blocks third-party requests.

**Scan cards** opens the rear camera on supported HTTPS browsers and automatically reads an upright English card after a short steady hold. Recognition runs on the device with Tesseract.js; camera frames and OCR text are transient and never uploaded or saved. Only the confirmed species mark enters the existing collection/sync path. Results show collected status and the current binder location; **Mark collected** or **Scan next** returns to the camera. Multi-species cards require choosing one slot. Uncertain matches, glare, unusual fonts, and non-Pokémon cards can require correction or manual search. This identifies species, not a particular printing. Closing or backgrounding stops the camera and worker; resuming is explicit. No PWA or service worker is added.

The first scan downloads the same-origin English OCR model and core; later scans may reuse the model cache. Builds copy version-checked assets and license notices from the exact npm lockfile dependencies with `scripts/prepare-pokedex-scanner.mjs` and produce an asset hash manifest. Normal builds make no upstream catalog/model requests. `npm run refresh:pokedex:scan-index` regenerates the committed name-to-species index from existing printing shards; a full catalog refresh also updates it.

For production-policy scanner checks, build first, start `$env:PORT='4331'; $env:POKEDEX_SCANNER_HEADERS='1'; node scripts/serve-dist.mjs`, then run `npm run test:pokedex:scanner`. The localhost-only harness exercises the real OCR worker against generated canvas video, lifecycle/permission recovery, duplicate suppression, correction, multi-species selection, persistence, and desktop/mobile layouts. Screenshots and test results stay in ignored `output/pokedex-scanner/`. Physical-device evidence is separate: the USB Pixel 6 Pro (Android 17, Chrome) automatically read a real Furret card, showed its correct location, returned to the camera after marking, and retained the mark after reload. iPhone Safari camera acceptance remains to be performed before claiming iPhone validation.

After building, `npm run test:pokedex:browser` uses the same localhost database settings to exercise the built utility through PHP in desktop/mobile browsers, with telemetry and remote artwork blocked. With the Composer bundle installed, `php tests/pokedex-binder/reporting.test.php` verifies private sync requests are scrubbed at the reporting SDK boundary. Test diagnostics are saved only in ignored `output/` and `tmp/` directories.

Place searches use `public/utilities/radius-map/api/geocode.php`, a same-origin HostPapa proxy with submit-only search, input validation, a one-request-per-second upstream limit, and temporary hash-keyed response caching. The cache does not store raw search terms or associate searches with saved measurements.

Radius Map can print the current view without an account. It reuses the loaded map tiles and visible circles. After building, run `node scripts/serve-dist.mjs` and, in another terminal, `npm run test:radius:print` to check phone and desktop output on A4 and Letter. Test PDFs in `output/radius-print/` use local fixtures. They contain the current measurement and map attribution, with no saved library or account controls.

## Idle Slayer Companion

The complete maintained companion lives under `apps/idle-slayer-companion/` and is served at `/utilities/idle-slayer-companion/`. It retains its pinned Yarn launcher, lockfile, reviewed catalogs, provenance, licenses, tests, and browser-only progress. Root npm and companion Yarn remain separate packages; root scripts orchestrate them without sharing test discovery.

`npm run build` validates the app release and copies its output byte-for-byte into the combined `dist/`. The deployment manifest is generated only after assembly and reporting-symbol uploads. The standalone app owns its tracking/privacy startup, and keeps its existing separate Umami and GlitchTip projects. Its worker cannot control Radius Map or portfolio pages.

Run `npm run test:companion:e2e` for desktop/mobile regression checks. For checks against the assembled website, start `node scripts/serve-dist.mjs` and set `PLAYWRIGHT_BASE_URL` to `http://127.0.0.1:4321/utilities/idle-slayer-companion/`. Automated browser checks must remain local; production confirmation is manual.

`npm run prepare:companion-migration` generates `.cache/site-migration` inside the app using the explicit `legacy-migration` target, with the original GitHub paths and installation identity and no telemetry. It is for the existing user-site compatibility repository, never HostPapa. See the app's migration runbook. Existing users transfer Companion progress, intentions, checkpoints, and saved comparison through their separate existing JSON exports, then choose layout, spoilers, and tracking preferences again. Old browser data is retained.

## Contact Form

The contact page posts to `public/contact.php`, which Astro copies to `dist/contact.php`. It sends mail to `austin.r.garrod@gmail.com` with:

- honeypot spam field
- per-client rate limiting with hashed identifiers stored in the server temp directory
- required field checks
- email validation
- length limits
- header-injection protection by stripping line breaks from header fields
- an existing domain mailbox as both the visible and envelope sender for SPF/DKIM alignment
- server error logging when the local mail system does not accept a message

Local PHP CLI is optional. If PHP is installed, check syntax with:

```powershell
php -l public/contact.php
php -l public/utilities/radius-map/api/geocode.php
npm run test:php
```

Otherwise, smoke test the form after upload on HostPapa. Core handlers retain compatible PHP syntax; optional server reporting requires PHP 8.1+, cURL, and mbstring and safely stays off when those requirements are unavailable. Browser reporting remains independent.

## Analytics

Umami is compiled into production builds only and is additionally restricted to `austingarrod.ca` and `www.austingarrod.ca`, so local development and localhost previews cannot report traffic. The tracker respects the browser's Do Not Track preference.

Production analytics include:

- automatic pageviews, referrers, and UTM campaign parameters
- Core Web Vitals through Umami performance tracking
- session replays and click/scroll heatmaps through Umami's separate recorder
- resume views and file downloads
- project case-study views and public project/source link clicks
- major CTA, outbound profile, email, mobile menu, and 404 recovery events
- utility opens and privacy-safe Radius Map actions without search terms, coordinates, or measurement names
- valid contact-form submissions plus separate `contact-form-sent`, `contact-form-error`, and `contact-form-invalid` outcomes, without sending field values

The deployment verifier checks this configuration on every production build. Umami website settings enable replays and heatmaps at a sample rate of `1` (100% of eligible sessions), with moderate input masking, a maximum replay duration of 20 minutes per page, and the block selector `[data-analytics-private], .rr-block, iframe`. This configuration lives in Umami, not in recorder script attributes. Existing visits cannot be backfilled.

Contact fields and Radius Map locations, map tiles, saved measurements, names, and results are excluded from replay snapshots with both `data-analytics-private` and rrweb's `rr-block` class. Calculator inputs and results are excluded too. Custom utility events contain only fixed action/outcome categories; they never include input values. Heatmaps collect pixel click positions and scroll depth, including over blocked areas, but no field contents or geographic coordinates. The current utilities do not encode their local data in URLs; keep it that way because the recorder captures page URLs, including queries and fragments. Ordinary tracking retains UTM parameters and excludes URL fragments. Visitor identification remains unused.

The recorder loader applies the same production domains, browser Do Not Track preference, and `umami.disabled` local opt-out as the tracker. Embedded previews do not send pageviews, events, performance data, or recordings. The site's `frame-ancestors` policy permits only this site's origin and `https://analytics.garrod.house`, so Umami can display heatmap overlays.

Saved Umami goals track `contact-form-sent` (Contact message sent), `file-download` (Resume downloaded), and `project-case-study-view` (Project case study opened). The Contact page to sent message funnel follows `/contact/` → `contact-form-submit` → `contact-form-sent` within 60 minutes. These reports are scoped to Austin Garrod's website and retain existing event names.

## GitHub Actions Deployment

Branch pushes run one validation job on the portfolio's self-hosted runner on `gh-runner-1`. It runs the website and Companion checks, PHP 8.4, MCP parity, and account API tests against a disposable localhost MariaDB instance. On `main` the same job uploads source maps, verifies the distribution and publishes it to HostPapa over explicit FTPS.

In GitHub Actions, choose **Run workflow** with `deploy` on `main` to deploy manually. Choose `browser` on a repository branch to run the full account, MCP, scanner, and Companion desktop and mobile browser suites against localhost. The runner is reserved for trusted repository workflows.

Required repository secrets:

- `HOSTPAPA_FTP_HOST`
- `HOSTPAPA_FTP_USER`
- `HOSTPAPA_FTP_PASSWORD`
- `HOSTPAPA_REMOTE_DIR`

For the current HostPapa FTP user, `HOSTPAPA_REMOTE_DIR` is `./` because the account lands directly in `public_html`. If the FTP user changes later, confirm the login directory before changing this value.

The deployment uploads the contents of `dist/`, including static pages, scoped `.htaccess` files, PHP endpoints, the resume PDF, utility PWA assets, generated images, and `deployment-manifest.json`. The manifest records the exact Git commit plus the SHA-256 hash and byte size of every other deployed file. After deployment, compare the public manifest at `https://austingarrod.ca/deployment-manifest.json` with the workflow commit and public asset hashes. For an account rollback, disable account mutations through the private rollout flags first and verify the disabled response. Keep compatible APIs, all account/recovery data and revoked-key records; never restore an older database over newer saves. Restore earlier frontend assets only when compatible with the retained backend and browser queues; see [the account runbook](server/accounts/README.md).

## HostPapa Notes

HostPapa serves the static site and runs Contact, Radius Map geocoding, the Binder API, and the shared account and MCP APIs on PHP 8.4. The site's `.htaccess` files select the HostPapa handler for those endpoints. See [the account runbook](server/accounts/README.md) for database and runtime requirements. If cPanel Git deployment is used later, keep the Git checkout separate from `public_html` and deploy only the built files.

`public/.htaccess` defines canonical HTTPS/apex redirects, HSTS, security headers, the custom 404, asset caching, and the web-manifest MIME type. HostPapa places nginx in front of the document root on some plans, so `.htaccess` alone is not proof that redirects or headers are active. After each deployment, verify the public response and configure the equivalent canonical redirect in cPanel or through HostPapa support if nginx serves the request before Apache.

Post-deploy checks should confirm:

- `http://austingarrod.ca/` redirects permanently to `https://austingarrod.ca/`
- `https://www.austingarrod.ca/` redirects permanently to the HTTPS apex
- explicit `index.html` URLs redirect to their trailing-slash routes
- HTTPS responses include HSTS and the expected security headers
- the resume has a one-hour revalidation cache, not a one-month immutable cache
- the contact form reaches the expected mailbox
