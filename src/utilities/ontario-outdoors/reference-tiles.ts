import roads from "./roads.json";
import trails from "./trails.json";
import relief from "./relief.json";
import type { Point } from "./model";
import type { TileArchive } from "./map";

export const roadInfo = roads;
export const trailInfo = trails;
export const reliefInfo = relief;
export type LineInfo = typeof roads | typeof trails | typeof relief;
export const trailKeys: Record<string, string> = {
  trail: "Trail",
  "on-road": "On road",
  paddling: "Paddling",
  portage: "Portage",
};
export const trailColours: Record<string, string> = {
  trail: "#a45115",
  "on-road": "#883550",
  paddling: "#21518a",
  portage: "#733383",
};

export function openLines(data: ArrayBuffer, info: LineInfo): TileArchive | undefined {
  if (!window.pmtiles || !window.DecompressionStream || data.byteLength !== info.bytes) return;
  return new window.pmtiles.PMTiles({
    getKey: () => info.sha256,
    async getBytes(offset: number, length: number, signal?: AbortSignal) {
      signal?.throwIfAborted();
      return { data: data.slice(offset, offset + length), etag: info.sha256 };
    },
  });
}

// Decode the geometry and labels emitted by roads.py, trails.py and relief.py.
// The same immutable archive is used in WebGL and the canvas fallback.
type Part = { record: number; path: Path2D; kind: string; name?: string; start?: Point };
function lines(data: Uint8Array | ArrayBuffer) {
  const bytes = new Uint8Array(data);
  let pos = 0;
  function value() {
    let n = 0;
    for (let bits = 0; bits < 32 && pos < bytes.length; bits += 7) {
      const b = bytes[pos++];
      n += (b & 127) * 2 ** bits;
      if (b < 128) return n;
    }
    throw new Error("Invalid line data.");
  }
  function tag(id: number) {
    if (value() !== id) throw new Error("Unexpected field.");
  }
  function end() {
    const len = value();
    if (pos + len > bytes.length) throw new Error("Incomplete map tile.");
    return pos + len;
  }
  const delta = () => {
    const n = value();
    return (n >> 1) ^ -(n & 1);
  };
  const decoder = new TextDecoder();
  const string = () => {
    const stop = end();
    const text = decoder.decode(bytes.subarray(pos, stop));
    pos = stop;
    return text;
  };
  tag(26);
  const stop = end();
  tag(120);
  tag(2);
  tag(10);
  const layer = string();
  if (layer !== "road" && layer !== "trail" && layer !== "relief") throw new Error("Unexpected reference layer.");
  const features: { record: number; path: Path2D; name: number; kind: number; start?: Point }[] = [];
  while (bytes[pos] === 18) {
    tag(18);
    const featureEnd = end();
    let kind = -1,
      name = -1,
      record = 0;
    if (layer !== "road") {
      tag(8);
      record = value();
      tag(18);
      const tagEnd = end();
      tag(0);
      name = value();
      tag(1);
      kind = value();
      if (pos !== tagEnd) throw new Error("Invalid map record.");
    }
    tag(24);
    tag(2);
    tag(34);
    const pathEnd = end();
    const path = new Path2D();
    let x = 0,
      y = 0,
      start: Point | undefined;
    while (pos < pathEnd) {
      tag(9);
      path.moveTo((x += delta()), (y += delta()));
      start ??= [x, y];
      const next = value(),
        n = next >> 3;
      if ((next & 7) !== 2 || n < 1 || 2 * n > pathEnd - pos) throw new Error("Invalid line segment.");
      for (let i = 0; i < n; i++) path.lineTo((x += delta()), (y += delta()));
    }
    if (pos !== featureEnd || pathEnd !== featureEnd) throw new Error("Invalid map tile.");
    features.push({ record, path, name, kind, start });
  }
  const strings: string[] = [];
  if (layer !== "road") {
    tag(26);
    string();
    tag(26);
    string();
    while (bytes[pos] === 34) {
      tag(34);
      const valueEnd = end();
      tag(10);
      strings.push(string());
      if (pos !== valueEnd) throw new Error("Invalid map label.");
    }
  }
  tag(40);
  tag(8192);
  if (pos !== stop) throw new Error("Incomplete map tile.");
  return features.map((t) => ({
    record: t.record,
    path: t.path,
    name: strings[t.name],
    kind: strings[t.kind] ?? "road",
    start: t.start,
  }));
}

