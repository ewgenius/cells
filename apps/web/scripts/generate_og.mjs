// Generates apps/web/public/og.png (1200x630) from a live frame of the Cells ECS
// artery.wasm simulation, rendered with HTML5 Canvas2D in headless Chrome (--disable-gpu).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(WEB_DIR, 'public');
const WASM_PATH = path.join(PUBLIC_DIR, 'artery.wasm');
const LOGO_PATH = path.join(PUBLIC_DIR, 'logo.svg');
const FONTS_DIR = path.join(PUBLIC_DIR, 'fonts');
const OUT_PATH = path.join(PUBLIC_DIR, 'og.png');

const WIDTH = 1200;
const HEIGHT = 630;
const CELL_BYTE_STRIDE = 32;
const TELEMETRY_LEN = 16;
const DOMAIN_HALF_X = 1.38;
const DOMAIN_HALF_Y = 0.78;
const DEFAULT_SEED = 0x4152544552593031n;
const TARGET_CELLS = 5000;
const FLOW_ANGLE_DEG = 180;
const ZOOM = 1.85;
const PKG_MANIFEST_PATH = path.resolve(WEB_DIR, '..', '..', 'pkg', 'cells', 'package.blood');

function readPackageVersion() {
  const text = fs.readFileSync(PKG_MANIFEST_PATH, 'utf8');
  const m = text.match(/version\s*:\s*"([^"]+)"/);
  if (!m) throw new Error(`Could not find version in ${PKG_MANIFEST_PATH}`);
  return m[1].startsWith('v') ? m[1] : `v${m[1]}`;
}

const VERSION = readPackageVersion();

function computeDomainScale(totalCells) {
  const n = Number(totalCells) || 5000;
  return n <= 5000 ? 1.0 : Math.sqrt(n / 5000);
}

function computeViewTransform(width, height, zoom, panX, panY, domainScale) {
  const s = Math.max(1.0, domainScale);
  const safeHalfX = DOMAIN_HALF_X * s * 0.94;
  const safeHalfY = DOMAIN_HALF_Y * s * 0.92;
  const aspect = width / height;
  const safeAspect = safeHalfX / safeHalfY;

  let baseHalfX;
  let baseHalfY;
  if (aspect >= safeAspect) {
    baseHalfX = safeHalfX;
    baseHalfY = baseHalfX / aspect;
  } else {
    baseHalfY = safeHalfY;
    baseHalfX = baseHalfY * aspect;
  }

  const halfX = baseHalfX / zoom;
  const halfY = baseHalfY / zoom;
  const pxPerWorld = height / (halfY * 2.0);

  return {
    width,
    height,
    halfX,
    halfY,
    zoom,
    panX,
    panY,
    domainScale: s,
    pxPerWorld,
    worldToScreen(wx, wy) {
      const ndcX = (wx - panX) / halfX;
      const ndcY = (wy - panY) / halfY;
      return {
        x: (ndcX * 0.5 + 0.5) * width,
        y: (0.5 - ndcY * 0.5) * height,
      };
    },
  };
}

class WasmBuffer {
  constructor(exports, align = 16) {
    this.e = exports;
    this.align = align;
    this.ptr = 0;
    this.bytes = 0;
  }

  ensureBytes(needed) {
    const req = Math.max(needed, 16) >>> 0;
    if (req <= this.bytes && this.ptr !== 0) return this.ptr;
    const next = Math.max(req, this.bytes ? this.bytes * 2 : 256) >>> 0;
    if (this.ptr !== 0 && typeof this.e.blood_free === 'function') {
      this.e.blood_free(this.ptr, this.bytes);
    }
    const p = this.e.blood_alloc(next, this.align) >>> 0;
    if (!p) throw new Error(`blood_alloc(${next}) returned 0`);
    this.ptr = p;
    this.bytes = next;
    return p;
  }

  u8View(n) {
    const p = this.ensureBytes(n);
    return new Uint8Array(this.e.memory.buffer, p, n);
  }

  f32View(n) {
    const p = this.ensureBytes(n * 4);
    return new Float32Array(this.e.memory.buffer, p, n);
  }

  free() {
    if (this.ptr !== 0 && typeof this.e.blood_free === 'function') {
      this.e.blood_free(this.ptr, this.bytes);
      this.ptr = 0;
      this.bytes = 0;
    }
  }
}

