// Neon City — Zero-dependency WebGPU dark Cyberpunk 2077 / Blade Runner noir renderer
// Pure core-spec WebGPU: zero external textures, zero optional features, 4x MSAA -> 1x fallback.
//
// Buffer strides (imported from neoncity_constants.js):
//   BUILDING_STRIDE = 12 : [x, z, w, d, h, style, hue, win_seed, spire_h, neon_mask, chunk_id, id]
//   SIGNAL_STRIDE   =  8 : [x, z, ns_state, ew_state, phase_t, queue, chunk_id, id]
//   CAR_STRIDE      = 12 : [x, y, z, yaw, speed, len, width, kind, hue, brake, siren, id]
//   FLYER_STRIDE    = 12 : [x, y, z, yaw, pitch, roll, speed, level, kind, hue, thrust, id]
//   PED_STRIDE      =  8 : [x, y, z, yaw, phase, hue, flags, id]
//     where ped state = floor(flags % 16.0), umbrella = flags >= 16.0
//
// Optional telemetry Float32Array convention (when named options are omitted):
//   [0] simTime, [1] lodTier (0..3), [2] rain (0..1),
//   [3] neonIntensity (0..2.5), [4] blackout (0..1), [5] rushHour (0..1)

import {
  HALF_CITY,
  BLOCK_SIZE,
  ROAD_WIDTH,
  SIDEWALK_WIDTH,
  DEFAULT_CITY_LAYOUT,
  BUILDING_STRIDE,
  SIGNAL_STRIDE,
  CAR_STRIDE,
  FLYER_STRIDE,
  PED_STRIDE,
} from './neoncity_constants.js';

// Uniform layout: 68 floats = 272 bytes (16-byte aligned)
// [0..15]  viewProj     (mat4x4)
// [16..31] invViewProj  (mat4x4)
// [32..35] camTime      (camPos.xyz, time)
// [36..39] cityParams   (rain, neonIntensity, blackout, lodTier)
// [40..43] focusPos     (x, y, z, flag)
// [44..47] viewport     (w, h, rushHour, simTime)
// [48..51] focusInfo    (focusId, halfCity, roadWidth, sidewalkWidth)
// [52..55] coast0       (rx, rz, phase2, phase3)
// [56..59] coast1       (phase5, amp2, amp3, amp5)
// [60..63] bay0         (bay_x, bay_z, bay_rx, bay_rz)
// [64..67] inlet0       (inlet_x, inlet_z, inlet_rx, inlet_rz)
const UNIFORM_FLOATS = 68;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;

const MIN_BUFFER_FLOATS = 64;
const RAIN_INSTANCE_COUNT = 320;

const ALPHA_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

const ADDITIVE_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};

function nextPow2(n) {
  let v = Math.max(n | 0, MIN_BUFFER_FLOATS);
  v -= 1;
  v |= v >> 1;
  v |= v >> 2;
  v |= v >> 4;
  v |= v >> 8;
  v |= v >> 16;
  return v + 1;
}

function finiteOr(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function makeStorageSlot(device, label) {
  const floats = MIN_BUFFER_FLOATS;
  const buffer = device.createBuffer({
    label,
    size: floats * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  return { label, floats, buffer };
}

function ensureStorageSlot(device, slot, neededFloats) {
  if (neededFloats <= slot.floats) return false;
  const nextFloats = nextPow2(neededFloats);
  const old = slot.buffer;
  slot.buffer = device.createBuffer({
    label: slot.label,
    size: nextFloats * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  slot.floats = nextFloats;
  if (old && typeof old.destroy === 'function') old.destroy();
  return true;
}

function writeFloatSlice(device, slot, arr, neededFloats) {
  if (!arr || neededFloats <= 0) return;
  const available = Math.min(neededFloats, arr.length);
  if (available <= 0) return;
  device.queue.writeBuffer(slot.buffer, 0, arr.buffer, arr.byteOffset, available * 4);
}

// ── Procedural Geometry Builders (pure JS, outward triangles) ────────────────

function pushVert(buf, x, y, z, nx, ny, nz, u, v, part) {
  buf.push(x, y, z, nx, ny, nz, u, v, part);
}

function pushQuad(buf, p0, p1, p2, p3, nx, ny, nz, u0, v0, u1, v1, part) {
  pushVert(buf, p0[0], p0[1], p0[2], nx, ny, nz, u0, v0, part);
  pushVert(buf, p1[0], p1[1], p1[2], nx, ny, nz, u1, v0, part);
  pushVert(buf, p2[0], p2[1], p2[2], nx, ny, nz, u1, v1, part);

  pushVert(buf, p0[0], p0[1], p0[2], nx, ny, nz, u0, v0, part);
  pushVert(buf, p2[0], p2[1], p2[2], nx, ny, nz, u1, v1, part);
  pushVert(buf, p3[0], p3[1], p3[2], nx, ny, nz, u0, v1, part);
}

function pushQuadAuto(buf, p0, p1, p2, p3, u0, v0, u1, v1, part) {
  const ux = p1[0] - p0[0];
  const uy = p1[1] - p0[1];
  const uz = p1[2] - p0[2];
  const vx = p3[0] - p0[0];
  const vy = p3[1] - p0[1];
  const vz = p3[2] - p0[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;
  pushQuad(buf, p0, p1, p2, p3, nx, ny, nz, u0, v0, u1, v1, part);
}

function pushBox(buf, x0, y0, z0, x1, y1, z1, part, skipBottom = false) {
  pushQuad(buf, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 0, 0, 1, 0, 0, 1, 1, part);
  pushQuad(buf, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], 0, 0, -1, 0, 0, 1, 1, part);
  pushQuad(buf, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], 1, 0, 0, 0, 0, 1, 1, part);
  pushQuad(buf, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], -1, 0, 0, 0, 0, 1, 1, part);
  pushQuad(buf, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], 0, 1, 0, 0, 0, 1, 1, part);
  if (!skipBottom) {
    pushQuad(buf, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], 0, -1, 0, 0, 0, 1, 1, part);
  }
}

// Tapered 8-corner frustum / sculpted wedge along Z
function pushTaperBox(buf, bot, top, part, skipBottom = false) {
  // bot = [x0, x1, z0, z1, y0], top = [x0, x1, z0, z1, y1]
  const [bx0, bx1, bz0, bz1, by] = bot;
  const [tx0, tx1, tz0, tz1, ty] = top;
  const p000 = [bx0, by, bz0];
  const p100 = [bx1, by, bz0];
  const p101 = [bx1, by, bz1];
  const p001 = [bx0, by, bz1];
  const p010 = [tx0, ty, tz0];
  const p110 = [tx1, ty, tz0];
  const p111 = [tx1, ty, tz1];
  const p011 = [tx0, ty, tz1];

  pushQuadAuto(buf, p001, p101, p111, p011, 0, 0, 1, 1, part); // +Z front
  pushQuadAuto(buf, p100, p000, p010, p110, 0, 0, 1, 1, part); // -Z back
  pushQuadAuto(buf, p101, p100, p110, p111, 0, 0, 1, 1, part); // +X right
  pushQuadAuto(buf, p000, p001, p011, p010, 0, 0, 1, 1, part); // -X left
  pushQuadAuto(buf, p011, p111, p110, p010, 0, 0, 1, 1, part); // +Y top
  if (!skipBottom) {
    pushQuadAuto(buf, p000, p100, p101, p001, 0, 0, 1, 1, part); // -Y bottom
  }
}

function pushTri(buf, a, b, c, nx, ny, nz, part) {
  pushVert(buf, a[0], a[1], a[2], nx, ny, nz, 0.5, 0.5, part);
  pushVert(buf, b[0], b[1], b[2], nx, ny, nz, 1.0, 0.0, part);
  pushVert(buf, c[0], c[1], c[2], nx, ny, nz, 0.0, 1.0, part);
}

// Low-poly wheel cylinder aligned along X axis (centered at cx, cy, cz)
function pushWheelX(buf, cx, cy, cz, radius, width, segs, part) {
  const hw = width * 0.5;
  for (let i = 0; i < segs; i += 1) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const y0 = cy + Math.sin(a0) * radius;
    const z0 = cz + Math.cos(a0) * radius;
    const y1 = cy + Math.sin(a1) * radius;
    const z1 = cz + Math.cos(a1) * radius;
    const am = (a0 + a1) * 0.5;
    const ny = Math.sin(am);
    const nz = Math.cos(am);
    pushQuad(buf, [cx - hw, y0, z0], [cx + hw, y0, z0], [cx + hw, y1, z1], [cx - hw, y1, z1], 0, ny, nz, 0, 0, 1, 1, part);
    // Outer cap (+X / -X) with uv.y encoded to distinguish hub rim
    pushTri(buf, [cx + hw, cy, cz], [cx + hw, y0, z0], [cx + hw, y1, z1], 1, 0, 0, part);
    pushTri(buf, [cx - hw, cy, cz], [cx - hw, y1, z1], [cx - hw, y0, z0], -1, 0, 0, part);
  }
}

// Downward-pointing tapered VTOL hover-jet plume cone (open bottom, uv.y: 0 top nozzle -> 1 bottom fade)
function pushPlumeCone(buf, cx, topY, cz, rTop, rBot, height, segs, part) {
  const botY = topY - height;
  for (let i = 0; i < segs; i += 1) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const p0 = [cx + Math.cos(a0) * rTop, topY, cz + Math.sin(a0) * rTop];
    const p1 = [cx + Math.cos(a1) * rTop, topY, cz + Math.sin(a1) * rTop];
    const p2 = [cx + Math.cos(a1) * rBot, botY, cz + Math.sin(a1) * rBot];
    const p3 = [cx + Math.cos(a0) * rBot, botY, cz + Math.sin(a0) * rBot];
    const am = (a0 + a1) * 0.5;
    pushQuad(buf, p0, p1, p2, p3, Math.cos(am), -0.15, Math.sin(am), i / segs, 0, (i + 1) / segs, 1, part);
  }
}

// 4800x4800 coastal peninsula & bay water plane (12x12 tessellated grid at y = 0)
function buildSlabMesh() {
  const buf = [];
  const half = 2400.0;
  const segs = 12;
  const step = (half * 2.0) / segs;
  for (let iz = 0; iz < segs; iz += 1) {
    for (let ix = 0; ix < segs; ix += 1) {
      const x0 = -half + ix * step;
      const x1 = x0 + step;
      const z0 = -half + iz * step;
      const z1 = z0 + step;
      pushQuad(buf, [x0, 0, z1], [x1, 0, z1], [x1, 0, z0], [x0, 0, z0], 0, 1, 0, x0, z1, x1, z0, 0);
    }
  }
  return new Float32Array(buf);
}

// Multi-part brutalist cyberpunk tower mesh (scaled & styled per instance in vs_building)
// part 0: main shaft [-0.5..0.5] x [0..1]
// part 1: stepped upper setback / crown housing / warehouse gable
// part 2: beveled rooftop cornice / corpo crown neon band
// part 3: tapered rooftop aviation spire / antenna mast
// part 4: blinking aviation beacon diamond atop spire
// part 5: stacked vertical & horizontal holographic signage panels
// part 6: laser-thin vertical corner neon accent strips
// part 7: street-level glowing motel/storefront awnings (y = 0..5.5m)
// part 8: rooftop AC units / mechanical vents
function buildBuildingMesh() {
  const buf = [];
  // part 0: main shaft
  pushBox(buf, -0.5, 0.0, -0.5, 0.5, 1.0, 0.5, 0, true);
  // part 1: upper setback / mechanical crown tier
  pushBox(buf, -0.35, 1.0, -0.35, 0.35, 1.10, 0.35, 1, true);
  // part 2: sleek glowing cornice / corpo crown rim band
  pushBox(buf, -0.514, 0.974, -0.514, 0.514, 1.004, 0.514, 2, false);
  // part 3: tapered rooftop spire
  const sr = 0.020;
  const st = 0.005;
  pushQuad(buf, [-sr, 1.0, sr], [sr, 1.0, sr], [st, 2.0, st], [-st, 2.0, st], 0, 0.1, 1, 0, 0, 1, 1, 3);
  pushQuad(buf, [sr, 1.0, -sr], [-sr, 1.0, -sr], [-st, 2.0, -st], [st, 2.0, -st], 0, 0.1, -1, 0, 0, 1, 1, 3);
  pushQuad(buf, [sr, 1.0, sr], [sr, 1.0, -sr], [st, 2.0, -st], [st, 2.0, st], 1, 0.1, 0, 0, 0, 1, 1, 3);
  pushQuad(buf, [-sr, 1.0, -sr], [-sr, 1.0, sr], [-st, 2.0, st], [-st, 2.0, -st], -1, 0.1, 0, 0, 0, 1, 1, 3);
  // part 4: aviation beacon diamond centered at (0, 2.0, 0) in spire local space
  const br = 0.042;
  pushBox(buf, -br, 2.0 - br, -br, br, 2.0 + br, br, 4, false);
  // part 5: stacked vertical & horizontal holographic signage panels proud on facades
  // Tall vertical neon blade sign (+Z / -Z / +X / -X) — uv.x encodes orientation for shader glyph direction
  pushQuad(buf, [0.22, 0.24, 0.535], [0.42, 0.24, 0.535], [0.42, 0.76, 0.535], [0.22, 0.76, 0.535], 0, 0, 1, 0, 0, 1, 1, 5);
  pushQuad(buf, [-0.42, 0.34, -0.535], [-0.22, 0.34, -0.535], [-0.22, 0.80, -0.535], [-0.42, 0.80, -0.535], 0, 0, -1, 0, 0, 1, 1, 5);
  pushQuad(buf, [0.535, 0.28, -0.22], [0.535, 0.28, -0.42], [0.535, 0.78, -0.42], [0.535, 0.78, -0.22], 1, 0, 0, 0, 0, 1, 1, 5);
  pushQuad(buf, [-0.535, 0.26, 0.42], [-0.535, 0.26, 0.22], [-0.535, 0.74, 0.22], [-0.535, 0.74, 0.42], -1, 0, 0, 0, 0, 1, 1, 5);
  // Wide upper billboard panel
  pushQuad(buf, [-0.36, 0.62, 0.526], [0.16, 0.62, 0.526], [0.16, 0.84, 0.526], [-0.36, 0.84, 0.526], 0, 0, 1, 0, 0, 1, 1, 5);
  pushQuad(buf, [0.526, 0.60, 0.34], [0.526, 0.60, -0.14], [0.526, 0.82, -0.14], [0.526, 0.82, 0.34], 1, 0, 0, 0, 0, 1, 1, 5);
  // part 6: laser-thin vertical corner neon accent strips
  const e = 0.506;
  const sw = 0.011;
  pushBox(buf, e - sw, 0.04, e - sw, e + sw, 0.985, e + sw, 6, true);
  pushBox(buf, -e - sw, 0.04, e - sw, -e + sw, 0.985, e + sw, 6, true);
  pushBox(buf, e - sw, 0.04, -e - sw, e + sw, 0.985, -e + sw, 6, true);
  pushBox(buf, -e - sw, 0.04, -e - sw, -e + sw, 0.985, -e + sw, 6, true);
  // part 7: street-level glowing storefront/motel awning band (y remapped in vs_building to 0..5.5m!)
  pushBox(buf, -0.56, 0.0, -0.56, 0.56, 1.0, 0.56, 7, false);
  // part 8: rooftop AC units & mechanical vents (sitting atop main shaft)
  pushBox(buf, -0.42, 1.0, 0.14, -0.16, 1.045, 0.40, 8, true);
  pushBox(buf, 0.14, 1.0, -0.42, 0.40, 1.04, -0.18, 8, true);
  return new Float32Array(buf);
}

// Intersection signal gantry sized for 16.0m wide boulevards (poles outside curb at +-8.55m)
// part 0: steel pole & cantilevered arms
// part 1: NS signal glowing orb
// part 2: EW signal glowing orb
// part 3: dark lamp visor housing
function buildSignalMesh() {
  const buf = [];
  pushBox(buf, 8.35, 0.0, 8.35, 8.75, 7.2, 8.75, 0, true);
  pushBox(buf, 2.6, 6.62, 8.41, 8.75, 6.94, 8.69, 0, false);
  pushBox(buf, 8.41, 6.62, 2.6, 8.69, 6.94, 8.75, 0, false);

  pushBox(buf, -8.75, 0.0, -8.75, -8.35, 7.2, -8.35, 0, true);
  pushBox(buf, -8.75, 6.62, -8.69, -2.6, 6.94, -8.41, 0, false);
  pushBox(buf, -8.69, 6.62, -8.75, -8.41, 6.94, -2.6, 0, false);

  // Dark lamp visor housings (part 3) positioned over active lanes (+-4.2m)
  pushBox(buf, 3.65, 6.18, 8.18, 4.75, 7.02, 8.92, 3, false);
  pushBox(buf, -4.75, 6.18, -8.92, -3.65, 7.02, -8.18, 3, false);
  pushBox(buf, 8.18, 6.18, 3.65, 8.92, 7.02, 4.75, 3, false);
  pushBox(buf, -8.92, 6.18, -4.75, -8.18, 7.02, -3.65, 3, false);

  // NS glowing orbs (part 1)
  pushBox(buf, 3.84, 6.28, 8.04, 4.56, 6.92, 9.06, 1, false);
  pushBox(buf, -4.56, 6.28, -9.06, -3.84, 6.92, -8.04, 1, false);

  // EW glowing orbs (part 2)
  pushBox(buf, 8.04, 6.28, 3.84, 9.06, 6.92, 4.56, 2, false);
  pushBox(buf, -9.06, 6.28, -4.56, -8.04, 6.92, -3.84, 2, false);

  return new Float32Array(buf);
}