/** Resolve only cells intersecting the viewport and retain a small cache for panning. */
export function canvasLines(draw: () => void, info: LineInfo) {
  const cache = new Map<string, Part[] | null>();
  const pending = new Set<string>();
  let current: ArrayBuffer | undefined, tiles: TileArchive | undefined;
  let controller = new AbortController(),
    frame = 0;
  function reset() {
    controller.abort();
    cancelAnimationFrame(frame);
    frame = 0;
    cache.clear();
    pending.clear();
    tiles = undefined;
    current = undefined;
  }
  function paint(
    ctx: CanvasRenderingContext2D,
    data: ArrayBuffer | undefined,
    center: Point,
    scale: number,
    w: number,
    h: number,
    selected = 0,
  ) {
    if (data !== current) {
      reset();
      current = data;
      tiles = data ? openLines(data, info) : undefined;
      controller = new AbortController();
    }
    const terrain = info === relief;
    if (!tiles || (terrain ? scale < 150 || scale >= 1450 : scale < (info === roads ? 440 : 870))) return;
    const labels: { x: number; y: number; text: string }[] = [];
    const n = 2 ** info.zoom,
      size = (360 * scale) / n;
    const left = w / 2 - (180 + center[0]) * scale,
      top = h / 2 - (180 - center[1]) * scale;
    for (let i = Math.floor(-left / size); i <= Math.floor((w - left) / size); i++)
      for (let j = Math.floor(-top / size); j <= Math.floor((h - top) / size); j++) {
        const key = i + "/" + j;
        if (i < 0 || j < 0 || i >= n || j >= n || pending.has(key)) continue;
        if (!cache.has(key)) {
          if (pending.size >= 24) continue;
          const signal = controller.signal;
          pending.add(key);
          void tiles
            .getZxy(info.zoom, i, j, signal)
            .then((tile) => (tile?.data ? lines(tile.data) : null))
            .catch(() => null)
            .then((path) => {
              if (signal.aborted) return;
              pending.delete(key);
              cache.set(key, path);
              if (cache.size > 96) cache.delete(cache.keys().next().value!);
              if (!frame)
                frame = requestAnimationFrame(() => {
                  frame = 0;
                  draw();
                });
            });
          continue;
        }
        const parts = cache.get(key);
        if (!parts) continue;
        ctx.save();
        ctx.translate(left + i * size, top + j * size);
        ctx.scale(size / 8192, size / 8192);
        const px = 8192 / size;
        for (const part of selected
          ? [...parts].sort((a, b) => Number(a.record === selected) - Number(b.record === selected))
          : parts) {
          ctx.lineWidth =
            (terrain
              ? part.kind === "index"
                ? 1.1
                : 0.7
              : part.kind === "road"
                ? scale < 900
                  ? 0.85
                  : 1.25
                : 2) * px;
          ctx.strokeStyle = terrain ? "#956038b8" : (trailColours[part.kind] ?? "#86857b");
          if (part.kind !== "road" && !terrain) ctx.setLineDash([4 * px, 2 * px]);
          ctx.stroke(part.path);
          if (selected && part.record === selected) {
            ctx.setLineDash([]);
            ctx.lineWidth = 6 * px;
            ctx.strokeStyle = "#ffffff";
            ctx.stroke(part.path);
            ctx.lineWidth = 3.5 * px;
            ctx.strokeStyle = "#007465";
            ctx.stroke(part.path);
          }
          if (part.name && part.start && scale > (terrain ? 260 : 1600)) {
            const x = left + i * size + part.start[0] / px,
              y = top + j * size + part.start[1] / px;
            if (
              x > 0 &&
              x < w &&
              y > 0 &&
              y < h &&
              !labels.some((l) => Math.abs(x - l.x) < 165 && Math.abs(y - l.y) < 24)
            )
              labels.push({ x, y, text: part.name });
          }
        }
        ctx.restore();
      }
    if (labels.length) {
      ctx.save();
      ctx.font = "11px Inter,sans-serif";
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#fff";
      ctx.fillStyle = "#663715";
      ctx.textAlign = "center";
      for (const { x, y, text } of labels) {
        ctx.strokeText(text, x, y);
        ctx.fillText(text, x, y);
      }
      ctx.restore();
    }
  }
  return { paint, reset };
}
