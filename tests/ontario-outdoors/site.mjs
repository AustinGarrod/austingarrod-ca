import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, resolve, sep } from "node:path";

export const origin = "http://127.0.0.1:4321";
export const app = "/utilities/ontario-outdoors/";
const built = resolve("dist");
const text = (name) => readFileSync(resolve(built, "." + name), "utf8");
const policy = text(app + ".htaccess").match(/Content-Security-Policy "([^"]+)"/)[1];

export function fixtures(nativeTerrain = false) {
  mkdirSync("tmp", { recursive: true });
  const folder = mkdtempSync(resolve("tmp/outdoors-browser-"));
  writeFileSync(resolve(folder, "fixture"), "local testing");
  const php = (body) =>
    execFileSync("php", ["tests/ontario-outdoors/browser.php", basename(folder)], {
      encoding: "utf8",
      input: JSON.stringify(body),
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });
  const terrain = JSON.parse(
    execFileSync(
      "python",
      ["-B", "tests/ontario-outdoors/fixture_tiles.py", folder, ...(nativeTerrain ? ["--native"] : [])],
      { encoding: "utf8", windowsHide: true },
    ),
  );
  const documents = new Map();
  const writes = [],
    requests = [],
    errors = [];
  const adminApps = [...text("/account/admin/index.html").matchAll(/data-admin-app="([^"]+)"/g)].map(
    (m) => m[1],
  );
  assert(adminApps.includes("ontario-outdoors"), "Missing the Ontario Hunting & Fishing Map admin totals");
  const state = {
    user: null,
    offline: false,
    guide: false,
    terrain: false,
    writes,
    requests,
    errors,
    documents,
    generated: terrain.packs[0].minZoom === 9,
    change: (source, activity) => JSON.parse(php({ action: "simulate-change", source, activity })),
    status: (activity) => JSON.parse(php({ action: "notice", activity })),
    dispose: () => {
      assert.equal(resolve(folder, ".."), resolve("tmp"));
      assert.match(basename(folder), /^outdoors-browser-\w{6}$/);
      rmSync(folder, { force: true, recursive: true });
    },
  };
  const flags = { enabled: true, migrationEnabled: true, csrfToken: "browser-session-fixture" };
  const notice = JSON.parse(php({ action: "initialize" }));
  const fishing = JSON.parse(php({ action: "initialize", activity: "fishing" }));
  assert.equal(notice.checks["turkey"].approved, true);
  assert.equal(fishing.checks["fmz-17"].approved, true);
  async function api(r, url) {
    const request = r.request();
    if (url.pathname === "/api/v1/outdoors.php") {
      if (!state.guide) return r.fulfill({ json: { error: { code: "outdoors_unavailable" } }, status: 503 });
      const hash = url.searchParams.get("release");
      const activity = url.searchParams.get("activity") ?? "hunting";
      if (state.guide === "pending" && !hash) {
        const pending = structuredClone(activity === "fishing" ? fishing : notice);
        for (const check of Object.values(pending.checks)) {
          Object.assign(check, { pending: true, previouslyReviewed: false, approved: false });
        }
        return r.fulfill({ json: pending });
      }
      return r.fulfill({
        contentType: "application/json",
        body: php(hash ? { action: "release", hash, activity } : { action: "notice", activity }),
      });
    }
    if (url.pathname === "/api/v1/auth.php") return r.fulfill({ json: { ...flags, user: state.user } });
    if (!state.user) return r.fulfill({ status: 401, json: { error: { code: "signed_out" } } });
    assert.equal(request.headers()["x-account-id"], state.user.id);
    const data = request.postDataJSON();
    if (request.method() === "POST") assert.equal(request.headers()["x-csrf-token"], flags.csrfToken);
    if (url.pathname === "/api/v1/admin.php") {
      if (data.action === "overview") {
        const apps = Object.fromEntries(
          adminApps.map((k) => [k, { accounts: 0, saves: 0, recentlySynced: 0 }]),
        );
        return r.fulfill({ json: { apps, accounts: 0, newAccounts: 0, signedIn: 0, saves: 0 } });
      }
      if (data.action === "users") return r.fulfill({ json: { users: [], next: null } });
      if (data.action.startsWith("outdoors-"))
        return r.fulfill({ contentType: "application/json", body: php(data) });
      return r.fulfill({ json: {} });
    }
    if (url.pathname === "/api/v1/sync.php") {
      const action = url.searchParams.get("action"),
        id = state.user.id;
      if (action === "read") {
        assert.equal(url.searchParams.get("app"), "ontario-outdoors");
        assert.equal(url.searchParams.get("document"), "library");
        return r.fulfill({ json: { document: documents.get(id) ?? null } });
      }
      assert.equal(action, "write");
      assert.equal(data.app, "ontario-outdoors");
      assert.equal(data.document, "library");
      assert.equal(data.baseRevision, documents.get(id)?.revision ?? 0);
      const document = {
        resourceId: "outdoors-fixture",
        app: data.app,
        document: data.document,
        state: data.state,
        schemaVersion: data.schemaVersion,
        revision: data.baseRevision + 1,
        acknowledgedSequence: data.mutationSequence,
      };
      writes.push({ id, ...data });
      documents.set(id, document);
      return r.fulfill({ json: { document } });
    }
    return r.fulfill({ json: {} });
  }
  async function route(r) {
    const req = r.request(),
      url = new URL(req.url());
    requests.push(url.href);
    if (state.offline || url.origin !== origin) return r.abort("internetdisconnected");
    if (url.pathname.startsWith("/api/")) return api(r, url);
    if (state.terrain && url.pathname === app + "maps.json") return r.fulfill({ json: terrain });
    if (url.pathname.startsWith("/ontario-map-files/")) {
      const pack = terrain.packs.find((p) => url.pathname === "/ontario-map-files/" + p.sha256 + ".pmtiles");
      assert(pack && state.terrain);
      assert.equal(req.headers().range, "bytes=0-" + (pack.bytes - 1));
      return r.fulfill({
        status: 206,
        headers: { "Content-Range": "bytes 0-" + (pack.bytes - 1) + "/" + pack.bytes },
        contentType: "application/vnd.pmtiles",
        body: readFileSync(resolve(folder, pack.sha256 + ".pmtiles")),
      });
    }
    const path = url.pathname.endsWith("/") ? url.pathname + "index.html" : url.pathname;
    const file = resolve(built, "." + decodeURIComponent(path));
    assert(file.startsWith(built + sep));
    const headers = { "Cache-Control": "no-store" };
    if (path.startsWith(app)) headers["Content-Security-Policy"] = policy;
    try {
      return await r.fulfill({ path: file, headers });
    } catch {
      return r.fulfill({ status: 404, body: "Missing asset" });
    }
  }
  state.attach = async (context) => {
    await context.route("**/*", async (r) => {
      try {
        return await route(r);
      } catch (e) {
        errors.push(String(e).slice(0, 550));
        await r.abort().catch(() => {});
      }
    });
    context.on("page", (p) => {
      p.on("pageerror", (e) => errors.push("Page error " + String(e).slice(0, 320)));
      p.on("console", (m) => {
        if (m.type() === "error" && /security policy|map error|unhandled|refused/i.test(m.text()))
          errors.push(m.text().slice(0, 390));
      });
    });
  };
  return state;
}
