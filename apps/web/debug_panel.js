// Bloodstream ("Them") — Live ECS Debug Panel & World-Space Overlays
// Matches examples/bloodstream/sim.blood ABI_VERSION = 2 float strides byte-for-byte.

import { EcsWorldExplorer } from './ecs_explorer.js';

export const WORLD_W = 1280;
export const WORLD_H = 800;

export const STRIDE_LOBE = 18;
export const STRIDE_VESSEL = 12;
export const STRIDE_ORGAN = 12;
export const STRIDE_CELL = 8;
export const STRIDE_LINK = 6;
export const TELEMETRY_FLOATS = 30;

const GRID_CELL = 64;
const GRID_COLS = Math.ceil(WORLD_W / GRID_CELL); // 20
const GRID_ROWS = Math.ceil(WORLD_H / GRID_CELL); // 13
const AOI_RADIUS = 120;
const MAX_VISIBLE_LABELS = 56;
const UPDATE_INTERVAL_MS = 83; // ~12 Hz panel refresh
const SCRIPT_POLL_INTERVAL_MS = 250; // ~4 Hz PlasmaScript status poll when open
const SPARKLINE_SAMPLES = 90;

const ORG_HEART = 1;
const ORG_LUNG = 2;
const ORG_EYE = 4;
const ORG_MOUTH = 5;
const ORG_WOUND = 11;

const CELL_ERY = 7;
const CELL_THR = 8;
const CELL_LEU = 9;
const CELL_BAC = 10;
const CELL_DROP = 12;
const CELL_GAS = 13;

const DEATH_CAUSES = [
  'ALIVE',
  'EXSANGUINATION',
  'HYPOXIA',
  'SEPSIS',
  'HYPOTHERMIA',
];

export const DEFAULT_DEBUG_LAYERS = {
  grid: true,
  vessels: true,
  hierarchy: true,
  aoi: true,
  labels: false,
};

const LAYER_META = [
  { key: 'grid', label: 'Grid2D' },
  { key: 'vessels', label: 'Vessels' },
  { key: 'hierarchy', label: 'ChildOf' },
  { key: 'aoi', label: 'AOI' },
  { key: 'labels', label: 'Labels' },
];

const BREAKDOWN_META = [
  { key: 'lobes', label: 'Lobes', color: '#f6e7e3' },
  { key: 'vessels', label: 'Vessels', color: '#ff5263' },
  { key: 'organs', label: 'Organs', color: '#f5c852' },
  { key: 'rbc', label: 'RBC', color: '#ff3547' },
  { key: 'plt', label: 'PLT', color: '#ffd166' },
  { key: 'wbc', label: 'WBC', color: '#c8f0ff' },
  { key: 'bac', label: 'Bacteria', color: '#88ff3c' },
  { key: 'wounds', label: 'Wounds', color: '#ff9d3b' },
  { key: 'particles', label: 'Drops/Puffs', color: '#59e3f5' },
  { key: 'links', label: 'Links', color: '#d47cff' },
];

const SYSTEM_META = [
  { key: 'phys', name: 'Physiology', color: '#ff5263' },
  { key: 'soa', name: 'Planar Floats SoA', color: '#f5c852' },
  { key: 'grid', name: 'Grid2D + AOI', color: '#59e3f5' },
  { key: 'rel', name: 'Relations & Immune', color: '#88ff3c' },
  { key: 'sparse', name: 'Sparse & Hooks', color: '#ff9d3b' },
  { key: 'ring', name: 'RollbackRing', color: '#38f29c' },
];

const MONO_FONT = '"OpenMono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
const TWO_PI = Math.PI * 2;

// Reusable scratch buffer for 64x64 occupancy counting (zero steady-state alloc)
const _gridCounts = new Uint16Array(GRID_COLS * GRID_ROWS);
const _gridCountsPanel = new Uint16Array(GRID_COLS * GRID_ROWS);

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function deathLabel(code) {
  const i = Math.round(Number(code) || 0);
  return DEATH_CAUSES[i] || 'UNKNOWN';
}

function fmt(v, digits = 1) {
  return Number.isFinite(v) ? v.toFixed(digits) : '0.0';
}

function fmtPct(v) {
  return `${Math.round(clamp(v, 0, 1) * 100)}%`;
}

function fmtHex8(v) {
  const n = (Math.round(Number(v) || 0) >>> 0);
  return `0x${n.toString(16).padStart(8, '0')}`;
}

function distToSegmentSq(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    const ex = px - x0;
    const ey = py - y0;
    return { d2: ex * ex + ey * ey, t: 0, cx: x0, cy: y0 };
  }
  const t = clamp(((px - x0) * dx + (py - y0) * dy) / lenSq, 0, 1);
  const cx = x0 + dx * t;
  const cy = y0 + dy * t;
  const ex = px - cx;
  const ey = py - cy;
  return { d2: ex * ex + ey * ey, t, cx, cy };
}

function cellKindMeta(kind) {
  const k = Math.round(kind);
  switch (k) {
    case CELL_ERY: return { label: 'ERYTHROCYTE', short: 'ERY', color: '#ff4757' };
    case CELL_THR: return { label: 'THROMBOCYTE', short: 'PLT', color: '#ffd166' };
    case CELL_LEU: return { label: 'LEUKOCYTE', short: 'WBC', color: '#dff6ff' };
    case CELL_BAC: return { label: 'BACTERIA', short: 'BAC', color: '#88ff3c' };
    case CELL_DROP: return { label: 'DROPLET', short: 'DRP', color: '#ff6b81' };
    case CELL_GAS: return { label: 'GAS_PUFF', short: 'GAS', color: '#59e3f5' };
    default: return { label: `CELL_${k}`, short: `C${k}`, color: '#c8b6b4' };
  }
}

function organKindMeta(kind) {
  const k = Math.round(kind);
  switch (k) {
    case ORG_HEART: return { label: 'HEART', color: '#ff3547' };
    case ORG_LUNG: return { label: 'LUNG', color: '#59e3f5' };
    case ORG_EYE: return { label: 'EYE', color: '#f6e7e3' };
    case ORG_MOUTH: return { label: 'MOUTH', color: '#ff7c7c' };
    case ORG_WOUND: return { label: 'WOUND', color: '#ff9d3b' };
    default: return { label: `ORGAN_${k}`, color: '#d8b4ad' };
  }
}

function simCounts(sim) {
  if (!sim) {
    return { nLobes: 0, nVessels: 0, nOrgans: 0, nCells: 0, nLinks: 0 };
  }
  const lobes = sim.lobes;
  const vessels = sim.vessels;
  const organs = sim.organs;
  const cells = sim.cells;
  const links = sim.links;
  return {
    nLobes: Number.isFinite(sim.nLobes) ? sim.nLobes : (lobes ? Math.floor(lobes.length / STRIDE_LOBE) : 0),
    nVessels: Number.isFinite(sim.nVessels) ? sim.nVessels : (vessels ? Math.floor(vessels.length / STRIDE_VESSEL) : 0),
    nOrgans: Number.isFinite(sim.nOrgans) ? sim.nOrgans : (organs ? Math.floor(organs.length / STRIDE_ORGAN) : 0),
    nCells: Number.isFinite(sim.nCells) ? sim.nCells : (cells ? Math.floor(cells.length / STRIDE_CELL) : 0),
    nLinks: Number.isFinite(sim.nLinks) ? sim.nLinks : (links ? Math.floor(links.length / STRIDE_LINK) : 0),
  };
}

function accumulateGridOccupancy(sim, outGrid) {
  outGrid.fill(0);
  if (!sim) return 0;
  const { nLobes, nVessels, nOrgans, nCells } = simCounts(sim);
  const bump = (x, y) => {
    const gx = Math.floor(x / GRID_CELL);
    const gy = Math.floor(y / GRID_CELL);
    if (gx >= 0 && gx < GRID_COLS && gy >= 0 && gy < GRID_ROWS) {
      outGrid[gy * GRID_COLS + gx]++;
    }
  };

  const lobes = sim.lobes;
  for (let i = 0; i < nLobes; i++) {
    const o = i * STRIDE_LOBE;
    bump(lobes[o], lobes[o + 1]);
  }
  const vessels = sim.vessels;
  for (let i = 0; i < nVessels; i++) {
    const o = i * STRIDE_VESSEL;
    const x0 = vessels[o];
    const y0 = vessels[o + 1];
    const x1 = vessels[o + 2];
    const y1 = vessels[o + 3];
    bump(x0, y0);
    bump((x0 + x1) * 0.5, (y0 + y1) * 0.5);
    bump(x1, y1);
  }
  const organs = sim.organs;
  for (let i = 0; i < nOrgans; i++) {
    const o = i * STRIDE_ORGAN;
    bump(organs[o], organs[o + 1]);
  }
  const cells = sim.cells;
  for (let i = 0; i < nCells; i++) {
    const o = i * STRIDE_CELL;
    bump(cells[o], cells[o + 1]);
  }

  let occupied = 0;
  for (let i = 0; i < outGrid.length; i++) {
    if (outGrid[i] > 0) occupied++;
  }
  return occupied;
}

