// Tornado 3D — Procedural Mesh Atlas & Tileable 64^3 Perlin-Worley 3D Noise Generator

import {
  MK_BOX, MK_ROOF_PANEL, MK_TREE_TRUNK, MK_TREE_FULL, MK_SILO, MK_BARREL,
  MK_HAY_BALE, MK_VEHICLE, MK_TOOL_FORK, MK_TOOL_SHOVEL, MK_RAGDOLL_TORSO,
  MK_RAGDOLL_HEAD, MK_RAGDOLL_LIMB, MK_FENCE, MK_PLANK, MK_LADDER,
  MK_WHEELBARROW, MK_WALL_WINDOW,
} from './tornado_constants.js';

// Vertex layout: px, py, pz, nx, ny, nz, cr, cg, cb (9 f32; vertex color multiplies instance tint if >= 0,
// negative red marks fixed detail accent like windows/wheels/metal heads!)
export const MESH_STRIDE = 9;

class AtlasBuilder {
  constructor() {
    this.v = [];
    this.i = [];
    this.ranges = [];
  }

  startMesh(kind) {
    this.curKind = kind;
    this.curStart = this.i.length;
    this.curVertBase = this.v.length / MESH_STRIDE;
  }

  endMesh() {
    this.ranges[this.curKind] = {
      firstIdx: this.curStart,
      idxCount: this.i.length - this.curStart,
    };
  }

  vert(x, y, z, nx, ny, nz, cr = 1, cg = 1, cb = 1) {
    const l = Math.hypot(nx, ny, nz) || 1;
    const id = this.v.length / MESH_STRIDE;
    this.v.push(x, y, z, nx / l, ny / l, nz / l, cr, cg, cb);
    return id;
  }

  tri(a, b, c) {
    this.i.push(a, b, c);
  }