async function runSimulationFrame() {
  const bytes = fs.readFileSync(WASM_PATH);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const e = instance.exports;
  if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors();

  const handle = BigInt(e.art_init(DEFAULT_SEED));
  if (handle === 0n) throw new Error('art_init returned null handle');

  e.art_set_params(handle, 68, 1.35, TARGET_CELLS, 0.42, 1.0, 1.0);
  e.art_set_flow_angle(handle, FLOW_ANGLE_DEG);

  const cellsBuf = new WasmBuffer(e);
  const telBuf = new WasmBuffer(e);

  try {
    const dt = 1.0 / 60.0;
    for (let i = 0; i < 180; i++) {
      e.art_step(handle, dt);
    }

    const readTelemetry = () => {
      const view = telBuf.f32View(TELEMETRY_LEN);
      e.art_read_telemetry(handle, telBuf.ptr, TELEMETRY_LEN);
      return Array.from(view);
    };

    // Advance up to 60 extra frames to land near a bright systolic wave crest.
    let telemetry = readTelemetry();
    for (let i = 0; i < 60 && telemetry[4] < 0.65; i++) {
      e.art_step(handle, dt);
      telemetry = readTelemetry();
    }

    const cellCount = e.art_cell_count(handle) >>> 0;
    const totalBytes = cellCount * CELL_BYTE_STRIDE;
    const cView = cellsBuf.u8View(totalBytes);
    const writtenBytes = e.art_read_cells_bytes(handle, cellsBuf.ptr, totalBytes) >>> 0;
    const actualCount = Math.floor(Math.min(writtenBytes, totalBytes) / CELL_BYTE_STRIDE);
    const dv = new DataView(cView.buffer, cView.byteOffset, cView.byteLength);

    const domainScale = typeof e.art_domain_scale === 'function'
      ? Math.max(1.0, Number(e.art_domain_scale(handle)) || 1.0)
      : computeDomainScale(TARGET_CELLS);

    const vt = computeViewTransform(WIDTH, HEIGHT, ZOOM, 0, 0, domainScale);

    // Project and filter to visible cells (with generous margin so edge bokeh looks natural).
    const margin = 90;
    const visible = [];
    for (let i = 0; i < actualCount; i++) {
      const o = i * CELL_BYTE_STRIDE;
      const wx = dv.getFloat32(o + 0, true);
      const wy = dv.getFloat32(o + 4, true);
      const vx = dv.getFloat32(o + 8, true);
      const vy = dv.getFloat32(o + 12, true);
      const radius = dv.getFloat32(o + 16, true);
      const angle = dv.getFloat32(o + 20, true);
      const z = Math.max(0, Math.min(1, dv.getFloat32(o + 24, true)));
      const meta = dv.getUint32(o + 28, true);
      const role = (meta >>> 20) & 0x7;
      const oxygen = Math.max(0, Math.min(1, ((meta >>> 23) & 0x1ff) / 511.0));

      // Skip pathogen roles for a clean, cohesive blood-flow backdrop.
      if (role > 2) continue;

      const pt = vt.worldToScreen(wx, wy);
      if (pt.x < -margin || pt.x > WIDTH + margin || pt.y < -margin || pt.y > HEIGHT + margin) {
        continue;
      }

      const depthScale = 0.84 + (1.07 - 0.84) * z;
      const pxRad = Math.max(2.0, radius * depthScale * vt.pxPerWorld);
      const speed = Math.hypot(vx, vy);

      // [sx, sy, pxRad, angle, z, role, oxygen, speed]
      visible.push([
        Number(pt.x.toFixed(1)),
        Number(pt.y.toFixed(1)),
        Number(pxRad.toFixed(1)),
        Number(angle.toFixed(3)),
        Number(z.toFixed(3)),
        role,
        Number(oxygen.toFixed(3)),
        Number(speed.toFixed(3)),
      ]);
    }

    // Back-to-front ordering across the 3 optical depth-of-field layers.
    visible.sort((a, b) => a[4] - b[4]);

    return {
      totalEntities: actualCount,
      visibleCount: visible.length,
      cells: visible,
      telemetry: telemetry.map((v) => Number(v.toFixed(5))),
    };
  } finally {
    cellsBuf.free();
    telBuf.free();
  }
}

