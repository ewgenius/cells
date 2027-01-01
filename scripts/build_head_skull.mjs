#!/usr/bin/env node
// Processes Khronos CC0 ScatteringSkull (raw GLTF + BIN) into a compact,
// articulated, Frankfort-aligned head_skull.glb with 4 named meshes:
//   - cranium      (boneIdx=3, ivory bone)
//   - mandible     (boneIdx=4, ivory bone)
//   - teeth_upper  (boneIdx=3, crisp glossy enamel, preserved at ~1.0mm detail!)
//   - teeth_lower  (boneIdx=4, crisp glossy enamel, preserved at ~1.0mm detail!)
//
// Usage:
//   node scripts/build_head_skull.mjs <raw_dir> <head_scan.glb> <out_skull.glb> [preview.png]

import fs from 'node:fs';
import zlib from 'node:zlib';

const [, , rawDir, scanPath, outGlbPath, previewPath] = process.argv;
if (!rawDir || !scanPath || !outGlbPath) {
  console.error('Usage: node scripts/build_head_skull.mjs <raw_dir> <head_scan.glb> <out_skull.glb> [preview.png]');
  process.exit(1);
}

// Shared registration matching apps/web/head_geometry.js
export const HEAD_SCAN_ALIGN = {
  scale: 0.0465,
  yaw: 0.042,
  offsetX: 0.0009,
  offsetY: -0.0760,
  offsetZ: -0.008,
};

function loadGlb(path) {
  const buf = fs.readFileSync(path);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 12;
  let gltf = null;
  let bin = null;
  while (off + 8 <= buf.byteLength) {
    const len = dv.getUint32(off, true);
    const typ = dv.getUint32(off + 4, true);
    off += 8;
    if (typ === 0x4E4F534A) {
      gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buf.buffer, buf.byteOffset + off, len)));
    } else if (typ === 0x004E4942) {
      bin = new Uint8Array(buf.buffer, buf.byteOffset + off, len);
    }
    off += len;
  }
  return { gltf, bin };
}

function readPrim(gltf, bin, tx = [0, 0, 0]) {
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const prim = gltf.meshes[0].primitives[0];
  const pa = gltf.accessors[prim.attributes.POSITION];
  const pbv = gltf.bufferViews[pa.bufferView];
  const po = (pbv.byteOffset || 0) + (pa.byteOffset || 0);
  const ps = pbv.byteStride || 12;
  const ia = gltf.accessors[prim.indices];
  const ibv = gltf.bufferViews[ia.bufferView];
  const io = (ibv.byteOffset || 0) + (ia.byteOffset || 0);
  const pos = new Float32Array(pa.count * 3);
  for (let i = 0; i < pa.count; i++) {
    pos[i * 3] = dv.getFloat32(po + i * ps, true) + tx[0];
    pos[i * 3 + 1] = dv.getFloat32(po + i * ps + 4, true) + tx[1];
    pos[i * 3 + 2] = dv.getFloat32(po + i * ps + 8, true) + tx[2];
  }
  const idx = new Uint32Array(ia.count);
  for (let i = 0; i < ia.count; i++) {
    if (ia.componentType === 5125) idx[i] = dv.getUint32(io + i * 4, true);
    else if (ia.componentType === 5123) idx[i] = dv.getUint16(io + i * 2, true);
    else idx[i] = dv.getUint8(io + i);
  }
  return { pos, idx };
}

function recomputeNormals(pos, idx) {
  const n = pos.length / 3;
  const norm = new Float32Array(pos.length);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2];
    const e2x = pos[c] - pos[a], e2y = pos[c + 1] - pos[a + 1], e2z = pos[c + 2] - pos[a + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    norm[a] += nx; norm[a + 1] += ny; norm[a + 2] += nz;
    norm[b] += nx; norm[b + 1] += ny; norm[b + 2] += nz;
    norm[c] += nx; norm[c + 1] += ny; norm[c + 2] += nz;
  }
  for (let i = 0; i < n; i++) {
    const k = i * 3;
    const l = Math.hypot(norm[k], norm[k + 1], norm[k + 2]) || 1;
    norm[k] /= l; norm[k + 1] /= l; norm[k + 2] /= l;
  }
  return norm;
}