// Sculpted multi-part cyberpunk ground vehicle mesh (forward = +Z, deformed per kind in vs_car)
// part 0: sculpted main chassis (lower beltline, hood, fenders, rear haunches)
// part 1: dark lower rocker skirt, front splitter & rear diffuser
// part 2: 4 sculpted wheel cylinders/arches (FL, FR, RL, RR)
// part 3: angled tinted greenhouse cabin (sloped windshield, roof, rear fastback glass)
// part 4: recessed dual LED headlights (+Z)
// part 5: full-width rear horizontal LED taillight bar (-Z)
// part 6: roof accessory (CAB amber holo-sign / NCPD flashing lightbar / TRUCK clearance markers)
// part 7: rear module (TRUCK tall armored cargo trailer / MUSCLE quad thrusters / louver deck)
// part 8: subtle side/corner marker pips
function buildCarMesh() {
  const buf = [];
  // part 0: sculpted tapered lower body (wider haunches, lower nose)
  pushTaperBox(buf, [-0.94, 0.94, -2.14, 2.18, 0.28], [-0.90, 0.90, -2.08, 2.04, 0.72], 0, false);
  // Sloped front hood bulge
  pushTaperBox(buf, [-0.78, 0.78, 0.56, 2.08, 0.72], [-0.72, 0.72, 0.42, 1.92, 0.84], 0, true);
  // Rear deck / haunch shoulders
  pushTaperBox(buf, [-0.92, 0.92, -2.08, -0.78, 0.72], [-0.84, 0.84, -2.00, -0.74, 0.86], 0, true);

  // part 1: dark lower rocker skirt, front splitter & rear diffuser
  pushBox(buf, -0.98, 0.16, -2.18, 0.98, 0.29, 2.22, 1, false);
  // Slight side wheel-arch fender flares
  pushBox(buf, -1.01, 0.26, 0.92, -0.90, 0.66, 1.72, 1, true);
  pushBox(buf, 0.90, 0.26, 0.92, 1.01, 0.66, 1.72, 1, true);
  pushBox(buf, -1.02, 0.26, -1.78, -0.90, 0.68, -0.96, 1, true);
  pushBox(buf, 0.90, 0.26, -1.78, 1.02, 0.68, -0.96, 1, true);

  // part 2: 4 low-poly wheel cylinders (radius 0.34, width 0.28)
  pushWheelX(buf, -0.92, 0.34, 1.32, 0.34, 0.28, 8, 2);
  pushWheelX(buf, 0.92, 0.34, 1.32, 0.34, 0.28, 8, 2);
  pushWheelX(buf, -0.93, 0.35, -1.36, 0.35, 0.30, 8, 2);
  pushWheelX(buf, 0.93, 0.35, -1.36, 0.35, 0.30, 8, 2);

  // part 3: angled tinted greenhouse cabin
  pushTaperBox(buf, [-0.80, 0.80, -1.36, 0.82, 0.78], [-0.66, 0.66, -0.78, 0.32, 1.24], 3, true);

  // part 4: recessed dual LED headlights (+Z)
  pushBox(buf, -0.82, 0.44, 2.08, -0.34, 0.56, 2.20, 4, false);
  pushBox(buf, 0.34, 0.44, 2.08, 0.82, 0.56, 2.20, 4, false);

  // part 5: full-width rear horizontal LED taillight bar (-Z)
  pushBox(buf, -0.86, 0.52, -2.18, 0.86, 0.64, -2.06, 5, false);

  // part 6: roof accessory bar (CAB sign / NCPD red-blue lightbar / TRUCK clearance markers)
  pushBox(buf, -0.52, 1.24, -0.24, 0.52, 1.44, 0.16, 6, true);

  // part 7: rear module (box container for TRUCK, quad thruster deck for MUSCLE)
  pushBox(buf, -0.88, 0.72, -2.14, 0.88, 1.18, -0.78, 7, true);

  // part 8: corner marker pips (front & rear)
  pushQuad(buf, [-0.97, 0.38, 2.04], [-0.84, 0.38, 2.18], [-0.84, 0.50, 2.18], [-0.97, 0.50, 2.04], -0.6, 0, 0.8, 0.2, 0, 0.2, 1, 8);
  pushQuad(buf, [0.84, 0.38, 2.18], [0.97, 0.38, 2.04], [0.97, 0.50, 2.04], [0.84, 0.50, 2.18], 0.6, 0, 0.8, 0.8, 0, 0.8, 1, 8);
  pushQuad(buf, [-0.97, 0.40, -2.06], [-0.84, 0.40, -2.18], [-0.84, 0.52, -2.18], [-0.97, 0.52, -2.06], -0.6, 0, -0.8, 0.2, 0, 0.2, 1, 8);
  pushQuad(buf, [0.84, 0.40, -2.18], [0.97, 0.40, -2.06], [0.97, 0.52, -2.06], [0.84, 0.52, -2.18], 0.6, 0, -0.8, 0.8, 0, 0.8, 1, 8);

  return new Float32Array(buf);
}

// Sculpted multi-part VTOL flying vehicle mesh (forward = +Z, deformed per kind in vs_flyer)
// part 0: central fuselage hull + tapered nosecone
// part 1: tinted cockpit canopy dome
// part 2: twin/quad side nacelles & VTOL thruster ducts
// part 3: rear plasma engine exhaust nozzles (-Z)
// part 4: wingtip nav lights & SKY NCPD alternating red/blue strobe bar
// part 5: belly cargo pod / landing skids
// part 6: downward glowing cyan/white VTOL hover-jet plume cones (active when level>=2.5 || thrust>1.2)
function buildFlyerMesh() {
  const buf = [];
  // part 0: sculpted fuselage & pointed nose
  pushTaperBox(buf, [-0.88, 0.88, -2.35, 1.45, -0.30], [-0.72, 0.72, -2.05, 1.25, 0.34], 0, false);
  pushTaperBox(buf, [-0.72, 0.72, 1.45, 2.55, -0.18], [-0.46, 0.46, 1.25, 2.30, 0.14], 0, false);
  // Twin vertical tail stabilizers
  pushBox(buf, -0.84, 0.18, -2.32, -0.66, 0.76, -1.55, 0, true);
  pushBox(buf, 0.66, 0.18, -2.32, 0.84, 0.76, -1.55, 0, true);

  // part 1: tinted cockpit canopy
  pushTaperBox(buf, [-0.62, 0.62, -0.65, 1.45, 0.30], [-0.44, 0.44, -0.45, 0.92, 0.68], 1, true);

  // part 2: front & rear outrigger ducted VTOL nacelles
  pushBox(buf, -1.92, -0.22, -1.95, -0.92, 0.20, -0.45, 2, false);
  pushBox(buf, 0.92, -0.22, -1.95, 1.92, 0.20, -0.45, 2, false);
  pushBox(buf, -1.86, -0.20, 0.25, -0.88, 0.18, 1.75, 2, false);
  pushBox(buf, 0.88, -0.20, 0.25, 1.86, 0.18, 1.75, 2, false);
  // Connecting wing struts
  pushBox(buf, -1.05, -0.10, -1.45, 1.05, 0.10, 1.15, 0, false);

  // part 3: twin rear plasma engine exhaust nozzles (-Z)
  pushBox(buf, -1.66, -0.18, -2.22, -1.16, 0.18, -1.88, 3, false);
  pushBox(buf, 1.16, -0.18, -2.22, 1.66, 0.18, -1.88, 3, false);
  pushBox(buf, -0.42, -0.14, -2.48, 0.42, 0.14, -2.28, 3, false);

  // part 4: wingtip nav strobes (uv.x: 0.2 left, 0.8 right) & tactical roof lightbar
  pushQuad(buf, [-2.04, 0.04, 0.85], [-1.84, 0.04, 0.85], [-1.84, 0.24, 0.85], [-2.04, 0.24, 0.85], 0, 0, 1, 0.2, 0, 0.2, 1, 4);
  pushQuad(buf, [1.84, 0.04, 0.85], [2.04, 0.04, 0.85], [2.04, 0.24, 0.85], [1.84, 0.24, 0.85], 0, 0, 1, 0.8, 0, 0.8, 1, 4);
  pushBox(buf, -0.48, 0.68, -0.18, 0.48, 0.88, 0.20, 4, true);

  // part 5: belly cargo pod / tactical sensor core
  pushBox(buf, -0.46, -0.58, -0.78, 0.46, -0.26, 0.78, 5, false);

  // part 6: downward glowing VTOL hover-jet plume cones under all 4 nacelles
  pushPlumeCone(buf, -1.42, -0.20, -1.20, 0.30, 0.72, 4.6, 8, 6);
  pushPlumeCone(buf, 1.42, -0.20, -1.20, 0.30, 0.72, 4.6, 8, 6);
  pushPlumeCone(buf, -1.36, -0.18, 1.00, 0.28, 0.68, 4.6, 8, 6);
  pushPlumeCone(buf, 1.36, -0.18, 1.00, 0.28, 0.68, 4.6, 8, 6);

  return new Float32Array(buf);
}

// Multi-state articulated pedestrian silhouette
// part 0: left leg
// part 1: right leg
// part 2: dark trench-coat torso
// part 3: head
// part 4: left/right arms (uv.x < 0.5 left, >= 0.5 right)
// part 5: glowing neon collar/trim + holo-comm pip (uv.y > 0.75)
// part 6: translucent glowing rain umbrella dome
function buildPedMesh() {
  const buf = [];
  // part 0: left leg
  pushBox(buf, -0.16, 0.0, -0.09, -0.02, 0.68, 0.09, 0, true);
  // part 1: right leg
  pushBox(buf, 0.02, 0.0, -0.09, 0.16, 0.68, 0.09, 1, true);
  // part 2: trench-coat torso (flared hem)
  pushTaperBox(buf, [-0.24, 0.24, -0.17, 0.17, 0.48], [-0.19, 0.19, -0.13, 0.13, 1.28], 2, false);
  // part 3: head
  pushBox(buf, -0.13, 1.32, -0.13, 0.13, 1.60, 0.13, 3, false);
  // part 4: left arm (uv.x = 0.2) and right arm (uv.x = 0.8)
  pushQuad(buf, [-0.29, 0.78, -0.06], [-0.21, 0.78, -0.06], [-0.21, 1.24, 0.06], [-0.29, 1.24, 0.06], -1, 0, 0, 0.2, 0, 0.2, 1, 4);
  pushQuad(buf, [-0.29, 0.78, 0.06], [-0.21, 0.78, 0.06], [-0.21, 1.24, -0.06], [-0.29, 1.24, -0.06], 0, 0, 1, 0.2, 0, 0.2, 1, 4);
  pushQuad(buf, [0.21, 0.78, -0.06], [0.29, 0.78, -0.06], [0.29, 1.24, 0.06], [0.21, 1.24, 0.06], 1, 0, 0, 0.8, 0, 0.8, 1, 4);
  pushQuad(buf, [0.21, 0.78, 0.06], [0.29, 0.78, 0.06], [0.29, 1.24, -0.06], [0.21, 1.24, -0.06], 0, 0, 1, 0.8, 0, 0.8, 1, 4);
  // part 5: glowing neon collar / shoulder trim
  pushBox(buf, -0.21, 1.18, -0.15, 0.21, 1.28, 0.15, 5, false);
  // Tiny holo-comm / attention pip (part 7 — positioned near face/hand in vs_ped)
  pushQuad(buf, [-0.07, 1.40, 0.24], [0.07, 1.40, 0.24], [0.07, 1.54, 0.24], [-0.07, 1.54, 0.24], 0, 0, 1, 0, 0, 1, 1, 7);
  pushQuad(buf, [-0.07, 1.40, 0.24], [0.07, 1.40, 0.24], [0.07, 1.54, 0.24], [-0.07, 1.54, 0.24], 0, 0, -1, 0, 0, 1, 1, 7);
  // part 6: 8-segment translucent neon rain umbrella canopy
  const segs = 8;
  const radius = 0.68;
  const rimY = 1.76;
  const apex = [0, 2.04, 0];
  for (let i = 0; i < segs; i += 1) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const p0 = [Math.cos(a0) * radius, rimY, Math.sin(a0) * radius];
    const p1 = [Math.cos(a1) * radius, rimY, Math.sin(a1) * radius];
    const mx = Math.cos((a0 + a1) * 0.5) * 0.55;
    const mz = Math.sin((a0 + a1) * 0.5) * 0.55;
    pushTri(buf, p0, p1, apex, mx, 0.82, mz, 6);
  }
  return new Float32Array(buf);
}

// ── Shared WGSL Prelude ──────────────────────────────────────────────────────

const COMMON_WGSL = /* wgsl */ `
struct Uniforms {
  viewProj    : mat4x4<f32>,
  invViewProj : mat4x4<f32>,
  camTime     : vec4<f32>, // xyz = camPos, w = time
  cityParams  : vec4<f32>, // x = rain, y = neonIntensity, z = blackout, w = lodTier
  focusPos    : vec4<f32>, // xyz = focus world pos, w = flag
  viewport    : vec4<f32>, // x = width, y = height, z = rushHour, w = simTime
  focusInfo   : vec4<f32>, // x = focusId, y = halfCity, z = roadWidth, w = sidewalkWidth
  coast0      : vec4<f32>, // rx, rz, phase2, phase3
  coast1      : vec4<f32>, // phase5, amp2, amp3, amp5
  bay0        : vec4<f32>, // bay_x, bay_z, bay_rx, bay_rz
  inlet0      : vec4<f32>, // inlet_x, inlet_z, inlet_rx, inlet_rz
};

@group(0) @binding(0) var<uniform> u : Uniforms;

fn hash11(p : f32) -> f32 {
  var q = fract(p * 0.1031);
  q *= q + 33.33;
  q *= q + q;
  return fract(q);
}

fn hash21(p : vec2<f32>) -> f32 {
  var q = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn value_noise(p : vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let s = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

fn fbm2(p : vec2<f32>) -> f32 {
  var sum = 0.0;
  var amp = 0.5;
  var q = p;
  for (var i = 0; i < 4; i = i + 1) {
    sum += amp * value_noise(q);
    q = q * 2.03 + vec2<f32>(17.1, 31.7);
    amp *= 0.5;
  }
  return sum;
}

// Cyberpunk 2077 / Blade Runner noir signage palette: cyan, crimson, sodium amber, harbor teal, coral, rose-crimson
fn neon_palette(h : f32) -> vec3<f32> {
  let x = fract(h) * 6.0;
  let idx = i32(floor(x)) % 6;
  let f = fract(x);
  let c0 = vec3<f32>(0.00, 0.91, 1.00); // cyan #00e8ff
  let c1 = vec3<f32>(1.00, 0.13, 0.33); // crimson #ff2255
  let c2 = vec3<f32>(1.00, 0.61, 0.16); // sodium amber #ff9c28
  let c3 = vec3<f32>(0.04, 0.80, 0.74); // harbor teal
  let c4 = vec3<f32>(1.00, 0.28, 0.16); // neon coral-orange
  let c5 = vec3<f32>(0.95, 0.10, 0.48); // deep rose-crimson
  if (idx == 0) { return mix(c0, c1, f); }
  if (idx == 1) { return mix(c1, c2, f); }
  if (idx == 2) { return mix(c2, c3, f); }
  if (idx == 3) { return mix(c3, c4, f); }
  if (idx == 4) { return mix(c4, c5, f); }
  return mix(c5, c0, f);
}

fn aces_tonemap(x : vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn to_display(linearCol : vec3<f32>) -> vec3<f32> {
  // Slightly richer/darker exposure so obsidian concrete & wet asphalt stay deep noir
  let exposed = max(linearCol, vec3<f32>(0.0)) * 0.88;
  let mapped = aces_tonemap(exposed);
  return pow(max(mapped, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
}

fn safe_norm(v : vec3<f32>) -> vec3<f32> {
  return v / max(length(v), 1e-5);
}

fn fog_color(rayDir : vec3<f32>) -> vec3<f32> {
  let neon = clamp(u.cityParams.y, 0.0, 2.5);
  let blk = clamp(u.cityParams.z, 0.0, 1.0);
  let lightMul = mix(1.0, 0.18, blk) * mix(0.60, 1.32, clamp(neon * 0.58, 0.0, 1.0));
  let up = clamp(rayDir.y, 0.0, 1.0);
  let zenith = vec3<f32>(0.005, 0.009, 0.018);
  let horizon = vec3<f32>(0.018, 0.024, 0.042);
  let base = mix(horizon, zenith, pow(max(up, 0.0), 0.62));
  let horizBand = exp(-abs(rayDir.y) * 6.0);
  let sideGlow = 0.5 + 0.5 * rayDir.x;
  let smogCrimson = vec3<f32>(0.088, 0.012, 0.030) * (1.0 - sideGlow);
  let smogTeal = vec3<f32>(0.010, 0.056, 0.088) * sideGlow;
  return base + (smogCrimson + smogTeal) * horizBand * lightMul;
}

fn apply_fog(col : vec3<f32>, worldPos : vec3<f32>) -> vec3<f32> {
  let delta = worldPos - u.camTime.xyz;
  let dist = length(delta);
  let rd = delta / max(dist, 1e-4);
  let rain = clamp(u.cityParams.x, 0.0, 1.0);
  // Deep midnight atmospheric mist starting around 260m and enveloping distant skyscrapers by 1950m
  let distRamp = smoothstep(260.0, 1950.0, dist);
  let density = mix(0.00038, 0.00066, rain);
  let expHaze = 1.0 - exp(-pow(max(dist * density, 0.0), 1.45));
  let lowMist = (1.0 - smoothstep(-10.0, 125.0, worldPos.y)) * 0.22 * smoothstep(220.0, 1150.0, dist);
  let amount = clamp(max(distRamp * 0.88, expHaze * 0.82) + lowMist, 0.0, 0.92);
  return mix(col, fog_color(rd), amount);
}

fn blackout_factor(seed : f32) -> f32 {
  let blk = clamp(u.cityParams.z, 0.0, 1.0);
  if (blk <= 0.001) { return 1.0; }
  let t = u.camTime.w;
  let flicker = step(0.32, hash11(floor(t * 9.0) + seed * 41.7));
  let stagger = smoothstep(seed * 0.55, seed * 0.55 + 0.42, blk);
  let dim = mix(1.0, 0.07 + 0.20 * flicker, stagger);
  return mix(1.0, dim, blk);
}

fn rotate_y(p : vec3<f32>, yaw : f32) -> vec3<f32> {
  let c = cos(yaw);
  let s = sin(yaw);
  return vec3<f32>(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);
}

// Exact procedural coastal peninsula + bay water SDF matching JS inCityPoint and Blood CityLayout.contains
// Returns > 0 inside city land, < 0 in harbor bay water, ~0 at shoreline seawall
fn coast_signed(x : f32, z : f32) -> f32 {
  let crx = max(u.coast0.x, 100.0);
  let crz = max(u.coast0.y, 100.0);
  let nx = x / crx;
  let nz = z / crz;
  let theta = select(atan2(nz, nx), 0.0, (abs(nx) + abs(nz)) < 1e-6);
  let coast = 1.0
    + u.coast1.y * sin(theta * 2.0 + u.coast0.z)
    - u.coast1.z * cos(theta * 3.0 + u.coast0.w)
    + u.coast1.w * sin(theta * 5.0 + u.coast1.x);
  let rAvg = (crx + crz) * 0.5;
  let dOuter = (1.0 - length(vec2<f32>(nx, nz)) / max(coast, 0.1)) * rAvg;
  let brx = max(u.bay0.z, 40.0);
  let brz = max(u.bay0.w, 40.0);
  let bayDx = (x - u.bay0.x) / brx;
  let bayDz = (z - u.bay0.y) / brz;
  let dBay = (sqrt(bayDx * bayDx + bayDz * bayDz) - 1.0) * ((brx + brz) * 0.5);
  let irx = max(u.inlet0.z, 40.0);
  let irz = max(u.inlet0.w, 40.0);
  let inDx = (x - u.inlet0.x) / irx;
  let inDz = (z - u.inlet0.y) / irz;
  let dInlet = (sqrt(inDx * inDx + inDz * inDz) - 1.0) * ((irx + irz) * 0.5);
  return min(dOuter, min(dBay, dInlet));
}

fn in_city_mask(x : f32, z : f32) -> bool {
  let crx = max(u.coast0.x, 100.0);
  let crz = max(u.coast0.y, 100.0);
  let nx = x / crx;
  let nz = z / crz;
  let theta = select(atan2(nz, nx), 0.0, (abs(nx) + abs(nz)) < 1e-6);
  let coast = 1.0
    + u.coast1.y * sin(theta * 2.0 + u.coast0.z)
    - u.coast1.z * cos(theta * 3.0 + u.coast0.w)
    + u.coast1.w * sin(theta * 5.0 + u.coast1.x);
  let brx = max(u.bay0.z, 40.0);
  let brz = max(u.bay0.w, 40.0);
  let bayDx = (x - u.bay0.x) / brx;
  let bayDz = (z - u.bay0.y) / brz;
  let irx = max(u.inlet0.z, 40.0);
  let irz = max(u.inlet0.w, 40.0);
  let inDx = (x - u.inlet0.x) / irx;
  let inDz = (z - u.inlet0.y) / irz;
  return (length(vec2<f32>(nx, nz)) / max(coast, 0.1)) <= 1.0
    && (bayDx * bayDx + bayDz * bayDz) >= 1.0
    && (inDx * inDx + inDz * inDz) >= 1.0;
}
`;

