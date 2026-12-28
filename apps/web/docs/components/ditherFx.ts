/**
 * Canvas2D 4x4 Bayer ordered-dithering helpers for Abyssal Telemetry viewports.
 * All coordinates snap to the global pixel lattice so moving silhouettes stay crisp.
 */

export const ABYSS = {
  void: "#05090c",
  hull: "#0a1116",
  phosphor: "#3ee6c5",
  phosphorDim: "#175e53",
  amber: "#f5b841",
  crimson: "#f24957",
  deep: "#225478",
  deepDark: "#0c2030",
  bone: "#d7e8e5",
} as const;

const BAYER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
] as const;

/** Normalized 4x4 Bayer ordered-dither threshold in (0, 1). */
export function bayer(x: number, y: number): number {
  const bx = Math.floor(x) & 3;
  const by = Math.floor(y) & 3;
  return (BAYER_4X4[(by << 2) | bx] + 0.5) / 16;
}

function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function normalizeStep(step: number): number {
  return step >= 1 ? Math.floor(step) : 1;
}

/** Deterministic pseudo-random offset in [-1, 1] for silhouette harmonic phase. */
function hashSeed(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return (s - Math.floor(s)) * 2 - 1;
}

/** Clear viewport to abyssal black-teal with a subtle submerged pressure glow. */
export function clearAbyss(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
): void {
  if (w <= 0 || h <= 0) return;

  ctx.fillStyle = ABYSS.void;
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.44;
  const r = Math.max(w, h) * 0.72;
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  grad.addColorStop(0, "rgba(12, 32, 48, 0.58)");
  grad.addColorStop(0.55, "rgba(8, 20, 29, 0.24)");
  grad.addColorStop(1, "rgba(5, 9, 12, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

/** Draw subtle submerged grid lines with crosshair ticks at intersections. */
export function drawAbyssDepthGrid(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cellW: number,
  cellH: number,
  color = "rgba(34, 84, 120, 0.34)",
): void {
  if (w <= 0 || h <= 0 || cellW <= 0 || cellH <= 0) return;

  const prevFill = ctx.fillStyle;
  ctx.fillStyle = color;

  for (let x = 0; x <= w; x += cellW) {
    ctx.fillRect(Math.round(x), 0, 1, h);
  }
  for (let y = 0; y <= h; y += cellH) {
    ctx.fillRect(0, Math.round(y), w, 1);
  }

  // Crisp crosshair ticks at grid nodes
  ctx.fillStyle = "rgba(62, 230, 197, 0.22)";
  for (let x = cellW; x < w; x += cellW) {
    const px = Math.round(x);
    for (let y = cellH; y < h; y += cellH) {
      const py = Math.round(y);
      ctx.fillRect(px - 2, py, 5, 1);
      ctx.fillRect(px, py - 2, 1, 5);
    }
  }

  ctx.fillStyle = prevFill;
}

/**
 * Draw an organic deep-sea creature silhouette with 4x4 Bayer dithering
 * and top-left halftone rim shading.
 */
export function drawDitherBlob(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  color: string,
  intensity = 1,
  seed = 1,
  step = 2,
): void {
  if (rx <= 0 || ry <= 0 || intensity <= 0) return;

  const s = normalizeStep(step);
  const pad = Math.ceil(Math.max(rx, ry) * 0.26) + s;
  const x0 = Math.floor((cx - rx - pad) / s) * s;
  const x1 = Math.ceil((cx + rx + pad) / s) * s;
  const y0 = Math.floor((cy - ry - pad) / s) * s;
  const y1 = Math.ceil((cy + ry + pad) / s) * s;

  const p1 = hashSeed(seed) * Math.PI;
  const p2 = hashSeed(seed + 17.3) * Math.PI;
  const p3 = hashSeed(seed + 41.9) * Math.PI;

  const prevFill = ctx.fillStyle;
  const prevAlpha = ctx.globalAlpha;

  ctx.fillStyle = color;
  ctx.globalAlpha = clamp01(prevAlpha * intensity);

  for (let y = y0; y <= y1; y += s) {
    const dy = (y + s * 0.5 - cy) / ry;
    for (let x = x0; x <= x1; x += s) {
      const dx = (x + s * 0.5 - cx) / rx;
      const dist = Math.hypot(dx, dy);
      if (dist > 1.24) continue;

      const ang = Math.atan2(dy, dx);
      const lobe =
        1 +
        0.1 * Math.sin(ang * 3 + p1) +
        0.07 * Math.cos(ang * 5 + p2) +
        0.04 * Math.sin(ang * 7 + p3);
      const nd = dist / lobe;
      if (nd > 1.0) continue;

      // Subtle directional lighting from top-left plus bright halftone rim
      const light = (-dx * 0.55 - dy * 0.65) * 0.28 + 0.5;
      const bodyFalloff = 1 - nd * nd * 0.72;
      const rim = nd > 0.7 ? (nd - 0.7) / 0.3 : 0;
      const rimBoost = rim * Math.max(0.18, light);
      const lum = clamp01((bodyFalloff * 0.72 + light * 0.24 + rimBoost * 0.65) * intensity);

      const t = bayer(x / s, y / s);
      if (lum > t) {
        ctx.fillRect(x, y, s, s);
      }
    }
  }

  // Faint bone specular edge dots on upper-left crest for depth legibility
  ctx.fillStyle = ABYSS.bone;
  ctx.globalAlpha = clamp01(prevAlpha * intensity * 0.58);
  for (let y = y0; y <= y1; y += s) {
    const dy = (y + s * 0.5 - cy) / ry;
    if (dy > 0.15) continue;
    for (let x = x0; x <= x1; x += s) {
      const dx = (x + s * 0.5 - cx) / rx;
      if (dx > 0.2) continue;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.72 || dist > 1.18) continue;

      const ang = Math.atan2(dy, dx);
      const lobe =
        1 +
        0.1 * Math.sin(ang * 3 + p1) +
        0.07 * Math.cos(ang * 5 + p2) +
        0.04 * Math.sin(ang * 7 + p3);
      const nd = dist / lobe;
      if (nd >= 0.79 && nd <= 0.96) {
        const spec = clamp01((-dx * 0.65 - dy * 0.75) * 0.95);
        if (spec > bayer(x / s + 1, y / s + 2)) {
          ctx.fillRect(x, y, s, s);
        }
      }
    }
  }

  ctx.fillStyle = prevFill;
  ctx.globalAlpha = prevAlpha;
}

/** Draw an expanding Bayer-dithered sonar echo ring with hollow interior skipping. */
export function drawDitherRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  thickness: number,
  color: string,
  alpha = 0.85,
): void {
  if (radius <= 0 || thickness <= 0 || alpha <= 0) return;

  const s = 2;
  const halfT = thickness * 0.5;
  const outer = radius + halfT;
  const inner = Math.max(0, radius - halfT);
  const outerSq = outer * outer;
  const innerSq = inner * inner;

  const y0 = Math.floor((cy - outer) / s) * s;
  const y1 = Math.ceil((cy + outer) / s) * s;

  const prevFill = ctx.fillStyle;
  const prevAlpha = ctx.globalAlpha;

  ctx.fillStyle = color;
  ctx.globalAlpha = clamp01(prevAlpha * alpha);

  const plotSpan = (y: number, dySq: number, xStart: number, xEnd: number): void => {
    for (let x = xStart; x <= xEnd; x += s) {
      const dx = x + s * 0.5 - cx;
      const dSq = dx * dx + dySq;
      if (dSq > outerSq || dSq < innerSq) continue;

      const d = Math.sqrt(dSq);
      const edgeDist = Math.abs(d - radius) / halfT;
      // Stronger leading crest near the outer half of the echo pulse
      const crest = d >= radius ? 1 - edgeDist * 0.45 : 0.78 - edgeDist * 0.65;
      if (clamp01(crest) > bayer(x / s, y / s)) {
        ctx.fillRect(x, y, s, s);
      }
    }
  };

  for (let y = y0; y <= y1; y += s) {
    const dy = y + s * 0.5 - cy;
    const dySq = dy * dy;
    if (dySq > outerSq) continue;

    const maxDx = Math.sqrt(outerSq - dySq);
    const leftOuter = Math.floor((cx - maxDx) / s) * s;
    const rightOuter = Math.ceil((cx + maxDx) / s) * s;

    if (dySq >= innerSq) {
      plotSpan(y, dySq, leftOuter, rightOuter);
    } else {
      const minDx = Math.sqrt(innerSq - dySq);
      const leftInner = Math.ceil((cx - minDx) / s) * s;
      const rightInner = Math.floor((cx + minDx) / s) * s;
      plotSpan(y, dySq, leftOuter, leftInner);
      plotSpan(y, dySq, rightInner, rightOuter);
    }
  }

  ctx.fillStyle = prevFill;
  ctx.globalAlpha = prevAlpha;
}

