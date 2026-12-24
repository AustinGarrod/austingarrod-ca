import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

await mkdir("tmp/inbox-helper", { recursive: true });
await build({
  entryPoints: ["apps/agent-inbox-helper/index.mjs"],
  platform: "node",
  target: "node24",
  bundle: true,
  format: "cjs",
  define: {
    INBOX_PAIR_WINDOW: JSON.stringify(await readFile("apps/agent-inbox-helper/pair-window.ps1", "utf8")),
  },
  legalComments: "eof",
  outfile: "tmp/inbox-helper/agent-inbox.cjs",
});
const dir = "dist/utilities/agent-inbox";
await mkdir(dir, { recursive: true });
for (const size of [192, 512]) {
  const icon = await sharp("public/utilities/agent-inbox/icon.svg", { density: 512 })
    .resize(size)
    .png()
    .toBuffer();
  await writeFile(dir + "/icon-" + size + ".png", icon);
}
