// Full-viewport WebGPU arterial blood flow renderer.
// Moody dark blood-red palette, 3-layer optical DoF, zoom & pan, 360-degree flow rotation,
// and offscreen optical edge-blur + vignette fade + hero text contrast scrim post-process.
// Exact aspect-preserving world <-> screen projection matching WGSL clip space.

export const DOMAIN_HALF_X = 1.38;
export const DOMAIN_HALF_Y = 0.78;
export const CELL_STRIDE = 12;
export const MAX_TOTAL_CELLS = 1000000;
export const DEFAULT_CELL_COUNT = 50000;
export const MAX_CELL_CAPACITY = 20000;
export const MIN_ZOOM = 1.0;

/**
 * Compute proportional domain scale factor for total cell count.
 * @param {number} totalCells
 */
export function computeDomainScale(totalCells) {
  const n = Number(totalCells) || 5000;
  return n <= 5000 ? 1.0 : Math.sqrt(n / 5000);
}

/**
 * Compute comfortable default zoom for a given domain scale.
 * @param {number} [scale=1.0]
 */
export function defaultZoomForScale(scale = 1.0) {
  return 1.65 * Math.max(1.0, Number(scale) || 1.0);
}

/**
 * Compute maximum zoom for a given domain scale.
 * @param {number} [scale=1.0]
 */
export function maxZoomForScale(scale = 1.0) {
  return 5.0 * Math.max(1.0, Number(scale) || 1.0);
}

export const DEFAULT_ZOOM = defaultZoomForScale(computeDomainScale(DEFAULT_CELL_COUNT));
export const MAX_ZOOM = maxZoomForScale(computeDomainScale(MAX_TOTAL_CELLS));

/**
 * Clamp camera zoom to supported bounds for the current domain scale.
 * @param {number} zoom
 * @param {number} [domainScale=1.0]
 */
export function clampZoom(zoom, domainScale = 1.0) {
  const s = Math.max(1.0, Number(domainScale) || 1.0);
  const maxZ = maxZoomForScale(s);
  const z = Number(zoom);
  if (!Number.isFinite(z)) return defaultZoomForScale(s);
  return z < MIN_ZOOM ? MIN_ZOOM : z > maxZ ? maxZ : z;
}

/**
 * Clamp pan center cleanly so zoomed views stay strictly inside full-bleed safe bounds.
 * @param {number} panX
 * @param {number} panY
 * @param {number} width
 * @param {number} height
 * @param {number} [zoom=DEFAULT_ZOOM]
 * @param {number} [domainScale=1.0]
 */
export function clampPan(panX, panY, width, height, zoom = DEFAULT_ZOOM, domainScale = 1.0) {
  const s = Math.max(1.0, Number(domainScale) || 1.0);
  const vt = computeViewTransform(width, height, zoom, 0, 0, s);
  const maxX = Math.max(0, DOMAIN_HALF_X * s * 0.94 - vt.halfX);
  const maxY = Math.max(0, DOMAIN_HALF_Y * s * 0.92 - vt.halfY);
  const x = Number.isFinite(panX) ? panX : 0;
  const y = Number.isFinite(panY) ? panY : 0;
  return {
    x: x < -maxX ? -maxX : x > maxX ? maxX : x,
    y: y < -maxY ? -maxY : y > maxY ? maxY : y,
  };
}

/**
 * Compute exact world <-> screen transform matching the WGSL shader clip space.
 * Zoom and pan (panX, panY) are identical across bg, cell, pick, and reticle.
 * At zoom = 1.0, both halfX <= safeHalfX and halfY <= safeHalfY at every aspect ratio.
 * @param {number} width  CSS pixel width
 * @param {number} height CSS pixel height
 * @param {number} [zoom=DEFAULT_ZOOM] Camera zoom multiplier
 * @param {number} [panX=0] Camera center X in world space
 * @param {number} [panY=0] Camera center Y in world space
 * @param {number} [domainScale=1.0] Domain scale multiplier
 */
export function computeViewTransform(width, height, zoom = DEFAULT_ZOOM, panX = 0, panY = 0, domainScale = 1.0) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const s = Math.max(1.0, Number(domainScale) || 1.0);
  const safeHalfX = DOMAIN_HALF_X * s * 0.94;
  const safeHalfY = DOMAIN_HALF_Y * s * 0.92;
  const aspect = w / h;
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

  const z = clampZoom(zoom, s);
  const halfX = baseHalfX / z;
  const halfY = baseHalfY / z;
  const cx = Number.isFinite(panX) ? panX : 0;
  const cy = Number.isFinite(panY) ? panY : 0;
  const pxPerWorld = h / (halfY * 2.0);

  return {
    width: w,
    height: h,
    baseHalfX,
    baseHalfY,
    halfX,
    halfY,
    zoom: z,
    panX: cx,
    panY: cy,
    domainScale: s,
    scale: pxPerWorld,
    worldToScreen(wx, wy) {
      const ndcX = (wx - cx) / halfX;
      const ndcY = (wy - cy) / halfY;
      return {
        x: (ndcX * 0.5 + 0.5) * w,
        y: (0.5 - ndcY * 0.5) * h,
      };
    },
    screenToWorld(sx, sy) {
      return {
        x: cx + ((sx / w) * 2.0 - 1.0) * halfX,
        y: cy + (1.0 - (sy / h) * 2.0) * halfY,
      };
    },
    radiusToPx(r) {
      return r * pxPerWorld;
    },
  };
}

const ARTERY_BG_WGSL = /* wgsl */ `
struct BgUniforms {
  u0: vec4<f32>, // halfX, halfY, simTime, systoleWave
  u1: vec4<f32>, // heartPhase, pressureMmhg, avgSpeed, viewW
  u2: vec4<f32>, // viewH, pulseStrength, pausedFlag, domainHalfY
  u3: vec4<f32>, // panX, panY, flowAngleRad, zoom
};

@group(0) @binding(0) var<uniform> bgU: BgUniforms;

struct BgVert {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) ndcPt: vec2<f32>,
};

@vertex
fn vs_bg(@builtin(vertex_index) vid: u32) -> BgVert {
  var triPts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  let pt = triPts[vid];
  var vRes: BgVert;
  vRes.clipPt = vec4<f32>(pt, 0.0, 1.0);
  vRes.ndcPt = pt;
  return vRes;
}

fn bgHash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(123.34, 456.21));
  q = q + dot(q, q + 45.32);
  return fract(q.x * q.y);
}

@fragment
fn fs_bg(frag: BgVert) -> @location(0) vec4<f32> {
  let halfX = bgU.u0.x;
  let halfY = bgU.u0.y;
  let simTime = bgU.u0.z;
  let sysWave = clamp(bgU.u0.w, 0.0, 1.6);
  let heartPhase = bgU.u1.x;
  let avgSpeed = bgU.u1.z;
  let pulseStr = clamp(bgU.u2.y, 0.2, 3.0);
  let domHalfY = bgU.u2.w;
  let panX = bgU.u3.x;
  let panY = bgU.u3.y;
  let flowAng = bgU.u3.z;

  let worldPt = vec2<f32>(panX + frag.ndcPt.x * halfX, panY + frag.ndcPt.y * halfY);

  // Rotate lumen frame by flowAngleRad (0..360 deg)
  let angCos = cos(flowAng);
  let angSin = sin(flowAng);
  let flowU = worldPt.x * angCos + worldPt.y * angSin;
  let flowV = -worldPt.x * angSin + worldPt.y * angCos;

  let flowRate = 0.44 + avgSpeed * 0.24 + sysWave * 0.36;
  let flowShift = simTime * flowRate;

  // Undulating endothelial lateral walls aligned to rotated flow direction
  let vScale = max(domHalfY / 0.78, 1.0);
  let uNorm = flowU / vScale;
  let vNorm = flowV / vScale;
  let detailFade = 1.0 - smoothstep(0.85, 2.8, halfY);
  let invWaveSpread = 1.0 / (vScale * vScale);
  let pulseExpand = 1.0 + 0.032 * sysWave * clamp(pulseStr * 0.65, 0.3, 1.35);
  let wallRippleA = sin(uNorm * 3.1 - flowShift * 2.2 / vScale) * 0.024 * vScale * (0.25 + 0.75 * detailFade);
  let wallRippleB = cos(uNorm * 7.4 - flowShift * 3.9 / vScale + 1.3) * 0.010 * vScale * detailFade;
  let spanRef = mix(domHalfY, 1.06 * vScale, abs(angSin) * 0.55);
  let topWall = spanRef * pulseExpand + wallRippleA + wallRippleB - 0.055 * vScale;
  let botWall = -spanRef * pulseExpand + wallRippleA * 0.85 - wallRippleB + 0.055 * vScale;

  let topDist = topWall - flowV;
  let botDist = flowV - botWall;
  let wallDist = min(topDist, botDist);
  let wallDistNorm = wallDist / vScale;

  // Deep moody arterial void palette: #030001 -> #0b0103 -> #1a0205 -> #2a0308
  let absNormV = clamp(abs(flowV) / max(spanRef, 0.1), 0.0, 1.5);
  let axisGlow = exp(-absNormV * absNormV * 2.15);
  let voidCol = vec3<f32>(0.012, 0.000, 0.004);
  let darkPlasma = vec3<f32>(0.043, 0.004, 0.012);
  let midPlasma = vec3<f32>(0.102, 0.008, 0.020);
  let corePlasma = vec3<f32>(0.165, 0.012, 0.031);

  var baseBg = mix(voidCol, darkPlasma, smoothstep(1.18, 0.32, absNormV));
  baseBg = mix(baseBg, midPlasma, axisGlow * 0.78);
  baseBg = mix(baseBg, corePlasma, axisGlow * (0.28 + 0.32 * sysWave));

  // Clearly visible traveling systolic surge wave pulsing across center lumen
  let waveCenter = mix(-1.95 * vScale, 1.95 * vScale, fract(heartPhase));
  let waveDx = flowU - waveCenter;
  let waveTight = exp(-(waveDx * waveDx) * 3.4 * invWaveSpread);
  let waveHalo = exp(-(waveDx * waveDx) * 0.92 * invWaveSpread);
  let waveDrive = (0.34 + 0.66 * clamp(sysWave, 0.0, 1.35)) * clamp(pulseStr * 0.75, 0.35, 1.45);
  let centerWeight = 0.24 + 0.76 * axisGlow;
  let waveCrestW = mix(0.28, 0.85, detailFade);
  let waveBand = (waveTight * waveCrestW + waveHalo * 0.34) * waveDrive * centerWeight;
  baseBg = baseBg + vec3<f32>(0.21, 0.011, 0.024) * waveBand;

  // Faint secondary diastolic echo trailing the main crest
  let echoCenter = mix(-1.95 * vScale, 1.95 * vScale, fract(heartPhase - 0.32));
  let echoDx = flowU - echoCenter;
  let echoBand = exp(-(echoDx * echoDx) * 2.2 * invWaveSpread) * centerWeight * 0.26 * waveDrive;
  baseBg = baseBg + vec3<f32>(0.11, 0.006, 0.014) * echoBand;

  // Layered plasma streamline ribbons rotated with flowU / flowV
  let shiftNorm = flowShift / vScale;
  let svA = vNorm * 11.5 + sin(uNorm * 2.5 - shiftNorm * 1.7) * 0.68;
  let streamA = pow(max(0.5 + 0.5 * sin(svA + uNorm * 0.85 - shiftNorm * 1.25), 0.0), 5.0);
  let svB = vNorm * 23.0 - cos(uNorm * 3.9 - shiftNorm * 2.5) * 0.52;
  let streamB = pow(max(0.5 + 0.5 * sin(svB + shiftNorm * 0.65), 0.0), 7.0);
  let svC = vNorm * 5.4 + sin(uNorm * 1.45 - shiftNorm * 0.95) * 0.88;
  let streamC = pow(max(0.5 + 0.5 * cos(svC - uNorm * 0.32), 0.0), 4.0);

  let streakMix = (streamA * 0.48 + streamB * 0.24 + streamC * 0.30) * (0.30 + 0.70 * axisGlow);
  let streakCol = vec3<f32>(0.26, 0.014, 0.032) * (0.42 + 0.62 * sysWave + 0.68 * waveBand);
  baseBg = baseBg + streakCol * streakMix * 0.42 * detailFade;

  // Subtle deep-plasma drifting micro bokeh
  let cellGrid = vec2<f32>(uNorm, vNorm) * 14.0 - vec2<f32>(shiftNorm * 3.1, 0.0);
  let gCell = floor(cellGrid);
  let gLoc = fract(cellGrid) - 0.5;
  let gRnd = bgHash21(gCell);
  let bokeh = smoothstep(0.28, 0.04, length(gLoc)) * step(0.84, gRnd);
  baseBg = baseBg + vec3<f32>(0.18, 0.010, 0.022) * bokeh * axisGlow * 0.16 * detailFade;

  // Endothelial vessel walls (darker & slower edges)
  let lumenMask = smoothstep(-0.048 - 0.08 * (1.0 - detailFade), 0.095 + 0.14 * (1.0 - detailFade), wallDistNorm);
  let wallDepth = clamp(-wallDistNorm / 0.24, 0.0, 1.0);
  let fiberA = 0.5 + 0.5 * sin(uNorm * 14.0 - shiftNorm * 0.75 + wallDistNorm * 46.0);
  let fiberB = 0.5 + 0.5 * cos(uNorm * 29.0 + wallDistNorm * 72.0);
  let ridgeVal = mix(0.5, fiberA * 0.65 + fiberB * 0.35, detailFade);

  let wallDark = vec3<f32>(0.016, 0.001, 0.004);
  let wallMid = vec3<f32>(0.088, 0.005, 0.014);
  let wallRim = vec3<f32>(0.360, 0.022, 0.048);
  var wallCol = mix(wallMid, wallDark, smoothstep(0.0, 0.85, wallDepth));
  wallCol = wallCol * (0.70 + 0.46 * ridgeVal);

  let rimDelta = (wallDistNorm - 0.012) / mix(0.11, 0.052, detailFade);
  let rimBand = exp(-(rimDelta * rimDelta));
  let wetSheen = rimBand * (0.30 + 0.38 * ridgeVal + 0.58 * waveBand + 0.22 * sysWave);
  var finalBg = mix(wallCol, baseBg, lumenMask);
  finalBg = finalBg + wallRim * wetSheen * mix(0.14, 0.40, detailFade);

  return vec4<f32>(clamp(finalBg, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;

const ARTERY_CELL_WGSL = /* wgsl */ `
struct CellUniforms {
  u0: vec4<f32>, // halfX, halfY, simTime, systoleWave
  u1: vec4<f32>, // hoveredEid, viewW, viewH, domainHalfY
  u2: vec4<f32>, // panX, panY, pinnedEid, zoom
};

@group(0) @binding(0) var<uniform> cellU: CellUniforms;

struct CellVert {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) localUv: vec2<f32>,
  @location(1) cellAngZRO: vec4<f32>, // angle, z_depth, role, oxygen
  @location(2) cellPhys: vec4<f32>,   // density, pressure, entity_idx, stretchAmt
  @location(3) cellMisc: vec4<f32>,   // radius, squashAmt, hoverHit, pinHit
};

