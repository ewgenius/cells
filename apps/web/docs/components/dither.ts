// Procedural 4x4 Bayer ordered dithering helpers for monochrome halftone illustrations.

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

export const PALETTE = {
  void: "#08080a",
  ink: "#e4e4ea",
  silver: "#9e9ea8",
  mid: "#585861",
  dim: "#26262c",
  crimson: "#e53945",
  crimsonBright: "#ff5c68",
  crimsonDim: "#4f1419",
} as const;

export function bayerThreshold(x: number, y: number): number {
  const ix = Math.abs(Math.floor(x)) & 3;
  const iy = Math.abs(Math.floor(y)) & 3;
  return (BAYER4[iy][ix] + 0.5) / 16;
}

function hash2d(x: number, y: number, seed: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

export function clearVoid(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = PALETTE.void;
  ctx.fillRect(0, 0, w, h);
}

export function drawDitherStarfield(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  seed: number,
  density = 0.0018,
): void {
  const count = Math.round(w * h * density);
  for (let i = 0; i < count; i += 1) {
    const sx = Math.floor(hash2d(i, 1, seed) * w);
    const sy = Math.floor(hash2d(i, 2, seed) * h);
    const lum = hash2d(i, 3, seed);
    ctx.fillStyle = lum > 0.85 ? PALETTE.ink : lum > 0.5 ? PALETTE.mid : PALETTE.dim;
    const sz = lum > 0.94 ? 2 : 1;
    ctx.fillRect(sx, sy, sz, sz);
  }
}

export function drawDitherRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  topLum: number,
  bottomLum: number,
  color: string = PALETTE.ink,
  step = 2,
): void {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.floor(x + w);
  const y1 = Math.floor(y + h);
  ctx.fillStyle = color;
  for (let py = y0; py < y1; py += step) {
    const t = h > 0 ? (py - y0) / h : 0;
    const lum = topLum + (bottomLum - topLum) * t;
    for (let px = x0; px < x1; px += step) {
      if (lum > bayerThreshold(px / step, py / step)) {
        ctx.fillRect(px, py, step - 0.5, step - 0.5);
      }
    }
  }
}

export function drawDitherBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string = PALETTE.ink,
  intensity = 0.65,
  step = 2,
): void {
  drawDitherRect(ctx, x, y, w, h, intensity, intensity * 0.28, color, step);
}

export function drawDitherSphere(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string = PALETTE.ink,
  lightX = -0.45,
  lightY = -0.5,
  step = 2,
): void {
  const r2 = radius * radius;
  const minX = Math.floor(cx - radius);
  const maxX = Math.ceil(cx + radius);
  const minY = Math.floor(cy - radius);
  const maxY = Math.ceil(cy + radius);
  const lLen = Math.hypot(lightX, lightY, 0.72);
  const lx = lightX / lLen;
  const ly = lightY / lLen;
  const lz = 0.72 / lLen;

  ctx.fillStyle = color;
  for (let py = minY; py <= maxY; py += step) {
    const dy = py - cy;
    for (let px = minX; px <= maxX; px += step) {
      const dx = px - cx;
      const d2 = dx * dx + dy * dy;
      if (d2 > r2) continue;
      const dz = Math.sqrt(Math.max(0, r2 - d2));
      const nx = dx / radius;
      const ny = dy / radius;
      const nz = dz / radius;
      const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
      const rim = Math.pow(1 - nz, 2.6) * 0.35;
      const lum = Math.min(1, diff * 0.92 + rim + 0.04);
      if (lum > bayerThreshold(px / step, py / step)) {
        ctx.fillRect(px, py, step - 0.35, step - 0.35);
      }
    }
  }
}

