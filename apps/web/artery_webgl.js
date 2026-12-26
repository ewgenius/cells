// WebGL2 fallback renderer for the full-viewport Arterial Blood Flow landing demo.
// Mirrors ArteryWebGPURenderer 1:1 (background, 3-layer instanced 32B Blood ECS cells,
// hidden micro-probe game overlay, and edge-blur/vignette post-process).

import {
  CELL_BYTE_STRIDE,
  DEFAULT_CELL_COUNT,
  DOMAIN_HALF_X,
  DOMAIN_HALF_Y,
  MAX_TOTAL_CELLS,
  clampPan,
  clampZoom,
  computeDomainScale,
  computeViewTransform,
  defaultZoomForScale,
} from './artery_webgpu.js';

const ARTERY_BG_VERT_GLSL = `#version 300 es
precision highp float;
out vec2 vNdcPt;
void main() {
  vec2 triPts[3] = vec2[3](
    vec2(-1.0, -1.0),
    vec2(3.0, -1.0),
    vec2(-1.0, 3.0)
  );
  vec2 pt = triPts[gl_VertexID];
  gl_Position = vec4(pt, 0.0, 1.0);
  vNdcPt = pt;
}
`;

const ARTERY_BG_FRAG_GLSL = `#version 300 es
precision highp float;
uniform vec4 uBg[4];
in vec2 vNdcPt;
out vec4 fragColor;

float bgHash21(vec2 p) {
  vec2 q = fract(p * vec2(123.34, 456.21));
  q = q + dot(q, q + 45.32);
  return fract(q.x * q.y);
}

void main() {
  float halfX = uBg[0].x;
  float halfY = uBg[0].y;
  float simTime = uBg[0].z;
  float sysWave = clamp(uBg[0].w, 0.0, 1.6);
  float heartPhase = uBg[1].x;
  float avgSpeed = uBg[1].z;
  float pulseStr = clamp(uBg[2].y, 0.2, 3.0);
  float domHalfY = uBg[2].w;
  float panX = uBg[3].x;
  float panY = uBg[3].y;
  float flowAng = uBg[3].z;

  vec2 worldPt = vec2(panX + vNdcPt.x * halfX, panY + vNdcPt.y * halfY);

  float angCos = cos(flowAng);
  float angSin = sin(flowAng);
  float flowU = worldPt.x * angCos + worldPt.y * angSin;
  float flowV = -worldPt.x * angSin + worldPt.y * angCos;

  float flowRate = 0.44 + avgSpeed * 0.24 + sysWave * 0.36;
  float flowShift = simTime * flowRate;

  float vScale = max(domHalfY / 0.78, 1.0);
  float uNorm = flowU / vScale;
  float vNorm = flowV / vScale;
  float detailFade = 1.0 - smoothstep(0.85, 2.8, halfY);
  float invWaveSpread = 1.0 / (vScale * vScale);
  float pulseExpand = 1.0 + 0.032 * sysWave * clamp(pulseStr * 0.65, 0.3, 1.35);
  float wallRippleA = sin(uNorm * 3.1 - flowShift * 2.2 / vScale) * 0.024 * vScale * (0.25 + 0.75 * detailFade);
  float wallRippleB = cos(uNorm * 7.4 - flowShift * 3.9 / vScale + 1.3) * 0.010 * vScale * detailFade;
  float spanRef = mix(domHalfY, 1.06 * vScale, abs(angSin) * 0.55);
  float topWall = spanRef * pulseExpand + wallRippleA + wallRippleB - 0.055 * vScale;
  float botWall = -spanRef * pulseExpand + wallRippleA * 0.85 - wallRippleB + 0.055 * vScale;

  float topDist = topWall - flowV;
  float botDist = flowV - botWall;
  float wallDist = min(topDist, botDist);
  float wallDistNorm = wallDist / vScale;

  float absNormV = clamp(abs(flowV) / max(spanRef, 0.1), 0.0, 1.5);
  float axisGlow = exp(-absNormV * absNormV * 2.15);
  vec3 voidCol = vec3(0.012, 0.000, 0.004);
  vec3 darkPlasma = vec3(0.043, 0.004, 0.012);
  vec3 midPlasma = vec3(0.102, 0.008, 0.020);
  vec3 corePlasma = vec3(0.165, 0.012, 0.031);

  vec3 baseBg = mix(voidCol, darkPlasma, smoothstep(1.18, 0.32, absNormV));
  baseBg = mix(baseBg, midPlasma, axisGlow * 0.78);
  baseBg = mix(baseBg, corePlasma, axisGlow * (0.28 + 0.32 * sysWave));

  float waveCenter = mix(-1.95 * vScale, 1.95 * vScale, fract(heartPhase));
  float waveDx = flowU - waveCenter;
  float waveTight = exp(-(waveDx * waveDx) * 3.4 * invWaveSpread);
  float waveHalo = exp(-(waveDx * waveDx) * 0.92 * invWaveSpread);
  float waveDrive = (0.34 + 0.66 * clamp(sysWave, 0.0, 1.35)) * clamp(pulseStr * 0.75, 0.35, 1.45);
  float centerWeight = 0.24 + 0.76 * axisGlow;
  float waveCrestW = mix(0.28, 0.85, detailFade);
  float waveBand = (waveTight * waveCrestW + waveHalo * 0.34) * waveDrive * centerWeight;
  baseBg = baseBg + vec3(0.21, 0.011, 0.024) * waveBand;

  float echoCenter = mix(-1.95 * vScale, 1.95 * vScale, fract(heartPhase - 0.32));
  float echoDx = flowU - echoCenter;
  float echoBand = exp(-(echoDx * echoDx) * 2.2 * invWaveSpread) * centerWeight * 0.26 * waveDrive;
  baseBg = baseBg + vec3(0.11, 0.006, 0.014) * echoBand;

  float shiftNorm = flowShift / vScale;
  float svA = vNorm * 11.5 + sin(uNorm * 2.5 - shiftNorm * 1.7) * 0.68;
  float streamA = pow(max(0.5 + 0.5 * sin(svA + uNorm * 0.85 - shiftNorm * 1.25), 0.00001), 5.0);
  float svB = vNorm * 23.0 - cos(uNorm * 3.9 - shiftNorm * 2.5) * 0.52;
  float streamB = pow(max(0.5 + 0.5 * sin(svB + shiftNorm * 0.65), 0.00001), 7.0);
  float svC = vNorm * 5.4 + sin(uNorm * 1.45 - shiftNorm * 0.95) * 0.88;
  float streamC = pow(max(0.5 + 0.5 * cos(svC - uNorm * 0.32), 0.00001), 4.0);

  float streakMix = (streamA * 0.48 + streamB * 0.24 + streamC * 0.30) * (0.30 + 0.70 * axisGlow);
  vec3 streakCol = vec3(0.26, 0.014, 0.032) * (0.42 + 0.62 * sysWave + 0.68 * waveBand);
  baseBg = baseBg + streakCol * streakMix * 0.42 * detailFade;

  vec2 cellGrid = vec2(uNorm, vNorm) * 14.0 - vec2(shiftNorm * 3.1, 0.0);
  vec2 gCell = floor(cellGrid);
  vec2 gLoc = fract(cellGrid) - 0.5;
  float gRnd = bgHash21(gCell);
  float bokeh = smoothstep(0.28, 0.04, length(gLoc)) * step(0.84, gRnd);
  baseBg = baseBg + vec3(0.18, 0.010, 0.022) * bokeh * axisGlow * 0.16 * detailFade;

  float lumenMask = smoothstep(-0.048 - 0.08 * (1.0 - detailFade), 0.095 + 0.14 * (1.0 - detailFade), wallDistNorm);
  float wallDepth = clamp(-wallDistNorm / 0.24, 0.0, 1.0);
  float fiberA = 0.5 + 0.5 * sin(uNorm * 14.0 - shiftNorm * 0.75 + wallDistNorm * 46.0);
  float fiberB = 0.5 + 0.5 * cos(uNorm * 29.0 + wallDistNorm * 72.0);
  float ridgeVal = mix(0.5, fiberA * 0.65 + fiberB * 0.35, detailFade);

  vec3 wallDark = vec3(0.016, 0.001, 0.004);
  vec3 wallMid = vec3(0.088, 0.005, 0.014);
  vec3 wallRim = vec3(0.360, 0.022, 0.048);
  vec3 wallCol = mix(wallMid, wallDark, smoothstep(0.0, 0.85, wallDepth));
  wallCol = wallCol * (0.70 + 0.46 * ridgeVal);

  float rimDelta = (wallDistNorm - 0.012) / mix(0.11, 0.052, detailFade);
  float rimBand = exp(-(rimDelta * rimDelta));
  float wetSheen = rimBand * (0.30 + 0.38 * ridgeVal + 0.58 * waveBand + 0.22 * sysWave);
  vec3 finalBg = mix(wallCol, baseBg, lumenMask);
  finalBg = finalBg + wallRim * wetSheen * mix(0.14, 0.40, detailFade);

  fragColor = vec4(clamp(finalBg, vec3(0.0), vec3(1.0)), 1.0);
}
`;