@vertex
fn vs_cell(
  @builtin(vertex_index) vid: u32,
  @location(0) cellA: vec4<f32>, // x, y, vx, vy
  @location(1) cellB: vec4<f32>, // radius, angle, z_depth, role
  @location(2) cellC: vec4<f32>, // density, pressure, oxygen, entity_idx
) -> CellVert {
  var quadPts = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, 1.0)
  );

  let halfX = cellU.u0.x;
  let halfY = cellU.u0.y;
  let simTime = cellU.u0.z;
  let hoveredEid = cellU.u1.x;
  let viewH = max(cellU.u1.z, 1.0);
  let panX = cellU.u2.x;
  let panY = cellU.u2.y;
  let pinnedEid = cellU.u2.z;
  let pxPerWorld = viewH / max(halfY * 2.0, 0.001);

  let qPt = quadPts[vid];
  let cx = cellA.x;
  let cy = cellA.y;
  let spd = length(vec2<f32>(cellA.z, cellA.w));

  let cellRad = max(cellB.x, 0.008);
  let cellAng = cellB.y;
  let cellZ = clamp(cellB.z, 0.0, 1.0);
  let cellRole = cellB.w;
  let cellOxy = clamp(cellC.z, 0.0, 1.0);
  let cellEid = cellC.w;

  let hoverHit = select(0.0, 1.0, hoveredEid >= 0.0 && abs(cellEid - hoveredEid) < 0.25);
  let pinHit = select(0.0, 1.0, pinnedEid >= 0.0 && abs(cellEid - pinnedEid) < 0.25);

  // Subtle depth parallax scaling across the 3 optical DoF layers
  // Wider quad margin for pathogens so virus spikes and bacterium flagellum are never clipped
  let depthScale = mix(0.84, 1.07, cellZ);
  let isPathogen = select(0.0, 1.0, cellRole > 2.5);
  let expandFactor = mix(1.54, 1.88, isPathogen) + max(hoverHit, pinHit) * mix(0.26, 0.24, isPathogen);
  var drawRad = cellRad * depthScale * expandFactor;
  if (cellRole > 2.5) {
    drawRad = drawRad * mix(0.28, 1.0, cellOxy);
  } else if (cellRole > 1.5 && cellRole < 2.5) {
    drawRad = drawRad * (1.0 + 0.08 * sin(simTime * 14.0) * smoothstep(0.93, 0.99, cellOxy));
  }

  let cullX = halfX + drawRad * 1.25;
  let cullY = halfY + drawRad * 1.25;
  if (abs(cx - panX) > cullX || abs(cy - panY) > cullY) {
    var culled: CellVert;
    culled.clipPt = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    culled.localUv = vec2<f32>(0.0, 0.0);
    culled.cellAngZRO = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    culled.cellPhys = vec4<f32>(0.0, 0.0, 0.0, 1.0);
    culled.cellMisc = vec4<f32>(0.0, 1.0, 0.0, 0.0);
    return culled;
  }

  let rawPxRad = drawRad * pxPerWorld;
  let minDrawRad = 1.25 / max(pxPerWorld, 1.0);
  let finalDrawRad = max(drawRad, minDrawRad);

  // Tumble foreshortening for 3D biconcave RBCs and platelets
  let tumbleWave = sin(cellAng * 0.85 + cellZ * 4.7 + simTime * 0.28);
  let squashAmt = mix(0.56, 0.98, abs(tumbleWave) * 0.82 + 0.18);
  let stretchAmt = 1.0 + clamp(spd * 0.055, 0.0, 0.14);

  let worldPt = vec2<f32>(cx, cy) + qPt * finalDrawRad;
  let ndcPt = vec2<f32>((worldPt.x - panX) / halfX, (worldPt.y - panY) / halfY);

  var vRes: CellVert;
  vRes.clipPt = vec4<f32>(ndcPt, 0.0, 1.0);
  vRes.localUv = qPt * expandFactor;
  vRes.cellAngZRO = vec4<f32>(cellAng, cellZ, cellRole, cellOxy);
  vRes.cellPhys = vec4<f32>(cellC.x, cellC.y, cellEid, stretchAmt);
  vRes.cellMisc = vec4<f32>(rawPxRad, squashAmt, hoverHit, pinHit);
  return vRes;
}

@fragment
fn fs_cell(frag: CellVert) -> @location(0) vec4<f32> {
  let simTime = cellU.u0.z;
  let sysWave = clamp(cellU.u0.w, 0.0, 1.6);

  let cellAng = frag.cellAngZRO.x;
  let cellZ = frag.cellAngZRO.y;
  let cellRole = frag.cellAngZRO.z;
  let cellOxy = frag.cellAngZRO.w;
  let cellPres = clamp(frag.cellPhys.y, 0.0, 2.0);
  let stretchAmt = frag.cellPhys.w;
  let squashAmt = frag.cellMisc.y;
  let hoverHit = frag.cellMisc.z;
  let pinHit = frag.cellMisc.w;

  // 3-layer optical depth-of-field
  var dofShade = 0.68;
  var dofOuter = 1.04;
  var dofInner = 0.89;
  var dofSpec = 0.56;
  var dofAlpha = 0.90;
  if (cellZ < 0.33) {
    // Layer 0 (deep): darker, soft defocused edge
    dofShade = 0.38;
    dofOuter = 1.14;
    dofInner = 0.76;
    dofSpec = 0.16;
    dofAlpha = 0.74;
  } else if (cellZ >= 0.68) {
    // Layer 2 (closest): ruby-crimson, razor-sharp wet speculars
    dofShade = 0.96;
    dofOuter = 1.02;
    dofInner = 0.93;
    dofSpec = 1.00;
    dofAlpha = 0.98;
  }

  let pxRad = frag.cellMisc.x;
  if (pxRad < 4.5 && hoverHit < 0.5 && pinHit < 0.5 && cellRole < 1.5) {
    let rFast = length(frag.localUv);
    if (rFast > 1.08) { discard; }
    let softInner = mix(0.32, 0.68, smoothstep(1.2, 3.4, pxRad));
    let mFast = 1.0 - smoothstep(softInner, 1.06, rFast);
    let dimple = mix(0.65, 1.0, smoothstep(0.08, 0.58, rFast));
    let rimHi = vec3<f32>(0.24, 0.025, 0.04) * smoothstep(0.45, 0.88, rFast) * dofShade;
    let baseC = mix(vec3<f32>(0.24, 0.012, 0.024), vec3<f32>(0.54, 0.034, 0.058), cellOxy) * dimple * dofShade + rimHi;
    return vec4<f32>(clamp(baseC, vec3<f32>(0.0), vec3<f32>(1.0)), mFast * dofAlpha);
  }

  let rotCos = cos(cellAng);
  let rotSin = sin(cellAng);
  let p = frag.localUv;
  let rotPt = vec2<f32>(
    p.x * rotCos + p.y * rotSin,
    -p.x * rotSin + p.y * rotCos
  );

  let lightVec3 = normalize(vec3<f32>(-0.52, 0.64, 0.56));
  let viewVec3 = vec3<f32>(0.0, 0.0, 1.0);
  let halfVec3 = normalize(lightVec3 + viewVec3);

  var pixelRgb = vec3<f32>(0.0);
  var alphaVal = 0.0;
  var ringDist = 2.0;

  if (cellRole < 0.5) {
    // ── Erythrocyte (RBC): moody dark blood-red biconcave disc ──
    let ellPt = vec2<f32>(rotPt.x / stretchAmt, rotPt.y / squashAmt);
    let rVal = length(ellPt);
    ringDist = rVal;

    let haloAmt = smoothstep(1.38, 0.72, rVal) * mix(0.08, 0.32, cellZ);
    let bodyMask = smoothstep(dofOuter, dofInner, rVal);

    if (bodyMask < 0.002 && haloAmt < 0.004 && hoverHit < 0.5 && pinHit < 0.5) {
      discard;
    }

    let nr = clamp(rVal, 0.0, 1.0);
    let edgeCurve = sqrt(max(1.0 - nr * nr, 0.0001));
    let rimDelta = (nr - 0.66) / 0.25;
    let rimBump = exp(-(rimDelta * rimDelta)) * 0.44;
    let dipDelta = nr / 0.42;
    let dimpleDip = exp(-(dipDelta * dipDelta)) * 0.62;

    let dirUnit = ellPt / max(rVal, 0.001);
    let rimSlope = -(nr - 0.66) / (0.25 * 0.25) * rimBump * 0.5;
    let dipSlope = (nr / (0.42 * 0.42)) * dimpleDip * 0.44;
    let outerSlope = -nr / max(edgeCurve, 0.14) * 0.34;
    let slopeMag = clamp(rimSlope + dipSlope + outerSlope, -2.2, 2.2);

    let gradLocal = -dirUnit * slopeMag;
    let gradScreen = vec2<f32>(
      gradLocal.x * rotCos - gradLocal.y * rotSin,
      gradLocal.x * rotSin + gradLocal.y * rotCos
    );
    let normVec = normalize(vec3<f32>(gradScreen.x, gradScreen.y, 1.0));

    let diffAmt = max(dot(normVec, lightVec3), 0.0);
    let specCore = pow(max(dot(normVec, halfVec3), 0.0), 40.0);
    let specBroad = pow(max(dot(normVec, halfVec3), 0.0), 11.0);
    let fresAmt = pow(max(1.0 - max(normVec.z, 0.0), 0.0), 2.8);

    let venousCol = vec3<f32>(0.14, 0.006, 0.015);
    let arterialCol = vec3<f32>(0.46, 0.024, 0.048);
    let brightRimCol = vec3<f32>(0.62, 0.052, 0.082);
    let dimpleDarkCol = vec3<f32>(0.055, 0.002, 0.007);
    let specTint = vec3<f32>(0.88, 0.24, 0.28);

    var cellRgb = mix(venousCol, arterialCol, 0.25 + 0.75 * cellOxy);
    let dimpleMask = smoothstep(0.56, 0.08, nr);
    cellRgb = mix(cellRgb, dimpleDarkCol, dimpleMask * 0.72);
    cellRgb = cellRgb + vec3<f32>(0.16, 0.009, 0.018) * dimpleMask * (0.24 + 0.34 * sysWave);
    cellRgb = mix(cellRgb, brightRimCol, rimBump * 0.36 * diffAmt);
    cellRgb = cellRgb * (0.44 + 0.72 * diffAmt + 0.14 * sysWave + 0.07 * cellPres);
    cellRgb = cellRgb + specTint * (specCore * 0.84 + specBroad * 0.16) * dofSpec;
    cellRgb = cellRgb + vec3<f32>(0.54, 0.048, 0.076) * fresAmt * (0.34 + 0.22 * dofSpec);
    cellRgb = cellRgb * dofShade;

    let haloCol = vec3<f32>(0.010, 0.001, 0.002);
    pixelRgb = mix(haloCol, cellRgb, bodyMask);
    alphaVal = clamp(max(bodyMask * dofAlpha, haloAmt), 0.0, 1.0);
  } else if (cellRole < 1.5) {
    // ── Platelet (PLT): dark-crimson stellate micro-disc ──
    let angPt = atan2(rotPt.y, rotPt.x);
    let lobeMod = 1.0 + 0.16 * sin(angPt * 5.0 + cellAng * 2.0) + 0.08 * cos(angPt * 3.0);
    let rVal = length(vec2<f32>(rotPt.x, rotPt.y / max(squashAmt, 0.48))) / lobeMod;
    ringDist = rVal;

    let bodyMask = smoothstep(dofOuter, min(dofInner, 0.80), rVal);
    if (bodyMask < 0.003 && hoverHit < 0.5 && pinHit < 0.5) {
      discard;
    }

    let rClamped = clamp(rVal, 0.0, 1.0);
    let edgeCurve = sqrt(max(1.0 - rClamped * rClamped, 0.0001));
    let nLocal = normalize(vec3<f32>(rotPt.x * 1.4, rotPt.y * 1.4, max(edgeCurve, 0.25)));
    let diffAmt = max(dot(nLocal, lightVec3), 0.0);
    let specCore = pow(max(dot(nLocal, halfVec3), 0.0), 30.0);

    let pltDark = vec3<f32>(0.11, 0.006, 0.015);
    let pltRim = vec3<f32>(0.42, 0.032, 0.056);
    var cellRgb = mix(pltDark, pltRim, 0.30 + 0.70 * diffAmt);
    cellRgb = cellRgb + vec3<f32>(0.82, 0.22, 0.26) * specCore * 0.68 * dofSpec;
    cellRgb = cellRgb * dofShade;

    pixelRgb = cellRgb;
    alphaVal = bodyMask * clamp(dofAlpha * 0.94, 0.0, 1.0);
  } else if (cellRole < 2.5) {
    // ── Leukocyte (WBC): moody translucent ruby sphere with multi-lobed nucleus ──
    let rVal = length(rotPt);
    ringDist = rVal;
    let haloAmt = smoothstep(1.36, 0.78, rVal) * 0.22;
    let bodyMask = smoothstep(dofOuter, min(dofInner, 0.86), rVal);
    if (bodyMask < 0.002 && haloAmt < 0.004 && hoverHit < 0.5 && pinHit < 0.5) {
      discard;
    }

    let rClamped = clamp(rVal, 0.0, 1.0);
    let edgeCurve = sqrt(max(1.0 - rClamped * rClamped, 0.0001));
    let normVec = normalize(vec3<f32>(p.x, p.y, max(edgeCurve, 0.18)));
    let diffAmt = max(dot(normVec, lightVec3), 0.0);
    let specCore = pow(max(dot(normVec, halfVec3), 0.0), 26.0);
    let fresAmt = pow(max(1.0 - max(normVec.z, 0.0), 0.0), 2.3);

    let spentAmt = 1.0 - smoothstep(0.02, 0.14, cellOxy);
    let partialAmt = (1.0 - smoothstep(0.42, 0.62, cellOxy)) * (1.0 - spentAmt);
    let engulfPulse = smoothstep(0.92, 0.99, cellOxy) * (1.0 - spentAmt);

    let nucDrift = vec2<f32>(sin(simTime * 0.35 + cellAng), cos(simTime * 0.31 + cellAng)) * 0.06;
    let dA = length(rotPt - vec2<f32>(-0.22, 0.12) + nucDrift) / 0.24;
    let dB = length(rotPt - vec2<f32>(0.21, 0.06) - nucDrift) / 0.22;
    let dC = length(rotPt - vec2<f32>(0.01, -0.22) + nucDrift) / 0.20;
    let nucMask = clamp(exp(-(dA * dA)) + exp(-(dB * dB)) + exp(-(dC * dC)), 0.0, 1.0);

    let vacDist = length(rotPt - vec2<f32>(0.18, -0.14) - nucDrift * 0.5) / 0.17;
    let vacMask = exp(-(vacDist * vacDist)) * partialAmt;

    let gran = 0.5 + 0.5 * sin(rotPt.x * 26.0 + cellAng * 3.0) * cos(rotPt.y * 26.0 - cellAng * 2.0);
    let wbcGran = mix(0.86 + 0.16 * gran, 0.93 + 0.08 * gran, spentAmt);

    let cytoActive = vec3<f32>(0.48, 0.10, 0.13);
    let cytoPartial = mix(cytoActive, vec3<f32>(0.76, 0.62, 0.66), partialAmt * 0.55);
    let cytoSpent = vec3<f32>(0.88, 0.90, 0.93);
    let cytoBase = mix(cytoPartial, cytoSpent, spentAmt);

    let nucActive = vec3<f32>(0.14, 0.008, 0.022);
    let nucSpent = vec3<f32>(0.58, 0.60, 0.64);
    let nucCol = mix(nucActive, nucSpent, spentAmt);

    let rimActive = mix(vec3<f32>(0.72, 0.18, 0.22), vec3<f32>(0.96, 0.30, 0.38), engulfPulse);
    let rimSpent = vec3<f32>(0.96, 0.97, 0.99);
    let rimGlowCol = mix(rimActive, rimSpent, spentAmt);

    let specActive = vec3<f32>(0.88, 0.28, 0.32);
    let specSpent = vec3<f32>(0.94, 0.96, 0.99);
    let specTint = mix(specActive, specSpent, spentAmt);

    var cellRgb = mix(cytoBase * wbcGran, nucCol, nucMask * mix(0.74, 0.56, spentAmt));
    cellRgb = mix(cellRgb, vec3<f32>(0.88, 0.84, 0.88), vacMask * 0.42);
    let wbcLight = mix(0.46 + 0.62 * diffAmt + 0.14 * sysWave, 0.64 + 0.40 * diffAmt + 0.04 * sysWave, spentAmt);
    cellRgb = cellRgb * wbcLight;
    cellRgb = cellRgb + rimGlowCol * fresAmt * (mix(0.46, 0.34, spentAmt) + 0.20 * dofSpec + 0.34 * engulfPulse);
    cellRgb = cellRgb + specTint * specCore * mix(0.66, 0.34, spentAmt) * dofSpec;
    let wbcShade = dofShade * mix(1.0, 1.12, spentAmt);
    cellRgb = cellRgb * wbcShade;

    let haloActive = mix(vec3<f32>(0.20, 0.016, 0.032), vec3<f32>(0.44, 0.04, 0.08), engulfPulse * 0.65);
    let haloSpent = vec3<f32>(0.55, 0.57, 0.62);
    let wbcHalo = mix(haloActive, haloSpent, spentAmt);
    pixelRgb = mix(wbcHalo, cellRgb, bodyMask);
    let wbcAlpha = mix(dofAlpha * 0.90, dofAlpha * 0.94, spentAmt);
    alphaVal = clamp(max(bodyMask * wbcAlpha, haloAmt * (0.62 + 0.28 * engulfPulse)), 0.0, 1.0);
  } else if (cellRole < 3.5) {
    // ── Virus (ROLE_VIRUS): dark violet capsid with 8 club-tipped glycoprotein spikes ──
    let spinAng = cellAng + simTime * 0.45;
    let spCos = cos(spinAng);
    let spSin = sin(spinAng);
    let vPt = vec2<f32>(
      p.x * spCos + p.y * spSin,
      -p.x * spSin + p.y * spCos
    );
    let vRad = length(vPt);
    let seg = 0.78539816;
    let vAng = atan2(vPt.y, vPt.x);
    let wAng = abs(vAng - floor((vAng + seg * 0.5) / seg) * seg);
    let wPt = vec2<f32>(cos(wAng), sin(wAng)) * vRad;

    let coreDist = vRad - 0.54;
    let stalkX = clamp(wPt.x, 0.44, 0.90);
    let stalkDist = length(wPt - vec2<f32>(stalkX, 0.0)) - 0.068;
    let tipDist = length(wPt - vec2<f32>(0.96, 0.0)) - 0.105;
    let spikeDist = min(stalkDist, tipDist);
    let virDist = min(coreDist, spikeDist);
    ringDist = vRad / 1.08;

    let softEdge = mix(0.05, 0.13, 1.0 - cellZ);
    let bodyMask = smoothstep(softEdge, -0.025, virDist);
    let haloAmt = smoothstep(0.36, -0.02, virDist) * mix(0.12, 0.28, cellZ);
    if (bodyMask < 0.002 && haloAmt < 0.004 && hoverHit < 0.5 && pinHit < 0.5) {
      discard;
    }

    let coreNormZ = sqrt(max(0.54 * 0.54 - min(vRad * vRad, 0.52 * 0.52), 0.015));
    let nCore = normalize(vec3<f32>(vPt.x, vPt.y, coreNormZ));
    let tipOff = wPt - vec2<f32>(0.96, 0.0);
    let nTip = normalize(vec3<f32>(tipOff.x, tipOff.y, sqrt(max(0.012 - min(dot(tipOff, tipOff), 0.010), 0.002))));
    let isSpike = smoothstep(0.02, -0.02, spikeDist - coreDist);
    let normVec = normalize(mix(nCore, nTip, isSpike));

    let diffAmt = max(dot(normVec, lightVec3), 0.0);
    let specCore = pow(max(dot(normVec, halfVec3), 0.0), 32.0);
    let fresAmt = pow(max(1.0 - max(normVec.z, 0.0), 0.0), 2.1);

    let pulseVir = 0.5 + 0.5 * sin(simTime * 4.4 + cellAng * 3.0);
    let capsidDark = vec3<f32>(0.08, 0.015, 0.16);
    let capsidMid = vec3<f32>(0.36, 0.08, 0.66);
    let innerPulseCol = vec3<f32>(0.62, 0.18, 0.96) * (0.25 + 0.75 * cellOxy) * (0.45 + 0.55 * pulseVir);
    let spikeBaseCol = vec3<f32>(0.44, 0.10, 0.78);
    let spikeTipGlow = vec3<f32>(0.84, 0.42, 1.00);

    let coreGlow = smoothstep(0.46, 0.06, vRad);
    var coreRgb = mix(capsidDark, capsidMid, 0.30 + 0.70 * diffAmt);
    coreRgb = coreRgb + innerPulseCol * coreGlow * 0.58;
    coreRgb = coreRgb + vec3<f32>(0.60, 0.18, 0.94) * fresAmt * 0.65;

    let tipMask = smoothstep(0.80, 0.96, vRad);
    var spikeRgb = mix(spikeBaseCol, spikeTipGlow, tipMask * (0.55 + 0.45 * cellOxy));
    spikeRgb = spikeRgb * (0.48 + 0.68 * diffAmt);

    var cellRgb = mix(coreRgb, spikeRgb, isSpike);
    cellRgb = cellRgb + vec3<f32>(0.92, 0.72, 1.00) * specCore * 0.78 * dofSpec;
    cellRgb = cellRgb + spikeTipGlow * fresAmt * (0.34 + 0.20 * dofSpec) * (0.5 + 0.5 * cellOxy);
    cellRgb = cellRgb * dofShade;

    let virHalo = vec3<f32>(0.24, 0.04, 0.44);
    pixelRgb = mix(virHalo, cellRgb, bodyMask);
    alphaVal = clamp(max(bodyMask * dofAlpha * 0.96, haloAmt * 0.68), 0.0, 1.0);
  } else {
    // ── Bacterium (ROLE_BACTERIA): segmented bacillus rod + sinusoidal flagellum tail ──
    let segX = clamp(rotPt.x, -0.46, 0.36);
    let capVec = rotPt - vec2<f32>(segX, 0.0);
    let capDist = length(capVec) - 0.24;

    let tailX = clamp(rotPt.x, -1.36, -0.46);
    let tailWave = sin(tailX * 16.0 + simTime * 11.0 + cellAng * 2.0) * 0.13 * smoothstep(-0.44, -1.25, tailX);
    let tailVec = vec2<f32>(rotPt.x - tailX, rotPt.y - tailWave);
    let tailTaper = mix(0.036, 0.015, smoothstep(-0.46, -1.36, tailX));
    let tailDist = length(tailVec) - tailTaper;

    ringDist = capDist + 1.0;

    let softEdge = mix(0.04, 0.11, 1.0 - cellZ);
    let bacMask = smoothstep(softEdge, -0.02, capDist);
    let tailMask = smoothstep(0.026, -0.008, tailDist) * smoothstep(-0.38, -0.48, rotPt.x) * smoothstep(-1.44, -1.30, rotPt.x);
    let bodyMask = max(bacMask, tailMask * 0.92);
    let haloAmt = smoothstep(0.32, -0.02, capDist) * mix(0.10, 0.24, cellZ);
    if (bodyMask < 0.002 && haloAmt < 0.004 && hoverHit < 0.5 && pinHit < 0.5) {
      discard;
    }

    let capLenSq = min(dot(capVec, capVec), 0.23 * 0.23);
    let nCap = normalize(vec3<f32>(capVec.x, capVec.y, sqrt(max(0.24 * 0.24 - capLenSq, 0.004))));
    let diffAmt = max(dot(nCap, lightVec3), 0.0);
    let specCore = pow(max(dot(nCap, halfVec3), 0.0), 34.0);
    let fresAmt = pow(max(1.0 - max(nCap.z, 0.0), 0.0), 2.4);

    let wallBand = 0.5 + 0.5 * sin(rotPt.x * 20.0 + cellAng * 1.5);
    let bacDark = vec3<f32>(0.02, 0.11, 0.035);
    let bacWall = vec3<f32>(0.12, 0.50, 0.16);
    let bacCore = vec3<f32>(0.26, 0.82, 0.24) * (0.28 + 0.72 * cellOxy);
    let coreGlow = smoothstep(0.21, 0.03, length(capVec));

    var bacRgb = mix(bacDark, bacWall, (0.34 + 0.66 * diffAmt) * (0.80 + 0.24 * wallBand));
    bacRgb = bacRgb + bacCore * coreGlow * 0.52;
    bacRgb = bacRgb + vec3<f32>(0.36, 0.90, 0.34) * fresAmt * (0.48 + 0.24 * dofSpec);
    bacRgb = bacRgb + vec3<f32>(0.76, 1.00, 0.74) * specCore * 0.78 * dofSpec;
    bacRgb = bacRgb * dofShade;

    let tailRgb = vec3<f32>(0.34, 0.88, 0.30) * (0.52 + 0.48 * cellOxy) * dofShade;
    let cellRgb = mix(tailRgb, bacRgb, clamp(bacMask / max(bodyMask, 0.001), 0.0, 1.0));

    let bacHalo = vec3<f32>(0.04, 0.26, 0.08);
    pixelRgb = mix(bacHalo, cellRgb, bodyMask);
    alphaVal = clamp(max(bodyMask * dofAlpha * 0.94, haloAmt * 0.60), 0.0, 1.0);
  }

  // Hover razor crimson rim
  if (hoverHit > 0.5 && pinHit < 0.5) {
    let hDelta = (ringDist - 1.06) / 0.075;
    let hBand = exp(-(hDelta * hDelta));
    pixelRgb = mix(pixelRgb, vec3<f32>(0.96, 0.18, 0.24), clamp(hBand * 0.95, 0.0, 1.0));
    alphaVal = max(alphaVal, hBand * 0.94);
  }

  // Pinned glowing pulsing crimson ring
  if (pinHit > 0.5) {
    let pulsePin = 0.5 + 0.5 * sin(simTime * 5.2);
    let ringCenter = 1.08 + 0.055 * pulsePin;
    let pCoreDelta = (ringDist - ringCenter) / 0.068;
    let pGlowDelta = (ringDist - ringCenter) / 0.19;
    let pCore = exp(-(pCoreDelta * pCoreDelta));
    let pGlow = exp(-(pGlowDelta * pGlowDelta)) * (0.42 + 0.30 * pulsePin);
    let pAmt = clamp(pCore * 0.98 + pGlow * 0.58, 0.0, 1.0);
    let pCol = mix(vec3<f32>(0.92, 0.09, 0.16), vec3<f32>(1.00, 0.32, 0.38), pCore);
    pixelRgb = mix(pixelRgb, pCol, pAmt);
    alphaVal = max(alphaVal, pAmt);
  }

  return vec4<f32>(clamp(pixelRgb, vec3<f32>(0.0), vec3<f32>(1.0)), alphaVal);
}
`;

const ARTERY_POST_WGSL = /* wgsl */ `
struct PostUniforms {
  u0: vec4<f32>, // viewW, viewH, simTime, systoleWave
  u1: vec4<f32>, // zoom, edgeBlurPx, heroDimAmt, vigStrength
};