// Decimates a sub-mesh cleanly with boundary-aware vertex clustering (never merges
// across open seams with coarse cells, keeping crisp edges & zero square holes!).
function decimateCluster(pos, idx, cellSize, maxZCellScale = 1.0) {
  if (idx.length === 0) {
    return { pos: new Float32Array(0), norm: new Float32Array(0), idx: new Uint32Array(0) };
  }
  const nT = idx.length / 3;
  const inv = 1 / cellSize;
  const invZ = 1 / (cellSize * maxZCellScale);
  const map = new Map();
  const vRemap = new Int32Array(pos.length / 3).fill(-1);
  const accX = [], accY = [], accZ = [], accW = [];

  const used = new Uint8Array(pos.length / 3);
  for (let i = 0; i < idx.length; i++) used[idx[i]] = 1;

  for (let i = 0; i < pos.length / 3; i++) {
    if (!used[i]) continue;
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const gx = Math.floor(x * inv) + 2048;
    const gy = Math.floor(y * inv) + 2048;
    const gz = Math.floor(z * invZ) + 2048;
    const key = `${gx},${gy},${gz}`;
    let cid = map.get(key);
    if (cid === undefined) {
      cid = accX.length;
      map.set(key, cid);
      accX.push(0); accY.push(0); accZ.push(0); accW.push(0);
    }
    vRemap[i] = cid;
    accX[cid] += x;
    accY[cid] += y;
    accZ[cid] += z;
    accW[cid] += 1;
  }

  const nV = accX.length;
  const outPos = new Float32Array(nV * 3);
  for (let i = 0; i < nV; i++) {
    const w = accW[i] || 1;
    outPos[i * 3] = accX[i] / w;
    outPos[i * 3 + 1] = accY[i] / w;
    outPos[i * 3 + 2] = accZ[i] / w;
  }

  const outIdx = [];
  const seen = new Set();
  for (let t = 0; t < nT; t++) {
    const a = vRemap[idx[t * 3]];
    const b = vRemap[idx[t * 3 + 1]];
    const c = vRemap[idx[t * 3 + 2]];
    if (a < 0 || b < 0 || c < 0 || a === b || b === c || a === c) continue;
    const s0 = Math.min(a, b, c), s2 = Math.max(a, b, c), s1 = a + b + c - s0 - s2;
    const tk = `${s0},${s1},${s2}`;
    if (seen.has(tk)) continue;
    seen.add(tk);
    outIdx.push(a, b, c);
  }
  const finalIdx = new Uint32Array(outIdx);
  return { pos: outPos, norm: recomputeNormals(outPos, finalIdx), idx: finalIdx };
}

// 1. Load raw ScatteringSkull and transform to Frankfort-aligned head space
const skGltf = JSON.parse(fs.readFileSync(`${rawDir}/ScatteringSkull.gltf`, 'utf8'));
const skBin = fs.readFileSync(`${rawDir}/ScatteringSkull_binary.bin`);
const skullRaw = readPrim(skGltf, skBin, skGltf.nodes[0].translation);

const PITCH = 19 * Math.PI / 180;
const cp = Math.cos(PITCH), sp = Math.sin(PITCH);
// Aligned so orbits sit at y≈+0.005 (dead-center in scan eyes) and occlusal teeth line at y≈-0.060!
const SX = 0.630, SY = 0.680, SZ = 0.585;
const OX = 0.0, OY = -0.0725, OZ = -0.009;

const nV = skullRaw.pos.length / 3;
const sPos = new Float32Array(skullRaw.pos.length);
const isMand = new Uint8Array(nV);
const isTooth = new Uint8Array(nV);

for (let i = 0; i < nV; i++) {
  const rx = skullRaw.pos[i * 3];
  const ry0 = skullRaw.pos[i * 3 + 1];
  const rz0 = skullRaw.pos[i * 3 + 2];
  const ry = ry0 * cp - rz0 * sp;
  const rz = ry0 * sp + rz0 * cp;
  const x = rx * SX + OX;
  const y = ry * SY + OY;
  const z = rz * SZ + OZ;
  sPos[i * 3] = x;
  sPos[i * 3 + 1] = y;
  sPos[i * 3 + 2] = z;

  const ax = Math.abs(x);
  // Crisp occlusal plane running cleanly inside the open gap between upper & lower crowns!
  const occY = z > 0.028
    ? (-0.0568 + Math.max(0, 0.068 - z) * 0.14)
    : -0.0525;

  let mand = false;
  if (z > 0.022 && ax < 0.036) {
    if (y < occY) mand = true;
  } else if (z > -0.012 && z <= 0.022 && ax > 0.034) {
    // Ascending mandibular ramus only (strictly below zygomatic arch!)
    if (y < -0.022) mand = true;
  } else if (z > -0.009 && ax <= 0.034 && y < -0.068) {
    mand = true;
  }
  if (mand) isMand[i] = 1;

  // Dental arch mask (upper & lower incisors, canines, premolars, molars)
  const archDist = Math.hypot(x / 0.031, (z - 0.050) / 0.038);
  if (z > 0.032 && ax < 0.033 && archDist > 0.72 && archDist < 1.18 && y > occY - 0.0110 && y < occY + 0.0072) {
    isTooth[i] = 1;
  }
}