const ARTERY_CELL_VERT_GLSL = `#version 300 es
precision highp float;
uniform vec4 uCell[3];

layout(location = 0) in vec4 aCellA;
layout(location = 1) in vec3 aCellB;
layout(location = 2) in uint aCellMeta;

out vec2 vLocalUv;
out vec4 vCellAngZRO;
out vec4 vCellPhys;
out vec4 vCellMisc;

void main() {
  vec2 quadPts[6] = vec2[6](
    vec2(-1.0, -1.0),
    vec2(1.0, -1.0),
    vec2(1.0, 1.0),
    vec2(-1.0, -1.0),
    vec2(1.0, 1.0),
    vec2(-1.0, 1.0)
  );

  float halfX = uCell[0].x;
  float halfY = uCell[0].y;
  float simTime = uCell[0].z;
  float hoveredEid = uCell[1].x;
  float viewH = max(uCell[1].z, 1.0);
  float panX = uCell[2].x;
  float panY = uCell[2].y;
  float pinnedEid = uCell[2].z;
  float pxPerWorld = viewH / max(halfY * 2.0, 0.001);

  vec2 qPt = quadPts[gl_VertexID];
  float cx = aCellA.x;
  float cy = aCellA.y;
  float spd = length(vec2(aCellA.z, aCellA.w));

  float cellRad = max(aCellB.x, 0.008);
  float cellAng = aCellB.y;
  float cellZ = clamp(aCellB.z, 0.0, 1.0);
  float cellEid = float(aCellMeta & 0xFFFFFu);
  float cellRole = float((aCellMeta >> 20u) & 0x7u);
  float cellOxy = clamp(float((aCellMeta >> 23u) & 0x1FFu) / 511.0, 0.0, 1.0);

  float hoverHit = (hoveredEid >= 0.0 && abs(cellEid - hoveredEid) < 0.25) ? 1.0 : 0.0;
  float pinHit = (pinnedEid >= 0.0 && abs(cellEid - pinnedEid) < 0.25) ? 1.0 : 0.0;

  float depthScale = mix(0.84, 1.07, cellZ);
  float isPathogen = (cellRole > 2.5) ? 1.0 : 0.0;
  float expandFactor = mix(1.54, 1.88, isPathogen) + max(hoverHit, pinHit) * mix(0.26, 0.24, isPathogen);
  float drawRad = cellRad * depthScale * expandFactor;
  if (cellRole > 2.5) {
    drawRad = drawRad * mix(0.28, 1.0, cellOxy);
  } else if (cellRole > 1.5 && cellRole < 2.5) {
    drawRad = drawRad * (1.0 + 0.08 * sin(simTime * 14.0) * smoothstep(0.93, 0.99, cellOxy));
  }

  float cullX = halfX + drawRad * 1.25;
  float cullY = halfY + drawRad * 1.25;
  if (abs(cx - panX) > cullX || abs(cy - panY) > cullY) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vLocalUv = vec2(0.0);
    vCellAngZRO = vec4(0.0);
    vCellPhys = vec4(0.0, 0.0, 0.0, 1.0);
    vCellMisc = vec4(0.0, 1.0, 0.0, 0.0);
    return;
  }

  float rawPxRad = drawRad * pxPerWorld;
  float minDrawRad = 1.25 / max(pxPerWorld, 1.0);
  float finalDrawRad = max(drawRad, minDrawRad);

  float tumbleWave = sin(cellAng * 0.85 + cellZ * 4.7 + simTime * 0.28);
  float squashAmt = mix(0.56, 0.98, abs(tumbleWave) * 0.82 + 0.18);
  float stretchAmt = 1.0 + clamp(spd * 0.055, 0.0, 0.14);

  vec2 worldPt = vec2(cx, cy) + qPt * finalDrawRad;
  vec2 ndcPt = vec2((worldPt.x - panX) / halfX, (worldPt.y - panY) / halfY);

  gl_Position = vec4(ndcPt, 0.0, 1.0);
  vLocalUv = qPt * expandFactor;
  vCellAngZRO = vec4(cellAng, cellZ, cellRole, cellOxy);
  vCellPhys = vec4(1.0, clamp(spd * 0.22, 0.0, 1.0), cellEid, stretchAmt);
  vCellMisc = vec4(rawPxRad, squashAmt, hoverHit, pinHit);
}
`;