// ── 1. SKY SHADER (deep obsidian night sky, dark brooding low cloud deck, sharp zenith stars) ──

const SKY_WGSL = COMMON_WGSL + /* wgsl */ `
struct SkyOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) ndc : vec2<f32>,
};

@vertex fn vs_sky(@builtin(vertex_index) vid : u32) -> SkyOut {
  var pts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  var vout : SkyOut;
  vout.pos = vec4<f32>(pts[vid], 1.0, 1.0);
  vout.ndc = pts[vid];
  return vout;
}

@fragment fn fs_sky(fin : SkyOut) -> @location(0) vec4<f32> {
  let nearH = u.invViewProj * vec4<f32>(fin.ndc, 0.0, 1.0);
  let farH = u.invViewProj * vec4<f32>(fin.ndc, 1.0, 1.0);
  let nearW = nearH.xyz / max(abs(nearH.w), 1e-5);
  let farW = farH.xyz / max(abs(farH.w), 1e-5);
  let rd = safe_norm(farW - nearW);
  let t = u.camTime.w;
  let neon = clamp(u.cityParams.y, 0.0, 2.5);
  let blk = clamp(u.cityParams.z, 0.0, 1.0);
  let rain = clamp(u.cityParams.x, 0.0, 1.0);
  let cityGlow = mix(1.0, 0.16, blk) * mix(0.58, 1.35, clamp(neon * 0.56, 0.0, 1.0));

  // Deep obsidian midnight sky — NO bright pastel violet wash
  let up = clamp(rd.y, 0.0, 1.0);
  let dn = clamp(-rd.y, 0.0, 1.0);
  let zenith = vec3<f32>(0.005, 0.009, 0.018);
  let horizon = vec3<f32>(0.018, 0.024, 0.042);
  let nadir = vec3<f32>(0.004, 0.007, 0.014);
  var col = mix(horizon, zenith, pow(max(up, 0.0), 0.58));
  col = mix(col, nadir, pow(max(dn, 0.0), 0.72));

  // Subtle brooding crimson & cyan-teal lower smog bounce near horizon
  let hBand = exp(-pow(max(abs(rd.y + 0.015) * 4.8, 0.0), 1.6));
  let side = 0.5 + 0.5 * rd.x;
  let smogCrimson = vec3<f32>(0.115, 0.014, 0.036);
  let smogTeal = vec3<f32>(0.012, 0.072, 0.105);
  let smogAmber = vec3<f32>(0.082, 0.038, 0.012) * exp(-abs(rd.z + 0.3) * 3.0);
  col += (mix(smogCrimson, smogTeal, side) + smogAmber * 0.45) * hBand * 0.92 * cityGlow;

  // Dark brooding low cloud deck under-lit faintly by distant city smog
  if (rd.y > -0.05) {
    let cUv = rd.xz / max(abs(rd.y) + 0.24, 0.24);
    let cl1 = fbm2(cUv * 1.15 + vec2<f32>(t * 0.010, t * 0.005));
    let cl2 = fbm2(cUv * 2.10 + vec2<f32>(-t * 0.008, t * 0.006) + 5.7);
    let deck = smoothstep(0.36, 0.78, cl1 * 0.65 + cl2 * 0.35);
    let deckBand = smoothstep(-0.02, 0.10, rd.y) * exp(-max(rd.y, 0.0) * 2.8);
    let underLight = mix(vec3<f32>(0.095, 0.014, 0.034), vec3<f32>(0.012, 0.064, 0.095), smoothstep(-0.6, 0.6, rd.x));
    let cloudShadow = mix(vec3<f32>(0.003, 0.005, 0.010), underLight * (0.55 + rain * 0.45) * cityGlow, smoothstep(0.45, 0.85, cl2));
    col = mix(col, cloudShadow, deck * deckBand * (0.62 + rain * 0.22));
  }

  // Sparse sharp stars near zenith (attenuated by rain & low cloud cover)
  if (rd.y > 0.22) {
    let starCell = floor(rd.xz / max(rd.y, 0.22) * 145.0);
    let sh = hash21(starCell + 3.1);
    if (sh > 0.9978) {
      let twinkle = 0.72 + 0.28 * sin(t * 2.1 + sh * 140.0);
      let sFade = smoothstep(0.22, 0.58, rd.y) * (1.0 - rain * 0.82);
      let tint = mix(vec3<f32>(0.78, 0.88, 1.0), vec3<f32>(1.0, 0.86, 0.78), fract(sh * 29.7));
      col += tint * twinkle * sFade * 0.58;
    }
  }

  return vec4<f32>(to_display(col), 1.0);
}
`;

// ── 2. GROUND & HARBOR BAY SHADER (2800x2800 coastal peninsula, 32x32 wet road grid, seawall, bay water) ──

const GROUND_WGSL = COMMON_WGSL + /* wgsl */ `
struct GroundIn {
  @location(0) pos  : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @location(2) uv   : vec2<f32>,
  @location(3) part : f32,
};

struct GroundOut {
  @builtin(position) pos   : vec4<f32>,
  @location(0) worldPos    : vec3<f32>,
  @location(1) normal      : vec3<f32>,
  @location(2) uv          : vec2<f32>,
  @location(3) part        : f32,
};

@vertex fn vs_ground(vin : GroundIn) -> GroundOut {
  var vout : GroundOut;
  vout.pos = u.viewProj * vec4<f32>(vin.pos, 1.0);
  vout.worldPos = vin.pos;
  vout.normal = vin.norm;
  vout.uv = vin.uv;
  vout.part = vin.part;
  return vout;
}

@fragment fn fs_ground(fin : GroundOut) -> @location(0) vec4<f32> {
  let wp = fin.worldPos;
  let t = u.camTime.w;
  let rain = clamp(u.cityParams.x, 0.0, 1.0);
  let neon = clamp(u.cityParams.y, 0.0, 2.5);
  let blk = blackout_factor(0.12);
  let glowScale = blk * mix(0.58, 1.55, clamp(neon * 0.65, 0.0, 1.0));
  let halfCity = u.focusInfo.y;
  let roadW = u.focusInfo.z;
  let halfRoad = roadW * 0.5;
  let swW = u.focusInfo.w;
  let blockSize = ${BLOCK_SIZE.toFixed(2)};

  let onLand = in_city_mask(wp.x, wp.z);
  let sdf = coast_signed(wp.x, wp.z);
  let viewVec = u.camTime.xyz - wp;
  let V = safe_norm(viewVec);

  // ── Harbor Bay Water outside peninsula coastline ──
  if (!onLand) {
    let wUv = wp.xz * 0.085;
    let waveA = value_noise(wUv + vec2<f32>(t * 0.24, -t * 0.16));
    let waveB = value_noise(wUv * 2.15 + vec2<f32>(-t * 0.31, t * 0.22) + 4.3);
    let waveC = value_noise(wUv * 4.4 + vec2<f32>(t * 0.42, t * 0.18) + 9.1);
    let waveH = waveA * 0.5 + waveB * 0.32 + waveC * 0.18;
    let rippleX = (value_noise(wUv * 3.1 + vec2<f32>(0.25, t * 0.28)) - waveB) * 0.16;
    let rippleZ = (value_noise(wUv * 3.1 + vec2<f32>(t * 0.22, 0.25)) - waveB) * 0.16;
    let wNorm = safe_norm(vec3<f32>(rippleX, 1.0, rippleZ));

    // Dark obsidian harbor water base
    var water = vec3<f32>(0.003, 0.007, 0.015) + vec3<f32>(0.002, 0.005, 0.009) * waveH;
    let refl = reflect(-V, wNorm);
    let fres = pow(max(1.0 - max(dot(wNorm, V), 0.0), 0.0), 3.6);
    water += fog_color(refl) * (0.28 + fres * 0.95);

    // Distant glowing crimson/cyan/amber skyscraper shimmer columns stretching across dark bay
    let shoreDist = max(-sdf, 0.0);
    let shoreFade = exp(-shoreDist * 0.0028);
    let colBandA = pow(max(sin(wp.x * 0.048 + waveA * 3.2) * 0.5 + 0.5, 0.0), 5.0);
    let colBandB = pow(max(sin(wp.z * 0.042 + waveB * 3.6 + 1.4) * 0.5 + 0.5, 0.0), 5.0);
    let colBandC = pow(max(sin((wp.x - wp.z) * 0.031 + waveC * 2.8 + 2.7) * 0.5 + 0.5, 0.0), 6.0);
    let shimmer = 0.55 + 0.45 * sin(t * 2.4 + waveB * 9.0 + wp.x * 0.08 + wp.z * 0.06);
    let cityTint =
      vec3<f32>(0.00, 0.85, 1.00) * colBandA * 0.65 +
      vec3<f32>(1.00, 0.14, 0.34) * colBandB * 0.68 +
      vec3<f32>(1.00, 0.60, 0.16) * colBandC * 0.55;
    water += cityTint * shimmer * shoreFade * (0.14 + fres * 0.42 + rain * 0.10) * glowScale;

    // Subtle shoreline wave lap glint & dark wet seawall shadow
    let wallAO = smoothstep(0.0, 7.5, shoreDist);
    water *= 0.48 + 0.52 * wallAO;
    let lap = exp(-pow(max((shoreDist - (1.8 + 0.9 * sin(t * 2.0 + wp.x * 0.12 + wp.z * 0.11))) * 0.85, 0.0), 2.0));
    water += mix(vec3<f32>(0.10, 0.24, 0.32), vec3<f32>(0.24, 0.14, 0.18), 0.3) * lap * 0.45;

    return vec4<f32>(to_display(apply_fog(water, wp)), 1.0);
  }

  // ── Inside Coastal Peninsula City ──
  // Exact 32x32 wide boulevard grid centered at roadPos = -halfCity + k * blockSize
  let rx = abs(wp.x - round((wp.x + halfCity) / blockSize) * blockSize + halfCity);
  let rz = abs(wp.z - round((wp.z + halfCity) / blockSize) * blockSize + halfCity);

  let onRoadX = rx < halfRoad;
  let onRoadZ = rz < halfRoad;
  let isRoad = onRoadX || onRoadZ;
  let isIntersection = onRoadX && onRoadZ;
  let onSidewalk = !isRoad && (rx < (halfRoad + swW) || rz < (halfRoad + swW));

  let grain = value_noise(wp.xz * 2.2) * 0.55 + value_noise(wp.xz * 6.8) * 0.45;
  let puddleNoise = fbm2(wp.xz * 0.068 + vec2<f32>(2.1, 7.4));
  let puddle = smoothstep(0.40 - rain * 0.17, 0.64 - rain * 0.08, puddleNoise) * mix(0.28, 1.0, rain);

  var col = vec3<f32>(0.010, 0.012, 0.018);
  var specAmt = 0.10 + rain * 0.20;

  if (isRoad) {
    // Obsidian rain-slick asphalt (0.006..0.016)
    col = vec3<f32>(0.006, 0.007, 0.011) + vec3<f32>(0.007, 0.008, 0.010) * grain;
    specAmt = 0.28 + rain * 0.72 + puddle * 0.55;

    let laneOffsetX = abs(rx - 4.2);
    let laneOffsetZ = abs(rz - 4.2);
    if (!isIntersection) {
      // Subtle worn glossy tire tracks
      let tire = select(exp(-laneOffsetZ * laneOffsetZ * 1.4), exp(-laneOffsetX * laneOffsetX * 1.4), onRoadX);
      col *= 1.0 - tire * 0.26;

      // Double amber center median divider lines
      let medX = onRoadX && abs(rx - 0.24) < 0.11 && rz > (halfRoad + 4.35);
      let medZ = onRoadZ && abs(rz - 0.24) < 0.11 && rx > (halfRoad + 4.35);
      if (medX || medZ) {
        col += vec3<f32>(0.80, 0.50, 0.14) * 0.52 * mix(1.0, 0.62, blk);
      }

      // Outer dashed lane-divider lines separating inner & outer lanes at +-4.0m
      let dashZ = step(0.48, fract((wp.z + halfCity) / 6.4));
      let dashX = step(0.48, fract((wp.x + halfCity) / 6.4));
      let laneLineX = onRoadX && abs(rx - 4.0) < 0.10 && rz > (halfRoad + 4.35) && dashZ > 0.5;
      let laneLineZ = onRoadZ && abs(rz - 4.0) < 0.10 && rx > (halfRoad + 4.35) && dashX > 0.5;
      if (laneLineX || laneLineZ) {
        col += vec3<f32>(0.42, 0.52, 0.60) * 0.36 * mix(1.0, 0.65, blk);
      }

      // Crisp zebra crosswalk stripes approaching every wide intersection
      let cwX = onRoadX && rz > (halfRoad + 0.65) && rz < (halfRoad + 3.55) && step(0.46, fract((wp.x + halfRoad) / 1.5)) > 0.5;
      let cwZ = onRoadZ && rx > (halfRoad + 0.65) && rx < (halfRoad + 3.55) && step(0.46, fract((wp.z + halfRoad) / 1.5)) > 0.5;
      if (cwX || cwZ) {
        col += vec3<f32>(0.34, 0.39, 0.46) * 0.48;
      }

      // Stop bar before crosswalk
      let sbX = onRoadX && rz > (halfRoad + 3.80) && rz < (halfRoad + 4.15);
      let sbZ = onRoadZ && rx > (halfRoad + 3.80) && rx < (halfRoad + 4.15);
      if (sbX || sbZ) {
        col += vec3<f32>(0.42, 0.47, 0.54) * 0.38;
      }
    } else {
      // Dark wet intersection box with subtle specular border sheen
      col *= 1.08;
      let cornerX = abs(rx - halfRoad);
      let cornerZ = abs(rz - halfRoad);
      let boxBorder = 1.0 - smoothstep(0.06, 0.32, min(cornerX, cornerZ));
      col += vec3<f32>(0.08, 0.10, 0.14) * boxBorder * 0.42;
    }
  } else if (onSidewalk) {
    // Dark brutalist wet concrete sidewalk slabs with raised curb strip
    let tile = step(0.94, max(abs(fract(wp.x / 2.4) - 0.5) * 2.0, abs(fract(wp.z / 2.4) - 0.5) * 2.0));
    let curbDist = min(abs(rx - halfRoad), abs(rz - halfRoad));
    let curbEdge = 1.0 - smoothstep(0.0, 0.34, curbDist);
    let aoIn = smoothstep(halfRoad + swW - 0.35, halfRoad + swW, min(rx, rz));
    col = vec3<f32>(0.018, 0.020, 0.027) * (0.90 + grain * 0.24) * (1.0 - tile * 0.30);
    col *= 1.0 - aoIn * 0.24;
    let curbSeed = hash21(vec2<f32>(floor((wp.x + halfCity) / blockSize), floor((wp.z + halfCity) / blockSize)));
    let cCol = neon_palette(curbSeed * 0.8 + 0.02);
    col += vec3<f32>(0.032, 0.036, 0.044) * curbEdge + cCol * curbEdge * 0.11 * glowScale;
    specAmt = 0.16 + rain * 0.38 + puddle * 0.30;
  } else {
    // Inner block dark concrete/steel plaza deck
    let tile = step(0.95, max(abs(fract(wp.x / 4.0) - 0.5) * 2.0, abs(fract(wp.z / 4.0) - 0.5) * 2.0));
    col = vec3<f32>(0.012, 0.014, 0.020) * (0.86 + grain * 0.26) * (1.0 - tile * 0.32);
    specAmt = 0.12 + rain * 0.28 + puddle * 0.24;
  }

  // Glossy neon puddle reflection pools (crimson / cyan / amber) elongated along view ray
  let blockId = vec2<f32>(floor((wp.x + halfCity) / blockSize), floor((wp.z + halfCity) / blockSize));
  let bHue = hash21(blockId * 1.37 + 0.21);
  // Bias puddles strongly to crimson, cyan, and sodium amber signage reflections
  let poolSel = fract(bHue * 3.17);
  let reflA = mix(vec3<f32>(0.00, 0.88, 1.00), vec3<f32>(1.00, 0.13, 0.33), smoothstep(0.28, 0.72, poolSel));
  let reflB = mix(vec3<f32>(1.00, 0.58, 0.16), vec3<f32>(0.00, 0.82, 0.96), fract(poolSel * 2.31));
  let streakCoord = wp.xz * 0.16 + vec2<f32>(V.x, V.z) * 1.9;
  let streak = pow(max(value_noise(vec2<f32>(streakCoord.x * 1.3, streakCoord.y * 0.42 + 0.5)), 0.0), 2.5);
  let streak2 = pow(max(value_noise(vec2<f32>(streakCoord.x * 0.48 + 3.1, streakCoord.y * 1.45)), 0.0), 2.6);
  let fresnel = pow(max(1.0 - max(V.y, 0.0), 0.0), 2.9);
  let reflStrength = (puddle * 0.82 + specAmt * 0.26) * (0.28 + fresnel * 1.35) * glowScale;
  col += (reflA * streak + reflB * streak2) * reflStrength * (0.30 + rain * 0.65);

  // Subtle raindrop concentric ripples on wet puddles
  if (rain > 0.15 && puddle > 0.25 && length(viewVec) < 165.0) {
    let rCell = floor(wp.xz * 1.12);
    let rLocal = fract(wp.xz * 1.12) - 0.5;
    let rSeed = hash21(rCell + 11.7);
    let phase = fract(t * 1.45 + rSeed);
    let distR = length(rLocal);
    let ring = exp(-pow(max((distR - phase * 0.46) * 28.0, 0.0), 2.0)) * (1.0 - phase) * step(0.68, rSeed);
    col += mix(reflA, vec3<f32>(0.65, 0.85, 0.95), 0.45) * ring * rain * puddle * 0.36 * glowScale;
  }

  // Concrete seawall rim right along the coastal peninsula boundary
  let wallBand = 1.0 - smoothstep(0.0, 5.2, sdf);
  let wallOuter = 1.0 - smoothstep(0.0, 1.5, sdf);
  let bollard = step(0.92, fract((wp.x + wp.z) * 0.055)) * smoothstep(0.5, 1.4, sdf) * (1.0 - smoothstep(2.2, 3.6, sdf));
  col = mix(col, vec3<f32>(0.026, 0.030, 0.038) * (0.85 + grain * 0.3), wallBand * 0.85);
  col += vec3<f32>(0.04, 0.05, 0.065) * wallOuter;
  let seaLight = mix(vec3<f32>(1.0, 0.58, 0.16), vec3<f32>(0.0, 0.85, 1.0), step(0.5, fract((wp.x - wp.z) * 0.008)));
  col += seaLight * bollard * 1.35 * glowScale;

  // Focus ground ring pulse when inspecting an entity
  if (u.focusPos.w > 0.5) {
    let fDist = length(wp.xz - u.focusPos.xz);
    let ringR = 5.5 + sin(t * 3.8) * 0.65;
    let ring = exp(-pow(max((fDist - ringR) * 2.1, 0.0), 2.0));
    col += vec3<f32>(0.00, 0.92, 1.0) * ring * 1.55;
  }

  return vec4<f32>(to_display(apply_fog(col, wp)), 1.0);
}
`;

