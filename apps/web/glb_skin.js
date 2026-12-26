// Zero-dependency binary glTF 2.0 skeletal rig parser & procedural animator.
// Works identically in browsers and Node.js (pure JS + TypedArrays).

const GLB_MAGIC = 0x46546C67; // "glTF"
const CHUNK_JSON = 0x4E4F534A; // "JSON"
const CHUNK_BIN = 0x004E4942; // "BIN\0"

const COMP_INT8 = 5120;
const COMP_UINT8 = 5121;
const COMP_INT16 = 5122;
const COMP_UINT16 = 5123;
const COMP_UINT32 = 5125;
const COMP_FLOAT32 = 5126;

const TYPE_COUNTS = Object.freeze({
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrap01(v) {
  const r = v % 1;
  return r < 0 ? r + 1 : r;
}

function readAccessorAsFloat32(gltf, binBytes, accessorIndex) {
  const acc = gltf.accessors[accessorIndex];
  const bv = gltf.bufferViews[acc.bufferView];
  const comps = TYPE_COUNTS[acc.type] || 1;
  const count = acc.count;
  const out = new Float32Array(count * comps);
  const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const dv = new DataView(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength);
  let elemSize = 4;
  if (acc.componentType === COMP_INT8 || acc.componentType === COMP_UINT8) elemSize = 1;
  else if (acc.componentType === COMP_INT16 || acc.componentType === COMP_UINT16) elemSize = 2;
  const stride = bv.byteStride && bv.byteStride > 0 ? bv.byteStride : comps * elemSize;

  for (let i = 0; i < count; i++) {
    const rowOff = baseOff + i * stride;
    for (let c = 0; c < comps; c++) {
      const off = rowOff + c * elemSize;
      let val = 0;
      if (acc.componentType === COMP_FLOAT32) val = dv.getFloat32(off, true);
      else if (acc.componentType === COMP_UINT16) val = dv.getUint16(off, true);
      else if (acc.componentType === COMP_UINT8) val = dv.getUint8(off);
      else if (acc.componentType === COMP_INT16) val = dv.getInt16(off, true);
      else if (acc.componentType === COMP_INT8) val = dv.getInt8(off);
      else if (acc.componentType === COMP_UINT32) val = dv.getUint32(off, true);
      out[i * comps + c] = val;
    }
  }
  return { data: out, count, comps };
}

function readAccessorAsUint16(gltf, binBytes, accessorIndex) {
  const acc = gltf.accessors[accessorIndex];
  const bv = gltf.bufferViews[acc.bufferView];
  const comps = TYPE_COUNTS[acc.type] || 1;
  const count = acc.count;
  const out = new Uint16Array(count * comps);
  const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const dv = new DataView(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength);
  let elemSize = 2;
  if (acc.componentType === COMP_UINT8) elemSize = 1;
  else if (acc.componentType === COMP_UINT32) elemSize = 4;
  const stride = bv.byteStride && bv.byteStride > 0 ? bv.byteStride : comps * elemSize;

  for (let i = 0; i < count; i++) {
    const rowOff = baseOff + i * stride;
    for (let c = 0; c < comps; c++) {
      const off = rowOff + c * elemSize;
      let val = 0;
      if (acc.componentType === COMP_UINT16) val = dv.getUint16(off, true);
      else if (acc.componentType === COMP_UINT8) val = dv.getUint8(off);
      else if (acc.componentType === COMP_UINT32) val = dv.getUint32(off, true);
      out[i * comps + c] = val;
    }
  }
  return { data: out, count, comps };
}

function readIndices(gltf, binBytes, accessorIndex) {
  const acc = gltf.accessors[accessorIndex];
  const bv = gltf.bufferViews[acc.bufferView];
  const count = acc.count;
  const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const dv = new DataView(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength);

  if (acc.componentType === COMP_UINT32) {
    const out = new Uint32Array(count);
    for (let i = 0; i < count; i++) out[i] = dv.getUint32(baseOff + i * 4, true);
    return { data: out, indexFormat: 'uint32', count };
  }
  const out = new Uint16Array(count);
  if (acc.componentType === COMP_UINT16) {
    for (let i = 0; i < count; i++) out[i] = dv.getUint16(baseOff + i * 2, true);
  } else {
    for (let i = 0; i < count; i++) out[i] = dv.getUint8(baseOff + i);
  }
  return { data: out, indexFormat: 'uint16', count };
}

// ── Math helpers (column-major mat4, [x,y,z,w] quaternions) ──────────────────

function mat4MulInto(out, outOff, a, aOff, b, bOff) {
  for (let c = 0; c < 4; c++) {
    const bc = bOff + c * 4;
    const b0 = b[bc];
    const b1 = b[bc + 1];
    const b2 = b[bc + 2];
    const b3 = b[bc + 3];
    const oc = outOff + c * 4;
    out[oc]     = a[aOff]     * b0 + a[aOff + 4] * b1 + a[aOff + 8]  * b2 + a[aOff + 12] * b3;
    out[oc + 1] = a[aOff + 1] * b0 + a[aOff + 5] * b1 + a[aOff + 9]  * b2 + a[aOff + 13] * b3;
    out[oc + 2] = a[aOff + 2] * b0 + a[aOff + 6] * b1 + a[aOff + 10] * b2 + a[aOff + 14] * b3;
    out[oc + 3] = a[aOff + 3] * b0 + a[aOff + 7] * b1 + a[aOff + 11] * b2 + a[aOff + 15] * b3;
  }
}

function mat4FromTRSInto(out, outOff, tArr, tOff, qArr, qOff, sArr, sOff) {
  const x = qArr[qOff];
  const y = qArr[qOff + 1];
  const z = qArr[qOff + 2];
  const w = qArr[qOff + 3];
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  const sx = sArr[sOff];
  const sy = sArr[sOff + 1];
  const sz = sArr[sOff + 2];

  out[outOff]      = (1 - (yy + zz)) * sx;
  out[outOff + 1]  = (xy + wz) * sx;
  out[outOff + 2]  = (xz - wy) * sx;
  out[outOff + 3]  = 0;
  out[outOff + 4]  = (xy - wz) * sy;
  out[outOff + 5]  = (1 - (xx + zz)) * sy;
  out[outOff + 6]  = (yz + wx) * sy;
  out[outOff + 7]  = 0;
  out[outOff + 8]  = (xz + wy) * sz;
  out[outOff + 9]  = (yz - wx) * sz;
  out[outOff + 10] = (1 - (xx + yy)) * sz;
  out[outOff + 11] = 0;
  out[outOff + 12] = tArr[tOff];
  out[outOff + 13] = tArr[tOff + 1];
  out[outOff + 14] = tArr[tOff + 2];
  out[outOff + 15] = 1;
}

function extractOrthonormalMat4(dst, src, srcOff) {
  let c0x = src[srcOff], c0y = src[srcOff + 1], c0z = src[srcOff + 2];
  let c1x = src[srcOff + 4], c1y = src[srcOff + 5], c1z = src[srcOff + 6];
  let c2x = src[srcOff + 8], c2y = src[srcOff + 9], c2z = src[srcOff + 10];
  const l0 = Math.hypot(c0x, c0y, c0z) || 1;
  const l1 = Math.hypot(c1x, c1y, c1z) || 1;
  const l2 = Math.hypot(c2x, c2y, c2z) || 1;
  c0x /= l0; c0y /= l0; c0z /= l0;
  c1x /= l1; c1y /= l1; c1z /= l1;
  c2x /= l2; c2y /= l2; c2z /= l2;

  dst[0] = c0x; dst[1] = c0y; dst[2] = c0z; dst[3] = 0;
  dst[4] = c1x; dst[5] = c1y; dst[6] = c1z; dst[7] = 0;
  dst[8] = c2x; dst[9] = c2y; dst[10] = c2z; dst[11] = 0;
  dst[12] = src[srcOff + 12];
  dst[13] = src[srcOff + 13];
  dst[14] = src[srcOff + 14];
  dst[15] = 1;
}

function qMul(ax, ay, az, aw, bx, by, bz, bw, out, off) {
  out[off]     = aw * bx + ax * bw + ay * bz - az * by;
  out[off + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[off + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[off + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

function qSlerpInto(out, off, ax, ay, az, aw, bx, by, bz, bw, t) {
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  let cx = bx, cy = by, cz = bz, cw = bw;
  if (dot < 0) {
    dot = -dot;
    cx = -cx; cy = -cy; cz = -cz; cw = -cw;
  }
  let s0 = 1 - t;
  let s1 = t;
  if (1 - dot > 0.002) {
    const theta = Math.acos(clamp(dot, -1, 1));
    const sinT = Math.sin(theta);
    if (sinT > 1e-5) {
      s0 = Math.sin((1 - t) * theta) / sinT;
      s1 = Math.sin(t * theta) / sinT;
    }
  }
  let rx = ax * s0 + cx * s1;
  let ry = ay * s0 + cy * s1;
  let rz = az * s0 + cz * s1;
  let rw = aw * s0 + cw * s1;
  const len = Math.hypot(rx, ry, rz, rw) || 1;
  out[off]     = rx / len;
  out[off + 1] = ry / len;
  out[off + 2] = rz / len;
  out[off + 3] = rw / len;
}

function qFromEulerXYZ(rx, ry, rz) {
  const hx = rx * 0.5, hy = ry * 0.5, hz = rz * 0.5;
  const sx = Math.sin(hx), cx = Math.cos(hx);
  const sy = Math.sin(hy), cy = Math.cos(hy);
  const sz = Math.sin(hz), cz = Math.cos(hz);
  // Rz * Ry * Rx
  return [
    sx * cy * cz - cx * sy * sz,
    cx * sy * cz + sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ];
}

function findKeyframePair(times, t) {
  const n = times.length;
  if (n <= 1 || t <= times[0]) return [0, 0, 0];
  if (t >= times[n - 1]) return [n - 1, n - 1, 0];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  const dt = times[hi] - times[lo];
  return [lo, hi, dt > 1e-6 ? clamp((t - times[lo]) / dt, 0, 1) : 0];
}

function sampleChannel(channel, t, outVec) {
  const { times, values, comps, path } = channel;
  const [i0, i1, alpha] = findKeyframePair(times, t);
  const o0 = i0 * comps;
  const o1 = i1 * comps;
  if (path === 'rotation') {
    qSlerpInto(
      outVec, 0,
      values[o0], values[o0 + 1], values[o0 + 2], values[o0 + 3],
      values[o1], values[o1 + 1], values[o1 + 2], values[o1 + 3],
      alpha,
    );
  } else {
    for (let c = 0; c < comps; c++) {
      outVec[c] = values[o0 + c] + (values[o1 + c] - values[o0 + c]) * alpha;
    }
  }
}

/**
 * Parse a binary glTF 2.0 (.glb) file containing a skinned character rig.
 * @param {ArrayBuffer | Uint8Array} input
 */
export function parseGlbRig(input) {
  const bytes = input instanceof Uint8Array
    ? input
    : new Uint8Array(input);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20) throw new Error('GLB too short');
  const magic = dv.getUint32(0, true);
  if (magic !== GLB_MAGIC) throw new Error(`Invalid GLB magic: 0x${magic.toString(16)}`);
  const version = dv.getUint32(4, true);
  if (version !== 2) throw new Error(`Unsupported glTF version: ${version}`);

  let offset = 12;
  /** @type {any} */
  let gltf = null;
  /** @type {Uint8Array | null} */
  let binBytes = null;
  while (offset + 8 <= bytes.byteLength) {
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkLen;
    if (chunkType === CHUNK_JSON) {
      const jsonSlice = bytes.subarray(chunkStart, chunkEnd);
      const decoder = new TextDecoder();
      gltf = JSON.parse(decoder.decode(jsonSlice));
    } else if (chunkType === CHUNK_BIN) {
      binBytes = bytes.subarray(chunkStart, chunkEnd);
    }
    offset = chunkEnd;
  }

  if (!gltf || !binBytes) throw new Error('GLB missing JSON or BIN chunk');
  if (!gltf.skins || gltf.skins.length === 0) throw new Error('GLB has no skin');

  const rawNodes = gltf.nodes || [];
  const nodeCount = rawNodes.length;
  const parent = new Int32Array(nodeCount).fill(-1);
  const nodes = new Array(nodeCount);
  const nodeByName = Object.create(null);

  for (let i = 0; i < nodeCount; i++) {
    const n = rawNodes[i];
    const t = n.translation ? [n.translation[0], n.translation[1], n.translation[2]] : [0, 0, 0];
    const r = n.rotation ? [n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]] : [0, 0, 0, 1];
    const s = n.scale ? [n.scale[0], n.scale[1], n.scale[2]] : [1, 1, 1];
    const children = n.children ? Int32Array.from(n.children) : new Int32Array(0);
    nodes[i] = { index: i, name: n.name || `node_${i}`, parent: -1, children, t, r, s, mesh: n.mesh, skin: n.skin };
    if (n.name) nodeByName[n.name] = i;
    for (let c = 0; c < children.length; c++) {
      parent[children[c]] = i;
    }
  }
  for (let i = 0; i < nodeCount; i++) nodes[i].parent = parent[i];

  // Topological traversal order (parents strictly before children)
  const topoOrder = new Int32Array(nodeCount);
  let topoCursor = 0;
  const stack = [];
  for (let i = 0; i < nodeCount; i++) {
    if (parent[i] < 0) stack.push(i);
  }
  while (stack.length > 0) {
    const idx = stack.pop();
    topoOrder[topoCursor++] = idx;
    const ch = nodes[idx].children;
    for (let c = ch.length - 1; c >= 0; c--) stack.push(ch[c]);
  }

  // Skin 0
  const skin = gltf.skins[0];
  const jointNodes = Int32Array.from(skin.joints);
  const jointCount = jointNodes.length;
  const ibmAcc = readAccessorAsFloat32(gltf, binBytes, skin.inverseBindMatrices);
  const inverseBindMatrices = ibmAcc.data;
  const jointNames = new Array(jointCount);
  const jointByName = Object.create(null);
  for (let j = 0; j < jointCount; j++) {
    const name = nodes[jointNodes[j]].name;
    jointNames[j] = name;
    jointByName[name] = j;
  }

  const isUAL = jointByName['thigh_r'] !== undefined;

  const keyJoints = {
    root: jointByName['root'] ?? -1,
    hips: jointByName['pelvis'] ?? jointByName['mixamorig:Hips'] ?? 0,
    spine: jointByName['spine_01'] ?? jointByName['mixamorig:Spine'] ?? -1,
    spine1: jointByName['spine_02'] ?? jointByName['mixamorig:Spine1'] ?? -1,
    spine2: jointByName['spine_03'] ?? jointByName['mixamorig:Spine2'] ?? -1,
    neck: jointByName['neck_01'] ?? jointByName['mixamorig:Neck'] ?? -1,
    head: jointByName['Head'] ?? jointByName['mixamorig:Head'] ?? -1,
    leftShoulder: jointByName['clavicle_l'] ?? jointByName['mixamorig:LeftShoulder'] ?? -1,
    leftArm: jointByName['upperarm_l'] ?? jointByName['mixamorig:LeftArm'] ?? -1,
    leftForeArm: jointByName['lowerarm_l'] ?? jointByName['mixamorig:LeftForeArm'] ?? -1,
    leftHand: jointByName['hand_l'] ?? jointByName['mixamorig:LeftHand'] ?? -1,
    rightShoulder: jointByName['clavicle_r'] ?? jointByName['mixamorig:RightShoulder'] ?? -1,
    rightArm: jointByName['upperarm_r'] ?? jointByName['mixamorig:RightArm'] ?? -1,
    rightForeArm: jointByName['lowerarm_r'] ?? jointByName['mixamorig:RightForeArm'] ?? -1,
    rightHand: jointByName['hand_r'] ?? jointByName['mixamorig:RightHand'] ?? -1,
    leftUpLeg: jointByName['thigh_l'] ?? jointByName['mixamorig:LeftUpLeg'] ?? -1,
    leftLeg: jointByName['calf_l'] ?? jointByName['mixamorig:LeftLeg'] ?? -1,
    leftFoot: jointByName['foot_l'] ?? jointByName['mixamorig:LeftFoot'] ?? -1,
    rightUpLeg: jointByName['thigh_r'] ?? jointByName['mixamorig:RightUpLeg'] ?? -1,
    rightLeg: jointByName['calf_r'] ?? jointByName['mixamorig:RightLeg'] ?? -1,
    rightFoot: jointByName['foot_r'] ?? jointByName['mixamorig:RightFoot'] ?? -1,
  };

  // Build 5 limb subtree joint-index lists dynamically for GPU joint-collapse dismemberment
  const nodeToJoint = new Int32Array(nodeCount).fill(-1);
  for (let j = 0; j < jointCount; j++) nodeToJoint[jointNodes[j]] = j;
  const collectSubtreeJoints = (startJoint) => {
    if (startJoint < 0 || startJoint >= jointCount) return [];
    const startNode = jointNodes[startJoint];
    const out = [];
    const q = [startNode];
    while (q.length > 0) {
      const ni = q.pop();
      const jIdx = nodeToJoint[ni];
      if (jIdx >= 0) out.push(jIdx);
      const ch = nodes[ni].children;
      for (let c = 0; c < ch.length; c++) q.push(ch[c]);
    }
    return out;
  };
  const limbSubtrees = [
    { bit: 1, joints: collectSubtreeJoints(keyJoints.neck), stumpJoint: keyJoints.spine2 },        // LIMB_HEAD
    { bit: 2, joints: collectSubtreeJoints(keyJoints.leftArm), stumpJoint: keyJoints.leftShoulder },  // LIMB_LARM
    { bit: 4, joints: collectSubtreeJoints(keyJoints.rightArm), stumpJoint: keyJoints.rightShoulder }, // LIMB_RARM
    { bit: 8, joints: collectSubtreeJoints(keyJoints.leftUpLeg), stumpJoint: keyJoints.hips },     // LIMB_LLEG
    { bit: 16, joints: collectSubtreeJoints(keyJoints.rightUpLeg), stumpJoint: keyJoints.hips },   // LIMB_RLEG
  ];

  // Extract skinned primitives (Beta_Joints => matTag 0, Beta_Surface => matTag 1)
  const primitives = [];
  let minY = Infinity;
  let maxY = -Infinity;
  const materials = gltf.materials || [];
  const rawMeshes = gltf.meshes || [];

  for (let m = 0; m < rawMeshes.length; m++) {
    const mesh = rawMeshes[m];
    for (let p = 0; p < (mesh.primitives || []).length; p++) {
      const prim = mesh.primitives[p];
      const attrs = prim.attributes || {};
      if (attrs.POSITION === undefined || attrs.JOINTS_0 === undefined || attrs.WEIGHTS_0 === undefined) {
        continue;
      }
      const posAcc = readAccessorAsFloat32(gltf, binBytes, attrs.POSITION);
      const normAcc = attrs.NORMAL !== undefined
        ? readAccessorAsFloat32(gltf, binBytes, attrs.NORMAL)
        : { data: new Float32Array(posAcc.count * 3), count: posAcc.count };
      const jointsAcc = readAccessorAsUint16(gltf, binBytes, attrs.JOINTS_0);
      const weightsAcc = readAccessorAsFloat32(gltf, binBytes, attrs.WEIGHTS_0);
      const idxAcc = readIndices(gltf, binBytes, prim.indices);

      // Normalize skin weights defensively so sum === 1
      const wArr = weightsAcc.data;
      for (let v = 0; v < posAcc.count; v++) {
        const o = v * 4;
        const sum = wArr[o] + wArr[o + 1] + wArr[o + 2] + wArr[o + 3];
        if (sum > 1e-6) {
          const inv = 1 / sum;
          wArr[o] *= inv;
          wArr[o + 1] *= inv;
          wArr[o + 2] *= inv;
          wArr[o + 3] *= inv;
        } else {
          wArr[o] = 1;
          wArr[o + 1] = 0;
          wArr[o + 2] = 0;
          wArr[o + 3] = 0;
        }
        const py = posAcc.data[v * 3 + 1];
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }

      const matName = prim.material !== undefined && materials[prim.material]
        ? (materials[prim.material].name || `mat_${prim.material}`)
        : `mesh_${m}_prim_${p}`;
      const isJoints = /joint/i.test(matName);

      primitives.push({
        meshIndex: m,
        materialName: matName,
        matTag: isJoints ? 0 : 1,
        vertCount: posAcc.count,
        indexCount: idxAcc.count,
        indexFormat: idxAcc.indexFormat,
        positions: posAcc.data,
        normals: normAcc.data,
        joints: jointsAcc.data,
        weights: wArr,
        indices: idxAcc.data,
      });
    }
  }

  // Extract animation clips
  const clips = Object.create(null);
  const rawAnims = gltf.animations || [];
  for (let a = 0; a < rawAnims.length; a++) {
    const anim = rawAnims[a];
    const name = anim.name || `clip_${a}`;
    const channels = [];
    let duration = 0;
    for (let c = 0; c < (anim.channels || []).length; c++) {
      const ch = anim.channels[c];
      const samp = anim.samplers[ch.sampler];
      const nodeIdx = ch.target.node;
      const path = ch.target.path;
      if (nodeIdx === undefined || (path !== 'translation' && path !== 'rotation' && path !== 'scale')) {
        continue;
      }
      const inAcc = readAccessorAsFloat32(gltf, binBytes, samp.input);
      const outAcc = readAccessorAsFloat32(gltf, binBytes, samp.output);
      const clipEnd = inAcc.data.length > 0 ? inAcc.data[inAcc.data.length - 1] : 0;
      if (clipEnd > duration) duration = clipEnd;
      channels.push({
        node: nodeIdx,
        path,
        times: inAcc.data,
        values: outAcc.data,
        comps: outAcc.comps,
      });
    }
    clips[name] = { name, duration: Math.max(duration, 1e-4), channels };
  }

  return {
    nodeCount,
    nodes,
    nodeByName,
    topoOrder,
    jointCount,
    jointNodes,
    jointNames,
    jointByName,
    inverseBindMatrices,
    keyJoints,
    isUAL,
    limbSubtrees,
    primitives,
    clips,
    restBounds: {
      minY: Number.isFinite(minY) ? minY : 0,
      maxY: Number.isFinite(maxY) ? maxY : 1.829,
      height: Number.isFinite(maxY - minY) ? (maxY - minY) : 1.829,
    },
  };
}

/**
 * Compute pure rest-pose skinning matrices for verification / sanity checks.
 * @param {ReturnType<typeof parseGlbRig>} rig
 */
export function computeRestPose(rig) {
  const localT = new Float32Array(rig.nodeCount * 3);
  const localR = new Float32Array(rig.nodeCount * 4);
  const localS = new Float32Array(rig.nodeCount * 3);
  const worldMats = new Float32Array(rig.nodeCount * 16);
  const jointMatrices = new Float32Array(rig.jointCount * 16);

  for (let i = 0; i < rig.nodeCount; i++) {
    const n = rig.nodes[i];
    localT[i * 3] = n.t[0]; localT[i * 3 + 1] = n.t[1]; localT[i * 3 + 2] = n.t[2];
    localR[i * 4] = n.r[0]; localR[i * 4 + 1] = n.r[1]; localR[i * 4 + 2] = n.r[2]; localR[i * 4 + 3] = n.r[3];
    localS[i * 3] = n.s[0]; localS[i * 3 + 1] = n.s[1]; localS[i * 3 + 2] = n.s[2];
  }

  const tmpMat = new Float32Array(16);
  for (let k = 0; k < rig.nodeCount; k++) {
    const i = rig.topoOrder[k];
    const p = rig.nodes[i].parent;
    mat4FromTRSInto(tmpMat, 0, localT, i * 3, localR, i * 4, localS, i * 3);
    if (p >= 0) {
      mat4MulInto(worldMats, i * 16, worldMats, p * 16, tmpMat, 0);
    } else {
      worldMats.set(tmpMat, i * 16);
    }
  }

  for (let j = 0; j < rig.jointCount; j++) {
    mat4MulInto(jointMatrices, j * 16, worldMats, rig.jointNodes[j] * 16, rig.inverseBindMatrices, j * 16);
  }

  const headMatrix = new Float32Array(16);
  const hipsMatrix = new Float32Array(16);
  const spineMatrix = new Float32Array(16);
  const rightHandMatrix = new Float32Array(16);
  if (rig.keyJoints.head >= 0) extractOrthonormalMat4(headMatrix, worldMats, rig.jointNodes[rig.keyJoints.head] * 16);
  if (rig.keyJoints.hips >= 0) extractOrthonormalMat4(hipsMatrix, worldMats, rig.jointNodes[rig.keyJoints.hips] * 16);
  if (rig.keyJoints.spine2 >= 0) extractOrthonormalMat4(spineMatrix, worldMats, rig.jointNodes[rig.keyJoints.spine2] * 16);
  if (rig.keyJoints.rightHand >= 0) extractOrthonormalMat4(rightHandMatrix, worldMats, rig.jointNodes[rig.keyJoints.rightHand] * 16);

  return { jointMatrices, headMatrix, hipsMatrix, spineMatrix, rightHandMatrix, worldMats };
}

const Q_IDENTITY = [0, 0, 0, 1];

// Precomputed target local rotations for Neo's telekinetic right-arm aim pose
// In Xbot rest pose, RightArm points along -X (Ry(+PI/2) -> +Z forward),
// LeftArm points along +X (Ry(-PI/2) -> +Z forward).
const Q_TK_SHOULDER = qFromEulerXYZ(0.0, 0.20, 0.04);
const Q_TK_ARM_BASE = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, Math.PI * 0.455, 0);
  const qz = qFromEulerXYZ(0, 0, -0.10);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_TK_HAND = qFromEulerXYZ(0.18, 0.0, -0.34);

// Martial-arts punch / guard / uppercut local target rotations
const Q_PUNCH_L_SHOULDER = qFromEulerXYZ(0.0, -0.22, -0.04);
const Q_PUNCH_L_ARM = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, -Math.PI * 0.48, 0);
  const qz = qFromEulerXYZ(0, 0, 0.08);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_PUNCH_L_ELB = qFromEulerXYZ(0.0, -0.06, 0.0);

const Q_PUNCH_R_SHOULDER = qFromEulerXYZ(0.0, 0.24, 0.04);
const Q_PUNCH_R_ARM = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, Math.PI * 0.48, 0);
  const qz = qFromEulerXYZ(0, 0, -0.08);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_PUNCH_R_ELB = qFromEulerXYZ(0.0, 0.06, 0.0);

const Q_UPPERCUT_R_ARM = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, Math.PI * 0.42, 0);
  const qz = qFromEulerXYZ(0, 0, -0.62);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_UPPERCUT_R_ELB = qFromEulerXYZ(0.0, 1.32, 0.0);

