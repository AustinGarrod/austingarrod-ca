import { join } from "node:path";
import type { APIRoute } from "astro";
import sharp from "sharp";

// Browsers and crawlers also request /favicon.ico directly. Keep the SVG as
// the single source of the mark and package its PNG sizes in a static ICO.
const sizes = [16, 32, 48, 64];

export const GET: APIRoute = async () => {
  const source = sharp(join(process.cwd(), "public", "favicon.svg"));
  const images = await Promise.all(sizes.map((size) =>
    source.clone().resize(size, size).ensureAlpha().png().toBuffer()
  ));

  // ICONDIR is 6 bytes, followed by one 16-byte ICONDIRENTRY per image.
  const directory = Buffer.alloc(6 + images.length * 16);
  directory.writeUInt16LE(1, 2); // Icon
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  images.forEach((image, index) => {
    const entry = 6 + index * 16;
    directory[entry] = directory[entry + 1] = sizes[index];
    directory.writeUInt16LE(1, entry + 4); // Colour planes
    directory.writeUInt16LE(32, entry + 6); // RGBA
    directory.writeUInt32LE(image.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  });

  return new Response(new Uint8Array(Buffer.concat([directory, ...images])), {
    headers: { "Content-Type": "image/vnd.microsoft.icon" }
  });
};