/** Draw a lit surveillance grid tile with 4x4 Bayer ordered dithering. */
export function drawDitherGridCell(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  lum = 0.45,
  step = 2,
): void {
  if (w <= 0 || h <= 0 || lum <= 0) return;

  const s = normalizeStep(step);
  const gx0 = Math.floor(x / s) * s;
  const gy0 = Math.floor(y / s) * s;
  const gx1 = Math.ceil((x + w) / s) * s;
  const gy1 = Math.ceil((y + h) / s) * s;

  const prevFill = ctx.fillStyle;
  const prevAlpha = ctx.globalAlpha;

  ctx.fillStyle = color;
  for (let py = gy0; py < gy1; py += s) {
    if (py < y || py + s > y + h + s * 0.5) continue;
    const vNorm = clamp01((py - y) / Math.max(1, h));
    const cellLum = clamp01(lum * (1.06 - vNorm * 0.24));
    for (let px = gx0; px < gx1; px += s) {
      if (px < x || px + s > x + w + s * 0.5) continue;
      if (cellLum > bayer(px / s, py / s)) {
        ctx.fillRect(px, py, s, s);
      }
    }
  }

  if (lum > 0.35) {
    ctx.globalAlpha = clamp01(prevAlpha * Math.min(0.65, lum * 0.8));
    ctx.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), 1);
  }

  ctx.fillStyle = prevFill;
  ctx.globalAlpha = prevAlpha;
}

