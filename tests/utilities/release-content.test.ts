import { describe, expect, it } from "vitest";
import { preloadEntryImports, releaseContentHash } from "../../scripts/utility-release-content.mts";

describe("utility startup modules", () => {
  it("preloads only bundled static imports, once, in stable order", () => {
    const html = '<head><script type="module" src="/_astro/base.js"></script></head>' +
      '<body><script src="/_astro/map.js" type="module"></script></body>';
    const assets = new Map([
      ["_astro/base.js", "import './shared.js';"],
      ["_astro/map.js", `import { f } from "./shared.js"; import "./draw.js";
        import "https://example.org/external.js"; import "./absent.js"; import("./later.js");`],
      ["_astro/shared.js", ""],
      ["_astro/draw.js", ""],
      ["_astro/later.js", ""],
    ]);
    expect(preloadEntryImports(html, assets)).toBe(html.replace("</head>",
      '<link rel="modulepreload" href="/_astro/draw.js"><link rel="modulepreload" href="/_astro/shared.js"></head>'));
  });
});

function identity(suffix: string, reporting: string, appCode = "start()", content = "catalog one") {
  const entry = `_astro/entry.${suffix}.js`;
  const shared = `_astro/shared.${suffix}.js`;
  const assets = new Map([
    ["index.html", `<script type="module" src="/${entry}"></script>`],
    [entry, `import './shared.${suffix}.js';${appCode}`],
    [shared, `configure({release:'${reporting}'})`],
    ["catalog.json", content],
  ]);
  return releaseContentHash(assets, assets.keys(), [reporting]);
}

describe("utility release identity", () => {
  it("ignores reporting metadata and the resulting chunk names", () => {
    expect(identity("abc12345", "reporting-a")).toBe(identity("efg67890", "reporting-b"));
  });

  it("versions app code and catalog changes independently of reporting metadata", () => {
    const original = identity("abc12345", "reporting-a");
    expect(identity("efg67890", "reporting-b", "start(42)")).not.toBe(original);
    expect(identity("efg67890", "reporting-b", undefined, "catalog two")).not.toBe(original);
  });
});
