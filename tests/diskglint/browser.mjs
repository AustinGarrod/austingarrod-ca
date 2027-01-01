import { chromium, expect } from "@playwright/test";

// Run against the local assembled site. Never request GitHub or download a binary.
const origin = "http://127.0.0.1:" + Number(process.env.PORT || 4321);
const path = "/utilities/diskglint/";
const repo = "https://github.com/AustinGarrod/diskglint";
const guide = repo + "/blob/main/docs/guide.md#";
const asset = (file, bytes) => ({ url: repo + "/releases/download/" + file, bytes });
const windows = {
  version: "1.2.0",
  download: asset("v1.2.0/Diskglint-1.2.0-windows-x64-setup.exe", 7920588),
  portable: asset("v1.2.0/Diskglint-1.2.0-windows-x64-portable.zip", 7677633),
  checksum: asset("v1.2.0/SHA256SUMS.txt", 213),
};
const macos = {
  version: "1.1.0",
  download: asset("macos-v1.1.0/Diskglint-1.1.0-macos-universal.zip", 14086884),
  checksum: asset("macos-v1.1.0/Diskglint-1.1.0-macos-universal.zip.sha256", 102),
};
const browser = await chromium.launch();
try {
  for (const width of [1440, 768, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 840 }, serviceWorkers: "block" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let result = { json: { windows, macos, stale: false } };
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === path + "api/releases.php") return route.fulfill(result);
      return route.continue();
    });
    await page.goto(origin + "/utilities/");
    const card = page.locator("#diskglint");
    await expect(card).toContainText("185 ms on Windows 11");
    await expect(card.getByRole("link", { name: "Diskglint", exact: true })).toHaveAttribute("href", path);
    await card.getByRole("link", { name: "View Diskglint" }).click();
    await expect(page).toHaveURL(origin + path);
    const win = page.getByRole("link", { name: "Download for Windows" });
    const mac = page.getByRole("link", { name: "Download for macOS" });
    await expect(win).toHaveAttribute("href", windows.download.url);
    await expect(mac).toHaveAttribute("href", macos.download.url);
    // The newer Windows download must not change which version was benchmarked.
    const benchmark = page.locator(".benchmark");
    await expect(benchmark).toContainText("1 million small files in 185 ms");
    await expect(benchmark).toContainText("Diskglint 1.1.0 was 2.32× as fast as WinDirStat 2.9.3 (429 ms)");
    await expect(benchmark).toContainText("10 warm NTFS folder scans on one Windows 11 PC");
    await expect(page.getByRole("link", { name: "Benchmarks" })).toHaveAttribute(
      "href", /^https:\/\/github\.com\/AustinGarrod\/diskglint\/blob\/[a-f0-9]{40}\/docs\/windirstat\.md$/
    );
    await expect(win).toHaveAttribute("data-umami-event", "file-download");
    await expect(mac).toHaveAttribute("data-umami-event-file", "Diskglint-1.1.0-macos-universal.zip");
    await expect(page.getByRole("link", { name: "Portable ZIP" })).toHaveAttribute("href", windows.portable.url);
    for (const [platform, release] of Object.entries({ windows, macos })) {
      const section = page.locator(`[data-platform="${platform}"]`);
      await expect(section.locator("[data-version]")).toContainText(release.version);
      await expect(section.locator("[data-size]")).toContainText(platform === "windows" ? "7.9 MB" : "14.1 MB");
      await expect(section.locator("[data-package=checksum]")).toHaveAttribute("href", release.checksum.url);
    }
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const preview = page.locator("[data-scan-preview]");
    await preview.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(preview).toBeFocused();
    if (width < 760) {
      await page.locator(".menu-toggle").click();
      await expect(page.locator("#mobile-nav")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator("#mobile-nav")).toBeHidden();
    }
    await page.getByRole("link", { name: "All utilities" }).click();
    await expect(page).toHaveURL(origin + "/utilities/#diskglint");
    await expect(card).toBeInViewport();
    await expect.poll(() => card.evaluate(el => el.getBoundingClientRect().top >= document.querySelector(".site-header").getBoundingClientRect().bottom)).toBe(true);

    result = { json: { windows: { ...windows, portable: null }, stale: true } };
    await page.goto(origin + path);
    await expect(win).toHaveAttribute("href", windows.download.url);
    await expect(page.getByText(/Last known release/)).toBeVisible();
    await expect(page.getByText("Portable ZIP")).toBeHidden();
    await expect(mac).toHaveAttribute("href", guide + "macos-13-or-later");

    result = { json: { windows: { ...windows, download: { url: "https://example.org/app.exe", bytes: 1 } }, macos } };
    await page.reload();
    await expect(mac).toHaveAttribute("href", macos.download.url);
    await expect(win).toHaveAttribute("href", guide + "windows-x64");
    await expect(win).toHaveAttribute("data-umami-event", "outbound-link-click");
    await expect(page.getByText("Portable ZIP")).toBeHidden();

    result = { status: 503, json: { error: "Unavailable" } };
    await page.reload({ waitUntil: "networkidle" });
    await expect(win).toHaveAttribute("href", guide + "windows-x64");
    await expect(mac).toHaveAttribute("href", guide + "macos-13-or-later");
    await expect(page.locator("[data-package=checksum]:visible")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
  }
  const plain = await browser.newPage({ javaScriptEnabled: false });
  await plain.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await plain.goto(origin + path);
  await expect(plain.getByRole("link", { name: "Download for Windows" })).toHaveAttribute("href", guide + "windows-x64");
  await expect(plain.getByRole("link", { name: "Download for macOS" })).toHaveAttribute("href", guide + "macos-13-or-later");
  await expect(plain.locator("[data-scan-preview]")).toHaveAttribute("href", path + "sample-scan.png");
  console.log("Diskglint browser checks passed at four widths, including keyboard, partial releases and static links.");
} finally {
  await browser.close();
}
