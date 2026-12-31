import type { GeneratedFloor, PopulatedFloor, RoomChunk } from '../../src/level/schemas.ts';
import { DIRECTION_DELTA } from '../../src/level/schemas.ts';
import { drawText, Raster, textWidth, type RGBA } from './png.ts';

export const PREVIEW_COLORS = {
  background: [18, 18, 24, 255],
  floor: [58, 62, 74, 255],
  wall: [28, 30, 38, 255],
  tileAlt: [80, 84, 100, 255],
  start: [70, 140, 230, 255],
  end: [220, 70, 70, 255],
  path: [120, 190, 110, 255],
  branch: [170, 120, 200, 255],
  connector: [245, 205, 60, 255],
  loop: [245, 140, 40, 255],
  spawn: [230, 60, 160, 255],
  loot: [60, 220, 220, 255],
  player_start: [255, 255, 255, 255],
  exit: [255, 120, 60, 255],
  marker: [160, 160, 160, 255],
  trigger: [120, 120, 255, 255],
  text: [230, 230, 230, 255],
} as const satisfies Record<string, RGBA>;

export interface RenderOptions {
  tilePx?: number;
  populated?: PopulatedFloor;
}

export function renderFloor(floor: GeneratedFloor, rooms: readonly RoomChunk[], opts: RenderOptions = {}): Raster {
  const t = opts.tilePx ?? 6;
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const cellW = Math.max(1, ...rooms.map((r) => r.width));
  const cellH = Math.max(1, ...rooms.map((r) => r.height));
  const b = floor.stats.bounds;
  const cols = b.maxGx - b.minGx + 1;
  const rows = b.maxGy - b.minGy + 1;
  const pad = 4;
  const labelH = 10;
  const img = new Raster(cols * cellW * t + pad * 2, rows * cellH * t + pad * 2 + labelH, PREVIEW_COLORS.background);
  const originX = (gx: number) => pad + (gx - b.minGx) * cellW * t;
  const originY = (gy: number) => pad + labelH + (gy - b.minGy) * cellH * t;

  drawText(img, `SEED ${String(floor.seed)} ROOMS ${floor.stats.roomCount}`, pad, 2, PREVIEW_COLORS.text);

  const placedById = new Map(floor.rooms.map((p) => [p.instanceId, p]));
  for (const p of floor.rooms) {
    const room = byId.get(p.roomId);
    if (!room) continue;
    const ox = originX(p.gx);
    const oy = originY(p.gy);
    const layer = room.layers[0];
    for (let y = 0; y < room.height; y++) {
      for (let x = 0; x < room.width; x++) {
        const v = layer ? layer.data[y * layer.width + x] : 0;
        const c = v === 0 ? PREVIEW_COLORS.floor : v === 1 ? PREVIEW_COLORS.wall : PREVIEW_COLORS.tileAlt;
        img.fillRect(ox + x * t, oy + y * t, t, t, c);
      }
    }
    const roleColor = PREVIEW_COLORS[p.role];
    img.strokeRect(ox, oy, room.width * t, room.height * t, roleColor, Math.max(1, Math.floor(t / 3)));
    for (const trig of room.triggers) {
      img.strokeRect(ox + trig.x * t, oy + trig.y * t, trig.width * t, trig.height * t, PREVIEW_COLORS.trigger);
    }
    for (const m of room.markers) {
      const c = PREVIEW_COLORS[m.kind];
      const s = Math.max(2, t - 2);
      img.fillRect(ox + m.x * t + Math.floor((t - s) / 2), oy + m.y * t + Math.floor((t - s) / 2), s, s, c);
    }
    for (const cn of room.connectors) {
      const horizontal = cn.direction === 'north' || cn.direction === 'south';
      const cx = horizontal ? cn.offset : cn.direction === 'west' ? 0 : room.width - 1;
      const cy = horizontal ? (cn.direction === 'north' ? 0 : room.height - 1) : cn.offset;
      img.fillRect(ox + cx * t + 1, oy + cy * t + 1, Math.max(1, t - 2), Math.max(1, t - 2), PREVIEW_COLORS.connector);
    }
  }

  // Connection lines between room centres
  for (const c of floor.connections) {
    const a = placedById.get(c.from);
    const bb = placedById.get(c.to);
    if (!a || !bb) continue;
    const ra = byId.get(a.roomId);
    const rb = byId.get(bb.roomId);
    if (!ra || !rb) continue;
    const ax = originX(a.gx) + (ra.width * t) / 2;
    const ay = originY(a.gy) + (ra.height * t) / 2;
    const bx = originX(bb.gx) + (rb.width * t) / 2;
    const by = originY(bb.gy) + (rb.height * t) / 2;
    const color = c.loop ? PREVIEW_COLORS.loop : PREVIEW_COLORS.connector;
    const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(ax + ((bx - ax) * i) / Math.max(1, steps));
      const y = Math.round(ay + ((by - ay) * i) / Math.max(1, steps));
      img.fillRect(x - 1, y - 1, 2, 2, color);
    }
    void DIRECTION_DELTA;
  }

  if (opts.populated) {
    for (const pl of opts.populated.placements) {
      const p = placedById.get(pl.instanceId);
      if (!p) continue;
      const room = byId.get(p.roomId);
      if (!room) continue;
      const m = room.markers.find((mm) => mm.id === pl.markerId);
      if (!m) continue;
      const ox = originX(p.gx);
      const oy = originY(p.gy);
      const c = pl.markerKind === 'loot' ? PREVIEW_COLORS.loot : PREVIEW_COLORS.spawn;
      img.strokeRect(ox + m.x * t - 1, oy + m.y * t - 1, t + 2, t + 2, c, 1);
    }
  }
  return img;
}

export function renderContactSheet(images: Array<{ label: string; image: Raster }>, columns: number): Raster {
  const gap = 6;
  const labelH = 8;
  const cellW = Math.max(...images.map((i) => i.image.width));
  const cellH = Math.max(...images.map((i) => i.image.height)) + labelH;
  const cols = Math.max(1, Math.min(columns, images.length));
  const rows = Math.ceil(images.length / cols);
  const sheet = new Raster(cols * (cellW + gap) + gap, rows * (cellH + gap) + gap, [10, 10, 14, 255]);
  images.forEach((item, i) => {
    const cx = gap + (i % cols) * (cellW + gap);
    const cy = gap + Math.floor(i / cols) * (cellH + gap);
    drawText(sheet, item.label, cx + Math.max(0, Math.floor((cellW - textWidth(item.label)) / 2)), cy, PREVIEW_COLORS.text);
    sheet.blit(item.image, cx, cy + labelH);
  });
  return sheet;
}
