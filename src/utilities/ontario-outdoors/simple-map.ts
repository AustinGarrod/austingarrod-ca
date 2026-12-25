import { colours, ontarioExtent, zoneKind, type Boundary, type Collection } from "./geo";
import type { Authority, Bounds, Point } from "./model";
import { places } from "./map-style";
import type { View, Scene } from "./map";
import { canvasLines, roadInfo, trailInfo, reliefInfo } from "./reference-tiles";

interface Geography {
  properties: { kind: string; name: string };
  geometry: { type: string; coordinates: unknown };
}
const northing = (y: number) => (180 / Math.PI) * Math.asinh(Math.tan((y / 180) * Math.PI));
const latitude = (y: number) => (Math.atan(Math.sinh((y / 180) * Math.PI)) * 180) / Math.PI;

/** Interactive reference map for WebGL-disabled browsers. Hit tests still use the original rings. */
export function simpleMap(container: HTMLElement, choose: (point: Point, key?: string) => void): View {
  const canvas = document.createElement("canvas");
  container.replaceChildren(canvas);
  const ctx = canvas.getContext("2d")!;
  let center: Point = [-85, 49],
    scale = 1,
    width = 1,
    height = 1;
  let view: Scene | undefined;
  let towns: { geometry: { coordinates: Point }; properties: { rank: number; name: string; id: string } }[] =
    [];
  const targets: { x: number; y: number; w: number; h: number; key?: string; point: Point }[] = [];
  let previous: Authority[] | undefined;
  let fit: Bounds | undefined = ontarioExtent;
  function adjust() {
    if (!fit) return;
    const [w, s, e, n] = fit;
    center = [(w + e) / 2, latitude((northing(n) + northing(s)) / 2)];
    scale = Math.max(1, Math.min((width - 38) / (e - w), (height - 65) / (northing(n) - northing(s))));
  }
  const project = ([x, y]: Point): Point => [
    width / 2 + (x - center[0]) * scale,
    height / 2 + (northing(center[1]) - northing(y)) * scale,
  ];
  const inverse = (x: number, y: number): Point => [
    center[0] + (x - width / 2) / scale,
    latitude(northing(center[1]) - (y - height / 2) / scale),
  ];
  function polygon(row: Geography | Boundary, fill: string, stroke: string, line = 1) {
    const { type, coordinates: c } = row.geometry;
    const lines = (
      type === "LineString" ? [c] : type === "MultiPolygon" ? (c as Point[][][]).flat() : c
    ) as Point[][];
    ctx.beginPath();
    for (const path of lines)
      for (let i = 0; i < path.length; i++) {
        const [x, y] = project(path[i]);
        if (!i) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill("evenodd");
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = line;
    ctx.stroke();
  }
  function mark(point: Point, radius: number, colour: string) {
    ctx.beginPath();
    ctx.arc(...project(point), radius, 0, Math.PI * 2);
    ctx.fillStyle = colour;
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  function references(scene: Scene) {
    // Group nearby references at low zoom. Selecting a group reveals its members.
    const groups: { x: number; y: number; items: Scene["labels"] }[] = [];
    for (const item of scene.labels
      .slice()
      .sort((a, b) => Number(b.zones.includes(scene.zone)) - Number(a.zones.includes(scene.zone)))) {
      const [x, y] = project(item.point);
      if (x < 0 || x > width || y < 0 || y > height) continue;
      const near = groups.find(
        (g) =>
          Math.abs(x - g.x) < (scene.activity === "fishing" ? 26 : 72) &&
          Math.abs(y - g.y) < (scene.activity === "fishing" ? 23 : 31),
      );
      if (near) {
        if (!item.polygon) near.items.push(item);
      } else groups.push({ x, y, items: [item] });
    }
    ctx.textAlign = "center";
    ctx.font = "bold 12px Inter, sans-serif";
    for (const group of groups) {
      const { x, y, items } = group;
      const first = items[0],
        cluster = items.length > 1,
        selected = first.zones.includes(scene.zone);
      const text = cluster ? "+" + items.length : first.text;
      const small = scene.activity === "fishing";
      const h = small ? 10 : 14;
      const w = Math.max(small ? 10 : 14, Math.ceil(ctx.measureText(text).width / 2) + (small ? 4 : 7));
      const state = (first.polygon || scene.activity === "fishing") && scene.status[first.zones[0]];
      ctx.fillStyle = selected || cluster ? "#0b1c30" : state ? colours[state] : "#294b4e";
      ctx.fillRect(x - w, y - h, w * 2, h * 2);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x - w, y - h, w * 2, h * 2);
      ctx.fillStyle = "#fff";
      ctx.fillText(text, x, y + 4);
      targets.push({ x, y, w, h: h + 1, key: cluster ? undefined : first.key, point: first.point });
    }
    ctx.textAlign = "start";
  }
  const relief = canvasLines(draw, reliefInfo),
    roads = canvasLines(draw, roadInfo),
    trails = canvasLines(draw, trailInfo);
  function draw() {
    targets.length = 0;
    ctx.fillStyle = "#c4dfea";
    ctx.fillRect(0, 0, width, height);
    if (!view) return;
    const { data, activity, point, zone, status } = view;
    const rows = (data.overview as Collection<Geography>).features;
    for (const kind of ["land", "ontario", "river", "lake"])
      for (const r of rows)
        if (r.properties.kind === kind) {
          if (kind === "ontario") polygon(r, "#e0ecdd", "#527763", 1.6);
          else if (kind === "land") polygon(r, "#efefea", "#efefea");
          else
            polygon(
              r,
              kind === "river" ? "" : scale > 140 ? "#9dd3eb" : "#beddeb",
              scale > 140 ? "#5896b4" : "#9dc8d9",
            );
        }
    relief.paint(ctx, view.relief, [center[0], northing(center[1])], scale, width, height);
    roads.paint(ctx, view.roads, [center[0], northing(center[1])], scale, width, height);
    trails.paint(
      ctx,
      view.trails,
      [center[0], northing(center[1])],
      scale,
      width,
      height,
      view.selectedTrail,
    );
    const layer = view.detail;
    if (layer && scale > 135) {
      const [w, s, e, n] = layer.bbox;
      const [x1, y1] = project([w, n]),
        [x2, y2] = project([e, s]);
      if (x1 < width && x2 > 0 && y1 < height && y2 > 0) {
        ctx.save();
        const names: { label: string; x: number; y: number }[] = [];
        for (const item of layer.features as Geography[]) {
          const kind = item.properties.kind;
          if (kind === "lake") {
            polygon(item, "#a7d7eb", "#6ca9c8", 0.8);
            const points = (item.geometry.coordinates as Point[][][])[0][0];
            if (item.properties.name && scale > 850 && points.length > 70) {
              const [x, y] = project(points[0]);
              if (x > 0 && x < width && y > 0 && y < height)
                names.push({ label: item.properties.name, x, y });
            }
          } else if (kind === "river") polygon(item, "", "#609ec0", 1);
          else if (scale > 320) {
            ctx.setLineDash(kind === "trail" ? [4, 2] : [2, 2]);
            polygon(item, "", kind === "trail" ? "#a55b26" : "#723a74", 1.6);
          }
        }
        ctx.setLineDash([]);
        ctx.font = "11px Inter,sans-serif";
        ctx.lineWidth = 3;
        ctx.strokeStyle = "#fff";
        ctx.fillStyle = "#184e6d";
        const placed: { x: number; y: number }[] = [];
        for (const b of names) {
          if (placed.some((p) => Math.abs(p.x - b.x) < 105 && Math.abs(p.y - b.y) < 16)) continue;
          ctx.strokeText(b.label, b.x, b.y);
          ctx.fillText(b.label, b.x, b.y);
          placed.push(b);
        }
        ctx.restore();
      }
    }
    for (const r of data.boundaries.filter((f) => f.properties.kind === zoneKind(activity))) {
      const code = r.properties.code;
      polygon(
        r,
        (status[code] ? colours[status[code]] : "#08766a") + "44",
        "#1a534a",
        code === zone ? 3 : 0.85,
      );
    }
    if (data.authorities !== previous) {
      previous = data.authorities;
      towns = places(previous).features as typeof towns;
    }
    if (scale > 80) {
      const dot = (p: Point, key: string, tone: string) => {
        const [x, y] = project(p);
        if (x < 0 || y < 0 || x > width || y > height) return;
        mark(p, scale > 280 ? 4 : 2.5, tone);
        targets.push({ x, y, w: 7, h: 7, point: p, key });
      };
      if (view.showParks)
        for (const area of previous)
          if (area.point && ["park", "municipal-park", "reserve", "federal"].includes(area.kind))
            dot(area.point, "area:" + area.id, "#27713a");
      if (activity === "fishing" && view.showWaters && scale > 150)
        for (const item of data.locations.waters)
          if (item.point) dot(item.point, "water:" + item.id, "#17608c");
      if (activity === "fishing" && view.showAccess && scale > 280)
        for (const site of data.access.sites) dot(site.point, "access:" + site.id, "#a74713");
      if (scale > 150 && view.sanctuaries)
        for (const item of view.sanctuaries) dot(item.point, item.key, "#713286");
    }
    ctx.font = "12px Inter, sans-serif";
    const used: Point[] = [];
    for (const town of towns)
      if (town.properties.rank === 1 || (scale > 90 && town.properties.rank === 2) || scale > 350) {
        const p = town.geometry.coordinates,
          [x, y] = project(p);
        if (used.some(([a, b]) => Math.abs(x - a) < 88 && Math.abs(y - b) < 17)) continue;
        used.push([x, y]);
        mark(p, 3, "#43584d");
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 3;
        ctx.strokeText(town.properties.name, x + 6, y + 3);
        ctx.fillStyle = "#233d31";
        ctx.fillText(town.properties.name, x + 6, y + 3);
        const w = ctx.measureText(town.properties.name).width / 2;
        targets.push({ x: x + w + 3, y, w: w + 6, h: 9, point: p, key: "area:" + town.properties.id });
      }
    references(view);
    if (point) mark(point, 8, "#007568");
  }
  function resize() {
    width = container.clientWidth;
    height = container.clientHeight;
    const ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    adjust();
    draw();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  let drag: { x: number; y: number; center: Point } | undefined;
  canvas.style.touchAction = "none";
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.offsetX, y: e.offsetY, center };
  };
  canvas.onpointermove = (e) => {
    if (!drag) return;
    fit = undefined;
    center = [
      drag.center[0] - (e.offsetX - drag.x) / scale,
      latitude(northing(drag.center[1]) + (e.offsetY - drag.y) / scale),
    ];
    draw();
  };
  canvas.onpointerup = (e) => {
    if (drag && Math.hypot(e.offsetX - drag.x, e.offsetY - drag.y) < 4) {
      const target = targets
        .slice()
        .reverse()
        .find((t) => Math.abs(e.offsetX - t.x) <= t.w && Math.abs(e.offsetY - t.y) <= t.h);
      if (target && !target.key) {
        fit = undefined;
        center = target.point;
        scale = Math.min(24000, scale * 2.7);
        draw();
      } else choose(target?.point ?? inverse(e.offsetX, e.offsetY), target?.key);
    }
    drag = undefined;
  };
  canvas.onpointercancel = () => {
    drag = undefined;
  };
  return {
    update(scene) {
      view = scene;
      draw();
    },
    frame(bounds) {
      fit = bounds;
      adjust();
      draw();
    },
    focus(p) {
      fit = undefined;
      center = p;
      scale = Math.max(scale, 810);
      draw();
    },
    zoom(delta) {
      fit = undefined;
      scale = Math.max(5, Math.min(24000, scale * 2 ** delta));
      draw();
    },
    destroy() {
      roads.reset();
      trails.reset();
      relief.reset();
      observer.disconnect();
      canvas.remove();
    },
  };
}