const ARTERY_CELL_FRAG_GLSL = `#version 300 es
precision highp float;
uniform vec4 uCell[3];

in vec2 vLocalUv;
in vec4 vCellAngZRO;
in vec4 vCellPhys;
in vec4 vCellMisc;

out vec4 fragColor;

void main() {
  float simTime = uCell[0].z;
  float sysWave = clamp(uCell[0].w, 0.0, 1.6);

  float cellAng = vCellAngZRO.x;
  float cellZ = vCellAngZRO.y;
  float cellRole = vCellAngZRO.z;
  float cellOxy = vCellAngZRO.w;
  float cellPres = clamp(vCellPhys.y, 0.0, 2.0);
  float stretchAmt = vCellPhys.w;
  float squashAmt = vCellMisc.y;
  float hoverHit = vCellMisc.z;
  float pinHit = vCellMisc.w;

  float dofShade = 0.68;
  float dofOuter = 1.04;
  float dofInner = 0.89;
  float dofSpec = 0.56;
  float dofAlpha = 0.90;
  if (cellZ < 0.33) {
    dofShade = 0.38;
    dofOuter = 1.14;
    dofInner = 0.76;
    dofSpec = 0.16;
    dofAlpha = 0.74;
  } else if (cellZ >= 0.68) {
    dofShade = 0.96;
    dofOuter = 1.02;
    dofInner = 0.93;
    dofSpec = 1.00;
    dofAlpha = 0.98;
  }

  float pxRad = vCellMisc.x;
  if (pxRad < 4.5 && hoverHit < 0.5 && pinHit < 0.5 && cellRole < 1.5) {
    float rFast = length(vLocalUv);
    if (rFast > 1.08) { discard; }
    float softInner = mix(0.32, 0.68, smoothstep(1.2, 3.4, pxRad));
    float mFast = 1.0 - smoothstep(softInner, 1.06, rFast);
    float dimple = mix(0.65, 1.0, smoothstep(0.08, 0.58, rFast));
    vec3 rimHi = vec3(0.24, 0.025, 0.04) * smoothstep(0.45, 0.88, rFast) * dofShade;
    vec3 baseC = mix(vec3(0.24, 0.012, 0.024), vec3(0.54, 0.034, 0.058), cellOxy) * dimple * dofShade + rimHi;
    fragColor = vec4(clamp(baseC, vec3(0.0), vec3(1.0)), mFast * dofAlpha);
    return;
  }

  float rotCos = cos(cellAng);
  float rotSin = sin(cellAng);
  vec2 p = vLocalUv;
  vec2 rotPt = vec2(
    p.x * rotCos + p.y * rotSin,
    -p.x * rotSin + p.y * rotCos
  );

  vec3 lightVec3 = normalize(vec3(-0.52, 0.64, 0.56));
  vec3 viewVec3 = vec3(0.0, 0.0, 1.0);
  vec3 halfVec3 = normalize(lightVec3 + viewVec3);

  vec3 pixelRgb = vec3(0.0);
  float alphaVal = 0.0;
  float ringDist = 2.0;

  if (cellRole < 0.5) {
    vec2 ellPt = vec2(rotPt.x / stretchAmt, rotPt.y / squashAmt);
    float rVal = length(ellPt);
    ringDist = rVal;

    float haloAmt = smoothstep(1.38, 0.72, rVal) * mix(0.08, 0.32, cellZ);
    float bodyMask = smoothstep(dofOuter, dofInner, rVal);
    if (bodyMask < 0.002 && haloAmt < 0.004 && hoverHit < 0.5 && pinHit < 0.5) {
      discard;
    }

    float nr = clamp(rVal, 0.0, 1.0);
    float edgeCurve = sqrt(max(1.0 - nr * nr, 0.0001));
    float rimDelta = (nr - 0.66) / 0.25;
    float rimBump = exp(-(rimDelta * rimDelta)) * 0.44;
    float dipDelta = nr / 0.42;
    float dimpleDip = exp(-(dipDelta * dipDelta)) * 0.62;

    vec2 dirUnit = ellPt / max(rVal, 0.001);
    float rimSlope = -(nr - 0.66) / (0.25 * 0.25) * rimBump * 0.5;
    float dipSlope = (nr / (0.42 * 0.42)) * dimpleDip * 0.44;
    float outerSlope = -nr / max(edgeCurve, 0.14) * 0.34;
    float slopeMag = clamp(rimSlope + dipSlope + outerSlope, -2.2, 2.2);

    vec2 gradLocal = -dirUnit * slopeMag;
    vec2 gradScreen = vec2(
      gradLocal.x * rotCos - gradLocal.y * rotSin,
      gradLocal.x * rotSin + gradLocal.y * rotCos
    );
    vec3 normVec = normalize(vec3(gradScreen.x, gradScreen.y, 1.0));

    float diffAmt = max(dot(normVec, lightVec3), 0.0);
    float specCore = pow(max(dot(normVec, halfVec3), 0.00001), 40.0);
    float specBroad = pow(max(dot(normVec, halfVec3), 0.00001), 11.0);
    float fresAmt = pow(max(1.0 - max(normVec.z, 0.0), 0.00001), 2.8);

    vec3 venousCol = vec3(0.14, 0.006, 0.015);
    vec3 arterialCol = vec3(0.46, 0.024, 0.048);
    vec3 brightRimCol = vec3(0.62, 0.052, 0.082);
    vec3 dimpleDarkCol = vec3(0.055, 0.002, 0.007);
    vec3 specTint = vec3(0.88, 0.24, 0.28);

    vec3 cellRgb = mix(venousCol, arterialCol, 0.25 + 0.75 * cellOxy);
    float dimpleMask = smoothstep(0.56, 0.08, nr);
    cellRgb = mix(cellRgb, dimpleDarkCol, dimpleMask * 0.72);
    cellRgb = cellRgb + vec3(0.16, 0.009, 0.018) * dimpleMask * (0.24 + 0.34 * sysWave);
    cellRgb = mix(cellRgb, brightRimCol, rimBump * 0.36 * diffAmt);
    cellRgb = cellRgb * (0.44 + 0.72 * diffAmt + 0.14 * sysWave + 0.07 * cellPres);
    cellRgb = cellRgb + specTint * (specCore * 0.84 + specBroad * 0.16) * dofSpec;
    cellRgb = cellRgb + vec3(0.54, 0.048, 0.076) * fresAmt * (0.34 + 0.22 * dofSpec);
    cellRgb = cellRgb * dofShade;

    vec3 haloCol = vec3(0.010, 0.001, 0.002);
    pixelRgb = mix(haloCol, cellRgb, bodyMask);
    alphaVal = clamp(max(bodyMask * dofAlpha, haloAmt), 0.0, 1.0);
  } else if (cellRole < 1.5) {
    float angPt = atan(rotPt.y, rotPt.x);
    float lobeMod = 1.0 + 0.16 * sin(angPt * 5.0 + cellAng * 2.0) + 0.08 * cos(angPt * 3.0);
    float rVal = length(vec2(rotPt.x, rotPt.y / max(squashAmt, 0.48))) / lobeMod;
    ringDist = rVal;

    float bodyMask = smoothstep(dofOuter, min(dofInner, 0.80), rVal);
    if (bodyMask < 0.003 && hoverHit < 0.5 && pinHit < 0.5) {
      discard;
    }

    float rClamped = clamp(rVal, 0.0, 1.0);
    float edgeCurve = sqrt(max(1.0 - rClamped * rClamped, 0.0001));
    vec3 nLocal = normalize(vec3(rotPt.x * 1.4, rotPt.y * 1.4, max(edgeCurve, 0.25)));
    float diffAmt = max(dot(nLocal, lightVec3), 0.0);
    float specCore = pow(max(dot(nLocal, halfVec3), 0.00001), 30.0);

    vec3 pltDark = vec3(0.11, 0.006, 0.015);
    vec3 pltRim = vec3(0.42, 0.032, 0.056);
    vec3 cellRgb = mix(pltDark, pltRim, 0.30 + 0.70 * diffAmt);
    cellRgb = cellRgb + vec3(0.82, 0.22, 0.26) * specCore * 0.68 * dofSpec;
    cellRgb = cellRgb * dofShade;

    pixelRgb = cellRgb;
    alphaVal = bodyMask * clamp(dofAlpha * 0.94, 0.0, 1.0);
  } else if (cellRole < 2.5) {
    float rVal = length(rotPt);
    ringDist = rVal;
    float haloAmt = smoothstep(1.36, 0.78, rVal) * 0.22;
    float bodyMask = smoothstep(dofOuter, min(dofInner, 0.86), rVal);
    if (bodyMask < 0.002 && haloAmt < 0.004 && hoverHit < 0.5 && pinHit < 0.5) {
      discard;
    }

    float rClamped = clamp(rVal, 0.0, 1.0);
    float edgeCurve = sqrt(max(1.0 - rClamped * rClamped, 0.0001));
    vec3 normVec = normalize(vec3(p.x, p.y, max(edgeCurve, 0.18)));
    float diffAmt = max(dot(normVec, lightVec3), 0.0);
    float specCore = pow(max(dot(normVec, halfVec3), 0.00001), 26.0);
    float fresAmt = pow(max(1.0 - max(normVec.z, 0.0), 0.00001), 2.3);

    float spentAmt = 1.0 - smoothstep(0.02, 0.14, cellOxy);
    float partialAmt = (1.0 - smoothstep(0.42, 0.62, cellOxy)) * (1.0 - spentAmt);
    float engulfPulse = smoothstep(0.92, 0.99, cellOxy) * (1.0 - spentAmt);

    vec2 nucDrift = vec2(sin(simTime * 0.35 + cellAng), cos(simTime * 0.31 + cellAng)) * 0.06;
    float dA = length(rotPt - vec2(-0.22, 0.12) + nucDrift) / 0.24;
    float dB = length(rotPt - vec2(0.21, 0.06) - nucDrift) / 0.22;
    float dC = length(rotPt - vec2(0.01, -0.22) + nucDrift) / 0.20;
    float nucMask = clamp(exp(-(dA * dA)) + exp(-(dB * dB)) + exp(-(dC * dC)), 0.0, 1.0);

    float vacDist = length(rotPt - vec2(0.18, -0.14) - nucDrift * 0.5) / 0.17;
    float vacMask = exp(-(vacDist * vacDist)) * partialAmt;

    float gran = 0.5 + 0.5 * sin(rotPt.x * 26.0 + cellAng * 3.0) * cos(rotPt.y * 26.0 - cellAng * 2.0);
    float wbcGran = mix(0.86 + 0.16 * gran, 0.93 + 0.08 * gran, spentAmt);

    vec3 cytoActive = vec3(0.48, 0.10, 0.13);
    vec3 cytoPartial = mix(cytoActive, vec3(0.76, 0.62, 0.66), partialAmt * 0.55);
    vec3 cytoSpent = vec3(0.88, 0.90, 0.93);
    vec3 cytoBase = mix(cytoPartial, cytoSpent, spentAmt);

    vec3 nucActive = vec3(0.14, 0.008, 0.022);
    vec3 nucSpent = vec3(0.58, 0.60, 0.64);
    vec3 nucCol = mix(nucActive, nucSpent, spentAmt);

    vec3 rimActive = mix(vec3(0.72, 0.18, 0.22), vec3(0.96, 0.30, 0.38), engulfPulse);
    vec3 rimSpent = vec3(0.96, 0.97, 0.99);
    vec3 rimGlowCol = mix(rimActive, rimSpent, spentAmt);

    vec3 specActive = vec3(0.88, 0.28, 0.32);
    vec3 specSpent = vec3(0.94, 0.96, 0.99);
    vec3 specTint = mix(specActive, specSpent, spentAmt);

    vec3 cellRgb = mix(cytoBase * wbcGran, nucCol, nucMask * mix(0.74, 0.56, spentAmt));
    cellRgb = mix(cellRgb, vec3(0.88, 0.84, 0.88), vacMask * 0.42);
    float wbcLight = mix(0.46 + 0.62 * diffAmt + 0.14 * sysWave, 0.64 + 0.40 * diffAmt + 0.04 * sysWave, spentAmt);
    cellRgb = cellRgb * wbcLight;
    cellRgb = cellRgb + rimGlowCol * fresAmt * (mix(0.46, 0.34, spentAmt) + 0.20 * dofSpec + 0.34 * engulfPulse);
    cellRgb = cellRgb + specTint * specCore * mix(0.66, 0.34, spentAmt) * dofSpec;
    float wbcShade = dofShade * mix(1.0, 1.12, spentAmt);
    cellRgb = cellRgb * wbcShade;

    vec3 haloActive = mix(vec3(0.20, 0.016, 0.032), vec3(0.44, 0.04, 0.08), engulfPulse * 0.65);
    vec3 haloSpent = vec3(0.55, 0.57, 0.62);
    vec3 wbcHalo = mix(haloActive, haloSpent, spentAmt);
    pixelRgb = mix(wbcHalo, cellRgb, bodyMask);
    float wbcAlpha = mix(dofAlpha * 0.90, dofAlpha * 0.94, spentAmt);
    alphaVal = clamp(max(bodyMask * wbcAlpha, haloAmt * (0.62 + 0.28 * engulfPulse)), 0.0, 1.0);
  } else if (cellRole < 3.5) {
    float spinAng = cellAng + simTime * 0.45;
    float spCos = cos(spinAng);
    float spSin = sin(spinAng);
    vec2 vPt = vec2(
      p.x * spCos + p.y * spSin,
      -p.x * spSin + p.y * spCos
    );
    float vRad = length(vPt);
    float seg = 0.78539816;
    float vAng = atan(vPt.y, vPt.x);
    float wAng = abs(vAng - floor((vAng + seg * 0.5) / seg) * seg);
    vec2 wPt = vec2(cos(wAng), sin(wAng)) * vRad;

    float coreDist = vRad - 0.54;
    float stalkX = clamp(wPt.x, 0.44, 0.90);
    float stalkDist = length(wPt - vec2(stalkX, 0.0)) - 0.068;
    float tipDist = length(wPt - vec2(0.96, 0.0)) - 0.105;
    float spikeDist = min(stalkDist, tipDist);
    float virDist = min(coreDist, spikeDist);
    ringDist = vRad / 1.08;

    float softEdge = mix(0.05, 0.13, 1.0 - cellZ);
    float bodyMask = smoothstep(softEdge, -0.025, virDist);
    float haloAmt = smoothstep(0.36, -0.02, virDist) * mix(0.12, 0.28, cellZ);
    if (bodyMask < 0.002 && haloAmt < 0.004 && hoverHit < 0.5 && pinHit < 0.5) {
      discard;
    }

    float coreNormZ = sqrt(max(0.54 * 0.54 - min(vRad * vRad, 0.52 * 0.52), 0.015));
    vec3 nCore = normalize(vec3(vPt.x, vPt.y, coreNormZ));
    vec2 tipOff = wPt - vec2(0.96, 0.0);
    vec3 nTip = normalize(vec3(tipOff.x, tipOff.y, sqrt(max(0.012 - min(dot(tipOff, tipOff), 0.010), 0.002))));
    float isSpike = smoothstep(0.02, -0.02, spikeDist - coreDist);
    vec3 normVec = normalize(mix(nCore, nTip, isSpike));

    float diffAmt = max(dot(normVec, lightVec3), 0.0);
    float specCore = pow(max(dot(normVec, halfVec3), 0.00001), 32.0);
    float fresAmt = pow(max(1.0 - max(normVec.z, 0.0), 0.00001), 2.1);

    float pulseVir = 0.5 + 0.5 * sin(simTime * 4.4 + cellAng * 3.0);
    vec3 capsidDark = vec3(0.08, 0.015, 0.16);
    vec3 capsidMid = vec3(0.36, 0.08, 0.66);
    vec3 innerPulseCol = vec3(0.62, 0.18, 0.96) * (0.25 + 0.75 * cellOxy) * (0.45 + 0.55 * pulseVir);
    vec3 spikeBaseCol = vec3(0.44, 0.10, 0.78);
    vec3 spikeTipGlow = vec3(0.84, 0.42, 1.00);

    float coreGlow = smoothstep(0.46, 0.06, vRad);
    vec3 coreRgb = mix(capsidDark, capsidMid, 0.30 + 0.70 * diffAmt);
    coreRgb = coreRgb + innerPulseCol * coreGlow * 0.58;
    coreRgb = coreRgb + vec3(0.60, 0.18, 0.94) * fresAmt * 0.65;

    float tipMask = smoothstep(0.80, 0.96, vRad);
    vec3 spikeRgb = mix(spikeBaseCol, spikeTipGlow, tipMask * (0.55 + 0.45 * cellOxy));
    spikeRgb = spikeRgb * (0.48 + 0.68 * diffAmt);

    vec3 cellRgb = mix(coreRgb, spikeRgb, isSpike);
    cellRgb = cellRgb + vec3(0.92, 0.72, 1.00) * specCore * 0.78 * dofSpec;
    cellRgb = cellRgb + spikeTipGlow * fresAmt * (0.34 + 0.20 * dofSpec) * (0.5 + 0.5 * cellOxy);
    cellRgb = cellRgb * dofShade;

    vec3 virHalo = vec3(0.24, 0.04, 0.44);
    pixelRgb = mix(virHalo, cellRgb, bodyMask);
    alphaVal = clamp(max(bodyMask * dofAlpha * 0.96, haloAmt * 0.68), 0.0, 1.0);
  } else {
    float segX = clamp(rotPt.x, -0.46, 0.36);
    vec2 capVec = rotPt - vec2(segX, 0.0);
    float capDist = length(capVec) - 0.24;

    float tailX = clamp(rotPt.x, -1.36, -0.46);
    float tailWave = sin(tailX * 16.0 + simTime * 11.0 + cellAng * 2.0) * 0.13 * smoothstep(-0.44, -1.25, tailX);
    vec2 tailVec = vec2(rotPt.x - tailX, rotPt.y - tailWave);
    float tailTaper = mix(0.036, 0.015, smoothstep(-0.46, -1.36, tailX));
    float tailDist = length(tailVec) - tailTaper;

    ringDist = capDist + 1.0;

    float softEdge = mix(0.04, 0.11, 1.0 - cellZ);
    float bacMask = smoothstep(softEdge, -0.02, capDist);
    float tailMask = smoothstep(0.026, -0.008, tailDist) * smoothstep(-0.38, -0.48, rotPt.x) * smoothstep(-1.44, -1.30, rotPt.x);
    float bodyMask = max(bacMask, tailMask * 0.92);
    float haloAmt = smoothstep(0.32, -0.02, capDist) * mix(0.10, 0.24, cellZ);
    if (bodyMask < 0.002 && haloAmt < 0.004 && hoverHit < 0.5 && pinHit < 0.5) {
      discard;
    }

    float capLenSq = min(dot(capVec, capVec), 0.23 * 0.23);
    vec3 nCap = normalize(vec3(capVec.x, capVec.y, sqrt(max(0.24 * 0.24 - capLenSq, 0.004))));
    float diffAmt = max(dot(nCap, lightVec3), 0.0);
    float specCore = pow(max(dot(nCap, halfVec3), 0.00001), 34.0);
    float fresAmt = pow(max(1.0 - max(nCap.z, 0.0), 0.00001), 2.4);

    float wallBand = 0.5 + 0.5 * sin(rotPt.x * 20.0 + cellAng * 1.5);
    vec3 bacDark = vec3(0.02, 0.11, 0.035);
    vec3 bacWall = vec3(0.12, 0.50, 0.16);
    vec3 bacCore = vec3(0.26, 0.82, 0.24) * (0.28 + 0.72 * cellOxy);
    float coreGlow = smoothstep(0.21, 0.03, length(capVec));

    vec3 bacRgb = mix(bacDark, bacWall, (0.34 + 0.66 * diffAmt) * (0.80 + 0.24 * wallBand));
    bacRgb = bacRgb + bacCore * coreGlow * 0.52;
    bacRgb = bacRgb + vec3(0.36, 0.90, 0.34) * fresAmt * (0.48 + 0.24 * dofSpec);
    bacRgb = bacRgb + vec3(0.76, 1.00, 0.74) * specCore * 0.78 * dofSpec;
    bacRgb = bacRgb * dofShade;

    vec3 tailRgb = vec3(0.34, 0.88, 0.30) * (0.52 + 0.48 * cellOxy) * dofShade;
    vec3 cellRgb = mix(tailRgb, bacRgb, clamp(bacMask / max(bodyMask, 0.001), 0.0, 1.0));

    vec3 bacHalo = vec3(0.04, 0.26, 0.08);
    pixelRgb = mix(bacHalo, cellRgb, bodyMask);
    alphaVal = clamp(max(bodyMask * dofAlpha * 0.94, haloAmt * 0.60), 0.0, 1.0);
  }

  if (hoverHit > 0.5 && pinHit < 0.5) {
    float hDelta = (ringDist - 1.06) / 0.075;
    float hBand = exp(-(hDelta * hDelta));
    pixelRgb = mix(pixelRgb, vec3(0.96, 0.18, 0.24), clamp(hBand * 0.95, 0.0, 1.0));
    alphaVal = max(alphaVal, hBand * 0.94);
  }

  if (pinHit > 0.5) {
    float pulsePin = 0.5 + 0.5 * sin(simTime * 5.2);
    float ringCenter = 1.08 + 0.055 * pulsePin;
    float pCoreDelta = (ringDist - ringCenter) / 0.068;
    float pGlowDelta = (ringDist - ringCenter) / 0.19;
    float pCore = exp(-(pCoreDelta * pCoreDelta));
    float pGlow = exp(-(pGlowDelta * pGlowDelta)) * (0.42 + 0.30 * pulsePin);
    float pAmt = clamp(pCore * 0.98 + pGlow * 0.58, 0.0, 1.0);
    vec3 pCol = mix(vec3(0.92, 0.09, 0.16), vec3(1.00, 0.32, 0.38), pCore);
    pixelRgb = mix(pixelRgb, pCol, pAmt);
    alphaVal = max(alphaVal, pAmt);
  }

  fragColor = vec4(clamp(pixelRgb, vec3(0.0), vec3(1.0)), alphaVal);
}
`;

