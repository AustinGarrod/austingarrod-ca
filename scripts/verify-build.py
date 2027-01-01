import hashlib
import json
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from datetime import date
from html import unescape
from pathlib import Path
from zipfile import ZipFile

from PIL import Image
from pypdf import PdfReader


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
PROFILE_PATH = ROOT / "src" / "data" / "profile.json"
PRODUCTION_ORIGIN = "https://austingarrod.ca"
ANALYTICS_SCRIPT = "https://analytics.garrod.house/script.js"
ANALYTICS_RECORDER = "https://analytics.garrod.house/recorder.js"

failures: list[str] = []


def check(condition: bool, message: str) -> None:
    if not condition:
        failures.append(message)


def route_file(route: str) -> Path:
    if route == "/":
        return DIST / "index.html"
    return DIST / route.strip("/") / "index.html"


def check_discovery(urls: set[str], modified: dict[str, str]) -> None:
    """Verify the static HTML a reader or crawler sees before any app starts."""
    titles: set[str] = set()
    descriptions: set[str] = set()
    for url in sorted(urls):
        route = url.removeprefix(PRODUCTION_ORIGIN)
        markup = route_file(route).read_text(encoding="utf-8")
        title = re.findall(r"<title>([^<]+)</title>", markup)
        meta = {name: unescape(value) for name, value in re.findall(
            r'<meta (?:name|property)="([^"]+)" content="([^"]*)"', markup)}
        description = meta.get("description", "")
        check(len(title) == 1 and unescape(title[0]) not in titles, f"Missing or duplicate title on {route}")
        check(bool(description) and description not in descriptions, f"Missing or duplicate description on {route}")
        if title:
            titles.add(unescape(title[0]))
        descriptions.add(description)
        check("noindex" not in meta.get("robots", "").lower(), f"Unindexable sitemap entry: {route}")
        check(re.findall(r'<link rel="canonical" href="([^"]+)"', markup) == [url], f"Wrong canonical: {route}")
        check(len(re.findall(r"<h1(?:\s|>)", markup)) == 1, f"Expected one static heading on {route}")
        check(meta.get("og:url") == url, f"Wrong sharing URL on {route}")
        check(meta.get("twitter:card") == "summary_large_image", f"Missing social card on {route}")
        for key in ("title", "description", "image", "image:alt"):
            check(bool(meta.get("og:" + key)) and meta.get("og:" + key) == meta.get("twitter:" + key),
                  f"Missing or inconsistent social {key} on {route}")
        artwork = meta.get("og:image", "")
        local_image = DIST / artwork.removeprefix(PRODUCTION_ORIGIN).lstrip("/")
        check(artwork.startswith(PRODUCTION_ORIGIN + "/") and local_image.is_file(), f"Missing artwork on {route}")
        if local_image.is_file():
            with Image.open(local_image) as image:
                check(meta.get("og:image:type") == image.get_format_mimetype(), f"Wrong social image type on {route}")
                check([meta.get("og:image:" + d) for d in ("width", "height")] == [str(n) for n in image.size],
                      f"Wrong social image dimensions on {route}")
        try:
            date.fromisoformat(modified[url])
            graph = json.loads(re.search(r'<script type="application/ld\+json"[^>]*>(.*?)</script>', markup, re.S)[1])
            if "@graph" in graph:
                nodes = {node.get("@id"): node for node in graph["@graph"]}
                check(nodes[url + "#webpage"]["dateModified"] == modified[url], f"Stale schema date on {route}")
                check(nodes[PRODUCTION_ORIGIN + "/#person"]["worksFor"]["name"] == data["profile"]["employer"],
                      f"Wrong current employer on {route}")
            else:
                check(graph["@id"] == url + "#application" and graph["author"]["@id"] == PRODUCTION_ORIGIN + "/#person",
                      f"Standalone application identity is inconsistent on {route}")
        except (KeyError, TypeError, ValueError) as error:
            check(False, f"Invalid schema or lastmod on {route}: {error}")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def git_output(*args: str) -> str:
    result = subprocess.run(
        ["git", *args],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


with PROFILE_PATH.open(encoding="utf-8") as handle:
    data = json.load(handle)

with (ROOT / "package.json").open(encoding="utf-8") as handle:
    package_data = json.load(handle)

deployment_manifest_path = DIST / "deployment-manifest.json"
check(deployment_manifest_path.is_file(), "Missing deployment-manifest.json")
if deployment_manifest_path.is_file():
    deployment_manifest = json.loads(deployment_manifest_path.read_text(encoding="utf-8"))
    expected_commit = (os.environ.get("GITHUB_SHA", "").strip() or git_output("rev-parse", "HEAD")).lower()
    check(deployment_manifest.get("schemaVersion") == 1, "Deployment manifest schema is incorrect")
    check(
        re.fullmatch(r"[0-9a-f]{40}", str(deployment_manifest.get("commit", ""))) is not None,
        "Deployment manifest commit is invalid",
    )
    check(deployment_manifest.get("commit") == expected_commit, "Deployment manifest commit does not match the build")
    check(bool(deployment_manifest.get("commitDate")), "Deployment manifest commit date is missing")
    check(
        deployment_manifest.get("packageVersion") == package_data["version"],
        "Deployment manifest package version is incorrect",
    )
    recorded_files = deployment_manifest.get("files", {})
    actual_files = {
        path.relative_to(DIST).as_posix(): path
        for path in DIST.rglob("*")
        if path.is_file() and path != deployment_manifest_path
    }
    check(set(recorded_files) == set(actual_files), "Deployment manifest file set does not match dist/")
    for relative, path in actual_files.items():
        recorded = recorded_files.get(relative, {})
        check(recorded.get("bytes") == path.stat().st_size, f"Deployment manifest size mismatch: {relative}")
        check(recorded.get("sha256") == sha256(path), f"Deployment manifest hash mismatch: {relative}")

projects = data["projects"]
utilities = data["utilities"]
public_routes = ["/", "/about/", "/projects/", "/utilities/", "/contact/"] + [
    f"/projects/{project['slug']}/" for project in projects
] + [f"/utilities/{utility['slug']}/" for utility in utilities]
buy_cards_route = "/utilities/pokemon-binder/buy-cards/"
public_routes.append(buy_cards_route)
shared_binder_route = "/utilities/pokemon-binder/shared/"
binder_settings_route = "/utilities/pokemon-binder/settings/"
unlisted_routes = ["/utilities/screen-cut-calculator/", shared_binder_route, binder_settings_route, "/account/", "/account/privacy/", "/account/assistant-consent/", "/account/assistants/"]
routes = public_routes + unlisted_routes

for slug, entries in {
    "pokemon-binder": ["index.html", "buy-cards/index.html", "shared/index.html", "settings/index.html"],
    "radius-map": ["index.html"],
    "ontario-outdoors": ["index.html"],
    "screen-cut-calculator": ["index.html"],
}.items():
    app = DIST / "utilities" / slug
    release = app / "utility-release.json"
    check(release.is_file(), f"Missing utility release for {slug}")
    if not release.is_file():
        continue
    receipt = json.loads(release.read_text(encoding="utf-8"))
    version = receipt.get("version", "")
    check(bool(re.fullmatch(r"[0-9a-f]{64}", version)), f"Invalid utility release for {slug}")
    assets = receipt.get("assets", [])
    check(bool(assets), f"Missing utility release assets for {slug}")
    for asset in assets:
        check(bool(re.fullmatch(r"/(?:_astro|fonts)/[\w.-]+\.(?:m?js|css|woff2?|png|svg|webp)", asset))
              and (DIST / asset.lstrip("/")).is_file(), f"Invalid utility release asset for {slug}: {asset}")
    for entry in entries:
        path = app / entry
        if path.is_file():
            markup = path.read_text(encoding="utf-8")
            check(markup.count(f'data-utility-version="{version}"') == 1, f"Utility release does not match {slug}/{entry}")
            check(f'data-utility-release="/utilities/{slug}/utility-release.json"' in markup, f"Wrong utility release path in {slug}/{entry}")

all_html: list[str] = []
for route in routes:
    path = route_file(route)
    check(path.is_file(), f"Missing built route: {route}")
    if not path.is_file():
        continue

    markup = path.read_text(encoding="utf-8")
    if route == "/utilities/idle-slayer-companion/":
        # The standalone React utility owns fragment cleanup and its telemetry lifecycle.
        check(f'href="{PRODUCTION_ORIGIN}{route}"' in markup, "Companion canonical URL is incorrect")
        check('application/ld+json' in markup and 'WebApplication' in markup, "Companion application metadata is missing")
        check('data-domains="austingarrod.ca,www.austingarrod.ca"' not in markup, "Companion must not load the portfolio tracker")
        check('id="root"' in markup, "Companion application entry is missing")
        check("<h1>Idle Slayer Companion</h1>" in markup and "Windows Steam save" in markup,
              "The companion needs a readable entry point before JavaScript loads")
        check(not list((DIST / "utilities/idle-slayer-companion").rglob("*.map")), "Companion exposes source maps")
        continue
    all_html.append(markup)
    expected_canonical = f"{PRODUCTION_ORIGIN}{route}"
    canonical_match = re.search(r'<link rel="canonical" href="([^"]+)"', markup)
    json_ld_match = re.search(
        r'<script type="application/ld\+json"[^>]*>(.*?)</script>',
        markup,
        flags=re.DOTALL,
    )
    ids = re.findall(r'\sid="([^"]+)"', markup)
    private_view = route.startswith("/account/") or route in (shared_binder_route, "/utilities/ontario-outdoors/", "/utilities/agent-inbox/")

    check(len(re.findall(r"<h1(?:\s|>)", markup)) == 1, f"{route} must contain exactly one h1")
    check(len(re.findall(r"<main(?:\s|>)", markup)) == 1, f"{route} must contain exactly one main")
    check(canonical_match is not None, f"{route} is missing a canonical link")
    if canonical_match:
        check(canonical_match.group(1) == expected_canonical, f"{route} has the wrong canonical URL")
    check(len(ids) == len(set(ids)), f"{route} contains duplicate ids")
    if private_view:
        check(ANALYTICS_SCRIPT not in markup and ANALYTICS_RECORDER not in markup, f"{route} must not load analytics or recordings")
        if route.startswith("/account/") or route == shared_binder_route or any(route == f"/utilities/{u['slug']}/" and u["status"] == "Preview" for u in utilities):
            check('name="robots" content="noindex"' in markup, f"{route} must not be indexed")
        check('data-analytics-private' in markup and 'rr-block' in markup, f"{route} must exclude content from recording")
        check('name="portfolio-telemetry" content="disabled"' in markup, f"{route} must disable browser diagnostics")
    else:
        check(markup.count(ANALYTICS_SCRIPT) == 1, f"{route} must load Umami exactly once in production")
    check(
        private_view or 'data-domains="austingarrod.ca,www.austingarrod.ca"' in markup,
        f"{route} must restrict Umami to production domains",
    )
    check(private_view or 'data-performance="true"' in markup, f"{route} must enable Umami performance tracking")
    check(private_view or 'data-do-not-track="true"' in markup, f"{route} must respect browser Do Not Track")
    check(private_view or markup.count(ANALYTICS_RECORDER) == 1, f"{route} must configure Umami recording exactly once")
    check(private_view or 'data-before-send="umamiBeforeSend"' in markup, f"{route} must exclude embedded previews from analytics")
    check(private_view or 'getItem("umami.disabled")' in markup, f"{route} must apply the recorder opt-out")
    check(private_view or 'data-exclude-hash="true"' in markup, f"{route} must exclude URL fragments from ordinary analytics")
    check(json_ld_match is not None, f"{route} is missing JSON-LD")
    if json_ld_match:
        try:
            json_ld = json.loads(json_ld_match.group(1))
            check(isinstance(json_ld.get("@graph"), list), f"{route} JSON-LD is missing @graph")
            check(len(json_ld.get("@graph", [])) >= 3, f"{route} JSON-LD graph is incomplete")
        except json.JSONDecodeError:
            failures.append(f"{route} contains invalid JSON-LD")

combined_html = "\n".join(all_html)
combined_client = combined_html + "\n" + "\n".join(
    path.read_text(encoding="utf-8") for path in (DIST / "_astro").glob("*.js")
)

admin_path = route_file("/account/admin/")
check(admin_path.is_file(), "Missing utility admin page")
if admin_path.is_file():
    markup = admin_path.read_text(encoding="utf-8")
    check('name="robots" content="noindex"' in markup and 'data-analytics-private' in markup and 'rr-block' in markup,
          "Utility admin must be private and unindexed")
    check(ANALYTICS_SCRIPT not in markup and ANALYTICS_RECORDER not in markup, "Utility admin must not load analytics or recordings")

admin_headers = admin_path.parent / ".htaccess"
check(admin_headers.is_file(), "Missing utility admin response headers")
if admin_headers.is_file():
    directives = admin_headers.read_text(encoding="utf-8")
    for expected in ['Cache-Control "no-store, private"', 'Referrer-Policy "no-referrer"', "frame-ancestors 'none'"]:
        check(expected in directives, f"Utility admin is missing {expected}")

for filename in ("admin.php", "_admin.php", "_admin-retailer-history.php", "_retailer-qualification.php", "_binder-stock-selection.php"):
    check((DIST / "api" / "v1" / filename).is_file(), f"Missing utility admin API file {filename}")

# OCR models/workers must be complete, pinned and same-origin. Camera access is utility-scoped.
scanner_assets = DIST / "utilities/pokedex-binder/scanner-assets/v1"
scanner_manifest = scanner_assets / "assets.json"
check(scanner_manifest.is_file(), "Missing scanner asset manifest")
if scanner_manifest.is_file():
    scanner_files = json.loads(scanner_manifest.read_text(encoding="utf-8"))
    check(scanner_files.get("schemaVersion") == 1, "Unknown scanner asset manifest version")
    scanner_files = scanner_files.get("files", {})
    required_scanner_files = {
        "worker.min.js", "worker.min.js.LICENSE.txt", "tesseract.js-LICENSE.txt",
        "tesseract.js-core-LICENSE.txt", "eng.traineddata.gz", "README.md",
        *[f"tesseract-core{variant}-lstm.wasm.js" for variant in ["", "-simd", "-relaxedsimd"]],
    }
    check(set(scanner_files) == required_scanner_files, "Unexpected scanner assets or missing notices")
    for name, metadata in scanner_files.items():
        check(Path(name).name == name, "Scanner asset filename must be local")
        asset = scanner_assets / Path(name).name
        check(asset.is_file(), f"Missing scanner asset: {name}")
        if asset.is_file():
            check(asset.stat().st_size == metadata["bytes"] and sha256(asset) == metadata["sha256"],
                  f"Scanner asset does not match pinned manifest: {name}")
        expected_version = "1.0.0" if metadata["package"] == "@tesseract.js-data/eng" else "7.0.0"
        check(metadata["version"] == expected_version, f"Unexpected scanner package version: {name}")
check((scanner_assets / "ATTRIBUTION.txt").is_file(), "Missing scanner attribution")
check((DIST / "utilities/pokedex-binder/catalog/scan-index.json").is_file(), "Missing scanner name index")
check((DIST / "utilities/pokedex-binder/catalog/tcgplayer-products.json").is_file(), "Missing TCGplayer Product ID crosswalk")
check((DIST / "utilities/pokedex-binder/catalog/tcgplayer-printings.json").is_file(), "Missing TCGplayer market printing crosswalk")
check((DIST / "utilities/pokedex-binder/catalog/cardmarket-printings.json").is_file(), "Missing Cardmarket printing crosswalk")
check((DIST / "utilities/pokemon-binder/catalog/cards.json").is_file(), "Missing Pokémon Binder card search index")
check((DIST / "utilities/pokemon-binder/shopify-profile.json").is_file(), "Missing Pokémon Binder Shopify profile")
master_catalog = DIST / "utilities/pokedex-binder/catalog/master-sets"
master_index = json.loads((master_catalog / "index.json").read_text(encoding="utf-8"))
for entry in master_index:
    shard = master_catalog / (entry["id"] + ".json")
    check(shard.is_file() and sha256(shard) == entry["digest"], f"Invalid set checklist: {entry['id']}")
scanner_headers = (DIST / "utilities/pokemon-binder/.htaccess").read_text(encoding="utf-8")
shopify_profile_cache = re.search(r'<Files "shopify-profile\.json">\s+Header set Cache-Control "public, max-age=(\d+)"\s+</Files>', scanner_headers)
check(shopify_profile_cache is not None and 60 <= int(shopify_profile_cache[1]) <= 86400,
      "Shopify profile must have a public cache lifetime of at least 60 seconds and at most 24 hours")
check("camera=(self)" in scanner_headers and "worker-src 'self'" in scanner_headers
      and "'wasm-unsafe-eval'" in scanner_headers, "Scanner camera/worker policy is incomplete")
check("'unsafe-eval'" not in scanner_headers, "Scanner must not enable JavaScript eval")
check("camera=()" in (DIST / ".htaccess").read_text(encoding="utf-8"), "Root camera restriction must remain")
check("geolocation=(self)" in scanner_headers, "Binder store distance sorting requires same-origin geolocation")
for policy in (".htaccess", "utilities/pokemon-binder/shared/.htaccess", "utilities/pokedex-binder/.htaccess"):
    check("geolocation=()" in (DIST / policy).read_text(encoding="utf-8"), f"Geolocation must remain disabled in {policy}")
for binder_path in ("utilities/pokemon-binder", "utilities/pokedex-binder"):
    check(not (DIST / binder_path / "sw.js").exists(), "Binder must not install a service worker")
check("/utilities/pokemon-binder/" in route_file("/utilities/pokedex-binder/").read_text(encoding="utf-8"),
      "The old binder route must redirect to the new address")

# Input masking alone does not hide derived text, map tile URLs, or saved labels.
binder_private_regions = [
    "dex-app", "layout-dialog", "binder-settings", "confirm-dialog", "scan-dialog", "print-content",
    "catalog-search-dialog", "card-pricing-dialog", "buy-cards-workspace",
    "card-import-dialog", "card-export-dialog", "master-editor", "master-extra-dialog", "transfer-dialog",
]
private_regions = {
    "/utilities/pokemon-binder/": binder_private_regions,
    buy_cards_route: binder_private_regions,
    binder_settings_route: binder_private_regions,
    "/contact/": [".contact-form"],
    "/utilities/radius-map/": [
        "map", "location-search", "measurement-value", "search-results", ".measurement-summary",
        "saved-list", "app-status", "centre-chip", "triangulation-result", "triangulation-inputs",
        "edit-banner", "location-chosen",
        "save-dialog", "delete-dialog", ".library-search", ".map-print-heading",
    ],
    "/utilities/screen-cut-calculator/": [
        "opening-width", "opening-height", "custom-clearance", "corner-extension",
        "total-corner-allowance", "advanced-corner-allowance", "result-content", "calculation-status",
        "cut-bar",
    ],
}
for route, regions in private_regions.items():
    markup = route_file(route).read_text(encoding="utf-8")
    tags = re.findall(r"<[a-z][^>]*>", markup)
    for region in regions:
        matches = []
        for tag in tags:
            classes = re.search(r'class="([^"]*)"', tag)
            matches_region = (region[1:] in classes.group(1).split() if classes else False) if region.startswith(".") else f'id="{region}"' in tag
            if matches_region:
                matches.append(tag)
        check(bool(matches), f"Missing private region {region} on {route}")
        for tag in matches:
            classes = re.search(r'class="([^"]*)"', tag)
            check("data-analytics-private" in tag and classes is not None and "rr-block" in classes.group(1).split(),
                  f"{route} must block private region {region} from replays")

untracked_external_links = re.findall(
    r'<a\b(?=[^>]*\btarget="_blank")(?![^>]*\bdata-umami-event=)[^>]*>',
    combined_html,
)
untracked_download_links = re.findall(
    r'<a\b(?=[^>]*\bdownload(?:=|\s|>))(?![^>]*\bdata-umami-event="file-download")[^>]*>',
    combined_html,
)
for link in untracked_external_links:
    # The same-site preview is populated with an unlisted URL at runtime.
    share_preview = 'id="binder-share-preview"' in link and 'rel="noopener noreferrer"' in link
    # Required map attribution on the private, telemetry-free field guide.
    map_credit = ('id="od-base-credit"' in link and 'rel="noreferrer noopener"' in link
                  and 'href="https://www.openstreetmap.org/copyright"' in link
                  and link in (DIST / "utilities/ontario-outdoors/index.html").read_text(encoding="utf-8"))
    check(share_preview or map_credit, "Built HTML contains untracked external links")
expected_private_downloads = {
    f'/account/assistant-skills/{name}{suffix}.zip'
    for name in ("pokedex-binder", "idle-slayer-companion", "agent-inbox")
    for suffix in ("", "-plugin")
}
for link in untracked_download_links:
    href = re.search(r'\bhref="([^"]+)"', link)
    check(bool(href and href.group(1) in expected_private_downloads), "Built HTML contains untracked file downloads")

for required_event in [
    "contact-form-",
    "contact-form-submit",
    "contact-link-click",
    "cta-click",
    "mobile-menu-toggle",
    "outbound-link-click",
    "project-case-study-view",
    "utility-open",
    "utility-navigation",
    "radius-map-search",
    "radius-map-save",
]:
    check(
        required_event in combined_client,
        f"Built client assets are missing Umami event coverage: {required_event}",
    )

for stale_phrase in [
    "5+",
    "Years at Epilogue",
    "at-risk people",
    "major retail brands",
    "worldwide Shopify",
    "Build and maintain production features across React and Next.js interfaces",
    "Open Design",
]:
    check(stale_phrase not in combined_html, f"Built HTML still contains stale or risky copy: {stale_phrase}")

about_markup = route_file("/about/").read_text(encoding="utf-8")
for required_experience_phrase in [
    "charity-partner systems",
    "scheduled AWS reporting",
    "Design access boundaries",
    "company leadership",
]:
    check(
        required_experience_phrase in about_markup,
        f"About is missing verified Epilogue evidence: {required_experience_phrase}",
    )
check("Permanent full-time" in about_markup, "About must clarify permanent employment where verified")
check(
    "Freelance; concurrent with teaching from May 2018" in about_markup,
    "About must clarify the verified freelance and teaching overlap",
)

projects_markup = route_file("/projects/").read_text(encoding="utf-8")
lead_image = re.search(r'<img [^>]*class="project-screenshot"[^>]*>', projects_markup)
check(lead_image is not None and 'loading="eager"' in lead_image[0] and 'fetchpriority="high"' in lead_image[0],
      "Prioritize the first visible project screenshot")
project_heading_links = re.findall(r'<h3><a href="/projects/[^\"]+/"[^>]*>', projects_markup)
check(len(project_heading_links) == len(projects), "Projects index must use one h3 per project beneath its section heading")
check('id="selected-projects-title"' in projects_markup, "Projects index is missing the screenshot gallery heading")
check('id="more-case-studies-title"' in projects_markup, "Projects index is missing the additional case studies heading")
check('class="visual-header"' not in projects_markup, "Projects index must not mix illustrations with its screenshot gallery")
check(
    bool(project_heading_links) and 'href="/projects/junkin-electric/"' in project_heading_links[0],
    "Projects index must feature Junkin Electric first",
)
check("Private prototype" in projects_markup, "Projects index must label the NFC project as a prototype")
check("github.com/Junkin-Electric/" not in combined_html, "Public pages must not expose the private client repository")

for project in projects:
    if project["visual"] != "screenshot":
        continue
    screenshot = project.get("screenshot")
    check(bool(screenshot), f"{project['title']} is missing screenshot metadata")
    if not screenshot:
        continue
    screenshot_path = DIST / screenshot["path"].lstrip("/")
    detail = route_file(f"/projects/{project['slug']}/").read_text(encoding="utf-8")
    check(f'property="og:image" content="{PRODUCTION_ORIGIN}{screenshot["path"]}"' in detail,
          f"{project['title']} must share its own screenshot")
    variants = re.findall(rf'/images/projects/({re.escape(project["slug"])}-\d+\.webp) (\d+)w', projects_markup)
    widths = [int(width) for _, width in variants]
    expected = [width for width in (400, 640, 880, 1200) if width < screenshot["width"]] + [screenshot["width"]]
    check(widths == expected, f"{project['title']} needs optimized screenshots through full resolution")
    check(f'{screenshot["path"]} {screenshot["width"]}w' not in projects_markup,
          "High-density devices should receive the optimized option at the largest width")
    for filename, width in variants:
        variant = DIST / "images" / "projects" / filename
        with Image.open(variant) as image:
            check(image.width == int(width) and image.format == "WEBP", f"Wrong image rendition: {filename}")
        check(variant.stat().st_size < screenshot_path.stat().st_size, f"Oversized rendition: {filename}")
    check(screenshot_path.is_file(), f"Missing project screenshot: {screenshot['path']}")
    if screenshot_path.is_file():
        with Image.open(screenshot_path) as image:
            check(
                image.size == (screenshot["width"], screenshot["height"]),
                f"{project['title']} screenshot dimensions do not match its metadata",
            )
    check(bool(screenshot.get("alt", "").strip()), f"{project['title']} screenshot needs descriptive alt text")
    detail_markup = route_file(f"/projects/{project['slug']}/").read_text(encoding="utf-8")
    for markup, placement in [(projects_markup, "Projects index"), (detail_markup, "case study")]:
        check(f'src="{screenshot["path"]}"' in markup, f"{placement} is missing {project['title']} screenshot")

utilities_markup = route_file("/utilities/").read_text(encoding="utf-8")
utility_heading_links = re.findall(r'<h2><a href="/utilities/[^\"]+/"[^>]*>', utilities_markup)
check(len(utility_heading_links) == len(utilities), "Utilities index must use one h2 per utility card")
check('href="/utilities/radius-map/"' in utilities_markup, "Utilities index must link to Radius Map")
check('href="/utilities/idle-slayer-companion/"' in utilities_markup, "Utilities index must link to Idle Slayer Companion")
diskglint_route = "/utilities/diskglint/"
check(utilities_markup.count(f'href="{diskglint_route}"') == 2, "Diskglint needs a linked title and action")
diskglint_markup = route_file(diskglint_route).read_text(encoding="utf-8")
for markup in (utilities_markup, diskglint_markup):
    graph = json.loads(re.search(r'<script type="application/ld\+json"[^>]*>(.*?)</script>', markup, re.S)[1])
    app = next((node for node in graph["@graph"] if node.get("@id") == PRODUCTION_ORIGIN + diskglint_route + "#application"), {})
    check(app.get("@type") == "SoftwareApplication" and "browserRequirements" not in app
          and app.get("operatingSystem") == ["Windows x64", "macOS 13 or later"],
          "Diskglint needs desktop metadata on its page and in Utilities")
for platform in ("windows-x64", "macos-13-or-later"):
    check(f'href="https://github.com/AustinGarrod/diskglint/blob/main/docs/guide.md#{platform}"' in diskglint_markup,
          f"Missing Diskglint download fallback for {platform}")
for asset in ("diskglint.svg", "sample-scan.png", "api/releases.php", "api/_releases.php"):
    check((DIST / "utilities/diskglint" / asset).is_file(), f"Missing Diskglint file: {asset}")
check(
    "/utilities/screen-cut-calculator/" not in utilities_markup,
    "Utilities index and structured data must not expose the unlisted Screen Cut Calculator",
)

screen_cut_markup = route_file("/utilities/screen-cut-calculator/").read_text(encoding="utf-8")
for required_screen_cut_behavior in [
    '<meta name="robots" content="noindex">',
    'id="screen-cut-form"',
    'id="opening-width"',
    'id="opening-height"',
    'id="clearance-select"',
    'id="rounding-select"',
    'id="corner-extension"',
    'id="result-content"',
    "Opening size",
    "Finished frame size",
    "Cut length",
]:
    check(
        required_screen_cut_behavior in screen_cut_markup,
        f"Screen Cut Calculator is missing: {required_screen_cut_behavior}",
    )

radius_map_markup = route_file("/utilities/radius-map/").read_text(encoding="utf-8")
map_modules = re.findall(r'<link rel="modulepreload" href="([^"]+)">', radius_map_markup)
check(bool(map_modules) and len(map_modules) == len(set(map_modules)), "Radius Map needs unique startup module hints")
for module in map_modules:
    check(bool(re.fullmatch(r"/_astro/[\w.-]+\.js", module)) and (DIST / module[1:]).is_file(),
          f"Radius Map startup module must be a local build asset: {module}")
check(not re.search(r'<link\b[^>]*rel="(?:preload|prefetch)"[^>]*tile\.openstreetmap\.org', radius_map_markup),
      "Leaflet alone should request visible tiles")
for required_radius_map_behavior in [
    'rel="preconnect" href="https://tile.openstreetmap.org"',
    'id="map"',
    'id="location-form"',
    'id="locate-button"',
    'id="save-measurement-button"',
    'id="print-map"',
    'class="map-guide"',
    'https://www.openstreetmap.org/copyright',
    'id="saved-panel"',
    'id="radius-review-dialog"',
    'id="radius-sync-now"',
    'id="triangulate-button"',
    '/utilities/radius-map/manifest.webmanifest',
    '/utilities/radius-map/icons/icon-192.png',
    'id="radius-sign-in-to-save"',
]:
    check(required_radius_map_behavior in radius_map_markup, f"Radius Map is missing: {required_radius_map_behavior}")
for retired_radius_map_behavior in ["signin-with-chatgpt", "signout-with-chatgpt", "/api/session", "/api/measurements"]:
    check(retired_radius_map_behavior not in radius_map_markup, f"Radius Map still contains Sites account behavior: {retired_radius_map_behavior}")

featured_paths = [
    "/projects/junkin-electric/",
    "/projects/cadence/",
    "/projects/idle-slayer-companion/",
]
home_markup = route_file("/").read_text(encoding="utf-8")
featured_positions = [home_markup.find(f'href="{path}"') for path in featured_paths]
check(all(position >= 0 for position in featured_positions), "Homepage is missing an intended featured project")
check(featured_positions == sorted(featured_positions), "Homepage featured projects are in the wrong order")
for project in projects:
    if f"/projects/{project['slug']}/" not in featured_paths:
        continue
    check(project["visual"] == "screenshot", f"Featured project {project['title']} must use a real screenshot")
    screenshot = project.get("screenshot", {})
    check(
        bool(screenshot.get("path")) and f'src="{screenshot.get("path")}"' in home_markup,
        f"Homepage is missing {project['title']} screenshot",
    )

not_found_path = DIST / "404.html"
check(not_found_path.is_file(), "Missing 404.html")
if not_found_path.is_file():
    not_found = not_found_path.read_text(encoding="utf-8")
    check('name="robots" content="noindex"' in not_found, "404 page must be noindex")
    check('aria-current="page"' not in not_found, "404 page must not mark a navigation item current")
    check("Browse projects" in not_found, "404 page must include a Projects action")
    check(
        'data-umami-event="404-recovery-click"' in not_found,
        "404 page must track recovery actions",
    )

sitemap_path = DIST / "sitemap.xml"
check(sitemap_path.is_file(), "Missing sitemap.xml")
if sitemap_path.is_file():
    sitemap = ET.parse(sitemap_path).getroot()
    namespace = {"sitemap": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    sitemap_urls = {
        element.text
        for element in sitemap.findall("sitemap:url/sitemap:loc", namespace)
        if element.text
    }
    expected_urls = {f"{PRODUCTION_ORIGIN}{route}" for route in public_routes}
    expected_urls -= {f"{PRODUCTION_ORIGIN}/utilities/{u['slug']}/" for u in utilities if u["status"] == "Preview"}
    check(sitemap_urls == expected_urls, "Sitemap URLs do not match the complete public route set")
    entries = sitemap.findall("sitemap:url", namespace)
    check(len(entries) == len(sitemap_urls), "Duplicate or empty URLs in sitemap")
    check_discovery(expected_urls, {
        item.findtext("sitemap:loc", namespaces=namespace): item.findtext("sitemap:lastmod", namespaces=namespace)
        for item in entries
    })
    check(
        f"{PRODUCTION_ORIGIN}/utilities/screen-cut-calculator/" not in sitemap_urls,
        "Sitemap must not expose the unlisted Screen Cut Calculator",
    )

robots_path = DIST / "robots.txt"
check(robots_path.is_file(), "Missing robots.txt")
if robots_path.is_file():
    robots = robots_path.read_text(encoding="utf-8")
    check(
        "screen-cut-calculator" not in robots,
        "robots.txt must allow crawlers to read the Screen Cut Calculator noindex directive",
    )

favicon_path = DIST / "favicon.ico"
check(favicon_path.is_file(), "Missing root fallback favicon")
if favicon_path.is_file():
    with Image.open(favicon_path) as icon:
        check(icon.format == "ICO", "Root favicon must be an ICO file")
        if icon.format == "ICO":
            for side in (16, 32, 48, 64):
                size = (side, side)
                check(size in icon.ico.sizes() and icon.ico.getimage(size).size == size,
                      f"Missing or invalid favicon frame at {side}px")

manifest_path = DIST / "site.webmanifest"
check(manifest_path.is_file(), "Missing site.webmanifest")
if manifest_path.is_file():
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    check(manifest.get("icons", [{}])[0].get("sizes") == "any", "SVG manifest icon must use sizes=any")

radius_manifest_path = DIST / "utilities" / "radius-map" / "manifest.webmanifest"
check(radius_manifest_path.is_file(), "Missing Radius Map manifest")
if radius_manifest_path.is_file():
    radius_manifest = json.loads(radius_manifest_path.read_text(encoding="utf-8"))
    for field in ["id", "start_url", "scope"]:
        check(radius_manifest.get(field) == "/utilities/radius-map/", f"Radius Map manifest has the wrong {field}")
    check(radius_manifest.get("display") == "standalone", "Radius Map manifest must be installable")

radius_worker_path = DIST / "utilities" / "radius-map" / "sw.js"
check(radius_worker_path.is_file(), "Missing Radius Map service worker")
if radius_worker_path.is_file():
    radius_worker = radius_worker_path.read_text(encoding="utf-8")
    for behavior in [
        'const APP_PATH = "/utilities/radius-map/"',
        'url.pathname.startsWith("/api/v1/")',
        'const PUBLIC_SHELL = new Set(PRECACHE_URLS)',
        'url.origin !== self.location.origin',
        'url.pathname.startsWith(APP_PATH + "api/")',
        '.match(APP_PATH)',
    ]:
        check(behavior in radius_worker, f"Radius Map service worker is missing behavior: {behavior}")

radius_icon_directory = DIST / "utilities" / "radius-map" / "icons"
for filename, size in [
    ("icon-192.png", (192, 192)),
    ("icon-512.png", (512, 512)),
    ("icon-maskable-512.png", (512, 512)),
    ("apple-touch-icon.png", (180, 180)),
]:
    icon_path = radius_icon_directory / filename
    check(icon_path.is_file(), f"Missing Radius Map icon: {filename}")
    if icon_path.is_file():
        with Image.open(icon_path) as image:
            check(image.size == size, f"Radius Map icon has the wrong size: {filename}")

htaccess_path = DIST / ".htaccess"
check(htaccess_path.is_file(), "Missing .htaccess")
if htaccess_path.is_file():
    htaccess = htaccess_path.read_text(encoding="utf-8")
    for directive in [
        "RewriteEngine On",
        "RewriteCond %{REQUEST_URI} !^/utilities/idle-slayer-companion/ [NC]",
        "https://austingarrod.ca%{REQUEST_URI}",
        "Strict-Transport-Security",
        "application/manifest+json",
        "application/json",
        "max-age=3600, must-revalidate",
        "deployment-manifest.json",
        "no-store",
        "frame-ancestors 'self' https://analytics.garrod.house",
        "Header unset X-Frame-Options",
    ]:
        check(directive in htaccess, f".htaccess is missing required deployment directive: {directive}")

radius_htaccess_path = DIST / "utilities" / "radius-map" / ".htaccess"
check(radius_htaccess_path.is_file(), "Missing Radius Map .htaccess")
if radius_htaccess_path.is_file():
    radius_htaccess = radius_htaccess_path.read_text(encoding="utf-8")
    for directive in [
        "geolocation=(self)",
        "https://tile.openstreetmap.org",
        "Service-Worker-Allowed",
        "/utilities/radius-map/",
        "frame-ancestors 'self' https://analytics.garrod.house",
    ]:
        check(directive in radius_htaccess, f"Radius Map .htaccess is missing: {directive}")

for config, filename in [
    (".htaccess", "contact.php"),
    ("utilities/diskglint/api/.htaccess", "releases.php"),
    ("utilities/radius-map/api/.htaccess", "geocode.php"),
    ("utilities/pokedex-binder/api/.htaccess", "binder.php"),
    ("utilities/pokedex-binder/api/.htaccess", "reports.php"),
    ("utilities/pokemon-binder/api/.htaccess", "market.php"),
    ("utilities/pokemon-binder/api/.htaccess", "offers.php"),
]:
    config_path = DIST / config
    handler = f'<Files "{filename}">\n  SetHandler application/x-httpd-alt-php84___lsphp\n</Files>'
    check(
        config_path.is_file() and handler in config_path.read_text(encoding="utf-8"),
        f"Missing scoped HostPapa PHP 8.4 handler for {filename} in {config}",
    )

pricing_api = DIST / "utilities/pokemon-binder/api"
for filename in ("market.php", "offers.php", "_market.php", "_offers.php"):
    check((pricing_api / filename).is_file(), f"Missing Pokémon Binder pricing file {filename}")
if (pricing_api / ".htaccess").is_file():
    check('^_.*\\.php$">\n  Require all denied' in (pricing_api / ".htaccess").read_text(encoding="utf-8"),
          "Pokémon Binder pricing helpers must be private")

geocode_path = DIST / "utilities" / "radius-map" / "api" / "geocode.php"
check(geocode_path.is_file(), "Missing Radius Map PHP geocoder")
if geocode_path.is_file():
    geocode = geocode_path.read_text(encoding="utf-8")
    for behavior in [
        "NOMINATIM_SEARCH_URL",
        "ini_set('serialize_precision', '-1')",
        "MIN_UPSTREAM_INTERVAL_MICROSECONDS",
        "flock",
        "hash('sha256'",
        "User-Agent: AustinGarrodRadiusMap",
        "count($results) === 5",
        "round($latitude, 7)",
    ]:
        check(behavior in geocode, f"Radius Map geocoder is missing expected behavior: {behavior}")
    check("respond(" not in geocode, "Radius Map geocoder contains an undefined response helper")

contact_path = DIST / "contact.php"
check(contact_path.is_file(), "Missing contact.php")
if contact_path.is_file():
    contact = contact_path.read_text(encoding="utf-8")
    for behavior in [
        "rate_limit_exceeded",
        "FILTER_VALIDATE_EMAIL",
        "flock",
        "$sender = 'austin@austingarrod.ca'",
        "'-f' . $sender",
        "mail(",
    ]:
        check(behavior in contact, f"contact.php is missing expected behavior: {behavior}")

og_path = DIST / "og-image.png"
check(og_path.is_file(), "Missing og-image.png")
if og_path.is_file():
    with Image.open(og_path) as image:
        check(image.size == (1200, 630), "Open Graph image must be 1200x630")

radius_og_path = DIST / "utilities" / "radius-map" / "og.png"
check(radius_og_path.is_file(), "Missing Radius Map Open Graph image")
if radius_og_path.is_file():
    with Image.open(radius_og_path) as image:
        check(image.size == (1731, 909), "Radius Map Open Graph image must be 1731x909")

resume_path = DIST / "austin-garrod-resume.pdf"
check(resume_path.is_file(), "Missing resume PDF")
if resume_path.is_file():
    reader = PdfReader(str(resume_path))
    check(len(reader.pages) == 1, "Resume PDF must remain one page")
    check(str(reader.trailer["/Root"].get("/Lang")) == "en-CA", "Resume PDF must declare en-CA")
    metadata = reader.metadata or {}
    check(metadata.get("/Title") == "Austin Garrod Resume", "Resume PDF title metadata is incorrect")
    check(bool(metadata.get("/Subject")), "Resume PDF subject metadata is missing")
    font_resources = reader.pages[0]["/Resources"].get("/Font", {})
    embedded_font_names = []
    unembedded_font_names = []
    for font_reference in font_resources.values():
        font = font_reference.get_object()
        candidates = [font]
        candidates.extend(reference.get_object() for reference in font.get("/DescendantFonts", []))
        embedded = False
        for candidate in candidates:
            descriptor_reference = candidate.get("/FontDescriptor")
            if not descriptor_reference:
                continue
            descriptor = descriptor_reference.get_object()
            if any(key in descriptor for key in ["/FontFile", "/FontFile2", "/FontFile3"]):
                embedded = True
                break
        font_name = str(font.get("/BaseFont", "unknown"))
        (embedded_font_names if embedded else unembedded_font_names).append(font_name)
    check(any("Inter-Regular" in name for name in embedded_font_names), "Resume PDF must embed Inter Regular")
    check(any("Inter-Bold" in name for name in embedded_font_names), "Resume PDF must embed Inter Bold")
    check(not unembedded_font_names, f"Resume PDF contains unembedded fonts: {unembedded_font_names}")
    resume_links = set()
    for page in reader.pages:
        for annotation_reference in page.get("/Annots", []):
            annotation = annotation_reference.get_object()
            action = annotation.get("/A")
            if action and action.get("/URI"):
                resume_links.add(str(action["/URI"]))
    expected_resume_links = {
        "mailto:austin.r.garrod@gmail.com",
        "https://austingarrod.ca/",
        "https://github.com/AustinGarrod",
        "https://www.linkedin.com/in/austingarrod",
    }
    check(expected_resume_links.issubset(resume_links), "Resume PDF is missing one or more contact hyperlinks")
    resume_text = "\n".join(page.extract_text() or "" for page in reader.pages)
    for stale_phrase in ["at-risk people", "major retail brands", "worldwide Shopify", "Kids TV Controller"]:
        check(stale_phrase not in resume_text, f"Resume PDF still contains stale or risky copy: {stale_phrase}")
    check("Honour Our Veterans Banner Platform" in resume_text, "Resume PDF must feature public civic work")
    check("Permanent full-time" in resume_text, "Resume PDF must clarify verified permanent employment")
    check(
        "Freelance; concurrent with teaching from May 2018" in resume_text,
        "Resume PDF must clarify the verified freelance and teaching overlap",
    )

for required in [
    "api/v1/mcp.php",
    "api/v1/_mcp-data/.htaccess",
    "api/v1/_mcp-data/companion-reset-rules.json",
    "api/v1/_mcp-data/wiki-priorities.json",
    "utilities/agent-inbox/manifest.webmanifest", "utilities/agent-inbox/sw.js",
    "utilities/agent-inbox/icon-192.png", "utilities/agent-inbox/icon-512.png",
    "account/assistant-skills/agent-inbox-helper.zip", "api/v1/_mcp-data/agent-inbox.md",
    "api/v1/inbox.php", "api/v1/_inbox.php", "api/v1/_inbox-push.php", "api/v1/_inbox-verify.php", "api/v1/_inbox-api.php",
    "api/v1/_mcp-vendor/.htaccess",
    "api/v1/_mcp-vendor/autoload.php",
]:
    check((DIST / required).is_file(), f"Missing utility MCP release file {required}")

helper_zip = DIST / "account/assistant-skills/agent-inbox-helper.zip"
if helper_zip.is_file():
    with ZipFile(helper_zip) as archive:
        entries = ["agent-inbox.cjs", "README.md", "Pair on Windows.cmd"]
        check(archive.namelist() == entries, "Unexpected files in Agent Inbox helper")
        for entry in entries:
            check(entry in archive.namelist() and archive.read(entry) == (ROOT / "tmp/inbox-helper" / entry).read_bytes(),
                  f"Bundled Agent Inbox helper differs from the build for {entry}")

for name in ("pokedex-binder", "idle-slayer-companion", "agent-inbox"):
    source = ROOT / "plugins" / name
    skill = f"{name}/SKILL.md"
    for filename, bundle_source, entries in (
        (f"{name}.zip", source / "skills", [skill]),
        (f"{name}-plugin.zip", source, [".claude-plugin/plugin.json", ".mcp.json", f"skills/{skill}"]),
    ):
        bundle = DIST / "account" / "assistant-skills" / filename
        check(bundle.is_file(), f"Missing utility assistant ZIP {filename}")
        if bundle.is_file():
            with ZipFile(bundle) as archive:
                check(archive.namelist() == entries, f"Unexpected files in {filename}")
                for entry in entries:
                    check(entry in archive.namelist() and archive.read(entry) == (bundle_source / entry).read_bytes(),
                          f"{entry} in {filename} differs from its plugin source")

for required in ["reporting/bootstrap.php", "reporting/build.php", "reporting/vendor/autoload.php", "reporting/.htaccess", "utilities/pokedex-binder/api/reports.php",
                 "api/v1/binder-share.php", "api/v1/_binder-shares.php", "utilities/pokemon-binder/shared/.htaccess"]:
    check((DIST / required).is_file(), f"Missing PHP reporting deployment file: {required}")
for config in [DIST / ".htaccess", DIST / "utilities/radius-map/.htaccess"]:
    check("https://reports.garrod.house" in config.read_text(encoding="utf-8"), f"Reporting is blocked by CSP in {config}")

if failures:
    print("Deployment verification failed:")
    for failure in failures:
        print(f"- {failure}")
    sys.exit(1)

print(
    f"Verified {len(routes)} routes, {len(projects)} projects, the deployment manifest and headers, "
    "Open Graph artwork, and the one-page resume asset."
)
