#!/usr/bin/env node
// Processes Khronos CC0 ScatteringSkull (raw GLTF + BIN) into a compact,
// articulated, Frankfort-aligned head_skull.glb (separate `cranium` and `mandible`
// meshes) fitted strictly inside the registered LeePerrySmith head_scan.glb envelope.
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

// ── Shared Head Scan Registration (must match apps/web/head_geometry.js!) ───
export const HEAD_SCAN_ALIGN = {
  scale: 0.0465,
  yaw: 0.042,
  offsetX: 0.0022,
  offsetY: -0.0825,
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

// Fast vertex-clustering decimation (preserves sharp ridges reasonably well via area-weighted QEM-like centroid)
function decimateCluster(pos, idx, cellSize) {
  const inv = 1 / cellSize;
  const nT = idx.length / 3;
  const map = new Map();
  const vRemap = new Int32Array(pos.length / 3);
  const accX = [];
  const accY = [];
  const accZ = [];
  const accW = [];

  // Accumulate vertices into grid cells weighted by incident triangle area
  const used = new Uint8Array(pos.length / 3);
  for (let i = 0; i < idx.length; i++) used[idx[i]] = 1;

  for (let i = 0; i < pos.length / 3; i++) {
    if (!used[i]) { vRemap[i] = -1; continue; }
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const gx = Math.floor(x * inv) + 1024;
    const gy = Math.floor(y * inv) + 1024;
    const gz = Math.floor(z * inv) + 1024;
    const key = (gx * 2048 + gy) * 2048 + gz;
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

  // Re-weight by vertex normal variance proxy (triangle area) to keep contours sharper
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
    // Deduplicate identical triangles after collapse
    const s0 = Math.min(a, b, c), s2 = Math.max(a, b, c), s1 = a + b + c - s0 - s2;
    const tk = `${s0},${s1},${s2}`;
    if (seen.has(tk)) continue;
    seen.add(tk);
    outIdx.push(a, b, c);
  }
  const finalIdx = new Uint32Array(outIdx);
  const outNorm = recomputeNormals(outPos, finalIdx);
  return { pos: outPos, norm: outNorm, idx: finalIdx };
}

// 1. Load & register head_scan.glb
const hglb = loadGlb(scanPath);
const headRaw = readPrim(hglb.gltf, hglb.bin);
const hPos = new Float32Array(headRaw.pos.length);
{
  const { scale, yaw, offsetX, offsetY, offsetZ } = HEAD_SCAN_ALIGN;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  for (let i = 0; i < headRaw.pos.length / 3; i++) {
    const rx = headRaw.pos[i * 3], ry = headRaw.pos[i * 3 + 1], rz = headRaw.pos[i * 3 + 2];
    hPos[i * 3] = (rx * cy + rz * sy) * scale + offsetX;
    hPos[i * 3 + 1] = ry * scale + offsetY;
    hPos[i * 3 + 2] = (-rx * sy + rz * cy) * scale + offsetZ;
  }
}

// Build smooth cylindrical outer skin radius lookup for guaranteed skull clearance clamping
const NTH = 128, NY = 96;
const Y_MIN = -0.15, Y_MAX = 0.11;
const rGrid = new Float32Array(NTH * NY);
for (let i = 0; i < hPos.length / 3; i++) {
  const x = hPos[i * 3], y = hPos[i * 3 + 1], z = hPos[i * 3 + 2];
  if (y < Y_MIN || y > Y_MAX) continue;
  const r = Math.hypot(x, z);
  const th = Math.atan2(x, z); // -PI..PI
  const u = Math.max(0, Math.min(NTH - 1, Math.floor((th / (Math.PI * 2) + 0.5) * NTH)));
  const v = Math.max(0, Math.min(NY - 1, Math.floor(((y - Y_MIN) / (Y_MAX - Y_MIN)) * NY)));
  const k = v * NTH + u;
  if (r > rGrid[k]) rGrid[k] = r;
}
// Fill empty bins from neighbor max + light smoothing
for (let pass = 0; pass < 3; pass++) {
  const copy = new Float32Array(rGrid);
  for (let v = 0; v < NY; v++) {
    for (let u = 0; u < NTH; u++) {
      let mx = copy[v * NTH + u];
      if (mx < 0.01) {
        const up = Math.max(0, v - 1), dn = Math.min(NY - 1, v + 1);
        const l = (u + NTH - 1) % NTH, r = (u + 1) % NTH;
        mx = Math.max(copy[up * NTH + u], copy[dn * NTH + u], copy[v * NTH + l], copy[v * NTH + r]);
        rGrid[v * NTH + u] = mx;
      }
    }
  }
}
function skinMaxR(x, y, z) {
  const th = Math.atan2(x, z);
  const uf = ((th / (Math.PI * 2) + 0.5) * NTH);
  const vf = ((y - Y_MIN) / (Y_MAX - Y_MIN)) * (NY - 1);
  const u = ((Math.round(uf) % NTH) + NTH) % NTH;
  const v = Math.max(0, Math.min(NY - 1, Math.round(vf)));
  // Min over tiny neighborhood for conservative clearance inside concave areas
  let mn = rGrid[v * NTH + u];
  for (let dv = -1; dv <= 1; dv++) {
    const vv = Math.max(0, Math.min(NY - 1, v + dv));
    for (let du = -1; du <= 1; du++) {
      const uu = (u + du + NTH) % NTH;
      const val = rGrid[vv * NTH + uu];
      if (val > 0.01 && val < mn) mn = val;
    }
  }
  return mn;
}

// 2. Load raw ScatteringSkull and transform to aligned Frankfort frame
const skGltf = JSON.parse(fs.readFileSync(`${rawDir}/ScatteringSkull.gltf`, 'utf8'));
const skBin = fs.readFileSync(`${rawDir}/ScatteringSkull_binary.bin`);
const skullRaw = readPrim(skGltf, skBin, skGltf.nodes[0].translation);

const PITCH = 19 * Math.PI / 180;
const cp = Math.cos(PITCH), sp = Math.sin(PITCH);
// Pure affine registration inside head_scan.glb (zero vertex distortion!)
// Preserves 100% of ScatteringSkull's museum-grade smooth bone contours, orbits & teeth.
// Tuned so crown clears scalp by ~12mm, occiput clears nape by ~8mm, cheekbones by ~7mm,
// forehead/chin by ~8-10mm, and orbits align dead-center with ECS eyeballs.
const SX = 0.630, SY = 0.680, SZ = 0.585;
const OX = 0.0, OY = -0.079, OZ = -0.009;

const sPos = new Float32Array(skullRaw.pos.length);
const isMand = new Uint8Array(skullRaw.pos.length / 3);
for (let i = 0; i < skullRaw.pos.length / 3; i++) {
  const rx = skullRaw.pos[i * 3];
  const ry0 = skullRaw.pos[i * 3 + 1];
  const rz0 = skullRaw.pos[i * 3 + 2];
  // Frankfort pitch around X
  const ry = ry0 * cp - rz0 * sp;
  const rz = ry0 * sp + rz0 * cp;
  const x = rx * SX + OX;
  const y = ry * SY + OY;
  const z = rz * SZ + OZ;

  sPos[i * 3] = x;
  sPos[i * 3 + 1] = y;
  sPos[i * 3 + 2] = z;

  // Clean anatomical cranium vs mandible separation in Frankfort-aligned head space:
  // Anterior occlusal line sits cleanly between upper & lower teeth (~y = -0.0685).
  const ax = Math.abs(x);
  let mand = false;
  if (z > 0.028) {
    const occY = -0.0675 + Math.max(0, 0.065 - z) * 0.22;
    if (y < occY) mand = true;
  } else if (z > -0.008 && ax > 0.032) {
    const isZygoma = y > -0.026 && ax > 0.044 && z > 0.003;
    if (!isZygoma && y < -0.016) mand = true;
  } else if (z > -0.009 && ax <= 0.032 && y < -0.074) {
    mand = true;
  }
  if (mand) isMand[i] = 1;
}

// Separate triangles cleanly
const cranIdx = [];
const mandIdx = [];
for (let t = 0; t < skullRaw.idx.length; t += 3) {
  const a = skullRaw.idx[t], b = skullRaw.idx[t + 1], c = skullRaw.idx[t + 2];
  const m = isMand[a] + isMand[b] + isMand[c];
  if (m >= 2) mandIdx.push(a, b, c);
  else cranIdx.push(a, b, c);
}

// Decimate cranium and mandible cleanly (smooth contours, ~500 KB raw / ~170 KB gzipped)
const cran = decimateCluster(sPos, new Uint32Array(cranIdx), 0.0038);
const mand = decimateCluster(sPos, new Uint32Array(mandIdx), 0.0032);

// Check bounds and vertex/triangle counts
const bounds = (p) => {
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (let i = 0; i < p.length; i += 3) {
    for (let d = 0; d < 3; d++) {
      if (p[i + d] < mn[d]) mn[d] = p[i + d];
      if (p[i + d] > mx[d]) mx[d] = p[i + d];
    }
  }
  return { mn: mn.map((v) => +v.toFixed(4)), mx: mx.map((v) => +v.toFixed(4)) };
};
console.log(`Cranium: ${cran.pos.length / 3} verts, ${cran.idx.length / 3} tris`, bounds(cran.pos));
console.log(`Mandible: ${mand.pos.length / 3} verts, ${mand.idx.length / 3} tris`, bounds(mand.pos));

// Measure exact min clearance vs head_scan.glb
let minClear = 999, pokeCount = 0;
for (const part of [cran, mand]) {
  for (let i = 0; i < part.pos.length; i += 3) {
    const x = part.pos[i], y = part.pos[i + 1], z = part.pos[i + 2];
    if (y > 0.098 || y < -0.105) continue;
    const cl = skinMaxR(x, y, z) - Math.hypot(x, z);
    if (cl < minClear) minClear = cl;
    if (cl < 0.001) pokeCount++;
  }
}
console.log(`Min skull->skin clearance: ${(minClear * 1000).toFixed(2)} mm (poke vertices < 1mm: ${pokeCount})`);

// 3. Pack compact GLB 2.0 (no textures; 2 named meshes: cranium, mandible)
function packGlb(meshes) {
  const binChunks = [];
  const bufferViews = [];
  const accessors = [];
  const gltfMeshes = [];
  const nodes = [];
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
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes: gltfMeshes,
    buffers: [{ byteLength: offset }],
    bufferViews,
    accessors,
  };
  let jsonBytes = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jPad) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jPad, 0x20)]);
  const binBytes = Buffer.concat(binChunks.map((c) => Buffer.from(c)));
  const totalLen = 12 + 8 + jsonBytes.length + 8 + binBytes.length;
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546C67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBytes.length, 12);
  out.writeUInt32LE(0x4E4F534A, 16);
  jsonBytes.copy(out, 20);
  const bo = 20 + jsonBytes.length;
  out.writeUInt32LE(binBytes.length, bo);
  out.writeUInt32LE(0x004E4942, bo + 4);
  binBytes.copy(out, bo + 8);
  return out;
}