// ── 3. BUILDING SHADER (Corpo Mega, Downtown Neon, Sprawl, Waterfront) ──

const BUILDING_WGSL = COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> buildings : array<f32>;

struct BldIn {
  @location(0) pos  : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @location(2) uv   : vec2<f32>,
  @location(3) part : f32,
};

struct BldOut {
  @builtin(position) pos   : vec4<f32>,
  @location(0) worldPos    : vec3<f32>,
  @location(1) normal      : vec3<f32>,
  @location(2) uv          : vec2<f32>,
  @location(3) part        : f32,
  @location(4) @interpolate(flat) binfo0 : vec4<f32>, // w, d, h, style
  @location(5) @interpolate(flat) binfo1 : vec4<f32>, // hue, win_seed, spire_h, neon_mask
  @location(6) @interpolate(flat) binfo2 : vec4<f32>, // bx, bz, id, focusMatch
};

@vertex fn vs_building(vin : BldIn, @builtin(instance_index) iid : u32) -> BldOut {
  let base = iid * ${BUILDING_STRIDE}u;
  var vout : BldOut;
  if (base + 11u >= arrayLength(&buildings)) {
    vout.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return vout;
  }
  let bx = buildings[base + 0u];
  let bz = buildings[base + 1u];
  let bw = max(buildings[base + 2u], 1.0);
  let bd = max(buildings[base + 3u], 1.0);
  let bh = max(buildings[base + 4u], 2.0);
  let style = buildings[base + 5u];
  let hue = buildings[base + 6u];
  let winSeed = buildings[base + 7u];
  let spireH = max(buildings[base + 8u], 0.0);
  let neonMask = buildings[base + 9u];
  let bid = buildings[base + 11u];
  let maskInt = u32(max(neonMask, 0.0));

  var lp = vin.pos;
  let ln = vin.norm;
  let part = vin.part;
  let styleI = i32(max(round(style), 0.0)) % 4;
  let baseY = 0.04;

  var scale = vec3<f32>(bw, bh, bd);
  var yOff = baseY;

  if (part > 0.5 && part < 1.5) {
    // Upper stepped setback / crown variation by building style
    if (styleI == 0) {
      // CORPO MEGA: tall stepped monolithic upper tower resting flush on shaft top
      lp.y = 1.0 + (lp.y - 1.0) * 2.2;
      scale = vec3<f32>(bw * 0.90, bh, bd * 0.90);
    } else if (styleI == 1) {
      // DOWNTOWN NEON: sleek dark parapet penthouse
      scale = vec3<f32>(bw * 0.84, bh * 0.92, bd * 0.84);
      yOff = baseY + bh * 0.08;
    } else if (styleI == 2) {
      // SPRAWL: brutalist concrete bulkhead block
      lp.x = lp.x * 1.28;
      lp.z = lp.z * 0.82;
      scale = vec3<f32>(bw, bh * 0.97, bd);
      yOff = baseY + bh * 0.03;
    } else {
      // WATERFRONT: wide industrial roof ridge / silo cap
      lp.x = lp.x * 1.18;
      lp.z = lp.z * 1.18;
      scale = vec3<f32>(bw, bh * 0.94, bd);
      yOff = baseY + bh * 0.06;
    }
  } else if (part > 2.5 && part < 3.5) {
    // Aviation spire scaled by spire_h (dramatic on Corpo Mega)
    let effSpire = select(spireH, max(spireH, bh * 0.14), styleI == 0 && bh > 80.0);
    if (effSpire < 0.3) {
      scale = vec3<f32>(0.0);
    } else {
      let crownTop = select(bh, bh * 1.22, styleI == 0);
      lp.y = crownTop + (lp.y - 1.0) * effSpire;
      scale = vec3<f32>(max(bw * 0.48, 4.5), 1.0, max(bd * 0.48, 4.5));
      yOff = baseY;
    }
  } else if (part > 3.5 && part < 4.5) {
    // Blinking red/amber aviation beacon atop spire
    let effSpire = select(spireH, max(spireH, bh * 0.14), styleI == 0 && bh > 80.0);
    if (effSpire < 0.3 && styleI != 3) {
      scale = vec3<f32>(0.0);
    } else if (effSpire < 0.3) {
      // Waterfront warehouse corner hazard beacon
      let dOff = lp.y - 2.0;
      lp = vec3<f32>(lp.x * 12.0, bh + 0.8 + dOff * 12.0, lp.z * 12.0);
      scale = vec3<f32>(1.0);
      yOff = baseY;
    } else {
      let crownTop = select(bh, bh * 1.22, styleI == 0);
      let tipY = crownTop + effSpire;
      let dOff = lp.y - 2.0;
      lp = vec3<f32>(lp.x * 14.0, tipY + dOff * 14.0, lp.z * 14.0);
      scale = vec3<f32>(1.0);
      yOff = baseY;
    }
  } else if (part > 4.5 && part < 5.5) {
    // Stacked vertical/horizontal holographic signs (heavily featured on Downtown Neon & tall Corpo)
    let showBoard = bh > 12.0 && (styleI == 1 || (styleI == 0 && (maskInt & 6u) != 0u) || (styleI == 2 && hash11(winSeed * 3.1) > 0.65));
    if (!showBoard) {
      scale = vec3<f32>(0.0);
    }
  } else if (part > 5.5 && part < 6.5) {
    // Laser-thin vertical corner neon strips (Corpo Mega & selected Downtown)
    let showStrips = styleI == 0 || (styleI == 1 && ((maskInt & 1u) != 0u || hash11(winSeed * 7.3) > 0.38));
    if (!showStrips) {
      scale = vec3<f32>(0.0);
    }
  } else if (part > 6.5 && part < 7.5) {
    // Street-level glowing motel/storefront awnings at y = 0..5.5m
    let showAwning = (styleI == 1 || (styleI == 2 && hash11(winSeed * 5.7) > 0.45) || (styleI == 3 && hash11(winSeed * 2.9) > 0.55));
    if (!showAwning) {
      scale = vec3<f32>(0.0);
    } else {
      let awnY = 3.2 + lp.y * 2.2;
      lp.y = awnY;
      scale = vec3<f32>(bw, 1.0, bd);
      yOff = baseY;
    }
  } else if (part > 7.5) {
    // Rooftop AC units / vents
    if (styleI == 0 && bh > 90.0) {
      scale = vec3<f32>(0.0);
    }
  }

  let wp = vec3<f32>(bx + lp.x * scale.x, yOff + lp.y * scale.y, bz + lp.z * scale.z);
  let wn = safe_norm(ln / max(scale, vec3<f32>(1e-4)));

  var focusMatch = 0.0;
  if (u.focusPos.w > 0.5) {
    if (abs(bid - u.focusInfo.x) < 0.25 && u.focusInfo.x > 0.0) {
      focusMatch = 1.0;
    } else if (length(vec2<f32>(bx - u.focusPos.x, bz - u.focusPos.z)) < 4.5) {
      focusMatch = 1.0;
    }
  }

  vout.pos = u.viewProj * vec4<f32>(wp, 1.0);
  vout.worldPos = wp;
  vout.normal = wn;
  vout.uv = vin.uv;
  vout.part = part;
  vout.binfo0 = vec4<f32>(bw, bd, bh, style);
  vout.binfo1 = vec4<f32>(hue, winSeed, spireH, neonMask);
  vout.binfo2 = vec4<f32>(bx, bz, bid, focusMatch);
  return vout;
}