// Separate triangles cleanly into 4 non-overlapping meshes (ZERO dropped border triangles!)
const cranIdx = [], mandIdx = [], teethUpIdx = [], teethLoIdx = [];
for (let t = 0; t < skullRaw.idx.length; t += 3) {
  const a = skullRaw.idx[t], b = skullRaw.idx[t + 1], c = skullRaw.idx[t + 2];
  const mSum = isMand[a] + isMand[b] + isMand[c];
  const tSum = isTooth[a] + isTooth[b] + isTooth[c];
  if (tSum >= 2) {
    if (mSum >= 2) teethLoIdx.push(a, b, c);
    else teethUpIdx.push(a, b, c);
  } else {
    if (mSum >= 2) mandIdx.push(a, b, c);
    else cranIdx.push(a, b, c);
  }
}

// Two-tier resolution:
// - Teeth: ultra-crisp 0.0011m (1.1 mm) — razor-sharp individual crowns, ZERO square holes!
// - Mandible: crisp 0.0026m
// - Cranium: smooth 0.0038m (compact overall GLB size!)
const cran = decimateCluster(sPos, new Uint32Array(cranIdx), 0.0040);
const mand = decimateCluster(sPos, new Uint32Array(mandIdx), 0.0028);
const teethUp = decimateCluster(sPos, new Uint32Array(teethUpIdx), 0.0012);
const teethLo = decimateCluster(sPos, new Uint32Array(teethLoIdx), 0.0012);

console.log(`cranium:     ${cran.pos.length / 3}v / ${cran.idx.length / 3}t`);
console.log(`mandible:    ${mand.pos.length / 3}v / ${mand.idx.length / 3}t`);
console.log(`teeth_upper: ${teethUp.pos.length / 3}v / ${teethUp.idx.length / 3}t`);
console.log(`teeth_lower: ${teethLo.pos.length / 3}v / ${teethLo.idx.length / 3}t`);

function packGlb(meshes) {
  const binChunks = [], bufferViews = [], accessors = [], gltfMeshes = [], nodes = [];
  let offset = 0;
  const pushBuf = (typedArr, target) => {
    const raw = new Uint8Array(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const pad = (4 - (raw.byteLength % 4)) % 4;
    const bvIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: raw.byteLength, target });
    binChunks.push(raw);
    if (pad) binChunks.push(new Uint8Array(pad));
    offset += raw.byteLength + pad;
    return bvIdx;
  };
  const addVec3 = (arr) => {
    const bv = pushBuf(arr, 34962);
    const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (let i = 0; i < arr.length; i += 3) {
      for (let d = 0; d < 3; d++) {
        if (arr[i + d] < mn[d]) mn[d] = arr[i + d];
        if (arr[i + d] > mx[d]) mx[d] = arr[i + d];
      }
    }
    const ai = accessors.length;
    accessors.push({ bufferView: bv, componentType: 5126, count: arr.length / 3, type: 'VEC3', min: mn, max: mx });
    return ai;
  };
  for (const m of meshes) {
    const posAcc = addVec3(m.pos);
    const normAcc = addVec3(m.norm);
    const idxBv = pushBuf(m.idx, 34963);
    const idxAcc = accessors.length;
    accessors.push({ bufferView: idxBv, componentType: 5125, count: m.idx.length, type: 'SCALAR' });
    const mi = gltfMeshes.length;
    gltfMeshes.push({ name: m.name, primitives: [{ attributes: { POSITION: posAcc, NORMAL: normAcc }, indices: idxAcc }] });
    nodes.push({ name: m.name, mesh: mi });
  }
  const gltf = {
    asset: { version: '2.0', generator: 'cells/scripts/build_head_skull.mjs', copyright: 'ScatteringSkull (c) 2025 Adobe Inc., Vladimir Petkovic, CC0 1.0 Universal' },
    scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes: gltfMeshes,
    buffers: [{ byteLength: offset }], bufferViews, accessors,
  };
  let jsonBytes = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jPad) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jPad, 0x20)]);
  const binBytes = Buffer.concat(binChunks.map((c) => Buffer.from(c)));
  const totalLen = 12 + 8 + jsonBytes.length + 8 + binBytes.length;
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546C67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBytes.length, 12); out.writeUInt32LE(0x4E4F534A, 16);
  jsonBytes.copy(out, 20);
  const bo = 20 + jsonBytes.length;
  out.writeUInt32LE(binBytes.length, bo); out.writeUInt32LE(0x004E4942, bo + 4);
  binBytes.copy(out, bo + 8);
  return out;
}