/** Draw an oriented bio-mechanical teardrop organism aligned along `angle` (radians). */
export function drawDitherSpecimen(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  angle: number,
  color: string,
  step = 2,
): void {
  if (radius <= 0) return;

  const s = normalizeStep(step);
  const cos = Math.cos(-angle);
  const sin = Math.sin(-angle);
  const reach = radius * 1.65;

  const x0 = Math.floor((cx - reach) / s) * s;
  const x1 = Math.ceil((cx + reach) / s) * s;
  const y0 = Math.floor((cy - reach) / s) * s;
  const y1 = Math.ceil((cy + reach) / s) * s;

  const prevFill = ctx.fillStyle;
  const prevAlpha = ctx.globalAlpha;

  ctx.fillStyle = color;

  for (let y = y0; y <= y1; y += s) {
    const oy = y + s * 0.5 - cy;
    for (let x = x0; x <= x1; x += s) {
      const ox = x + s * 0.5 - cx;
      // Rotate into specimen-local space (+lx points forward toward the nose)
      const lx = (ox * cos - oy * sin) / radius;
      const ly = (ox * sin + oy * cos) / radius;

      if (lx < -1.55 || lx > 1.1) continue;

      // Taper width behind the midpoint to form an organic teardrop hull
      const halfWidth =
        lx >= 0
          ? 0.62 * Math.sqrt(Math.max(0, 1 - (lx / 1.05) * (lx / 1.05)))
          : 0.62 * Math.max(0, 1 + lx / 1.55) * Math.max(0.2, 1 + lx * 0.22);

      const ady = Math.abs(ly);
      if (halfWidth <= 0.02 || ady > halfWidth) continue;

      const edgeRatio = ady / halfWidth;
      // Dark inner core cavity so heading and orientation stay readable
      const nucleusDist = Math.hypot(lx - 0.14, ly);
      const forwardBias = (lx + 1.55) / 2.65;
      let lum = (1 - edgeRatio * edgeRatio * 0.45) * (0.48 + forwardBias * 0.52);
      if (edgeRatio > 0.72) lum += 0.22;
      if (nucleusDist < 0.22) lum *= 0.22;

      if (clamp01(lum) > bayer(x / s, y / s)) {
        ctx.fillRect(x, y, s, s);
      }
    }
  }

  // Sharp leading nose glint
  const noseX = Math.floor((cx + Math.cos(angle) * radius * 0.72) / s) * s;
  const noseY = Math.floor((cy + Math.sin(angle) * radius * 0.72) / s) * s;
  ctx.fillStyle = ABYSS.bone;
  ctx.globalAlpha = clamp01(prevAlpha * 0.85);
  ctx.fillRect(noseX, noseY, s, s);

  ctx.fillStyle = prevFill;
  ctx.globalAlpha = prevAlpha;
}

/** Draw faint horizontal CRT scanlines across the viewport. */
export function drawScanlines(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  alpha = 0.08,
): void {
  if (w <= 0 || h <= 0 || alpha <= 0) return;

  const prevFill = ctx.fillStyle;
  ctx.fillStyle = `rgba(0, 0, 0, ${clamp01(alpha)})`;
  for (let y = 0; y < h; y += 3) {
    ctx.fillRect(0, y, w, 1);
  }
  ctx.fillStyle = prevFill;
}