function buildHtml(data, logoSvg) {
  const logoInline = logoSvg.replace(
    /<svg\b/,
    '<svg class="logo" width="90" height="90" aria-hidden="true"',
  );
  const fontRegular = pathToFileURL(path.join(FONTS_DIR, 'OpenMonoKinky-Regular.woff2')).href;
  const fontMedium = pathToFileURL(path.join(FONTS_DIR, 'OpenMonoKinky-Medium.woff2')).href;
  const fontBold = pathToFileURL(path.join(FONTS_DIR, 'OpenMonoKinky-Bold.woff2')).href;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  @font-face {
    font-family: "OpenMono";
    src: url("${fontRegular}") format("woff2");
    font-weight: 400;
    font-stretch: 100%;
    font-style: normal;
    font-display: block;
  }
  @font-face {
    font-family: "OpenMono";
    src: url("${fontMedium}") format("woff2");
    font-weight: 500;
    font-stretch: 100%;
    font-style: normal;
    font-display: block;
  }
  @font-face {
    font-family: "OpenMono";
    src: url("${fontBold}") format("woff2");
    font-weight: 700;
    font-stretch: 100%;
    font-style: normal;
    font-display: block;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${WIDTH}px;
    height: ${HEIGHT}px;
    overflow: hidden;
    background: #030001;
    font-family: "OpenMono", ui-monospace, monospace;
    color: #fff3f4;
    -webkit-font-smoothing: antialiased;
  }
  #scene {
    position: fixed;
    inset: 0;
    width: ${WIDTH}px;
    height: ${HEIGHT}px;
    display: block;
  }
  /* Smooth multi-stop backdrop scrim with zero hard edges */
  #scrim {
    position: fixed;
    inset: 0;
    background:
      radial-gradient(ellipse 68% 82% at 24% 52%, rgba(3, 0, 1, 0.84) 0%, rgba(3, 0, 1, 0.62) 42%, rgba(3, 0, 1, 0.18) 72%, rgba(3, 0, 1, 0) 100%),
      linear-gradient(90deg, rgba(3, 0, 1, 0.80) 0%, rgba(3, 0, 1, 0.56) 36%, rgba(3, 0, 1, 0.18) 62%, rgba(3, 0, 1, 0.04) 84%, rgba(3, 0, 1, 0.22) 100%),
      radial-gradient(ellipse 115% 115% at 50% 50%, rgba(0, 0, 0, 0) 48%, rgba(2, 0, 1, 0.68) 100%);
    pointer-events: none;
  }
  #hero {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 0 84px;
    pointer-events: none;
  }
  .stack {
    max-width: 780px;
  }
  .title-row {
    display: flex;
    align-items: center;
    gap: 24px;
    margin-bottom: 28px;
  }
  .logo {
    flex-shrink: 0;
    filter: drop-shadow(0 12px 30px rgba(255, 42, 62, 0.28));
  }
  .title-group {
    display: flex;
    align-items: baseline;
    gap: 20px;
  }
  h1 {
    font-size: 100px;
    font-weight: 700;
    letter-spacing: -0.045em;
    line-height: 0.92;
    color: #fff4f5;
    text-shadow: 0 8px 34px rgba(0, 0, 0, 0.72);
  }
  .version {
    font-family: "OpenMono", ui-monospace, monospace;
    font-size: 28px;
    font-weight: 500;
    letter-spacing: 0.04em;
    color: #ffdce0;
    padding: 7px 16px;
    border-radius: 8px;
    border: 1.5px solid rgba(255, 92, 108, 0.52);
    background: rgba(26, 4, 8, 0.72);
    transform: translateY(-4px);
  }
  .subtitle {
    font-size: 38px;
    font-weight: 400;
    line-height: 1.28;
    letter-spacing: -0.01em;
    color: rgba(255, 224, 227, 0.92);
    text-shadow: 0 4px 22px rgba(0, 0, 0, 0.68);
  }
</style>
</head>
<body>
  <canvas id="scene" width="${WIDTH}" height="${HEIGHT}"></canvas>
  <div id="scrim"></div>
  <main id="hero">
    <div class="stack">
      <div class="title-row">
        ${logoInline}
        <div class="title-group">
          <h1>Cells</h1>
          <span class="version">${VERSION}</span>
        </div>
      </div>
      <p class="subtitle">Entity Component System<br>written in Blood.</p>
    </div>
  </main>