@group(0) @binding(0) var<uniform> postU: PostUniforms;
@group(0) @binding(1) var sceneSamp: sampler;
@group(0) @binding(2) var sceneTex: texture_2d<f32>;

struct PostVert {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) ndcPt: vec2<f32>,
  @location(1) texUv: vec2<f32>,
};

@vertex
fn vs_post(@builtin(vertex_index) vid: u32) -> PostVert {
  var triPts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  let pt = triPts[vid];
  var vRes: PostVert;
  vRes.clipPt = vec4<f32>(pt, 0.0, 1.0);
  vRes.ndcPt = pt;
  vRes.texUv = vec2<f32>(pt.x * 0.5 + 0.5, 0.5 - pt.y * 0.5);
  return vRes;
}

fn postHash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(123.34, 456.21));
  q = q + dot(q, q + 45.32);
  return fract(q.x * q.y);
}

@fragment
fn fs_post(frag: PostVert) -> @location(0) vec4<f32> {
  let viewW = max(postU.u0.x, 1.0);
  let viewH = max(postU.u0.y, 1.0);
  let simTime = postU.u0.z;
  let edgeBlurPx = postU.u1.y;
  let heroDimAmt = postU.u1.z;
  let vigStrength = postU.u1.w;

  let ndcPt = frag.ndcPt;
  let uv = frag.texUv;
  let texelSz = vec2<f32>(1.0 / viewW, 1.0 / viewH);

  // Smooth optical edge factor: crisp dead center -> creamy bokeh blur at edges
  let edgeT = smoothstep(0.44, 1.12, length(ndcPt * vec2<f32>(0.88, 1.00)));
  let blurRad = edgeT * edgeT * edgeBlurPx;

  let centerCol = textureSampleLevel(sceneTex, sceneSamp, uv, 0.0).rgb;
  var blurred = centerCol;

  if (blurRad > 0.25) {
    var acc = centerCol * 0.80;
    var wSum = 0.80;
    let goldenAng = 2.39996323;
    for (var k: i32 = 0; k < 12; k = k + 1) {
      let fk = f32(k);
      let ang = fk * goldenAng;
      let rNorm = sqrt((fk + 0.5) / 12.0);
      let tapOff = vec2<f32>(cos(ang), sin(ang)) * (rNorm * blurRad) * texelSz;
      let sampleUv = clamp(uv + tapOff, vec2<f32>(0.001), vec2<f32>(0.999));
      acc = acc + textureSampleLevel(sceneTex, sceneSamp, sampleUv, 0.0).rgb;
      wSum = wSum + 1.0;
    }
    blurred = acc / wSum;
  }

  // Rich dark blood-red vignette edge fade
  var col = mix(blurred, vec3<f32>(0.012, 0.001, 0.002), edgeT * vigStrength);

  // Smooth hero text contrast fade behind left-center hero copy
  let heroDx = (ndcPt.x + 0.45) * 1.12;
  let heroDy = (ndcPt.y - 0.02) * 1.25;
  let heroDim = exp(-(heroDx * heroDx + heroDy * heroDy) * 1.10);
  col = mix(col, vec3<f32>(0.014, 0.001, 0.003), heroDim * heroDimAmt);

  // Subtle micro film grain to eliminate 8-bit crimson banding
  let grain = (postHash21(frag.clipPt.xy + vec2<f32>(simTime * 19.0, simTime * 7.0)) - 0.5) * 0.012;
  col = clamp(col + vec3<f32>(grain, grain * 0.25, grain * 0.35), vec3<f32>(0.0), vec3<f32>(1.0));

  return vec4<f32>(col, 1.0);
}
`;

const ARTERY_GAME_WGSL = /* wgsl */ `
struct GameUniforms {
  g0: vec4<f32>, // halfX, halfY, panX, panY
  g1: vec4<f32>, // simTime, phase, syringeT, injectProg
  g2: vec4<f32>, // px, py, vx, vy
  g3: vec4<f32>, // facing, hp, invulnT, thrustFx
  g4: vec4<f32>, // laserT, laserX0, laserY0, laserX1
  g5: vec4<f32>, // laserY1, laserHit, valve0X, valve0Open
  g6: vec4<f32>, // valve1X, valve1Open, heartX, heartBeat
  g7: vec4<f32>, // viewW, viewH, domainHalfY, progressRatio
};

@group(0) @binding(0) var<uniform> gmU: GameUniforms;

struct GameVert {
  @builtin(position) clipPt: vec4<f32>,
  @location(0) ndcPt: vec2<f32>,
};

@vertex
fn vs_game(@builtin(vertex_index) vid: u32) -> GameVert {
  var triPts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  let pt = triPts[vid];
  var vRes: GameVert;
  vRes.clipPt = vec4<f32>(pt, 0.0, 1.0);
  vRes.ndcPt = pt;
  return vRes;
}

fn gmBoxDist(p: vec2<f32>, halfExt: vec2<f32>) -> f32 {
  let d = abs(p) - halfExt;
  return length(max(d, vec2<f32>(0.0))) + min(max(d.x, d.y), 0.0);
}

