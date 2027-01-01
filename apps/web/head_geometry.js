// Head 3D — Shared Procedural Anatomical Meshes (Cranium, Mandible, 32 Teeth,
// C1-C7 Spine, Hyoid, Ears, Eyeballs, Dynamic Striated 3D Muscles, Joint Pivots & Force Vectors)

import { BONE_STRIDE, MUSCLE_STRIDE, JOINT_STRIDE } from './head_constants.js';

// Shared geometry format for solid anatomical parts:
// 10 floats / vertex: px, py, pz, nx, ny, nz, u, v, matId, extra
// matId: 0=bone, 1=cartilage, 2=enamel(teeth), 3=sclera/eye, 4=ear_skin, 5=oral_dark, 6=joint_pivot, 7=tmj_rail, 8=force_vec
export const SOLID_STRIDE = 10;

// Dynamic muscle vertex format:
// 10 floats / vertex: px, py, pz, nx, ny, nz, u(along fiber 0..1), v(across), act, layer_and_sel
export const MUSCLE_VERT_STRIDE = 10;

function v3Norm(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

function v3Cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function quatRotate(qx, qy, qz, qw, x, y, z) {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [
    x + qw * tx + (qy * tz - qz * ty),
    y + qw * ty + (qz * tx - qx * tz),
    z + qw * tz + (qx * ty - qy * tx),
  ];
}

class MeshBuilder {
  constructor() {
    this.v = [];
    this.i = [];
  }

  vert(px, py, pz, nx, ny, nz, u, v, matId, extra = 0) {
    const n = v3Norm(nx, ny, nz);
    const id = this.v.length / SOLID_STRIDE;
    this.v.push(px, py, pz, n[0], n[1], n[2], u, v, matId, extra);
    return id;
  }

  tri(a, b, c) {
    this.i.push(a, b, c);
  }

  addEllipsoid(cx, cy, cz, rx, ry, rz, segU, segV, matId, boneIdx, deformFn = null) {
    const base = this.v.length / SOLID_STRIDE;
    for (let iv = 0; iv <= segV; iv++) {
      const vf = iv / segV;
      const phi = vf * Math.PI;
      const sp = Math.sin(phi);
      const cp = Math.cos(phi);
      for (let iu = 0; iu <= segU; iu++) {
        const uf = iu / segU;
        const theta = (uf - 0.5) * Math.PI * 2;
        const st = Math.sin(theta);
        const ct = Math.cos(theta);
        let px = cx + st * sp * rx;
        let py = cy + cp * ry;
        let pz = cz + ct * sp * rz;
        if (deformFn) {
          const out = deformFn(px, py, pz, st, cp, ct, sp);
          px = out[0]; py = out[1]; pz = out[2];
        }
        const nx = st * sp / (rx || 1);
        const ny = cp / (ry || 1);
        const nz = ct * sp / (rz || 1);
        this.vert(px, py, pz, nx, ny, nz, uf, vf, matId, boneIdx);
      }
    }
    const row = segU + 1;
    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const a = base + iv * row + iu;
        const b = a + 1;
        const c = base + (iv + 1) * row + iu;
        const d = c + 1;
        this.tri(a, c, b);
        this.tri(b, c, d);
      }
    }
  }

  addTube(pts, radiiX, radiiY, segs, matId, boneIdx, capEnds = true) {
    const n = pts.length;
    const base = this.v.length / SOLID_STRIDE;
    for (let k = 0; k < n; k++) {
      const p = pts[k];
      const pPrev = pts[Math.max(0, k - 1)];
      const pNext = pts[Math.min(n - 1, k + 1)];
      const tang = v3Norm(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]);
      let up = Math.abs(tang[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
      let side = v3Cross(tang, up);
      side = v3Norm(side[0], side[1], side[2]);
      up = v3Cross(side, tang);
      const rx = radiiX[k];
      const ry = radiiY[k];
      const uf = k / Math.max(1, n - 1);
      for (let s = 0; s <= segs; s++) {
        const ang = (s / segs) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const nx = side[0] * ca + up[0] * sa;
        const ny = side[1] * ca + up[1] * sa;
        const nz = side[2] * ca + up[2] * sa;
        this.vert(
          p[0] + side[0] * ca * rx + up[0] * sa * ry,
          p[1] + side[1] * ca * rx + up[1] * sa * ry,
          p[2] + side[2] * ca * rx + up[2] * sa * ry,
          nx, ny, nz, uf, s / segs, matId, boneIdx,
        );
      }
    }
    const row = segs + 1;
    for (let k = 0; k < n - 1; k++) {
      for (let s = 0; s < segs; s++) {
        const a = base + k * row + s;
        const b = a + 1;
        const c = base + (k + 1) * row + s;
        const d = c + 1;
        this.tri(a, b, c);
        this.tri(b, d, c);
      }
    }
    if (capEnds) {
      const c0 = this.vert(pts[0][0], pts[0][1], pts[0][2], -1, 0, 0, 0, 0.5, matId, boneIdx);
      for (let s = 0; s < segs; s++) this.tri(c0, base + s + 1, base + s);
      const last = base + (n - 1) * row;
      const c1 = this.vert(pts[n - 1][0], pts[n - 1][1], pts[n - 1][2], 1, 0, 0, 1, 0.5, matId, boneIdx);
      for (let s = 0; s < segs; s++) this.tri(c1, last + s, last + s + 1);
    }
  }

  addBox(cx, cy, cz, hx, hy, hz, matId, boneIdx) {
    const faces = [
      [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
      [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
      [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
      [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
      [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
    ];
    for (const [n, u, v] of faces) {
      const base = this.v.length / SOLID_STRIDE;
      const ext = (ax) => ax[0] * hx + ax[1] * hy + ax[2] * hz;
      const en = Math.abs(ext(n));
      const eu = Math.abs(ext(u));
      const ev = Math.abs(ext(v));
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      for (const [su, sv] of corners) {
        this.vert(
          cx + n[0] * en + u[0] * su * eu + v[0] * sv * ev,
          cy + n[1] * en + u[1] * su * eu + v[1] * sv * ev,
          cz + n[2] * en + u[2] * su * eu + v[2] * sv * ev,
          n[0], n[1], n[2], su * 0.5 + 0.5, sv * 0.5 + 0.5, matId, boneIdx,
        );
      }
      this.tri(base, base + 1, base + 2);
      this.tri(base, base + 2, base + 3);
    }
  }

  build() {
    return {
      verts: new Float32Array(this.v),
      indices: new Uint32Array(this.i),
    };
  }
}

function buildToothArch(mb, isUpper, boneIdx) {
  // Full 16-tooth adult arch (32 total: incisors, canines, premolars, molars)
  const numTeeth = 16;
  const rx = isUpper ? 0.0265 : 0.0245;
  const rz = isUpper ? 0.0375 : 0.0355;
  const yBase = isUpper ? -0.056 : (-0.064 - (-0.016)); // relative to bone rest pivot
  const zBack = isUpper ? 0.043 : 0.042;
  const h = isUpper ? 0.0094 : 0.0086;

  for (let i = 0; i < numTeeth; i++) {
    const t = (i / (numTeeth - 1)) * 2 - 1; // -1..1
    const absT = Math.abs(t);
    const ang = t * 1.48;
    const cx = Math.sin(ang) * rx;
    const cz = zBack + Math.cos(ang) * rz;
    // Distinct tooth anatomy sizing: central incisor / canine / premolar / molar
    let sx = 0.0034, sz = 0.0022, hh = h * 0.56;
    if (absT < 0.14) { sx = 0.0037; sz = 0.0022; hh = h * 0.60; }      // central incisor
    else if (absT < 0.28) { sx = 0.0030; sz = 0.0022; hh = h * 0.55; } // lateral incisor
    else if (absT < 0.42) { sx = 0.0032; sz = 0.0028; hh = h * 0.64; } // canine
    else if (absT < 0.68) { sx = 0.0035; sz = 0.0034; hh = h * 0.52; } // premolars
    else { sx = 0.0042; sz = 0.0041; hh = h * 0.48; }                  // molars
    mb.addEllipsoid(cx, yBase, cz, sx, hh, sz, 7, 5, 2, boneIdx);
  }
}

export async function loadHeadScanGlb(url = '/head_scan.glb') {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  const magic = dv.getUint32(0, true);
  if (magic !== 0x46546C67) throw new Error('Invalid GLB header');

  let off = 12;
  let gltf = null;
  let bin = null;
  while (off + 8 <= buf.byteLength) {
    const chunkLen = dv.getUint32(off, true);
    const chunkType = dv.getUint32(off + 4, true);
    off += 8;
    if (chunkType === 0x4E4F534A) {
      const txt = new TextDecoder().decode(new Uint8Array(buf, off, chunkLen));
      gltf = JSON.parse(txt);
    } else if (chunkType === 0x004E4942) {
      bin = new Uint8Array(buf, off, chunkLen);
    }
    off += chunkLen;
  }
  if (!gltf || !bin) throw new Error('Incomplete GLB chunks');

  const prim = gltf.meshes[0].primitives[0];
  const posAcc = gltf.accessors[prim.attributes.POSITION];
  const posBv = gltf.bufferViews[posAcc.bufferView];
  const posOff = (posBv.byteOffset || 0) + (posAcc.byteOffset || 0);
  const posStride = posBv.byteStride || 12;
  const vertCount = posAcc.count;
  const positions = new Float32Array(vertCount * 3);
  const binDv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);

  // Align LeePerrySmith scan to Blood ECS head-centered meter frame:
  // Crown ~+0.102m, eyes ~y=+0.004 z=+0.068, nose ~z=+0.112, mouth ~y=-0.062, chin ~y=-0.108
  const scale = 0.046;
  const yOff = -0.0806;
  const zOff = -0.007;
  for (let i = 0; i < vertCount; i++) {
    const r = posOff + i * posStride;
    positions[i * 3] = binDv.getFloat32(r, true) * scale;
    positions[i * 3 + 1] = binDv.getFloat32(r + 4, true) * scale + yOff;
    positions[i * 3 + 2] = binDv.getFloat32(r + 8, true) * scale + zOff;
  }

  const idxAcc = gltf.accessors[prim.indices];
  const idxBv = gltf.bufferViews[idxAcc.bufferView];
  const idxOff = (idxBv.byteOffset || 0) + (idxAcc.byteOffset || 0);
  const indices = new Uint32Array(idxAcc.count);
  for (let i = 0; i < idxAcc.count; i++) {
    if (idxAcc.componentType === 5125) indices[i] = binDv.getUint32(idxOff + i * 4, true);
    else if (idxAcc.componentType === 5123) indices[i] = binDv.getUint16(idxOff + i * 2, true);
    else indices[i] = binDv.getUint8(idxOff + i);
  }

  return { positions, indices, vertCount, triCount: Math.floor(indices.length / 3) };
}

export function buildStaticAnatomy() {
  // Bone indices: 0=C3-C7, 1=C2, 2=C1, 3=Cranium, 4=Mandible, 5=Hyoid, 6=EyeL, 7=EyeR
  const skel = new MeshBuilder();

  // ── Cranium (bone 3, local rest = (0,0,0)) ──
  skel.addEllipsoid(0, 0.025, -0.008, 0.0725, 0.082, 0.092, 28, 20, 0, 3, (px, py, pz, st, cp, ct) => {
    // Flatten temples slightly & sculpt occipital roundness + brow ridge + orbital hollows
    const ax = Math.abs(px);
    const orbit = Math.exp(-0.5 * (((ax - 0.031) / 0.017) ** 2 + ((py - 0.004) / 0.014) ** 2)) * Math.max(0, ct);
    const brow = Math.exp(-0.5 * ((py - 0.023) / 0.007) ** 2) * (1 - Math.min(1, ax / 0.062)) * Math.max(0, ct);
    const temple = Math.exp(-0.5 * (((ax - 0.064) / 0.012) ** 2 + ((py - 0.026) / 0.022) ** 2));
    return [
      px - Math.sign(px) * temple * 0.004,
      py,
      pz - orbit * 0.020 + brow * 0.006,
    ];
  });
  // Maxilla & upper face block + dark piriform nasal aperture
  skel.addEllipsoid(0, -0.034, 0.056, 0.038, 0.024, 0.026, 16, 12, 0, 3);
  skel.addEllipsoid(0, -0.028, 0.080, 0.010, 0.014, 0.009, 10, 8, 5, 3);
  // Dark oral cavity interior backplate (visible when mouth opens!)
  skel.addEllipsoid(0, -0.058, 0.048, 0.028, 0.022, 0.022, 12, 10, 5, 3);
  // Left & Right orbital socket dark cavities + sculpted supra/infraorbital rims
  for (const s of [1, -1]) {
    skel.addEllipsoid(s * 0.032, 0.004, 0.056, 0.0175, 0.0155, 0.016, 14, 10, 5, 3);
    // Supraorbital & infraorbital bony rim rings
    const rim = [];
    const rimR = [];
    for (let k = 0; k <= 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      rim.push([s * 0.032 + Math.cos(a) * 0.019, 0.004 + Math.sin(a) * 0.0165, 0.068 - Math.abs(Math.cos(a)) * 0.006]);
      rimR.push(0.0034);
    }
    skel.addTube(rim, rimR, rimR, 6, 0, 3, false);
    // Zygomatic bone, malar buttress & arch
    skel.addEllipsoid(s * 0.046, -0.018, 0.056, 0.016, 0.017, 0.015, 12, 10, 0, 3);
    skel.addTube(
      [[s * 0.052, -0.016, 0.052], [s * 0.064, -0.014, 0.030], [s * 0.060, -0.013, 0.002]],
      [0.0055, 0.0052, 0.0055],
      [0.0085, 0.0072, 0.0080],
      8, 0, 3,
    );
    // Mastoid process behind ear
    skel.addEllipsoid(s * 0.054, -0.034, -0.026, 0.010, 0.014, 0.011, 10, 8, 0, 3);
    // Subtle nasal wing cartilage (matId 1)
    skel.addEllipsoid(s * 0.012, -0.030, 0.095, 0.007, 0.0075, 0.011, 10, 8, 1, 3);
  }
  // Nasal bone bridge + septal cartilage
  skel.addTube([[0, 0.012, 0.082], [0, -0.008, 0.096], [0, -0.026, 0.106]], [0.008, 0.007, 0.0055], [0.006, 0.006, 0.005], 8, 0, 3);
  skel.addEllipsoid(0, -0.023, 0.094, 0.0022, 0.014, 0.013, 8, 8, 1, 3);
  // Subtle auricle (ear cartilage) shells on cranium (matId 1, soft cyan-ivory)
  for (const s of [1, -1]) {
    skel.addEllipsoid(s * 0.075, -0.009, -0.012, 0.0065, 0.029, 0.016, 10, 10, 1, 3);
  }

  // ── Mandible (bone 4, relative to rest pivot (0, -0.016, 0)) ──
  const jawPts = [];
  const jawRx = [];
  const jawRy = [];
  for (let k = 0; k <= 12; k++) {
    const t = (k / 12) * 2 - 1; // -1 (R gonion) -> 0 (chin) -> +1 (L gonion)
    const ang = t * 1.48;
    const x = Math.sin(ang) * 0.049;
    const z = 0.014 + Math.cos(ang) * 0.064;
    const y = -0.064 - 0.015 * Math.cos(t * 1.2);
    jawPts.push([x, y, z]);
    const thick = 0.0085 + 0.0038 * (1 - Math.abs(t));
    jawRx.push(thick);
    jawRy.push(0.0135 + 0.004 * (1 - Math.abs(t)));
  }
  skel.addTube(jawPts, jawRx, jawRy, 10, 0, 4);
  for (const s of [1, -1]) {
    // Ascending ramus -> condyle head
    skel.addTube(
      [[s * 0.049, -0.064, 0.012], [s * 0.050, -0.032, 0.006], [s * 0.052, 0.000, 0.000]],
      [0.007, 0.006, 0.0055],
      [0.016, 0.013, 0.0055],
      8, 0, 4,
    );
    // TMJ condylar head (ellipsoid 20x10x10 mm)
    skel.addEllipsoid(s * 0.052, 0.000, 0.000, 0.010, 0.0052, 0.0052, 10, 8, 0, 4);
    // Coronoid process (temporalis insertion)
    skel.addTube(
      [[s * 0.046, -0.024, 0.024], [s * 0.044, 0.002, 0.032]],
      [0.0045, 0.0035],
      [0.010, 0.0055],
      8, 0, 4,
    );
  }

  // ── Hyoid bone (bone 5, local rest = (0,0,0)) ──
  const hyPts = [];
  const hyR = [];
  for (let k = 0; k <= 8; k++) {
    const t = (k / 8) * 2 - 1;
    const ang = t * 1.45;
    hyPts.push([Math.sin(ang) * 0.022, 0.002 * Math.abs(t), Math.cos(ang) * 0.016 - 0.008]);
    hyR.push(0.0042);
  }
  skel.addTube(hyPts, hyR, hyR, 8, 0, 5);

  // ── C1 Atlas (bone 2) ──
  const c1Pts = [];
  const c1R = [];
  for (let k = 0; k <= 12; k++) {
    const ang = (k / 12) * Math.PI * 2;
    c1Pts.push([Math.sin(ang) * 0.024, 0, Math.cos(ang) * 0.020]);
    c1R.push(0.0055);
  }
  skel.addTube(c1Pts, c1R, c1R, 8, 0, 2, false);
  skel.addBox(-0.030, 0, 0, 0.009, 0.004, 0.005, 0, 2);
  skel.addBox(0.030, 0, 0, 0.009, 0.004, 0.005, 0, 2);

  // ── C2 Axis (bone 1) ──
  skel.addEllipsoid(0, 0, 0, 0.017, 0.009, 0.014, 12, 8, 0, 1);
  skel.addTube([[0, 0.006, 0.009], [0, 0.024, 0.009]], [0.005, 0.0042], [0.005, 0.0042], 8, 0, 1);
  skel.addBox(0, -0.006, -0.022, 0.006, 0.005, 0.015, 0, 1);

  // ── C3-C7 Cervical Base (bone 0, rest=(0, -0.156, -0.023)) ──
  for (let v = 0; v < 5; v++) {
    const y = (4 - v) * 0.018;
    const z = 0.006 - Math.abs(v - 2) * 0.002;
    skel.addEllipsoid(0, y, z, 0.021, 0.0068, 0.015, 12, 6, 0, 0);
    // Spinous process
    skel.addBox(0, y - 0.003, z - 0.024, 0.0045, 0.004, 0.014, 0, 0);
    // Intervertebral cartilage disc
    if (v < 4) {
      skel.addEllipsoid(0, y - 0.009, z, 0.019, 0.0032, 0.014, 10, 4, 1, 0);
    }
  }
  // Subtle thyroid cartilage shield below hyoid
  skel.addEllipsoid(0, 0.032, 0.055, 0.015, 0.014, 0.010, 12, 8, 1, 0);

  // ── Separate Eyes & Teeth mesh (always toggleable independently!) ──
  const eyesTeeth = new MeshBuilder();
  buildToothArch(eyesTeeth, true, 3);
  buildToothArch(eyesTeeth, false, 4);
  // Left & Right Eyeballs (bones 6 & 7, cornea faces +Z so UV encodes iris/pupil!)
  for (const [b, s] of [[6, 1], [7, -1]]) {
    eyesTeeth.addEllipsoid(0, 0, 0, 0.0120, 0.0120, 0.0120, 20, 16, 3, b);
  }

  // ── Joint pivot & TMJ eminence rail markers (built in joint/bone-local space) ──
  const jointGeo = new MeshBuilder();
  // Bone 3 local: TMJ eminence guide rails
  for (const s of [1, -1]) {
    const rail = [];
    const r = [];
    for (let k = 0; k <= 8; k++) {
      const dz = -0.002 + (k / 8) * 0.014;
      const ey = dz <= 0 ? 0 : -0.35 * dz - 0.002 * Math.sin(Math.PI * dz / 0.016);
      rail.push([s * 0.052, -0.016 + ey, dz]);
      r.push(0.0018);
    }
    jointGeo.addTube(rail, r, r, 6, 7, 3);
  }

  return {
    skeleton: skel.build(),
    eyesTeeth: eyesTeeth.build(),
    tmjRails: jointGeo.build(),
  };
}

// ── Dynamic 3D Striated Muscle Ribbon / Spindle / Fan Builder ───────────────
// Rebuilds smooth curved 3D meshes from Blood's packed `muscles` plane.
export function buildDynamicMuscles(muscles, showSup, showDeep, hoveredMuscle, selectedMuscle) {
  const count = Math.floor(muscles.length / MUSCLE_STRIDE);
  const segsU = 8;
  const segsV = 6;
  const v = [];
  const idx = [];

  for (let i = 0; i < count; i++) {
    const o = i * MUSCLE_STRIDE;
    const layer = muscles[o + 16];
    if (layer < 0.5 && !showSup) continue;
    if (layer >= 0.5 && !showDeep) continue;

    const p0 = [muscles[o], muscles[o + 1], muscles[o + 2]];
    const pm = [muscles[o + 3], muscles[o + 4], muscles[o + 5]];
    const p1 = [muscles[o + 6], muscles[o + 7], muscles[o + 8]];
    const width = Math.max(0.003, muscles[o + 9]);
    const thick = Math.max(0.0018, muscles[o + 10]);
    const act = muscles[o + 11];
    const mtype = muscles[o + 17];
    const isSel = (i === selectedMuscle || i === hoveredMuscle) ? 1.0 : 0.0;
    const metaPack = layer + isSel * 4.0;

    // Special elliptical ring for Orbicularis oculi sphincters (indices 11..14)
    if (mtype === 3 && (i >= 11 && i <= 14)) {
      const side = muscles[o + 18] === 1 ? -1 : 1;
      const isOrb = (i === 11 || i === 12);
      const cx = side * 0.032;
      const cy = 0.004;
      const cz = 0.0755;
      // Follow cranium transform via midpoint offset approx
      const rx = isOrb ? 0.0205 : 0.0155;
      const ry = isOrb ? 0.0155 : 0.0102;
      const rShiftX = pm[0] - (side * 0.034);
      const rShiftY = pm[1] - 0.004;
      const rShiftZ = pm[2] - cz;
      const ringU = 18;
      const ringV = 5;
      const base = v.length / MUSCLE_VERT_STRIDE;
      for (let iu = 0; iu <= ringU; iu++) {
        const ang = (iu / ringU) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const px = cx + rShiftX * 0.15 + ca * rx;
        const py = cy + rShiftY * 0.15 + sa * ry;
        const pz = cz + rShiftZ * 0.05 - Math.abs(ca) * 0.004;
        const radX = ca;
        const radY = sa;
        const radZ = 0.18;
        const [ox, oy, oz] = v3Norm(radX, radY, radZ);
        for (let iv = 0; iv <= ringV; iv++) {
          const beta = (iv / ringV) * Math.PI * 2;
          const cb = Math.cos(beta);
          const sb = Math.sin(beta);
          const wR = width * (0.48 + act * 0.10);
          const tR = thick * 0.65;
          const nx = ox * cb;
          const ny = oy * cb;
          const nz = oz * cb + sb;
          const nn = v3Norm(nx, ny, nz);
          v.push(
            px + ox * cb * wR,
            py + oy * cb * wR,
            pz + oz * cb * wR + sb * tR,
            nn[0], nn[1], nn[2],
            iu / ringU, iv / ringV, act, metaPack,
          );
        }
      }
      const row = ringV + 1;
      for (let iu = 0; iu < ringU; iu++) {
        for (let iv = 0; iv < ringV; iv++) {
          const a = base + iu * row + iv;
          const b = a + 1;
          const c = base + (iu + 1) * row + iv;
          const d = c + 1;
          idx.push(a, b, c, b, d, c);
        }
      }
      continue;
    }

    // Quadratic Bezier curve along fiber axis p0 -> pm -> p1
    const base = v.length / MUSCLE_VERT_STRIDE;
    for (let iu = 0; iu <= segsU; iu++) {
      const t = iu / segsU;
      const omt = 1 - t;
      const px = omt * omt * p0[0] + 2 * omt * t * pm[0] + t * t * p1[0];
      const py = omt * omt * p0[1] + 2 * omt * t * pm[1] + t * t * p1[1];
      const pz = omt * omt * p0[2] + 2 * omt * t * pm[2] + t * t * p1[2];

      const tx = 2 * omt * (pm[0] - p0[0]) + 2 * t * (p1[0] - pm[0]);
      const ty = 2 * omt * (pm[1] - p0[1]) + 2 * t * (p1[1] - pm[1]);
      const tz = 2 * omt * (pm[2] - p0[2]) + 2 * t * (p1[2] - pm[2]);
      const tang = v3Norm(tx, ty, tz);

      // Outward normal away from origin approx
      let out = v3Norm(px, py * 0.6, pz);
      let side = v3Cross(tang, out);
      if (Math.hypot(side[0], side[1], side[2]) < 1e-4) side = [1, 0, 0];
      else side = v3Norm(side[0], side[1], side[2]);
      out = v3Cross(side, tang);
      out = v3Norm(out[0], out[1], out[2]);

      // Spindle / fan taper profile
      let profileW = 0.25 + 0.75 * Math.sin(t * Math.PI);
      if (mtype === 2) {
        // Fan widens toward origin (t=0)
        profileW = (1.15 - 0.75 * t) * (0.45 + 0.55 * Math.sin(Math.min(1, t * 2.2) * Math.PI * 0.5));
      } else if (mtype === 1) {
        // Sheet stays broader
        profileW = 0.65 + 0.35 * Math.sin(t * Math.PI);
      }
      const bulge = 1.0 + act * 0.28 * Math.sin(t * Math.PI);
      const hw = width * 0.5 * profileW * (mtype === 1 ? 1.0 : bulge);
      const ht = thick * 0.55 * (0.35 + 0.65 * Math.sin(t * Math.PI)) * bulge;

      for (let iv = 0; iv <= segsV; iv++) {
        const ang = (iv / segsV) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const nx = side[0] * ca + out[0] * sa;
        const ny = side[1] * ca + out[1] * sa;
        const nz = side[2] * ca + out[2] * sa;
        const nn = v3Norm(nx, ny, nz);
        v.push(
          px + side[0] * ca * hw + out[0] * sa * ht,
          py + side[1] * ca * hw + out[1] * sa * ht,
          pz + side[2] * ca * hw + out[2] * sa * ht,
          nn[0], nn[1], nn[2],
          t, iv / segsV, act, metaPack,
        );
      }
    }
    const row = segsV + 1;
    for (let iu = 0; iu < segsU; iu++) {
      for (let iv = 0; iv < segsV; iv++) {
        const a = base + iu * row + iv;
        const b = a + 1;
        const c = base + (iu + 1) * row + iv;
        const d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
  }

  return { verts: new Float32Array(v), indices: new Uint32Array(idx) };
}

// ── Dynamic Joint Pivot Spheres, Force Vector Arrows & Anchor Markers ────────
export function buildOverlays(joints, muscles, anchors, showJoints, showLandmarks) {
  const mb = new MeshBuilder();
  if (showJoints) {
    const jc = Math.floor(joints.length / JOINT_STRIDE);
    for (let i = 0; i < jc; i++) {
      const o = i * JOINT_STRIDE;
      const px = joints[o], py = joints[o + 1], pz = joints[o + 2];
      const kind = joints[o + 10];
      const r = kind === 3 ? 0.0055 : (kind <= 2 ? 0.0058 : 0.0032);
      mb.addEllipsoid(px, py, pz, r, r, r, 8, 6, 6, 0);
    }
    // Active muscle force vectors (scaled log(1+F))
    const mc = Math.floor(muscles.length / MUSCLE_STRIDE);
    for (let i = 0; i < mc; i++) {
      const o = i * MUSCLE_STRIDE;
      const fn = muscles[o + 12];
      if (fn < 0.8) continue;
      const p0 = [muscles[o], muscles[o + 1], muscles[o + 2]];
      const p1 = [muscles[o + 6], muscles[o + 7], muscles[o + 8]];
      const d = v3Norm(p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]);
      const len = Math.min(0.055, 0.008 + Math.log(1 + fn) * 0.0068);
      const tip = [p1[0] + d[0] * len, p1[1] + d[1] * len, p1[2] + d[2] * len];
      mb.addTube([p1, tip], [0.0014, 0.0005], [0.0014, 0.0005], 5, 8, 0);
    }
  }
  if (showLandmarks) {
    const ac = Math.floor(anchors.length / 12);
    for (let i = 0; i < ac; i++) {
      const o = i * 12;
      const px = anchors[o], py = anchors[o + 1], pz = anchors[o + 2];
      const kind = anchors[o + 10];
      // Modiolus hubs = bright magenta (matId 9), Ligaments = gold (10), others = soft white (11)
      const mat = kind === 0 ? 9 : (kind === 6 ? 10 : 11);
      const r = kind === 0 ? 0.0048 : (kind === 6 ? 0.0032 : 0.0026);
      mb.addEllipsoid(px, py, pz, r, r, r, 8, 6, mat, 0);
    }
  }
  return mb.build();
}

export function buildBoneMatrix(bones, boneIdx) {
  const o = boneIdx * BONE_STRIDE;
  const px = bones[o], py = bones[o + 1], pz = bones[o + 2];
  const x = bones[o + 3], y = bones[o + 4], z = bones[o + 5], w = bones[o + 6];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return new Float32Array([
    1 - (yy + zz), xy + wz, xz - wy, 0,
    xy - wz, 1 - (xx + zz), yz + wx, 0,
    xz + wy, yz - wx, 1 - (xx + yy), 0,
    px, py, pz, 1,
  ]);
}