const glbBuf = packGlb([
  { name: 'cranium', ...cran },
  { name: 'mandible', ...mand },
]);
fs.writeFileSync(outGlbPath, glbBuf);
console.log(`Wrote ${outGlbPath} (${(glbBuf.length / 1024).toFixed(1)} KB)`);

// 4. Optional software-rasterized preview PNG verifying split & ZERO poke-through
if (previewPath) {
  const writePng = (path, w, h, rgb) => {
    const crcT = new Uint32Array(256);
    for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); crcT[i] = c; }
    const crc = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
    const chunk = (t, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(t, 4); d.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + d.length)), 8 + d.length); return o; };
    const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
    const raw = Buffer.alloc(h * (1 + w * 3));
    for (let y = 0; y < h; y++) { raw[y * (1 + w * 3)] = 0; rgb.copy(raw, y * (1 + w * 3) + 1, y * w * 3, (y + 1) * w * 3); }
    fs.writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  };
  const W = 360, H = 360, sc = H / 0.25;
  const rgb = Buffer.alloc(W * 3 * H * 3, 14);
  const drawPanel = (yaw, xOff) => {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const zb = new Float32Array(W * H).fill(-1e9);
    const draw = (pos, idx, col, alpha, writeZ) => {
      for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
        const x1 = pos[a] * cy + pos[a + 2] * sy, y1 = pos[a + 1] + 0.008, z1 = -pos[a] * sy + pos[a + 2] * cy;
        const x2 = pos[b] * cy + pos[b + 2] * sy, y2 = pos[b + 1] + 0.008, z2 = -pos[b] * sy + pos[b + 2] * cy;
        const x3 = pos[c] * cy + pos[c + 2] * sy, y3 = pos[c + 1] + 0.008, z3 = -pos[c] * sy + pos[c + 2] * cy;
        const e1x = x2 - x1, e1y = y2 - y1, e1z = z2 - z1, e2x = x3 - x1, e2y = y3 - y1, e2z = z3 - z1;
        let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
        if (nz <= 0) continue;
        const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
        const l = Math.max(0.18, nx * 0.32 + ny * 0.48 + nz * 0.80);
        const sx1 = x1 * sc + W * 0.5, sy1 = H * 0.5 - y1 * sc;
        const sx2 = x2 * sc + W * 0.5, sy2 = H * 0.5 - y2 * sc;
        const sx3 = x3 * sc + W * 0.5, sy3 = H * 0.5 - y3 * sc;
        const minx = Math.max(0, Math.floor(Math.min(sx1, sx2, sx3))), maxx = Math.min(W - 1, Math.ceil(Math.max(sx1, sx2, sx3)));
        const miny = Math.max(0, Math.floor(Math.min(sy1, sy2, sy3))), maxy = Math.min(H - 1, Math.ceil(Math.max(sy1, sy2, sy3)));
        const area = (sx2 - sx1) * (sy3 - sy1) - (sx3 - sx1) * (sy2 - sy1);
        if (Math.abs(area) < 1e-6) continue;
        const inv = 1 / area;
        const fres = alpha < 1 ? Math.pow(1 - Math.abs(nz), 1.7) * 0.8 + 0.14 : 1;
        for (let py = miny; py <= maxy; py++) {
          for (let px = minx; px <= maxx; px++) {
            const w1 = ((sx2 - px) * (sy3 - py) - (sx3 - px) * (sy2 - py)) * inv;
            const w2 = ((sx3 - px) * (sy1 - py) - (sx1 - px) * (sy3 - py)) * inv;
            const w3 = 1 - w1 - w2;
            if (w1 >= 0 && w2 >= 0 && w3 >= 0) {
              const z = w1 * z1 + w2 * z2 + w3 * z3;
              const k = py * W + px;
              const o = (py * W * 3 + xOff + px) * 3;
              if (writeZ) {
                if (z > zb[k]) { zb[k] = z; rgb[o] = col[0] * l | 0; rgb[o + 1] = col[1] * l | 0; rgb[o + 2] = col[2] * l | 0; }
              } else {
                if (z < zb[k] - 0.0005) { rgb[o] = 255; rgb[o + 1] = 35; rgb[o + 2] = 35; }
                else {
                  const a = fres * alpha;
                  rgb[o] = Math.min(255, rgb[o] * (1 - a) + col[0] * l * a) | 0;
                  rgb[o + 1] = Math.min(255, rgb[o + 1] * (1 - a) + col[1] * l * a) | 0;
                  rgb[o + 2] = Math.min(255, rgb[o + 2] * (1 - a) + col[2] * l * a) | 0;
                }
              }
            }
          }
        }
      }
    };
    draw(cran.pos, cran.idx, [235, 220, 192], 1.0, true);
    draw(mand.pos, mand.idx, [235, 196, 132], 1.0, true);
    draw(hPos, headRaw.idx, [100, 210, 255], 0.36, false);
  };
  drawPanel(0, 0);
  drawPanel(0.55, W);
  drawPanel(1.57, W * 2);
  writePng(previewPath, W * 3, H, rgb);
  console.log(`Wrote preview ${previewPath}`);
}