const ARTERY_POST_VERT_GLSL = `#version 300 es
precision highp float;
out vec2 vNdcPt;
out vec2 vTexUv;
void main() {
  vec2 triPts[3] = vec2[3](
    vec2(-1.0, -1.0),
    vec2(3.0, -1.0),
    vec2(-1.0, 3.0)
  );
  vec2 pt = triPts[gl_VertexID];
  gl_Position = vec4(pt, 0.0, 1.0);
  vNdcPt = pt;
  vTexUv = pt * 0.5 + 0.5;
}
`;

const ARTERY_POST_FRAG_GLSL = `#version 300 es
precision highp float;
uniform vec4 uPost[2];
uniform sampler2D uSceneTex;

in vec2 vNdcPt;
in vec2 vTexUv;
out vec4 fragColor;

float postHash21(vec2 p) {
  vec2 q = fract(p * vec2(123.34, 456.21));
  q = q + dot(q, q + 45.32);
  return fract(q.x * q.y);
}

void main() {
  float viewW = max(uPost[0].x, 1.0);
  float viewH = max(uPost[0].y, 1.0);
  float simTime = uPost[0].z;
  float edgeBlurPx = uPost[1].y;
  float heroDimAmt = uPost[1].z;
  float vigStrength = uPost[1].w;

  vec2 ndcPt = vNdcPt;
  vec2 uv = vTexUv;
  vec2 texelSz = vec2(1.0 / viewW, 1.0 / viewH);

  float edgeT = smoothstep(0.44, 1.12, length(ndcPt * vec2(0.88, 1.00)));
  float blurRad = edgeT * edgeT * edgeBlurPx;

  vec3 centerCol = textureLod(uSceneTex, uv, 0.0).rgb;
  vec3 blurred = centerCol;

  if (blurRad > 0.25) {
    vec3 acc = centerCol * 0.80;
    float wSum = 0.80;
    float goldenAng = 2.39996323;
    for (int k = 0; k < 12; k = k + 1) {
      float fk = float(k);
      float ang = fk * goldenAng;
      float rNorm = sqrt((fk + 0.5) / 12.0);
      vec2 tapOff = vec2(cos(ang), sin(ang)) * (rNorm * blurRad) * texelSz;
      vec2 sampleUv = clamp(uv + tapOff, vec2(0.001), vec2(0.999));
      acc = acc + textureLod(uSceneTex, sampleUv, 0.0).rgb;
      wSum = wSum + 1.0;
    }
    blurred = acc / wSum;
  }

  vec3 col = mix(blurred, vec3(0.012, 0.001, 0.002), edgeT * vigStrength);

  float heroDx = (ndcPt.x + 0.45) * 1.12;
  float heroDy = (ndcPt.y - 0.02) * 1.25;
  float heroDim = exp(-(heroDx * heroDx + heroDy * heroDy) * 1.10);
  col = mix(col, vec3(0.014, 0.001, 0.003), heroDim * heroDimAmt);

  float grain = (postHash21(gl_FragCoord.xy + vec2(simTime * 19.0, simTime * 7.0)) - 0.5) * 0.012;
  col = clamp(col + vec3(grain, grain * 0.25, grain * 0.35), vec3(0.0), vec3(1.0));

  fragColor = vec4(col, 1.0);
}
`;