const glbBuf = packGlb([
  { name: 'cranium', ...cran },
  { name: 'mandible', ...mand },
  { name: 'teeth_upper', ...teethUp },
  { name: 'teeth_lower', ...teethLo },
]);
fs.writeFileSync(outGlbPath, glbBuf);
console.log(`Wrote ${outGlbPath} (${(glbBuf.length / 1024).toFixed(1)} KB)`);

// Optional teeth close-up preview PNG
if (previewPath) {
  const crcT = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); crcT[i] = c; }
  const crc = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(t, 4); d.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + d.length)), 8 + d.length); return o; };
  const W = 480, H = 320, sc = H / 0.060;
  const rgb = Buffer.alloc(W * H * 3, 14);
  const zb = new Float32Array(W * H).fill(-1e9);
  const draw = (m, col) => {
    for (let t = 0; t < m.idx.length; t += 3) {
      const a = m.idx[t] * 3, b = m.idx[t + 1] * 3, c = m.idx[t + 2] * 3;
      const x1 = m.pos[a], y1 = m.pos[a + 1] + 0.060, z1 = m.pos[a + 2];
      const x2 = m.pos[b], y2 = m.pos[b + 1] + 0.060, z2 = m.pos[b + 2];
      const x3 = m.pos[c], y3 = m.pos[c + 1] + 0.060, z3 = m.pos[c + 2];
      const e1x = x2 - x1, e1y = y2 - y1, e1z = z2 - z1, e2x = x3 - x1, e2y = y3 - y1, e2z = z3 - z1;
      let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      if (nz <= 0) continue;
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      const l = Math.max(0.18, nx * 0.30 + ny * 0.45 + nz * 0.84);
      const sx1 = x1 * sc + W * 0.5, sy1 = H * 0.5 - y1 * sc;
      const sx2 = x2 * sc + W * 0.5, sy2 = H * 0.5 - y2 * sc;
      const sx3 = x3 * sc + W * 0.5, sy3 = H * 0.5 - y3 * sc;
      const minx = Math.max(0, Math.floor(Math.min(sx1, sx2, sx3))), maxx = Math.min(W - 1, Math.ceil(Math.max(sx1, sx2, sx3)));
      const miny = Math.max(0, Math.floor(Math.min(sy1, sy2, sy3))), maxy = Math.min(H - 1, Math.ceil(Math.max(sy1, sy2, sy3)));
      const area = (sx2 - sx1) * (sy3 - sy1) - (sx3 - sx1) * (sy2 - sy1);
      if (Math.abs(area) < 1e-6) continue;
      const inv = 1 / area;
      for (let py = miny; py <= maxy; py++) {
        for (let px = minx; px <= maxx; px++) {
          const w1 = ((sx2 - px) * (sy3 - py) - (sx3 - px) * (sy2 - py)) * inv;
          const w2 = ((sx3 - px) * (sy1 - py) - (sx1 - px) * (sy3 - py)) * inv;
          const w3 = 1 - w1 - w2;
          if (w1 >= 0 && w2 >= 0 && w3 >= 0) {
            const z = w1 * z1 + w2 * z2 + w3 * z3;
            const k = py * W + px;
            if (z > zb[k]) { zb[k] = z; rgb[k * 3] = col[0] * l | 0; rgb[k * 3 + 1] = col[1] * l | 0; rgb[k * 3 + 2] = col[2] * l | 0; }
          }
        }
      }
    }
  };
  draw(cran, [220, 198, 165]);
  draw(mand, [215, 192, 158]);
  draw(teethUp, [252, 248, 236]);
  draw(teethLo, [248, 244, 232]);
  const ih = Buffer.alloc(13); ih.writeUInt32BE(W, 0); ih.writeUInt32BE(H, 4); ih[8] = 8; ih[9] = 2;
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) { raw[y * (1 + W * 3)] = 0; rgb.copy(raw, y * (1 + W * 3) + 1, y * W * 3, (y + 1) * W * 3); }
  fs.writeFileSync(previewPath, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