const Q_GUARD_L_ARM = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, -1.02, 0);
  const qz = qFromEulerXYZ(0, 0, -0.34);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_GUARD_L_ELB = qFromEulerXYZ(0.0, -1.48, 0.0);

const Q_GUARD_R_ARM = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, 1.02, 0);
  const qz = qFromEulerXYZ(0, 0, 0.34);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_GUARD_R_ELB = qFromEulerXYZ(0.0, 1.48, 0.0);

// Katana ready stance & sweeping slash targets (RightArm rest axis = -X; Ry(+PI/2) -> +Z forward)
const Q_KATANA_READY_ARM = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, 1.18, 0);
  const qz = qFromEulerXYZ(0, 0, 0.44);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_KATANA_READY_ELB = qFromEulerXYZ(0.0, 0.72, 0.0);
const Q_KATANA_HAND = qFromEulerXYZ(0.24, -0.18, -0.42);

const Q_SLASH_D_START = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, 0.56, 0);
  const qz = qFromEulerXYZ(0, 0, -0.58);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_SLASH_D_END = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, 1.92, 0);
  const qz = qFromEulerXYZ(0, 0, 0.62);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_SLASH_H_START = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, 2.08, 0);
  const qz = qFromEulerXYZ(0, 0, 0.08);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_SLASH_H_END = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, 0.36, 0);
  const qz = qFromEulerXYZ(0, 0, 0.14);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_SLASH_U_START = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, 0.80, 0);
  const qz = qFromEulerXYZ(0, 0, 0.72);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_SLASH_U_END = (() => {
  const out = new Float32Array(4);
  const qy = qFromEulerXYZ(0, 1.66, 0);
  const qz = qFromEulerXYZ(0, 0, -0.82);
  qMul(qy[0], qy[1], qy[2], qy[3], qz[0], qz[1], qz[2], qz[3], out, 0);
  return [out[0], out[1], out[2], out[3]];
})();
const Q_SLASH_ELB = qFromEulerXYZ(0.0, 0.18, 0.0);