const ARTERY_GAME_VERT_GLSL = `#version 300 es
precision highp float;
out vec2 vNdcPt;
void main() {
  vec2 triPts[3] = vec2[3](
    vec2(-1.0, -1.0),
    vec2(3.0, -1.0),
    vec2(-1.0, 3.0)
  );
  vec2 pt = triPts[gl_VertexID];
  gl_Position = vec4(pt, 0.0, 1.0);
  vNdcPt = pt;
}
`;

const ARTERY_GAME_FRAG_GLSL = `#version 300 es
precision highp float;
uniform vec4 uGame[8];
in vec2 vNdcPt;
out vec4 fragColor;

float gmBoxDist(vec2 p, vec2 halfExt) {
  vec2 d = abs(p) - halfExt;
  return length(max(d, vec2(0.0))) + min(max(d.x, d.y), 0.0);
}

float gmSmin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / max(k, 0.0001), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float gmHash(float n) {
  return fract(sin(n * 127.1 + 311.7) * 43758.5453123);
}

float gmHeartSdf(vec2 p, float heartX, float beatAmt) {
  vec2 hc = vec2(heartX + 0.34, 0.0);
  float sc = 1.0 + 0.095 * beatAmt;
  vec2 q = (p - hc) / sc;
  float upperLobe = length((q - vec2(-0.18, 0.24)) * vec2(1.05, 1.18)) - 0.36;
  float lowerLobe = length((q - vec2(-0.20, -0.24)) * vec2(1.05, 1.18)) - 0.38;
  float mainChamber = length((q - vec2(0.18, 0.0)) * vec2(0.78, 0.90)) - 0.58;
  float collar = length((q - vec2(-0.48, 0.0)) * vec2(1.35, 1.85)) - 0.28;
  float bodyU = gmSmin(upperLobe, lowerLobe, 0.22);
  float bodyM = gmSmin(bodyU, mainChamber, 0.26);
  float sculpted = gmSmin(bodyM, collar, 0.16);
  return sculpted * sc;
}

vec4 gmValveEval(vec2 wp, float vPosX, float vOpen, float domHalfY, float aa, float simTime) {
  float openAmt = clamp(vOpen, 0.0, 1.0);
  float wallY = domHalfY * 0.96;
  float gap = openAmt * 0.34;
  float absY = abs(wp.y);
  float spanY = max(wallY - gap, 0.06);
  float tArch = clamp((absY - gap) / spanY, 0.0, 1.0);

  float bowX = (-0.145 * (1.0 - tArch) * (1.0 - tArch) + 0.03 * sin(tArch * 3.14159)) * (1.0 - 0.42 * openAmt);
  float spineX = vPosX + bowX;
  float dx = wp.x - spineX;
  float halfThick = mix(0.032, 0.088, tArch * tArch * 0.72 + tArch * 0.28);

  float tipGap = max(gap - absY, 0.0);
  float wallOver = max(absY - (wallY + 0.08), 0.0);
  float yBound = max(tipGap, wallOver);
  float leafletDist = length(vec2(max(abs(dx) - halfThick, 0.0), yBound));
  float innerSigned = abs(dx) - halfThick;
  float dVal = (yBound > 0.0 || innerSigned > 0.0) ? leafletDist : innerSigned;

  float ringY = absY - wallY * 0.93;
  float anchorDist = length(vec2((wp.x - vPosX) * 0.78, ringY)) - 0.095;
  float shapeD = gmSmin(dVal, anchorDist, 0.045);

  float bodyMask = 1.0 - smoothstep(-aa, aa, shapeD);
  float haloMask = exp(-max(shapeD, 0.0) * 14.0) * 0.46;

  float striation = 0.5 + 0.5 * sin(tArch * 34.0 + dx * 28.0);
  float edgeNorm = clamp(dx / max(halfThick, 0.01), -1.0, 1.0);
  float domeShade = sqrt(max(1.0 - edgeNorm * edgeNorm * 0.85, 0.0));
  float lightAmt = clamp(0.32 + 0.68 * max(-edgeNorm * 0.65 + 0.35, 0.0) * domeShade, 0.0, 1.0);

  vec3 coreDark = vec3(0.14, 0.012, 0.022);
  vec3 coreMid = vec3(0.48, 0.042, 0.068);
  vec3 vRgb = mix(coreDark, coreMid, lightAmt * (0.80 + 0.22 * striation));

  float rimBand = exp(-max(abs(shapeD + 0.010), 0.0) / 0.018);
  float wetSpec = pow(max(0.5 + 0.5 * (-edgeNorm * 0.8 + (1.0 - tArch) * 0.35), 0.00001), 10.0) * bodyMask;
  vRgb = vRgb + vec3(0.96, 0.36, 0.40) * rimBand * 0.44;
  vRgb = vRgb + vec3(1.00, 0.78, 0.76) * wetSpec * 0.58;

  float sealAmt = clamp(1.0 - openAmt * 1.45, 0.0, 1.0);
  float seamPulse = 0.72 + 0.28 * sin(simTime * 5.2);
  vec2 seamPt = vec2(vPosX - 0.145, 0.0);
  float seamGlow = exp(-dot(wp - seamPt, wp - seamPt) * 32.0) * sealAmt * seamPulse;

  vec3 aoCol = vec3(0.05, 0.002, 0.006);
  vec3 seamCol = vec3(1.00, 0.22, 0.30);
  vec3 finalRgb = mix(aoCol, vRgb, bodyMask);
  finalRgb = finalRgb + seamCol * seamGlow * 0.85;
  float finalA = clamp(max(max(bodyMask * 0.96, haloMask), seamGlow * 0.65), 0.0, 1.0);
  return vec4(finalRgb, finalA);
}

void main() {
  float halfX = uGame[0].x;
  float halfY = uGame[0].y;
  float panX = uGame[0].z;
  float panY = uGame[0].w;

  float simTime = uGame[1].x;
  float phase = uGame[1].y;
  float syringeT = uGame[1].z;
  float injectProg = uGame[1].w;

  float px = uGame[2].x;
  float py = uGame[2].y;

  float facing = uGame[3].x;
  float invulnT = uGame[3].z;
  float thrustFx = uGame[3].w;

  float laserT = uGame[4].x;
  float laserX0 = uGame[4].y;
  float laserY0 = uGame[4].z;
  float laserX1 = uGame[4].w;

  float laserY1 = uGame[5].x;
  float laserHit = uGame[5].y;
  float valve0X = uGame[5].z;
  float valve0Open = uGame[5].w;

  float valve1X = uGame[6].x;
  float valve1Open = uGame[6].y;
  float heartX = uGame[6].z;
  float heartBeat = uGame[6].w;

  float viewH = max(uGame[7].y, 1.0);
  float domHalfY = uGame[7].z;

  vec2 wp = vec2(panX + vNdcPt.x * halfX, panY + vNdcPt.y * halfY);
  float aa = max(halfY * 2.0 / viewH, 0.0012);

  vec3 accRgb = vec3(0.0);
  float accA = 0.0;

  if (abs(valve0X - panX) < halfX + 0.45) {
    vec4 vCol = gmValveEval(wp, valve0X, valve0Open, domHalfY, aa, simTime);
    if (vCol.a > 0.002) {
      float nextA = vCol.a + accA * (1.0 - vCol.a);
      accRgb = (vCol.rgb * vCol.a + accRgb * accA * (1.0 - vCol.a)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }
  if (abs(valve1X - panX) < halfX + 0.45) {
    vec4 vCol = gmValveEval(wp, valve1X, valve1Open, domHalfY, aa, simTime);
    if (vCol.a > 0.002) {
      float nextA = vCol.a + accA * (1.0 - vCol.a);
      accRgb = (vCol.rgb * vCol.a + accRgb * accA * (1.0 - vCol.a)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }

  if (heartX - panX < halfX + 0.95) {
    float hd = gmHeartSdf(wp, heartX, heartBeat);
    float hBody = 1.0 - smoothstep(-aa * 1.4, aa * 1.4, hd);
    float hHalo = exp(-max(hd, 0.0) * 6.5) * (0.48 + 0.28 * heartBeat);

    float eps = 0.008;
    float gx = gmHeartSdf(wp + vec2(eps, 0.0), heartX, heartBeat) - hd;
    float gy = gmHeartSdf(wp + vec2(0.0, eps), heartX, heartBeat) - hd;
    vec2 n2 = normalize(vec2(gx, gy) + vec2(0.0001, 0.0));
    vec3 n3 = normalize(vec3(n2.x * 0.72, n2.y * 0.72, sqrt(max(1.0 - min(dot(n2, n2) * 0.52, 0.99), 0.0))));

    vec3 lightDir = normalize(vec3(-0.58, 0.48, 0.66));
    float diff = max(dot(n3, lightDir), 0.0);
    float spec = pow(max(dot(reflect(-lightDir, n3), vec3(0.0, 0.0, 1.0)), 0.00001), 18.0);
    float fres = pow(max(1.0 - n3.z, 0.00001), 2.5);

    float muscleWave = 0.5 + 0.5 * sin((wp.x - heartX) * 26.0 + sin(wp.y * 16.0) * 1.8 - simTime * 2.2);
    float veinLine = pow(max(0.5 + 0.5 * sin(wp.y * 22.0 + (wp.x - heartX) * 12.0), 0.00001), 8.0);

    vec3 hDark = vec3(0.16, 0.008, 0.018);
    vec3 hMid = vec3(0.62, 0.045, 0.068);
    vec3 hBright = vec3(0.98, 0.16, 0.22);

    vec3 hRgb = mix(hDark, hMid, (0.24 + 0.76 * diff) * (0.78 + 0.26 * muscleWave));
    hRgb = mix(hRgb, vec3(0.24, 0.012, 0.032), veinLine * 0.52);
    hRgb = hRgb + hBright * (fres * 0.55 + heartBeat * 0.26);
    hRgb = hRgb + vec3(1.00, 0.76, 0.74) * spec * 0.72;

    vec2 portalPt = vec2(heartX - 0.24, 0.0);
    float pDist = length((wp - portalPt) * vec2(1.45, 0.92));
    float portalCore = exp(-(pDist * pDist) / (0.095 * 0.095));
    float portalRing = exp(-pow(max(abs(pDist - (0.14 + 0.045 * heartBeat)), 0.00001), 1.8) / 0.0018);
    float portalHalo = exp(-pDist * 4.8) * (0.65 + 0.35 * heartBeat);
    vec3 portalCol = mix(vec3(1.00, 0.28, 0.24), vec3(1.00, 0.94, 0.80), portalCore);

    vec3 haloCol = vec3(0.62, 0.04, 0.09);
    vec3 heartOut = mix(haloCol, hRgb, hBody);
    heartOut = heartOut + portalCol * (portalCore * 1.15 + portalRing * 0.92 + portalHalo * 0.52);
    float heartA = clamp(max(max(hBody * 0.98, hHalo), max(portalHalo * 0.82, portalCore * 0.98)), 0.0, 1.0);
    if (heartA > 0.002) {
      float nextA = heartA + accA * (1.0 - heartA);
      accRgb = (heartOut * heartA + accRgb * accA * (1.0 - heartA)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }

  if (syringeT > 0.01) {
    float slideAmt = clamp(syringeT, 0.0, 1.0);
    vec2 tipPt = vec2(panX - halfX * 0.34, 0.26 + (1.0 - slideAmt) * (halfY + 0.58));
    float sAng = 0.54;
    float cA = cos(sAng);
    float sA = sin(sAng);
    vec2 relP = wp - tipPt;
    float sx = relP.x * cA + relP.y * sA;
    float sy = -relP.x * sA + relP.y * cA;

    float shaftHalf = 0.028;
    float bevelCut = sy + sx * 1.45;
    float shaftD = max(gmBoxDist(vec2(sx, sy - 0.22), vec2(shaftHalf, 0.22)), -bevelCut);
    float shaftMask = 1.0 - smoothstep(-aa, aa, shaftD);

    float hubW = mix(0.068, 0.125, clamp((sy - 0.42) / 0.16, 0.0, 1.0));
    float hubD = gmBoxDist(vec2(sx, sy - 0.50), vec2(hubW, 0.085));
    float hubMask = 1.0 - smoothstep(-aa, aa, hubD);

    float barW = 0.148;
    float barD = gmBoxDist(vec2(sx, sy - 1.21), vec2(barW, 0.65));
    float barMask = 1.0 - smoothstep(-aa, aa, barD);

    float nxShaft = clamp(sx / shaftHalf, -1.0, 1.0);
    float steelLite = 0.36 + 0.64 * pow(max(1.0 - abs(nxShaft + 0.28), 0.00001), 1.4);
    vec3 steelCol = vec3(0.68, 0.76, 0.84) * steelLite + vec3(0.96, 0.99, 1.0) * pow(max(1.0 - abs(nxShaft + 0.32), 0.00001), 8.0) * 0.65;

    float nxHub = clamp(sx / max(hubW, 0.02), -1.0, 1.0);
    float hubLite = 0.28 + 0.72 * sqrt(max(1.0 - nxHub * nxHub * 0.82, 0.0));
    vec3 hubCol = vec3(0.42, 0.52, 0.60) * hubLite + vec3(0.36, 0.88, 0.98) * smoothstep(0.02, 0.0, abs(sy - 0.44)) * 0.45;

    float fillFrac = clamp(1.0 - injectProg, 0.0, 1.0);
    float fluidTop = 0.59 + 1.02 * fillFrac;
    float inBarrel = 1.0 - smoothstep(-aa, aa, abs(sx) - (barW - 0.018));
    float inFluid = inBarrel * (1.0 - smoothstep(-aa, aa, sy - fluidTop)) * smoothstep(0.56 - aa, 0.56 + aa, sy);
    float meniscus = inBarrel * exp(-pow(max(abs(sy - fluidTop), 0.00001), 2.0) / (0.016 * 0.016));
    float inPlunger = inBarrel * (1.0 - smoothstep(-aa, aa, abs(sy - (fluidTop + 0.055)) - 0.048));

    float nxBar = clamp(sx / barW, -1.0, 1.0);
    float glassEdge = pow(max(abs(nxBar), 0.00001), 3.6);
    float glassSpec = exp(-pow(max(nxBar + 0.52, 0.00001), 2.0) / (0.14 * 0.14));
    float tickMark = step(0.84, fract(sy * 12.0)) * step(0.055, sx) * step(sx, barW - 0.022) * barMask;

    vec3 barRgb = vec3(0.58, 0.76, 0.86) * (0.18 + 0.65 * glassEdge) + vec3(0.94, 0.98, 1.0) * glassSpec * 0.65;
    barRgb = mix(barRgb, vec3(0.24, 0.88, 0.98), inFluid * 0.62);
    barRgb = barRgb + vec3(0.82, 0.98, 1.0) * meniscus * 0.85;
    barRgb = mix(barRgb, vec3(0.12, 0.15, 0.20), inPlunger * 0.92);
    barRgb = mix(barRgb, vec3(0.92, 0.96, 1.0), tickMark * 0.55);
    float barAlpha = clamp(barMask * (0.28 + 0.52 * glassEdge + 0.42 * inFluid + 0.68 * inPlunger + 0.45 * glassSpec + 0.40 * tickMark), 0.0, 0.96);

    vec3 syRgb = vec3(0.0);
    float syA = 0.0;
    if (barAlpha > 0.002) {
      syRgb = barRgb;
      syA = barAlpha;
    }
    if (hubMask > 0.002) {
      float nA = hubMask * 0.98 + syA * (1.0 - hubMask * 0.98);
      syRgb = (hubCol * hubMask * 0.98 + syRgb * syA * (1.0 - hubMask * 0.98)) / max(nA, 0.0001);
      syA = nA;
    }
    if (shaftMask > 0.002) {
      float nA = shaftMask * 0.98 + syA * (1.0 - shaftMask * 0.98);
      syRgb = (steelCol * shaftMask * 0.98 + syRgb * syA * (1.0 - shaftMask * 0.98)) / max(nA, 0.0001);
      syA = nA;
    }

    if (injectProg > 0.01 && injectProg < 0.99) {
      float jetLen = max(-sy, 0.0);
      float inCone = smoothstep(0.0, 0.04, jetLen) * (1.0 - smoothstep(0.32, 0.72, jetLen));
      float coneW = 0.018 + jetLen * 0.24;
      float coreJet = exp(-pow(max(abs(sx) / max(coneW, 0.01), 0.00001), 2.0)) * inCone;
      float bubSum = 0.0;
      for (int bi = 0; bi < 6; bi = bi + 1) {
        float fb = float(bi);
        float speed = 1.9 + gmHash(fb) * 1.4;
        float phaseB = fract(simTime * speed + gmHash(fb + 7.3));
        float by = -phaseB * 0.62;
        float bx = (gmHash(fb + 19.1) - 0.5) * (0.04 + phaseB * 0.22);
        float br = 0.011 + 0.014 * gmHash(fb + 31.7);
        float bd = length(vec2(sx - bx, sy - by));
        bubSum = bubSum + (1.0 - smoothstep(br * 0.45, br * 1.2, bd)) * (1.0 - phaseB);
      }
      float sprayA = clamp(coreJet * 0.55 + bubSum * 0.78, 0.0, 0.92);
      vec3 sprayCol = mix(vec3(0.24, 0.88, 1.0), vec3(0.92, 0.99, 1.0), clamp(bubSum, 0.0, 1.0));
      float nA = sprayA + syA * (1.0 - sprayA);
      syRgb = (sprayCol * sprayA + syRgb * syA * (1.0 - sprayA)) / max(nA, 0.0001);
      syA = nA;
    }

    if (syA > 0.002) {
      float nextA = syA + accA * (1.0 - syA);
      accRgb = (syRgb * syA + accRgb * accA * (1.0 - syA)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }

  if (phase > 1.5 && phase < 3.5) {
    vec2 rel = (wp - vec2(px, py)) * 2.15;
    float cosF = cos(facing);
    float sinF = sin(facing);
    float lx = rel.x * cosF + rel.y * sinF;
    float ly = -rel.x * sinF + rel.y * cosF;

    float flicker = 0.84 + 0.16 * sin(simTime * 52.0);
    float tStrength = clamp(0.32 + thrustFx * 1.35, 0.25, 2.0) * flicker;
    float plumeLen = 0.115 * tStrength;
    float pxTail = -0.088 - lx;
    if (pxTail > -0.01 && pxTail < plumeLen * 1.35) {
      float pFrac = clamp(pxTail / max(plumeLen, 0.02), 0.0, 1.0);
      float pW = 0.028 * (1.0 - pFrac * 0.72) + 0.006;
      float pCore = exp(-(ly * ly) / max(pW * pW * 0.42, 0.0001)) * (1.0 - smoothstep(0.0, plumeLen, pxTail));
      float pGlow = exp(-(ly * ly) / max(pW * pW * 2.2, 0.0002)) * (1.0 - smoothstep(0.0, plumeLen * 1.25, pxTail)) * 0.62;
      float pA = clamp(pCore * 0.94 + pGlow * 0.58, 0.0, 1.0);
      vec3 pCol = mix(vec3(0.12, 0.62, 1.00), vec3(0.88, 0.99, 1.00), pCore);
      float nextA = pA + accA * (1.0 - pA);
      accRgb = (pCol * pA + accRgb * accA * (1.0 - pA)) / max(nextA, 0.0001);
      accA = nextA;
    }

    float taper = 1.0 - 0.28 * clamp((-lx + 0.02) / 0.12, 0.0, 1.0);
    vec2 hullScale = vec2(1.0, 1.95 / max(taper, 0.55));
    float hullD = length(vec2(lx - 0.004, ly) * hullScale) - 0.092;
    float hullMask = 1.0 - smoothstep(-aa, aa, hullD);

    float finX = lx + 0.056;
    float finY = abs(ly) - 0.044;
    float finD = gmBoxDist(vec2(finX + finY * 0.55, finY - 0.014), vec2(0.026, 0.018));
    float finMask = 1.0 - smoothstep(-aa, aa, finD);
    float craftMask = max(hullMask, finMask);

    float visorD = length(vec2(lx - 0.042, ly) * vec2(1.42, 2.05)) - 0.048;
    float visorMask = (1.0 - smoothstep(-aa, aa, visorD)) * hullMask;

    float normY = clamp(ly / 0.046, -1.0, 1.0);
    float domeZ = sqrt(max(1.0 - min(normY * normY * 0.85, 0.98), 0.0));
    vec3 metalBase = mix(vec3(0.42, 0.50, 0.58), vec3(0.92, 0.97, 1.00), clamp(0.32 + 0.68 * max(normY * 0.55 + 0.45, 0.0) * domeZ, 0.0, 1.0));
    float rimLight = exp(-max(abs(hullD + 0.006), 0.0) / 0.010) * hullMask;
    vec3 craftRgb = metalBase + vec3(0.24, 0.88, 1.0) * rimLight * 0.42;
    craftRgb = mix(craftRgb, vec3(0.10, 0.16, 0.24), finMask * (1.0 - hullMask));
    vec3 visorCol = mix(vec3(0.08, 0.58, 0.92), vec3(0.76, 0.98, 1.00), clamp(0.45 + 0.55 * (normY + 0.3), 0.0, 1.0));
    craftRgb = mix(craftRgb, visorCol, visorMask * 0.92);

    float rDist = length(rel);
    float shieldRad = 0.132 + 0.006 * sin(simTime * 6.0);
    float shieldBand = exp(-pow(max(abs(rDist - shieldRad), 0.00001), 2.0) / (0.0085 * 0.0085));
    float slowFlash = clamp(invulnT * 2.4, 0.0, 1.0) * (0.60 + 0.40 * sin(simTime * 22.0));
    vec3 baseShield = vec3(0.20, 0.88, 1.00);
    vec3 shieldCol = mix(baseShield, vec3(1.00, 0.52, 0.20), slowFlash);
    float shieldA = shieldBand * (0.46 + 0.34 * slowFlash);

    if (craftMask > 0.002) {
      float cA = clamp(craftMask * 0.99, 0.0, 1.0);
      float nextA = cA + accA * (1.0 - cA);
      accRgb = (craftRgb * cA + accRgb * accA * (1.0 - cA)) / max(nextA, 0.0001);
      accA = nextA;
    }
    if (shieldA > 0.002) {
      float nextA = shieldA + accA * (1.0 - shieldA);
      accRgb = (shieldCol * shieldA + accRgb * accA * (1.0 - shieldA)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }

  if (laserT > 0.005) {
    vec2 p0 = vec2(laserX0, laserY0);
    vec2 p1 = vec2(laserX1, laserY1);
    vec2 seg = p1 - p0;
    float segLenSq = max(dot(seg, seg), 0.000001);
    float segFrac = clamp(dot(wp - p0, seg) / segLenSq, 0.0, 1.0);
    float dSeg = length(wp - (p0 + seg * segFrac));
    float env = clamp(laserT * 5.8, 0.0, 1.0);

    float coreBeam = exp(-(dSeg * dSeg) / (0.0085 * 0.0085)) * env;
    float midBeam = exp(-(dSeg * dSeg) / (0.022 * 0.022)) * env;
    float glowBeam = exp(-(dSeg * dSeg) / (0.062 * 0.062)) * env;

    vec3 lRgb = vec3(0.14, 0.78, 1.00) * glowBeam * 0.68 + vec3(0.36, 0.95, 1.00) * midBeam * 0.85 + vec3(1.00, 1.00, 1.00) * coreBeam * 1.15;
    float lA = clamp(coreBeam + midBeam * 0.72 + glowBeam * 0.38, 0.0, 1.0);

    if (laserHit > 0.5) {
      float dHit = length(wp - p1);
      float ringR = 0.036 + (1.0 - env) * 0.16;
      float hitRing = exp(-pow(max(abs(dHit - ringR), 0.00001), 2.0) / (0.015 * 0.015)) * env;
      float hitCore = exp(-(dHit * dHit) / (0.048 * 0.048)) * env;
      lRgb = lRgb + vec3(0.72, 0.98, 1.00) * hitRing * 1.05 + vec3(1.00, 0.96, 0.82) * hitCore * 0.95;
      lA = clamp(max(lA, max(hitRing * 0.95, hitCore * 0.90)), 0.0, 1.0);
    }

    if (lA > 0.002) {
      float nextA = lA + accA * (1.0 - lA);
      accRgb = (clamp(lRgb, vec3(0.0), vec3(1.0)) * lA + accRgb * accA * (1.0 - lA)) / max(nextA, 0.0001);
      accA = nextA;
    }
  }

  fragColor = vec4(clamp(accRgb, vec3(0.0), vec3(1.0)), clamp(accA, 0.0, 1.0));
}
`;