  box(cx, cy, cz, hx, hy, hz, cr = 1, cg = 1, cb = 1) {
    const faces = [
      [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
      [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
      [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
      [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
      [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
    ];
    for (const [n, u, w] of faces) {
      const b = this.v.length / MESH_STRIDE;
      const en = Math.abs(n[0] * hx + n[1] * hy + n[2] * hz);
      const eu = Math.abs(u[0] * hx + u[1] * hy + u[2] * hz);
      const ew = Math.abs(w[0] * hx + w[1] * hy + w[2] * hz);
      for (const [su, sw] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        this.vert(
          cx + n[0] * en + u[0] * su * eu + w[0] * sw * ew,
          cy + n[1] * en + u[1] * su * eu + w[1] * sw * ew,
          cz + n[2] * en + u[2] * su * eu + w[2] * sw * ew,
          n[0], n[1], n[2], cr, cg, cb,
        );
      }
      this.tri(b, b + 1, b + 2);
      this.tri(b, b + 2, b + 3);
    }
  }

  cyl(cx, cy, cz, rBot, rTop, h, segs, cr = 1, cg = 1, cb = 1, cap = true) {
    const b = this.v.length / MESH_STRIDE;
    const hy = h * 0.5;
    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      this.vert(cx + ca * rBot, cy - hy, cz + sa * rBot, ca, 0.15, sa, cr, cg, cb);
      this.vert(cx + ca * rTop, cy + hy, cz + sa * rTop, ca, 0.15, sa, cr, cg, cb);
    }
    for (let s = 0; s < segs; s++) {
      const k = b + s * 2;
      this.tri(k, k + 1, k + 2);
      this.tri(k + 1, k + 3, k + 2);
    }
    if (cap) {
      const cb0 = this.vert(cx, cy - hy, cz, 0, -1, 0, cr, cg, cb);
      const ct0 = this.vert(cx, cy + hy, cz, 0, 1, 0, cr, cg, cb);
      const rb = this.v.length / MESH_STRIDE;
      for (let s = 0; s <= segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        this.vert(cx + ca * rBot, cy - hy, cz + sa * rBot, 0, -1, 0, cr, cg, cb);
        this.vert(cx + ca * rTop, cy + hy, cz + sa * rTop, 0, 1, 0, cr, cg, cb);
      }
      for (let s = 0; s < segs; s++) {
        const k = rb + s * 2;
        this.tri(cb0, k, k + 2);
        this.tri(ct0, k + 3, k + 1);
      }
    }
  }

  sphere(cx, cy, cz, rx, ry, rz, segU, segV, cr = 1, cg = 1, cb = 1) {
    const b = this.v.length / MESH_STRIDE;
    for (let iv = 0; iv <= segV; iv++) {
      const phi = (iv / segV) * Math.PI;
      const sp = Math.sin(phi), cp = Math.cos(phi);
      for (let iu = 0; iu <= segU; iu++) {
        const th = (iu / segU) * Math.PI * 2;
        const st = Math.sin(th), ct = Math.cos(th);
        this.vert(
          cx + ct * sp * rx, cy + cp * ry, cz + st * sp * rz,
          ct * sp / (rx || 1), cp / (ry || 1), st * sp / (rz || 1), cr, cg, cb,
        );
      }
    }
    const row = segU + 1;
    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const a = b + iv * row + iu;
        this.tri(a, a + 1, a + row);
        this.tri(a + 1, a + row + 1, a + row);
      }
    }
  }

  build() {
    // Extract clean architectural wireframe edges (drop coplanar quad diagonals)
    const v = this.v;
    const idx = this.i;
    const wire = [];
    const wireRanges = [];

    const posKey = (vi) => {
      const o = vi * MESH_STRIDE;
      return `${Math.round(v[o] * 500)},${Math.round(v[o + 1] * 500)},${Math.round(v[o + 2] * 500)}`;
    };
    const triNorm = (a, b, c) => {
      const oa = a * MESH_STRIDE, ob = b * MESH_STRIDE, oc = c * MESH_STRIDE;
      const ux = v[ob] - v[oa], uy = v[ob + 1] - v[oa + 1], uz = v[ob + 2] - v[oa + 2];
      const wx = v[oc] - v[oa], wy = v[oc + 1] - v[oa + 1], wz = v[oc + 2] - v[oa + 2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const l = Math.hypot(nx, ny, nz) || 1;
      return [nx / l, ny / l, nz / l];
    };

    for (let kind = 0; kind < this.ranges.length; kind++) {
      const rng = this.ranges[kind];
      if (!rng) {
        wireRanges[kind] = { firstIdx: 0, idxCount: 0 };
        continue;
      }
      const wStart = wire.length;
      const edgeMap = new Map();
      const end = rng.firstIdx + rng.idxCount;
      for (let t = rng.firstIdx; t < end; t += 3) {
        const a = idx[t], b = idx[t + 1], c = idx[t + 2];
        const n = triNorm(a, b, c);
        const triEdges = [[a, b], [b, c], [c, a]];
        for (const [p, q] of triEdges) {
          const kp = posKey(p), kq = posKey(q);
          if (kp === kq) continue;
          const key = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
          const prev = edgeMap.get(key);
          if (!prev) {
            edgeMap.set(key, { p, q, n, count: 1, keep: true });
          } else {
            prev.count++;
            const dot = prev.n[0] * n[0] + prev.n[1] * n[1] + prev.n[2] * n[2];
            if (prev.count === 2 && dot > 0.96) prev.keep = false;
          }
        }
      }
      for (const e of edgeMap.values()) {
        if (e.keep) wire.push(e.p, e.q);
      }
      wireRanges[kind] = { firstIdx: wStart, idxCount: wire.length - wStart };
    }

    return {
      verts: new Float32Array(v),
      indices: new Uint32Array(idx),
      ranges: this.ranges,
      wireIndices: new Uint32Array(wire),
      wireRanges,
    };
  }
}

export function buildMeshAtlas() {
  const ab = new AtlasBuilder();

  // Unit-normalized shapes (scaled by body sx, sy, sz in shader)
  // 0: Box (wall/crate/foundation)
  ab.startMesh(MK_BOX);
  ab.box(0, 0, 0, 0.5, 0.5, 0.5);
  ab.endMesh();

  // 1: Roof panel (with ridge cap & trim eaves)
  ab.startMesh(MK_ROOF_PANEL);
  ab.box(0, 0, 0, 0.5, 0.5, 0.5);
  ab.box(0, 0.56, 0, 0.495, 0.14, 0.495, 0.84, 0.84, 0.86);
  ab.box(0, 0.68, 0, 0.505, 0.06, 0.08, 0.68, 0.68, 0.72);
  ab.endMesh();

  // 2: Tree trunk
  ab.startMesh(MK_TREE_TRUNK);
  ab.cyl(0, 0, 0, 0.5, 0.34, 1.0, 8, -0.34, 0.22, 0.13);
  ab.endMesh();

  // 3: Full tree (trunk + multi-tiered foliage crown; fixed brown trunk encoded via negative red!)
  ab.startMesh(MK_TREE_FULL);
  ab.cyl(0, -0.22, 0, 0.18, 0.11, 0.56, 8, -0.34, 0.22, 0.13);
  ab.cyl(0, 0.08, 0, 0.92, 0.52, 0.36, 9, 0.95, 0.98, 0.92);
  ab.cyl(0, 0.30, 0, 0.68, 0.22, 0.34, 9, 1.05, 1.08, 1.00);
  ab.sphere(0, 0.42, 0, 0.36, 0.22, 0.36, 8, 6, 1.08, 1.10, 1.02);
  ab.endMesh();

  // 4: Grain silo (cylinder + gleaming domed roof)
  ab.startMesh(MK_SILO);
  ab.cyl(0, -0.06, 0, 0.50, 0.50, 0.88, 16, 1.0, 1.0, 1.0);
  ab.cyl(0, 0.10, 0, 0.515, 0.515, 0.04, 16, -0.50, 0.52, 0.55);
  ab.cyl(0, -0.18, 0, 0.515, 0.515, 0.04, 16, -0.50, 0.52, 0.55);
  ab.sphere(0, 0.38, 0, 0.50, 0.19, 0.50, 16, 8, -0.78, 0.80, 0.82);
  ab.endMesh();

  // 5: Steel 55-gal barrel
  ab.startMesh(MK_BARREL);
  ab.cyl(0, 0, 0, 0.50, 0.50, 1.0, 12);
  ab.cyl(0, 0.28, 0, 0.53, 0.53, 0.08, 12, -0.25, 0.26, 0.28);
  ab.cyl(0, -0.28, 0, 0.53, 0.53, 0.08, 12, -0.25, 0.26, 0.28);
  ab.endMesh();

  // 6: Golden hay bale (horizontal cylinder)
  ab.startMesh(MK_HAY_BALE);
  ab.sphere(0, 0, 0, 0.50, 0.48, 0.48, 12, 8);
  ab.endMesh();

  // 7: Farm pickup truck (chassis + recessed bed + cab + glass + lights + bumper + wheels)
  ab.startMesh(MK_VEHICLE);
  ab.box(0, -0.08, 0.0, 0.48, 0.24, 0.50);
  ab.box(0, 0.06, -0.27, 0.40, 0.10, 0.21, -0.18, 0.19, 0.20); // bed liner
  ab.box(0, 0.22, 0.07, 0.43, 0.20, 0.21);
  ab.box(0, 0.22, 0.07, 0.44, 0.13, 0.17, -0.14, 0.22, 0.30); // windshield/side glass
  ab.box(0, -0.22, 0.52, 0.49, 0.06, 0.04, -0.78, 0.80, 0.82); // chrome front bumper
  ab.box(-0.34, -0.08, 0.51, 0.10, 0.07, 0.03, -0.98, 0.94, 0.70); // headlight L
  ab.box(0.34, -0.08, 0.51, 0.10, 0.07, 0.03, -0.98, 0.94, 0.70);  // headlight R
  ab.box(-0.36, -0.04, -0.51, 0.08, 0.08, 0.03, -0.88, 0.14, 0.12); // taillight L
  ab.box(0.36, -0.04, -0.51, 0.08, 0.08, 0.03, -0.88, 0.14, 0.12);  // taillight R
  for (const sx of [-0.46, 0.46]) {
    for (const sz of [-0.30, 0.30]) {
      ab.box(sx, -0.34, sz, 0.10, 0.16, 0.10, -0.09, 0.09, 0.10);
    }
  }
  ab.endMesh();

  // 8: Pitchfork (wooden handle + steel 4-tine head)
  ab.startMesh(MK_TOOL_FORK);
  ab.box(0, -0.06, 0, 0.14, 0.44, 0.14);
  ab.box(0, 0.36, 0, 0.72, 0.05, 0.10, -0.62, 0.64, 0.68);
  for (const tx of [-0.58, -0.20, 0.20, 0.58]) {
    ab.box(tx, 0.48, 0, 0.06, 0.12, 0.06, -0.62, 0.64, 0.68);
  }
  ab.endMesh();

  // 9: Shovel (wooden handle + steel scoop blade)
  ab.startMesh(MK_TOOL_SHOVEL);
  ab.box(0, 0.04, 0, 0.14, 0.44, 0.14);
  ab.box(0, -0.38, 0, 0.56, 0.16, 0.08, -0.58, 0.60, 0.64);
  ab.endMesh();

  // 10..12: Ragdoll torso, head, limb
  ab.startMesh(MK_RAGDOLL_TORSO);
  ab.sphere(0, 0, 0, 0.50, 0.56, 0.44, 10, 8);
  ab.endMesh();
  ab.startMesh(MK_RAGDOLL_HEAD);
  ab.sphere(0, 0, 0, 0.50, 0.54, 0.50, 12, 10);
  ab.sphere(0, 0.24, -0.04, 0.52, 0.30, 0.52, 10, 6, -0.26, 0.19, 0.13); // hair/hat cap
  ab.box(0, 0.14, 0.38, 0.42, 0.05, 0.20, -0.22, 0.16, 0.11); // cap brim facing +Z
  ab.box(-0.15, 0.02, 0.45, 0.07, 0.06, 0.05, -0.12, 0.12, 0.14); // left eye
  ab.box(0.15, 0.02, 0.45, 0.07, 0.06, 0.05, -0.12, 0.12, 0.14);  // right eye
  ab.endMesh();
  ab.startMesh(MK_RAGDOLL_LIMB);
  ab.cyl(0, 0, 0, 0.44, 0.40, 0.96, 8);
  ab.sphere(0, 0.44, 0, 0.42, 0.18, 0.42, 8, 5);
  ab.sphere(0, -0.44, 0, 0.42, 0.18, 0.42, 8, 5);
  ab.endMesh();

  // 13: Slatted wooden fence panel
  ab.startMesh(MK_FENCE);
  ab.box(-0.42, 0, 0, 0.06, 0.50, 0.50);
  ab.box(0.42, 0, 0, 0.06, 0.50, 0.50);
  ab.box(0, 0.24, 0, 0.50, 0.10, 0.34);
  ab.box(0, -0.16, 0, 0.50, 0.10, 0.34);
  ab.endMesh();

  // 14: Lumber plank
  ab.startMesh(MK_PLANK);
  ab.box(0, 0, 0, 0.5, 0.5, 0.5);
  ab.endMesh();

  // 15: Wooden ladder
  ab.startMesh(MK_LADDER);
  ab.box(-0.42, 0, 0, 0.08, 0.50, 0.50);
  ab.box(0.42, 0, 0, 0.08, 0.50, 0.50);
  for (let r = -3; r <= 3; r++) {
    ab.box(0, r * 0.13, 0, 0.42, 0.025, 0.32);
  }
  ab.endMesh();

  // 16: Wheelbarrow
  ab.startMesh(MK_WHEELBARROW);
  ab.box(0, 0.14, 0.0, 0.44, 0.28, 0.36);
  ab.box(-0.34, -0.14, 0.38, 0.06, 0.06, 0.26, -0.38, 0.26, 0.16);
  ab.box(0.34, -0.14, 0.38, 0.06, 0.06, 0.26, -0.38, 0.26, 0.16);
  ab.box(0, -0.26, -0.36, 0.12, 0.22, 0.16, -0.12, 0.12, 0.14);
  ab.endMesh();

  // 17: House wall with warm glowing interior windows, muntins & crisp corner trim
  ab.startMesh(MK_WALL_WINDOW);
  ab.box(0, 0, 0, 0.5, 0.5, 0.5);
  ab.box(-0.48, 0, 0, 0.03, 0.50, 0.53, -0.88, 0.87, 0.83); // corner trim L
  ab.box(0.48, 0, 0, 0.03, 0.50, 0.53, -0.88, 0.87, 0.83);  // corner trim R
  ab.box(-0.24, 0.07, 0, 0.10, 0.18, 0.54, -0.96, 0.74, 0.34); // glowing pane L
  ab.box(0.24, 0.07, 0, 0.10, 0.18, 0.54, -0.96, 0.74, 0.34);  // glowing pane R
  ab.box(-0.24, 0.07, 0, 0.12, 0.02, 0.56, -0.92, 0.90, 0.86); // muntin H L
  ab.box(0.24, 0.07, 0, 0.12, 0.02, 0.56, -0.92, 0.90, 0.86);  // muntin H R
  ab.box(-0.24, 0.07, 0, 0.018, 0.20, 0.56, -0.92, 0.90, 0.86); // muntin V L
  ab.box(0.24, 0.07, 0, 0.018, 0.20, 0.56, -0.92, 0.90, 0.86);  // muntin V R
  ab.endMesh();

  return ab.build();
}

// ── Tileable 64^3 3D Perlin-Worley FBM Noise Texture (1 MB RGBA8) ───────────
function hash3i(x, y, z, period) {
  const px = ((x % period) + period) % period;
  const py = ((y % period) + period) % period;
  const pz = ((z % period) + period) % period;
  let h = (px * 374761393 + py * 668265263 + pz * 2147483647) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileValueNoise3(x, y, z, period) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const w = zf * zf * (3 - 2 * zf);
  const lerp = (a, b, t) => a + (b - a) * t;
  const c000 = hash3i(xi, yi, zi, period);
  const c100 = hash3i(xi + 1, yi, zi, period);
  const c010 = hash3i(xi, yi + 1, zi, period);
  const c110 = hash3i(xi + 1, yi + 1, zi, period);
  const c001 = hash3i(xi, yi, zi + 1, period);
  const c101 = hash3i(xi + 1, yi, zi + 1, period);
  const c011 = hash3i(xi, yi + 1, zi + 1, period);
  const c111 = hash3i(xi + 1, yi + 1, zi + 1, period);
  return lerp(
    lerp(lerp(c000, c100, u), lerp(c010, c110, u), v),
    lerp(lerp(c001, c101, u), lerp(c011, c111, u), v),
    w,
  );
}

function tileWorley3(x, y, z, period) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  let minD2 = 9.0;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = xi + dx, cy = yi + dy, cz = zi + dz;
        const jx = hash3i(cx * 3 + 11, cy * 5 + 7, cz * 7 + 3, period * 7);
        const jy = hash3i(cx * 5 + 17, cy * 7 + 13, cz * 3 + 29, period * 7);
        const jz = hash3i(cx * 7 + 23, cy * 3 + 19, cz * 5 + 31, period * 7);
        const rx = cx + jx - x;
        const ry = cy + jy - y;
        const rz = cz + jz - z;
        const d2 = rx * rx + ry * ry + rz * rz;
        if (d2 < minD2) minD2 = d2;
      }
    }
  }
  return 1.0 - Math.min(1.0, Math.sqrt(minD2));
}