export function drawDitherDish(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  step = 2,
): void {
  // Outer bevel ring with crisp halftone shading.
  const outer = radius + 8;
  const inner = radius - 1;
  ctx.fillStyle = PALETTE.silver;
  for (let py = Math.floor(cy - outer); py <= Math.ceil(cy + outer); py += step) {
    const dy = py - cy;
    for (let px = Math.floor(cx - outer); px <= Math.ceil(cx + outer); px += step) {
      const dx = px - cx;
      const d = Math.hypot(dx, dy);
      if (d < inner || d > outer) continue;
      const t = (d - inner) / (outer - inner);
      const ang = Math.atan2(dy, dx);
      const sheen = 0.45 + 0.35 * Math.cos(ang + 2.2);
      const lum = (1 - Math.abs(t - 0.5) * 1.7) * sheen;
      if (lum > bayerThreshold(px / step, py / step)) {
        ctx.fillRect(px, py, step - 0.35, step - 0.35);
      }
    }
  }
  // Subtle stippled lens interior.
  ctx.fillStyle = "#18181f";
  for (let py = Math.floor(cy - inner); py <= Math.ceil(cy + inner); py += 4) {
    const dy = py - cy;
    for (let px = Math.floor(cx - inner); px <= Math.ceil(cx + inner); px += 4) {
      const dx = px - cx;
      const d = Math.hypot(dx, dy);
      if (d >= inner) continue;
      const vignette = 0.14 + 0.32 * Math.pow(d / inner, 2);
      if (vignette > bayerThreshold(px / 4, py / 4)) {
        ctx.fillRect(px, py, 1.4, 1.4);
      }
    }
  }
}

export function drawDitherBay(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  occupied: boolean,
  accentColor: string | null,
): void {
  // Structural halftone walls around a docking bay.
  drawDitherRect(ctx, x, y, w, 6, 0.85, 0.25, PALETTE.ink, 2);
  drawDitherRect(ctx, x, y + h - 6, w, 6, 0.25, 0.8, PALETTE.ink, 2);
  drawDitherRect(ctx, x, y + 6, 5, h - 12, 0.6, 0.2, PALETTE.silver, 2);
  drawDitherRect(ctx, x + w - 5, y + 6, 5, h - 12, 0.25, 0.55, PALETTE.silver, 2);

  if (occupied) {
    drawDitherRect(
      ctx,
      x + 9,
      y + 11,
      w - 18,
      h - 22,
      0.7,
      0.2,
      accentColor ?? PALETTE.ink,
      2,
    );
  } else {
    drawDitherRect(ctx, x + 9, y + 11, w - 18, h - 22, 0.12, 0.06, PALETTE.mid, 3);
  }
}

export function drawDitherHull(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale = 1,
  color: string = PALETTE.ink,
): void {
  // Central spacecraft fuselage rendered with halftone shading.
  const pts: Array<[number, number]> = [
    [cx, cy - 34 * scale],
    [cx + 18 * scale, cy - 8 * scale],
    [cx + 14 * scale, cy + 26 * scale],
    [cx - 14 * scale, cy + 26 * scale],
    [cx - 18 * scale, cy - 8 * scale],
  ];
  ctx.save();
  ctx.beginPath();
  pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
  ctx.closePath();
  ctx.clip();
  drawDitherRect(ctx, cx - 22 * scale, cy - 38 * scale, 44 * scale, 68 * scale, 0.92, 0.22, color, 2);
  ctx.restore();
}

export function drawDitherAirlock(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  unlocked: boolean,
): void {
  // Horizontal chamber top & bottom bulkhead walls.
  drawDitherRect(ctx, 18, 22, w - 36, 18, 0.85, 0.15, PALETTE.ink, 2);
  drawDitherRect(ctx, 18, h - 40, w - 36, 18, 0.15, 0.82, PALETTE.ink, 2);

  // Subtle gas flow streaks inside the chamber.
  const streakCount = unlocked ? 52 : 18;
  for (let i = 0; i < streakCount; i += 1) {
    const sy = 46 + hash2d(i, 7, 11) * (h - 92);
    const sx = 24 + hash2d(i, 13, 19) * (w - (unlocked ? 40 : 190));
    const len = unlocked ? 12 + hash2d(i, 5, 29) * 20 : 5 + hash2d(i, 5, 29) * 7;
    ctx.fillStyle = unlocked && i % 4 === 0 ? PALETTE.crimson : i % 3 === 0 ? PALETTE.silver : PALETTE.mid;
    ctx.fillRect(sx, sy, len, 1.5);
  }

  // Door bulkhead at x = w * 0.62
  const dx = Math.floor(w * 0.62);
  if (unlocked) {
    // Retracted door leaves
    drawDitherRect(ctx, dx - 6, 40, 12, 16, 0.9, 0.35, PALETTE.crimson, 2);
    drawDitherRect(ctx, dx - 6, h - 56, 12, 16, 0.35, 0.9, PALETTE.crimson, 2);
  } else {
    // Sealed door slab
    drawDitherRect(ctx, dx - 7, 40, 14, h - 80, 0.88, 0.28, PALETTE.ink, 2);
    ctx.fillStyle = PALETTE.crimson;
    ctx.fillRect(dx - 2, h / 2 - 14, 4, 28);
  }
}