@fragment fn fs_building(fin : BldOut) -> @location(0) vec4<f32> {
  let wp = fin.worldPos;
  let N = safe_norm(fin.normal);
  let V = safe_norm(u.camTime.xyz - wp);
  let t = u.camTime.w;
  let neon = clamp(u.cityParams.y, 0.0, 2.5);
  let rain = clamp(u.cityParams.x, 0.0, 1.0);
  let bw = fin.binfo0.x;
  let bd = fin.binfo0.y;
  let bh = fin.binfo0.z;
  let styleI = i32(max(round(fin.binfo0.w), 0.0)) % 4;
  let hue = fin.binfo1.x;
  let seed = fin.binfo1.y;
  let maskInt = u32(max(fin.binfo1.w, 0.0));
  let focusMatch = fin.binfo2.w;

  let accent = neon_palette(hue);
  let altAccent = neon_palette(hue + 0.34);
  let blk = blackout_factor(hash11(seed * 2.71));
  let surge = mix(0.62, 1.65, clamp(neon * 0.65, 0.0, 1.0));
  let neonMul = blk * surge;

  // Part 4: Blinking red aviation beacon / waterfront amber hazard beacon
  if (fin.part > 3.5 && fin.part < 4.5) {
    let blink = pow(max(0.5 + 0.5 * sin(t * 3.4 + seed * 17.0), 0.0), 6.0);
    let bCol = select(vec3<f32>(1.0, 0.10, 0.08), vec3<f32>(1.0, 0.58, 0.12), styleI == 3);
    let col = bCol * (0.24 + blink * 4.2) * mix(1.0, 0.55, u.cityParams.z);
    return vec4<f32>(to_display(apply_fog(col, wp)), 1.0);
  }

  // Part 3: Dark gunmetal tapered spire with subtle rim glint
  if (fin.part > 2.5 && fin.part < 3.5) {
    let rim = pow(max(1.0 - abs(dot(N, V)), 0.0), 2.8);
    let col = vec3<f32>(0.025, 0.030, 0.042) + accent * (0.14 + rim * 0.55) * neonMul;
    return vec4<f32>(to_display(apply_fog(col, wp)), 1.0);
  }

  // Part 6: Laser-thin vertical corner neon accent strips
  if (fin.part > 5.5 && fin.part < 6.5) {
    let stripCol = select(accent, mix(vec3<f32>(0.0, 0.91, 1.0), vec3<f32>(1.0, 0.13, 0.33), step(0.5, hash11(seed * 9.1))), styleI == 0);
    let pulse = 0.88 + 0.12 * sin(t * 2.0 + seed * 9.0 + wp.y * 0.05);
    let fade = smoothstep(0.0, 4.0, wp.y);
    let col = stripCol * (2.35 * pulse * fade) * neonMul;
    return vec4<f32>(to_display(apply_fog(col, wp)), 1.0);
  }

  // Part 2: Glowing rooftop cornice / upper corpo crown band
  if (fin.part > 1.5 && fin.part < 2.5) {
    let isSide = abs(N.y) < 0.5;
    let crownTint = select(accent, mix(vec3<f32>(0.0, 0.91, 1.0), vec3<f32>(1.0, 0.13, 0.33), step(0.52, seed)), styleI == 0);
    let col = select(
      vec3<f32>(0.022, 0.026, 0.034) + crownTint * 0.16 * neonMul,
      crownTint * select(1.45, 2.45, styleI == 0) * neonMul,
      isSide,
    );
    return vec4<f32>(to_display(apply_fog(col, wp)), 1.0);
  }

  // Part 5: Vivid stacked vertical & horizontal holographic signage panels
  if (fin.part > 4.5 && fin.part < 5.5) {
    let uv = fin.uv;
    let border = max(smoothstep(0.88, 0.98, abs(uv.x * 2.0 - 1.0)), smoothstep(0.88, 0.98, abs(uv.y * 2.0 - 1.0)));
    let scan = 0.78 + 0.22 * sin(uv.y * 54.0 - t * 5.2);
    let glyphBlock = step(0.44, value_noise(vec2<f32>(uv.x * 6.0 + floor(t * 0.45), uv.y * 12.0 + seed * 11.0)));
    let bars = step(0.62, fract(uv.y * 5.0 + seed * 3.7));
    let flicker = 0.90 + 0.10 * sin(t * 21.0 + seed * 47.0);
    let signTint = select(accent, mix(vec3<f32>(1.0, 0.13, 0.33), vec3<f32>(0.0, 0.91, 1.0), step(0.45, hash11(seed * 6.13))), styleI == 1);
    let grad = mix(signTint, altAccent, uv.y * 0.75 + uv.x * 0.25);
    var col = vec3<f32>(0.02, 0.02, 0.03) + grad * (0.30 + glyphBlock * 0.95 + bars * 0.30) * scan * flicker;
    col = mix(col, signTint * 1.9, border);
    col *= 1.65 * neonMul;
    return vec4<f32>(to_display(apply_fog(col, wp)), 1.0);
  }

  // Part 7: Street-level glowing motel / storefront awnings (y = 3.2..5.4m)
  if (fin.part > 6.5 && fin.part < 7.5) {
    let isUnder = N.y < -0.4;
    let isFront = abs(N.y) < 0.5;
    let awnHue = hash11(seed * 14.3);
    let awnCol = mix(vec3<f32>(1.0, 0.14, 0.32), mix(vec3<f32>(0.0, 0.90, 1.0), vec3<f32>(1.0, 0.60, 0.16), step(0.66, awnHue)), step(0.33, awnHue));
    let stripe = step(0.5, fract((wp.x + wp.z) * 0.45));
    var col = vec3<f32>(0.018, 0.020, 0.026);
    if (isFront) {
      col = awnCol * (0.85 + stripe * 0.45) * 1.65 * neonMul;
    } else if (isUnder) {
      col = awnCol * 0.78 * neonMul;
    }
    return vec4<f32>(to_display(apply_fog(col, wp)), 1.0);
  }

  // Part 8: Rooftop AC units / vents
  if (fin.part > 7.5) {
    let shade = 0.45 + 0.55 * max(dot(N, safe_norm(vec3<f32>(-0.4, 0.85, 0.35))), 0.0);
    let metal = vec3<f32>(0.018, 0.022, 0.028) * shade;
    return vec4<f32>(to_display(apply_fog(metal, wp)), 1.0);
  }

  // ── Parts 0 & 1: Brutalist wet dark concrete / steel facade & high-contrast windows ──
  let isRoof = N.y > 0.5;
  var baseMat = vec3<f32>(0.012, 0.017, 0.025); // Corpo dark glass/gunmetal
  if (styleI == 1) { baseMat = vec3<f32>(0.018, 0.016, 0.022); } // Downtown dark concrete
  else if (styleI == 2) { baseMat = vec3<f32>(0.024, 0.025, 0.028); } // Sprawl brutalist concrete
  else if (styleI == 3) { baseMat = vec3<f32>(0.016, 0.020, 0.024); } // Waterfront dark corrugated steel

  // Moody nocturnal three-point bounce lighting
  let keyDir = safe_norm(vec3<f32>(-0.48, 0.76, 0.44));
  let rimDirL = safe_norm(vec3<f32>(-0.86, 0.16, -0.48));
  let rimDirR = safe_norm(vec3<f32>(0.86, 0.18, 0.48));
  let ndl = max(dot(N, keyDir), 0.0);
  let rimL = pow(max(dot(N, rimDirL), 0.0), 2.1);
  let rimR = pow(max(dot(N, rimDirR), 0.0), 2.1);
  let fres = pow(max(1.0 - max(dot(N, V), 0.0), 0.0), 3.4);

  // Deep street canyon AO & rain-amplified upward neon street bounce
  let baseAO = 0.34 + 0.66 * smoothstep(0.0, 14.0, wp.y);
  let groundBounce = exp(-wp.y * 0.058) * mix(0.28, 0.90, rain) * neonMul;
  let bounceCol = mix(vec3<f32>(0.00, 0.62, 0.85), vec3<f32>(0.92, 0.12, 0.28), hash11(seed * 4.1));

  var col = baseMat * baseAO * (0.58 + ndl * 1.15);
  col += vec3<f32>(0.095, 0.016, 0.032) * rimL * 0.32 * neonMul;
  col += vec3<f32>(0.012, 0.078, 0.115) * rimR * 0.34 * neonMul;
  col += bounceCol * groundBounce * 0.14;
  // Wet curtain-wall specular glint
  let gloss = select(0.14, 0.38, styleI == 0);
  col += vec3<f32>(0.06, 0.12, 0.18) * fres * (gloss + rain * 0.26);

  if (!isRoof) {
    let span = select(bd, bw, abs(N.z) > 0.5);
    let sideTag = select(1.0, 2.0, abs(N.z) > 0.5) + select(0.0, 4.0, (N.x + N.z) > 0.0);
    let uMeters = fin.uv.x * span;
    let vMeters = wp.y;

    let bayW = select(select(2.55, 3.2, styleI == 2), 2.15, styleI == 0);
    let floorH = select(select(3.4, 3.8, styleI == 2), 4.0, styleI == 0);
    let colIdx = floor(uMeters / bayW);
    let rowIdx = floor(vMeters / floorH);
    let lu = fract(uMeters / bayW);
    let lv = fract(vMeters / floorH);

    // Concrete horizontal ribs on Sprawl / corrugated steel on Waterfront
    if (styleI == 2 || styleI == 3) {
      let rib = smoothstep(0.0, 0.14, abs(lv - 0.08));
      col *= 0.72 + 0.28 * rib;
    }

    // Mechanical refuge floors every 12 floors
    let isRefuge = (i32(rowIdx) % 12) == 6;
    // Narrow apartment slits on Sprawl, tall glass bays on Corpo Mega
    let winPadX = select(0.16, 0.28, styleI == 2);
    let winPadY = select(0.20, 0.36, styleI == 2);
    let winMaskX = smoothstep(winPadX, winPadX + 0.06, lu) * (1.0 - smoothstep(1.0 - winPadX - 0.06, 1.0 - winPadX, lu));
    let winMaskY = smoothstep(winPadY, winPadY + 0.06, lv) * (1.0 - smoothstep(1.0 - winPadY - 0.06, 1.0 - winPadY, lv));
    let pane = winMaskX * winMaskY;

    let rRoom = hash21(vec2<f32>(colIdx + seed * 13.7, rowIdx + sideTag * 23.1));
    let rColor = hash21(vec2<f32>(colIdx * 1.7 + 3.1, rowIdx * 2.3 + seed * 7.9));
    // High contrast: only ~30-40% of windows lit (slightly sparser on industrial Waterfront)
    let litThreshold = select(select(0.64, 0.60, styleI == 0), 0.78, styleI == 3);
    let isLit = select(0.0, 1.0, rRoom > litThreshold && !isRefuge && wp.y > 2.8 && wp.y < (bh * 1.21));

    // Warm sodium amber Venetian blinds & cool cyan offices
    let warmAmber = vec3<f32>(1.00, 0.64, 0.26);
    let coolCyan = vec3<f32>(0.42, 0.84, 1.00);
    var roomCol = mix(warmAmber, coolCyan, smoothstep(0.46, 0.76, rColor));
    if (styleI == 2 || styleI == 3) {
      roomCol = mix(warmAmber, vec3<f32>(0.95, 0.50, 0.14), 0.5);
    } else if (rColor > 0.90) {
      roomCol = vec3<f32>(1.0, 0.16, 0.34) * 1.05;
    } else if (rColor > 0.84) {
      roomCol = vec3<f32>(0.0, 0.90, 1.0) * 1.05;
    }

    // Venetian blind horizontal slat attenuation inside lit windows
    let slat = 0.78 + 0.22 * sin(lv * 38.0 + rRoom * 12.0);
    let blinds = (0.45 + 0.55 * lv) * slat;
    let winBrightness = (0.55 + 1.05 * hash11(rRoom * 71.3)) * blinds;
    let twinkle = select(1.0, 0.76 + 0.24 * sin(t * 7.2 + rRoom * 60.0), rRoom > 0.965);

    col += roomCol * pane * isLit * winBrightness * twinkle * 1.08 * mix(blk, 1.0, 0.08) * mix(0.75, 1.28, clamp(neon * 0.52, 0.0, 1.0));

    // Thin horizontal corpo data band on tall skyscrapers
    if (styleI == 0 && (maskInt & 2u) != 0u && abs(fract(wp.y / 32.0) - 0.93) < 0.018 && wp.y > 12.0) {
      let scroll = 0.75 + 0.25 * sin(t * 2.6 + wp.x * 0.2 + wp.z * 0.2);
      col += altAccent * 1.35 * scroll * neonMul;
    }

    // Subtle ground-floor lobby/storefront glow
    if (wp.y < 4.5 && pane > 0.12 && (styleI == 0 || styleI == 1)) {
      col += mix(accent, warmAmber, 0.45) * 0.48 * neonMul * (1.0 - smoothstep(2.8, 4.5, wp.y));
    }
  } else {
    // Dark rooftop deck with subtle rim & helipad on tall Corpo Mega towers
    let edgeX = 1.0 - smoothstep(0.0, 0.08, 0.5 - abs(fin.uv.x - 0.5));
    let edgeZ = 1.0 - smoothstep(0.0, 0.08, 0.5 - abs(fin.uv.y - 0.5));
    let roofRim = max(edgeX, edgeZ);
    col += accent * roofRim * 0.36 * neonMul;
    if (styleI == 0 && bh > 80.0) {
      let d = length(fin.uv - vec2<f32>(0.5));
      let ring = exp(-pow(max((d - 0.28) * 18.0, 0.0), 2.0));
      col += vec3<f32>(1.0, 0.58, 0.16) * ring * 0.62 * neonMul;
    }
  }

  // Focus selection scan-band highlight
  if (focusMatch > 0.5) {
    let scanY = fract(t * 0.85) * (bh + 8.0);
    let band = exp(-pow(max((wp.y - scanY) * 0.85, 0.0), 2.0));
    let rimHi = pow(max(1.0 - abs(dot(N, V)), 0.0), 2.0);
    col += vec3<f32>(0.00, 0.94, 1.0) * (rimHi * 0.72 + band * 1.45);
  }

  return vec4<f32>(to_display(apply_fog(col, wp)), 1.0);
}
`;

// ── 4. SIGNAL SHADER (intersection gantries + vivid RED/AMBER/GREEN orbs) ──

const SIGNAL_WGSL = COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> signals : array<f32>;

struct SigIn {
  @location(0) pos  : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @location(2) uv   : vec2<f32>,
  @location(3) part : f32,
};

struct SigOut {
  @builtin(position) pos   : vec4<f32>,
  @location(0) worldPos    : vec3<f32>,
  @location(1) normal      : vec3<f32>,
  @location(2) part        : f32,
  @location(3) @interpolate(flat) sigstates : vec4<f32>, // ns, ew, phase, id
};

@vertex fn vs_signal(vin : SigIn, @builtin(instance_index) iid : u32) -> SigOut {
  let base = iid * ${SIGNAL_STRIDE}u;
  var vout : SigOut;
  if (base + 7u >= arrayLength(&signals)) {
    vout.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return vout;
  }
  let sx = signals[base + 0u];
  let sz = signals[base + 1u];
  let ns = signals[base + 2u];
  let ew = signals[base + 3u];
  let phase = signals[base + 4u];
  let sid = signals[base + 7u];

  let wp = vec3<f32>(sx + vin.pos.x, vin.pos.y, sz + vin.pos.z);
  vout.pos = u.viewProj * vec4<f32>(wp, 1.0);
  vout.worldPos = wp;
  vout.normal = vin.norm;
  vout.part = vin.part;
  vout.sigstates = vec4<f32>(ns, ew, phase, sid);
  return vout;
}

fn signal_rgb(st : f32) -> vec3<f32> {
  let s = i32(round(st));
  if (s == 1) { return vec3<f32>(3.4, 1.95, 0.18); } // AMBER
  if (s == 2) { return vec3<f32>(0.14, 3.3, 1.15); } // GREEN
  return vec3<f32>(3.6, 0.18, 0.18);                 // RED
}

@fragment fn fs_signal(fin : SigOut) -> @location(0) vec4<f32> {
  let wp = fin.worldPos;
  let N = safe_norm(fin.normal);
  let blk = clamp(u.cityParams.z, 0.0, 1.0);
  let surge = mix(0.85, 1.38, clamp(u.cityParams.y * 0.5, 0.0, 1.0));
  let emergencyBlink = step(0.5, fract(u.camTime.w * 1.4 + fin.sigstates.w * 0.37));

  if (fin.part > 0.5 && fin.part < 1.5) {
    let baseCol = select(signal_rgb(fin.sigstates.x), vec3<f32>(2.5, 1.3, 0.12) * emergencyBlink, blk > 0.5);
    return vec4<f32>(to_display(apply_fog(baseCol * surge, wp)), 1.0);
  }
  if (fin.part > 1.5 && fin.part < 2.5) {
    let baseCol = select(signal_rgb(fin.sigstates.y), vec3<f32>(2.5, 1.3, 0.12) * emergencyBlink, blk > 0.5);
    return vec4<f32>(to_display(apply_fog(baseCol * surge, wp)), 1.0);
  }
  let shade = 0.42 + 0.58 * max(dot(N, safe_norm(vec3<f32>(-0.4, 0.85, 0.35))), 0.0);
  let metal = select(vec3<f32>(0.026, 0.030, 0.038), vec3<f32>(0.012, 0.014, 0.018), fin.part > 2.5) * shade;
  return vec4<f32>(to_display(apply_fog(metal, wp)), 1.0);
}
`;

// ── 5. CAR SHADER (multi-model MUSCLE / SEDAN / CAB / TRUCK / NCPD) ──

const CAR_WGSL = COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> cars : array<f32>;

struct CarIn {
  @location(0) pos  : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @location(2) uv   : vec2<f32>,
  @location(3) part : f32,
};

struct CarOut {
  @builtin(position) pos   : vec4<f32>,
  @location(0) worldPos    : vec3<f32>,
  @location(1) normal      : vec3<f32>,
  @location(2) uv          : vec2<f32>,
  @location(3) part        : f32,
  @location(4) @interpolate(flat) cinfo0 : vec4<f32>, // kind, hue, brake, siren
  @location(5) @interpolate(flat) cinfo1 : vec4<f32>, // speed, id, 0, 0
};

@vertex fn vs_car(vin : CarIn, @builtin(instance_index) iid : u32) -> CarOut {
  let base = iid * ${CAR_STRIDE}u;
  var vout : CarOut;
  if (base + 11u >= arrayLength(&cars)) {
    vout.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return vout;
  }
  let cx = cars[base + 0u];
  let cy = cars[base + 1u];
  let cz = cars[base + 2u];
  let yaw = cars[base + 3u];
  let speed = cars[base + 4u];
  let carLen = cars[base + 5u];
  let carWid = cars[base + 6u];
  let kind = cars[base + 7u];
  let hue = cars[base + 8u];
  let brake = cars[base + 9u];
  let siren = cars[base + 10u];
  let cid = cars[base + 11u];
  let kindI = i32(round(kind));

  var lp = vin.pos;
  // Silhouette deformation by vehicle kind:
  // 0 = MUSCLE, 1 = SEDAN, 2 = CAB, 3 = TRUCK, 4 = NCPD
  var sx = 1.0;
  var sy = 1.0;
  var sz = 1.0;

  if (kindI == 0) {
    // Low wide aggressive Quadra-style muscle fastback
    sx = 1.10; sy = 0.86; sz = 1.02;
    if (vin.part > 2.5 && vin.part < 3.5 && lp.z < 0.0) { lp.z -= 0.46; } // fastback rake
  } else if (kindI == 1) {
    // Longer sleek executive noir sedan
    sx = 1.02; sy = 0.96; sz = 1.12;
  } else if (kindI == 2) {
    // Boxy tall cyber taxi / van
    sx = 1.04; sy = 1.18; sz = 0.98;
    if (vin.part > 2.5 && vin.part < 3.5) { lp.y *= 1.08; lp.z = lp.z * 1.15 - 0.15; }
  } else if (kindI == 3) {
    // Heavy cab-over armored cargo truck with tall box trailer
    sx = 1.24; sy = 1.15; sz = 1.56;
    if (vin.part > 2.5 && vin.part < 3.5) { lp.z = lp.z * 0.58 + 0.96; lp.y = 0.72 + (lp.y - 0.72) * 1.45; }
    if (vin.part > 6.5 && vin.part < 7.5) { lp.y = 0.72 + (lp.y - 0.72) * 4.4; lp.z = lp.z * 1.25 + 0.02; lp.x *= 1.08; }
  } else if (kindI == 4) {
    // NCPD tactical armored interceptor
    sx = 1.08; sy = 1.00; sz = 1.08;
  }

  // Respect slight sim-provided size variation while preserving clean proportions
  if (carWid > 1.2 && carWid < 4.5) { sx = mix(sx, carWid / 1.9, 0.25); }
  if (carLen > 3.0 && carLen < 12.0) { sz = mix(sz, carLen / 4.4, 0.25); }

  // Hide roof accessory bar on MUSCLE(0) and SEDAN(1)
  if (vin.part > 5.5 && vin.part < 6.5 && kindI != 2 && kindI != 3 && kindI != 4) {
    sx = 0.0; sy = 0.0; sz = 0.0;
  }
  // Position TRUCK clearance markers high atop cargo box
  if (vin.part > 5.5 && vin.part < 6.5 && kindI == 3) {
    lp.y += 1.42; lp.z += 0.95; lp.x *= 1.65;
  }
  // Hide rear cargo block on SEDAN/NCPD; keep subtle louver deck on MUSCLE
  if (vin.part > 6.5 && vin.part < 7.5 && kindI != 3 && kindI != 0 && kindI != 2) {
    sx = 0.0; sy = 0.0; sz = 0.0;
  }
  if (vin.part > 6.5 && vin.part < 7.5 && kindI == 0) {
    lp.y = 0.70 + (lp.y - 0.72) * 0.38; // sleek fastback louver deck
  }

  let scaled = vec3<f32>(lp.x * sx, lp.y * sy, lp.z * sz);
  let wp = vec3<f32>(cx, cy, cz) + rotate_y(scaled, yaw);
  let wn = safe_norm(rotate_y(vin.norm, yaw));

  vout.pos = u.viewProj * vec4<f32>(wp, 1.0);
  vout.worldPos = wp;
  vout.normal = wn;
  vout.uv = vin.uv;
  vout.part = vin.part;
  vout.cinfo0 = vec4<f32>(kind, hue, brake, siren);
  vout.cinfo1 = vec4<f32>(speed, cid, 0.0, 0.0);
  return vout;
}