export function generateCloudNoise3D(size = 64) {
  const data = new Uint8Array(size * size * size * 4);
  const inv = 1 / size;
  let idx = 0;
  for (let z = 0; z < size; z++) {
    const fz = z * inv;
    for (let y = 0; y < size; y++) {
      const fy = y * inv;
      for (let x = 0; x < size; x++) {
        const fx = x * inv;
        // R: billowing Perlin-Worley base shape
        const fbm = 0.54 * tileValueNoise3(fx * 4, fy * 4, fz * 4, 4)
                  + 0.28 * tileValueNoise3(fx * 8, fy * 8, fz * 8, 8)
                  + 0.18 * tileValueNoise3(fx * 16, fy * 16, fz * 16, 16);
        const w4 = tileWorley3(fx * 4, fy * 4, fz * 4, 4);
        const w8 = tileWorley3(fx * 8, fy * 8, fz * 8, 8);
        const pw = Math.min(1, Math.max(0, fbm * 0.68 + w4 * 0.42 - 0.08));
        // G: medium Worley lobes
        const g = Math.min(1, Math.max(0, w4 * 0.45 + w8 * 0.55));
        // B: crisp high-freq cloud cauliflower curls
        const b = Math.min(1, Math.max(0, tileWorley3(fx * 12, fy * 12, fz * 12, 12)));
        // A: turbulent fine grit noise
        const a = Math.min(1, Math.max(0, tileValueNoise3(fx * 20, fy * 20, fz * 20, 20)));
        data[idx++] = (pw * 255) | 0;
        data[idx++] = (g * 255) | 0;
        data[idx++] = (b * 255) | 0;
        data[idx++] = (a * 255) | 0;
      }
    }
  }
  return { size, data };
}
