/**
 * Encode a MapLibre glyph range from the site's font in the browser. No font service
 * or tile coordinate is involved. Metrics use the GL 24 px em and 3 px glyph border.
 */
const enc = new TextEncoder();
const border = 3;
const varint = (n: number) => {
  const bytes: number[] = [];
  while (n >= 128) {
    bytes.push(128 | (n & 127));
    n >>>= 7;
  }
  return [...bytes, n];
};
const sint = (n: number) => varint(n >= 0 ? 2 * n : -2 * n - 1);
function field(key: number, bytes: number[] | Uint8Array) {
  return [(key << 3) | 2, ...varint(bytes.length), ...bytes];
}

// Two chamfer passes approximate distance to the nearest antialiased outline.
// A positive value is outside the character, a negative one is inside.
function distances(alpha: Uint8ClampedArray, w: number, h: number, ink: boolean) {
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) {
    const a = alpha[4 * i + 3] / 255;
    const coverage = ink ? a : 1 - a;
    d[i] = coverage === 0 ? 20 : Math.max(0, 0.5 - coverage);
  }
  function pass(step: number) {
    for (let y = step === 1 ? 0 : h - 1; y >= 0 && y < h; y += step) {
      for (let x = step === 1 ? 0 : w - 1; x >= 0 && x < w; x += step) {
        const i = y * w + x;
        if (d[i] === 0) continue;
        const left = x - step >= 0 && x - step < w,
          right = x + step >= 0 && x + step < w;
        if (left) d[i] = Math.min(d[i], d[i - step] + 1);
        if (y - step < 0 || y - step >= h) continue;
        const prev = i - step * w;
        d[i] = Math.min(
          d[i],
          d[prev] + 1,
          left ? d[prev - step] + Math.SQRT2 : 20,
          right ? d[prev + step] + Math.SQRT2 : 20,
        );
      }
    }
  }
  pass(1);
  pass(-1);
  return d;
}
function glyph(ctx: CanvasRenderingContext2D, code: number) {
  const s = String.fromCodePoint(code);
  const m = ctx.measureText(s);
  const left = -Math.ceil(m.actualBoundingBoxLeft),
    top = Math.ceil(m.actualBoundingBoxAscent);
  const width = Math.max(0, Math.min(85, Math.ceil(m.actualBoundingBoxRight) - left));
  const height = Math.max(0, Math.min(85, top + Math.ceil(m.actualBoundingBoxDescent)));
  const w = width + 2 * border,
    h = height + 2 * border;
  ctx.clearRect(0, 0, 96, 96);
  ctx.fillText(s, border - left, border + top);
  const raw = ctx.getImageData(0, 0, w, h).data;
  const outside = distances(raw, w, h, true),
    inside = distances(raw, w, h, false);
  const bitmap = new Uint8Array(w * h);
  for (let i = 0; i < bitmap.length; i++) {
    bitmap[i] = Math.max(0, Math.min(255, Math.round(255 * (0.75 - (outside[i] - inside[i]) / 8))));
  }
  return field(3, [
    8,
    ...varint(code),
    ...field(2, bitmap),
    24,
    ...varint(width),
    32,
    ...varint(height),
    40,
    ...sint(left),
    48,
    ...sint(top - 27),
    56,
    ...varint(Math.round(m.width)),
  ]);
}
const ranges = new Map<number, Promise<ArrayBuffer>>();
async function encode(start: number) {
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  ctx.canvas.width = 96;
  ctx.canvas.height = 96;
  await document.fonts.load("550 24px Inter").catch(() => []);
  ctx.font = "550 24px Inter, Arial, sans-serif";
  ctx.textBaseline = "alphabetic";
  const body = [...field(1, enc.encode("Inter")), ...field(2, enc.encode(start + "-" + (start + 255)))];
  for (let code = start; code < start + 256; code++) {
    if (code < 32 || (code >= 127 && code < 160) || (code >= 0xd800 && code <= 0xdfff)) continue;
    body.push(...glyph(ctx, code));
  }
  return new Uint8Array(field(1, body)).buffer;
}
export async function localLabels({ url }: { url: string }) {
  const match = /\/(\d+)-(\d+)\.pbf$/.exec(url);
  if (!match || +match[1] % 256 || +match[1] + 255 !== +match[2] || +match[2] > 65535)
    throw new Error("Invalid map glyph range.");
  const start = +match[1];
  if (!ranges.has(start)) ranges.set(start, encode(start));
  return { data: (await ranges.get(start)!).slice(0) };
}