export function findNearestEntity(sim, wx, wy, maxDist = 36) {
  if (!sim || !Number.isFinite(wx) || !Number.isFinite(wy)) return null;
  const { nLobes, nVessels, nOrgans, nCells } = simCounts(sim);

  let bestScore = maxDist;
  let best = null;

  // 1. Cells (highest precision / smallest entities)
  const cells = sim.cells;
  if (cells) {
    for (let i = 0; i < nCells; i++) {
      const o = i * STRIDE_CELL;
      const x = cells[o];
      const y = cells[o + 1];
      const r = cells[o + 2];
      const dx = wx - x;
      const dy = wy - y;
      const d = Math.hypot(dx, dy);
      const eff = Math.max(0, d - Math.max(r, 4) * 0.5);
      if (d <= maxDist && eff < bestScore) {
        bestScore = eff;
        best = { type: 'cell', index: i, x, y, r };
      }
    }
  }

  // 2. Organs & Wounds
  const organs = sim.organs;
  if (organs) {
    for (let i = 0; i < nOrgans; i++) {
      const o = i * STRIDE_ORGAN;
      const x = organs[o];
      const y = organs[o + 1];
      const r = organs[o + 2];
      const dx = wx - x;
      const dy = wy - y;
      const d = Math.hypot(dx, dy);
      const eff = Math.max(0, d - Math.max(r, 6) * 0.55);
      if (d <= Math.max(maxDist, r + 10) && eff < bestScore) {
        bestScore = eff;
        best = { type: 'organ', index: i, x, y, r };
      }
    }
  }

  // 3. Vessels (point-to-segment distance)
  const vessels = sim.vessels;
  if (vessels) {
    for (let i = 0; i < nVessels; i++) {
      const o = i * STRIDE_VESSEL;
      const x0 = vessels[o];
      const y0 = vessels[o + 1];
      const x1 = vessels[o + 2];
      const y1 = vessels[o + 3];
      const rad = vessels[o + 4];
      const seg = distToSegmentSq(wx, wy, x0, y0, x1, y1);
      const d = Math.sqrt(seg.d2);
      const eff = Math.max(0, d - Math.max(rad, 4) * 0.5);
      // Slight tie-break preference for cells/organs right on top of a vessel
      const biased = eff + 2.5;
      if (d <= Math.max(maxDist * 0.85, rad + 10) && biased < bestScore) {
        bestScore = biased;
        best = {
          type: 'vessel',
          index: i,
          x: (x0 + x1) * 0.5,
          y: (y0 + y1) * 0.5,
          hitX: seg.cx,
          hitY: seg.cy,
          r: rad,
        };
      }
    }
  }

  // 4. Lobes (fallback when cursor is inside a cube rect and nothing smaller hit)
  const lobes = sim.lobes;
  if (!best && lobes) {
    for (let i = 0; i < nLobes; i++) {
      const o = i * STRIDE_LOBE;
      const cx = lobes[o];
      const cy = lobes[o + 1];
      const hw = lobes[o + 2];
      const hh = lobes[o + 3];
      if (Math.abs(wx - cx) <= hw && Math.abs(wy - cy) <= hh) {
        best = { type: 'lobe', index: i, x: cx, y: cy, r: Math.min(hw, hh) * 0.42 };
        break;
      }
    }
  }

  if (!best) return null;

  if (best.type === 'cell') {
    const o = best.index * STRIDE_CELL;
    const x = cells[o];
    const y = cells[o + 1];
    const rad = cells[o + 2];
    const ang = cells[o + 3];
    const kind = cells[o + 4];
    const o2 = cells[o + 5];
    const flags = Math.round(cells[o + 6]);
    const phase = cells[o + 7];
    const km = cellKindMeta(kind);
    const stateLabel = Math.round(kind) === CELL_THR
      ? (flags > 0 ? 'CLOTTING' : 'PATROL')
      : Math.round(kind) === CELL_LEU
        ? (flags > 0 ? 'ATTACKING' : 'PATROL')
        : (flags > 0 ? 'ACTIVE' : 'FLOWING');
    return {
      kindLabel: km.label,
      index: best.index,
      x,
      y,
      radius: Math.max(rad, 5),
      color: km.color,
      fields: [
        ['c_pos', `${fmt(x, 1)}, ${fmt(y, 1)}`],
        ['c_meta', `${km.short} · ${stateLabel} (0x${flags.toString(16)})`],
        ['c_phys.o2', fmtPct(o2)],
        ['c_phys.r', `${fmt(rad, 2)} px`],
        ['c_flow.ang', `${fmt(ang, 2)} rad`],
        ['c_flow.ph', fmt(phase, 2)],
        ['grid2d', `${Math.floor(x / GRID_CELL)}, ${Math.floor(y / GRID_CELL)}`],
      ],
    };
  }

  if (best.type === 'organ') {
    const o = best.index * STRIDE_ORGAN;
    const x = organs[o];
    const y = organs[o + 1];
    const rad = organs[o + 2];
    const kind = Math.round(organs[o + 3]);
    const lobeIdx = Math.round(organs[o + 4]);
    const phase = organs[o + 5];
    const val0 = organs[o + 6];
    const lookAngle = organs[o + 7];
    const val1 = organs[o + 8];
    const infl = organs[o + 9];
    const extra0 = organs[o + 10];
    const extra1 = organs[o + 11];
    const om = organKindMeta(kind);

    const fields = [
      ['c_pos', `${fmt(x, 1)}, ${fmt(y, 1)}`],
      ['r_child_of', `lobe #${lobeIdx}`],
      ['c_phys.r', `${fmt(rad, 1)} px`],
    ];
    let heartLabelOverride = null;
    let heartColorOverride = null;
    if (kind === ORG_WOUND) {
      const open = val0 < 0.85;
      fields.push(['c_wound.clot', `${fmtPct(val0)} (${open ? 'OPEN' : 'SEALED'})`]);
      fields.push(['c_wound.sev', fmtPct(val1)]);
      fields.push(['c_flow.cut', `${fmt(extra0, 2)} rad · ±${fmt(extra1, 1)}px`]);
      fields.push(['aoi_120px', open ? 'ACTIVE (Roaring)' : 'QUIET']);
    } else if (kind === ORG_HEART) {
      const sharedCount = clamp(Math.round(extra0 || 1), 1, 3);
      const actualBpm = Number.isFinite(extra1) ? extra1 : 0;
      const stopped = actualBpm <= 0.5;
      const endocarditis = !stopped && infl > 0.15;
      heartLabelOverride = sharedCount === 3
        ? 'HEART (×3 SHARED)'
        : sharedCount === 2
          ? 'HEART (×2 SHARED)'
          : 'HEART (SOLO)';
      if (endocarditis) heartLabelOverride += ' · ENDOCARDITIS';
      heartColorOverride = stopped
        ? '#8c727a'
        : endocarditis
          ? '#c8ef3e'
          : (sharedCount >= 2 ? '#ff2d78' : om.color);

      // List nearest lobes supplied by this heart hub
      let suppliedDesc = `#${lobeIdx}`;
      if (lobes && nLobes > 0) {
        const nearest = [];
        for (let li = 0; li < nLobes; li++) {
          const lo = li * STRIDE_LOBE;
          const dx = lobes[lo] - x;
          const dy = lobes[lo + 1] - y;
          nearest.push({ li, d2: dx * dx + dy * dy });
        }
        nearest.sort((a, b) => a.d2 - b.d2);
        suppliedDesc = nearest.slice(0, Math.min(sharedCount, nearest.length)).map((n) => `#${n.li}`).join(', ');
      }
      fields.push(['actual_bpm', stopped ? '0 BPM (STOPPED)' : `${fmt(actualBpm, 0)} BPM`]);
      fields.push(['shared_count', `${sharedCount}`]);
      fields.push(['r_pumps_for', `lobes [${suppliedDesc}]`]);
      fields.push(['phase', fmt(phase, 2)]);
      fields.push(['systole', fmt(val1, 2)]);
      fields.push(['c_infl', fmtPct(infl)]);
      if (endocarditis) {
        fields.push(['ENDOCARDITIS', `SEPTIC (${fmtPct(infl)})`]);
      }
    } else if (kind === ORG_LUNG) {
      fields.push(['c_phys.open', fmtPct(val0)]);
      fields.push(['c_pinched', val1 > 0.5 ? 'TRUE (BLOCKED)' : 'false']);
      fields.push(['c_phys.ph', fmt(phase, 2)]);
      fields.push(['c_infl', fmtPct(infl)]);
    } else if (kind === ORG_EYE) {
      fields.push(['c_phys.open', fmtPct(val0)]);
      fields.push(['c_eye.look', `${fmt(lookAngle, 2)} rad`]);
      fields.push(['c_infl', fmtPct(infl)]);
    } else {
      fields.push(['c_phys.v0', fmt(val0, 2)]);
      fields.push(['c_phys.v1', fmt(val1, 2)]);
      fields.push(['c_phys.ph', fmt(phase, 2)]);
      fields.push(['c_infl', fmtPct(infl)]);
    }

    return {
      kindLabel: heartLabelOverride || (kind === ORG_LUNG && val1 > 0.5 ? 'LUNG (PINCHED)' : om.label),
      index: best.index,
      x,
      y,
      radius: Math.max(rad, 8),
      color: heartColorOverride || (kind === ORG_LUNG && val1 > 0.5 ? '#ff9d3b' : om.color),
      fields,
    };
  }

  if (best.type === 'vessel') {
    const o = best.index * STRIDE_VESSEL;
    const x0 = vessels[o];
    const y0 = vessels[o + 1];
    const x1 = vessels[o + 2];
    const y1 = vessels[o + 3];
    const rad = vessels[o + 4];
    const o2 = vessels[o + 5];
    const pulse = vessels[o + 6];
    const infl = vessels[o + 7];
    const isBridge = vessels[o + 8] > 0.5;
    const woundSev = vessels[o + 9];
    const flowRate = vessels[o + 10];
    const sevRaw = vessels[o + 11];
    const isQuarantined = sevRaw >= 1.5;
    const severed = sevRaw >= 0.5 && sevRaw < 1.5;
    const len = Math.hypot(x1 - x0, y1 - y0);
    return {
      kindLabel: isQuarantined ? 'QUARANTINE CLOT' : severed ? 'VESSEL SEVERED' : isBridge ? 'VESSEL BRIDGE' : 'VESSEL',
      index: best.index,
      x: best.hitX ?? best.x,
      y: best.hitY ?? best.y,
      radius: Math.max(rad + 4, 8),
      color: isQuarantined ? '#f5c852' : severed ? '#ff3547' : isBridge ? '#59e3f5' : infl > 0.12 ? '#ff9d3b' : '#ff5263',
      fields: [
        ['r_flows_into', `(${fmt(x0, 0)},${fmt(y0, 0)}) → (${fmt(x1, 0)},${fmt(y1, 0)})`],
        ['length / r', `${fmt(len, 1)} px / ${fmt(rad, 1)} px`],
        ['c_phys.o2', fmtPct(o2)],
        ['c_flow.rate', `${fmt(flowRate, 2)}x`],
        ['c_phys.pulse', fmt(pulse, 2)],
        ['c_infl', fmtPct(infl)],
        [isQuarantined ? 'quarantine_prog' : 'c_wound_sev', fmtPct(woundSev)],
        ['c_severed', isQuarantined ? '2 (QUARANTINE)' : severed ? 'TRUE' : 'false'],
      ],
    };
  }

  // Lobe fallback
  const o = best.index * STRIDE_LOBE;
  const cx = lobes[o];
  const cy = lobes[o + 1];
  const hw = lobes[o + 2];
  const hh = lobes[o + 3];
  const o2 = lobes[o + 4];
  const vol = lobes[o + 5];
  const infl = lobes[o + 6];
  const heartPh = lobes[o + 7];
  const breathPh = lobes[o + 8];
  const blink = lobes[o + 9];
  const panic = lobes[o + 10];
  const flags = Math.round(lobes[o + 11]);
  const pressure = lobes[o + 12];
  const tempC = lobes[o + 13];
  const health = lobes[o + 14];
  const cause = deathLabel(lobes[o + 15]);
  const alive = Math.round(lobes[o + 15]) === 0;
  return {
    kindLabel: `LOBE #${best.index}`,
    index: best.index,
    x: cx,
    y: cy,
    radius: Math.min(hw, hh) * 0.32,
    color: alive ? '#59e3f5' : '#ff3547',
    fields: [
      ['c_pos', `${fmt(cx, 0)}, ${fmt(cy, 0)} (${fmt(hw * 2, 0)}×${fmt(hh * 2, 0)})`],
      ['c_vitals', `${cause} · HP ${fmtPct(health)}`],
      ['c_pressure', `${fmt(pressure, 0)} mmHg · Vol ${fmtPct(vol)}`],
      ['c_temp_c', `${fmt(tempC, 1)} °C · O₂ ${fmtPct(o2)}`],
      ['c_infl', `${fmtPct(infl)} · panic ${fmtPct(panic)}`],
      ['c_phase', `H ${fmt(heartPh, 2)} · B ${fmt(breathPh, 2)} · blk ${fmt(blink, 2)}`],
      ['c_meta.flags', `0x${flags.toString(16)}`],
    ],
  };
}

function drawTagPill(ctx, text, x, y, fg, bg, border, fontPx, padX, padY) {
  const tw = ctx.measureText(text).width;
  const w = tw + padX * 2;
  const h = fontPx + padY * 2;
  const rx = x - w * 0.5;
  const ry = y - h * 0.5;
  ctx.fillStyle = bg;
  ctx.fillRect(rx, ry, w, h);
  if (border) {
    ctx.strokeStyle = border;
    ctx.strokeRect(rx, ry, w, h);
  }
  ctx.fillStyle = fg;
  ctx.fillText(text, x, y + fontPx * 0.04);
}