@fragment fn fs_car(fin : CarOut) -> @location(0) vec4<f32> {
  let wp = fin.worldPos;
  let N = safe_norm(fin.normal);
  let V = safe_norm(u.camTime.xyz - wp);
  let t = u.camTime.w;
  let kindI = i32(round(fin.cinfo0.x));
  let hue = fin.cinfo0.y;
  let brake = clamp(fin.cinfo0.z, 0.0, 1.0);
  let siren = clamp(fin.cinfo0.w, 0.0, 1.0);
  let cid = fin.cinfo1.y;
  let neonMul = blackout_factor(0.25) * mix(0.75, 1.38, clamp(u.cityParams.y * 0.55, 0.0, 1.0));

  // Part 4: Dual recessed LED headlights
  if (fin.part > 3.5 && fin.part < 4.5) {
    let hl = select(vec3<f32>(3.2, 2.85, 2.35), vec3<f32>(2.4, 3.0, 3.6), kindI == 4);
    return vec4<f32>(to_display(apply_fog(hl, wp)), 1.0);
  }
  // Part 5: Rear full-width horizontal LED taillight bar (strong brake surge)
  if (fin.part > 4.5 && fin.part < 5.5) {
    let boost = mix(1.25, 4.4, smoothstep(0.12, 0.52, brake));
    return vec4<f32>(to_display(apply_fog(vec3<f32>(1.0, 0.07, 0.06) * boost, wp)), 1.0);
  }
  // Part 6: Roof accessory (CAB amber holo-sign / NCPD flashing red-blue lightbar / TRUCK amber markers)
  if (fin.part > 5.5 && fin.part < 6.5) {
    if (kindI == 4) {
      let rate = mix(5.2, 9.5, siren);
      let flash = step(0.5, fract(t * rate + cid * 0.37));
      let pCol = mix(vec3<f32>(4.0, 0.12, 0.16), vec3<f32>(0.10, 0.62, 4.2), flash);
      return vec4<f32>(to_display(apply_fog(pCol, wp)), 1.0);
    }
    return vec4<f32>(to_display(apply_fog(vec3<f32>(2.8, 1.65, 0.22) * neonMul, wp)), 1.0);
  }
  // Part 8: Corner marker pips (amber hazard pulse while stopped/braking)
  if (fin.part > 7.5) {
    let hazard = select(0.45, 0.5 + 0.5 * step(0.5, fract(t * 2.8 + cid)), brake > 0.55);
    return vec4<f32>(to_display(apply_fog(vec3<f32>(2.4, 1.25, 0.14) * hazard, wp)), 1.0);
  }

  // Dark glossy metallic body paints + rocker/tires/tinted glass
  var bodyCol = vec3<f32>(0.024, 0.028, 0.036);
  var specPow = 24.0;
  var gloss = 0.72;
  if (fin.part > 0.5 && fin.part < 1.5) {
    // Dark lower rocker skirt & splitter
    bodyCol = vec3<f32>(0.008, 0.009, 0.012);
    gloss = 0.28;
  } else if (fin.part > 1.5 && fin.part < 2.5) {
    // Matte dark rubber wheels & subtle metallic rim glint
    bodyCol = vec3<f32>(0.010, 0.011, 0.014);
    gloss = 0.18;
  } else if (fin.part > 2.5 && fin.part < 3.5) {
    // Deep smoked tinted greenhouse glass
    bodyCol = vec3<f32>(0.008, 0.014, 0.022);
    specPow = 48.0;
    gloss = 1.15;
  } else {
    // Main paint & rear module by vehicle kind
    if (kindI == 0) { bodyCol = mix(vec3<f32>(0.035, 0.022, 0.024), neon_palette(hue) * 0.08, 0.45); }
    else if (kindI == 1) { bodyCol = vec3<f32>(0.020, 0.024, 0.032); }
    else if (kindI == 2) { bodyCol = vec3<f32>(0.18, 0.11, 0.016); } // muted noir cyber cab ochre
    else if (kindI == 3) { bodyCol = select(vec3<f32>(0.036, 0.038, 0.044), vec3<f32>(0.044, 0.048, 0.056), fin.part > 6.5); }
    else if (kindI == 4) { bodyCol = vec3<f32>(0.018, 0.022, 0.032); }
  }

  let lightDir = safe_norm(vec3<f32>(-0.38, 0.85, 0.36));
  let H = safe_norm(lightDir + V);
  let ndl = 0.38 + 0.62 * max(dot(N, lightDir), 0.0);
  let spec = pow(max(dot(N, H), 0.0), specPow) * gloss * 0.55;
  let fres = pow(max(1.0 - max(dot(N, V), 0.0), 0.0), 3.0);
  let reflTint = select(mix(vec3<f32>(0.0, 0.78, 0.96), vec3<f32>(1.0, 0.16, 0.32), hash11(cid * 3.7)), vec3<f32>(0.12, 0.62, 1.0), kindI == 4);
  let col = bodyCol * ndl + vec3<f32>(0.75, 0.82, 0.92) * spec + reflTint * fres * 0.46 * gloss * neonMul;
  return vec4<f32>(to_display(apply_fog(col, wp)), 1.0);
}

// Projected warm-white headlight cones, red brake bounce & subtle NCPD light splash on wet asphalt
struct GlowOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv        : vec2<f32>,
  @location(1) @interpolate(flat) ginfo : vec4<f32>, // kind, hue, brake, cid
};