function compileShader(gl, type, source, label) {
  const sh = gl.createShader(type);
  if (!sh) throw new Error(`Failed to create WebGL2 shader (${label}).`);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'unknown compile error';
    gl.deleteShader(sh);
    throw new Error(`WebGL2 shader compile failed (${label}): ${log}`);
  }
  return sh;
}

function createProgram(gl, vertSrc, fragSrc, label) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc, `${label}:vs`);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc, `${label}:fs`);
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(`Failed to create WebGL2 program (${label}).`);
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'unknown link error';
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 program link failed (${label}): ${log}`);
  }
  return prog;
}


export class ArteryWebGLRenderer {
  constructor(canvas) {
    this.backend = 'webgl2';
    this.canvas = canvas;
    this.gl = null;
    this.usePost = true;

    this.bgProg = null;
    this.cellProg = null;
    this.gameProg = null;
    this.postProg = null;

    this.uBgLoc = null;
    this.uCellLoc = null;
    this.uGameLoc = null;
    this.uPostLoc = null;
    this.uSceneTexLoc = null;

    this.emptyVao = null;
    this.cellVao = null;

    this.instanceBuf = null;
    this.instanceCapBytes = 0;

    this.sceneFbo = null;
    this.sceneTex = null;

    this.bgUniformData = new Float32Array(16);
    this.cellUniformData = new Float32Array(12);
    this.gameUniformData = new Float32Array(32);
    this.postUniformData = new Float32Array(8);

    this.pixelW = 1;
    this.pixelH = 1;
    this.cssW = 1;
    this.cssH = 1;
    this.dpr = 1;
    this.domainScale = computeDomainScale(DEFAULT_CELL_COUNT);
    this.zoom = defaultZoomForScale(this.domainScale);
    this.panX = 0;
    this.panY = 0;
    this.disposed = false;
    this._onContextLost = (e) => {
      e.preventDefault();
    };
  }

  async init() {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('WebGL2 is not supported in this browser.');
    }
    this.gl = gl;
    this.canvas.addEventListener('webglcontextlost', this._onContextLost, false);

    this.bgProg = createProgram(gl, ARTERY_BG_VERT_GLSL, ARTERY_BG_FRAG_GLSL, 'artery-bg');
    this.cellProg = createProgram(gl, ARTERY_CELL_VERT_GLSL, ARTERY_CELL_FRAG_GLSL, 'artery-cell');
    this.gameProg = createProgram(gl, ARTERY_GAME_VERT_GLSL, ARTERY_GAME_FRAG_GLSL, 'artery-game');
    this.postProg = createProgram(gl, ARTERY_POST_VERT_GLSL, ARTERY_POST_FRAG_GLSL, 'artery-post');

    this.uBgLoc = gl.getUniformLocation(this.bgProg, 'uBg');
    this.uCellLoc = gl.getUniformLocation(this.cellProg, 'uCell');
    this.uGameLoc = gl.getUniformLocation(this.gameProg, 'uGame');
    this.uPostLoc = gl.getUniformLocation(this.postProg, 'uPost');
    this.uSceneTexLoc = gl.getUniformLocation(this.postProg, 'uSceneTex');

    this.emptyVao = gl.createVertexArray();
    this.cellVao = gl.createVertexArray();

    gl.bindVertexArray(this.cellVao);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribDivisor(0, 1);
    gl.vertexAttribDivisor(1, 1);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);

    this._ensureInstanceCapacity(DEFAULT_CELL_COUNT * CELL_BYTE_STRIDE);
    this.resize();
  }

  _ensureInstanceCapacity(byteLen) {
    const gl = this.gl;
    if (!gl) return;
    const needed = Math.max(byteLen, 64);
    if (this.instanceBuf && needed <= this.instanceCapBytes) return;
    const maxCap = MAX_TOTAL_CELLS * CELL_BYTE_STRIDE;
    const baseCap = DEFAULT_CELL_COUNT * CELL_BYTE_STRIDE;
    const nextCap = Math.min(maxCap, Math.max(needed, this.instanceCapBytes ? this.instanceCapBytes * 2 : baseCap));
    if (this.instanceBuf) {
      gl.deleteBuffer(this.instanceBuf);
    }
    this.instanceBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, nextCap, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.instanceCapBytes = nextCap;
  }

  _rebuildTargets() {
    const gl = this.gl;
    if (!gl) return;
    if (this.sceneFbo) {
      gl.deleteFramebuffer(this.sceneFbo);
      this.sceneFbo = null;
    }
    if (this.sceneTex) {
      gl.deleteTexture(this.sceneTex);
      this.sceneTex = null;
    }
    if (this.pixelW <= 0 || this.pixelH <= 0) return;

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.pixelW, this.pixelH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    if (status === gl.FRAMEBUFFER_COMPLETE) {
      this.sceneTex = tex;
      this.sceneFbo = fbo;
      this.usePost = true;
    } else {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      this.usePost = false;
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(rect.width || window.innerWidth || 1));
    const cssH = Math.max(1, Math.round(rect.height || window.innerHeight || 1));
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const pixelW = Math.max(1, Math.round(cssW * dpr));
    const pixelH = Math.max(1, Math.round(cssH * dpr));

    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;

    if (pixelW !== this.pixelW || pixelH !== this.pixelH || this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.pixelW = pixelW;
      this.pixelH = pixelH;
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
      this._rebuildTargets();
    }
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

  render(state) {
    const gl = this.gl;
    if (this.disposed || !gl || gl.isContextLost() || !this.bgProg || !this.cellProg) {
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

    const veinHalfY = DOMAIN_HALF_Y * domScale;
    const flowAngleRad = Number.isFinite(state.flowAngleRad) ? Number(state.flowAngleRad) : 0;
    const vt = computeViewTransform(this.cssW, this.cssH, this.zoom, this.panX, this.panY, domScale);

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

    const postU = this.postUniformData;
    postU[0] = this.pixelW;
    postU[1] = this.pixelH;
    postU[2] = state.simTime || 0;
    postU[3] = state.systoleWave || 0;
    postU[4] = this.zoom;
    postU[5] = 16.0 * Math.max(1.0, this.dpr * 0.85);
    postU[6] = 0.56;
    postU[7] = 0.86;

    const gs = state.gameState;
    const drawGame = Boolean(gs && (gs[0] || 0) >= 0.5 && this.gameProg);
    if (drawGame) {
      const gU = this.gameUniformData;
      gU[0] = vt.halfX;
      gU[1] = vt.halfY;
      gU[2] = this.panX;
      gU[3] = this.panY;
      gU[4] = state.simTime || 0;
      gU[5] = gs[0] || 0;
      gU[6] = gs[1] || 0;
      gU[7] = gs[2] || 0;
      gU[8] = gs[3] || 0;
      gU[9] = gs[4] || 0;
      gU[10] = gs[5] || 0;
      gU[11] = gs[6] || 0;
      gU[12] = gs[7] || 0;
      gU[13] = gs[8] || 0;
      gU[14] = gs[9] || 0;
      gU[15] = gs[10] || 0;
      gU[16] = gs[18] || 0;
      gU[17] = gs[19] || 0;
      gU[18] = gs[20] || 0;
      gU[19] = gs[21] || 0;
      gU[20] = gs[22] || 0;
      gU[21] = gs[23] || 0;
      gU[22] = gs[24] ?? 99;
      gU[23] = gs[25] || 0;
      gU[24] = gs[26] ?? 99;
      gU[25] = gs[27] || 0;
      gU[26] = gs[28] ?? 99;
      gU[27] = gs[29] || 0;
      gU[28] = this.pixelW;
      gU[29] = this.pixelH;
      gU[30] = veinHalfY;
      gU[31] = gs[30] || 0;
    }

    const cellCount = Math.min(MAX_TOTAL_CELLS, Math.max(0, state.cellCount | 0));
    const byteLen = cellCount * CELL_BYTE_STRIDE;
    if (cellCount > 0 && state.cellBytes && state.cellBytes.byteLength >= byteLen) {
      this._ensureInstanceCapacity(byteLen);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, state.cellBytes.subarray(0, byteLen));
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }

    // Pass 1 + Pass 2 -> offscreen RGBA8 sceneFbo (or direct default framebuffer if FBO unsupported)
    const targetFbo = this.usePost && this.sceneFbo ? this.sceneFbo : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, this.pixelW, this.pixelH);
    gl.clearColor(0.012, 0.0, 0.004, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.disable(gl.BLEND);
    gl.useProgram(this.bgProg);
    gl.uniform4fv(this.uBgLoc, bgU);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.cellProg);
    gl.uniform4fv(this.uCellLoc, cellU);
    gl.bindVertexArray(this.cellVao);

    if (cellCount > 0 && this.instanceBuf) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, CELL_BYTE_STRIDE, 0);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, CELL_BYTE_STRIDE, 16);
      gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, CELL_BYTE_STRIDE, 28);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, cellCount);
    }

    if (drawGame) {
      gl.useProgram(this.gameProg);
      gl.uniform4fv(this.uGameLoc, this.gameUniformData);
      gl.bindVertexArray(this.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Pass 3 -> optical edge blur, vignette, hero contrast fade -> default framebuffer
    if (targetFbo && this.postProg && this.sceneTex) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.pixelW, this.pixelH);
      gl.disable(gl.BLEND);
      gl.useProgram(this.postProg);
      gl.uniform4fv(this.uPostLoc, postU);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
      gl.uniform1i(this.uSceneTexLoc, 0);
      gl.bindVertexArray(this.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  dispose() {
    this.disposed = true;
    const gl = this.gl;
    if (this.canvas) {
      this.canvas.removeEventListener('webglcontextlost', this._onContextLost, false);
    }
    if (!gl) return;
    if (this.sceneFbo) { gl.deleteFramebuffer(this.sceneFbo); this.sceneFbo = null; }
    if (this.sceneTex) { gl.deleteTexture(this.sceneTex); this.sceneTex = null; }
    if (this.instanceBuf) { gl.deleteBuffer(this.instanceBuf); this.instanceBuf = null; }
    if (this.emptyVao) { gl.deleteVertexArray(this.emptyVao); this.emptyVao = null; }
    if (this.cellVao) { gl.deleteVertexArray(this.cellVao); this.cellVao = null; }
    if (this.bgProg) { gl.deleteProgram(this.bgProg); this.bgProg = null; }
    if (this.cellProg) { gl.deleteProgram(this.cellProg); this.cellProg = null; }
    if (this.gameProg) { gl.deleteProgram(this.gameProg); this.gameProg = null; }
    if (this.postProg) { gl.deleteProgram(this.postProg); this.postProg = null; }
    this.gl = null;
  }
}