export function drawEcsDebugOverlays(
  ctx,
  sim,
  hull, // eslint-disable-line no-unused-vars
  layers = DEFAULT_DEBUG_LAYERS,
  camZoom = 1,
  cursorX = WORLD_W * 0.5,
  cursorY = WORLD_H * 0.5,
  pointerInCanvas = false,
  time = 0,
) {
  if (!ctx || !sim) return;
  const active = layers || DEFAULT_DEBUG_LAYERS;
  const { nLobes, nVessels, nOrgans, nCells } = simCounts(sim);
  const lobes = sim.lobes;
  const vessels = sim.vessels;
  const organs = sim.organs;
  const cells = sim.cells;

  const zoom = Math.max(0.75, Math.min(Number.isFinite(camZoom) ? camZoom : 1, 3.0));
  const invZ = 1 / zoom;
  const hasDash = typeof ctx.setLineDash === 'function';

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // 1. 64x64 cells.spatial.Grid2D occupancy heat map
  if (active.grid) {
    accumulateGridOccupancy(sim, _gridCounts);

    // Occupied cell heat fills
    for (let gy = 0; gy < GRID_ROWS; gy++) {
      const py = gy * GRID_CELL;
      for (let gx = 0; gx < GRID_COLS; gx++) {
        const count = _gridCounts[gy * GRID_COLS + gx];
        if (count === 0) continue;
        const px = gx * GRID_CELL;
        const density = Math.min(count, 24) / 24;
        const alpha = 0.025 + density * 0.145;
        ctx.fillStyle = `rgba(89, 227, 245, ${alpha.toFixed(3)})`;
        ctx.fillRect(px, py, GRID_CELL, GRID_CELL);
        ctx.strokeStyle = `rgba(89, 227, 245, ${(0.14 + density * 0.2).toFixed(3)})`;
        ctx.lineWidth = 0.8 * invZ;
        ctx.strokeRect(px, py, GRID_CELL, GRID_CELL);
      }
    }

    // Full grid wireframe
    ctx.beginPath();
    for (let gx = 0; gx <= GRID_COLS; gx++) {
      const x = gx * GRID_CELL;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, WORLD_H);
    }
    for (let gy = 0; gy <= GRID_ROWS; gy++) {
      const y = Math.min(gy * GRID_CELL, WORLD_H);
      ctx.moveTo(0, y);
      ctx.lineTo(WORLD_W, y);
    }
    ctx.strokeStyle = 'rgba(89, 227, 245, 0.08)';
    ctx.lineWidth = 0.7 * invZ;
    ctx.stroke();

    // Cell coordinates & occupancy count when zoomed in
    if (camZoom >= 1.8) {
      const fp = 8.5 * invZ;
      ctx.font = `600 ${fp.toFixed(2)}px ${MONO_FONT}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(130, 238, 250, 0.68)';
      for (let gy = 0; gy < GRID_ROWS; gy++) {
        for (let gx = 0; gx < GRID_COLS; gx++) {
          const count = _gridCounts[gy * GRID_COLS + gx];
          if (count === 0) continue;
          ctx.fillText(`${gx},${gy} · ${count}`, gx * GRID_CELL + 4 * invZ, gy * GRID_CELL + 3 * invZ);
        }
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
    }
  }

  // 2. Dashed cyan REL_CHILD_OF hierarchy tethers (lobe -> child organs)
  if (active.hierarchy && lobes && organs) {
    ctx.save();
    if (hasDash) ctx.setLineDash([4.5 * invZ, 4.5 * invZ]);
    ctx.strokeStyle = 'rgba(89, 227, 245, 0.42)';
    ctx.lineWidth = 1.05 * invZ;
    ctx.beginPath();
    for (let i = 0; i < nOrgans; i++) {
      const o = i * STRIDE_ORGAN;
      const ox = organs[o];
      const oy = organs[o + 1];
      const li = Math.round(organs[o + 4]);
      if (li < 0 || li >= nLobes) continue;
      const lo = li * STRIDE_LOBE;
      ctx.moveTo(lobes[lo], lobes[lo + 1]);
      ctx.lineTo(ox, oy);
    }
    ctx.stroke();
    if (hasDash) ctx.setLineDash([]);

    // Small anchor dots at organ endpoints
    ctx.fillStyle = 'rgba(89, 227, 245, 0.72)';
    const dotR = 2.4 * invZ;
    for (let i = 0; i < nOrgans; i++) {
      const o = i * STRIDE_ORGAN;
      const ox = organs[o];
      const oy = organs[o + 1];
      ctx.beginPath();
      ctx.arc(ox, oy, dotR, 0, TWO_PI);
      ctx.fill();
    }

    // Pulsing magenta-crimson r_pumps_for rings & dashed connectors for shared hearts
    const pumpPulse = 0.5 + 0.5 * Math.sin(time * 5.2);
    for (let i = 0; i < nOrgans; i++) {
      const o = i * STRIDE_ORGAN;
      if (Math.round(organs[o + 3]) !== ORG_HEART) continue;
      const sharedCount = clamp(Math.round(organs[o + 10] || 1), 1, 3);
      if (sharedCount < 2) continue;

      const ox = organs[o];
      const oy = organs[o + 1];
      const r = Math.max(organs[o + 2], 12);
      const actualBpm = Number.isFinite(organs[o + 11]) ? organs[o + 11] : 0;
      const alive = actualBpm > 0.5;
      const ringAlpha = alive ? (0.42 + 0.34 * pumpPulse) : 0.28;
      const ringR = r + (alive ? (5 + 5 * pumpPulse) : 5) * invZ;

      ctx.strokeStyle = alive
        ? `rgba(255, 42, 118, ${ringAlpha.toFixed(3)})`
        : `rgba(140, 114, 122, ${ringAlpha.toFixed(3)})`;
      ctx.lineWidth = 1.45 * invZ;
      if (hasDash) ctx.setLineDash([4 * invZ, 3 * invZ]);
      ctx.beginPath();
      ctx.arc(ox, oy, ringR, 0, TWO_PI);
      ctx.stroke();

      // Thin dashed r_pumps_for connectors to the closest sharedCount lobes
      const nearest = [];
      for (let li = 0; li < nLobes; li++) {
        const lo = li * STRIDE_LOBE;
        const lx = lobes[lo];
        const ly = lobes[lo + 1];
        const dx = lx - ox;
        const dy = ly - oy;
        nearest.push({ lx, ly, d2: dx * dx + dy * dy });
      }
      nearest.sort((a, b) => a.d2 - b.d2);
      const take = Math.min(sharedCount, nearest.length);
      ctx.strokeStyle = alive
        ? `rgba(255, 58, 128, ${(0.38 + 0.26 * pumpPulse).toFixed(3)})`
        : 'rgba(140, 114, 122, 0.28)';
      ctx.lineWidth = 1.15 * invZ;
      if (hasDash) ctx.setLineDash([5 * invZ, 4 * invZ]);
      ctx.beginPath();
      for (let k = 0; k < take; k++) {
        ctx.moveTo(ox, oy);
        ctx.lineTo(nearest[k].lx, nearest[k].ly);
      }
      ctx.stroke();
      ctx.fillStyle = alive ? 'rgba(255, 82, 146, 0.85)' : 'rgba(140, 114, 122, 0.55)';
      for (let k = 0; k < take; k++) {
        ctx.beginPath();
        ctx.arc(nearest[k].lx, nearest[k].ly, 2.8 * invZ, 0, TWO_PI);
        ctx.fill();
      }
    }
    if (hasDash) ctx.setLineDash([]);
    ctx.restore();
  }

  // 3. Dashed amber 120px AoiTracker (bitmap.Roaring) alert rings
  if (active.aoi) {
    ctx.save();
    const pulse = 0.5 + 0.5 * Math.sin(time * 3.8);
    if (hasDash) ctx.setLineDash([6 * invZ, 5 * invZ]);

    // Open wounds (clot < 0.85)
    if (organs) {
      for (let i = 0; i < nOrgans; i++) {
        const o = i * STRIDE_ORGAN;
        const kind = Math.round(organs[o + 3]);
        if (kind !== ORG_WOUND) continue;
        const clot = organs[o + 6];
        if (clot >= 0.85) continue;
        const x = organs[o];
        const y = organs[o + 1];
        ctx.strokeStyle = `rgba(255, 157, 59, ${(0.34 + 0.24 * pulse).toFixed(3)})`;
        ctx.lineWidth = 1.25 * invZ;
        ctx.beginPath();
        ctx.arc(x, y, AOI_RADIUS, 0, TWO_PI);
        ctx.stroke();
      }
    }

    // Inflamed vessel segments (infl > 0.12)
    if (vessels) {
      for (let i = 0; i < nVessels; i++) {
        const o = i * STRIDE_VESSEL;
        const infl = vessels[o + 7];
        if (infl <= 0.12) continue;
        const mx = (vessels[o] + vessels[o + 2]) * 0.5;
        const my = (vessels[o + 1] + vessels[o + 3]) * 0.5;
        const alpha = clamp(0.14 + infl * 0.34, 0.14, 0.48);
        ctx.strokeStyle = `rgba(255, 176, 70, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 1.0 * invZ;
        ctx.beginPath();
        ctx.arc(mx, my, AOI_RADIUS, 0, TWO_PI);
        ctx.stroke();
      }
    }

    if (hasDash) ctx.setLineDash([]);
    ctx.restore();
  }

  // 4. Directed r_flows_into vessel arrows, BR bridges, pulsing X SEV badges
  if (active.vessels && vessels) {
    const fp = 8.5 * invZ;
    ctx.font = `700 ${fp.toFixed(2)}px ${MONO_FONT}`;
    const arrowSize = 6.2 * invZ;
    const pulse = 0.55 + 0.45 * Math.sin(time * 7.2);

    for (let i = 0; i < nVessels; i++) {
      const o = i * STRIDE_VESSEL;
      const x0 = vessels[o];
      const y0 = vessels[o + 1];
      const x1 = vessels[o + 2];
      const y1 = vessels[o + 3];
      const isBridge = vessels[o + 8] > 0.5;
      const flowRate = vessels[o + 10];
      const sevRaw = vessels[o + 11];
      const isQuarantined = sevRaw >= 1.5;
      const severed = sevRaw >= 0.5 && sevRaw < 1.5;

      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 4) continue;
      const ux = dx / len;
      const uy = dy / len;
      const px = -uy;
      const py = ux;

      // Subtle centerline vector
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = isQuarantined
        ? `rgba(245, 200, 82, ${(0.52 + 0.28 * pulse).toFixed(3)})`
        : severed
          ? `rgba(255, 53, 71, ${(0.45 + 0.4 * pulse).toFixed(3)})`
          : isBridge
            ? 'rgba(89, 227, 245, 0.55)'
            : 'rgba(130, 238, 250, 0.25)';
      ctx.lineWidth = (isBridge || severed || isQuarantined ? 1.35 : 0.9) * invZ;
      ctx.stroke();

      // Directed arrow head (gentle slide along flow when alive)
      const t = (severed || isQuarantined) ? 0.5 : (0.5 + 0.08 * Math.sin(time * (1.8 + flowRate * 1.4) + i));
      const ax = x0 + dx * t;
      const ay = y0 + dy * t;
      ctx.beginPath();
      ctx.moveTo(ax + ux * arrowSize * 0.7, ay + uy * arrowSize * 0.7);
      ctx.lineTo(ax - ux * arrowSize * 0.65 + px * arrowSize * 0.52, ay - uy * arrowSize * 0.65 + py * arrowSize * 0.52);
      ctx.lineTo(ax - ux * arrowSize * 0.65 - px * arrowSize * 0.52, ay - uy * arrowSize * 0.65 - py * arrowSize * 0.52);
      ctx.closePath();
      ctx.fillStyle = isQuarantined
        ? 'rgba(245, 200, 82, 0.92)'
        : severed
          ? `rgba(255, 53, 71, ${(0.7 + 0.3 * pulse).toFixed(3)})`
          : isBridge
            ? 'rgba(89, 227, 245, 0.92)'
            : 'rgba(145, 238, 252, 0.72)';
      ctx.fill();

      const mx = (x0 + x1) * 0.5;
      const my = (y0 + y1) * 0.5;
      ctx.lineWidth = 0.85 * invZ;
      if (isQuarantined) {
        drawTagPill(
          ctx,
          'DAM',
          mx,
          my - 9 * invZ,
          'rgba(255, 238, 168, 0.98)',
          'rgba(66, 44, 6, 0.86)',
          `rgba(245, 200, 82, ${(0.72 + 0.28 * pulse).toFixed(3)})`,
          fp,
          3.6 * invZ,
          1.8 * invZ,
        );
      } else if (severed) {
        drawTagPill(
          ctx,
          'X SEV',
          mx,
          my - 9 * invZ,
          `rgba(255, 210, 215, ${(0.75 + 0.25 * pulse).toFixed(3)})`,
          `rgba(92, 10, 18, ${(0.78 + 0.18 * pulse).toFixed(3)})`,
          `rgba(255, 53, 71, ${(0.65 + 0.35 * pulse).toFixed(3)})`,
          fp,
          3.5 * invZ,
          1.8 * invZ,
        );
      } else if (isBridge) {
        drawTagPill(
          ctx,
          'BR',
          mx,
          my - 8.5 * invZ,
          'rgba(165, 246, 255, 0.95)',
          'rgba(8, 28, 36, 0.78)',
          'rgba(89, 227, 245, 0.52)',
          fp,
          3.2 * invZ,
          1.5 * invZ,
        );
      }
    }
  }

  // 5. Compact entity tag pills (capped at 56 closest to cursor/center)
  // Always include shared heart BPM pills when labels are on OR camZoom >= 2.2
  if (active.labels || camZoom >= 2.2) {
    const focusX = pointerInCanvas ? cursorX : WORLD_W * 0.5;
    const focusY = pointerInCanvas ? cursorY : WORLD_H * 0.5;
    const candidates = [];
    const showAllLabels = active.labels || camZoom >= 2.4;

    if (organs) {
      for (let i = 0; i < nOrgans; i++) {
        const o = i * STRIDE_ORGAN;
        const x = organs[o];
        const y = organs[o + 1];
        const r = organs[o + 2];
        const kind = Math.round(organs[o + 3]);
        const val0 = organs[o + 6];
        const val1 = organs[o + 8];
        const extra0 = organs[o + 10];
        const extra1 = organs[o + 11];
        let text = '';
        let fg = '#f6e7e3';
        let border = 'rgba(255, 180, 170, 0.45)';
        if (kind === ORG_HEART) {
          const sharedCount = clamp(Math.round(extra0 || 1), 1, 3);
          const actualBpm = Number.isFinite(extra1) ? Math.round(extra1) : 0;
          const stopped = actualBpm <= 0;
          const heartInfl = Number.isFinite(organs[o + 9]) ? organs[o + 9] : 0;
          const endocarditis = !stopped && heartInfl > 0.15;
          const sharedTag = sharedCount >= 2 ? ` ×${sharedCount}` : '';
          if (!showAllLabels && sharedCount < 2 && !endocarditis) continue;
          text = stopped
            ? `HRT OFF${sharedTag}`
            : `HRT ${actualBpm}bpm${sharedTag}${endocarditis ? ' ENDOCARDITIS' : ''}`;
          fg = stopped
            ? '#b09ca2'
            : endocarditis
              ? '#d4f542'
              : (sharedCount >= 2 ? '#ff85b3' : '#ff8c96');
          border = stopped
            ? 'rgba(140, 114, 122, 0.55)'
            : endocarditis
              ? 'rgba(180, 238, 56, 0.78)'
              : (sharedCount >= 2 ? 'rgba(255, 42, 118, 0.72)' : 'rgba(255, 53, 71, 0.55)');
        } else if (!showAllLabels) {
          continue;
        } else if (kind === ORG_LUNG) {
          const pinched = val1 > 0.5;
          text = pinched ? 'LUNG PINCH' : 'LUNG';
          fg = pinched ? '#ffc078' : '#7ef0ff';
          border = pinched ? 'rgba(255, 157, 59, 0.65)' : 'rgba(89, 227, 245, 0.55)';
        } else if (kind === ORG_WOUND) {
          text = `WND ${Math.round(clamp(val0, 0, 1) * 100)}%`;
          fg = '#ffb366';
          border = 'rgba(255, 157, 59, 0.65)';
        } else if (kind === ORG_EYE) {
          text = 'EYE';
        } else if (kind === ORG_MOUTH) {
          text = 'MOUTH';
        }
        if (!text) continue;
        const d2 = (x - focusX) * (x - focusX) + (y - focusY) * (y - focusY);
        candidates.push({ prio: 0, d2, text, x, y: y - Math.max(r, 8) - 8 * invZ, fg, border });
      }
    }

    if (showAllLabels && cells) {
      for (let i = 0; i < nCells; i++) {
        const o = i * STRIDE_CELL;
        const x = cells[o];
        const y = cells[o + 1];
        const r = cells[o + 2];
        const kind = Math.round(cells[o + 4]);
        const o2 = cells[o + 5];
        const flags = Math.round(cells[o + 6]);
        let text = '';
        let fg = '#f6e7e3';
        let border = 'rgba(255, 255, 255, 0.28)';
        if (kind === CELL_ERY) {
          text = `ERY ${Math.round(clamp(o2, 0, 1) * 100)}%`;
          fg = '#ff9ea6';
          border = 'rgba(255, 53, 71, 0.42)';
        } else if (kind === CELL_THR) {
          text = flags > 0 ? 'PLT CLOT' : 'PLT';
          fg = '#ffe082';
          border = 'rgba(255, 209, 102, 0.5)';
        } else if (kind === CELL_LEU) {
          text = flags > 0 ? 'WBC ATK' : 'WBC';
          fg = '#e4f8ff';
          border = 'rgba(200, 240, 255, 0.5)';
        } else if (kind === CELL_BAC) {
          text = 'BAC';
          fg = '#b7ff7a';
          border = 'rgba(136, 255, 60, 0.55)';
        } else if (kind === CELL_DROP) {
          text = 'DRP';
          fg = '#ff8c9e';
        } else if (kind === CELL_GAS) {
          text = 'GAS';
          fg = '#8ef2ff';
        } else {
          continue;
        }
        const d2 = (x - focusX) * (x - focusX) + (y - focusY) * (y - focusY);
        candidates.push({ prio: 1, d2, text, x, y: y - Math.max(r, 4) - 7 * invZ, fg, border });
      }
    }

    candidates.sort((a, b) => (a.prio - b.prio) || (a.d2 - b.d2));
    const limit = Math.min(candidates.length, MAX_VISIBLE_LABELS);
    const fp = 8.4 * invZ;
    ctx.font = `600 ${fp.toFixed(2)}px ${MONO_FONT}`;
    ctx.lineWidth = 0.75 * invZ;
    const dimBg = active.labels ? 'rgba(14, 4, 8, 0.78)' : 'rgba(14, 4, 8, 0.58)';
    for (let i = 0; i < limit; i++) {
      const c = candidates[i];
      drawTagPill(ctx, c.text, c.x, c.y, c.fg, dimBg, c.border, fp, 3.0 * invZ, 1.4 * invZ);
    }
  }

  // 6. Pulsing crosshair / target ring around hovered entity
  if (pointerInCanvas) {
    const hovered = findNearestEntity(sim, cursorX, cursorY);
    if (hovered) {
      const pulse = 0.5 + 0.5 * Math.sin(time * 6.5);
      const ringR = hovered.radius + (4.5 + 2.8 * pulse) * invZ;
      const tickOut = ringR + 5.5 * invZ;
      const tickIn = ringR - 2.0 * invZ;

      ctx.save();
      ctx.strokeStyle = hovered.color || '#59e3f5';
      ctx.lineWidth = 1.5 * invZ;
      ctx.beginPath();
      ctx.arc(hovered.x, hovered.y, ringR, 0, TWO_PI);
      ctx.stroke();

      // 4 crisp crosshair ticks
      ctx.beginPath();
      ctx.moveTo(hovered.x - tickOut, hovered.y);
      ctx.lineTo(hovered.x - tickIn, hovered.y);
      ctx.moveTo(hovered.x + tickIn, hovered.y);
      ctx.lineTo(hovered.x + tickOut, hovered.y);
      ctx.moveTo(hovered.x, hovered.y - tickOut);
      ctx.lineTo(hovered.x, hovered.y - tickIn);
      ctx.moveTo(hovered.x, hovered.y + tickIn);
      ctx.lineTo(hovered.x, hovered.y + tickOut);
      ctx.stroke();

      const fp = 9.0 * invZ;
      ctx.font = `700 ${fp.toFixed(2)}px ${MONO_FONT}`;
      ctx.lineWidth = 0.85 * invZ;
      drawTagPill(
        ctx,
        `${hovered.kindLabel} #${hovered.index}`,
        hovered.x,
        hovered.y - ringR - 9 * invZ,
        hovered.color || '#59e3f5',
        'rgba(12, 3, 6, 0.88)',
        hovered.color || '#59e3f5',
        fp,
        4.0 * invZ,
        2.0 * invZ,
      );
      ctx.restore();
    }
  }

  ctx.restore();
}

