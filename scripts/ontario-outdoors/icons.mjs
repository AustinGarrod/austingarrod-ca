import sharp from "sharp";
import { resolve } from "node:path";
const icons = resolve(import.meta.dirname, "../../public/utilities/ontario-outdoors/icons");
for (const [name, size] of [
  ["icon-192", 192],
  ["icon-512", 512],
  ["apple-touch-icon", 180],
  ["icon-maskable-512", 512],
]) {
  const maskable = name.includes("maskable");
  const edge = maskable ? 36 : 0;
  await sharp(resolve(icons, "outdoors.svg"))
    .resize(size - 2 * edge)
    .extend({ left: edge, top: edge, right: edge, bottom: edge, background: "#003b37" })
    .png()
    .toFile(resolve(icons, name + ".png"));
}