@vertex fn vs_car_glow(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> GlowOut {
  let base = iid * ${CAR_STRIDE}u;
  var vout : GlowOut;
  if (base + 11u >= arrayLength(&cars)) {
    vout.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return vout;
  }
  let cx = cars[base + 0u];
  let cy = cars[base + 1u];
  let cz = cars[base + 2u];
  let yaw = cars[base + 3u];
  let kind = cars[base + 7u];
  let hue = cars[base + 8u];
  let brake = cars[base + 9u];
  let cid = cars[base + 11u];

  var qx = array<f32, 6>(-2.4, 2.4, 2.4, -2.4, 2.4, -2.4);
  var qz = array<f32, 6>(-3.6, -3.6, 7.6, -3.6, 7.6, 7.6);
  let lx = qx[vid];
  let lz = qz[vid];
  let wp = vec3<f32>(cx, cy + 0.04, cz) + rotate_y(vec3<f32>(lx, 0.0, lz), yaw);
  vout.pos = u.viewProj * vec4<f32>(wp, 1.0);
  vout.uv = vec2<f32>(lx / 2.4, lz);
  vout.ginfo = vec4<f32>(kind, hue, brake, cid);
  return vout;
}

@fragment fn fs_car_glow(fin : GlowOut) -> @location(0) vec4<f32> {
  let t = u.camTime.w;
  let rain = clamp(u.cityParams.x, 0.0, 1.0);
  let neonMul = blackout_factor(0.3) * mix(0.62, 1.38, clamp(u.cityParams.y * 0.55, 0.0, 1.0));
  let kindI = i32(round(fin.ginfo.x));
  let brake = clamp(fin.ginfo.z, 0.0, 1.0);

  // Realistic warm-white headlight cones (+Z: 1.8..7.4)
  let fwd = smoothstep(1.6, 2.3, fin.uv.y) * (1.0 - smoothstep(3.2, 7.4, fin.uv.y));
  let coneW = exp(-fin.uv.x * fin.uv.x * mix(3.4, 1.2, smoothstep(2.0, 7.2, fin.uv.y)));
  let hlTint = select(vec3<f32>(1.0, 0.88, 0.68), vec3<f32>(0.76, 0.90, 1.0), kindI == 4);
  let hlCol = hlTint * fwd * coneW * 0.52;

  // Crimson rear brake bounce (-Z: -3.6..-1.5)
  let rear = exp(-pow(max((fin.uv.y + 2.4) * 1.08, 0.0), 2.0)) * exp(-fin.uv.x * fin.uv.x * 2.8);
  let brCol = vec3<f32>(1.0, 0.08, 0.06) * rear * mix(0.22, 0.82, smoothstep(0.12, 0.52, brake));

  // Alternating red/blue spotlight splash on wet asphalt for NCPD only
  var ncpdCol = vec3<f32>(0.0);
  if (kindI == 4) {
    let flash = step(0.5, fract(t * 5.8 + fin.ginfo.w * 0.37));
    let pool = exp(-fin.uv.x * fin.uv.x * 1.8) * exp(-pow(max(fin.uv.y * 0.45, 0.0), 2.0));
    ncpdCol = mix(vec3<f32>(1.0, 0.10, 0.14), vec3<f32>(0.08, 0.48, 1.0), flash) * pool * 0.52;
  }

  let wetness = 0.58 + rain * 0.72;
  let col = (hlCol + brCol + ncpdCol) * wetness * neonMul;
  let a = clamp(length(col) * 0.85, 0.0, 0.68);
  return vec4<f32>(col, a);
}
`;

// ── 6. FLYER SHADER (multi-model SPINNER / AV4 / DRONE / SKY NCPD + VTOL hover-jet plumes) ──

const FLYER_WGSL = COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> flyers : array<f32>;

struct FlyIn {
  @location(0) pos  : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @location(2) uv   : vec2<f32>,
  @location(3) part : f32,
};

struct FlyOut {
  @builtin(position) pos   : vec4<f32>,
  @location(0) worldPos    : vec3<f32>,
  @location(1) normal      : vec3<f32>,
  @location(2) uv          : vec2<f32>,
  @location(3) part        : f32,
  @location(4) @interpolate(flat) finfo0 : vec4<f32>, // kind, hue, level, thrust
  @location(5) @interpolate(flat) finfo1 : vec4<f32>, // speed, id, 0, 0
};

fn rotate_flyer(p : vec3<f32>, yaw : f32, pitch : f32, roll : f32) -> vec3<f32> {
  let cr = cos(roll); let sr = sin(roll);
  let p1 = vec3<f32>(p.x * cr - p.y * sr, p.x * sr + p.y * cr, p.z);
  let cp = cos(pitch); let sp = sin(pitch);
  let p2 = vec3<f32>(p1.x, p1.y * cp - p1.z * sp, p1.y * sp + p1.z * cp);
  return rotate_y(p2, yaw);
}

@vertex fn vs_flyer(vin : FlyIn, @builtin(instance_index) iid : u32) -> FlyOut {
  let base = iid * ${FLYER_STRIDE}u;
  var vout : FlyOut;
  if (base + 11u >= arrayLength(&flyers)) {
    vout.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return vout;
  }
  let fx = flyers[base + 0u];
  let fy = flyers[base + 1u];
  let fz = flyers[base + 2u];
  let yaw = flyers[base + 3u];
  let pitch = flyers[base + 4u];
  let roll = flyers[base + 5u];
  let speed = flyers[base + 6u];
  let level = flyers[base + 7u];
  let kind = flyers[base + 8u];
  let hue = flyers[base + 9u];
  let thrust = flyers[base + 10u];
  let fid = flyers[base + 11u];
  let kindI = i32(round(kind));

  var sc = vec3<f32>(1.0);
  if (kindI == 1) { sc = vec3<f32>(1.45, 1.35, 1.52); }      // AV4 chunky transport
  else if (kindI == 2) { sc = vec3<f32>(0.68, 0.72, 0.72); } // DRONE compact courier
  else if (kindI == 3) { sc = vec3<f32>(1.14, 1.08, 1.18); } // SKY NCPD cruiser

  var lp = vin.pos;
  // Active VTOL hover-jet plume cones when level >= 2.5 or thrust > 1.2
  if (vin.part > 5.5) {
    let vtolActive = (level >= 2.5) || (thrust > 1.2);
    if (!vtolActive) {
      lp = vec3<f32>(0.0);
      sc = vec3<f32>(0.0);
    } else {
      let pulse = 0.85 + 0.25 * sin(u.camTime.w * 28.0 + fid * 5.1);
      let hMul = clamp(max(thrust, 1.0) * 0.85 * pulse, 0.7, 2.2);
      lp.y = -0.20 + (lp.y + 0.20) * hMul;
    }
  }
  // Hide belly cargo pod on SPINNER(0) unless AV4/DRONE
  if (vin.part > 4.5 && vin.part < 5.5 && kindI == 0) {
    sc = vec3<f32>(0.0);
  }

  let wp = vec3<f32>(fx, fy, fz) + rotate_flyer(lp * sc, yaw, pitch, roll);
  let wn = safe_norm(rotate_flyer(vin.norm, yaw, pitch, roll));

  vout.pos = u.viewProj * vec4<f32>(wp, 1.0);
  vout.worldPos = wp;
  vout.normal = wn;
  vout.uv = vin.uv;
  vout.part = vin.part;
  vout.finfo0 = vec4<f32>(kind, hue, level, thrust);
  vout.finfo1 = vec4<f32>(speed, fid, 0.0, 0.0);
  return vout;
}

@fragment fn fs_flyer(fin : FlyOut) -> @location(0) vec4<f32> {
  let wp = fin.worldPos;
  let N = safe_norm(fin.normal);
  let V = safe_norm(u.camTime.xyz - wp);
  let t = u.camTime.w;
  let kindI = i32(round(fin.finfo0.x));
  let hue = fin.finfo0.y;
  let thrust = fin.finfo0.w;
  let fid = fin.finfo1.y;
  let accent = neon_palette(hue);
  let neonMul = blackout_factor(0.4) * mix(0.75, 1.48, clamp(u.cityParams.y * 0.6, 0.0, 1.0));

  // Part 6: Vivid glowing cyan/white downward VTOL hover-jet plumes
  if (fin.part > 5.5) {
    let tipFade = pow(max(1.0 - fin.uv.y, 0.0), 1.6);
    let flicker = 0.88 + 0.12 * sin(t * 42.0 + fid * 9.0 + fin.uv.x * 18.0);
    let core = mix(vec3<f32>(0.05, 0.90, 1.0), vec3<f32>(0.92, 0.98, 1.0), pow(max(1.0 - fin.uv.y, 0.0), 2.5));
    let jet = core * tipFade * flicker * (2.6 + clamp(thrust, 0.0, 2.0) * 1.1) * neonMul;
    return vec4<f32>(to_display(apply_fog(jet, wp)), 1.0);
  }
  // Part 3: Rear plasma engine exhaust nozzles
  if (fin.part > 2.5 && fin.part < 3.5) {
    let engCol = select(mix(vec3<f32>(0.0, 0.90, 1.0), vec3<f32>(1.0, 0.42, 0.14), step(0.6, fract(hue))), vec3<f32>(0.12, 0.85, 1.0), kindI == 3);
    return vec4<f32>(to_display(apply_fog(engCol * 3.4 * neonMul, wp)), 1.0);
  }
  // Part 4: Wingtip nav lights & SKY NCPD alternating red/blue strobe bar
  if (fin.part > 3.5 && fin.part < 4.5) {
    if (kindI == 3) {
      let flash = step(0.5, fract(t * 6.2 + fid * 0.29));
      let pCol = mix(vec3<f32>(4.0, 0.12, 0.16), vec3<f32>(0.10, 0.60, 4.2), flash);
      return vec4<f32>(to_display(apply_fog(pCol, wp)), 1.0);
    }
    let isLeft = fin.uv.x < 0.5;
    let strobe = 0.48 + 0.52 * step(0.76, fract(t * 1.9 + fid * 0.41));
    let nav = select(vec3<f32>(0.10, 2.9, 0.82), vec3<f32>(3.2, 0.18, 0.16), isLeft);
    return vec4<f32>(to_display(apply_fog(nav * strobe, wp)), 1.0);
  }
  // Part 5: Belly cargo pod (glowing cyan indicator on DRONE)
  if (fin.part > 4.5 && fin.part < 5.5) {
    let shade = 0.42 + 0.58 * max(dot(N, safe_norm(vec3<f32>(-0.3, 0.85, 0.4))), 0.0);
    let pod = select(vec3<f32>(0.025, 0.030, 0.038) * shade, vec3<f32>(0.0, 0.82, 0.96) * 0.95 * neonMul, kindI == 2);
    return vec4<f32>(to_display(apply_fog(pod, wp)), 1.0);
  }

  // Dark metallic fuselage & smoked cockpit canopy
  var base = vec3<f32>(0.024, 0.028, 0.036);
  if (kindI == 1) { base = vec3<f32>(0.032, 0.034, 0.042); }
  if (fin.part > 0.5 && fin.part < 1.5) {
    base = vec3<f32>(0.010, 0.026, 0.042);
  }
  let ndl = 0.42 + 0.58 * max(dot(N, safe_norm(vec3<f32>(-0.35, 0.85, 0.4))), 0.0);
  let fres = pow(max(1.0 - max(dot(N, V), 0.0), 0.0), 2.8);
  let col = base * ndl + accent * fres * 0.68 * neonMul;
  return vec4<f32>(to_display(apply_fog(col, wp)), 1.0);
}

// Thin moody neon flight trail ribbons behind engine pods
struct TrailOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv        : vec2<f32>,
  @location(1) @interpolate(flat) tinfo : vec4<f32>, // kind, hue, speed, fid
};

@vertex fn vs_flyer_trail(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> TrailOut {
  let base = iid * ${FLYER_STRIDE}u;
  var vout : TrailOut;
  if (base + 11u >= arrayLength(&flyers)) {
    vout.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return vout;
  }
  let fx = flyers[base + 0u];
  let fy = flyers[base + 1u];
  let fz = flyers[base + 2u];
  let yaw = flyers[base + 3u];
  let pitch = flyers[base + 4u];
  let roll = flyers[base + 5u];
  let speed = max(flyers[base + 6u], 1.0);
  let kind = flyers[base + 8u];
  let hue = flyers[base + 9u];
  let fid = flyers[base + 11u];
  let lod = clamp(u.cityParams.w, 0.0, 3.0);

  // Thin moody Blade Runner ribbons (not giant bright pastel bands)
  let tailLen = clamp(speed * (0.42 + lod * 0.16), 4.0, 28.0);
  let ribbonW = mix(0.14, 0.24, lod / 3.0);

  let sideIdx = select(1.0, -1.0, vid < 6u);
  let lv = vid % 6u;
  var aArr = array<f32, 6>(0.0, 1.0, 1.0, 0.0, 1.0, 0.0);
  var wArr = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let tBack = aArr[lv];
  let wSide = wArr[lv];

  let kindI = i32(round(kind));
  var sc = 1.0;
  if (kindI == 1) { sc = 1.45; }
  else if (kindI == 2) { sc = 0.68; }
  else if (kindI == 3) { sc = 1.14; }
  let offset = vec3<f32>(sideIdx * 1.40 * sc + wSide * ribbonW * (1.0 - tBack * 0.72), 0.0, -2.05 * sc - tBack * tailLen);
  let wp = vec3<f32>(fx, fy, fz) + rotate_flyer(offset, yaw, pitch, roll);

  vout.pos = u.viewProj * vec4<f32>(wp, 1.0);
  vout.uv = vec2<f32>(tBack, wSide);
  vout.tinfo = vec4<f32>(kind, hue, speed, fid);
  return vout;
}

@fragment fn fs_flyer_trail(fin : TrailOut) -> @location(0) vec4<f32> {
  let neonMul = blackout_factor(0.35) * mix(0.65, 1.42, clamp(u.cityParams.y * 0.6, 0.0, 1.0));
  let lodBoost = mix(0.62, 1.08, clamp(u.cityParams.w / 3.0, 0.0, 1.0));
  let tailFade = pow(max(1.0 - fin.uv.x, 0.0), 2.3);
  let edgeFade = max(1.0 - abs(fin.uv.y), 0.0);
  let kindI = i32(round(fin.tinfo.x));
  var col = mix(vec3<f32>(1.0, 0.14, 0.30), vec3<f32>(0.0, 0.88, 1.0), step(0.45, fract(fin.tinfo.y)));
  if (kindI == 3) {
    let flash = step(0.5, fract(u.camTime.w * 6.2 + fin.tinfo.w * 0.29));
    col = mix(vec3<f32>(1.0, 0.12, 0.18), vec3<f32>(0.10, 0.60, 1.0), flash);
  }
  let intensity = tailFade * edgeFade * lodBoost * neonMul * 0.56;
  return vec4<f32>(col * intensity, clamp(intensity, 0.0, 0.72));
}
`;

// ── 7. PEDESTRIAN SHADER (multi-state: WALKING / CHATTING / BROWSING / HAILING / FLEEING / WATCHING) ──

const PED_WGSL = COMMON_WGSL + /* wgsl */ `
@group(0) @binding(1) var<storage, read> peds : array<f32>;

struct PedIn {
  @location(0) pos  : vec3<f32>,
  @location(1) norm : vec3<f32>,
  @location(2) uv   : vec2<f32>,
  @location(3) part : f32,
};

struct PedOut {
  @builtin(position) pos   : vec4<f32>,
  @location(0) worldPos    : vec3<f32>,
  @location(1) normal      : vec3<f32>,
  @location(2) uv          : vec2<f32>,
  @location(3) part        : f32,
  @location(4) @interpolate(flat) pinfo : vec4<f32>, // hue, umbrella, pedState, id
};

@vertex fn vs_ped(vin : PedIn, @builtin(instance_index) iid : u32) -> PedOut {
  let base = iid * ${PED_STRIDE}u;
  var vout : PedOut;
  if (base + 7u >= arrayLength(&peds)) {
    vout.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return vout;
  }
  let px = peds[base + 0u];
  let py = peds[base + 1u];
  let pz = peds[base + 2u];
  let yaw = peds[base + 3u];
  let phase = peds[base + 4u];
  let hue = peds[base + 5u];
  let flags = peds[base + 6u];
  let pid = peds[base + 7u];
  let rain = clamp(u.cityParams.x, 0.0, 1.0);

  let pedState = floor(max(flags, 0.0) % 16.0);
  let stateI = i32(round(pedState));
  let hasUmbrella = flags >= 16.0;

  var lp = vin.pos;
  let isPip = vin.part > 6.5;

  // Umbrella (part 6) only when hasUmbrella && rain > 0.5
  if (vin.part > 5.5 && vin.part < 6.5 && (!hasUmbrella || rain <= 0.5)) {
    lp = vec3<f32>(0.0);
  }
  // Hide holo-comm / attention pip (part 7) unless CHATTING(1) or HAILING(3)
  if (isPip && stateI != 1 && stateI != 3) {
    lp = vec3<f32>(0.0);
  }

  // Per-state articulated posture & animation
  var bob = 0.0;
  var leanZ = 0.0;
  var swayX = 0.0;
  var stride = 0.0;

  if (stateI == 0) {
    // WALKING: brisk stride bob & arm/leg swing
    bob = abs(sin(phase)) * 0.08;
    swayX = sin(phase * 0.5) * 0.03;
    stride = sin(phase) * 0.24;
  } else if (stateI == 1) {
    // CHATTING: gentle stationary sway + tiny glowing cyan holo-comm dot near face
    swayX = sin(u.camTime.w * 2.1 + pid * 1.7) * 0.025;
  } else if (stateI == 2) {
    // BROWSING: calm standing posture facing storefront
    bob = sin(u.camTime.w * 1.2 + pid) * 0.01;
  } else if (stateI == 3) {
    // HAILING: raised waving right arm + warm attention glint pip
    if (vin.part > 3.5 && vin.part < 4.5 && vin.uv.x >= 0.5) {
      let wave = sin(u.camTime.w * 9.5 + pid * 2.1) * 0.14;
      lp.y = 1.22 + (1.24 - lp.y) * 1.15;
      lp.x += 0.14 + wave;
    }
    if (isPip) {
      let wave = sin(u.camTime.w * 9.5 + pid * 2.1) * 0.14;
      lp.x += 0.36 + wave;
      lp.y += 0.38;
      lp.z -= 0.14;
    }
  } else if (stateI == 4) {
    // FLEEING: fast leaning run cycle
    let rPhase = phase * 1.85;
    bob = abs(sin(rPhase)) * 0.14;
    leanZ = 0.22;
    stride = sin(rPhase) * 0.42;
  } else {
    // WATCHING: relaxed sway facing kiosk/busker hotspot
    swayX = sin(u.camTime.w * 1.6 + pid * 2.3) * 0.035;
  }

  // Leg & arm swing
  if (vin.part < 0.5) { lp.z += stride * (1.0 - clamp(lp.y / 0.68, 0.0, 1.0)); }
  else if (vin.part < 1.5) { lp.z -= stride * (1.0 - clamp(lp.y / 0.68, 0.0, 1.0)); }
  else if (vin.part > 3.5 && vin.part < 4.5 && stateI != 3) {
    let sideSign = select(1.0, -1.0, vin.uv.x < 0.5);
    lp.z += sideSign * stride * 0.85 * (1.0 - clamp((lp.y - 0.78) / 0.46, 0.0, 1.0));
  }

  lp.y += bob;
  lp.x += swayX;
  lp.z += leanZ * clamp(lp.y / 1.4, 0.0, 1.0);

  let groundY = clamp(py, 0.04, 0.14);
  let wp = vec3<f32>(px, groundY, pz) + rotate_y(lp, yaw);
  let wn = safe_norm(rotate_y(vin.norm, yaw));

  vout.pos = u.viewProj * vec4<f32>(wp, 1.0);
  vout.worldPos = wp;
  vout.normal = wn;
  vout.uv = vin.uv;
  vout.part = vin.part;
  vout.pinfo = vec4<f32>(hue, select(0.0, 1.0, hasUmbrella), pedState, pid);
  return vout;
}

@fragment fn fs_ped(fin : PedOut) -> @location(0) vec4<f32> {
  let wp = fin.worldPos;
  let N = safe_norm(fin.normal);
  let neonMul = blackout_factor(0.5) * mix(0.75, 1.42, clamp(u.cityParams.y * 0.55, 0.0, 1.0));
  let accent = neon_palette(fin.pinfo.x);
  let stateI = i32(round(fin.pinfo.z));

  // Part 7: State pip (cyan holo-comm dot when CHATTING / warm amber glint when HAILING)
  if (fin.part > 6.5) {
    let pipCol = select(vec3<f32>(0.0, 0.95, 1.0) * 2.8, vec3<f32>(1.0, 0.68, 0.16) * 3.0, stateI == 3);
    return vec4<f32>(to_display(apply_fog(pipCol * neonMul, wp)), 1.0);
  }
  // Part 6: Translucent-feeling glowing neon umbrella
  if (fin.part > 5.5) {
    let ndv = 0.52 + 0.48 * abs(dot(N, safe_norm(u.camTime.xyz - wp)));
    let uCol = mix(accent * 1.45, vec3<f32>(0.80, 0.94, 1.0), 0.25) * ndv * neonMul;
    return vec4<f32>(to_display(apply_fog(uCol, wp)), 1.0);
  }
  // Part 5: Glowing neon collar trim
  if (fin.part > 4.5) {
    return vec4<f32>(to_display(apply_fog(accent * 1.55 * neonMul, wp)), 1.0);
  }
  // Dark streetwear coat/pants & subtle skin tone head
  let shade = 0.44 + 0.56 * max(dot(N, safe_norm(vec3<f32>(-0.3, 0.85, 0.4))), 0.0);
  var body = vec3<f32>(0.022, 0.025, 0.032);
  if (fin.part > 2.5 && fin.part < 3.5) { body = vec3<f32>(0.14, 0.10, 0.09); }
  else if (fin.part > 1.5 && fin.part < 2.5) { body = vec3<f32>(0.030, 0.032, 0.038); }
  return vec4<f32>(to_display(apply_fog(body * shade, wp)), 1.0);
}
`;

// ── 8. RAIN SHADER (320 fine dark-cyan/silver streaks wrapped in 110m box around camPos) ──

const RAIN_WGSL = COMMON_WGSL + /* wgsl */ `
struct RainOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv        : vec2<f32>,
  @location(1) alpha     : f32,
  @location(2) hue       : f32,
};

@vertex fn vs_rain(@builtin(vertex_index) vid : u32, @builtin(instance_index) iid : u32) -> RainOut {
  let fi = f32(iid);
  let h0 = hash11(fi * 1.73 + 0.11);
  let h1 = hash11(fi * 3.17 + 0.43);
  let h2 = hash11(fi * 5.29 + 0.77);

  let boxXZ = 110.0;
  let boxY = 66.0;
  let cam = u.camTime.xyz;
  let t = u.camTime.w;
  let rain = clamp(u.cityParams.x, 0.0, 1.0);

  let fallSpd = 42.0 + h1 * 20.0;
  let wind = vec3<f32>(5.8, -fallSpd, 2.6);
  let seed = vec3<f32>(h0 * boxXZ, h1 * boxY, h2 * boxXZ);
  let drifted = seed + wind * t - cam;
  let local = vec3<f32>(
    (fract(drifted.x / boxXZ) - 0.5) * boxXZ,
    (fract(drifted.y / boxY) - 0.5) * boxY,
    (fract(drifted.z / boxXZ) - 0.5) * boxXZ,
  );
  let center = cam + local;

  let dir = safe_norm(wind);
  let toCam = safe_norm(cam - center);
  var side = cross(dir, toCam);
  let sl = length(side);
  side = select(vec3<f32>(1.0, 0.0, 0.0), side / max(sl, 1e-4), sl > 1e-3);

  var along = array<f32, 6>(-0.5, 0.5, 0.5, -0.5, 0.5, -0.5);
  var across = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  let uA = along[vid];
  let uS = across[vid];
  let streakLen = 2.0 + h2 * 1.5;
  let halfW = 0.022 + h0 * 0.016;
  let wp = center + dir * (uA * streakLen) + side * (uS * halfW);

  let distFade = (1.0 - smoothstep(38.0, 55.0, length(local.xz))) * smoothstep(2.0, 8.0, length(local));

  var vout : RainOut;
  vout.pos = u.viewProj * vec4<f32>(wp, 1.0);
  vout.uv = vec2<f32>(uA + 0.5, uS);
  vout.alpha = distFade * rain * (0.30 + 0.44 * h0);
  vout.hue = h2;
  return vout;
}

@fragment fn fs_rain(fin : RainOut) -> @location(0) vec4<f32> {
  let tail = sin(clamp(fin.uv.x, 0.0, 1.0) * 3.1415927);
  let core = max(1.0 - abs(fin.uv.y), 0.0);
  let tint = mix(vec3<f32>(0.42, 0.68, 0.78), vec3<f32>(0.78, 0.84, 0.90), smoothstep(0.42, 0.95, fin.hue));
  let a = tail * core * fin.alpha * 0.34;
  return vec4<f32>(tint, clamp(a, 0.0, 0.38));
}
`;

// ── Renderer Class ───────────────────────────────────────────────────────────

export class NeonCityWebGPURenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.device = null;
    this.context = null;
    this.format = 'bgra8unorm';
    this.sampleCount = 1;
    this.width = 0;
    this.height = 0;
    this.depthTex = null;
    this.msaaTex = null;
    this.uniformBuf = null;
    this.uniformArr = new Float32Array(UNIFORM_FLOATS);

    this.buildingSlot = null;
    this.signalSlot = null;
    this.carSlot = null;
    this.flyerSlot = null;
    this.pedSlot = null;

    this.uploadedBuildingsRev = null;
    this.uploadedBuildingCount = 0;
    this.disposed = false;
  }

  async init() {
    if (!navigator.gpu) {
      throw new Error('WebGPU is not available in this browser.');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      throw new Error('No compatible WebGPU adapter found.');
    }
    const device = await adapter.requestDevice();
    this.device = device;

    if (device.lost && typeof device.lost.then === 'function') {
      device.lost.then((info) => {
        if (info && info.reason !== 'destroyed') {
          console.warn('[neoncity/webgpu] device lost:', info.message || info.reason);
        }
        this.disposed = true;
      });
    }

    const context = this.canvas.getContext('webgpu');
    if (!context) {
      throw new Error('Failed to acquire WebGPU canvas context.');
    }
    this.context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat
      ? navigator.gpu.getPreferredCanvasFormat()
      : 'bgra8unorm';
    context.configure({
      device,
      format: this.format,
      alphaMode: 'opaque',
    });

    // Prefer 4x MSAA where supported; fall back cleanly to 1x
    this.sampleCount = 4;
    try {
      const probe = device.createTexture({
        size: [4, 4],
        sampleCount: 4,
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      probe.destroy();
    } catch {
      this.sampleCount = 1;
    }

    this.uniformBuf = device.createBuffer({
      label: 'neoncity-uniforms',
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.buildingSlot = makeStorageSlot(device, 'neoncity-buildings');
    this.signalSlot = makeStorageSlot(device, 'neoncity-signals');
    this.carSlot = makeStorageSlot(device, 'neoncity-cars');
    this.flyerSlot = makeStorageSlot(device, 'neoncity-flyers');
    this.pedSlot = makeStorageSlot(device, 'neoncity-peds');

    const mkVB = (arr, label) => {
      const buf = device.createBuffer({
        label,
        size: arr.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(buf, 0, arr);
      return buf;
    };

    const slabArr = buildSlabMesh();
    this.slabVB = mkVB(slabArr, 'neoncity-slab');
    this.slabVertCount = slabArr.length / 9;

    const bldArr = buildBuildingMesh();
    this.buildingVB = mkVB(bldArr, 'neoncity-building-mesh');
    this.buildingVertCount = bldArr.length / 9;

    const sigArr = buildSignalMesh();
    this.signalVB = mkVB(sigArr, 'neoncity-signal-mesh');
    this.signalVertCount = sigArr.length / 9;

    const carArr = buildCarMesh();
    this.carVB = mkVB(carArr, 'neoncity-car-mesh');
    this.carVertCount = carArr.length / 9;

    const flyArr = buildFlyerMesh();
    this.flyerVB = mkVB(flyArr, 'neoncity-flyer-mesh');
    this.flyerVertCount = flyArr.length / 9;

    const pedArr = buildPedMesh();
    this.pedVB = mkVB(pedArr, 'neoncity-ped-mesh');
    this.pedVertCount = pedArr.length / 9;

    // Bind group layouts (core-spec uniform + read-only storage)
    this.bglUniform = device.createBindGroupLayout({
      label: 'neoncity-bgl-uniform',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    this.bglStorage = device.createBindGroupLayout({
      label: 'neoncity-bgl-storage',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });

    this.bgUniform = device.createBindGroup({
      layout: this.bglUniform,
      entries: [{ binding: 0, resource: { buffer: this.uniformBuf } }],
    });
    this._rebuildStorageBindGroups();

    // Shared vertex buffer layout: pos3 (12) + norm3 (12) + uv2 (8) + part1 (4) = 36 bytes
    const partVBL = [
      {
        arrayStride: 36,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x2' },
          { shaderLocation: 3, offset: 32, format: 'float32' },
        ],
      },
    ];

    const ms = { count: this.sampleCount };
    const uniformPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglUniform] });
    const storagePipeLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglStorage] });

    const skyMod = device.createShaderModule({ label: 'neoncity-sky', code: SKY_WGSL });
    this.skyPipe = device.createRenderPipeline({
      label: 'neoncity-sky-pipe',
      layout: uniformPipeLayout,
      vertex: { module: skyMod, entryPoint: 'vs_sky' },
      fragment: { module: skyMod, entryPoint: 'fs_sky', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: ms,
    });

    const groundMod = device.createShaderModule({ label: 'neoncity-ground', code: GROUND_WGSL });
    this.groundPipe = device.createRenderPipeline({
      label: 'neoncity-ground-pipe',
      layout: uniformPipeLayout,
      vertex: { module: groundMod, entryPoint: 'vs_ground', buffers: partVBL },
      fragment: { module: groundMod, entryPoint: 'fs_ground', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const bldMod = device.createShaderModule({ label: 'neoncity-building', code: BUILDING_WGSL });
    this.buildingPipe = device.createRenderPipeline({
      label: 'neoncity-building-pipe',
      layout: storagePipeLayout,
      vertex: { module: bldMod, entryPoint: 'vs_building', buffers: partVBL },
      fragment: { module: bldMod, entryPoint: 'fs_building', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const sigMod = device.createShaderModule({ label: 'neoncity-signal', code: SIGNAL_WGSL });
    this.signalPipe = device.createRenderPipeline({
      label: 'neoncity-signal-pipe',
      layout: storagePipeLayout,
      vertex: { module: sigMod, entryPoint: 'vs_signal', buffers: partVBL },
      fragment: { module: sigMod, entryPoint: 'fs_signal', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const carMod = device.createShaderModule({ label: 'neoncity-car', code: CAR_WGSL });
    this.carGlowPipe = device.createRenderPipeline({
      label: 'neoncity-car-glow-pipe',
      layout: storagePipeLayout,
      vertex: { module: carMod, entryPoint: 'vs_car_glow' },
      fragment: { module: carMod, entryPoint: 'fs_car_glow', targets: [{ format: this.format, blend: ADDITIVE_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });
    this.carPipe = device.createRenderPipeline({
      label: 'neoncity-car-pipe',
      layout: storagePipeLayout,
      vertex: { module: carMod, entryPoint: 'vs_car', buffers: partVBL },
      fragment: { module: carMod, entryPoint: 'fs_car', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const flyMod = device.createShaderModule({ label: 'neoncity-flyer', code: FLYER_WGSL });
    this.flyerPipe = device.createRenderPipeline({
      label: 'neoncity-flyer-pipe',
      layout: storagePipeLayout,
      vertex: { module: flyMod, entryPoint: 'vs_flyer', buffers: partVBL },
      fragment: { module: flyMod, entryPoint: 'fs_flyer', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });
    this.flyerTrailPipe = device.createRenderPipeline({
      label: 'neoncity-flyer-trail-pipe',
      layout: storagePipeLayout,
      vertex: { module: flyMod, entryPoint: 'vs_flyer_trail' },
      fragment: { module: flyMod, entryPoint: 'fs_flyer_trail', targets: [{ format: this.format, blend: ADDITIVE_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });

    const pedMod = device.createShaderModule({ label: 'neoncity-ped', code: PED_WGSL });
    this.pedPipe = device.createRenderPipeline({
      label: 'neoncity-ped-pipe',
      layout: storagePipeLayout,
      vertex: { module: pedMod, entryPoint: 'vs_ped', buffers: partVBL },
      fragment: { module: pedMod, entryPoint: 'fs_ped', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: ms,
    });

    const rainMod = device.createShaderModule({ label: 'neoncity-rain', code: RAIN_WGSL });
    this.rainPipe = device.createRenderPipeline({
      label: 'neoncity-rain-pipe',
      layout: uniformPipeLayout,
      vertex: { module: rainMod, entryPoint: 'vs_rain' },
      fragment: { module: rainMod, entryPoint: 'fs_rain', targets: [{ format: this.format, blend: ALPHA_BLEND }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: ms,
    });

    this.resize();
  }

  _rebuildStorageBindGroups() {
    const mk = (slot) => this.device.createBindGroup({
      layout: this.bglStorage,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: slot.buffer } },
      ],
    });
    this.bgBuildings = mk(this.buildingSlot);
    this.bgSignals = mk(this.signalSlot);
    this.bgCars = mk(this.carSlot);
    this.bgFlyers = mk(this.flyerSlot);
    this.bgPeds = mk(this.pedSlot);
  }

  resize() {
    if (!this.device || !this.canvas || this.disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor((rect.width || this.canvas.width || 1) * dpr));
    const h = Math.max(1, Math.floor((rect.height || this.canvas.height || 1) * dpr));
    if (w === this.width && h === this.height && this.depthTex) return;

    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;

    if (this.depthTex) this.depthTex.destroy();
    if (this.msaaTex) this.msaaTex.destroy();

    this.depthTex = this.device.createTexture({
      label: 'neoncity-depth',
      size: [w, h],
      sampleCount: this.sampleCount,
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });

    if (this.sampleCount > 1) {
      this.msaaTex = this.device.createTexture({
        label: 'neoncity-msaa',
        size: [w, h],
        sampleCount: this.sampleCount,
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    } else {
      this.msaaTex = null;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const destroySafe = (res) => {
      if (res && typeof res.destroy === 'function') res.destroy();
    };
    destroySafe(this.depthTex);
    destroySafe(this.msaaTex);
    destroySafe(this.uniformBuf);
    destroySafe(this.slabVB);
    destroySafe(this.buildingVB);
    destroySafe(this.signalVB);
    destroySafe(this.carVB);
    destroySafe(this.flyerVB);
    destroySafe(this.pedVB);
    destroySafe(this.buildingSlot?.buffer);
    destroySafe(this.signalSlot?.buffer);
    destroySafe(this.carSlot?.buffer);
    destroySafe(this.flyerSlot?.buffer);
    destroySafe(this.pedSlot?.buffer);
    this.depthTex = null;
    this.msaaTex = null;
    this.uniformBuf = null;
    this.slabVB = null;
    this.buildingVB = null;
    this.signalVB = null;
    this.carVB = null;
    this.flyerVB = null;
    this.pedVB = null;
    this.buildingSlot = null;
    this.signalSlot = null;
    this.carSlot = null;
    this.flyerSlot = null;
    this.pedSlot = null;
    if (this.device && typeof this.device.destroy === 'function') {
      this.device.destroy();
    }
    this.device = null;
    this.context = null;
  }

  render({
    viewProj,
    invViewProj,
    camPos,
    time = 0,
    buildings,
    buildingCount = 0,
    buildingsRev,
    signals,
    signalCount = 0,
    cars,
    carCount = 0,
    flyers,
    flyerCount = 0,
    peds,
    pedCount = 0,
    telemetry,
    layout: cityLayout,
    focusEntity = null,
    rain: rainOpt,
    neonIntensity: neonOpt,
    blackout: blackoutOpt,
    lodTier: lodOpt,
    rushHour: rushOpt,
    simTime: simTimeOpt,
  } = {}) {
    if (this.disposed || !this.device || !this.context) return;
    if (!viewProj || !invViewProj || !camPos) return;

    this.resize();
    if (!this.depthTex || this.width <= 0 || this.height <= 0) return;

    const telArr = telemetry && typeof telemetry.length === 'number' ? telemetry : null;
    const telObj = telemetry && !telArr && typeof telemetry === 'object' ? telemetry : null;
    const allTelZero = telArr
      ? (finiteOr(telArr[2], 0) === 0 && finiteOr(telArr[3], 0) === 0 && finiteOr(telArr[4], 0) === 0 && finiteOr(telArr[5], 0) === 0)
      : false;

    const simTime = finiteOr(simTimeOpt, finiteOr(telObj?.simTime, telArr ? finiteOr(telArr[0], time) : time));
    const lodTier = clamp(finiteOr(lodOpt, finiteOr(telObj?.lodTier, telArr ? finiteOr(telArr[1], 1) : 1)), 0, 3);
    const rain = clamp(finiteOr(rainOpt, finiteOr(telObj?.rain, telArr && !allTelZero ? finiteOr(telArr[2], 0.55) : 0.55)), 0, 1);
    const blackout = clamp(finiteOr(blackoutOpt, finiteOr(telObj?.blackout, telArr ? finiteOr(telArr[4], 0) : 0)), 0, 1);
    const rawNeon = finiteOr(neonOpt, finiteOr(telObj?.neonIntensity, telArr && !allTelZero ? finiteOr(telArr[3], 1.0) : 1.0));
    const neonIntensity = clamp(rawNeon <= 0.001 && blackout < 0.01 ? 1.0 : rawNeon, 0, 2.5);
    const rushHour = clamp(finiteOr(rushOpt, finiteOr(telObj?.rushHour, telArr ? finiteOr(telArr[5], 0.5) : 0.5)), 0, 1);

    // Pack 68-float (272-byte) uniform buffer
    const ua = this.uniformArr;
    ua.set(viewProj, 0);
    ua.set(invViewProj, 16);
    ua[32] = finiteOr(camPos[0], 0);
    ua[33] = finiteOr(camPos[1], 80);
    ua[34] = finiteOr(camPos[2], 180);
    ua[35] = finiteOr(time, 0);
    ua[36] = rain;
    ua[37] = neonIntensity;
    ua[38] = blackout;
    ua[39] = lodTier;

    let focusFlag = 0;
    let focusX = 0;
    let focusY = 0;
    let focusZ = 0;
    let focusId = -1;
    if (focusEntity && typeof focusEntity === 'object') {
      const fx = Array.isArray(focusEntity.pos) ? focusEntity.pos[0] : focusEntity.x;
      const fy = Array.isArray(focusEntity.pos) ? focusEntity.pos[1] : focusEntity.y;
      const fz = Array.isArray(focusEntity.pos) ? focusEntity.pos[2] : focusEntity.z;
      if (Number.isFinite(fx) && Number.isFinite(fz)) {
        focusFlag = 1;
        focusX = fx;
        focusY = Number.isFinite(fy) ? fy : 0;
        focusZ = fz;
      }
      if (Number.isFinite(focusEntity.id)) {
        focusId = focusEntity.id;
      }
    }
    ua[40] = focusX;
    ua[41] = focusY;
    ua[42] = focusZ;
    ua[43] = focusFlag;
    ua[44] = this.width;
    ua[45] = this.height;
    ua[46] = rushHour;
    ua[47] = simTime;
    ua[48] = focusId;
    ua[49] = HALF_CITY;
    ua[50] = ROAD_WIDTH;
    ua[51] = SIDEWALK_WIDTH;

    const lay = cityLayout && cityLayout.length >= 16 ? cityLayout : DEFAULT_CITY_LAYOUT;
    for (let i = 0; i < 16; i += 1) {
      ua[52 + i] = finiteOr(lay[i], DEFAULT_CITY_LAYOUT[i]);
    }

    this.device.queue.writeBuffer(this.uniformBuf, 0, ua.buffer, ua.byteOffset, UNIFORM_BYTES);

    let needsBindRebuild = false;

    const bCount = Math.max(0, buildingCount | 0);
    const sigCount = Math.max(0, signalCount | 0);
    const cCount = Math.max(0, carCount | 0);
    const fCount = Math.max(0, flyerCount | 0);
    const pCount = Math.max(0, pedCount | 0);

    const shouldUploadBuildings = bCount > 0 && buildings && (
      buildingsRev === undefined ||
      buildingsRev === null ||
      buildingsRev !== this.uploadedBuildingsRev ||
      bCount !== this.uploadedBuildingCount
    );
    if (shouldUploadBuildings) {
      const needed = bCount * BUILDING_STRIDE;
      if (ensureStorageSlot(this.device, this.buildingSlot, needed)) needsBindRebuild = true;
      writeFloatSlice(this.device, this.buildingSlot, buildings, needed);
      this.uploadedBuildingsRev = buildingsRev ?? null;
      this.uploadedBuildingCount = bCount;
    } else if (bCount === 0 && this.uploadedBuildingCount !== 0) {
      this.uploadedBuildingCount = 0;
      this.uploadedBuildingsRev = buildingsRev ?? null;
    }

    if (sigCount > 0 && signals) {
      const needed = sigCount * SIGNAL_STRIDE;
      if (ensureStorageSlot(this.device, this.signalSlot, needed)) needsBindRebuild = true;
      writeFloatSlice(this.device, this.signalSlot, signals, needed);
    }

    if (cCount > 0 && cars) {
      const needed = cCount * CAR_STRIDE;
      if (ensureStorageSlot(this.device, this.carSlot, needed)) needsBindRebuild = true;
      writeFloatSlice(this.device, this.carSlot, cars, needed);
    }

    if (fCount > 0 && flyers) {
      const needed = fCount * FLYER_STRIDE;
      if (ensureStorageSlot(this.device, this.flyerSlot, needed)) needsBindRebuild = true;
      writeFloatSlice(this.device, this.flyerSlot, flyers, needed);
    }

    if (pCount > 0 && peds) {
      const needed = pCount * PED_STRIDE;
      if (ensureStorageSlot(this.device, this.pedSlot, needed)) needsBindRebuild = true;
      writeFloatSlice(this.device, this.pedSlot, peds, needed);
    }

    if (needsBindRebuild) {
      this._rebuildStorageBindGroups();
    }

    const swapView = this.context.getCurrentTexture().createView();
    const colorAttachment = this.msaaTex
      ? {
          view: this.msaaTex.createView(),
          resolveTarget: swapView,
          clearValue: { r: 0.005, g: 0.009, b: 0.018, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'discard',
        }
      : {
          view: swapView,
          clearValue: { r: 0.005, g: 0.009, b: 0.018, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        };

    const encoder = this.device.createCommandEncoder({ label: 'neoncity-frame' });
    const renderPass = encoder.beginRenderPass({
      label: 'neoncity-main-pass',
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.depthTex.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });

    // 1. Deep obsidian night sky + brooding cloud deck + zenith stars
    renderPass.setPipeline(this.skyPipe);
    renderPass.setBindGroup(0, this.bgUniform);
    renderPass.draw(3, 1, 0, 0);

    // 2. 2800x2800 coastal peninsula, wet 32x32 road grid, seawall & bay water
    renderPass.setPipeline(this.groundPipe);
    renderPass.setBindGroup(0, this.bgUniform);
    renderPass.setVertexBuffer(0, this.slabVB);
    renderPass.draw(this.slabVertCount, 1, 0, 0);

    // 3. Soft additive car headlight cones, brake bounce & NCPD asphalt splash
    if (cCount > 0 && cars) {
      renderPass.setPipeline(this.carGlowPipe);
      renderPass.setBindGroup(0, this.bgCars);
      renderPass.draw(6, cCount, 0, 0);
    }

    // 4. Instanced brutalist cyberpunk towers (Corpo Mega, Downtown Neon, Sprawl, Waterfront)
    if (bCount > 0 && buildings) {
      renderPass.setPipeline(this.buildingPipe);
      renderPass.setBindGroup(0, this.bgBuildings);
      renderPass.setVertexBuffer(0, this.buildingVB);
      renderPass.draw(this.buildingVertCount, bCount, 0, 0);
    }

    // 5. Intersection traffic signal gantries
    if (sigCount > 0 && signals) {
      renderPass.setPipeline(this.signalPipe);
      renderPass.setBindGroup(0, this.bgSignals);
      renderPass.setVertexBuffer(0, this.signalVB);
      renderPass.draw(this.signalVertCount, sigCount, 0, 0);
    }

    // 6. Multi-model sculpted ground vehicles
    if (cCount > 0 && cars) {
      renderPass.setPipeline(this.carPipe);
      renderPass.setBindGroup(0, this.bgCars);
      renderPass.setVertexBuffer(0, this.carVB);
      renderPass.draw(this.carVertCount, cCount, 0, 0);
    }

    // 7. Multi-state articulated pedestrians & translucent neon rain umbrellas
    if (pCount > 0 && peds) {
      renderPass.setPipeline(this.pedPipe);
      renderPass.setBindGroup(0, this.bgPeds);
      renderPass.setVertexBuffer(0, this.pedVB);
      renderPass.draw(this.pedVertCount, pCount, 0, 0);
    }

    // 8. Multi-model VTOL flying traffic (bodies + hover-jet plumes, then thin flight trails)
    if (fCount > 0 && flyers) {
      renderPass.setPipeline(this.flyerPipe);
      renderPass.setBindGroup(0, this.bgFlyers);
      renderPass.setVertexBuffer(0, this.flyerVB);
      renderPass.draw(this.flyerVertCount, fCount, 0, 0);

      renderPass.setPipeline(this.flyerTrailPipe);
      renderPass.setBindGroup(0, this.bgFlyers);
      renderPass.draw(12, fCount, 0, 0);
    }

    // 9. Atmospheric 3D dark-cyan/silver falling rain streaks (only when rain > 0.5)
    if (rain > 0.5) {
      renderPass.setPipeline(this.rainPipe);
      renderPass.setBindGroup(0, this.bgUniform);
      renderPass.draw(6, RAIN_INSTANCE_COUNT, 0, 0);
    }

    renderPass.end();
    this.device.queue.submit([encoder.finish()]);
  }
}