function injectStylesOnce() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById('ecs-debug-panel-styles')) return;
  const style = document.createElement('style');
  style.id = 'ecs-debug-panel-styles';
  style.textContent = `
    .edp-shell {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      width: 100%;
      height: 100%;
      min-height: 0;
      max-height: none;
      background: transparent;
      border: none;
      border-radius: 0;
      color: #f6e7e3;
      font-family: ${MONO_FONT};
      font-size: 10px;
      line-height: 1.3;
      box-sizing: border-box;
      box-shadow: none;
      overflow: hidden;
    }
    .edp-modebar {
      display: flex;
      align-items: stretch;
      gap: 12px;
      flex: 0 0 26px;
      height: 26px;
      padding: 0 10px;
      background: transparent;
      border-bottom: 1px solid rgba(255, 112, 102, 0.16);
      box-sizing: border-box;
    }
    .edp-mode-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      appearance: none;
      height: 100%;
      padding: 0 2px;
      border-radius: 0;
      border: none;
      border-bottom: 2px solid transparent;
      background: transparent;
      color: #9e7e79;
      font-family: inherit;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      cursor: pointer;
      white-space: nowrap;
    }
    .edp-mode-btn:hover {
      color: #f6e7e3;
    }
    .edp-mode-btn.active {
      color: #dffbff;
      border-bottom-color: #59e3f5;
    }
    .edp-mode-btn.ps.active {
      color: #d9ffe9;
      border-bottom-color: #38f29c;
    }
    .edp-mode-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 0 4px;
      height: 13px;
      border-radius: 0;
      font-size: 8px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      background: rgba(255, 255, 255, 0.06);
      color: #b4928d;
    }
    .edp-mode-badge.is-live {
      background: rgba(56, 242, 156, 0.16);
      color: #6ef7b5;
    }
    .edp-mode-err-dot {
      display: none;
      width: 5px;
      height: 5px;
      border-radius: 0;
      background: #ff3547;
      box-shadow: 0 0 6px rgba(255, 53, 71, 0.8);
    }
    .edp-mode-err-dot.show {
      display: inline-block;
    }
    .edp-mode-meta {
      margin-left: auto;
      align-self: center;
      font-size: 8.5px;
      color: #7d5f5b;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .edp-root {
      display: grid;
      grid-template-columns: 1.05fr 1.15fr 1.25fr 1.15fr;
      gap: 0;
      flex: 1 1 auto;
      width: 100%;
      min-height: 0;
      padding: 0;
      box-sizing: border-box;
      overflow: hidden;
    }
    .edp-root.is-hidden,
    .edp-tree-root.is-hidden,
    .edp-ps-root.is-hidden {
      display: none !important;
    }
    .edp-tree-root {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .edp-ps-root {
      display: grid;
      grid-template-columns: minmax(190px, 0.9fr) minmax(0, 1.85fr) minmax(190px, 1fr);
      gap: 0;
      flex: 1 1 auto;
      width: 100%;
      min-height: 0;
      padding: 0;
      box-sizing: border-box;
      overflow: hidden;
    }
    .edp-ps-col {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 8px 10px;
      border-right: 1px solid rgba(255, 112, 102, 0.14);
    }
    .edp-ps-col:last-child {
      border-right: none;
    }
    .edp-ps-list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 0;
    }
    .edp-ps-slot {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 6px 6px 8px;
      border-radius: 0;
      border: none;
      border-left: 2px solid transparent;
      border-bottom: 1px solid rgba(255, 112, 102, 0.12);
      background: transparent;
      cursor: pointer;
      min-width: 0;
    }
    .edp-ps-slot:hover {
      background: rgba(56, 242, 156, 0.06);
    }
    .edp-ps-slot.is-selected {
      background: rgba(56, 242, 156, 0.09);
      border-left-color: #38f29c;
    }
    .edp-ps-slot.has-error {
      border-left-color: #ff3547;
    }
    .edp-ps-slot-main {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .edp-ps-slot-top {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
    }
    .edp-ps-slot-name {
      color: #f6e7e3;
      font-weight: 700;
      font-size: 9.5px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .edp-ps-err-dot {
      display: none;
      width: 6px;
      height: 6px;
      border-radius: 0;
      background: #ff3547;
      flex: 0 0 auto;
    }
    .edp-ps-slot.has-error .edp-ps-err-dot {
      display: inline-block;
    }
    .edp-ps-slot-meta {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 8.5px;
      color: #9e7e79;
      font-variant-numeric: tabular-nums;
    }
    .edp-ps-fiber-pill {
      display: inline-flex;
      align-items: center;
      padding: 0 4px;
      border-radius: 0;
      font-size: 8px;
      font-weight: 700;
      background: rgba(89, 227, 245, 0.14);
      border: none;
      color: #7ef0ff;
    }
    .edp-ps-toggle {
      appearance: none;
      flex: 0 0 auto;
      min-width: 32px;
      padding: 2px 5px;
      border-radius: 0;
      border: 1px solid rgba(255, 112, 102, 0.24);
      background: transparent;
      color: #9e7e79;
      font-family: inherit;
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      cursor: pointer;
    }
    .edp-ps-toggle.is-on {
      border-color: rgba(56, 242, 156, 0.55);
      background: rgba(56, 242, 156, 0.18);
      color: #6ef7b5;
    }
    .edp-ps-empty {
      color: #7d5f5b;
      font-style: italic;
      font-size: 9px;
      padding: 8px 4px;
    }
    .edp-ps-ed-hdr {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 4px;
      min-width: 0;
    }
    .edp-ps-ed-title {
      font-size: 9.5px;
      font-weight: 700;
      color: #f6e7e3;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .edp-ps-dirty {
      display: none;
      font-size: 8.5px;
      font-weight: 700;
      color: #ffe082;
      white-space: nowrap;
    }
    .edp-ps-dirty.show {
      display: inline;
    }
    .edp-ps-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-left: auto;
      flex: 0 0 auto;
    }
    .edp-ps-btn {
      appearance: none;
      padding: 2px 7px;
      border-radius: 0;
      border: 1px solid rgba(255, 200, 190, 0.2);
      background: transparent;
      color: #d7bdbc;
      font-family: inherit;
      font-size: 8.5px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
    }
    .edp-ps-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.08);
      color: #f6e7e3;
    }
    .edp-ps-btn:disabled {
      opacity: 0.45;
      cursor: default;
    }
    .edp-ps-btn.apply {
      border-color: rgba(56, 242, 156, 0.58);
      background: rgba(56, 242, 156, 0.14);
      color: #7bffbf;
    }
    .edp-ps-btn.apply:hover:not(:disabled) {
      background: rgba(56, 242, 156, 0.26);
      color: #e9fff4;
    }
    .edp-ps-err-banner {
      display: none;
      margin-bottom: 4px;
      padding: 3px 6px;
      border-radius: 0;
      border: none;
      border-left: 2px solid #ff3547;
      background: rgba(255, 53, 71, 0.12);
      color: #ff9aa3;
      font-size: 8.5px;
      line-height: 1.3;
      max-height: 44px;
      overflow-y: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .edp-ps-err-banner.show {
      display: block;
    }
    .edp-ps-editor {
      flex: 1 1 auto;
      min-height: 68px;
      width: 100%;
      resize: none;
      padding: 6px 8px;
      border-radius: 0;
      border: 1px solid rgba(255, 112, 102, 0.16);
      background: #060103;
      color: #f6efe9;
      font-family: ${MONO_FONT};
      font-size: 10px;
      line-height: 1.45;
      tab-size: 2;
      box-sizing: border-box;
      outline: none;
    }
    .edp-ps-editor:focus {
      border-color: rgba(56, 242, 156, 0.52);
      box-shadow: none;
    }
    .edp-ps-editor:disabled {
      opacity: 0.5;
    }
    .edp-ps-chips {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 0;
      margin-bottom: 6px;
      border-bottom: 1px solid rgba(255, 112, 102, 0.14);
      padding-bottom: 5px;
      flex: 0 0 auto;
    }
    .edp-ps-chip {
      display: flex;
      flex-direction: column;
      padding: 1px 6px 1px 0;
      border-radius: 0;
      background: transparent;
      border: none;
      font-variant-numeric: tabular-nums;
      min-width: 0;
    }
    .edp-ps-chip-k {
      font-size: 7.5px;
      color: #9e7e79;
      letter-spacing: 0.05em;
    }
    .edp-ps-chip-v {
      font-size: 9.5px;
      font-weight: 700;
      color: #f6e7e3;
    }
    .edp-ps-logs {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 2px 0;
      border-radius: 0;
      border: none;
      background: transparent;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.5px;
      line-height: 1.35;
    }
    .edp-ps-log-line {
      color: #d7bdbc;
      white-space: pre-wrap;
      word-break: break-word;
      border-bottom: 1px solid rgba(255, 112, 102, 0.06);
      padding-bottom: 1px;
    }
    .edp-ps-log-line:last-child {
      border-bottom: none;
    }
    .edp-col {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 8px 10px;
      border-right: 1px solid rgba(255, 112, 102, 0.14);
    }
    .edp-col:last-child {
      border-right: none;
    }
    .edp-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 5px;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #b4928d;
    }
    .edp-pill {
      display: inline-flex;
      align-items: center;
      padding: 1px 5px;
      border-radius: 0;
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      background: rgba(89, 227, 245, 0.12);
      border: none;
      color: #7ef0ff;
    }
    .edp-pill.canvas2d {
      background: rgba(255, 157, 59, 0.14);
      border: none;
      color: #ffbe78;
    }
    .edp-timing-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 4px;
      font-variant-numeric: tabular-nums;
    }
    .edp-metric {
      display: inline-flex;
      align-items: baseline;
      gap: 3px;
    }
    .edp-metric-lbl {
      color: #7d5f5b;
      font-size: 9px;
    }
    .edp-metric-val {
      font-weight: 700;
      font-size: 11px;
    }
    .edp-val-step { color: #38f29c; }
    .edp-val-ren { color: #59e3f5; }
    .edp-val-fps { color: #f6e7e3; }
    .edp-spark {
      width: 100%;
      height: 40px;
      display: block;
      border-radius: 0;
      background: rgba(255, 112, 102, 0.03);
      border: none;
      border-bottom: 1px solid rgba(255, 112, 102, 0.12);
      margin-bottom: 6px;
    }
    .edp-sys-list {
      display: flex;
      flex-direction: column;
      gap: 2px;
      overflow-y: auto;
    }
    .edp-sys-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4px;
      font-size: 9.5px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .edp-sys-name {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      color: #d7bdbc;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .edp-dot {
      width: 5px;
      height: 5px;
      border-radius: 0;
      flex: 0 0 auto;
    }
    .edp-sys-val {
      color: #f6e7e3;
      font-weight: 600;
    }
    .edp-badges {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 4px 6px;
      margin-bottom: 8px;
      padding-bottom: 6px;
      border-bottom: 1px solid rgba(255, 112, 102, 0.12);
    }
    .edp-badge {
      display: flex;
      flex-direction: column;
      padding: 0;
      border-radius: 0;
      background: transparent;
      border: none;
      font-variant-numeric: tabular-nums;
      min-width: 0;
    }
    .edp-badge-k {
      font-size: 7.5px;
      color: #9e7e79;
      letter-spacing: 0.05em;
    }
    .edp-badge-v {
      font-size: 9.5px;
      font-weight: 700;
      color: #f6e7e3;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .edp-bars {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 3px 10px;
      align-content: start;
      overflow-y: auto;
    }
    .edp-bar-row {
      display: grid;
      grid-template-columns: 56px 1fr 28px;
      align-items: center;
      gap: 4px;
      font-size: 9px;
      font-variant-numeric: tabular-nums;
    }
    .edp-bar-lbl {
      color: #c8aaa6;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .edp-bar-track {
      height: 4px;
      background: rgba(255, 255, 255, 0.07);
      border-radius: 0;
      overflow: hidden;
    }
    .edp-bar-fill {
      height: 100%;
      width: 0%;
      border-radius: 0;
      transition: width 80ms linear;
    }
    .edp-bar-val {
      text-align: right;
      color: #f6e7e3;
    }
    .edp-table-wrap {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      border: none;
      border-radius: 0;
      background: transparent;
    }
    .edp-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 9px;
      font-variant-numeric: tabular-nums;
    }
    .edp-table th {
      position: sticky;
      top: 0;
      background: #0a0204;
      color: #9e7e79;
      font-weight: 700;
      text-align: right;
      padding: 3px 4px;
      border-bottom: 1px solid rgba(255, 112, 102, 0.2);
      white-space: nowrap;
    }
    .edp-table th:nth-child(1),
    .edp-table th:nth-child(2),
    .edp-table td:nth-child(1),
    .edp-table td:nth-child(2) {
      text-align: left;
    }
    .edp-table td {
      padding: 2.5px 4px;
      text-align: right;
      border-bottom: 1px solid rgba(255, 112, 102, 0.07);
      white-space: nowrap;
    }
    .edp-table tbody tr {
      cursor: pointer;
    }
    .edp-table tbody tr:hover {
      background: rgba(89, 227, 245, 0.1);
    }
    .edp-table tbody tr.is-dead {
      opacity: 0.65;
      color: #ff8c96;
    }
    .edp-st-ok { color: #38f29c; font-weight: 700; }
    .edp-st-dead { color: #ff3547; font-weight: 700; }
    .edp-toggles {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-bottom: 6px;
      padding-bottom: 5px;
      border-bottom: 1px solid rgba(255, 112, 102, 0.12);
    }
    .edp-tgl {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 6px;
      border-radius: 0;
      border: 1px solid rgba(255, 112, 102, 0.2);
      background: transparent;
      color: #b4928d;
      font-family: inherit;
      font-size: 9px;
      font-weight: 600;
      cursor: pointer;
    }
    .edp-tgl.is-on {
      border-color: rgba(89, 227, 245, 0.55);
      background: rgba(89, 227, 245, 0.14);
      color: #a8f4ff;
    }
    .edp-btn-reset {
      padding: 2px 6px;
      border-radius: 0;
      border: 1px solid rgba(245, 200, 82, 0.42);
      background: transparent;
      color: #ffe082;
      font-family: inherit;
      font-size: 9px;
      font-weight: 700;
      cursor: pointer;
      margin-left: auto;
    }
    .edp-btn-reset:hover {
      background: rgba(245, 200, 82, 0.18);
    }
    .edp-insp {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 2px 0;
      border-radius: 0;
      background: transparent;
      border: none;
    }
    .edp-insp-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 3px;
      padding-bottom: 2px;
      border-bottom: 1px solid rgba(255, 112, 102, 0.12);
      font-weight: 700;
      font-size: 9.5px;
    }
    .edp-insp-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      font-size: 9px;
      line-height: 1.38;
      font-variant-numeric: tabular-nums;
    }
    .edp-insp-k {
      color: #9e7e79;
      flex: 0 0 auto;
    }
    .edp-insp-v {
      color: #f6e7e3;
      text-align: right;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .edp-insp-empty {
      color: #7d5f5b;
      font-style: italic;
      font-size: 9px;
      padding-top: 8px;
    }
    .edp-tabs {
      display: none;
      grid-column: 1 / -1;
      gap: 8px;
      padding: 0 10px;
      border-bottom: 1px solid rgba(255, 112, 102, 0.16);
      flex: 0 0 26px;
    }
    .edp-tab-btn {
      flex: 1 1 0;
      appearance: none;
      border: none;
      border-bottom: 2px solid transparent;
      background: transparent;
      color: #b4928d;
      font-family: inherit;
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      padding: 4px 2px;
      border-radius: 0;
      cursor: pointer;
    }
    .edp-tab-btn.active {
      border-bottom-color: #59e3f5;
      color: #dffbff;
    }
    @media (max-width: 1100px) {
      .edp-shell {
        height: 100%;
        max-height: 100%;
      }
      .edp-root {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
      }
      .edp-col:nth-child(3) {
        border-right: none;
        padding-right: 0;
      }
      .edp-ps-root {
        grid-template-columns: 1fr 1.4fr;
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
      }
      .edp-ps-col:nth-child(2) {
        border-right: none;
        padding-right: 0;
      }
      .edp-ps-col:nth-child(3) {
        grid-column: 1 / -1;
        border-top: 1px solid rgba(255, 112, 102, 0.14);
        padding-top: 6px;
        min-height: 92px;
      }
    }
    @media (max-width: 780px) {
      .edp-shell {
        height: 100%;
        max-height: 100%;
      }
      .edp-root {
        display: flex;
        flex-direction: column;
        padding: 6px 8px;
        gap: 6px;
      }
      .edp-tabs {
        display: flex;
      }
      .edp-col {
        display: none;
        flex: 1 1 auto;
        padding-right: 0;
        border-right: none;
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
      }
      .edp-col.edp-tab-active {
        display: flex;
      }
      .edp-ps-root {
        display: flex;
        flex-direction: column;
        padding: 6px 8px;
        gap: 6px;
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
      }
      .edp-ps-col {
        flex: 0 0 auto;
        padding-right: 0;
        border-right: none;
        border-bottom: 1px solid rgba(255, 112, 102, 0.14);
        padding-bottom: 6px;
      }
      .edp-ps-col:last-child {
        border-bottom: none;
        padding-bottom: 0;
      }
      .edp-ps-list {
        max-height: 110px;
      }
      .edp-ps-editor {
        min-height: 120px;
      }
      .edp-ps-logs {
        max-height: 110px;
      }
    }
  `;
  document.head.appendChild(style);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class EcsDebugPanel {
  constructor(
    containerEl,
    {
      onToggleLayer,
      onFocusLobe,
      onZoomReset,
      onToggleScript,
      onApplyScript,
      onReadScriptSource,
      onReadScriptStatus,
      ecsBridge = null,
    } = {},
  ) {
    this.containerEl = containerEl;
    this.onToggleLayer = typeof onToggleLayer === 'function' ? onToggleLayer : null;
    this.onFocusLobe = typeof onFocusLobe === 'function' ? onFocusLobe : null;
    this.onZoomReset = typeof onZoomReset === 'function' ? onZoomReset : null;
    this.onToggleScript = typeof onToggleScript === 'function' ? onToggleScript : null;
    this.onApplyScript = typeof onApplyScript === 'function' ? onApplyScript : null;
    this.onReadScriptSource = typeof onReadScriptSource === 'function' ? onReadScriptSource : null;
    this.onReadScriptStatus = typeof onReadScriptStatus === 'function' ? onReadScriptStatus : null;
    this.ecsBridge = ecsBridge || null;
    this._panelOpen = false;
    this._explorer = null;

    this._lastUpdateMs = 0;
    this._lastScriptPollMs = 0;
    this._stepHist = new Float32Array(SPARKLINE_SAMPLES);
    this._renHist = new Float32Array(SPARKLINE_SAMPLES);
    this._histHead = 0;
    this._histCount = 0;
    this._lobeRows = [];
    this._inspRows = [];
    this._breakdownRefs = {};
    this._badgeRefs = {};
    this._sysRefs = {};
    this._toggleRefs = {};
    this._layersState = { ...DEFAULT_DEBUG_LAYERS };
    this._activeTab = 0;
    this._tabBtns = [];
    this._cols = [];

    this._viewMode = 'ecs'; // 'ecs' | 'script'
    this._scriptStatus = null;
    this._selectedSlotId = null;
    this._dirtySlots = new Set();
    this._draftSources = new Map();
    this._loadedSlots = new Set();
    this._psSlotRefs = new Map();
    this._psLogCount = -1;
    this._psLastLogText = '';

    injectStylesOnce();
    this._mount();
  }

  setViewMode(mode) {
    const next = mode === 'script' ? 'script' : mode === 'tree' ? 'tree' : 'ecs';
    this._viewMode = next;
    const isScript = next === 'script';
    const isTree = next === 'tree';
    const isEcs = next === 'ecs';
    if (this._modeEcsBtn) this._modeEcsBtn.classList.toggle('active', isEcs);
    if (this._modeTreeBtn) this._modeTreeBtn.classList.toggle('active', isTree);
    if (this._modePsBtn) this._modePsBtn.classList.toggle('active', isScript);
    if (this._ecsRoot) this._ecsRoot.classList.toggle('is-hidden', !isEcs);
    if (this._treeRoot) this._treeRoot.classList.toggle('is-hidden', !isTree);
    if (this._psRoot) this._psRoot.classList.toggle('is-hidden', !isScript);
    if (this._explorer) this._explorer.setActive(this._panelOpen && isTree);
    if (isScript) {
      this._lastScriptPollMs = 0;
      this.pollScripts(true);
    } else if (isEcs) {
      this._lastUpdateMs = 0;
    }
  }

  setTreeActive(open) {
    this._panelOpen = Boolean(open);
    if (this._explorer) {
      this._explorer.setActive(this._panelOpen && this._viewMode === 'tree');
    }
  }

  setActiveTab(idx) {
    const next = Math.max(0, Math.min(idx, this._cols.length - 1));
    this._activeTab = next;
    for (let i = 0; i < this._tabBtns.length; i++) {
      this._tabBtns[i].classList.toggle('active', i === next);
    }
    for (let i = 0; i < this._cols.length; i++) {
      this._cols[i].classList.toggle('edp-tab-active', i === next);
    }
  }

  _mount() {
    if (!this.containerEl) return;
    const shell = el('div', 'edp-shell');
    this.root = shell;

    // --- Compact top mode bar ---
    const modebar = el('div', 'edp-modebar');
    this._modeEcsBtn = el('button', 'edp-mode-btn active', 'ECS Telemetry');
    this._modeEcsBtn.type = 'button';
    this._modeEcsBtn.addEventListener('click', () => this.setViewMode('ecs'));

    this._modeTreeBtn = el('button', 'edp-mode-btn', 'World Tree');
    this._modeTreeBtn.type = 'button';
    this._modeTreeBtn.addEventListener('click', () => this.setViewMode('tree'));

    this._modePsBtn = el('button', 'edp-mode-btn ps');
    this._modePsBtn.type = 'button';
    this._modePsBtn.appendChild(el('span', '', 'PlasmaScript'));
    this._modePsBadge = el('span', 'edp-mode-badge');
    this._modePsCount = el('span', '', '0');
    this._modePsErrDot = el('span', 'edp-mode-err-dot');
    this._modePsBadge.appendChild(this._modePsCount);
    this._modePsBadge.appendChild(this._modePsErrDot);
    this._modePsBtn.appendChild(this._modePsBadge);
    this._modePsBtn.addEventListener('click', () => this.setViewMode('script'));

    this._modeMeta = el('span', 'edp-mode-meta', '');
    modebar.appendChild(this._modeEcsBtn);
    modebar.appendChild(this._modeTreeBtn);
    modebar.appendChild(this._modePsBtn);
    modebar.appendChild(this._modeMeta);
    shell.appendChild(modebar);

    const root = el('div', 'edp-root');
    this._ecsRoot = root;

    // --- Column 1: Pipeline & Frame Timing ---
    const c1 = el('div', 'edp-col');
    const c1Hdr = el('div', 'edp-hdr');
    c1Hdr.appendChild(el('span', '', 'Pipeline & Frame Timing'));
    this._modePill = el('span', 'edp-pill', 'WebGPU');
    c1Hdr.appendChild(this._modePill);
    c1.appendChild(c1Hdr);

    const timingRow = el('div', 'edp-timing-row');
    const mStep = el('span', 'edp-metric');
    mStep.appendChild(el('span', 'edp-metric-lbl', 'WASM'));
    this._stepVal = el('span', 'edp-metric-val edp-val-step', '0.00ms');
    mStep.appendChild(this._stepVal);

    const mRen = el('span', 'edp-metric');
    mRen.appendChild(el('span', 'edp-metric-lbl', 'REN'));
    this._renVal = el('span', 'edp-metric-val edp-val-ren', '0.00ms');
    mRen.appendChild(this._renVal);

    const mFps = el('span', 'edp-metric');
    this._fpsVal = el('span', 'edp-metric-val edp-val-fps', '0 FPS');
    mFps.appendChild(this._fpsVal);

    timingRow.appendChild(mStep);
    timingRow.appendChild(mRen);
    timingRow.appendChild(mFps);
    c1.appendChild(timingRow);

    this._spark = el('canvas', 'edp-spark');
    this._spark.width = 240;
    this._spark.height = 44;
    this._sparkCtx = typeof this._spark.getContext === 'function' ? this._spark.getContext('2d') : null;
    c1.appendChild(this._spark);

    const sysList = el('div', 'edp-sys-list');
    for (const s of SYSTEM_META) {
      const row = el('div', 'edp-sys-row');
      const name = el('span', 'edp-sys-name');
      const dot = el('span', 'edp-dot');
      dot.style.background = s.color;
      name.appendChild(dot);
      name.appendChild(el('span', '', s.name));
      const val = el('span', 'edp-sys-val', '0');
      row.appendChild(name);
      row.appendChild(val);
      sysList.appendChild(row);
      this._sysRefs[s.key] = val;
    }
    c1.appendChild(sysList);

    // --- Column 2: World & Entity Breakdown ---
    const c2 = el('div', 'edp-col');
    const c2Hdr = el('div', 'edp-hdr');
    c2Hdr.appendChild(el('span', '', 'World & Entity Breakdown'));
    this._tickBadge = el('span', '', 'TICK 0');
    c2Hdr.appendChild(this._tickBadge);
    c2.appendChild(c2Hdr);

    const badges = el('div', 'edp-badges');
    for (const key of ['ENT', 'ARCH', 'EDGES', 'SPARSE', 'HOOKS', 'AOI', 'SEV', 'CSUM']) {
      const b = el('div', 'edp-badge');
      b.appendChild(el('span', 'edp-badge-k', key));
      const v = el('span', 'edp-badge-v', key === 'CSUM' ? '0x00000000' : '0');
      b.appendChild(v);
      badges.appendChild(b);
      this._badgeRefs[key] = v;
    }
    c2.appendChild(badges);

    const bars = el('div', 'edp-bars');
    for (const b of BREAKDOWN_META) {
      const row = el('div', 'edp-bar-row');
      row.appendChild(el('span', 'edp-bar-lbl', b.label));
      const track = el('div', 'edp-bar-track');
      const fill = el('div', 'edp-bar-fill');
      fill.style.background = b.color;
      track.appendChild(fill);
      const val = el('span', 'edp-bar-val', '0');
      row.appendChild(track);
      row.appendChild(val);
      bars.appendChild(row);
      this._breakdownRefs[b.key] = { fill, val };
    }
    c2.appendChild(bars);

    // --- Column 3: Per-Lobe ECS Table ---
    const c3 = el('div', 'edp-col');
    const c3Hdr = el('div', 'edp-hdr');
    c3Hdr.appendChild(el('span', '', 'Per-Lobe ECS Table'));
    this._lobeSummary = el('span', '', '0/0 alive');
    c3Hdr.appendChild(this._lobeSummary);
    c3.appendChild(c3Hdr);

    const tableWrap = el('div', 'edp-table-wrap');
    const table = el('table', 'edp-table');
    const thead = el('thead');
    const hrow = el('tr');
    for (const h of ['#', 'STATUS', 'HP', 'BP', 'VOL', 'O₂', 'TEMP', 'INFL']) {
      hrow.appendChild(el('th', '', h));
    }
    thead.appendChild(hrow);
    table.appendChild(thead);
    this._lobeTbody = el('tbody');
    table.appendChild(this._lobeTbody);
    tableWrap.appendChild(table);
    c3.appendChild(tableWrap);

    // --- Column 4: Overlays & Entity Inspector ---
    const c4 = el('div', 'edp-col');
    const c4Hdr = el('div', 'edp-hdr');
    c4Hdr.appendChild(el('span', '', 'Overlays & Inspector'));
    this._zoomLabel = el('span', '', '1.00×');
    c4Hdr.appendChild(this._zoomLabel);
    c4.appendChild(c4Hdr);

    const toggles = el('div', 'edp-toggles');
    for (const lm of LAYER_META) {
      const btn = el('button', 'edp-tgl', lm.label);
      btn.type = 'button';
      if (this._layersState[lm.key]) btn.classList.add('is-on');
      btn.addEventListener('click', () => {
        if (this.onToggleLayer) this.onToggleLayer(lm.key);
      });
      toggles.appendChild(btn);
      this._toggleRefs[lm.key] = btn;
    }
    const resetBtn = el('button', 'edp-btn-reset', 'Reset View');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      if (this.onZoomReset) this.onZoomReset();
    });
    toggles.appendChild(resetBtn);
    c4.appendChild(toggles);

    const insp = el('div', 'edp-insp');
    const inspHead = el('div', 'edp-insp-head');
    this._inspTitle = el('span', '', 'No Entity Hovered');
    this._inspIdx = el('span', '', '');
    inspHead.appendChild(this._inspTitle);
    inspHead.appendChild(this._inspIdx);
    insp.appendChild(inspHead);

    this._inspEmpty = el('div', 'edp-insp-empty', 'Move cursor over a cell, organ, vessel, or lobe.');
    insp.appendChild(this._inspEmpty);

    this._inspList = el('div');
    insp.appendChild(this._inspList);
    c4.appendChild(insp);

    const tabs = el('div', 'edp-tabs');
    const tabNames = ['Pipeline', 'World', 'Lobes', 'Inspect'];
    this._tabBtns = [];
    for (let i = 0; i < tabNames.length; i++) {
      const tb = el('button', i === 0 ? 'edp-tab-btn active' : 'edp-tab-btn', tabNames[i]);
      tb.type = 'button';
      tb.addEventListener('click', () => this.setActiveTab(i));
      tabs.appendChild(tb);
      this._tabBtns.push(tb);
    }
    root.appendChild(tabs);

    this._cols = [c1, c2, c3, c4];
    c1.classList.add('edp-tab-active');
    root.appendChild(c1);
    root.appendChild(c2);
    root.appendChild(c3);
    root.appendChild(c4);

    // --- PlasmaScript 3-column workspace ---
    const psRoot = el('div', 'edp-ps-root is-hidden');
    this._psRoot = psRoot;

    // Left: Scripts list
    const psColLeft = el('div', 'edp-ps-col');
    const psLeftHdr = el('div', 'edp-hdr');
    psLeftHdr.appendChild(el('span', '', 'Scripts'));
    this._psSlotSummary = el('span', '', '0/0 active');
    psLeftHdr.appendChild(this._psSlotSummary);
    psColLeft.appendChild(psLeftHdr);

    this._psList = el('div', 'edp-ps-list');
    this._psEmpty = el('div', 'edp-ps-empty', 'No PlasmaScript slots available.');
    this._psList.appendChild(this._psEmpty);
    psColLeft.appendChild(this._psList);

    // Center: Editor
    const psColCenter = el('div', 'edp-ps-col');
    const psEdHdr = el('div', 'edp-ps-ed-hdr');
    this._psEdTitle = el('span', 'edp-ps-ed-title', 'Select a script');
    this._psDirtyFlag = el('span', 'edp-ps-dirty', '● edited');
    const psActions = el('div', 'edp-ps-actions');
    this._psRevertBtn = el('button', 'edp-ps-btn', 'Revert');
    this._psRevertBtn.type = 'button';
    this._psRevertBtn.disabled = true;
    this._psRevertBtn.addEventListener('click', () => this._revertSelectedScript());
    this._psApplyBtn = el('button', 'edp-ps-btn apply', 'Apply & Run');
    this._psApplyBtn.type = 'button';
    this._psApplyBtn.disabled = true;
    this._psApplyBtn.title = 'Apply & Run (Ctrl/Cmd+Enter)';
    this._psApplyBtn.addEventListener('click', () => this._applySelectedScript());
    psActions.appendChild(this._psRevertBtn);
    psActions.appendChild(this._psApplyBtn);
    psEdHdr.appendChild(this._psEdTitle);
    psEdHdr.appendChild(this._psDirtyFlag);
    psEdHdr.appendChild(psActions);
    psColCenter.appendChild(psEdHdr);

    this._psErrBanner = el('div', 'edp-ps-err-banner', '');
    psColCenter.appendChild(this._psErrBanner);

    this._psEditor = document.createElement('textarea');
    this._psEditor.className = 'edp-ps-editor';
    this._psEditor.spellcheck = false;
    this._psEditor.autocomplete = 'off';
    this._psEditor.setAttribute('autocorrect', 'off');
    this._psEditor.setAttribute('autocapitalize', 'off');
    this._psEditor.placeholder = '// Select a PlasmaScript slot on the left';
    this._psEditor.disabled = true;
    this._psEditor.addEventListener('input', () => {
      if (this._selectedSlotId === null) return;
      this._dirtySlots.add(this._selectedSlotId);
      this._draftSources.set(this._selectedSlotId, this._psEditor.value);
      this._syncEditorHeader();
    });
    this._psEditor.addEventListener('keydown', (ev) => {
      if (ev.key === 'Tab') {
        ev.preventDefault();
        const ta = this._psEditor;
        const start = ta.selectionStart ?? 0;
        const end = ta.selectionEnd ?? start;
        if (typeof ta.setRangeText === 'function') {
          ta.setRangeText('  ', start, end, 'end');
        } else {
          ta.value = `${ta.value.slice(0, start)}  ${ta.value.slice(end)}`;
          ta.selectionStart = ta.selectionEnd = start + 2;
        }
        if (this._selectedSlotId !== null) {
          this._dirtySlots.add(this._selectedSlotId);
          this._draftSources.set(this._selectedSlotId, ta.value);
          this._syncEditorHeader();
        }
      } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        this._applySelectedScript();
      }
    });
    psColCenter.appendChild(this._psEditor);

    // Right: Console
    const psColRight = el('div', 'edp-ps-col');
    const psRightHdr = el('div', 'edp-hdr');
    psRightHdr.appendChild(el('span', '', 'Console'));
    psColRight.appendChild(psRightHdr);

    const psChips = el('div', 'edp-ps-chips');
    const mkChip = (label) => {
      const c = el('div', 'edp-ps-chip');
      c.appendChild(el('span', 'edp-ps-chip-k', label));
      const v = el('span', 'edp-ps-chip-v', '0');
      c.appendChild(v);
      psChips.appendChild(c);
      return v;
    };
    this._psStepsVal = mkChip('STEPS');
    this._psFibersVal = mkChip('FIBERS');
    this._psLogsVal = mkChip('LOGS');
    psColRight.appendChild(psChips);

    this._psLogs = el('div', 'edp-ps-logs');
    this._psLogsEmpty = el('div', 'edp-ps-empty', 'No script logs yet.');
    this._psLogs.appendChild(this._psLogsEmpty);
    psColRight.appendChild(this._psLogs);

    psRoot.appendChild(psColLeft);
    psRoot.appendChild(psColCenter);
    psRoot.appendChild(psColRight);

    this._treeRoot = el('div', 'edp-tree-root is-hidden');
    if (this.ecsBridge) {
      this._explorer = new EcsWorldExplorer({
        containerEl: this._treeRoot,
        bridge: this.ecsBridge,
        accent: '#ff6b6b',
      });
    }

    shell.appendChild(root);
    shell.appendChild(this._treeRoot);
    shell.appendChild(psRoot);

    this.containerEl.innerHTML = '';
    this.containerEl.appendChild(shell);
  }

  _findSlot(slotId) {
    const slots = this._scriptStatus && Array.isArray(this._scriptStatus.slots)
      ? this._scriptStatus.slots
      : [];
    for (let i = 0; i < slots.length; i++) {
      if (Number(slots[i].id) === slotId) return slots[i];
    }
    return null;
  }

  _selectScriptSlot(slotId, { forceRead = false } = {}) {
    this._selectedSlotId = slotId;
    if (!forceRead && this._dirtySlots.has(slotId) && this._draftSources.has(slotId)) {
      this._psEditor.value = this._draftSources.get(slotId) || '';
    } else {
      const src = this.onReadScriptSource ? this.onReadScriptSource(slotId) : '';
      this._loadedSlots.add(slotId);
      this._draftSources.delete(slotId);
      this._dirtySlots.delete(slotId);
      this._psEditor.value = typeof src === 'string' ? src : '';
    }
    this._psEditor.disabled = false;
    this._psApplyBtn.disabled = false;
    this._psRevertBtn.disabled = false;
    this._syncEditorHeader();
    this._syncSlotSelectionStyles();
  }

  _revertSelectedScript() {
    if (this._selectedSlotId === null) return;
    this._selectScriptSlot(this._selectedSlotId, { forceRead: true });
  }

  _applySelectedScript() {
    if (this._selectedSlotId === null || !this.onApplyScript) return;
    const slotId = this._selectedSlotId;
    const slot = this._findSlot(slotId);
    const enabled = slot ? Boolean(slot.enabled) : true;
    const source = this._psEditor.value;
    const result = this.onApplyScript(slotId, enabled, source);
    const ok = Boolean(result && result.ok);
    const status = result && result.status ? result.status : null;
    if (status) {
      this._applyScriptStatus(status);
    } else {
      this.pollScripts(true);
    }
    const updatedSlot = this._findSlot(slotId);
    const hasErr = Boolean(updatedSlot && updatedSlot.error);
    if (ok && !hasErr) {
      this._dirtySlots.delete(slotId);
      this._draftSources.delete(slotId);
      this._loadedSlots.add(slotId);
    } else {
      this._dirtySlots.add(slotId);
      this._draftSources.set(slotId, source);
    }
    this._syncEditorHeader();
  }

  _syncSlotSelectionStyles() {
    for (const [id, ref] of this._psSlotRefs.entries()) {
      ref.row.classList.toggle('is-selected', id === this._selectedSlotId);
    }
  }

  _syncEditorHeader() {
    if (this._selectedSlotId === null) {
      this._psEdTitle.textContent = 'Select a script';
      this._psDirtyFlag.classList.remove('show');
      this._psErrBanner.classList.remove('show');
      this._psErrBanner.textContent = '';
      this._psEditor.disabled = true;
      this._psApplyBtn.disabled = true;
      this._psRevertBtn.disabled = true;
      return;
    }
    const slot = this._findSlot(this._selectedSlotId);
    const name = slot && slot.name ? String(slot.name) : `Slot #${this._selectedSlotId}`;
    this._psEdTitle.textContent = name;
    this._psDirtyFlag.classList.toggle('show', this._dirtySlots.has(this._selectedSlotId));
    const errText = slot && slot.error ? String(slot.error).trim() : '';
    if (errText) {
      this._psErrBanner.textContent = errText;
      this._psErrBanner.classList.add('show');
    } else {
      this._psErrBanner.textContent = '';
      this._psErrBanner.classList.remove('show');
    }
  }

  _ensurePsSlotRow(slotId) {
    const existing = this._psSlotRefs.get(slotId);
    if (existing) return existing;

    const row = el('div', 'edp-ps-slot');
    const main = el('div', 'edp-ps-slot-main');
    const top = el('div', 'edp-ps-slot-top');
    const errDot = el('span', 'edp-ps-err-dot');
    const nameEl = el('span', 'edp-ps-slot-name', '');
    top.appendChild(errDot);
    top.appendChild(nameEl);

    const meta = el('div', 'edp-ps-slot-meta');
    const invEl = el('span', '', 'inv 0');
    const fiberEl = el('span', 'edp-ps-fiber-pill', 'F:0');
    meta.appendChild(invEl);
    meta.appendChild(fiberEl);
    main.appendChild(top);
    main.appendChild(meta);

    const toggleBtn = el('button', 'edp-ps-toggle', 'OFF');
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const s = this._findSlot(slotId);
      const nextEnabled = !(s && s.enabled);
      if (this.onToggleScript) {
        const nextStatus = this.onToggleScript(slotId, nextEnabled);
        if (nextStatus) {
          this._applyScriptStatus(nextStatus);
        } else {
          this.pollScripts(true);
        }
      }
    });

    row.addEventListener('click', () => this._selectScriptSlot(slotId));
    row.appendChild(main);
    row.appendChild(toggleBtn);
    this._psList.appendChild(row);

    const ref = { row, nameEl, invEl, fiberEl, toggleBtn };
    this._psSlotRefs.set(slotId, ref);
    return ref;
  }

  _applyScriptStatus(status) {
    this._scriptStatus = status;
    const slots = status && Array.isArray(status.slots) ? status.slots : [];
    const logs = status && Array.isArray(status.logs) ? status.logs : [];
    const steps = status && Number.isFinite(status.steps) ? Math.round(status.steps) : 0;
    const activeFibers = status && Number.isFinite(status.activeFibers) ? Math.round(status.activeFibers) : 0;

    let enabledCount = 0;
    let errorCount = 0;
    const seenIds = new Set();

    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const id = Number(s.id);
      seenIds.add(id);
      const enabled = Boolean(s.enabled);
      const errText = s.error ? String(s.error).trim() : '';
      const inv = Number.isFinite(s.invocations) ? Math.round(s.invocations) : 0;
      const fibers = Number.isFinite(s.activeFibers) ? Math.round(s.activeFibers) : 0;
      if (enabled) enabledCount++;
      if (errText) errorCount++;

      const ref = this._ensurePsSlotRow(id);
      ref.row.style.display = '';
      ref.row.classList.toggle('has-error', Boolean(errText));
      ref.row.classList.toggle('is-selected', id === this._selectedSlotId);
      ref.row.title = errText || '';
      ref.nameEl.textContent = s.name ? String(s.name) : `Slot #${id}`;
      ref.invEl.textContent = `inv ${inv}`;
      ref.fiberEl.textContent = `F:${fibers}`;
      ref.fiberEl.style.display = fibers > 0 ? '' : 'none';
      ref.toggleBtn.textContent = enabled ? 'ON' : 'OFF';
      ref.toggleBtn.classList.toggle('is-on', enabled);
    }

    for (const [id, ref] of this._psSlotRefs.entries()) {
      if (!seenIds.has(id)) {
        ref.row.style.display = 'none';
      }
    }

    this._psEmpty.style.display = slots.length === 0 ? '' : 'none';
    this._psSlotSummary.textContent = `${enabledCount}/${slots.length} active`;
    this._modePsCount.textContent = `${enabledCount}`;
    this._modePsBadge.classList.toggle('is-live', enabledCount > 0);
    this._modePsErrDot.classList.toggle('show', errorCount > 0);
    this._modeMeta.textContent = status
      ? (errorCount > 0 ? `${errorCount} error${errorCount === 1 ? '' : 's'}` : `${activeFibers} fibers`)
      : (this._viewMode === 'script' ? 'no WASM script bindings' : '');

    if (slots.length > 0 && (this._selectedSlotId === null || !seenIds.has(this._selectedSlotId))) {
      this._selectScriptSlot(Number(slots[0].id));
    } else if (slots.length === 0 && this._selectedSlotId !== null) {
      this._selectedSlotId = null;
      this._syncEditorHeader();
    } else if (this._selectedSlotId !== null) {
      this._syncEditorHeader();
      // Keep editor synced only when user is NOT actively editing/dirty
      if (!this._dirtySlots.has(this._selectedSlotId) && !this._loadedSlots.has(this._selectedSlotId)) {
        const src = this.onReadScriptSource ? this.onReadScriptSource(this._selectedSlotId) : '';
        this._loadedSlots.add(this._selectedSlotId);
        this._psEditor.value = typeof src === 'string' ? src : '';
      }
    }

    this._psStepsVal.textContent = `${steps}`;
    this._psFibersVal.textContent = `${activeFibers}`;
    this._psLogsVal.textContent = `${logs.length}`;

    const lastLog = logs.length > 0 ? String(logs[logs.length - 1]) : '';
    if (logs.length !== this._psLogCount || lastLog !== this._psLastLogText) {
      const container = this._psLogs;
      const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 24;
      this._psLogCount = logs.length;
      this._psLastLogText = lastLog;
      while (container.firstChild) container.removeChild(container.firstChild);
      if (logs.length === 0) {
        container.appendChild(this._psLogsEmpty);
      } else {
        for (let i = 0; i < logs.length; i++) {
          container.appendChild(el('div', 'edp-ps-log-line', String(logs[i])));
        }
        if (nearBottom) {
          container.scrollTop = container.scrollHeight;
        }
      }
    }
  }

  pollScripts(force = false) {
    if (!this.onReadScriptStatus) {
      this._applyScriptStatus(null);
      return;
    }
    const now = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
    if (!force && now - this._lastScriptPollMs < SCRIPT_POLL_INTERVAL_MS) return;
    this._lastScriptPollMs = now;
    const status = this.onReadScriptStatus();
    this._applyScriptStatus(status);
  }

  _drawSparkline() {
    const ctx = this._sparkCtx;
    if (!ctx) return;
    const w = this._spark.width;
    const h = this._spark.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle 16.6ms frame-budget guide line (mapped to maxScale)
    let maxMs = 4.0;
    for (let i = 0; i < this._histCount; i++) {
      const idx = (this._histHead - this._histCount + i + SPARKLINE_SAMPLES) % SPARKLINE_SAMPLES;
      if (this._stepHist[idx] > maxMs) maxMs = this._stepHist[idx];
      if (this._renHist[idx] > maxMs) maxMs = this._renHist[idx];
    }
    maxMs = Math.max(4.0, maxMs * 1.15);

    if (maxMs >= 16.6) {
      const yBudget = h - (16.6 / maxMs) * (h - 6) - 3;
      ctx.strokeStyle = 'rgba(255, 53, 71, 0.32)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, yBudget);
      ctx.lineTo(w, yBudget);
      ctx.stroke();
    }

    const drawSeries = (buf, color) => {
      if (this._histCount < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      const dx = w / (SPARKLINE_SAMPLES - 1);
      for (let i = 0; i < this._histCount; i++) {
        const idx = (this._histHead - this._histCount + i + SPARKLINE_SAMPLES) % SPARKLINE_SAMPLES;
        const x = (SPARKLINE_SAMPLES - this._histCount + i) * dx;
        const y = h - clamp(buf[idx] / maxMs, 0, 1) * (h - 6) - 3;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    drawSeries(this._renHist, '#59e3f5');
    drawSeries(this._stepHist, '#38f29c');

    ctx.fillStyle = 'rgba(180, 146, 141, 0.65)';
    ctx.font = `600 8px ${MONO_FONT}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(`${maxMs.toFixed(1)}ms`, w - 3, 2);
  }

  _ensureLobeRow(i) {
    if (i < this._lobeRows.length) return this._lobeRows[i];
    const tr = document.createElement('tr');
    const cells = [];
    for (let c = 0; c < 8; c++) {
      const td = document.createElement('td');
      tr.appendChild(td);
      cells.push(td);
    }
    const rowObj = { tr, cells, cx: WORLD_W * 0.5, cy: WORLD_H * 0.5 };
    tr.addEventListener('click', () => {
      if (this.onFocusLobe) this.onFocusLobe(rowObj.cx, rowObj.cy);
    });
    this._lobeTbody.appendChild(tr);
    this._lobeRows.push(rowObj);
    return rowObj;
  }

  _ensureInspRow(i) {
    if (i < this._inspRows.length) return this._inspRows[i];
    const row = el('div', 'edp-insp-row');
    const k = el('span', 'edp-insp-k', '');
    const v = el('span', 'edp-insp-v', '');
    row.appendChild(k);
    row.appendChild(v);
    this._inspList.appendChild(row);
    const obj = { row, k, v };
    this._inspRows.push(obj);
    return obj;
  }

  update(sim, meta = {}) {
    if (!this.root || !sim) return;

    const now = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
    const force = Boolean(meta.force);

    // Push sparkline samples every call so short spikes aren't missed
    const wasmStepMs = Number.isFinite(meta.wasmStepMs) ? meta.wasmStepMs : 0;
    const renderMs = Number.isFinite(meta.renderMs) ? meta.renderMs : 0;
    this._stepHist[this._histHead] = wasmStepMs;
    this._renHist[this._histHead] = renderMs;
    this._histHead = (this._histHead + 1) % SPARKLINE_SAMPLES;
    if (this._histCount < SPARKLINE_SAMPLES) this._histCount++;

    if (this._viewMode === 'script') {
      this.pollScripts(force);
      return;
    }

    if (!force && now - this._lastUpdateMs < UPDATE_INTERVAL_MS) return;
    this._lastUpdateMs = now;

    const tel = sim.telemetry || [];
    const { nLobes, nVessels, nOrgans, nCells, nLinks } = simCounts(sim);

    // Col 1: Pipeline & Timing
    const mode = meta.rendererMode || 'WebGPU';
    this._modePill.textContent = mode;
    this._modePill.className = 'edp-pill';
    this._stepVal.textContent = `${wasmStepMs.toFixed(2)}ms`;
    this._renVal.textContent = `${renderMs.toFixed(2)}ms`;
    const fps = Number.isFinite(meta.fps) ? Math.round(meta.fps) : 0;
    this._fpsVal.textContent = `${fps} FPS`;
    this._drawSparkline();

    const occupiedCells = accumulateGridOccupancy(sim, _gridCountsPanel);
    const aoiVis = Math.round(tel[17] || 0);
    const relEdges = Math.round(tel[16] || 0);
    const sparseInf = Math.round(tel[18] || 0);
    const hooksFired = Math.round(tel[19] || 0);
    const snapshots = Math.round(tel[20] || 0);
    const maxSnapshots = Math.round(tel[21] || 0);
    const totalEntities = Math.round(tel[14] || (nLobes + nVessels + nOrgans + nCells));

    this._sysRefs.phys.textContent = `${nLobes}L · ${nVessels}V`;
    this._sysRefs.soa.textContent = `${totalEntities} ent`;
    this._sysRefs.grid.textContent = `${occupiedCells}c · ${aoiVis} aoi`;
    this._sysRefs.rel.textContent = `${relEdges}e · ${nLinks}l`;
    this._sysRefs.sparse.textContent = `${sparseInf} · ${hooksFired}h`;
    this._sysRefs.ring.textContent = `${snapshots}/${maxSnapshots}`;

    // Col 2: World & Entity Breakdown
    let severedCount = 0;
    const vessels = sim.vessels;
    if (vessels) {
      for (let i = 0; i < nVessels; i++) {
        if (vessels[i * STRIDE_VESSEL + 11] > 0.5) severedCount++;
      }
    }

    const rbc = Math.round(tel[7] || 0);
    const plt = Math.round(tel[8] || 0);
    const wbc = Math.round(tel[9] || 0);
    const bac = Math.round(tel[10] || 0);
    const wounds = Math.round(tel[11] || 0);
    const particles = Math.max(0, nCells - (rbc + plt + wbc + bac));

    this._tickBadge.textContent = `TICK ${Math.round(tel[0] || 0)}`;
    this._badgeRefs.ENT.textContent = `${totalEntities}`;
    this._badgeRefs.ARCH.textContent = `${Math.round(tel[15] || 0)}`;
    this._badgeRefs.EDGES.textContent = `${relEdges}`;
    this._badgeRefs.SPARSE.textContent = `${sparseInf}`;
    this._badgeRefs.HOOKS.textContent = `${hooksFired}`;
    this._badgeRefs.AOI.textContent = `${aoiVis}`;
    this._badgeRefs.SEV.textContent = `${severedCount}`;
    this._badgeRefs.CSUM.textContent = fmtHex8(tel[22] || 0);

    const bCounts = {
      lobes: nLobes,
      vessels: nVessels,
      organs: nOrgans,
      rbc,
      plt,
      wbc,
      bac,
      wounds,
      particles,
      links: nLinks,
    };
    const barMax = Math.max(1, rbc, nVessels, nOrgans, nCells, nLinks);
    for (const bm of BREAKDOWN_META) {
      const ref = this._breakdownRefs[bm.key];
      const val = bCounts[bm.key] || 0;
      ref.val.textContent = `${val}`;
      const pct = val === 0 ? 0 : clamp((Math.log1p(val) / Math.log1p(barMax)) * 100, 4, 100);
      ref.fill.style.width = `${pct.toFixed(1)}%`;
    }

    // Col 3: Per-Lobe ECS Table
    const aliveLobes = Math.round(tel[27] || 0);
    const lobes = sim.lobes;
    this._lobeSummary.textContent = `${aliveLobes}/${nLobes} alive`;
    for (let i = 0; i < nLobes; i++) {
      const o = i * STRIDE_LOBE;
      const row = this._ensureLobeRow(i);
      row.cx = lobes[o];
      row.cy = lobes[o + 1];
      const o2 = lobes[o + 4];
      const vol = lobes[o + 5];
      const infl = lobes[o + 6];
      const bp = lobes[o + 12];
      const tempC = lobes[o + 13];
      const hp = lobes[o + 14];
      const causeCode = Math.round(lobes[o + 15]);
      const dead = causeCode !== 0;

      row.tr.style.display = '';
      row.tr.className = dead ? 'is-dead' : '';
      row.cells[0].textContent = `${i}`;
      row.cells[1].textContent = dead ? deathLabel(causeCode).slice(0, 6) : 'ALIVE';
      row.cells[1].className = dead ? 'edp-st-dead' : 'edp-st-ok';
      row.cells[2].textContent = `${Math.round(clamp(hp, 0, 1) * 100)}%`;
      row.cells[3].textContent = `${Math.round(bp)}`;
      row.cells[4].textContent = `${Math.round(clamp(vol, 0, 1) * 100)}%`;
      row.cells[5].textContent = `${Math.round(clamp(o2, 0, 1) * 100)}%`;
      row.cells[6].textContent = `${fmt(tempC, 1)}°`;
      row.cells[7].textContent = `${Math.round(clamp(infl, 0, 1) * 100)}%`;
    }
    for (let i = nLobes; i < this._lobeRows.length; i++) {
      this._lobeRows[i].tr.style.display = 'none';
    }

    // Col 4: Overlays & Entity Inspector
    const camZoom = Number.isFinite(meta.camZoom) ? meta.camZoom : 1;
    this._zoomLabel.textContent = `${camZoom.toFixed(2)}×`;

    if (meta.layers) {
      this._layersState = meta.layers;
      for (const lm of LAYER_META) {
        this._toggleRefs[lm.key].classList.toggle('is-on', Boolean(meta.layers[lm.key]));
      }
    }

    const hovered = meta.hoveredEntity || null;
    if (!hovered) {
      this._inspTitle.textContent = 'No Entity Hovered';
      this._inspTitle.style.color = '#9e7e79';
      this._inspIdx.textContent = '';
      this._inspEmpty.style.display = '';
      this._inspList.style.display = 'none';
    } else {
      this._inspTitle.textContent = hovered.kindLabel;
      this._inspTitle.style.color = hovered.color || '#59e3f5';
      this._inspIdx.textContent = `#${hovered.index}`;
      this._inspEmpty.style.display = 'none';
      this._inspList.style.display = '';
      const fields = hovered.fields || [];
      for (let i = 0; i < fields.length; i++) {
        const r = this._ensureInspRow(i);
        r.row.style.display = '';
        r.k.textContent = fields[i][0];
        r.v.textContent = fields[i][1];
      }
      for (let i = fields.length; i < this._inspRows.length; i++) {
        this._inspRows[i].row.style.display = 'none';
      }
    }
  }

  destroy() {
    if (this._explorer) {
      try { this._explorer.dispose(); } catch {}
      this._explorer = null;
    }
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
    this.root = null;
    this._lobeRows = [];
    this._inspRows = [];
    this._psSlotRefs.clear();
    this._dirtySlots.clear();
    this._draftSources.clear();
    this._loadedSlots.clear();
    this._sparkCtx = null;
  }
}