<script>
const FRAME = ${JSON.stringify(data)};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function drawBackground(ctx, w, h, tel) {
  const simTime = tel[1] || 0;
  const heartPhase = tel[3] || 0.35;
  const sysWave = clamp(tel[4] || 0.75, 0, 1.4);

  // Base arterial void gradient
  ctx.fillStyle = '#030001';
  ctx.fillRect(0, 0, w, h);

  // Deep lumen band across the middle
  const lumenGrad = ctx.createLinearGradient(0, 0, 0, h);
  lumenGrad.addColorStop(0.0, '#070002');
  lumenGrad.addColorStop(0.18, '#140205');
  lumenGrad.addColorStop(0.42, '#220207');
  lumenGrad.addColorStop(0.54, '#290309');
  lumenGrad.addColorStop(0.76, '#150205');
  lumenGrad.addColorStop(1.0, '#050001');
  ctx.fillStyle = lumenGrad;
  ctx.fillRect(0, 0, w, h);

  // Traveling systolic crest glow concentrated on the right two-thirds
  const crestX = w * (0.48 + 0.34 * ((heartPhase + 0.15) % 1.0));
  const crestGrad = ctx.createRadialGradient(crestX, h * 0.50, 20, crestX, h * 0.50, w * 0.48);
  const pulseAlpha = 0.24 + 0.22 * sysWave;
  crestGrad.addColorStop(0.0, 'rgba(130, 12, 26, ' + pulseAlpha.toFixed(3) + ')');
  crestGrad.addColorStop(0.45, 'rgba(72, 6, 16, ' + (pulseAlpha * 0.52).toFixed(3) + ')');
  crestGrad.addColorStop(1.0, 'rgba(3, 0, 1, 0)');
  ctx.fillStyle = crestGrad;
  ctx.fillRect(0, 0, w, h);

  // Subtle translucent plasma flow ribbons
  ctx.save();
  for (let i = 0; i < 11; i++) {
    const baseY = h * (0.14 + (i / 10) * 0.72);
    const amp = 10 + (i % 3) * 8;
    const freq = 0.0042 + (i % 4) * 0.0014;
    const phase = simTime * 0.9 + i * 1.17;
    const distFromCenter = Math.abs(baseY / h - 0.5) * 2.0;
    const alpha = (0.045 + (1 - distFromCenter) * 0.065) * (0.65 + 0.35 * sysWave);

    ctx.beginPath();
    for (let x = -20; x <= w + 20; x += 24) {
      const y = baseY + Math.sin(x * freq + phase) * amp + Math.cos(x * freq * 2.1 - phase * 0.7) * (amp * 0.32);
      if (x === -20) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(148, 16, 34, ' + alpha.toFixed(3) + ')';
    ctx.lineWidth = 10 + (i % 3) * 14;
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  ctx.restore();

  // Subtle undulating endothelial walls at top and bottom
  const drawWall = (isTop) => {
    ctx.beginPath();
    const edgeY = isTop ? 0 : h;
    ctx.moveTo(-20, edgeY);
    for (let x = -20; x <= w + 20; x += 20) {
      const ripple = Math.sin(x * 0.0065 + simTime * 0.5) * 14 + Math.cos(x * 0.015 - simTime * 0.3) * 6;
      const y = isTop ? 44 + ripple : h - 44 - ripple;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w + 20, edgeY);
    ctx.closePath();

    const wGrad = ctx.createLinearGradient(0, isTop ? 0 : h, 0, isTop ? 76 : h - 76);
    wGrad.addColorStop(0.0, 'rgba(6, 0, 2, 0.96)');
    wGrad.addColorStop(0.68, 'rgba(28, 3, 7, 0.72)');
    wGrad.addColorStop(1.0, 'rgba(92, 10, 22, 0.0)');
    ctx.fillStyle = wGrad;
    ctx.fill();
  };
  drawWall(true);
  drawWall(false);
}

function drawRBC(ctx, r, oxy, z, speed, angle, layer) {
  const tumble = Math.abs(Math.sin(angle * 0.85 + z * 4.7));
  const squash = 0.58 + 0.40 * (tumble * 0.82 + 0.18);
  const stretch = 1.0 + clamp(speed * 0.06, 0, 0.14);

  const shade = layer === 0 ? 0.46 : layer === 1 ? 0.78 : 1.06;
  const alpha = layer === 0 ? 0.70 : layer === 1 ? 0.90 : 0.98;

  ctx.save();
  ctx.rotate(angle);
  ctx.scale(stretch, squash);
  ctx.globalAlpha = alpha;

  // Soft ambient contact halo for mid and foreground layers
  if (layer >= 1) {
    const halo = ctx.createRadialGradient(0, 0, r * 0.55, 0, 0, r * 1.42);
    halo.addColorStop(0, 'rgba(4, 0, 1, ' + (layer === 2 ? '0.44' : '0.26') + ')');
    halo.addColorStop(1, 'rgba(4, 0, 1, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.42, 0, Math.PI * 2);
    ctx.fill();
  }

  // Biconcave disc body gradient (dark dimple -> rich arterial crimson rim -> darker outer edge)
  const body = ctx.createRadialGradient(-r * 0.16, -r * 0.18, r * 0.06, 0, 0, r);
  const rDeep = Math.round(clamp((28 + 18 * oxy) * shade, 0, 255));
  const gDeep = Math.round(clamp((2 + 2 * oxy) * shade, 0, 255));
  const bDeep = Math.round(clamp((5 + 4 * oxy) * shade, 0, 255));

  const rMid = Math.round(clamp((108 + 72 * oxy) * shade, 0, 255));
  const gMid = Math.round(clamp((8 + 12 * oxy) * shade, 0, 255));
  const bMid = Math.round(clamp((16 + 14 * oxy) * shade, 0, 255));

  const rRim = Math.round(clamp((148 + 78 * oxy) * shade, 0, 255));
  const gRim = Math.round(clamp((16 + 18 * oxy) * shade, 0, 255));
  const bRim = Math.round(clamp((26 + 20 * oxy) * shade, 0, 255));

  const rEdge = Math.round(clamp((46 + 24 * oxy) * shade, 0, 255));
  const gEdge = Math.round(clamp((3 + 3 * oxy) * shade, 0, 255));
  const bEdge = Math.round(clamp((8 + 4 * oxy) * shade, 0, 255));

  body.addColorStop(0.00, 'rgb(' + rDeep + ',' + gDeep + ',' + bDeep + ')');
  body.addColorStop(0.26, 'rgb(' + Math.round(rDeep * 1.25) + ',' + gDeep + ',' + bDeep + ')');
  body.addColorStop(0.58, 'rgb(' + rMid + ',' + gMid + ',' + bMid + ')');
  body.addColorStop(0.76, 'rgb(' + rRim + ',' + gRim + ',' + bRim + ')');
  body.addColorStop(0.94, 'rgb(' + rEdge + ',' + gEdge + ',' + bEdge + ')');
  body.addColorStop(1.00, 'rgba(' + rEdge + ',' + gEdge + ',' + bEdge + ', 0)');

  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();

  // Foreground crisp wet specular arc & Fresnel rim
  if (layer >= 1 && r >= 6) {
    ctx.strokeStyle = layer === 2
      ? 'rgba(255, 118, 128, 0.42)'
      : 'rgba(220, 74, 86, 0.24)';
    ctx.lineWidth = Math.max(0.8, r * 0.08);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.78, Math.PI * 1.05, Math.PI * 1.62);
    ctx.stroke();

    const spec = ctx.createRadialGradient(-r * 0.34, -r * 0.36, 0, -r * 0.34, -r * 0.36, r * 0.36);
    spec.addColorStop(0, layer === 2 ? 'rgba(255, 186, 192, 0.56)' : 'rgba(255, 130, 140, 0.28)');
    spec.addColorStop(1, 'rgba(255, 120, 130, 0)');
    ctx.fillStyle = spec;
    ctx.beginPath();
    ctx.arc(-r * 0.34, -r * 0.36, r * 0.36, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawPlatelet(ctx, r, angle, layer) {
  const shade = layer === 0 ? 0.5 : layer === 1 ? 0.8 : 1.05;
  ctx.save();
  ctx.rotate(angle);
  ctx.globalAlpha = layer === 0 ? 0.55 : layer === 1 ? 0.82 : 0.94;

  const pr = Math.max(2.0, r * 0.85);
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const rad = pr * (i % 2 === 0 ? 1.12 : 0.72);
    const px = Math.cos(a) * rad;
    const py = Math.sin(a) * rad * 0.78;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();

  const cr = Math.round(clamp(138 * shade, 0, 255));
  const cg = Math.round(clamp(22 * shade, 0, 255));
  const cb = Math.round(clamp(34 * shade, 0, 255));
  ctx.fillStyle = 'rgb(' + cr + ',' + cg + ',' + cb + ')';
  ctx.fill();
  ctx.restore();
}

function drawWBC(ctx, r, angle, layer) {
  const alpha = layer === 0 ? 0.55 : layer === 1 ? 0.82 : 0.92;
  ctx.save();
  ctx.rotate(angle);
  ctx.globalAlpha = alpha;

  // Soft translucent outer glow
  const halo = ctx.createRadialGradient(0, 0, r * 0.4, 0, 0, r * 1.45);
  halo.addColorStop(0, 'rgba(220, 74, 90, 0.24)');
  halo.addColorStop(1, 'rgba(180, 32, 48, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.45, 0, Math.PI * 2);
  ctx.fill();

  // Translucent ruby-pearl sphere body
  const sphere = ctx.createRadialGradient(-r * 0.28, -r * 0.28, r * 0.08, 0, 0, r);
  sphere.addColorStop(0.0, 'rgba(215, 118, 128, 0.90)');
  sphere.addColorStop(0.58, 'rgba(138, 32, 46, 0.86)');
  sphere.addColorStop(0.92, 'rgba(84, 14, 24, 0.82)');
  sphere.addColorStop(1.0, 'rgba(54, 6, 14, 0)');
  ctx.fillStyle = sphere;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();

  // Multi-lobed nucleus
  ctx.fillStyle = 'rgba(42, 4, 12, 0.68)';
  const lobes = [
    [-0.22, 0.12, 0.28],
    [0.21, 0.06, 0.26],
    [0.01, -0.22, 0.24],
  ];
  for (const [lx, ly, lr] of lobes) {
    ctx.beginPath();
    ctx.arc(r * lx, r * ly, r * lr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Soft rim highlight
  if (layer >= 1) {
    ctx.strokeStyle = 'rgba(255, 168, 178, 0.45)';
    ctx.lineWidth = Math.max(1.0, r * 0.07);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.90, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

function drawCell(ctx, c, layer) {
  const [sx, sy, pxRad, angle, z, role, oxygen, speed] = c;
  ctx.save();
  ctx.translate(sx, sy);
  if (role === 0) {
    drawRBC(ctx, pxRad, oxygen, z, speed, angle, layer);
  } else if (role === 1) {
    drawPlatelet(ctx, pxRad, angle, layer);
  } else if (role === 2) {
    drawWBC(ctx, pxRad, angle, layer);
  }
  ctx.restore();
}

function render() {
  const canvas = document.getElementById('scene');
  const ctx = canvas.getContext('2d');
  drawBackground(ctx, ${WIDTH}, ${HEIGHT}, FRAME.telemetry);

  // Layer 0 (deep defocused bokeh) rendered onto an offscreen canvas with blur.
  const bgLayer = document.createElement('canvas');
  bgLayer.width = ${WIDTH};
  bgLayer.height = ${HEIGHT};
  const bgCtx = bgLayer.getContext('2d');

  const midCells = [];
  const fgCells = [];
  for (const c of FRAME.cells) {
    const z = c[4];
    if (z < 0.33) {
      drawCell(bgCtx, c, 0);
    } else if (z < 0.68) {
      midCells.push(c);
    } else {
      fgCells.push(c);
    }
  }

  ctx.save();
  ctx.filter = 'blur(3px)';
  ctx.drawImage(bgLayer, 0, 0);
  ctx.restore();

  // Layer 1 (midground)
  for (const c of midCells) {
    drawCell(ctx, c, 1);
  }

  // Layer 2 (crisp foreground)
  for (const c of fgCells) {
    drawCell(ctx, c, 2);
  }
}

render();
</script>
</body>
</html>`;
}

async function main() {
  const data = await runSimulationFrame();
  const logoSvg = fs.readFileSync(LOGO_PATH, 'utf8').trim();
  const html = buildHtml(data, logoSvg);

  const tmpHtml = path.join(os.tmpdir(), `cells-og-${process.pid}.html`);
  fs.writeFileSync(tmpHtml, html, 'utf8');

  try {
    const url = pathToFileURL(tmpHtml).href;
    execFileSync(
      'google-chrome',
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        `--window-size=${WIDTH},${HEIGHT}`,
        '--force-device-scale-factor=1',
        `--screenshot=${OUT_PATH}`,
        url,
      ],
      { stdio: 'pipe', timeout: 20000 },
    );
  } finally {
    if (fs.existsSync(tmpHtml)) fs.unlinkSync(tmpHtml);
  }

  const stat = fs.statSync(OUT_PATH);
  console.log(
    `Generated ${path.relative(WEB_DIR, OUT_PATH)} (${stat.size} bytes) | ` +
    `${data.visibleCount}/${data.totalEntities} visible entities, ` +
    `tick ${Math.round(data.telemetry[0])}, systole ${data.telemetry[4].toFixed(2)}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