const ACRO_FRONT_FLIP = 1;
const ACRO_WALL_RUN = 2;
const ACRO_WALL_FLIP = 3;
const ACRO_DIVE_ROLL = 4;
const ACRO_PUNCH_L = 5;
const ACRO_PUNCH_R = 6;
const ACRO_UPPERCUT = 7;
const ACRO_KICK_SPIN = 8;
const ACRO_KICK_FLY = 9;
const ACRO_RAGDOLL = 10;
const ACRO_GETUP = 11;
const ACRO_CLIMB = 12;

/**
 * Create a reusable zero-allocation rig animator instance.
 * Each character (live Neo + up to 4 Ghost Neos) owns one animator.
 * @param {ReturnType<typeof parseGlbRig>} rig
 */
export function createRigAnimator(rig) {
  const nCount = rig.nodeCount;
  const jCount = rig.jointCount;
  const kj = rig.keyJoints;
  const isUAL = Boolean(rig.isUAL);
  const hipUnitScale = isUAL ? 0.01 : 1.0;

  const localT = new Float32Array(nCount * 3);
  const localR = new Float32Array(nCount * 4);
  const localS = new Float32Array(nCount * 3);

  const clipT = new Float32Array(nCount * 3);
  const clipR = new Float32Array(nCount * 4);
  const clipS = new Float32Array(nCount * 3);

  const worldMats = new Float32Array(nCount * 16);
  const jointMatrices = new Float32Array(jCount * 16);
  const headMatrix = new Float32Array(16);
  const hipsMatrix = new Float32Array(16);
  const spineMatrix = new Float32Array(16);
  const rightHandMatrix = new Float32Array(16);
  const tmpMat = new Float32Array(16);
  const tmpVec = new Float32Array(4);
  const tmpQ = new Float32Array(4);
  const tmpQ2 = new Float32Array(4);

  const nodeOf = (jointIdx) => (jointIdx >= 0 && jointIdx < jCount ? rig.jointNodes[jointIdx] : -1);

  const nRoot = nodeOf(kj.root ?? -1);
  const nSpine = nodeOf(kj.spine);
  const nSpine1 = nodeOf(kj.spine1);
  const nSpine2 = nodeOf(kj.spine2);
  const nNeck = nodeOf(kj.neck);
  const nHead = nodeOf(kj.head);
  const nHips = nodeOf(kj.hips);
  const nLShoulder = nodeOf(kj.leftShoulder);
  const nLArm = nodeOf(kj.leftArm);
  const nLForeArm = nodeOf(kj.leftForeArm);
  const nRShoulder = nodeOf(kj.rightShoulder);
  const nRArm = nodeOf(kj.rightArm);
  const nRForeArm = nodeOf(kj.rightForeArm);
  const nRHand = nodeOf(kj.rightHand);
  const nLUpLeg = nodeOf(kj.leftUpLeg);
  const nLLeg = nodeOf(kj.leftLeg);
  const nRUpLeg = nodeOf(kj.rightUpLeg);
  const nRLeg = nodeOf(kj.rightLeg);

  // Upper-body mask (spine_01 and all descendants) for blending attacks/sword/spells over live locomotion
  const upperBodyMask = new Uint8Array(nCount);
  if (nSpine >= 0) {
    const uq = [nSpine];
    while (uq.length > 0) {
      const ni = uq.pop();
      upperBodyMask[ni] = 1;
      const ch = rig.nodes[ni].children;
      for (let c = 0; c < ch.length; c++) uq.push(ch[c]);
    }
  }

  // Resolve UAL clips (30 studio clips) with legacy Mixamo fallbacks
  const clipIdle = rig.clips.Idle_Loop || rig.clips.idle || null;
  const clipWalk = rig.clips.Walk_Loop || rig.clips.walk || null;
  const clipJog = rig.clips.Jog_Fwd_Loop || rig.clips.run || null;
  const clipSprint = rig.clips.Sprint_Loop || rig.clips.Jog_Fwd_Loop || rig.clips.run || null;
  const clipCrouchIdle = rig.clips.Crouch_Idle_Loop || rig.clips.sneak_pose || null;
  const clipCrouchFwd = rig.clips.Crouch_Fwd_Loop || rig.clips.Crouch_Idle_Loop || null;
  const clipJumpLoop = rig.clips.Jump_Loop || null;
  const clipNinjaJump = rig.clips.NinjaJump_Idle_Loop || rig.clips.Jump_Loop || null;
  const clipRoll = rig.clips.Roll || null;
  const clipClimb = rig.clips.ClimbUp_1m || null;
  const clipPunchJab = rig.clips.Punch_Jab || null;
  const clipPunchCross = rig.clips.Punch_Cross || null;
  const clipMeleeHook = rig.clips.Melee_Hook || null;
  const clipSwordIdle = rig.clips.Sword_Idle || null;
  const clipSwordA = rig.clips.Sword_Regular_A || rig.clips.Sword_Attack || null;
  const clipSwordB = rig.clips.Sword_Regular_B || rig.clips.Sword_Attack || null;
  const clipSwordC = rig.clips.Sword_Regular_C || rig.clips.Sword_Attack || null;
  const clipSpellIdle = rig.clips.Spell_Simple_Idle_Loop || null;
  const clipLayToIdle = rig.clips.LayToIdle || null;
  const clipDeath = rig.clips.Death01 || null;

  let idlePhase = 0;
  let locoPhase = 0;
  let deathPhase = 0;
  let walkW = 0;
  let runW = 0;
  let sprintW = 0;
  let sneakW = 0;
  let airW = 0;
  let holdW = 0;
  let swordIdleW = 0;
  let leanW = 0;
  let dashW = 0;
  let chargeW = 0;

  const sampleClipInto = (clip, phase01, weight, nodeMask = null, clampTime = false) => {
    if (!clip || weight <= 0.001) return;
    const p = clampTime ? clamp(phase01, 0, 1) : wrap01(phase01);
    const t = p * clip.duration;
    // Start clip buffer from rest TRS so unkeyed channels stay clean
    for (let i = 0; i < nCount; i++) {
      const n = rig.nodes[i];
      clipT[i * 3] = n.t[0]; clipT[i * 3 + 1] = n.t[1]; clipT[i * 3 + 2] = n.t[2];
      clipR[i * 4] = n.r[0]; clipR[i * 4 + 1] = n.r[1]; clipR[i * 4 + 2] = n.r[2]; clipR[i * 4 + 3] = n.r[3];
      clipS[i * 3] = n.s[0]; clipS[i * 3 + 1] = n.s[1]; clipS[i * 3 + 2] = n.s[2];
    }
    const chs = clip.channels;
    for (let c = 0; c < chs.length; c++) {
      const ch = chs[c];
      const ni = ch.node;
      sampleChannel(ch, t, tmpVec);
      if (ch.path === 'translation') {
        const o = ni * 3;
        clipT[o] = tmpVec[0]; clipT[o + 1] = tmpVec[1]; clipT[o + 2] = tmpVec[2];
      } else if (ch.path === 'rotation') {
        const o = ni * 4;
        clipR[o] = tmpVec[0]; clipR[o + 1] = tmpVec[1]; clipR[o + 2] = tmpVec[2]; clipR[o + 3] = tmpVec[3];
      } else if (ch.path === 'scale') {
        const o = ni * 3;
        clipS[o] = tmpVec[0]; clipS[o + 1] = tmpVec[1]; clipS[o + 2] = tmpVec[2];
      }
    }

    // Zero root horizontal XZ motion and clamp pelvis horizontal deviation so lunge clips never slide off collider
    if (isUAL) {
      if (nRoot >= 0) {
        const rn = rig.nodes[nRoot];
        clipT[nRoot * 3] = rn.t[0];
        clipT[nRoot * 3 + 2] = rn.t[2];
      }
      if (nHips >= 0) {
        const hn = rig.nodes[nHips];
        const ho = nHips * 3;
        // Under root (-90 deg X), pelvis local X = world X, local Y = world -Z, local Z = world +Y
        const dx = clamp(clipT[ho] - hn.t[0], -0.09, 0.09);
        const dy = clamp(clipT[ho + 1] - hn.t[1], -0.09, 0.09);
        clipT[ho] = hn.t[0] + dx;
        clipT[ho + 1] = hn.t[1] + dy;
      }
    }

    if (weight >= 0.999 && !nodeMask) {
      localT.set(clipT);
      localR.set(clipR);
      localS.set(clipS);
      return;
    }

    for (let i = 0; i < nCount; i++) {
      if (nodeMask && !nodeMask[i]) continue;
      const t3 = i * 3;
      localT[t3]     += (clipT[t3]     - localT[t3])     * weight;
      localT[t3 + 1] += (clipT[t3 + 1] - localT[t3 + 1]) * weight;
      localT[t3 + 2] += (clipT[t3 + 2] - localT[t3 + 2]) * weight;

      localS[t3]     += (clipS[t3]     - localS[t3])     * weight;
      localS[t3 + 1] += (clipS[t3 + 1] - localS[t3 + 1]) * weight;
      localS[t3 + 2] += (clipS[t3 + 2] - localS[t3 + 2]) * weight;

      const r4 = i * 4;
      qSlerpInto(
        localR, r4,
        localR[r4], localR[r4 + 1], localR[r4 + 2], localR[r4 + 3],
        clipR[r4], clipR[r4 + 1], clipR[r4 + 2], clipR[r4 + 3],
        weight,
      );
    }
  };

  const applyLocalOverlay = (nodeIdx, rx, ry, rz) => {
    if (nodeIdx < 0) return;
    if (Math.abs(rx) < 1e-4 && Math.abs(ry) < 1e-4 && Math.abs(rz) < 1e-4) return;
    const o = nodeIdx * 4;
    const hx = rx * 0.5, hy = ry * 0.5, hz = rz * 0.5;
    const sx = Math.sin(hx), cx = Math.cos(hx);
    const sy = Math.sin(hy), cy = Math.cos(hy);
    const sz = Math.sin(hz), cz = Math.cos(hz);
    const bx = sx * cy * cz - cx * sy * sz;
    const by = cx * sy * cz + sx * cy * sz;
    const bz = cx * cy * sz - sx * sy * cz;
    const bw = cx * cy * cz + sx * sy * sz;
    qMul(localR[o], localR[o + 1], localR[o + 2], localR[o + 3], bx, by, bz, bw, tmpQ, 0);
    const len = Math.hypot(tmpQ[0], tmpQ[1], tmpQ[2], tmpQ[3]) || 1;
    localR[o]     = tmpQ[0] / len;
    localR[o + 1] = tmpQ[1] / len;
    localR[o + 2] = tmpQ[2] / len;
    localR[o + 3] = tmpQ[3] / len;
  };

  const blendLocalQuat = (nodeIdx, targetQ, w) => {
    if (nodeIdx < 0 || w <= 0.001) return;
    const o = nodeIdx * 4;
    qSlerpInto(
      localR, o,
      localR[o], localR[o + 1], localR[o + 2], localR[o + 3],
      targetQ[0], targetQ[1], targetQ[2], targetQ[3],
      clamp(w, 0, 1),
    );
  };

  const shiftHipsY = (deltaMeters) => {
    if (nHips < 0 || Math.abs(deltaMeters) < 1e-5) return;
    if (isUAL) {
      localT[nHips * 3 + 2] += deltaMeters;
    } else {
      localT[nHips * 3 + 1] += deltaMeters * 100.0;
    }
  };

  /**
   * Evaluate rig pose and compute skinning matrices + meter-scale attachment matrices.
   * @param {{
   *   speedNorm?: number,
   *   speed?: number,
   *   sprinting?: boolean,
   *   grounded?: boolean,
   *   jumpT?: number,
   *   holdFlag?: boolean,
   *   throwCharge?: number,
   *   leanBack?: number,
   *   bulletTime?: number,
   *   rewinding?: boolean,
   *   dashAmt?: number,
   *   animPhase?: number,
   *   useExplicitPhase?: boolean,
   *   camPitch?: number,
   *   fwdVel?: number,
   *   rightVel?: number,
   *   jumpCharge?: number,
   *   acroKind?: number,
   *   acroProg?: number,
   *   ragPitch?: number,
   *   ragRoll?: number,
   *   holdingKatana?: boolean,
   *   limbMask?: number,
   *   dead?: boolean,
   * }} state
   * @param {number} dt
   */
  function evaluatePose(state, dt = 0.016) {
    const spdNorm = clamp(state?.speedNorm ?? 0, 0, 1.8);
    const grounded = state?.grounded !== false;
    const sprinting = Boolean(state?.sprinting);
    const holdFlag = Boolean(state?.holdFlag);
    const throwCharge = clamp(state?.throwCharge ?? 0, 0, 1);
    const leanBack = clamp(state?.leanBack ?? 0, 0, 1.2);
    const bulletTime = clamp(state?.bulletTime ?? 0, 0, 1);
    const rewinding = Boolean(state?.rewinding);
    const dashAmt = clamp(state?.dashAmt ?? 0, 0, 1);
    const jumpT = clamp(state?.jumpT ?? 0, 0, 1);
    const camPitch = clamp(Number.isFinite(state?.camPitch) ? /** @type {number} */ (state.camPitch) : 0, -0.85, 0.85);
    const fwdVel = Number.isFinite(state?.fwdVel) ? /** @type {number} */ (state.fwdVel) : 0;
    const rightVel = Number.isFinite(state?.rightVel) ? /** @type {number} */ (state.rightVel) : 0;
    const jumpCharge = grounded ? clamp(Number.isFinite(state?.jumpCharge) ? /** @type {number} */ (state.jumpCharge) : 0, 0, 1) : 0;
    const acroKind = Math.round(Number.isFinite(state?.acroKind) ? /** @type {number} */ (state.acroKind) : 0);
    const acroProg = clamp(Number.isFinite(state?.acroProg) ? /** @type {number} */ (state.acroProg) : 0, 0, 1);
    const ragPitch = Number.isFinite(state?.ragPitch) ? /** @type {number} */ (state.ragPitch) : 0;
    const ragRoll = Number.isFinite(state?.ragRoll) ? /** @type {number} */ (state.ragRoll) : 0;
    const holdingKatana = Boolean(state?.holdingKatana);
    const limbMask = Number.isFinite(state?.limbMask) ? (/** @type {number} */ (state.limbMask) | 0) : 31;
    const dead = Boolean(state?.dead);
    const isRagdoll = acroKind === ACRO_RAGDOLL || dead;
    const isGetup = acroKind === ACRO_GETUP && !dead;
    const isClimb = acroKind === ACRO_CLIMB && !dead;
    const isRoll = acroKind === ACRO_DIVE_ROLL && !dead;
    const suppressLocomotionOverlay = isRagdoll || isGetup || isClimb || isRoll;

    const stepDt = Math.abs(Number.isFinite(dt) ? dt : 0);
    const dir = rewinding || dt < 0 ? -1 : 1;
    const locoDir = dir * (fwdVel < -0.35 ? -1 : 1);
    const smoothRate = state?.useExplicitPhase ? 1.0 : (1 - Math.exp(-12 * Math.max(stepDt, 0.001)));

    const wantWalk = grounded ? clamp((spdNorm - 0.04) / 0.28, 0, 1) * (1 - clamp((spdNorm - 0.56) / 0.30, 0, 1)) : 0;
    const wantRun = grounded ? clamp((spdNorm - 0.42) / 0.38, 0, 1) * (sprinting ? 0.35 : 1.0) : 0;
    const wantSprint = grounded && sprinting ? clamp((spdNorm - 0.42) / 0.38, 0, 1) : 0;
    const wantSneak = grounded
      ? Math.max(
          clamp(bulletTime * 0.26 * (1 - Math.min(1, spdNorm * 0.6)), 0, 0.35),
          jumpCharge * 0.88,
        )
      : 0;
    const wantAir = grounded ? 0 : 1;
    const wantHold = holdFlag && !holdingKatana ? 1 : 0;
    const wantSwordIdle = holdingKatana && !suppressLocomotionOverlay ? 1 : 0;

    if (state?.useExplicitPhase) {
      walkW = wantWalk;
      runW = wantRun;
      sprintW = wantSprint;
      sneakW = wantSneak;
      airW = wantAir;
      holdW = wantHold;
      swordIdleW = wantSwordIdle;
      leanW = leanBack;
      dashW = dashAmt;
      chargeW = throwCharge;
    } else {
      walkW += (wantWalk - walkW) * smoothRate;
      runW += (wantRun - runW) * smoothRate;
      sprintW += (wantSprint - sprintW) * smoothRate;
      sneakW += (wantSneak - sneakW) * smoothRate;
      airW += (wantAir - airW) * (1 - Math.exp(-14 * Math.max(stepDt, 0.001)));
      holdW += (wantHold - holdW) * (1 - Math.exp(-16 * Math.max(stepDt, 0.001)));
      swordIdleW += (wantSwordIdle - swordIdleW) * (1 - Math.exp(-14 * Math.max(stepDt, 0.001)));
      leanW += (leanBack - leanW) * (1 - Math.exp(-11 * Math.max(stepDt, 0.001)));
      dashW += (dashAmt - dashW) * (1 - Math.exp(-18 * Math.max(stepDt, 0.001)));
      chargeW += (throwCharge - chargeW) * (1 - Math.exp(-14 * Math.max(stepDt, 0.001)));
    }

    // Track death clip progression smoothly (and unwind cleanly on rewind/respawn!)
    if (dead) {
      deathPhase = state?.useExplicitPhase && acroProg > 0.01
        ? clamp(acroProg, 0, 1)
        : clamp(deathPhase + stepDt / 1.35, 0, 1);
    } else {
      deathPhase = 0;
    }

    // Advance animation phases (reverses cleanly when rewinding OR walking backward!)
    if (state?.useExplicitPhase && typeof state.animPhase === 'number' && Number.isFinite(state.animPhase)) {
      const pNorm = wrap01(state.animPhase / (Math.PI * 2));
      locoPhase = pNorm;
      idlePhase = wrap01(idlePhase + dir * stepDt * 0.38);
    } else {
      const idleRate = 0.42;
      const locoRate = 0.92 + spdNorm * 0.72 + (sprinting ? 0.25 : 0);
      idlePhase = wrap01(idlePhase + dir * stepDt * idleRate);
      locoPhase = wrap01(locoPhase + locoDir * stepDt * (spdNorm > 0.03 ? locoRate : 0.35));
    }

    // Start from rest pose
    for (let i = 0; i < nCount; i++) {
      const n = rig.nodes[i];
      localT[i * 3] = n.t[0]; localT[i * 3 + 1] = n.t[1]; localT[i * 3 + 2] = n.t[2];
      localR[i * 4] = n.r[0]; localR[i * 4 + 1] = n.r[1]; localR[i * 4 + 2] = n.r[2]; localR[i * 4 + 3] = n.r[3];
      localS[i * 3] = n.s[0]; localS[i * 3 + 1] = n.s[1]; localS[i * 3 + 2] = n.s[2];
    }

    // Base idle -> walk -> jog -> sprint -> crouch blend
    if (clipIdle) sampleClipInto(clipIdle, idlePhase, 1.0);
    if (clipWalk && walkW > 0.005) sampleClipInto(clipWalk, locoPhase, walkW);
    if (clipJog && runW > 0.005) sampleClipInto(clipJog, locoPhase, runW);
    if (clipSprint && sprintW > 0.005) sampleClipInto(clipSprint, locoPhase, sprintW);
    if (sneakW > 0.005) {
      const crouchClip = (spdNorm > 0.15 && clipCrouchFwd) ? clipCrouchFwd : clipCrouchIdle;
      if (crouchClip) sampleClipInto(crouchClip, isUAL ? locoPhase : 0, sneakW);
    }

    // Airborne base clip on UAL (NinjaJump for wall-flips/front-flips, Jump_Loop otherwise)
    if (isUAL && airW > 0.01 && !suppressLocomotionOverlay && acroKind !== ACRO_KICK_FLY) {
      const isNinja = acroKind === ACRO_FRONT_FLIP || acroKind === ACRO_WALL_FLIP || acroKind === ACRO_WALL_RUN;
      const airClip = isNinja ? clipNinjaJump : clipJumpLoop;
      if (airClip) sampleClipInto(airClip, locoPhase, airW * 0.90);
    }

    // 1. Airborne / jump tuck & arm balance (procedural accent on Mixamo, subtle on UAL)
    if (airW > 0.005 && !suppressLocomotionOverlay && !isUAL) {
      const tuck = airW * (0.65 + jumpT * 0.35);
      applyLocalOverlay(nLUpLeg, -0.58 * tuck, 0, -0.06 * airW);
      applyLocalOverlay(nLLeg, 0.92 * tuck, 0, 0);
      applyLocalOverlay(nRUpLeg, 0.24 * tuck, 0, 0.06 * airW);
      applyLocalOverlay(nRLeg, 0.56 * tuck, 0, 0);
      applyLocalOverlay(nLArm, 0.14 * airW, 0, 0.36 * airW);
      applyLocalOverlay(nLForeArm, 0, -0.35 * airW, 0);
      if (holdW < 0.3) {
        applyLocalOverlay(nRArm, 0.12 * airW, 0, -0.32 * airW);
        applyLocalOverlay(nRForeArm, 0, 0.30 * airW, 0);
      }
      applyLocalOverlay(nSpine, 0.12 * airW, 0, 0);
    }

    // 2. Iconic Bullet-Time dodge back-lean (-X rotates spine backward toward -Z)
    if (leanW > 0.005 && !suppressLocomotionOverlay) {
      const totalBack = leanW * 0.72;
      applyLocalOverlay(nSpine, -totalBack * 0.36, 0, 0);
      applyLocalOverlay(nSpine1, -totalBack * 0.34, 0, 0);
      applyLocalOverlay(nSpine2, -totalBack * 0.30, 0, 0);
      applyLocalOverlay(nNeck, totalBack * 0.44, 0, 0);
      applyLocalOverlay(nHead, totalBack * 0.42, 0, 0);
      if (!isUAL) {
        applyLocalOverlay(nLArm, -0.10 * leanW, 0, 0.38 * leanW);
        applyLocalOverlay(nLForeArm, 0, -0.32 * leanW, 0);
        if (holdW < 0.2) {
          applyLocalOverlay(nRArm, -0.10 * leanW, 0, -0.38 * leanW);
          applyLocalOverlay(nRForeArm, 0, 0.32 * leanW, 0);
        }
        if (grounded) {
          applyLocalOverlay(nLUpLeg, -0.22 * leanW, 0, 0);
          applyLocalOverlay(nLLeg, 0.34 * leanW, 0, 0);
          applyLocalOverlay(nRUpLeg, -0.18 * leanW, 0, 0);
          applyLocalOverlay(nRLeg, 0.28 * leanW, 0, 0);
        }
      }
    }

    // 3. Dash burst forward lean
    if (dashW > 0.005 && !suppressLocomotionOverlay) {
      const fwd = dashW * 0.44;
      applyLocalOverlay(nSpine, fwd * 0.42, 0, 0);
      applyLocalOverlay(nSpine1, fwd * 0.32, 0, 0);
      applyLocalOverlay(nSpine2, fwd * 0.26, 0, 0);
      applyLocalOverlay(nNeck, -fwd * 0.35, 0, 0);
      applyLocalOverlay(nHead, -fwd * 0.32, 0, 0);
      if (!isUAL) {
        applyLocalOverlay(nLArm, 0.32 * dashW, -0.25 * dashW, 0.22 * dashW);
        if (holdW < 0.2) {
          applyLocalOverlay(nRArm, 0.32 * dashW, 0.25 * dashW, -0.22 * dashW);
        }
      }
    }

    // 4. Katana ready stance or telekinetic prop-hold pose
    if (swordIdleW > 0.005 && !suppressLocomotionOverlay) {
      if (isUAL && clipSwordIdle) {
        // Full Sword_Idle when standing still; upper-body only when walking/running so legs stay lively!
        const mask = spdNorm > 0.2 ? upperBodyMask : null;
        sampleClipInto(clipSwordIdle, idlePhase, swordIdleW * 0.96, mask);
      } else {
        blendLocalQuat(nRShoulder, Q_TK_SHOULDER, 0.45 * swordIdleW);
        blendLocalQuat(nRArm, Q_KATANA_READY_ARM, 0.88 * swordIdleW);
        blendLocalQuat(nRForeArm, Q_KATANA_READY_ELB, 0.86 * swordIdleW);
        blendLocalQuat(nRHand, Q_KATANA_HAND, 0.90 * swordIdleW);
        applyLocalOverlay(nSpine2, 0.04 * swordIdleW, -0.14 * swordIdleW, 0);
      }
    } else if (holdW > 0.005 && !suppressLocomotionOverlay) {
      if (isUAL && clipSpellIdle) {
        sampleClipInto(clipSpellIdle, idlePhase, holdW * 0.92, upperBodyMask);
        if (chargeW > 0.05) {
          applyLocalOverlay(nSpine2, -0.06 * chargeW, -0.18 * chargeW, 0);
        }
      } else {
        blendLocalQuat(nRShoulder, Q_TK_SHOULDER, holdW * 0.65);
        blendLocalQuat(nRArm, Q_TK_ARM_BASE, holdW * 0.92);
        const elbowY = 0.08 + chargeW * 0.56;
        const qElb = qFromEulerXYZ(0, elbowY, 0);
        blendLocalQuat(nRForeArm, qElb, holdW * 0.90);
        blendLocalQuat(nRHand, Q_TK_HAND, holdW * 0.85);
        applyLocalOverlay(nSpine2, 0, -0.14 * holdW - 0.16 * chargeW, 0);
      }
    }

    // 5. Crouch-charge jump coil (lowers hips in meter/cm space & coils knees/arms)
    if (jumpCharge > 0.005 && !suppressLocomotionOverlay) {
      const jc = jumpCharge;
      if (!isUAL) {
        applyLocalOverlay(nSpine, 0.28 * jc, 0, 0);
        applyLocalOverlay(nSpine1, 0.14 * jc, 0, 0);
        applyLocalOverlay(nNeck, -0.22 * jc, 0, 0);
        applyLocalOverlay(nHead, -0.18 * jc, 0, 0);
        applyLocalOverlay(nLUpLeg, -0.66 * jc, 0, -0.08 * jc);
        applyLocalOverlay(nLLeg, 1.06 * jc, 0, 0);
        applyLocalOverlay(nRUpLeg, -0.66 * jc, 0, 0.08 * jc);
        applyLocalOverlay(nRLeg, 1.06 * jc, 0, 0);
        if (holdW < 0.25) {
          applyLocalOverlay(nLArm, 0.36 * jc, 0, 0.24 * jc);
          applyLocalOverlay(nLForeArm, 0, -0.78 * jc, 0);
          applyLocalOverlay(nRArm, 0.36 * jc, 0, -0.24 * jc);
          applyLocalOverlay(nRForeArm, 0, 0.78 * jc, 0);
        }
      }
      shiftHipsY(-jc * 0.22);
    }

    // 6. Subtle strafe hip/torso tilt on rightVel
    if (Math.abs(rightVel) > 0.15 && acroKind === 0) {
      const strafeNorm = clamp(rightVel / 6.0, -1, 1);
      applyLocalOverlay(nSpine, 0, 0, strafeNorm * 0.08);
      applyLocalOverlay(nSpine1, 0, 0, strafeNorm * 0.06);
    }

    // 7. Vertical mouse-aim pitch tracking on Spine2 / Neck / Head
    const isTuckedFlip = acroKind === ACRO_FRONT_FLIP || acroKind === ACRO_WALL_FLIP || isRoll || suppressLocomotionOverlay;
    if (!isTuckedFlip && Math.abs(camPitch) > 0.005) {
      const aimPitch = clamp(camPitch, -0.68, 0.68);
      applyLocalOverlay(nSpine2, -aimPitch * 0.22, 0, 0);
      applyLocalOverlay(nNeck, -aimPitch * 0.30, 0, 0);
      applyLocalOverlay(nHead, -aimPitch * 0.36, 0, 0);
    }

    // 8. Acrobatic, Martial Arts, Death, Ragdoll, Get-Up & Ladder-Climb overlays (0..12)
    if (dead && isUAL && clipDeath) {
      // Sample studio Death01 clip (settled flat on the ground) + faint limp ragdoll slump
      sampleClipInto(clipDeath, deathPhase, 1.0, null, true);
    } else if (acroKind > 0) {
      const env = Math.sin(acroProg * Math.PI);
      const snap = clamp(Math.sin(Math.pow(acroProg, 0.55) * Math.PI), 0, 1);

      if (acroKind === ACRO_DIVE_ROLL && isUAL && clipRoll) {
        // Real studio forward combat roll (clamped XZ keeps Neo glued to collider)
        sampleClipInto(clipRoll, acroProg, 1.0, null, true);
      } else if (acroKind === ACRO_FRONT_FLIP || acroKind === ACRO_WALL_FLIP || acroKind === ACRO_DIVE_ROLL) {
        if (isUAL && clipNinjaJump) {
          sampleClipInto(clipNinjaJump, acroProg, 0.90);
        } else {
          const tuck = 0.45 + 0.55 * env;
          applyLocalOverlay(nSpine, 0.28 * tuck, 0, 0);
          applyLocalOverlay(nSpine1, 0.26 * tuck, 0, 0);
          applyLocalOverlay(nNeck, 0.18 * tuck, 0, 0);
          applyLocalOverlay(nLUpLeg, -1.22 * tuck, 0, -0.10 * tuck);
          applyLocalOverlay(nLLeg, 1.82 * tuck, 0, 0);
          applyLocalOverlay(nRUpLeg, -1.22 * tuck, 0, 0.10 * tuck);
          applyLocalOverlay(nRLeg, 1.82 * tuck, 0, 0);
          blendLocalQuat(nLArm, Q_GUARD_L_ARM, tuck * 0.85);
          blendLocalQuat(nLForeArm, Q_GUARD_L_ELB, tuck * 0.85);
          blendLocalQuat(nRArm, Q_GUARD_R_ARM, tuck * 0.85);
          blendLocalQuat(nRForeArm, Q_GUARD_R_ELB, tuck * 0.85);
        }
      } else if (acroKind === ACRO_WALL_RUN) {
        const cyc = Math.sin(acroProg * Math.PI * 6.0);
        if (isUAL && clipSprint) {
          sampleClipInto(clipSprint, acroProg * 2.5, 0.95);
        } else {
          applyLocalOverlay(nSpine, 0.20, 0, 0);
          applyLocalOverlay(nSpine1, 0.14, 0, 0);
          applyLocalOverlay(nLUpLeg, -0.68 - cyc * 0.52, 0, 0);
          applyLocalOverlay(nLLeg, 0.95 + Math.max(0, cyc) * 0.48, 0, 0);
          applyLocalOverlay(nRUpLeg, -0.68 + cyc * 0.52, 0, 0);
          applyLocalOverlay(nRLeg, 0.95 + Math.max(0, -cyc) * 0.48, 0, 0);
          applyLocalOverlay(nLArm, cyc * 0.55, 0, 0.26);
          applyLocalOverlay(nLForeArm, 0, -1.05, 0);
          applyLocalOverlay(nRArm, -cyc * 0.55, 0, -0.26);
          applyLocalOverlay(nRForeArm, 0, 1.05, 0);
        }
      } else if (acroKind === ACRO_PUNCH_L) {
        if (isUAL) {
          const atkClip = holdingKatana ? clipSwordA : clipPunchJab;
          const mask = spdNorm > 0.2 ? upperBodyMask : null;
          if (atkClip) sampleClipInto(atkClip, acroProg, 0.98, mask, true);
        } else if (holdingKatana) {
          const sweep = acroProg * acroProg * (3 - 2 * acroProg);
          const twist = (-0.28 + sweep * 0.64) * snap;
          applyLocalOverlay(nSpine1, 0.08 * snap, twist * 0.65, 0);
          applyLocalOverlay(nSpine2, 0.10 * snap, twist, 0);
          applyLocalOverlay(nHead, 0, -twist * 0.65, 0);
          qSlerpInto(
            tmpQ2, 0,
            Q_SLASH_D_START[0], Q_SLASH_D_START[1], Q_SLASH_D_START[2], Q_SLASH_D_START[3],
            Q_SLASH_D_END[0], Q_SLASH_D_END[1], Q_SLASH_D_END[2], Q_SLASH_D_END[3],
            sweep,
          );
          blendLocalQuat(nRShoulder, Q_PUNCH_R_SHOULDER, snap * 0.72);
          blendLocalQuat(nRArm, tmpQ2, 0.98 * (0.35 + 0.65 * snap));
          blendLocalQuat(nRForeArm, Q_SLASH_ELB, snap * 0.92);
          blendLocalQuat(nRHand, Q_KATANA_HAND, 0.95);
          blendLocalQuat(nLArm, Q_GUARD_L_ARM, snap * 0.78);
          blendLocalQuat(nLForeArm, Q_GUARD_L_ELB, snap * 0.80);
        } else {
          applyLocalOverlay(nSpine1, 0.08 * snap, -0.18 * snap, 0);
          applyLocalOverlay(nSpine2, 0.06 * snap, -0.26 * snap, 0);
          applyLocalOverlay(nHead, 0, 0.24 * snap, 0);
          blendLocalQuat(nLShoulder, Q_PUNCH_L_SHOULDER, snap * 0.88);
          blendLocalQuat(nLArm, Q_PUNCH_L_ARM, snap * 0.98);
          blendLocalQuat(nLForeArm, Q_PUNCH_L_ELB, snap * 0.98);
          blendLocalQuat(nRArm, Q_GUARD_R_ARM, snap * 0.88);
          blendLocalQuat(nRForeArm, Q_GUARD_R_ELB, snap * 0.90);
          if (grounded && spdNorm < 0.25) {
            applyLocalOverlay(nLUpLeg, -0.24 * snap, 0, 0);
            applyLocalOverlay(nLLeg, 0.34 * snap, 0, 0);
          }
        }
      } else if (acroKind === ACRO_PUNCH_R) {
        if (isUAL) {
          const atkClip = holdingKatana ? clipSwordB : clipPunchCross;
          const mask = spdNorm > 0.2 ? upperBodyMask : null;
          if (atkClip) sampleClipInto(atkClip, acroProg, 0.98, mask, true);
        } else if (holdingKatana) {
          const sweep = acroProg * acroProg * (3 - 2 * acroProg);
          const twist = (0.34 - sweep * 0.70) * snap;
          applyLocalOverlay(nSpine1, 0.06 * snap, twist * 0.65, 0);
          applyLocalOverlay(nSpine2, 0.08 * snap, twist, 0);
          applyLocalOverlay(nHead, 0, -twist * 0.70, 0);
          qSlerpInto(
            tmpQ2, 0,
            Q_SLASH_H_START[0], Q_SLASH_H_START[1], Q_SLASH_H_START[2], Q_SLASH_H_START[3],
            Q_SLASH_H_END[0], Q_SLASH_H_END[1], Q_SLASH_H_END[2], Q_SLASH_H_END[3],
            sweep,
          );
          blendLocalQuat(nRShoulder, Q_PUNCH_R_SHOULDER, snap * 0.82);
          blendLocalQuat(nRArm, tmpQ2, 0.98 * (0.35 + 0.65 * snap));
          blendLocalQuat(nRForeArm, Q_SLASH_ELB, snap * 0.95);
          blendLocalQuat(nRHand, Q_KATANA_HAND, 0.95);
          blendLocalQuat(nLArm, Q_GUARD_L_ARM, snap * 0.82);
          blendLocalQuat(nLForeArm, Q_GUARD_L_ELB, snap * 0.84);
        } else {
          applyLocalOverlay(nSpine1, 0.10 * snap, 0.22 * snap, 0);
          applyLocalOverlay(nSpine2, 0.08 * snap, 0.32 * snap, 0);
          applyLocalOverlay(nHead, 0, -0.28 * snap, 0);
          blendLocalQuat(nRShoulder, Q_PUNCH_R_SHOULDER, snap * 0.90);
          blendLocalQuat(nRArm, Q_PUNCH_R_ARM, snap * 0.98);
          blendLocalQuat(nRForeArm, Q_PUNCH_R_ELB, snap * 0.98);
          blendLocalQuat(nLArm, Q_GUARD_L_ARM, snap * 0.88);
          blendLocalQuat(nLForeArm, Q_GUARD_L_ELB, snap * 0.90);
          if (grounded && spdNorm < 0.25) {
            applyLocalOverlay(nRUpLeg, -0.26 * snap, 0, 0);
            applyLocalOverlay(nRLeg, 0.32 * snap, 0, 0);
          }
        }
      } else if (acroKind === ACRO_UPPERCUT) {
        if (isUAL) {
          const atkClip = holdingKatana ? clipSwordC : clipMeleeHook;
          const mask = spdNorm > 0.2 ? upperBodyMask : null;
          if (atkClip) sampleClipInto(atkClip, acroProg, 0.98, mask, true);
        } else if (holdingKatana) {
          const sweep = acroProg * acroProg * (3 - 2 * acroProg);
          const pitchArc = (0.18 - sweep * 0.38) * snap;
          applyLocalOverlay(nSpine1, pitchArc * 0.65, (0.26 - sweep * 0.42) * snap, 0);
          applyLocalOverlay(nSpine2, pitchArc, (0.30 - sweep * 0.48) * snap, 0);
          applyLocalOverlay(nHead, -pitchArc * 0.7, -0.18 * snap, 0);
          qSlerpInto(
            tmpQ2, 0,
            Q_SLASH_U_START[0], Q_SLASH_U_START[1], Q_SLASH_U_START[2], Q_SLASH_U_START[3],
            Q_SLASH_U_END[0], Q_SLASH_U_END[1], Q_SLASH_U_END[2], Q_SLASH_U_END[3],
            sweep,
          );
          blendLocalQuat(nRShoulder, Q_PUNCH_R_SHOULDER, snap * 0.88);
          blendLocalQuat(nRArm, tmpQ2, 0.98 * (0.35 + 0.65 * snap));
          blendLocalQuat(nRForeArm, Q_SLASH_ELB, snap * 0.88);
          blendLocalQuat(nRHand, Q_KATANA_HAND, 0.95);
          blendLocalQuat(nLArm, Q_GUARD_L_ARM, snap * 0.84);
          blendLocalQuat(nLForeArm, Q_GUARD_L_ELB, snap * 0.86);
        } else {
          applyLocalOverlay(nSpine1, -0.14 * snap, 0.24 * snap, 0);
          applyLocalOverlay(nSpine2, -0.16 * snap, 0.28 * snap, 0);
          applyLocalOverlay(nHead, 0.16 * snap, -0.24 * snap, 0);
          blendLocalQuat(nRShoulder, Q_PUNCH_R_SHOULDER, snap * 0.92);
          blendLocalQuat(nRArm, Q_UPPERCUT_R_ARM, snap * 0.98);
          blendLocalQuat(nRForeArm, Q_UPPERCUT_R_ELB, snap * 0.96);
          blendLocalQuat(nLArm, Q_GUARD_L_ARM, snap * 0.90);
          blendLocalQuat(nLForeArm, Q_GUARD_L_ELB, snap * 0.92);
          if (grounded && spdNorm < 0.25) {
            applyLocalOverlay(nRUpLeg, -0.46 * snap, 0, 0);
            applyLocalOverlay(nRLeg, 0.62 * snap, 0, 0);
            shiftHipsY(snap * 0.08);
          }
        }
      } else if (acroKind === ACRO_KICK_SPIN || acroKind === ACRO_KICK_FLY) {
        // Iconic Matrix martial-arts kick: high right leg extended straight FORWARD (+Z), torso counterbalances
        const isFly = acroKind === ACRO_KICK_FLY;
        applyLocalOverlay(nSpine, -0.18 * snap, isFly ? 0.18 * snap : -0.16 * snap, 0);
        applyLocalOverlay(nSpine1, -0.14 * snap, isFly ? 0.14 * snap : -0.14 * snap, 0);
        applyLocalOverlay(nSpine2, -0.10 * snap, 0, 0);
        applyLocalOverlay(nNeck, 0.22 * snap, 0, 0);
        applyLocalOverlay(nHead, 0.18 * snap, 0, 0);

        if (isUAL) {
          // Verified in Node on neo_rig.glb: thigh_r local Y points DOWN (-Y) under pelvis,
          // so rotX(-1.75) swings foot_r straight FORWARD (+Z ~ +0.75m, y ~ +0.80m, waist/chest height)!
          if (nHips >= 0) blendLocalQuat(nHips, rig.nodes[nHips].r, snap * 0.80);
          if (nRUpLeg >= 0) blendLocalQuat(nRUpLeg, rig.nodes[nRUpLeg].r, snap * 0.96);
          applyLocalOverlay(nRUpLeg, -1.75 * snap, 0, 0.06 * snap);
          blendLocalQuat(nRLeg, Q_IDENTITY, snap * 0.96);
          if (isFly) {
            if (nLUpLeg >= 0) blendLocalQuat(nLUpLeg, rig.nodes[nLUpLeg].r, snap * 0.85);
            applyLocalOverlay(nLUpLeg, -0.92 * snap, 0, -0.12 * snap);
            applyLocalOverlay(nLLeg, 1.48 * snap, 0, 0);
          } else {
            if (nLUpLeg >= 0) blendLocalQuat(nLUpLeg, rig.nodes[nLUpLeg].r, snap * 0.65);
            applyLocalOverlay(nLUpLeg, 0.12 * snap, 0, -0.08 * snap);
            blendLocalQuat(nLLeg, Q_IDENTITY, snap * 0.70);
          }
        } else {
          // Legacy Mixamo fallback
          applyLocalOverlay(nRUpLeg, -1.45 * snap, 0, 0.22 * snap);
          blendLocalQuat(nRLeg, Q_IDENTITY, snap * 0.92);
          applyLocalOverlay(nRLeg, 0.05 * snap, 0, 0);
          if (isFly) {
            applyLocalOverlay(nLUpLeg, -0.92 * snap, 0, -0.14 * snap);
            applyLocalOverlay(nLLeg, 1.48 * snap, 0, 0);
          } else {
            applyLocalOverlay(nLUpLeg, -0.18 * snap, 0, -0.10 * snap);
            applyLocalOverlay(nLLeg, 0.24 * snap, 0, 0);
          }
        }
        // Arms flared for martial-arts balance
        applyLocalOverlay(nLArm, -0.16 * snap, 0, 0.56 * snap);
        applyLocalOverlay(nLForeArm, 0, -0.72 * snap, 0);
        if (holdW < 0.25 && !holdingKatana) {
          applyLocalOverlay(nRArm, 0.12 * snap, 0, -0.44 * snap);
          applyLocalOverlay(nRForeArm, 0, 0.65 * snap, 0);
        }
      } else if (acroKind === ACRO_RAGDOLL) {
        // Limp, splayed-out ragdoll limbs oscillating subtly with tumble phase
        const rSpd = clamp(Number.isFinite(state?.speed) ? /** @type {number} */ (state.speed) : spdNorm * 8, 0, 14);
        const tumbleAmp = 0.14 + clamp(rSpd / 10, 0, 1) * 0.22;
        const oscA = Math.sin(ragPitch * 1.35 + ragRoll * 0.95);
        const oscB = Math.cos(ragPitch * 0.92 - ragRoll * 1.28);

        applyLocalOverlay(nSpine, -0.18 + oscA * tumbleAmp * 0.6, oscB * tumbleAmp * 0.5, oscA * tumbleAmp * 0.45);
        applyLocalOverlay(nSpine1, -0.14 + oscB * tumbleAmp * 0.5, -oscA * tumbleAmp * 0.4, oscB * tumbleAmp * 0.4);
        applyLocalOverlay(nSpine2, -0.10 + oscA * tumbleAmp * 0.4, oscB * tumbleAmp * 0.3, 0);
        applyLocalOverlay(nNeck, 0.24 - oscB * tumbleAmp * 0.7, oscA * tumbleAmp * 0.55, oscB * tumbleAmp * 0.45);
        applyLocalOverlay(nHead, 0.20 + oscA * tumbleAmp * 0.65, -oscB * tumbleAmp * 0.5, -oscA * tumbleAmp * 0.35);

        blendLocalQuat(nLArm, Q_IDENTITY, isUAL ? 0.35 : 0.72);
        blendLocalQuat(nRArm, Q_IDENTITY, isUAL ? 0.35 : 0.72);
        applyLocalOverlay(nLArm, 0.22 + oscA * tumbleAmp, -0.35 + oscB * tumbleAmp * 1.1, 0.42 + oscA * tumbleAmp * 0.8);
        applyLocalOverlay(nLForeArm, 0, -0.68 - Math.abs(oscB) * tumbleAmp * 0.9, 0);
        applyLocalOverlay(nRArm, -0.18 + oscB * tumbleAmp, 0.42 + oscA * tumbleAmp * 1.1, -0.38 + oscB * tumbleAmp * 0.8);
        applyLocalOverlay(nRForeArm, 0, 0.74 + Math.abs(oscA) * tumbleAmp * 0.9, 0);

        applyLocalOverlay(nLUpLeg, -0.32 + oscB * tumbleAmp * 0.9, -0.22, -0.34 - Math.abs(oscA) * 0.14);
        applyLocalOverlay(nLLeg, 0.58 + Math.max(0, oscA) * tumbleAmp * 1.1, 0, 0);
        applyLocalOverlay(nRUpLeg, -0.12 - oscA * tumbleAmp * 0.9, 0.24, 0.36 + Math.abs(oscB) * 0.14);
        applyLocalOverlay(nRLeg, 0.66 + Math.max(0, -oscB) * tumbleAmp * 1.1, 0, 0);

        shiftHipsY(-0.20);
      } else if (acroKind === ACRO_GETUP) {
        if (isUAL && clipLayToIdle) {
          sampleClipInto(clipLayToIdle, acroProg, 1.0, null, true);
        } else {
          const sp = acroProg * acroProg * (3 - 2 * acroProg);
          const down = 1 - sp;
          const pushPhase = Math.sin(clamp(acroProg / 0.55, 0, 1) * Math.PI);

          applyLocalOverlay(nSpine, 0.68 * down, 0.12 * pushPhase, 0);
          applyLocalOverlay(nSpine1, 0.38 * down, 0, 0);
          applyLocalOverlay(nSpine2, 0.18 * down, 0, 0);
          applyLocalOverlay(nNeck, -0.42 * down, 0, 0);
          applyLocalOverlay(nHead, -0.36 * down, 0, 0);

          blendLocalQuat(nLArm, Q_GUARD_L_ARM, sp * 0.55);
          applyLocalOverlay(nLArm, 0.35 * down, -0.82 * down, 0.18 * down);
          applyLocalOverlay(nLForeArm, 0, -0.62 * down - 0.35 * pushPhase, 0);
          blendLocalQuat(nRArm, Q_GUARD_R_ARM, sp * 0.55);
          applyLocalOverlay(nRArm, 0.35 * down, 0.82 * down, -0.18 * down);
          applyLocalOverlay(nRForeArm, 0, 0.62 * down + 0.35 * pushPhase, 0);

          applyLocalOverlay(nLUpLeg, -1.32 * down, 0, -0.10 * down);
          applyLocalOverlay(nLLeg, 1.56 * down, 0, 0);
          applyLocalOverlay(nRUpLeg, -0.48 * down, 0, 0.10 * down);
          applyLocalOverlay(nRLeg, 1.38 * down, 0, 0);

          shiftHipsY(-0.42 * down);
        }
      } else if (acroKind === ACRO_CLIMB) {
        const climbPh = typeof state?.animPhase === 'number' && Number.isFinite(state.animPhase)
          ? state.animPhase
          : locoPhase * Math.PI * 2;
        if (isUAL && clipClimb) {
          sampleClipInto(clipClimb, wrap01(climbPh / (Math.PI * 2)), 1.0);
        } else {
          const cSin = Math.sin(climbPh);
          const cCos = Math.cos(climbPh);
          const lArmReach = 0.5 + 0.5 * cSin;
          const rArmReach = 0.5 - 0.5 * cSin;
          const lLegLift = 0.5 - 0.5 * cSin;
          const rLegLift = 0.5 + 0.5 * cSin;

          applyLocalOverlay(nSpine, 0.16, cSin * 0.08, cCos * 0.04);
          applyLocalOverlay(nSpine1, 0.12, cSin * 0.06, 0);
          applyLocalOverlay(nNeck, -0.22, 0, 0);
          applyLocalOverlay(nHead, -0.18, 0, 0);

          blendLocalQuat(nLArm, Q_IDENTITY, 0.85);
          blendLocalQuat(nRArm, Q_IDENTITY, 0.85);
          applyLocalOverlay(nLArm, 0.08, -1.05 - lArmReach * 0.25, 0.22 + lArmReach * 0.92);
          applyLocalOverlay(nLForeArm, 0, -0.45 - (1 - lArmReach) * 0.92, 0);
          applyLocalOverlay(nRArm, 0.08, 1.05 + rArmReach * 0.25, -0.22 - rArmReach * 0.92);
          applyLocalOverlay(nRForeArm, 0, 0.45 + (1 - rArmReach) * 0.92, 0);

          applyLocalOverlay(nLUpLeg, -0.35 - lLegLift * 0.95, 0, -0.06);
          applyLocalOverlay(nLLeg, 0.52 + lLegLift * 0.88, 0, 0);
          applyLocalOverlay(nRUpLeg, -0.35 - rLegLift * 0.95, 0, 0.06);
          applyLocalOverlay(nRLeg, 0.52 + rLegLift * 0.88, 0, 0);
        }
      }
    }

    // Keep hips slightly grounded when bullet-time dodging
    if (grounded && leanW > 0.01 && !suppressLocomotionOverlay) {
      shiftHipsY(-leanW * 0.12);
    }

    // Compute world matrices top-down
    for (let k = 0; k < nCount; k++) {
      const i = rig.topoOrder[k];
      const p = rig.nodes[i].parent;
      mat4FromTRSInto(tmpMat, 0, localT, i * 3, localR, i * 4, localS, i * 3);
      if (p >= 0) {
        mat4MulInto(worldMats, i * 16, worldMats, p * 16, tmpMat, 0);
      } else {
        worldMats.set(tmpMat, i * 16);
      }
    }

    // Output skinning matrices: world[jointNode] * inverseBindMatrix[j]
    for (let j = 0; j < jCount; j++) {
      mat4MulInto(jointMatrices, j * 16, worldMats, rig.jointNodes[j] * 16, rig.inverseBindMatrices, j * 16);
    }

    // GPU Joint-Collapse Dismemberment: for each cleared bit in limbMask, collapse subtree joints
    // to a degenerate zero-scale translation matrix at the parent stump world position!
    if ((limbMask & 31) !== 31 && Array.isArray(rig.limbSubtrees)) {
      for (let s = 0; s < rig.limbSubtrees.length; s++) {
        const sub = rig.limbSubtrees[s];
        if ((limbMask & sub.bit) !== 0) continue;
        const stumpNode = nodeOf(sub.stumpJoint);
        const sOff = stumpNode >= 0 ? stumpNode * 16 : 0;
        const sx = stumpNode >= 0 ? worldMats[sOff + 12] : 0;
        const sy = stumpNode >= 0 ? worldMats[sOff + 13] : 0;
        const sz = stumpNode >= 0 ? worldMats[sOff + 14] : 0;
        for (let k = 0; k < sub.joints.length; k++) {
          const jo = sub.joints[k] * 16;
          jointMatrices[jo]      = 0; jointMatrices[jo + 1]  = 0; jointMatrices[jo + 2]  = 0; jointMatrices[jo + 3]  = 0;
          jointMatrices[jo + 4]  = 0; jointMatrices[jo + 5]  = 0; jointMatrices[jo + 6]  = 0; jointMatrices[jo + 7]  = 0;
          jointMatrices[jo + 8]  = 0; jointMatrices[jo + 9]  = 0; jointMatrices[jo + 10] = 0; jointMatrices[jo + 11] = 0;
          jointMatrices[jo + 12] = sx;
          jointMatrices[jo + 13] = sy;
          jointMatrices[jo + 14] = sz;
          jointMatrices[jo + 15] = 1;
        }
      }
    }

    // Guard against any non-finite values propagating to GPU uniform buffers
    for (let i = 0; i < jointMatrices.length; i++) {
      if (!Number.isFinite(jointMatrices[i])) jointMatrices[i] = (i % 16) % 5 === 0 ? 1 : 0;
    }

    // Clean meter-scale orthonormal attachment matrices
    if (nHead >= 0) extractOrthonormalMat4(headMatrix, worldMats, nHead * 16);
    if (nHips >= 0) extractOrthonormalMat4(hipsMatrix, worldMats, nHips * 16);
    if (nSpine2 >= 0) extractOrthonormalMat4(spineMatrix, worldMats, nSpine2 * 16);
    if (nRHand >= 0) extractOrthonormalMat4(rightHandMatrix, worldMats, nRHand * 16);

    return { jointMatrices, headMatrix, hipsMatrix, spineMatrix, rightHandMatrix, worldMats, isUAL };
  }

  return {
    jointMatrices,
    headMatrix,
    hipsMatrix,
    spineMatrix,
    rightHandMatrix,
    isUAL,
    evaluatePose,
    getPhases: () => ({ idlePhase, locoPhase, deathPhase }),
  };
}