fn gmSmin(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (b - a) / max(k, 0.0001), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

fn gmHash(n: f32) -> f32 {
  return fract(sin(n * 127.1 + 311.7) * 43758.5453123);
}

fn gmHeartSdf(p: vec2<f32>, heartX: f32, beatAmt: f32) -> f32 {
  let hc = vec2<f32>(heartX + 0.34, 0.0);
  let sc = 1.0 + 0.095 * beatAmt;
  let q = (p - hc) / sc;
  // Sculpted twin-lobed cardiac chamber tapering smoothly toward the aortic collar on left
  let upperLobe = length((q - vec2<f32>(-0.18, 0.24)) * vec2<f32>(1.05, 1.18)) - 0.36;
  let lowerLobe = length((q - vec2<f32>(-0.20, -0.24)) * vec2<f32>(1.05, 1.18)) - 0.38;
  let mainChamber = length((q - vec2<f32>(0.18, 0.0)) * vec2<f32>(0.78, 0.90)) - 0.58;
  let collar = length((q - vec2<f32>(-0.48, 0.0)) * vec2<f32>(1.35, 1.85)) - 0.28;
  let bodyU = gmSmin(upperLobe, lowerLobe, 0.22);
  let bodyM = gmSmin(bodyU, mainChamber, 0.26);
  let sculpted = gmSmin(bodyM, collar, 0.16);
  return sculpted * sc;
}

fn gmValveEval(
  wp: vec2<f32>,
  vPosX: f32,
  vOpen: f32,
  domHalfY: f32,
  aa: f32,
  simTime: f32,
) -> vec4<f32> {
  let openAmt = clamp(vOpen, 0.0, 1.0);
  let wallY = domHalfY * 0.96;
  let gap = openAmt * 0.34;
  let absY = abs(wp.y);
  let spanY = max(wallY - gap, 0.06);
  let tArch = clamp((absY - gap) / spanY, 0.0, 1.0);

  // Curved endothelial pocket flap bowing slightly upstream (+X -> -X curve)
  let bowX = (-0.145 * (1.0 - tArch) * (1.0 - tArch) + 0.03 * sin(tArch * 3.14159)) * (1.0 - 0.42 * openAmt);
  let spineX = vPosX + bowX;
  let dx = wp.x - spineX;
  let halfThick = mix(0.032, 0.088, tArch * tArch * 0.72 + tArch * 0.28);

  // Distance below/past the leaflet tip toward center gap
  let tipGap = max(gap - absY, 0.0);
  let wallOver = max(absY - (wallY + 0.08), 0.0);
  let yBound = max(tipGap, wallOver);
  let leafletDist = length(vec2<f32>(max(abs(dx) - halfThick, 0.0), yBound));
  let innerSigned = abs(dx) - halfThick;
  let dVal = select(innerSigned, leafletDist, yBound > 0.0 || innerSigned > 0.0);

  // Wall muscular collar anchor
  let ringY = absY - wallY * 0.93;
  let anchorDist = length(vec2<f32>((wp.x - vPosX) * 0.78, ringY)) - 0.095;
  let shapeD = gmSmin(dVal, anchorDist, 0.045);

  let bodyMask = 1.0 - smoothstep(-aa, aa, shapeD);
  let haloMask = exp(-max(shapeD, 0.0) * 14.0) * 0.46;

  // Muscular core striations + wet glossy rim highlight
  let striation = 0.5 + 0.5 * sin(tArch * 34.0 + dx * 28.0);
  let edgeNorm = clamp(dx / max(halfThick, 0.01), -1.0, 1.0);
  let domeShade = sqrt(max(1.0 - edgeNorm * edgeNorm * 0.85, 0.0));
  let lightAmt = clamp(0.32 + 0.68 * max(-edgeNorm * 0.65 + 0.35, 0.0) * domeShade, 0.0, 1.0);

  let coreDark = vec3<f32>(0.14, 0.012, 0.022);
  let coreMid = vec3<f32>(0.48, 0.042, 0.068);
  var vRgb = mix(coreDark, coreMid, lightAmt * (0.80 + 0.22 * striation));

  let rimBand = exp(-max(abs(shapeD + 0.010), 0.0) / 0.018);
  let wetSpec = pow(max(0.5 + 0.5 * (-edgeNorm * 0.8 + (1.0 - tArch) * 0.35), 0.0), 10.0) * bodyMask;
  vRgb = vRgb + vec3<f32>(0.96, 0.36, 0.40) * rimBand * 0.44;
  vRgb = vRgb + vec3<f32>(1.00, 0.78, 0.76) * wetSpec * 0.58;

  // Subtle crimson seam glow when sealed at center
  let sealAmt = clamp(1.0 - openAmt * 1.45, 0.0, 1.0);
  let seamPulse = 0.72 + 0.28 * sin(simTime * 5.2);
  let seamPt = vec2<f32>(vPosX - 0.145, 0.0);
  let seamGlow = exp(-dot(wp - seamPt, wp - seamPt) * 32.0) * sealAmt * seamPulse;

  let aoCol = vec3<f32>(0.05, 0.002, 0.006);
  let seamCol = vec3<f32>(1.00, 0.22, 0.30);
  var finalRgb = mix(aoCol, vRgb, bodyMask);
  finalRgb = finalRgb + seamCol * seamGlow * 0.85;
  let finalA = clamp(max(max(bodyMask * 0.96, haloMask), seamGlow * 0.65), 0.0, 1.0);
  return vec4<f32>(finalRgb, finalA);
}

@fragment
fn fs_game(frag: GameVert) -> @location(0) vec4<f32> {
  let halfX = gmU.g0.x;
  let halfY = gmU.g0.y;
  let panX = gmU.g0.z;
  let panY = gmU.g0.w;

  let simTime = gmU.g1.x;
  let phase = gmU.g1.y;
  let syringeT = gmU.g1.z;
  let injectProg = gmU.g1.w;

  let px = gmU.g2.x;
  let py = gmU.g2.y;

  let facing = gmU.g3.x;
  let hp = gmU.g3.y;
  let invulnT = gmU.g3.z;
  let thrustFx = gmU.g3.w;

  let laserT = gmU.g4.x;
  let laserX0 = gmU.g4.y;
  let laserY0 = gmU.g4.z;
  let laserX1 = gmU.g4.w;

  let laserY1 = gmU.g5.x;
  let laserHit = gmU.g5.y;
  let valve0X = gmU.g5.z;
  let valve0Open = gmU.g5.w;

  let valve1X = gmU.g6.x;
  let valve1Open = gmU.g6.y;
  let heartX = gmU.g6.z;
  let heartBeat = gmU.g6.w;

  let viewH = max(gmU.g7.y, 1.0);
  let domHalfY = gmU.g7.z;

  let wp = vec2<f32>(panX + frag.ndcPt.x * halfX, panY + frag.ndcPt.y * halfY);
  let aa = max(halfY * 2.0 / viewH, 0.0012);

  var accRgb = vec3<f32>(0.0);
  var accA = 0.0;

  // ── 1. Arterial Valves / Clapans ──
  if (abs(valve0X - panX) < halfX + 0.45) {
    let vCol = gmValveEval(wp, valve0X, valve0Open, domHalfY, aa, simTime);
    if (vCol.a > 0.002) {
      let nextA = vCol.a + accA * (1.0 - vCol.a);
      accRgb = (vCol.rgb * vCol.a + accRgb * accA * (1.0 - vCol.a)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }
  if (abs(valve1X - panX) < halfX + 0.45) {
    let vCol = gmValveEval(wp, valve1X, valve1Open, domHalfY, aa, simTime);
    if (vCol.a > 0.002) {
      let nextA = vCol.a + accA * (1.0 - vCol.a);
      accRgb = (vCol.rgb * vCol.a + accRgb * accA * (1.0 - vCol.a)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }

  // ── 2. Beating Heart Chamber ──
  if (heartX - panX < halfX + 0.95) {
    let hd = gmHeartSdf(wp, heartX, heartBeat);
    let hBody = 1.0 - smoothstep(-aa * 1.4, aa * 1.4, hd);
    let hHalo = exp(-max(hd, 0.0) * 6.5) * (0.48 + 0.28 * heartBeat);

    let eps = 0.008;
    let gx = gmHeartSdf(wp + vec2<f32>(eps, 0.0), heartX, heartBeat) - hd;
    let gy = gmHeartSdf(wp + vec2<f32>(0.0, eps), heartX, heartBeat) - hd;
    let n2 = normalize(vec2<f32>(gx, gy) + vec2<f32>(0.0001, 0.0));
    let n3 = normalize(vec3<f32>(n2.x * 0.72, n2.y * 0.72, sqrt(max(1.0 - min(dot(n2, n2) * 0.52, 0.99), 0.0))));

    let lightDir = normalize(vec3<f32>(-0.58, 0.48, 0.66));
    let diff = max(dot(n3, lightDir), 0.0);
    let spec = pow(max(dot(reflect(-lightDir, n3), vec3<f32>(0.0, 0.0, 1.0)), 0.0), 18.0);
    let fres = pow(max(1.0 - n3.z, 0.0), 2.5);

    // Pulsing coronary striations across the muscle wall
    let muscleWave = 0.5 + 0.5 * sin((wp.x - heartX) * 26.0 + sin(wp.y * 16.0) * 1.8 - simTime * 2.2);
    let veinLine = pow(max(0.5 + 0.5 * sin(wp.y * 22.0 + (wp.x - heartX) * 12.0), 0.0), 8.0);

    let hDark = vec3<f32>(0.16, 0.008, 0.018);
    let hMid = vec3<f32>(0.62, 0.045, 0.068);
    let hBright = vec3<f32>(0.98, 0.16, 0.22);

    var hRgb = mix(hDark, hMid, (0.24 + 0.76 * diff) * (0.78 + 0.26 * muscleWave));
    hRgb = mix(hRgb, vec3<f32>(0.24, 0.012, 0.032), veinLine * 0.52);
    hRgb = hRgb + hBright * (fres * 0.55 + heartBeat * 0.26);
    hRgb = hRgb + vec3<f32>(1.00, 0.76, 0.74) * spec * 0.72;

    // Glowing arterial aortic valve portal at (heartX - 0.24, 0.0)
    let portalPt = vec2<f32>(heartX - 0.24, 0.0);
    let pDist = length((wp - portalPt) * vec2<f32>(1.45, 0.92));
    let portalCore = exp(-(pDist * pDist) / (0.095 * 0.095));
    let portalRing = exp(-pow(max(abs(pDist - (0.14 + 0.045 * heartBeat)), 0.0), 1.8) / 0.0018);
    let portalHalo = exp(-pDist * 4.8) * (0.65 + 0.35 * heartBeat);
    let portalCol = mix(vec3<f32>(1.00, 0.28, 0.24), vec3<f32>(1.00, 0.94, 0.80), portalCore);

    let haloCol = vec3<f32>(0.62, 0.04, 0.09);
    var heartOut = mix(haloCol, hRgb, hBody);
    heartOut = heartOut + portalCol * (portalCore * 1.15 + portalRing * 0.92 + portalHalo * 0.52);
    let heartA = clamp(max(max(hBody * 0.98, hHalo), max(portalHalo * 0.82, portalCore * 0.98)), 0.0, 1.0);
    if (heartA > 0.002) {
      let nextA = heartA + accA * (1.0 - heartA);
      accRgb = (heartOut * heartA + accRgb * accA * (1.0 - heartA)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }

  // ── 3. Scaled-Up Syringe Tip ──
  if (syringeT > 0.01) {
    let slideAmt = clamp(syringeT, 0.0, 1.0);
    let tipPt = vec2<f32>(panX - halfX * 0.34, 0.26 + (1.0 - slideAmt) * (halfY + 0.58));
    let sAng = 0.54;
    let cA = cos(sAng);
    let sA = sin(sAng);
    let relP = wp - tipPt;
    // sx: across shaft, sy: along shaft pointing up-left toward glass barrel
    let sx = relP.x * cA + relP.y * sA;
    let sy = -relP.x * sA + relP.y * cA;

    // Surgical steel beveled cannula (sy: 0..0.44)
    let shaftHalf = 0.028;
    let bevelCut = sy + sx * 1.45;
    let shaftD = max(gmBoxDist(vec2<f32>(sx, sy - 0.22), vec2<f32>(shaftHalf, 0.22)), -bevelCut);
    let shaftMask = 1.0 - smoothstep(-aa, aa, shaftD);

    // Steel hub collar (sy: 0.42..0.58)
    let hubW = mix(0.068, 0.125, clamp((sy - 0.42) / 0.16, 0.0, 1.0));
    let hubD = gmBoxDist(vec2<f32>(sx, sy - 0.50), vec2<f32>(hubW, 0.085));
    let hubMask = 1.0 - smoothstep(-aa, aa, hubD);

    // Translucent glass barrel (sy: 0.56..1.86)
    let barW = 0.148;
    let barD = gmBoxDist(vec2<f32>(sx, sy - 1.21), vec2<f32>(barW, 0.65));
    let barMask = 1.0 - smoothstep(-aa, aa, barD);

    // Metallic cylinder lighting
    let nxShaft = clamp(sx / shaftHalf, -1.0, 1.0);
    let steelLite = 0.36 + 0.64 * pow(max(1.0 - abs(nxShaft + 0.28), 0.0), 1.4);
    let steelCol = vec3<f32>(0.68, 0.76, 0.84) * steelLite + vec3<f32>(0.96, 0.99, 1.0) * pow(max(1.0 - abs(nxShaft + 0.32), 0.0), 8.0) * 0.65;

    let nxHub = clamp(sx / max(hubW, 0.02), -1.0, 1.0);
    let hubLite = 0.28 + 0.72 * sqrt(max(1.0 - nxHub * nxHub * 0.82, 0.0));
    let hubCol = vec3<f32>(0.42, 0.52, 0.60) * hubLite + vec3<f32>(0.36, 0.88, 0.98) * smoothstep(0.02, 0.0, abs(sy - 0.44)) * 0.45;

    // Glass barrel fluid level dropping with injectProg
    let fillFrac = clamp(1.0 - injectProg, 0.0, 1.0);
    let fluidTop = 0.59 + 1.02 * fillFrac;
    let inBarrel = 1.0 - smoothstep(-aa, aa, abs(sx) - (barW - 0.018));
    let inFluid = inBarrel * (1.0 - smoothstep(-aa, aa, sy - fluidTop)) * smoothstep(0.56 - aa, 0.56 + aa, sy);
    let meniscus = inBarrel * exp(-pow(max(abs(sy - fluidTop), 0.0), 2.0) / (0.016 * 0.016));
    let inPlunger = inBarrel * (1.0 - smoothstep(-aa, aa, abs(sy - (fluidTop + 0.055)) - 0.048));

    let nxBar = clamp(sx / barW, -1.0, 1.0);
    let glassEdge = pow(max(abs(nxBar), 0.0), 3.6);
    let glassSpec = exp(-pow(max(nxBar + 0.52, 0.0), 2.0) / (0.14 * 0.14));
    let tickMark = step(0.84, fract(sy * 12.0)) * step(0.055, sx) * step(sx, barW - 0.022) * barMask;

    var barRgb = vec3<f32>(0.58, 0.76, 0.86) * (0.18 + 0.65 * glassEdge) + vec3<f32>(0.94, 0.98, 1.0) * glassSpec * 0.65;
    barRgb = mix(barRgb, vec3<f32>(0.24, 0.88, 0.98), inFluid * 0.62);
    barRgb = barRgb + vec3<f32>(0.82, 0.98, 1.0) * meniscus * 0.85;
    barRgb = mix(barRgb, vec3<f32>(0.12, 0.15, 0.20), inPlunger * 0.92);
    barRgb = mix(barRgb, vec3<f32>(0.92, 0.96, 1.0), tickMark * 0.55);
    let barAlpha = clamp(barMask * (0.28 + 0.52 * glassEdge + 0.42 * inFluid + 0.68 * inPlunger + 0.45 * glassSpec + 0.40 * tickMark), 0.0, 0.96);

    // Combine syringe parts
    var syRgb = vec3<f32>(0.0);
    var syA = 0.0;
    if (barAlpha > 0.002) {
      syRgb = barRgb;
      syA = barAlpha;
    }
    if (hubMask > 0.002) {
      let nA = hubMask * 0.98 + syA * (1.0 - hubMask * 0.98);
      syRgb = (hubCol * hubMask * 0.98 + syRgb * syA * (1.0 - hubMask * 0.98)) / max(nA, 0.0001);
      syA = nA;
    }
    if (shaftMask > 0.002) {
      let nA = shaftMask * 0.98 + syA * (1.0 - shaftMask * 0.98);
      syRgb = (steelCol * shaftMask * 0.98 + syRgb * syA * (1.0 - shaftMask * 0.98)) / max(nA, 0.0001);
      syA = nA;
    }

    // Pressurized micro-bubble jet spraying downward while injecting
    if (injectProg > 0.01 && injectProg < 0.99) {
      let jetLen = max(-sy, 0.0);
      let inCone = smoothstep(0.0, 0.04, jetLen) * (1.0 - smoothstep(0.32, 0.72, jetLen));
      let coneW = 0.018 + jetLen * 0.24;
      let coreJet = exp(-pow(max(abs(sx) / max(coneW, 0.01), 0.0), 2.0)) * inCone;
      var bubSum = 0.0;
      for (var bi: i32 = 0; bi < 6; bi = bi + 1) {
        let fb = f32(bi);
        let speed = 1.9 + gmHash(fb) * 1.4;
        let phaseB = fract(simTime * speed + gmHash(fb + 7.3));
        let by = -phaseB * 0.62;
        let bx = (gmHash(fb + 19.1) - 0.5) * (0.04 + phaseB * 0.22);
        let br = 0.011 + 0.014 * gmHash(fb + 31.7);
        let bd = length(vec2<f32>(sx - bx, sy - by));
        bubSum = bubSum + (1.0 - smoothstep(br * 0.45, br * 1.2, bd)) * (1.0 - phaseB);
      }
      let sprayA = clamp(coreJet * 0.55 + bubSum * 0.78, 0.0, 0.92);
      let sprayCol = mix(vec3<f32>(0.24, 0.88, 1.0), vec3<f32>(0.92, 0.99, 1.0), clamp(bubSum, 0.0, 1.0));
      let nA = sprayA + syA * (1.0 - sprayA);
      syRgb = (sprayCol * sprayA + syRgb * syA * (1.0 - sprayA)) / max(nA, 0.0001);
      syA = nA;
    }

    if (syA > 0.002) {
      let nextA = syA + accA * (1.0 - syA);
      accRgb = (syRgb * syA + accRgb * accA * (1.0 - syA)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }

  // ── 4. Player Micro-Capsule (cell-scale probe inside bloodstream) ──
  if (phase > 1.5 && phase < 3.5) {
    let rel = (wp - vec2<f32>(px, py)) * 2.15;
    let cosF = cos(facing);
    let sinF = sin(facing);
    let lx = rel.x * cosF + rel.y * sinF;
    let ly = -rel.x * sinF + rel.y * cosF;

    // Rear thruster plume scaled by thrustFx
    let flicker = 0.84 + 0.16 * sin(simTime * 52.0);
    let tStrength = clamp(0.32 + thrustFx * 1.35, 0.25, 2.0) * flicker;
    let plumeLen = 0.115 * tStrength;
    let pxTail = -0.088 - lx;
    if (pxTail > -0.01 && pxTail < plumeLen * 1.35) {
      let pFrac = clamp(pxTail / max(plumeLen, 0.02), 0.0, 1.0);
      let pW = 0.028 * (1.0 - pFrac * 0.72) + 0.006;
      let pCore = exp(-(ly * ly) / max(pW * pW * 0.42, 0.0001)) * (1.0 - smoothstep(0.0, plumeLen, pxTail));
      let pGlow = exp(-(ly * ly) / max(pW * pW * 2.2, 0.0002)) * (1.0 - smoothstep(0.0, plumeLen * 1.25, pxTail)) * 0.62;
      let pA = clamp(pCore * 0.94 + pGlow * 0.58, 0.0, 1.0);
      let pCol = mix(vec3<f32>(0.12, 0.62, 1.00), vec3<f32>(0.88, 0.99, 1.00), pCore);
      let nextA = pA + accA * (1.0 - pA);
      accRgb = (pCol * pA + accRgb * accA * (1.0 - pA)) / max(nextA, 0.0001);
      accA = nextA;
    }

    // Sleek hydrodynamic torpedo hull
    let taper = 1.0 - 0.28 * clamp((-lx + 0.02) / 0.12, 0.0, 1.0);
    let hullScale = vec2<f32>(1.0, 1.95 / max(taper, 0.55));
    let hullD = length(vec2<f32>(lx - 0.004, ly) * hullScale) - 0.092;
    let hullMask = 1.0 - smoothstep(-aa, aa, hullD);

    // Swept micro-stabilizer fins
    let finX = lx + 0.056;
    let finY = abs(ly) - 0.044;
    let finD = gmBoxDist(vec2<f32>(finX + finY * 0.55, finY - 0.014), vec2<f32>(0.026, 0.018));
    let finMask = 1.0 - smoothstep(-aa, aa, finD);
    let craftMask = max(hullMask, finMask);

    // Panoramic glowing cyan canopy visor
    let visorD = length((vec2<f32>(lx - 0.042, ly)) * vec2<f32>(1.42, 2.05)) - 0.048;
    let visorMask = (1.0 - smoothstep(-aa, aa, visorD)) * hullMask;

    // Surface shading
    let normY = clamp(ly / 0.046, -1.0, 1.0);
    let domeZ = sqrt(max(1.0 - min(normY * normY * 0.85, 0.98), 0.0));
    let metalBase = mix(vec3<f32>(0.42, 0.50, 0.58), vec3<f32>(0.92, 0.97, 1.00), clamp(0.32 + 0.68 * max(normY * 0.55 + 0.45, 0.0) * domeZ, 0.0, 1.0));
    let rimLight = exp(-max(abs(hullD + 0.006), 0.0) / 0.010) * hullMask;
    var craftRgb = metalBase + vec3<f32>(0.24, 0.88, 1.0) * rimLight * 0.42;
    craftRgb = mix(craftRgb, vec3<f32>(0.10, 0.16, 0.24), finMask * (1.0 - hullMask));
    let visorCol = mix(vec3<f32>(0.08, 0.58, 0.92), vec3<f32>(0.76, 0.98, 1.00), clamp(0.45 + 0.55 * (normY + 0.3), 0.0, 1.0));
    craftRgb = mix(craftRgb, visorCol, visorMask * 0.92);

    // Outer cyan shield ring (pulses amber-crimson when slowed by leukocytes)
    let rDist = length(rel);
    let shieldRad = 0.132 + 0.006 * sin(simTime * 6.0);
    let shieldBand = exp(-pow(max(abs(rDist - shieldRad), 0.0), 2.0) / (0.0085 * 0.0085));
    let slowFlash = clamp(invulnT * 2.4, 0.0, 1.0) * (0.60 + 0.40 * sin(simTime * 22.0));
    let baseShield = vec3<f32>(0.20, 0.88, 1.00);
    let shieldCol = mix(baseShield, vec3<f32>(1.00, 0.52, 0.20), slowFlash);
    let shieldA = shieldBand * (0.46 + 0.34 * slowFlash);

    if (craftMask > 0.002) {
      let cA = clamp(craftMask * 0.99, 0.0, 1.0);
      let nextA = cA + accA * (1.0 - cA);
      accRgb = (craftRgb * cA + accRgb * accA * (1.0 - cA)) / max(nextA, 0.0001);
      accA = nextA;
    }
    if (shieldA > 0.002) {
      let nextA = shieldA + accA * (1.0 - shieldA);
      accRgb = (shieldCol * shieldA + accRgb * accA * (1.0 - shieldA)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }

  // ── 5. Short Laser Beam ──
  if (laserT > 0.005) {
    let p0 = vec2<f32>(laserX0, laserY0);
    let p1 = vec2<f32>(laserX1, laserY1);
    let seg = p1 - p0;
    let segLenSq = max(dot(seg, seg), 0.000001);
    let segFrac = clamp(dot(wp - p0, seg) / segLenSq, 0.0, 1.0);
    let dSeg = length(wp - (p0 + seg * segFrac));
    let env = clamp(laserT * 5.8, 0.0, 1.0);

    let coreBeam = exp(-(dSeg * dSeg) / (0.0085 * 0.0085)) * env;
    let midBeam = exp(-(dSeg * dSeg) / (0.022 * 0.022)) * env;
    let glowBeam = exp(-(dSeg * dSeg) / (0.062 * 0.062)) * env;

    var lRgb = vec3<f32>(0.14, 0.78, 1.00) * glowBeam * 0.68 + vec3<f32>(0.36, 0.95, 1.00) * midBeam * 0.85 + vec3<f32>(1.00, 1.00, 1.00) * coreBeam * 1.15;
    var lA = clamp(coreBeam + midBeam * 0.72 + glowBeam * 0.38, 0.0, 1.0);

    // Expanding hit ring at (laserX1, laserY1) when laserHit > 0.5
    if (laserHit > 0.5) {
      let dHit = length(wp - p1);
      let ringR = 0.036 + (1.0 - env) * 0.16;
      let hitRing = exp(-pow(max(abs(dHit - ringR), 0.0), 2.0) / (0.015 * 0.015)) * env;
      let hitCore = exp(-(dHit * dHit) / (0.048 * 0.048)) * env;
      lRgb = lRgb + vec3<f32>(0.72, 0.98, 1.00) * hitRing * 1.05 + vec3<f32>(1.00, 0.96, 0.82) * hitCore * 0.95;
      lA = clamp(max(lA, max(hitRing * 0.95, hitCore * 0.90)), 0.0, 1.0);
    }

    if (lA > 0.002) {
      let nextA = lA + accA * (1.0 - lA);
      accRgb = (clamp(lRgb, vec3<f32>(0.0), vec3<f32>(1.0)) * lA + accRgb * accA * (1.0 - lA)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }

  return vec4<f32>(clamp(accRgb, vec3<f32>(0.0), vec3<f32>(1.0)), clamp(accA, 0.0, 1.0));
}
`;

const COMP_HASH_SIZE = 524288;
const COMP_HASH_BYTES = COMP_HASH_SIZE * 4; // 2 MB

const ARTERY_COMPUTE_WGSL = /* wgsl */ `
const COMP_HASH_SIZE: u32 = 524288u;
const COMP_HASH_MASK: u32 = 524287u;
const SPH_H: f32 = 0.056;
const SPH_H2: f32 = 0.003136;
const SPH_INV_H: f32 = 17.857143;
const SPH_INV_H2: f32 = 318.87755;
const RHO0: f32 = 1.12;
const MAX_NEIGHBORS: u32 = 8u;
const MAX_VISITS: u32 = 16u;
const MAX_CELL_SPD: f32 = 5.5;
const TWO_PI_C: f32 = 6.2831853;

struct CompUniforms {
  c0: vec4<f32>, // gpuCount, dt, simTime, domainScale
  c1: vec4<f32>, // veinHalfX, veinHalfY, flowAngleRad, flowSpeed
  c2: vec4<f32>, // heartPhase, systoleWave, flowFlux, viscosity
  c3: vec4<f32>, // stiffness, turbulence, prevScale, pausedFlag
  c4: vec4<f32>, // stirX, stirY, stirVx, stirVy
  c5: vec4<f32>, // scrollDx, valveActive, valveX, valveGap
  c6: vec4<f32>, // playerActive, playerX, playerY, 0.0
  c7: vec4<f32>, // 0.0, 0.0, 0.0, 0.0
};

@group(0) @binding(0) var<uniform> compU: CompUniforms;
@group(0) @binding(1) var<storage, read> gpuCellsSrc: array<f32>;
@group(0) @binding(2) var<storage, read_write> gpuCellsDst: array<f32>;
@group(0) @binding(3) var<storage, read_write> gpuHead: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> gpuNext: array<i32>;

fn compHashU32(val: u32) -> u32 {
  var x = val;
  x = x ^ (x >> 16u);
  x = x * 0x7feb352du;
  x = x ^ (x >> 15u);
  x = x * 0x846ca68bu;
  x = x ^ (x >> 16u);
  return x;
}

fn compRand(seed: u32) -> f32 {
  return f32(compHashU32(seed) & 0x00ffffffu) / 16777216.0;
}

fn compHashCell(gx: i32, gy: i32, lay: u32) -> u32 {
  let ux = bitcast<u32>(gx);
  let uy = bitcast<u32>(gy);
  return ((ux * 73856093u) ^ (uy * 19349663u) ^ (lay * 83492791u)) & COMP_HASH_MASK;
}

@compute @workgroup_size(256)
fn cs_init_cells(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let gpuTotal = u32(max(compU.c0.x, 0.0));
  if (idx >= gpuTotal) { return; }

  let veinHalfX = max(compU.c1.x, 0.2);
  let veinHalfY = max(compU.c1.y, 0.2);
  let flowAngleRad = compU.c1.z;
  let flowSpeed = compU.c1.w;

  let l0End = u32(f32(gpuTotal) * 0.38);
  let l1End = u32(f32(gpuTotal) * 0.74);

  let s0 = idx * 7u + 131u;
  let r0 = compRand(s0);
  let r1 = compRand(s0 + 1u);
  let r2 = compRand(s0 + 2u);
  let r3 = compRand(s0 + 3u);
  let r4 = compRand(s0 + 4u);
  let r5 = compRand(s0 + 5u);
  let r6 = compRand(s0 + 6u);

  var zDepth = 0.50;
  var radScale = 0.98;
  var layerSpeed = 1.00;
  if (idx < l0End) {
    zDepth = mix(0.06, 0.24, r2);
    radScale = 0.78;
    layerSpeed = 0.68;
  } else if (idx >= l1End) {
    zDepth = mix(0.78, 0.96, r2);
    radScale = 1.22;
    layerSpeed = 1.18;
  } else {
    zDepth = mix(0.42, 0.60, r2);
    radScale = 0.98;
    layerSpeed = 1.00;
  }

  let ySpan = max(veinHalfY - 0.06, 0.12);
  let x = mix(-veinHalfX, veinHalfX, r0);
  let y = mix(-ySpan, ySpan, r1);

  let isPlt = r3 >= 0.90;
  let role = select(0.0, 1.0, isPlt);
  let baseR = select(mix(0.018, 0.024, r4), mix(0.008, 0.011, r4), isPlt);
  let rad = baseR * radScale;
  let ang = r5 * TWO_PI_C;

  let angCos = cos(flowAngleRad);
  let angSin = sin(flowAngleRad);
  let flowV = -x * angSin + y * angCos;
  let latNorm = clamp(abs(flowV) / max(veinHalfY, 0.2), 0.0, 1.0);
  let tLat = max(0.0, 1.0 - 0.86 * latNorm * latNorm);
  let profile = max(0.14, tLat * sqrt(tLat));
  let spd = 0.24 * flowSpeed * profile * layerSpeed;

  let vx = angCos * spd + (r6 - 0.5) * 0.08;
  let vy = angSin * spd + (r5 - 0.5) * 0.08;
  let oxy = mix(0.86, 0.99, r6);

  let base = idx * 12u;
  gpuCellsDst[base + 0u] = x;
  gpuCellsDst[base + 1u] = y;
  gpuCellsDst[base + 2u] = vx;
  gpuCellsDst[base + 3u] = vy;
  gpuCellsDst[base + 4u] = rad;
  gpuCellsDst[base + 5u] = ang;
  gpuCellsDst[base + 6u] = zDepth;
  gpuCellsDst[base + 7u] = role;
  gpuCellsDst[base + 8u] = RHO0;
  gpuCellsDst[base + 9u] = 0.0;
  gpuCellsDst[base + 10u] = oxy;
  gpuCellsDst[base + 11u] = 1000000.0 + f32(idx);
}

@compute @workgroup_size(256)
fn cs_clear_head(@builtin(global_invocation_id) gid: vec3<u32>) {
  let bIdx = gid.x;
  if (bIdx >= COMP_HASH_SIZE) { return; }
  atomicStore(&gpuHead[bIdx], -1i);
}

@compute @workgroup_size(256)
fn cs_build_hash(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let gpuTotal = u32(max(compU.c0.x, 0.0));
  if (idx >= gpuTotal) { return; }

  let base = idx * 12u;
  let x = gpuCellsSrc[base + 0u];
  let y = gpuCellsSrc[base + 1u];
  let zDepth = gpuCellsSrc[base + 6u];

  let gx = i32(floor(x * SPH_INV_H));
  let gy = i32(floor(y * SPH_INV_H));
  let lay = select(select(0u, 1u, zDepth >= 0.33), 2u, zDepth >= 0.67);
  let h = compHashCell(gx, gy, lay);

  let prev = atomicExchange(&gpuHead[h], i32(idx));
  gpuNext[idx] = prev;
}

@compute @workgroup_size(256)
fn cs_step_sph(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let gpuTotal = u32(max(compU.c0.x, 0.0));
  if (idx >= gpuTotal) { return; }
  if (compU.c3.w > 0.5) { return; }

  let dt = clamp(compU.c0.y, 0.0005, 0.05);
  let simTime = compU.c0.z;
  let domScale = max(compU.c0.w, 1.0);
  let veinHalfX = max(compU.c1.x, 0.2);
  let veinHalfY = max(compU.c1.y, 0.2);
  let flowAngleRad = compU.c1.z;
  let flowSpeed = compU.c1.w;

  let heartPhase = compU.c2.x;
  let sysWave = compU.c2.y;
  let flowFlux = compU.c2.z;
  let viscosity = compU.c2.w;

  let stiffness = compU.c3.x;
  let turbulence = compU.c3.y;
  let prevScale = compU.c3.z;

  let stirX = compU.c4.x;
  let stirY = compU.c4.y;
  let stirVx = compU.c4.z;
  let stirVy = compU.c4.w;

  let scrollDx = compU.c5.x;
  let valveFlag = compU.c5.y;
  let valveX = compU.c5.z;
  let valveGap = compU.c5.w;

  let playerFlag = compU.c6.x;
  let playerX = compU.c6.y;
  let playerY = compU.c6.z;

  let base = idx * 12u;
  var x = gpuCellsSrc[base + 0u];
  var y = gpuCellsSrc[base + 1u];
  var vx = gpuCellsSrc[base + 2u];
  var vy = gpuCellsSrc[base + 3u];
  let rad = gpuCellsSrc[base + 4u];
  var ang = gpuCellsSrc[base + 5u];
  let zDepth = gpuCellsSrc[base + 6u];
  let role = gpuCellsSrc[base + 7u];
  var oxy = gpuCellsSrc[base + 10u];
  let cid = gpuCellsSrc[base + 11u];

  let rescaling = abs(domScale - prevScale) > 0.0005 && prevScale > 0.001;
  if (rescaling) {
    let sRatio = domScale / prevScale;
    x = x * sRatio;
    y = y * sRatio;
  }

  let lay = select(select(0u, 1u, zDepth >= 0.33), 2u, zDepth >= 0.67);
  var rho = 1.0;
  var press = 0.0;
  var fx = 0.0;
  var fy = 0.0;

  if (!rescaling) {
    let gx = i32(floor(x * SPH_INV_H));
    let gy = i32(floor(y * SPH_INV_H));
    var found: u32 = 0u;
    var visits: u32 = 0u;

    // Pass 1: Poly6-style density from 3x3 same-layer spatial-hash neighborhood.
    for (var oy: i32 = -1; oy <= 1; oy = oy + 1) {
      if (found >= MAX_NEIGHBORS || visits >= MAX_VISITS) { break; }
      for (var ox: i32 = -1; ox <= 1; ox = ox + 1) {
        if (found >= MAX_NEIGHBORS || visits >= MAX_VISITS) { break; }
        let h = compHashCell(gx + ox, gy + oy, lay);
        var cur = atomicLoad(&gpuHead[h]);
        while (cur >= 0i && found < MAX_NEIGHBORS && visits >= 0u && visits < MAX_VISITS) {
          let j = u32(cur);
          if (j != idx) {
            visits = visits + 1u;
            let jb = j * 12u;
            let jz = gpuCellsSrc[jb + 6u];
            let jLay = select(select(0u, 1u, jz >= 0.33), 2u, jz >= 0.67);
            if (jLay == lay) {
              let dx = x - gpuCellsSrc[jb + 0u];
              let dy = y - gpuCellsSrc[jb + 1u];
              let d2 = dx * dx + dy * dy;
              if (d2 < SPH_H2) {
                let u = (SPH_H2 - d2) * SPH_INV_H2;
                rho = rho + u * u * u * 0.62;
                found = found + 1u;
              }
            }
          }
          cur = gpuNext[j];
        }
      }
    }

    rho = max(0.5, rho);
    press = stiffness * max(0.0, rho - RHO0);

    // Pass 2: Pairwise SPH pressure repulsion, shear viscosity, and soft-body collision.
    var found2: u32 = 0u;
    var visits2: u32 = 0u;
    var pushX = 0.0;
    var pushY = 0.0;
    var impX = 0.0;
    var impY = 0.0;

    for (var oy: i32 = -1; oy <= 1; oy = oy + 1) {
      if (found2 >= MAX_NEIGHBORS || visits2 >= MAX_VISITS) { break; }
      for (var ox: i32 = -1; ox <= 1; ox = ox + 1) {
        if (found2 >= MAX_NEIGHBORS || visits2 >= MAX_VISITS) { break; }
        let h = compHashCell(gx + ox, gy + oy, lay);
        var cur = atomicLoad(&gpuHead[h]);
        while (cur >= 0i && found2 < MAX_NEIGHBORS && visits2 < MAX_VISITS) {
          let j = u32(cur);
          if (j != idx) {
            visits2 = visits2 + 1u;
            let jb = j * 12u;
            let jz = gpuCellsSrc[jb + 6u];
            let jLay = select(select(0u, 1u, jz >= 0.33), 2u, jz >= 0.67);
            if (jLay == lay) {
              let dx = gpuCellsSrc[jb + 0u] - x;
              let dy = gpuCellsSrc[jb + 1u] - y;
              let d2 = dx * dx + dy * dy;
              if (d2 < SPH_H2 && d2 > 0.000001) {
                let dist = sqrt(d2);
                let nrmX = dx / dist;
                let nrmY = dy / dist;
                let q = (SPH_H - dist) * SPH_INV_H;
                let jPress = gpuCellsSrc[jb + 9u];
                let pAvg = 0.5 * (press + jPress);

                found2 = found2 + 1u;
                // Spiky pressure gradient repulsion.
                let pMag = pAvg * q * q * 2.65;
                fx = fx - nrmX * pMag;
                fy = fy - nrmY * pMag;

                // Shear viscosity velocity smoothing.
                let dvx = gpuCellsSrc[jb + 2u] - vx;
                let dvy = gpuCellsSrc[jb + 3u] - vy;
                let viscW = viscosity * q * 1.85;
                fx = fx + dvx * viscW;
                fy = fy + dvy * viscW;

                // Hard-core soft-body cell-cell collision within the same layer.
                let rj = gpuCellsSrc[jb + 4u];
                let minSep = (rad + rj) * 0.96;
                if (dist < minSep) {
                  let overlap = minSep - dist;
                  let push = min(overlap * 0.42, 0.022);
                  pushX = pushX - nrmX * push;
                  pushY = pushY - nrmY * push;

                  let relN = dvx * nrmX + dvy * nrmY;
                  if (relN < 0.0) {
                    let imp = clamp(-relN * 0.78, 0.0, 1.6);
                    impX = impX - nrmX * imp;
                    impY = impY - nrmY * imp;

                    let tx = -nrmY;
                    let ty = nrmX;
                    let relT = dvx * tx + dvy * ty;
                    let scat = clamp(relT * 0.14, -0.35, 0.35);
                    impX = impX + tx * scat;
                    impY = impY + ty * scat;
                  }
                  let spring = overlap * 32.0;
                  fx = fx - nrmX * spring;
                  fy = fy - nrmY * spring;
                }
              }
            }
          }
          cur = gpuNext[j];
        }
      }
    }

    x = x + clamp(pushX, -0.045, 0.045);
    y = y + clamp(pushY, -0.045, 0.045);
    vx = vx + clamp(impX, -2.0, 2.0);
    vy = vy + clamp(impY, -2.0, 2.0);
  }

  // Pass 3: Exact fluid.blood Poiseuille pulsatile wave flow + sinusoidal micro-turbulence.
  let angCos = cos(flowAngleRad);
  let angSin = sin(flowAngleRad);
  let perpX = -angSin;
  let perpY = angCos;
  let along = x * angCos + y * angSin;
  let lat = x * perpX + y * perpY;

  let invHalfLat = 1.0 / max(veinHalfY, 0.2);
  let rA = compRand(idx * 73856093u + 131u);
  let rB = compRand(idx * 83492791u + 17u);
  let wavePhase = along * (3.14159265 / max(veinHalfX, 0.5)) - heartPhase * TWO_PI_C;
  let waveRipple = (0.5 + 0.5 * cos(wavePhase)) * sysWave * (0.18 / domScale);

  let latNorm = clamp(abs(lat) * invHalfLat, 0.0, 1.0);
  let tLat = max(0.0, 1.0 - 0.86 * latNorm * latNorm);
  let profile = max(0.14, tLat * sqrt(tLat));
  let layerSpeed = select(select(0.68, 1.00, zDepth >= 0.33), 1.18, zDepth >= 0.67);

  let speedJitter = 1.0 + (rA - 0.5) * 0.34 * min(1.0, turbulence * 1.2);
  let localFlux = flowFlux * (0.86 + 0.28 * sysWave + waveRipple) + sysWave * 0.22 + waveRipple * 0.45;
  let targetSpd = localFlux * flowSpeed * profile * layerSpeed * speedJitter;
  let targetVx = angCos * targetSpd;
  let targetVy = angSin * targetSpd;

  let invSqrtScale = 1.0 / sqrt(domScale);
  let s1 = 2.6 * invSqrtScale;
  let s2 = 6.4 * invSqrtScale;
  let a1 = x * s1 + simTime * 0.95 + zDepth * 2.7;
  let b1 = y * (s1 * 1.15) - simTime * 0.78 + zDepth * 1.9;
  let c1x = -sin(a1) * sin(b1);
  let c1y = -cos(a1) * cos(b1);

  let rx = (x * 0.80 - y * 0.60) * s2;
  let ry = (x * 0.60 + y * 0.80) * s2;
  let a2 = rx - simTime * 1.85 + zDepth * 5.3;
  let b2 = ry + simTime * 1.55 - zDepth * 3.7;
  let u2 = -sin(a2) * sin(b2);
  let v2 = -cos(a2) * cos(b2);
  let c2x = u2 * 0.80 + v2 * 0.60;
  let c2y = -u2 * 0.60 + v2 * 0.80;

  let jitX = sin(simTime * (2.6 + rA * 2.8) + rB * TWO_PI_C) * 0.42;
  let jitY = cos(simTime * (2.3 + rB * 3.1) + rA * TWO_PI_C) * 0.42;

  let vortexGain = turbulence * (0.90 + 0.95 * sysWave);
  let turbX = (c1x * 0.76 + c2x * 0.62 + jitX) * vortexGain;
  let turbY = (c1y * 0.76 + c2y * 0.62 + jitY) * vortexGain;

  let signLat = select(-1.0, 1.0, lat >= 0.0);
  var marginLat = 0.0;
  if (role < 0.5) {
    marginLat = -latNorm * signLat * 0.08;
  }
  let mfx = perpX * marginLat;
  let mfy = perpY * marginLat;

  let drag = 1.05 + viscosity * 0.72;
  vx = vx + ((targetVx - vx) * drag + fx + turbX + mfx) * dt;
  vy = vy + ((targetVy - vy) * drag + fy + turbY + mfy) * dt;

  // Interactive mouse stir impulse.
  if (stirVx * stirVx + stirVy * stirVy > 0.0001) {
    let stirRad = 0.42 * min(domScale, 3.0);
    let dsx = x - stirX;
    let dsy = y - stirY;
    let ds2 = dsx * dsx + dsy * dsy;
    if (ds2 < stirRad * stirRad) {
      let falloff = 1.0 - sqrt(ds2) / stirRad;
      let gain = falloff * falloff * 0.92;
      vx = vx + stirVx * gain - dsy * gain * 1.4;
      vy = vy + stirVy * gain + dsx * gain * 1.4;
    }
  }

  let spdSq = vx * vx + vy * vy;
  if (spdSq > MAX_CELL_SPD * MAX_CELL_SPD) {
    let invS = MAX_CELL_SPD / sqrt(spdSq);
    vx = vx * invS;
    vy = vy * invS;
  }

  let prevX = x - scrollDx;
  var nx = x + vx * dt;
  var ny = y + vy * dt;

  if (scrollDx > 0.0) {
    nx = nx - scrollDx;
  }

  // Strict clapan valve barrier.
  if (valveFlag > 0.5) {
    let vt = 0.055;
    if (abs(ny) + rad > valveGap) {
      if (prevX >= valveX && nx < valveX + vt + rad) {
        nx = valveX + vt + rad;
        vx = max(vx, 0.08);
      } else if (prevX < valveX && nx > valveX - vt - rad) {
        nx = valveX - vt - rad;
        vx = min(vx, -0.08);
      }
    }
  }

  // Top-layer foreground cell parting around the game micro-capsule.
  if (playerFlag > 0.5 && lay == 2u) {
    let dpx = nx - playerX;
    let dpy = ny - playerY;
    let partR = rad + 0.028;
    let dp2 = dpx * dpx + dpy * dpy;
    if (dp2 < partR * partR && dp2 > 0.000001) {
      let dp = sqrt(dp2);
      let pnx = dpx / dp;
      let pny = dpy / dp;
      let part = (partR - dp) * 0.55;
      nx = nx + pnx * part;
      ny = ny + pny * part;
      vx = vx + pnx * 0.14;
      vy = vy + pny * 0.14;
    }
  }

  // Oxygen unloading & seamless toroidal domain wrapping.
  oxy = clamp(oxy - dt * 0.008, 0.68, 0.995);
  let boundX = veinHalfX + rad + 0.05;
  let boundY = veinHalfY + rad + 0.05;
  let spanX = 2.0 * boundX;
  let spanY = 2.0 * boundY;
  var wrapped = false;
  if (nx > boundX) {
    nx = clamp(nx - spanX, -boundX, boundX);
    wrapped = true;
  } else if (nx < -boundX) {
    nx = clamp(nx + spanX, -boundX, boundX);
    wrapped = true;
  }
  if (ny > boundY) {
    ny = clamp(ny - spanY, -boundY, boundY);
    wrapped = true;
  } else if (ny < -boundY) {
    ny = clamp(ny + spanY, -boundY, boundY);
    wrapped = true;
  }
  if (wrapped) {
    oxy = mix(0.88, 0.995, compRand(idx * 23u + u32(simTime * 60.0)));
  }

  let spdNow = sqrt(vx * vx + vy * vy);
  let shearSpin = -latNorm * signLat * targetSpd * 1.15;
  ang = ang + (shearSpin + select(-0.22, 0.22, (idx & 1u) == 0u) * (0.4 + spdNow * 0.5)) * dt;
  if (ang > TWO_PI_C) { ang = ang - TWO_PI_C; }
  if (ang < 0.0) { ang = ang + TWO_PI_C; }

  gpuCellsDst[base + 0u] = nx;
  gpuCellsDst[base + 1u] = ny;
  gpuCellsDst[base + 2u] = vx;
  gpuCellsDst[base + 3u] = vy;
  gpuCellsDst[base + 4u] = rad;
  gpuCellsDst[base + 5u] = ang;
  gpuCellsDst[base + 6u] = zDepth;
  gpuCellsDst[base + 7u] = role;
  gpuCellsDst[base + 8u] = rho;
  gpuCellsDst[base + 9u] = press;
  gpuCellsDst[base + 10u] = oxy;
  gpuCellsDst[base + 11u] = cid;
}
`;

export class ArteryWebGPURenderer {
  constructor(canvas) {
    this.backend = 'webgpu';
    this.canvas = canvas;
    this.device = null;
    this.ctx = null;
    this.format = 'bgra8unorm';
    this.sceneFormat = 'rgba8unorm';
    this.sampleCount = 1;

    this.sceneTex = null;
    this.sceneView = null;
    this.msaaTex = null;
    this.msaaView = null;
    this.sceneSampler = null;

    this.bgPipeline = null;
    this.cellPipeline = null;
    this.gamePipeline = null;
    this.postPipeline = null;

    this.compInitPipeline = null;
    this.compClearPipeline = null;
    this.compBuildPipeline = null;
    this.compStepPipeline = null;
    this.compBindGroupLayout = null;
    this.compBindGroups = [null, null];

    this.bgUniformBuf = null;
    this.cellUniformBuf = null;
    this.gameUniformBuf = null;
    this.postUniformBuf = null;
    this.compUniformBuf = null;

    this.gpuCellBufs = [null, null];
    this.gpuReadIdx = 0;
    this.gpuHeadBuf = null;
    this.gpuNextBuf = null;
    this.gpuCapacity = 0;
    this.gpuCount = 0;
    this.maxGpuCells = MAX_TOTAL_CELLS;

    this.bgBindGroup = null;
    this.cellBindGroup = null;
    this.gameBindGroup = null;
    this.postBindGroup = null;

    this.instanceBuf = null;
    this.instanceCapBytes = 0;

    this.bgUniformData = new Float32Array(16);
    this.cellUniformData = new Float32Array(12);
    this.gameUniformData = new Float32Array(32);
    this.postUniformData = new Float32Array(8);
    this.compUniformData = new Float32Array(32);

    this.pendingStirX = 0;
    this.pendingStirY = 0;
    this.pendingStirVx = 0;
    this.pendingStirVy = 0;
    this.lastRenderMs = 0;

    this.pixelW = 1;
    this.pixelH = 1;
    this.cssW = 1;
    this.cssH = 1;
    this.dpr = 1;
    this.domainScale = computeDomainScale(DEFAULT_CELL_COUNT);
    this.prevDomainScale = this.domainScale;
    this.zoom = defaultZoomForScale(this.domainScale);
    this.panX = 0;
    this.panY = 0;
    this.disposed = false;
  }

  async init() {
    if (typeof navigator === 'undefined' || !navigator.gpu) {
      throw new Error('WebGPU is not supported in this browser.');
    }

    let adapter = null;
    try {
      adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    } catch {
      adapter = null;
    }
    if (!adapter) {
      adapter = await navigator.gpu.requestAdapter();
    }
    if (!adapter) {
      throw new Error('Unable to acquire a WebGPU adapter.');
    }

    this.device = await adapter.requestDevice();
    this.ctx = this.canvas.getContext('webgpu');
    if (!this.ctx) {
      throw new Error('Unable to acquire WebGPU canvas context.');
    }

    this.format = navigator.gpu.getPreferredCanvasFormat
      ? navigator.gpu.getPreferredCanvasFormat()
      : 'bgra8unorm';

    this.ctx.configure({
      device: this.device,
      format: this.format,
      alphaMode: 'opaque',
    });

    this.bgUniformBuf = this.device.createBuffer({
      size: 16 * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.cellUniformBuf = this.device.createBuffer({
      size: 12 * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.gameUniformBuf = this.device.createBuffer({
      size: 32 * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.postUniformBuf = this.device.createBuffer({
      size: 8 * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.compUniformBuf = this.device.createBuffer({
      size: 32 * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.gpuHeadBuf = this.device.createBuffer({
      size: COMP_HASH_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    const maxBindBytes = Math.min(
      this.device.limits.maxStorageBufferBindingSize || 134217728,
      this.device.limits.maxBufferSize || 268435456,
    );
    this.maxGpuCells = Math.min(MAX_TOTAL_CELLS, Math.floor(maxBindBytes / (CELL_STRIDE * 4)));

    this.sceneSampler = this.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    const bgMod = this.device.createShaderModule({ code: ARTERY_BG_WGSL });
    const cellMod = this.device.createShaderModule({ code: ARTERY_CELL_WGSL });
    const gameMod = this.device.createShaderModule({ code: ARTERY_GAME_WGSL });
    const postMod = this.device.createShaderModule({ code: ARTERY_POST_WGSL });
    const compMod = this.device.createShaderModule({ code: ARTERY_COMPUTE_WGSL });

    this.compBindGroupLayout = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const compPipeLayout = this.device.createPipelineLayout({
      bindGroupLayouts: [this.compBindGroupLayout],
    });
    this.compInitPipeline = this.device.createComputePipeline({
      layout: compPipeLayout,
      compute: { module: compMod, entryPoint: 'cs_init_cells' },
    });
    this.compClearPipeline = this.device.createComputePipeline({
      layout: compPipeLayout,
      compute: { module: compMod, entryPoint: 'cs_clear_head' },
    });
    this.compBuildPipeline = this.device.createComputePipeline({
      layout: compPipeLayout,
      compute: { module: compMod, entryPoint: 'cs_build_hash' },
    });
    this.compStepPipeline = this.device.createComputePipeline({
      layout: compPipeLayout,
      compute: { module: compMod, entryPoint: 'cs_step_sph' },
    });

    this.postPipeline = this.device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: postMod, entryPoint: 'vs_post' },
      fragment: {
        module: postMod,
        entryPoint: 'fs_post',
        targets: [{ format: this.format }],
      },
      primitive: { topology: 'triangle-list' },
      multisample: { count: 1 },
    });

    // Try 4x MSAA on offscreen rgba8unorm scene target, fall back cleanly to 2x or 1x.
    this.sampleCount = 1;
    const candidates = [4, 2, 1];
    let created = false;
    let lastErr = null;
    for (const sc of candidates) {
      try {
        await this._buildScenePipelines(bgMod, cellMod, gameMod, sc);
        this.sampleCount = sc;
        created = true;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!created) {
      throw lastErr || new Error('Failed to create WebGPU pipelines.');
    }

    this.bgBindGroup = this.device.createBindGroup({
      layout: this.bgPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.bgUniformBuf } }],
    });
    this.cellBindGroup = this.device.createBindGroup({
      layout: this.cellPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.cellUniformBuf } }],
    });
    this.gameBindGroup = this.device.createBindGroup({
      layout: this.gamePipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.gameUniformBuf } }],
    });

    // Pre-allocate full 20,000-cell instance buffer (960 KB, zero steady-state reallocs).
    this._ensureInstanceCapacity(MAX_CELL_CAPACITY * CELL_STRIDE * 4);
    this.resize();
  }

  async _buildScenePipelines(bgMod, cellMod, gameMod, sampleCount) {
    const dev = this.device;
    const bgPipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: bgMod, entryPoint: 'vs_bg' },
      fragment: {
        module: bgMod,
        entryPoint: 'fs_bg',
        targets: [{ format: this.sceneFormat }],
      },
      primitive: { topology: 'triangle-list' },
      multisample: { count: sampleCount },
    });

    const cellPipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: cellMod,
        entryPoint: 'vs_cell',
        buffers: [
          {
            arrayStride: CELL_STRIDE * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
              { shaderLocation: 2, offset: 32, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: cellMod,
        entryPoint: 'fs_cell',
        targets: [
          {
            format: this.sceneFormat,
            blend: {
              color: {
                srcFactor: 'src-alpha',
                dstFactor: 'one-minus-src-alpha',
                operation: 'add',
              },
              alpha: {
                srcFactor: 'one',
                dstFactor: 'one-minus-src-alpha',
                operation: 'add',
              },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
      multisample: { count: sampleCount },
    });

    const gamePipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: gameMod, entryPoint: 'vs_game' },
      fragment: {
        module: gameMod,
        entryPoint: 'fs_game',
        targets: [
          {
            format: this.sceneFormat,
            blend: {
              color: {
                srcFactor: 'src-alpha',
                dstFactor: 'one-minus-src-alpha',
                operation: 'add',
              },
              alpha: {
                srcFactor: 'one',
                dstFactor: 'one-minus-src-alpha',
                operation: 'add',
              },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
      multisample: { count: sampleCount },
    });

    if (sampleCount > 1) {
      const testTex = dev.createTexture({
        size: [4, 4],
        sampleCount,
        format: this.sceneFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      testTex.destroy();
    }

    this.bgPipeline = bgPipeline;
    this.cellPipeline = cellPipeline;
    this.gamePipeline = gamePipeline;
  }

  _ensureInstanceCapacity(byteLen) {
    if (!this.device) return;
    const needed = Math.max(byteLen, 64);
    if (this.instanceBuf && needed <= this.instanceCapBytes) return;
    const baseCap = MAX_CELL_CAPACITY * CELL_STRIDE * 4;
    const nextCap = Math.max(needed, this.instanceCapBytes ? this.instanceCapBytes * 2 : baseCap);
    if (this.instanceBuf) {
      this.instanceBuf.destroy();
    }
    this.instanceBuf = this.device.createBuffer({
      size: nextCap,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.instanceCapBytes = nextCap;
  }

  _rebuildTargets() {
    if (this.sceneTex) {
      this.sceneTex.destroy();
      this.sceneTex = null;
      this.sceneView = null;
    }
    if (this.msaaTex) {
      this.msaaTex.destroy();
      this.msaaTex = null;
      this.msaaView = null;
    }
    this.postBindGroup = null;

    if (!this.device || !this.postPipeline || !this.sceneSampler) return;

    this.sceneTex = this.device.createTexture({
      size: [this.pixelW, this.pixelH],
      sampleCount: 1,
      format: this.sceneFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.sceneView = this.sceneTex.createView();

    if (this.sampleCount > 1) {
      this.msaaTex = this.device.createTexture({
        size: [this.pixelW, this.pixelH],
        sampleCount: this.sampleCount,
        format: this.sceneFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.msaaView = this.msaaTex.createView();
    }

    this.postBindGroup = this.device.createBindGroup({
      layout: this.postPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.postUniformBuf } },
        { binding: 1, resource: this.sceneSampler },
        { binding: 2, resource: this.sceneView },
      ],
    });
  }

  resize(width, height) {
    if (this.disposed || !this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(width ?? (rect.width || window.innerWidth || 1)));
    const cssH = Math.max(1, Math.round(height ?? (rect.height || window.innerHeight || 1)));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(cssW * dpr));
    const ph = Math.max(1, Math.round(cssH * dpr));

    const targetsReady = Boolean(this.sceneView && this.postBindGroup && (this.sampleCount <= 1 || this.msaaView));
    if (pw === this.pixelW && ph === this.pixelH && cssW === this.cssW && cssH === this.cssH && targetsReady) {
      return;
    }

    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;
    this.pixelW = pw;
    this.pixelH = ph;
    this.canvas.width = pw;
    this.canvas.height = ph;
    this._rebuildTargets();
  }

  _ensureGpuCellCapacity(count) {
    if (!this.device || count <= 0) return;
    if (this.gpuCellBufs[0] && this.gpuCellBufs[1] && this.gpuNextBuf && count <= this.gpuCapacity && this.compBindGroups[0]) return;
    const nextCap = Math.min(
      this.maxGpuCells,
      Math.max(count, this.gpuCapacity ? this.gpuCapacity * 2 : 65536),
    );
    if (this.gpuCellBufs[0]) this.gpuCellBufs[0].destroy();
    if (this.gpuCellBufs[1]) this.gpuCellBufs[1].destroy();
    if (this.gpuNextBuf) this.gpuNextBuf.destroy();

    const bufUsage = GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST;
    const bufBytes = nextCap * CELL_STRIDE * 4;
    this.gpuCellBufs[0] = this.device.createBuffer({ size: bufBytes, usage: bufUsage });
    this.gpuCellBufs[1] = this.device.createBuffer({ size: bufBytes, usage: bufUsage });
    this.gpuNextBuf = this.device.createBuffer({
      size: nextCap * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.gpuCapacity = nextCap;
    this.gpuCount = 0;
    this.gpuReadIdx = 0;
    this.compBindGroups[0] = this.device.createBindGroup({
      layout: this.compBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.compUniformBuf } },
        { binding: 1, resource: { buffer: this.gpuCellBufs[0] } },
        { binding: 2, resource: { buffer: this.gpuCellBufs[1] } },
        { binding: 3, resource: { buffer: this.gpuHeadBuf } },
        { binding: 4, resource: { buffer: this.gpuNextBuf } },
      ],
    });
    this.compBindGroups[1] = this.device.createBindGroup({
      layout: this.compBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.compUniformBuf } },
        { binding: 1, resource: { buffer: this.gpuCellBufs[1] } },
        { binding: 2, resource: { buffer: this.gpuCellBufs[0] } },
        { binding: 3, resource: { buffer: this.gpuHeadBuf } },
        { binding: 4, resource: { buffer: this.gpuNextBuf } },
      ],
    });
  }

  queueStir(wx, wy, vx, vy) {
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return;
    this.pendingStirX = wx;
    this.pendingStirY = wy;
    this.pendingStirVx += Number.isFinite(vx) ? vx : 0;
    this.pendingStirVy += Number.isFinite(vy) ? vy : 0;
  }

  setDomainScale(scale) {
    this.domainScale = Math.max(1.0, Number(scale) || 1.0);
  }

  setView(zoom, panX, panY, domainScale) {
    if (domainScale !== undefined) {
      this.domainScale = Math.max(1.0, Number(domainScale) || 1.0);
    }
    this.zoom = clampZoom(zoom, this.domainScale);
    const clamped = clampPan(panX, panY, this.cssW, this.cssH, this.zoom, this.domainScale);
    this.panX = clamped.x;
    this.panY = clamped.y;
  }

  getViewTransform() {
    return computeViewTransform(this.cssW, this.cssH, this.zoom, this.panX, this.panY, this.domainScale);
  }

  /**
   * @param {{
   *   cells: Float32Array,
   *   cellCount: number,
   *   totalCellCount?: number,
   *   domainScale?: number,
   *   simTime: number,
   *   systoleWave: number,
   *   heartPhase: number,
   *   pressureMmhg: number,
   *   avgSpeed: number,
   *   pulseStrength: number,
   *   flowAngleRad?: number,
   *   flowSpeed?: number,
   *   viscosity?: number,
   *   stiffness?: number,
   *   turbulence?: number,
   *   scrollDx?: number,
   *   zoom?: number,
   *   panX?: number,
   *   panY?: number,
   *   paused: boolean,
   *   hoveredEntityIdx: number,
   *   pinnedEntityIdx?: number,
   *   gameState?: Float32Array|null,
   * }} state
   */
  render(state) {
    if (
      this.disposed ||
      !this.device ||
      !this.ctx ||
      !this.bgPipeline ||
      !this.cellPipeline ||
      !this.postPipeline ||
      !this.sceneView ||
      !this.postBindGroup
    ) {
      return;
    }

    const domScale = state.domainScale !== undefined
      ? Math.max(1.0, Number(state.domainScale) || 1.0)
      : this.domainScale;
    this.domainScale = domScale;

    const z = state.zoom !== undefined ? clampZoom(state.zoom, domScale) : clampZoom(this.zoom, domScale);
    const px = state.panX !== undefined ? state.panX : this.panX;
    const py = state.panY !== undefined ? state.panY : this.panY;
    this.zoom = z;
    this.panX = Number.isFinite(px) ? px : 0;
    this.panY = Number.isFinite(py) ? py : 0;

    const veinHalfX = DOMAIN_HALF_X * domScale;
    const veinHalfY = DOMAIN_HALF_Y * domScale;
    const flowAngleRad = Number.isFinite(state.flowAngleRad) ? Number(state.flowAngleRad) : 0;
    const vt = computeViewTransform(this.cssW, this.cssH, this.zoom, this.panX, this.panY, domScale);

    const nowMs = performance.now();
    const dt = this.lastRenderMs > 0
      ? Math.max(0.0005, Math.min(0.05, (nowMs - this.lastRenderMs) * 0.001))
      : 1 / 60;
    this.lastRenderMs = nowMs;

    const bgU = this.bgUniformData;
    bgU[0] = vt.halfX;
    bgU[1] = vt.halfY;
    bgU[2] = state.simTime || 0;
    bgU[3] = state.systoleWave || 0;
    bgU[4] = state.heartPhase || 0;
    bgU[5] = state.pressureMmhg || 110;
    bgU[6] = state.avgSpeed || 0;
    bgU[7] = this.pixelW;
    bgU[8] = this.pixelH;
    bgU[9] = state.pulseStrength ?? 1.35;
    bgU[10] = state.paused ? 1.0 : 0.0;
    bgU[11] = veinHalfY;
    bgU[12] = this.panX;
    bgU[13] = this.panY;
    bgU[14] = flowAngleRad;
    bgU[15] = this.zoom;
    this.device.queue.writeBuffer(this.bgUniformBuf, 0, bgU);

    const hoveredEid = state.hoveredEntityIdx >= 0 ? state.hoveredEntityIdx : -1.0;
    const pinnedEid = state.pinnedEntityIdx !== undefined && state.pinnedEntityIdx >= 0 ? state.pinnedEntityIdx : -1.0;

    const cellU = this.cellUniformData;
    cellU[0] = vt.halfX;
    cellU[1] = vt.halfY;
    cellU[2] = state.simTime || 0;
    cellU[3] = state.systoleWave || 0;
    cellU[4] = hoveredEid;
    cellU[5] = this.pixelW;
    cellU[6] = this.pixelH;
    cellU[7] = veinHalfY;
    cellU[8] = this.panX;
    cellU[9] = this.panY;
    cellU[10] = pinnedEid;
    cellU[11] = this.zoom;
    this.device.queue.writeBuffer(this.cellUniformBuf, 0, cellU);

    const postU = this.postUniformData;
    postU[0] = this.pixelW;
    postU[1] = this.pixelH;
    postU[2] = state.simTime || 0;
    postU[3] = state.systoleWave || 0;
    postU[4] = this.zoom;
    postU[5] = 16.0 * Math.max(1.0, this.dpr * 0.85);
    postU[6] = 0.56;
    postU[7] = 0.86;
    this.device.queue.writeBuffer(this.postUniformBuf, 0, postU);

    const gs = state.gameState;
    const drawGame = Boolean(gs && (gs[0] || 0) >= 0.5 && this.gamePipeline && this.gameBindGroup && this.gameUniformBuf);
    if (drawGame) {
      const gU = this.gameUniformData;
      // g0: halfX, halfY, panX, panY
      gU[0] = vt.halfX;
      gU[1] = vt.halfY;
      gU[2] = this.panX;
      gU[3] = this.panY;
      // g1: simTime, phase, syringeT, injectProg
      gU[4] = state.simTime || 0;
      gU[5] = gs[0] || 0;
      gU[6] = gs[1] || 0;
      gU[7] = gs[2] || 0;
      // g2: px, py, vx, vy
      gU[8] = gs[3] || 0;
      gU[9] = gs[4] || 0;
      gU[10] = gs[5] || 0;
      gU[11] = gs[6] || 0;
      // g3: facing, hp, invulnT, thrustFx
      gU[12] = gs[7] || 0;
      gU[13] = gs[8] || 0;
      gU[14] = gs[9] || 0;
      gU[15] = gs[10] || 0;
      // g4: laserT, laserX0, laserY0, laserX1
      gU[16] = gs[18] || 0;
      gU[17] = gs[19] || 0;
      gU[18] = gs[20] || 0;
      gU[19] = gs[21] || 0;
      // g5: laserY1, laserHit, valve0X, valve0Open
      gU[20] = gs[22] || 0;
      gU[21] = gs[23] || 0;
      gU[22] = gs[24] ?? 99;
      gU[23] = gs[25] || 0;
      // g6: valve1X, valve1Open, heartX, heartBeat
      gU[24] = gs[26] ?? 99;
      gU[25] = gs[27] || 0;
      gU[26] = gs[28] ?? 99;
      gU[27] = gs[29] || 0;
      // g7: viewW, viewH, domainHalfY, progressRatio
      gU[28] = this.pixelW;
      gU[29] = this.pixelH;
      gU[30] = veinHalfY;
      gU[31] = gs[30] || 0;
      this.device.queue.writeBuffer(this.gameUniformBuf, 0, gU);
    }

    const ecsCount = Math.max(0, state.cellCount | 0);
    if (ecsCount > 0 && state.cells && state.cells.length >= ecsCount * CELL_STRIDE) {
      const byteLen = ecsCount * CELL_STRIDE * 4;
      this._ensureInstanceCapacity(byteLen);
      this.device.queue.writeBuffer(
        this.instanceBuf,
        0,
        state.cells.buffer,
        state.cells.byteOffset,
        byteLen,
      );
    }

    const totalWanted = state.totalCellCount !== undefined ? Math.round(Number(state.totalCellCount) || 0) : ecsCount;
    const gpuTarget = totalWanted > ecsCount
      ? Math.min(this.maxGpuCells, totalWanted - ecsCount)
      : 0;
    let needsInit = false;
    if (gpuTarget > 0) {
      this._ensureGpuCellCapacity(gpuTarget);
      if (gpuTarget !== this.gpuCount) {
        this.gpuCount = gpuTarget;
        needsInit = true;
      }
    } else {
      this.gpuCount = 0;
    }

    const encoder = this.device.createCommandEncoder();

    if (this.gpuCount > 0 && this.gpuCellBufs[0] && this.compBindGroups[0]) {
      const cU = this.compUniformData;
      const gPhase = gs ? (gs[0] || 0) : 0;
      const playerActive = gPhase > 1.5 && gPhase < 3.5 ? 1.0 : 0.0;
      let valveActive = 0.0;
      let valveX = 99.0;
      let valveGap = 0.34;
      if (gs && gPhase > 1.5 && gPhase < 3.5) {
        const v0x = gs[24] ?? 99;
        const v1x = gs[26] ?? 99;
        if (Math.abs(v0x) < veinHalfX + 0.3) {
          valveActive = 1.0;
          valveX = v0x;
          valveGap = (gs[25] || 0) * 0.34;
        } else if (Math.abs(v1x) < veinHalfX + 0.3) {
          valveActive = 1.0;
          valveX = v1x;
          valveGap = (gs[27] || 0) * 0.34;
        }
      }

      const sysW = state.systoleWave || 0;
      const pStr = state.pulseStrength ?? 1.0;
      const flowFlux = Math.min(3.4, Math.max(0.08, 0.08 + 1.68 * sysW * pStr));

      // c0: gpuCount, dt, simTime, domainScale
      cU[0] = this.gpuCount;
      cU[1] = dt;
      cU[2] = state.simTime || 0;
      cU[3] = domScale;
      // c1: veinHalfX, veinHalfY, flowAngleRad, flowSpeed
      cU[4] = veinHalfX;
      cU[5] = veinHalfY;
      cU[6] = flowAngleRad;
      cU[7] = state.flowSpeed ?? 1.0;
      // c2: heartPhase, systoleWave, flowFlux, viscosity
      cU[8] = state.heartPhase || 0;
      cU[9] = sysW;
      cU[10] = flowFlux;
      cU[11] = state.viscosity ?? 0.42;
      // c3: stiffness, turbulence, prevScale, pausedFlag
      cU[12] = state.stiffness ?? 1.0;
      cU[13] = state.turbulence ?? 0.85;
      cU[14] = needsInit ? domScale : this.prevDomainScale;
      cU[15] = state.paused ? 1.0 : 0.0;
      // c4: stirX, stirY, stirVx, stirVy
      cU[16] = this.pendingStirX;
      cU[17] = this.pendingStirY;
      cU[18] = this.pendingStirVx;
      cU[19] = this.pendingStirVy;
      // c5: scrollDx, valveActive, valveX, valveGap
      cU[20] = state.scrollDx || 0;
      cU[21] = valveActive;
      cU[22] = valveX;
      cU[23] = valveGap;
      // c6: playerActive, playerX, playerY, 0.0
      cU[24] = playerActive;
      cU[25] = gs ? (gs[3] || 0) : 0;
      cU[26] = gs ? (gs[4] || 0) : 0;
      cU[27] = 0.0;
      // c7: reserved
      cU[28] = 0.0;
      cU[29] = 0.0;
      cU[30] = 0.0;
      cU[31] = 0.0;
      this.device.queue.writeBuffer(this.compUniformBuf, 0, cU);

      this.pendingStirVx = 0;
      this.pendingStirVy = 0;

      const cellGroups = Math.ceil(this.gpuCount / 256);
      const hashGroups = Math.ceil(COMP_HASH_SIZE / 256);

      const compPass = encoder.beginComputePass();
      if (needsInit) {
        // Initialize into gpuCellBufs[1] cleanly.
        compPass.setBindGroup(0, this.compBindGroups[0]);
        compPass.setPipeline(this.compInitPipeline);
        compPass.dispatchWorkgroups(cellGroups);
        this.gpuReadIdx = 1;
      }
      if (!state.paused) {
        compPass.setBindGroup(0, this.compBindGroups[this.gpuReadIdx]);
        compPass.setPipeline(this.compClearPipeline);
        compPass.dispatchWorkgroups(hashGroups);
        compPass.setPipeline(this.compBuildPipeline);
        compPass.dispatchWorkgroups(cellGroups);
        compPass.setPipeline(this.compStepPipeline);
        compPass.dispatchWorkgroups(cellGroups);
        this.gpuReadIdx = this.gpuReadIdx ^ 1;
      }
      compPass.end();
    }
    this.prevDomainScale = domScale;

    const sceneAttach = this.sampleCount > 1 && this.msaaView
      ? {
          view: this.msaaView,
          resolveTarget: this.sceneView,
          clearValue: { r: 0.012, g: 0.0, b: 0.004, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'discard',
        }
      : {
          view: this.sceneView,
          clearValue: { r: 0.012, g: 0.0, b: 0.004, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        };

    // Pass 1 + Pass 2 -> offscreen rgba8unorm sceneTex
    const scenePass = encoder.beginRenderPass({ colorAttachments: [sceneAttach] });
    scenePass.setPipeline(this.bgPipeline);
    scenePass.setBindGroup(0, this.bgBindGroup);
    scenePass.draw(3);

    const activeGpuBuf = this.gpuCellBufs[this.gpuReadIdx];
    if (this.gpuCount > 0 && activeGpuBuf) {
      const gpuL0End = Math.floor(this.gpuCount * 0.38);
      const gpuL1End = Math.floor(this.gpuCount * 0.74);

      const findLayerSplit = (threshold) => {
        if (ecsCount <= 0 || !state.cells) return 0;
        let lo = 0;
        let hi = ecsCount;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (state.cells[mid * CELL_STRIDE + 6] < threshold) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
      const ecsL0End = findLayerSplit(0.33);
      const ecsL1End = findLayerSplit(0.67);

      scenePass.setPipeline(this.cellPipeline);
      scenePass.setBindGroup(0, this.cellBindGroup);

      // Layer 0 (deep)
      if (gpuL0End > 0) {
        scenePass.setVertexBuffer(0, activeGpuBuf);
        scenePass.draw(6, gpuL0End, 0, 0);
      }
      if (ecsL0End > 0 && this.instanceBuf) {
        scenePass.setVertexBuffer(0, this.instanceBuf);
        scenePass.draw(6, ecsL0End, 0, 0);
      }

      // Layer 1 (mid)
      if (gpuL1End > gpuL0End) {
        scenePass.setVertexBuffer(0, activeGpuBuf);
        scenePass.draw(6, gpuL1End - gpuL0End, 0, gpuL0End);
      }
      if (ecsL1End > ecsL0End && this.instanceBuf) {
        scenePass.setVertexBuffer(0, this.instanceBuf);
        scenePass.draw(6, ecsL1End - ecsL0End, 0, ecsL0End);
      }

      // Layer 2 (fore)
      if (this.gpuCount > gpuL1End) {
        scenePass.setVertexBuffer(0, activeGpuBuf);
        scenePass.draw(6, this.gpuCount - gpuL1End, 0, gpuL1End);
      }
      if (ecsCount > ecsL1End && this.instanceBuf) {
        scenePass.setVertexBuffer(0, this.instanceBuf);
        scenePass.draw(6, ecsCount - ecsL1End, 0, ecsL1End);
      }
    } else if (ecsCount > 0 && this.instanceBuf) {
      scenePass.setPipeline(this.cellPipeline);
      scenePass.setBindGroup(0, this.cellBindGroup);
      scenePass.setVertexBuffer(0, this.instanceBuf);
      scenePass.draw(6, ecsCount);
    }

    if (drawGame) {
      // Draw player ship, valves, heart & laser in the top cell layer (layer-2 cells physically part around the ship).
      scenePass.setPipeline(this.gamePipeline);
      scenePass.setBindGroup(0, this.gameBindGroup);
      scenePass.draw(3);
    }
    scenePass.end();

    // Pass 3 -> optical edge blur, dark blood-red vignette, hero contrast fade -> swapchain
    const swapView = this.ctx.getCurrentTexture().createView();
    const postPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: swapView,
          clearValue: { r: 0.012, g: 0.001, b: 0.002, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    postPass.setPipeline(this.postPipeline);
    postPass.setBindGroup(0, this.postBindGroup);
    postPass.draw(3);
    postPass.end();

    this.device.queue.submit([encoder.finish()]);
  }

  dispose() {
    this.disposed = true;
    if (this.sceneTex) {
      this.sceneTex.destroy();
      this.sceneTex = null;
      this.sceneView = null;
    }
    if (this.msaaTex) {
      this.msaaTex.destroy();
      this.msaaTex = null;
      this.msaaView = null;
    }
    if (this.instanceBuf) {
      this.instanceBuf.destroy();
      this.instanceBuf = null;
    }
    if (this.gpuCellBufs[0]) {
      this.gpuCellBufs[0].destroy();
      this.gpuCellBufs[0] = null;
    }
    if (this.gpuCellBufs[1]) {
      this.gpuCellBufs[1].destroy();
      this.gpuCellBufs[1] = null;
    }
    if (this.gpuHeadBuf) {
      this.gpuHeadBuf.destroy();
      this.gpuHeadBuf = null;
    }
    if (this.gpuNextBuf) {
      this.gpuNextBuf.destroy();
      this.gpuNextBuf = null;
    }
    if (this.compUniformBuf) {
      this.compUniformBuf.destroy();
      this.compUniformBuf = null;
    }
    if (this.bgUniformBuf) {
      this.bgUniformBuf.destroy();
      this.bgUniformBuf = null;
    }
    if (this.cellUniformBuf) {
      this.cellUniformBuf.destroy();
      this.cellUniformBuf = null;
    }
    if (this.gameUniformBuf) {
      this.gameUniformBuf.destroy();
      this.gameUniformBuf = null;
    }
    if (this.postUniformBuf) {
      this.postUniformBuf.destroy();
      this.postUniformBuf = null;
    }
    this.compBindGroups = [null, null];
    this.compBindGroupLayout = null;
    this.compInitPipeline = null;
    this.compClearPipeline = null;
    this.compBuildPipeline = null;
    this.compStepPipeline = null;
    this.postBindGroup = null;
    this.bgBindGroup = null;
    this.cellBindGroup = null;
    this.gameBindGroup = null;
    this.gamePipeline = null;
    if (this.device) {
      this.device.destroy();
      this.device = null;
    }
    this.ctx = null;
  }
}
