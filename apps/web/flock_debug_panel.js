// Flock 3D — Flat, edge-to-edge resizable monospace ECS & PlasmaScript debug panel
// Matches examples/flock/sim.blood ABI_VERSION = 1 float strides:

import { EcsWorldExplorer } from './ecs_explorer.js';
//   BIRD_STRIDE = 12: [px, py, pz, scale, fx, fy, fz, bank, wing_phase, wing_amp, state, tint]
//   TELEMETRY_LEN >= 16: [tick, count, flying, perched, burst, mode, hawk_on, hx, hy, hz, hvx, hvy, hvz, cx, cy, cz]

const BIRD_STRIDE = 12;
const FISH_STRIDE = 8;
const SPARKLINE_SAMPLES = 96;
const MONO_FONT = '"OpenMono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

const STATE_NAMES = ['FLYING', 'PERCHED', 'BURST'];

const CUE_COLORS = Object.freeze({
  CHIRP: '#f1b486',
  SQUAWK: '#ff7c7c',
  TRILL: '#c8b6ff',
  WHOOSH: '#7ee8df',
  HAWK: '#ffd166',
  PLOP: '#7cc7ff',
  SPLASH: '#a8ecff',
});

const FISHER_STATES = ['PREP_BAIT', 'TOSS_BREAD', 'CAST', 'WAIT', 'BITE', 'REEL', 'PLACE'];

const EXPLORER_SCHEMAS = Object.freeze({
  bird: [
    ['entity', 'ENTITY'],
    ['archetype', 'ARCHETYPE'],
    ['state', 'STATE'],
    ['pos', 'POS (x, y, z)'],
    ['fwd', 'VEL FWD (x, y, z)'],
    ['bank', 'BANK'],
    ['wingPhase', 'WING PHASE'],
    ['wingAmp', 'WING AMP'],
    ['scale', 'SCALE'],
    ['tint', 'TINT'],
  ],
  hawk: [
    ['entity', 'ENTITY'],
    ['control', 'CONTROL'],
    ['pos', 'POS (x, y, z)'],
    ['vel', 'VEL (x, y, z)'],
    ['speed', 'SPEED'],
    ['altitude', 'ALTITUDE'],
    ['diveTuck', 'DIVE TUCK'],
    ['bank', 'BANK'],
  ],
  fish: [
    ['entity', 'ENTITY'],
    ['archetype', 'ARCHETYPE'],
    ['state', 'STATE'],
    ['pos', 'POS (x, y, z)'],
    ['heading', 'HEADING (x, z)'],
    ['phase', 'TAIL PHASE'],
    ['scale', 'SCALE'],
    ['distBobber', 'DIST BOBBER'],
  ],
  bread: [
    ['entity', 'ENTITY'],
    ['state', 'STATE'],
    ['pos', 'POS (x, y, z)'],
    ['scale', 'SCALE'],
    ['distBobber', 'DIST BOBBER'],
    ['nearbyFish', 'NEARBY FISH'],
  ],
  fisher: [
    ['entity', 'ENTITY'],
    ['state', 'STATE'],
    ['timer', 'STATE TIMER'],
    ['caught', 'CAUGHT'],
    ['rodBend', 'ROD BEND'],
    ['armPose', 'ARM POSE'],
    ['baitOut', 'BAIT OUT'],
    ['bobber', 'BOBBER'],
    ['splash', 'SPLASH PULSE'],
  ],
  bobber: [
    ['entity', 'ENTITY'],
    ['state', 'STATE'],
    ['pos', 'POS (x, y, z)'],
    ['fisher', 'FISHER'],
    ['splash', 'SPLASH PULSE'],
    ['nearestFish', 'NEAREST FISH'],
  ],
  tree: [
    ['entity', 'ENTITY'],
    ['archetype', 'ARCHETYPE'],
    ['rootPos', 'ROOT POS'],
    ['segments', 'SEGMENTS'],
    ['canopyTop', 'CANOPY TOP'],
    ['perched', 'PERCHED BIRDS'],
  ],
  island: [
    ['entity', 'ENTITY'],
    ['hitPos', 'HIT POS'],
    ['elevation', 'ELEVATION'],
    ['footprint', 'FOOTPRINT'],
    ['trees', 'TREES'],
    ['reeds', 'REEDS'],
  ],
  lake: [
    ['entity', 'ENTITY'],
    ['hitPos', 'HIT POS'],
    ['distBoat', 'DIST BOAT'],
    ['distBobber', 'DIST BOBBER'],
    ['fishCount', 'FISH COUNT'],
    ['activeBread', 'ACTIVE BREAD'],
    ['caught', 'CAUGHT'],
  ],
});

const TYPE_BADGE_COLORS = Object.freeze({
  bird: '#f1b486',
  hawk: '#ffd166',
  fish: '#7cc7ff',
  bread: '#e6b873',
  fisher: '#ffb48a',
  bobber: '#ff7c7c',
  tree: '#96e6b3',
  island: '#d4a373',
  lake: '#88d4f7',
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function fmt(v, digits = 2) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(digits) : '0.00';
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function injectStylesOnce() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('flock-dp-styles')) return;
  const style = document.createElement('style');
  style.id = 'flock-dp-styles';
  style.textContent = `
    .fdp-shell {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      height: var(--debug-h, 268px);
      min-height: 150px;
      max-height: 76vh;
      display: flex;
      flex-direction: column;
      background: rgba(18, 10, 16, 0.96);
      color: #faf0e6;
      border-top: 1px solid rgba(248, 206, 174, 0.28);
      border-radius: 0;
      font-family: ${MONO_FONT};
      font-size: 10px;
      z-index: 40;
      box-sizing: border-box;
      user-select: text;
      -webkit-user-select: text;
    }
    .fdp-shell.is-embedded {
      position: relative;
      left: auto;
      right: auto;
      bottom: auto;
      width: 100%;
      height: 100%;
      min-height: 0;
      max-height: none;
      border-top: none;
      z-index: auto;
    }
    .fdp-shell.is-hidden {
      display: none;
    }
    .fdp-shell *, .fdp-shell *::before, .fdp-shell *::after {
      box-sizing: border-box;
      border-radius: 0;
    }
    .fdp-resize {
      position: absolute;
      top: -4px;
      left: 0;
      right: 0;
      height: 8px;
      cursor: ns-resize;
      z-index: 2;
    }
    .fdp-resize:hover::after {
      content: '';
      position: absolute;
      left: 0;
      right: 0;
      top: 3px;
      height: 2px;
      background: rgba(241, 180, 134, 0.55);
    }
    .fdp-modebar {
      display: flex;
      align-items: center;
      gap: 0;
      flex: 0 0 26px;
      height: 26px;
      padding: 0 8px 0 0;
      border-bottom: 1px solid rgba(248, 206, 174, 0.16);
      background: #140b12;
      user-select: none;
      -webkit-user-select: none;
    }
    .fdp-mode-btn {
      appearance: none;
      border: none;
      border-right: 1px solid rgba(248, 206, 174, 0.12);
      border-bottom: 2px solid transparent;
      background: transparent;
      color: rgba(250, 240, 230, 0.58);
      font-family: inherit;
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      padding: 0 12px;
      height: 100%;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .fdp-mode-btn:hover {
      color: #faf0e6;
      background: rgba(248, 206, 174, 0.05);
    }
    .fdp-mode-btn.active {
      color: #ffe7cf;
      border-bottom-color: #f1b486;
      background: rgba(241, 180, 134, 0.08);
    }
    .fdp-mode-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 8.5px;
      color: rgba(250, 240, 230, 0.52);
    }
    .fdp-mode-badge.is-live {
      color: #f1b486;
    }
    .fdp-err-dot {
      display: none;
      width: 5px;
      height: 5px;
      background: #ff6b6b;
    }
    .fdp-err-dot.show {
      display: inline-block;
    }
    .fdp-mode-meta {
      margin-left: auto;
      font-size: 9px;
      color: rgba(250, 240, 230, 0.52);
      padding-right: 10px;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .fdp-close-btn {
      appearance: none;
      border: none;
      border-left: 1px solid rgba(248, 206, 174, 0.14);
      background: transparent;
      color: rgba(250, 240, 230, 0.62);
      font-family: inherit;
      font-size: 13px;
      line-height: 1;
      width: 28px;
      height: 100%;
      cursor: pointer;
    }
    .fdp-close-btn:hover {
      color: #fff;
      background: rgba(255, 107, 107, 0.16);
    }
    .fdp-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: 1.05fr 1.15fr 0.95fr;
      overflow: hidden;
    }
    .fdp-grid.is-hidden,
    .fdp-tree-root.is-hidden {
      display: none;
    }
    .fdp-tree-root {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .fdp-ps-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(190px, 0.72fr) minmax(280px, 1.5fr) minmax(210px, 0.85fr);
      overflow: hidden;
    }
    .fdp-ps-grid.is-hidden {
      display: none;
    }
    .fdp-col {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 8px 10px;
      border-right: 1px solid rgba(248, 206, 174, 0.14);
      overflow: hidden;
    }
    .fdp-col:last-child {
      border-right: none;
    }
    .fdp-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 6px;
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: rgba(241, 180, 134, 0.78);
      flex: 0 0 auto;
    }
    .fdp-sub-hdr {
      margin-top: 6px;
      padding-top: 5px;
      border-top: 1px solid rgba(248, 206, 174, 0.12);
    }
    .fdp-kv-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 4px 8px;
      padding-bottom: 6px;
      border-bottom: 1px solid rgba(248, 206, 174, 0.12);
      flex: 0 0 auto;
    }
    .fdp-kv {
      display: flex;
      flex-direction: column;
      min-width: 0;
      font-variant-numeric: tabular-nums;
    }
    .fdp-k {
      font-size: 7.5px;
      letter-spacing: 0.06em;
      color: rgba(250, 240, 230, 0.48);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .fdp-v {
      font-size: 10px;
      font-weight: 700;
      color: #faf0e6;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .fdp-v.accent { color: #f1b486; }
    .fdp-v.good { color: #96e6b3; }
    .fdp-bars {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4px 10px;
      padding: 6px 0;
      border-bottom: 1px solid rgba(248, 206, 174, 0.12);
      flex: 0 0 auto;
    }
    .fdp-bar-row {
      display: grid;
      grid-template-columns: 52px 1fr 34px;
      align-items: center;
      gap: 5px;
      font-size: 8.5px;
      font-variant-numeric: tabular-nums;
    }
    .fdp-bar-lbl {
      color: rgba(250, 240, 230, 0.7);
      white-space: nowrap;
    }
    .fdp-bar-track {
      height: 4px;
      background: rgba(248, 206, 174, 0.1);
      overflow: hidden;
    }
    .fdp-bar-fill {
      height: 100%;
      width: 0%;
      transition: width 70ms linear;
    }
    .fdp-bar-val {
      text-align: right;
      color: #faf0e6;
    }
    .fdp-spark-wrap {
      flex: 1 1 auto;
      min-height: 34px;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
      padding-top: 4px;
    }
    .fdp-spark {
      width: 100%;
      height: 40px;
      display: block;
      background: rgba(241, 180, 134, 0.03);
      border-bottom: 1px solid rgba(248, 206, 174, 0.14);
    }
    .fdp-cues-list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.5px;
      font-variant-numeric: tabular-nums;
    }
    .fdp-cue-row {
      display: grid;
      grid-template-columns: 52px 46px 1fr 48px 42px;
      align-items: center;
      gap: 6px;
      padding: 1.5px 0;
      border-bottom: 1px solid rgba(248, 206, 174, 0.06);
      color: rgba(250, 240, 230, 0.82);
    }
    .fdp-cue-kind {
      font-weight: 700;
      letter-spacing: 0.04em;
    }
    .fdp-cue-empty {
      color: rgba(250, 240, 230, 0.42);
      font-style: italic;
      padding-top: 4px;
    }
    .fdp-insp-actions {
      display: inline-flex;
      gap: 4px;
    }
    .fdp-hdr-left {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .fdp-type-badge {
      padding: 1px 4px;
      font-size: 7.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      border: 1px solid rgba(241, 180, 134, 0.45);
      color: #f1b486;
      background: rgba(241, 180, 134, 0.08);
      text-transform: uppercase;
      white-space: nowrap;
    }
    .fdp-btn {
      appearance: none;
      border: 1px solid rgba(248, 206, 174, 0.22);
      background: transparent;
      color: rgba(250, 240, 230, 0.82);
      font-family: inherit;
      font-size: 8.5px;
      font-weight: 700;
      padding: 2px 6px;
      cursor: pointer;
    }
    .fdp-btn:hover:not(:disabled) {
      border-color: rgba(241, 180, 134, 0.6);
      background: rgba(241, 180, 134, 0.14);
      color: #fff;
    }
    .fdp-btn:disabled {
      opacity: 0.42;
      cursor: default;
    }
    .fdp-btn.apply {
      border-color: rgba(241, 180, 134, 0.55);
      color: #ffe3c8;
      background: rgba(241, 180, 134, 0.1);
    }
    .fdp-insp-body {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-variant-numeric: tabular-nums;
    }
    .fdp-insp-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      padding: 1.5px 0;
      border-bottom: 1px solid rgba(248, 206, 174, 0.06);
      font-size: 9px;
    }
    .fdp-insp-k {
      color: rgba(250, 240, 230, 0.52);
    }
    .fdp-insp-v {
      color: #faf0e6;
      text-align: right;
    }
    .fdp-ps-list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 0;
    }
    .fdp-ps-slot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px 6px;
      border-bottom: 1px solid rgba(248, 206, 174, 0.09);
      cursor: pointer;
    }
    .fdp-ps-slot:hover {
      background: rgba(248, 206, 174, 0.05);
    }
    .fdp-ps-slot.is-selected {
      background: rgba(241, 180, 134, 0.12);
      border-left: 2px solid #f1b486;
      padding-left: 4px;
    }
    .fdp-ps-slot.has-error .fdp-err-dot {
      display: inline-block;
    }
    .fdp-ps-slot-main {
      min-width: 0;
      flex: 1 1 auto;
    }
    .fdp-ps-slot-top {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 9.5px;
      font-weight: 700;
      color: #faf0e6;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .fdp-ps-slot-meta {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 8px;
      color: rgba(250, 240, 230, 0.5);
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
    }
    .fdp-ps-fiber-pill {
      color: #f1b486;
      font-weight: 700;
    }
    .fdp-ps-toggle {
      appearance: none;
      border: 1px solid rgba(248, 206, 174, 0.24);
      background: transparent;
      color: rgba(250, 240, 230, 0.62);
      font-family: inherit;
      font-size: 8px;
      font-weight: 700;
      padding: 2px 6px;
      cursor: pointer;
      flex: 0 0 auto;
    }
    .fdp-ps-toggle.is-on {
      border-color: rgba(150, 230, 179, 0.55);
      background: rgba(150, 230, 179, 0.14);
      color: #c5f7d6;
    }
    .fdp-ps-ed-hdr {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 5px;
      flex: 0 0 auto;
    }
    .fdp-ps-ed-title {
      font-size: 9.5px;
      font-weight: 700;
      color: #faf0e6;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .fdp-ps-dirty {
      display: none;
      font-size: 8.5px;
      color: #f1b486;
      font-weight: 700;
    }
    .fdp-ps-dirty.show {
      display: inline;
    }
    .fdp-ps-actions {
      margin-left: auto;
      display: inline-flex;
      gap: 5px;
    }
    .fdp-ps-err-banner {
      display: none;
      padding: 4px 6px;
      margin-bottom: 5px;
      border-left: 2px solid #ff6b6b;
      background: rgba(255, 107, 107, 0.12);
      color: #ffd0d0;
      font-size: 8.5px;
      white-space: pre-wrap;
      word-break: break-word;
      flex: 0 0 auto;
    }
    .fdp-ps-err-banner.show {
      display: block;
    }
    .fdp-ps-editor {
      flex: 1 1 auto;
      min-height: 68px;
      width: 100%;
      resize: none;
      padding: 6px 8px;
      border: 1px solid rgba(248, 206, 174, 0.16);
      background: #0e070c;
      color: #faf0e6;
      font-family: ${MONO_FONT};
      font-size: 10px;
      line-height: 1.45;
      tab-size: 2;
      outline: none;
    }
    .fdp-ps-editor:focus {
      border-color: rgba(241, 180, 134, 0.62);
    }
    .fdp-ps-editor:disabled {
      opacity: 0.45;
    }
    .fdp-ps-chips {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 0;
      margin-bottom: 6px;
      padding-bottom: 5px;
      border-bottom: 1px solid rgba(248, 206, 174, 0.14);
      flex: 0 0 auto;
    }
    .fdp-ps-chip {
      display: flex;
      flex-direction: column;
      font-variant-numeric: tabular-nums;
      min-width: 0;
    }
    .fdp-ps-chip-k {
      font-size: 7.5px;
      letter-spacing: 0.06em;
      color: rgba(250, 240, 230, 0.48);
    }
    .fdp-ps-chip-v {
      font-size: 9.5px;
      font-weight: 700;
      color: #faf0e6;
    }
    .fdp-ps-logs {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.5px;
      line-height: 1.35;
    }
    .fdp-ps-log-line {
      color: rgba(250, 240, 230, 0.78);
      white-space: pre-wrap;
      word-break: break-word;
      border-bottom: 1px solid rgba(248, 206, 174, 0.06);
      padding-bottom: 1px;
    }
    .fdp-ps-empty {
      color: rgba(250, 240, 230, 0.42);
      font-style: italic;
      font-size: 8.5px;
      padding-top: 6px;
    }
    @media (max-width: 980px) {
      .fdp-grid,
      .fdp-ps-grid {
        grid-template-columns: 1fr 1fr;
        overflow-y: auto;
      }
      .fdp-col:nth-child(3) {
        grid-column: 1 / -1;
        border-right: none;
        border-top: 1px solid rgba(248, 206, 174, 0.14);
        min-height: 110px;
      }
    }
    @media (max-width: 680px) {
      .fdp-grid,
      .fdp-ps-grid {
        display: flex;
        flex-direction: column;
        overflow-y: auto;
      }
      .fdp-col {
        border-right: none;
        border-bottom: 1px solid rgba(248, 206, 174, 0.14);
        flex: 0 0 auto;
      }
      .fdp-ps-editor {
        min-height: 120px;
      }
    }
  `;
  document.head.appendChild(style);
}

export class FlockDebugPanel {
  /**
   * @param {{
   *   containerEl?: HTMLElement | null,
   *   onScriptToggle?: ((slotId: number, enabled: boolean) => any) | null,
   *   onScriptUpsert?: ((slotId: number, enabled: boolean, source: string) => any) | null,
   *   onScriptReadSource?: ((slotId: number) => string) | null,
   *   onRequestStatus?: (() => any) | null,
   *   onSelectionChange?: ((sel: any) => void) | null,
   *   onClose?: (() => void) | null,
   *   onResize?: ((height: number) => void) | null,
   * }} [options]
   */
  constructor({
    containerEl = null,
    onScriptToggle = null,
    onScriptUpsert = null,
    onScriptReadSource = null,
    onRequestStatus = null,
    onSelectionChange = null,
    onClose = null,
    onResize = null,
    ecsBridge = null,
  } = {}) {
    this.containerEl = containerEl || (typeof document !== 'undefined' ? document.body : null);
    this.onScriptToggle = typeof onScriptToggle === 'function' ? onScriptToggle : null;
    this.onScriptUpsert = typeof onScriptUpsert === 'function' ? onScriptUpsert : null;
    this.onScriptReadSource = typeof onScriptReadSource === 'function' ? onScriptReadSource : null;
    this.onRequestStatus = typeof onRequestStatus === 'function' ? onRequestStatus : null;
    this.onSelectionChange = typeof onSelectionChange === 'function' ? onSelectionChange : null;
    this.onClose = typeof onClose === 'function' ? onClose : null;
    this.onResize = typeof onResize === 'function' ? onResize : null;
    this.ecsBridge = ecsBridge || null;
    this._explorer = null;

    this._open = false;
    this._viewMode = 'ecs'; // 'ecs' | 'script'
    this._height = 248;
    this._resizing = false;
    this._resizeStartY = 0;
    this._resizeStartH = 248;

    this._ecsHist = new Float32Array(SPARKLINE_SAMPLES);
    this._histHead = 0;
    this._histCount = 0;

    this._selection = null; // null = auto-nearest bird
    this._activeSchemaType = '';
    this._lastBirdCount = 0;
    this._lastFishData = null;
    this._lastFishCount = 0;
    this._lastTreeCount = 0;
    this._lastHawkActive = false;
    this._lastNearestIdx = 0;
    this._lastCueSig = '';

    this._scriptStatus = null;
    this._selectedSlotId = null;
    this._dirtySlots = new Set();
    this._draftSources = new Map();
    this._psSlotRefs = new Map();
    this._psLogCount = -1;
    this._psLastLogText = '';

    this._summaryRefs = {};
    this._barRefs = {};
    this._paramRefs = {};
    this._inspRefs = {};

    this._onPointerMove = (ev) => this._handleResizeMove(ev);
    this._onPointerUp = () => this._handleResizeEnd();

    injectStylesOnce();
    this._mount();
  }

  _mount() {
    if (!this.containerEl || typeof document === 'undefined') return;

    const isEmbedded = Boolean(typeof document !== 'undefined' && this.containerEl && this.containerEl !== document.body);
    const shell = el('div', isEmbedded ? 'fdp-shell is-embedded is-hidden' : 'fdp-shell is-hidden');
    this._shell = shell;

    const resizeHandle = el('div', 'fdp-resize');
    resizeHandle.addEventListener('pointerdown', (ev) => {
      this._resizing = true;
      this._resizeStartY = ev.clientY;
      this._resizeStartH = shell.getBoundingClientRect().height || this._height;
      window.addEventListener('pointermove', this._onPointerMove);
      window.addEventListener('pointerup', this._onPointerUp);
      ev.preventDefault();
    });
    shell.appendChild(resizeHandle);

    // Compact top mode bar
    const modebar = el('div', 'fdp-modebar');
    this._modeEcsBtn = el('button', 'fdp-mode-btn active', 'ECS');
    this._modeEcsBtn.type = 'button';
    this._modeEcsBtn.addEventListener('click', () => this.setViewMode('ecs'));

    this._modeTreeBtn = el('button', 'fdp-mode-btn', 'World Tree');
    this._modeTreeBtn.type = 'button';
    this._modeTreeBtn.addEventListener('click', () => this.setViewMode('tree'));

    this._modePsBtn = el('button', 'fdp-mode-btn');
    this._modePsBtn.type = 'button';
    this._modePsBtn.appendChild(el('span', '', 'PlasmaScript'));
    this._modePsBadge = el('span', 'fdp-mode-badge');
    this._modePsCount = el('span', '', '0');
    this._modePsErrDot = el('span', 'fdp-err-dot');
    this._modePsBadge.appendChild(this._modePsCount);
    this._modePsBadge.appendChild(this._modePsErrDot);
    this._modePsBtn.appendChild(this._modePsBadge);
    this._modePsBtn.addEventListener('click', () => this.setViewMode('script'));

    this._modeMeta = el('span', 'fdp-mode-meta', '');
    const closeBtn = el('button', 'fdp-close-btn', '×');
    closeBtn.type = 'button';
    closeBtn.title = 'Close Debug Panel';
    closeBtn.addEventListener('click', () => {
      this.setOpen(false);
      if (this.onClose) this.onClose();
    });

    modebar.appendChild(this._modeEcsBtn);
    modebar.appendChild(this._modeTreeBtn);
    modebar.appendChild(this._modePsBtn);
    modebar.appendChild(this._modeMeta);
    modebar.appendChild(closeBtn);
    shell.appendChild(modebar);

    // ── ECS Tab (3 columns) ────────────────────────────────────────────────
    const ecsGrid = el('div', 'fdp-grid');
    this._ecsGrid = ecsGrid;

    // Col 1: World & Spatial Hash + state breakdown bars + ECS MS sparkline
    const c1 = el('div', 'fdp-col');
    const c1Hdr = el('div', 'fdp-hdr');
    c1Hdr.appendChild(el('span', '', 'World & Spatial Hash'));
    this._c1ModeLbl = el('span', '', 'MURMUR');
    c1Hdr.appendChild(this._c1ModeLbl);
    c1.appendChild(c1Hdr);

    const summaryGrid = el('div', 'fdp-kv-grid');
    const summaryKeys = [
      ['tick', 'TICK'],
      ['entities', 'ENTITIES'],
      ['archetypes', 'ARCHETYPES'],
      ['birds', 'BIRDS'],
      ['treeSegs', 'TREE SEGS'],
      ['roostTwigs', 'ROOST TWIGS'],
      ['activeBuckets', 'ACTIVE BUCKETS'],
      ['ecsMs', 'ECS MS'],
      ['fisherState', 'FISHER'],
      ['fishCaught', 'CAUGHT'],
    ];
    for (const [key, label] of summaryKeys) {
      const box = el('div', 'fdp-kv');
      box.appendChild(el('span', 'fdp-k', label));
      const v = el('span', key === 'ecsMs' ? 'fdp-v good' : 'fdp-v', '—');
      box.appendChild(v);
      summaryGrid.appendChild(box);
      this._summaryRefs[key] = v;
    }
    c1.appendChild(summaryGrid);

    const bars = el('div', 'fdp-bars');
    const barMeta = [
      ['flying', 'Flying', '#f1b486'],
      ['burst', 'Bursting', '#ff8c7a'],
      ['perched', 'Perched', '#c8b6ff'],
      ['hawk', 'Hawk', '#ffd166'],
    ];
    for (const [key, label, color] of barMeta) {
      const row = el('div', 'fdp-bar-row');
      row.appendChild(el('span', 'fdp-bar-lbl', label));
      const track = el('div', 'fdp-bar-track');
      const fill = el('div', 'fdp-bar-fill');
      fill.style.background = color;
      track.appendChild(fill);
      const val = el('span', 'fdp-bar-val', '0');
      row.appendChild(track);
      row.appendChild(val);
      bars.appendChild(row);
      this._barRefs[key] = { fill, val };
    }
    c1.appendChild(bars);

    const sparkWrap = el('div', 'fdp-spark-wrap');
    this._spark = document.createElement('canvas');
    this._spark.className = 'fdp-spark';
    this._spark.width = 260;
    this._spark.height = 40;
    this._sparkCtx = typeof this._spark.getContext === 'function' ? this._spark.getContext('2d') : null;
    sparkWrap.appendChild(this._spark);
    c1.appendChild(sparkWrap);

    // Col 2: Flock Tuning & Audio Parameters + Recent ECS Audio Cues
    const c2 = el('div', 'fdp-col');
    const c2Hdr = el('div', 'fdp-hdr');
    c2Hdr.appendChild(el('span', '', 'Tuning & Audio Params'));
    this._c2Centroid = el('span', '', 'cx 0.0 cy 0.0 cz 0.0');
    c2Hdr.appendChild(this._c2Centroid);
    c2.appendChild(c2Hdr);

    const paramGrid = el('div', 'fdp-kv-grid');
    const paramKeys = [
      ['sep', 'SEP'],
      ['align', 'ALIGN'],
      ['coh', 'COH'],
      ['speed', 'SPEED'],
      ['chirpPitch', 'CHIRP PITCH'],
      ['chirpRate', 'CHIRP RATE'],
      ['wingVol', 'WING VOL'],
      ['callGain', 'CALL GAIN'],
    ];
    for (const [key, label] of paramKeys) {
      const box = el('div', 'fdp-kv');
      box.appendChild(el('span', 'fdp-k', label));
      const v = el('span', 'fdp-v accent', '—');
      box.appendChild(v);
      paramGrid.appendChild(box);
      this._paramRefs[key] = v;
    }
    c2.appendChild(paramGrid);

    const cuesHdr = el('div', 'fdp-hdr fdp-sub-hdr');
    cuesHdr.appendChild(el('span', '', 'Recent ECS Audio Cues'));
    this._cuesCount = el('span', '', '0');
    cuesHdr.appendChild(this._cuesCount);
    c2.appendChild(cuesHdr);

    this._cuesList = el('div', 'fdp-cues-list');
    this._cuesEmpty = el('div', 'fdp-cue-empty', 'No audio cues emitted yet.');
    this._cuesList.appendChild(this._cuesEmpty);
    c2.appendChild(this._cuesList);

    // Col 3: Live ECS Entity Explorer
    const c3 = el('div', 'fdp-col');
    const c3Hdr = el('div', 'fdp-hdr');
    const c3Left = el('div', 'fdp-hdr-left');
    c3Left.appendChild(el('span', '', 'ECS Entity Explorer'));
    this._inspTypeBadge = el('span', 'fdp-type-badge', 'BIRD');
    c3Left.appendChild(this._inspTypeBadge);
    c3Hdr.appendChild(c3Left);
    const inspBtns = el('div', 'fdp-insp-actions');
    const prevBtn = el('button', 'fdp-btn', 'Prev');
    prevBtn.type = 'button';
    prevBtn.addEventListener('click', () => this._stepSelection(-1));
    const nextBtn = el('button', 'fdp-btn', 'Next');
    nextBtn.type = 'button';
    nextBtn.addEventListener('click', () => this._stepSelection(1));
    const autoBtn = el('button', 'fdp-btn', 'Auto');
    autoBtn.type = 'button';
    autoBtn.title = 'Track nearest bird automatically';
    autoBtn.addEventListener('click', () => {
      this._selection = null;
      if (this.onSelectionChange) this.onSelectionChange(null);
    });
    inspBtns.appendChild(prevBtn);
    inspBtns.appendChild(nextBtn);
    inspBtns.appendChild(autoBtn);
    c3Hdr.appendChild(inspBtns);
    c3.appendChild(c3Hdr);

    this._inspBody = el('div', 'fdp-insp-body');
    this._ensureExplorerSchema('bird');
    c3.appendChild(this._inspBody);

    ecsGrid.appendChild(c1);
    ecsGrid.appendChild(c2);
    ecsGrid.appendChild(c3);
    shell.appendChild(ecsGrid);

    // ── PlasmaScript Tab (3 columns) ───────────────────────────────────────
    const psGrid = el('div', 'fdp-ps-grid is-hidden');
    this._psGrid = psGrid;

    // Left: Scripts list
    const psLeft = el('div', 'fdp-col');
    const psLeftHdr = el('div', 'fdp-hdr');
    psLeftHdr.appendChild(el('span', '', 'Scripts'));
    this._psSlotSummary = el('span', '', '0/0 active');
    psLeftHdr.appendChild(this._psSlotSummary);
    psLeft.appendChild(psLeftHdr);

    this._psList = el('div', 'fdp-ps-list');
    this._psEmpty = el('div', 'fdp-ps-empty', 'No PlasmaScript slots available.');
    this._psList.appendChild(this._psEmpty);
    psLeft.appendChild(this._psList);

    // Center: Editor
    const psCenter = el('div', 'fdp-col');
    const psEdHdr = el('div', 'fdp-ps-ed-hdr');
    this._psEdTitle = el('span', 'fdp-ps-ed-title', 'Select a script');
    this._psDirtyFlag = el('span', 'fdp-ps-dirty', '● edited');
    const psActions = el('div', 'fdp-ps-actions');

    this._psRevertBtn = el('button', 'fdp-btn', 'Revert');
    this._psRevertBtn.type = 'button';
    this._psRevertBtn.disabled = true;
    this._psRevertBtn.addEventListener('click', () => this._revertSelectedScript());

    this._psApplyBtn = el('button', 'fdp-btn apply', 'Apply & Run');
    this._psApplyBtn.type = 'button';
    this._psApplyBtn.disabled = true;
    this._psApplyBtn.title = 'Apply & Run (Ctrl/Cmd+Enter)';
    this._psApplyBtn.addEventListener('click', () => this._applySelectedScript());

    psActions.appendChild(this._psRevertBtn);
    psActions.appendChild(this._psApplyBtn);
    psEdHdr.appendChild(this._psEdTitle);
    psEdHdr.appendChild(this._psDirtyFlag);
    psEdHdr.appendChild(psActions);
    psCenter.appendChild(psEdHdr);

    this._psErrBanner = el('div', 'fdp-ps-err-banner', '');
    psCenter.appendChild(this._psErrBanner);

    this._psEditor = document.createElement('textarea');
    this._psEditor.className = 'fdp-ps-editor';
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
    psCenter.appendChild(this._psEditor);

    // Right: Console
    const psRight = el('div', 'fdp-col');
    const psRightHdr = el('div', 'fdp-hdr');
    psRightHdr.appendChild(el('span', '', 'Console'));
    psRight.appendChild(psRightHdr);

    const psChips = el('div', 'fdp-ps-chips');
    const mkChip = (label) => {
      const c = el('div', 'fdp-ps-chip');
      c.appendChild(el('span', 'fdp-ps-chip-k', label));
      const v = el('span', 'fdp-ps-chip-v', '0');
      c.appendChild(v);
      psChips.appendChild(c);
      return v;
    };
    this._psStepsVal = mkChip('STEPS');
    this._psFibersVal = mkChip('FIBERS');
    this._psLogsVal = mkChip('LOGS');
    psRight.appendChild(psChips);

    this._psLogs = el('div', 'fdp-ps-logs');
    this._psLogsEmpty = el('div', 'fdp-ps-empty', 'No script logs yet.');
    this._psLogs.appendChild(this._psLogsEmpty);
    psRight.appendChild(this._psLogs);

    psGrid.appendChild(psLeft);
    psGrid.appendChild(psCenter);
    psGrid.appendChild(psRight);
    this._treeRoot = el('div', 'fdp-tree-root is-hidden');
    if (this.ecsBridge) {
      this._explorer = new EcsWorldExplorer({
        containerEl: this._treeRoot,
        bridge: this.ecsBridge,
        accent: '#f0a367',
      });
    }
    shell.appendChild(this._treeRoot);
    shell.appendChild(psGrid);

    this.containerEl.appendChild(shell);
  }

  _handleResizeMove(ev) {
    if (!this._resizing || !this._shell) return;
    const dy = this._resizeStartY - ev.clientY;
    const maxH = typeof window !== 'undefined' ? Math.max(220, Math.floor(window.innerHeight * 0.76)) : 600;
    const nextH = Math.round(clamp(this._resizeStartH + dy, 150, maxH));
    this._height = nextH;
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.style.setProperty('--debug-h', `${nextH}px`);
    }
    if (this.onResize) this.onResize(nextH);
  }

  _handleResizeEnd() {
    if (!this._resizing) return;
    this._resizing = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', this._onPointerMove);
      window.removeEventListener('pointerup', this._onPointerUp);
    }
  }

  _ensureExplorerSchema(type) {
    const key = EXPLORER_SCHEMAS[type] ? type : 'bird';
    if (this._activeSchemaType === key) return;
    this._activeSchemaType = key;
    const body = this._inspBody;
    if (body) {
      while (body.firstChild) body.removeChild(body.firstChild);
      this._inspRefs = {};
      const rows = EXPLORER_SCHEMAS[key];
      for (let i = 0; i < rows.length; i++) {
        const [fieldKey, label] = rows[i];
        const row = el('div', 'fdp-insp-row');
        row.appendChild(el('span', 'fdp-insp-k', label));
        const v = el('span', 'fdp-insp-v', '—');
        row.appendChild(v);
        body.appendChild(row);
        this._inspRefs[fieldKey] = v;
      }
    }
    if (this._inspTypeBadge) {
      const col = TYPE_BADGE_COLORS[key] || '#f1b486';
      this._inspTypeBadge.textContent = key.toUpperCase();
      this._inspTypeBadge.style.color = col;
      this._inspTypeBadge.style.borderColor = col;
    }
  }

  setSelection(sel) {
    if (!sel || typeof sel !== 'object' || !EXPLORER_SCHEMAS[sel.type]) {
      this._selection = null;
    } else {
      this._selection = {
        type: sel.type,
        index: typeof sel.index === 'number' ? sel.index : 0,
        hitPos: Array.isArray(sel.hitPos) ? [sel.hitPos[0], sel.hitPos[1], sel.hitPos[2]] : undefined,
      };
    }
  }

  getSelection() {
    return this._selection;
  }

  _stepSelection(delta) {
    const sel = this._selection;
    const emit = (next) => {
      this._selection = next;
      if (this.onSelectionChange) this.onSelectionChange(next);
    };

    if (!sel || sel.type === 'bird') {
      const count = this._lastBirdCount;
      if (count <= 0) return;
      const base = sel && sel.type === 'bird' ? sel.index : this._lastNearestIdx;
      emit({ type: 'bird', index: (base + delta + count) % count });
      return;
    }

    if (sel.type === 'fish') {
      const fish = this._lastFishData;
      const total = this._lastFishCount;
      const indices = [];
      if (fish) {
        for (let i = 0; i < total; i++) {
          if (fish[i * FISH_STRIDE + 7] < 2.5) indices.push(i);
        }
      }
      if (indices.length === 0) return;
      let pos = indices.indexOf(sel.index);
      if (pos < 0) pos = 0;
      const nextIdx = indices[(pos + delta + indices.length) % indices.length];
      emit({ type: 'fish', index: nextIdx });
      return;
    }

    if (sel.type === 'bread') {
      const fish = this._lastFishData;
      const total = this._lastFishCount;
      const indices = [];
      if (fish) {
        for (let i = 0; i < total; i++) {
          if (fish[i * FISH_STRIDE + 7] >= 2.5) indices.push(i);
        }
      }
      if (indices.length === 0) {
        emit({ type: 'fisher', index: 0 });
        return;
      }
      let pos = indices.indexOf(sel.index);
      if (pos < 0) pos = 0;
      const nextIdx = indices[(pos + delta + indices.length) % indices.length];
      emit({ type: 'bread', index: nextIdx });
      return;
    }

    if (sel.type === 'tree') {
      const tc = this._lastTreeCount || 9;
      emit({ type: 'tree', index: (sel.index + delta + tc) % tc });
      return;
    }

    // Named scene objects cycle: fisher -> bobber -> hawk (if active) -> tree #0 -> fish #0 -> bird #0 -> island -> lake
    const ring = [
      { type: 'fisher', index: 0 },
      { type: 'bobber', index: 0 },
    ];
    if (this._lastHawkActive) ring.push({ type: 'hawk', index: 0 });
    ring.push({ type: 'tree', index: 0 });
    ring.push({ type: 'fish', index: 0 });
    ring.push({ type: 'bird', index: 0 });
    ring.push({ type: 'island', index: 0, hitPos: [0, 2.5, 0] });
    ring.push({ type: 'lake', index: 0, hitPos: [17.75, 0, 30.10] });

    let pos = ring.findIndex((item) => item.type === sel.type);
    if (pos < 0) pos = 0;
    const next = ring[(pos + delta + ring.length) % ring.length];
    emit(next);
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  setOpen(open) {
    this._open = Boolean(open);
    if (this._shell) {
      this._shell.classList.toggle('is-hidden', !this._open);
    }
    if (this._explorer) {
      this._explorer.setActive(this._open && this._viewMode === 'tree');
    }
    if (this._open && this._viewMode === 'script' && this.onRequestStatus) {
      const nextStatus = this.onRequestStatus();
      if (nextStatus) this.updateScriptStatus(nextStatus);
    }
  }

  isOpen() {
    return this._open;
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
    if (this._ecsGrid) this._ecsGrid.classList.toggle('is-hidden', !isEcs);
    if (this._treeRoot) this._treeRoot.classList.toggle('is-hidden', !isTree);
    if (this._psGrid) this._psGrid.classList.toggle('is-hidden', !isScript);
    if (this._explorer) this._explorer.setActive(this._open && isTree);
    if (isScript && this.onRequestStatus) {
      const nextStatus = this.onRequestStatus();
      if (nextStatus) this.updateScriptStatus(nextStatus);
    }
  }

  /**
   * @param {{
   *   telemetry?: Float32Array | number[] | null,
   *   birds?: Float32Array | number[] | null,
   *   birdCount?: number,
   *   camPos?: Float32Array | number[] | null,
   *   ecsMs?: number,
   *   recentCues?: Array<{ kind?: number, name?: string, birdId?: number, pitch?: number, dist?: number, intensity?: number, at?: number }>,
   *   status?: any,
   *   params?: Record<string, any> | null,
   *   treeSegCount?: number,
   *   roostTwigs?: number,
   *   activeBuckets?: number,
   *   archetypes?: number,
   *   entityCount?: number,
   *   forcedBirdIdx?: number,
   *   fisher?: Float32Array | number[] | null,
   *   fish?: Float32Array | number[] | null,
   *   fishCount?: number,
   *   hawkPose?: any,
   *   treesMeta?: Array<any> | null,
   *   selection?: any,
   * }} [payload]
   */
  update({
    telemetry = null,
    birds = null,
    birdCount = 0,
    camPos = null,
    ecsMs = 0,
    recentCues = undefined,
    status = undefined,
    params = null,
    treeSegCount = undefined,
    roostTwigs = undefined,
    activeBuckets = undefined,
    archetypes = undefined,
    entityCount = undefined,
    forcedBirdIdx = -1,
    fisher = null,
    fish = null,
    fishCount = 0,
    hawkPose = null,
    treesMeta = null,
    selection = undefined,
  } = {}) {
    if (selection !== undefined) {
      this.setSelection(selection);
    } else if (forcedBirdIdx >= 0 && forcedBirdIdx < birdCount) {
      this._selection = { type: 'bird', index: forcedBirdIdx };
    }
    if (status !== undefined && status !== null) {
      this.updateScriptStatus(status);
    }

    const ms = Number.isFinite(ecsMs) ? Math.max(0, ecsMs) : 0;
    this._ecsHist[this._histHead] = ms;
    this._histHead = (this._histHead + 1) % SPARKLINE_SAMPLES;
    if (this._histCount < SPARKLINE_SAMPLES) this._histCount++;

    if (!this._open || !this._shell || this._viewMode !== 'ecs') return;

    const tel = telemetry && telemetry.length >= 16 ? telemetry : null;
    const tick = tel ? Math.round(Number(tel[0]) || 0) : 0;
    const totalBirds = birdCount || (tel ? Math.round(Number(tel[1]) || 0) : 0);
    const flying = tel ? Math.max(0, Math.round(Number(tel[2]) || 0)) : 0;
    const perched = tel ? Math.max(0, Math.round(Number(tel[3]) || 0)) : 0;
    const burst = tel ? Math.max(0, Math.round(Number(tel[4]) || 0)) : 0;
    const mode = tel ? Math.round(Number(tel[5]) || 0) : 0;
    const hawkActive = tel ? Number(tel[6]) > 0.5 : false;
    const cx = tel ? Number(tel[13]) || 0 : 0;
    const cy = tel ? Number(tel[14]) || 0 : 0;
    const cz = tel ? Number(tel[15]) || 0 : 0;

    // Optional extended telemetry slots if supplied beyond index 15
    const tSegs = treeSegCount !== undefined ? treeSegCount : tel && tel.length > 16 ? Math.round(Number(tel[16]) || 0) : null;
    const rTwigs = roostTwigs !== undefined ? roostTwigs : tel && tel.length > 17 ? Math.round(Number(tel[17]) || 0) : null;
    const aBuckets = activeBuckets !== undefined ? activeBuckets : tel && tel.length > 18 ? Math.round(Number(tel[18]) || 0) : null;
    const archs = archetypes !== undefined ? archetypes : tel && tel.length > 19 ? Math.round(Number(tel[19]) || 0) : 2;
    const ents = entityCount !== undefined ? entityCount : totalBirds + (tSegs || 0);

    if (this._c1ModeLbl) {
      this._c1ModeLbl.textContent = mode === 1 ? 'ROOST' : mode === 2 ? 'SCATTER' : 'MURMUR';
    }
    this._summaryRefs.tick.textContent = `${tick}`;
    this._summaryRefs.entities.textContent = `${ents}`;
    this._summaryRefs.archetypes.textContent = `${archs}`;
    this._summaryRefs.birds.textContent = `${totalBirds}`;
    this._summaryRefs.treeSegs.textContent = tSegs !== null ? `${tSegs}` : '—';
    this._summaryRefs.roostTwigs.textContent = rTwigs !== null ? `${rTwigs}` : '—';
    this._summaryRefs.activeBuckets.textContent = aBuckets !== null ? `${aBuckets}` : '—';
    this._summaryRefs.ecsMs.textContent = `${ms.toFixed(2)}ms`;
    if (fisher && fisher.length >= 7) {
      const fIdx = Math.max(0, Math.min(FISHER_STATES.length - 1, Math.round(Number(fisher[0]) || 0)));
      this._summaryRefs.fisherState.textContent = FISHER_STATES[fIdx];
      this._summaryRefs.fishCaught.textContent = `${Math.round(Number(fisher[6]) || 0)}`;
    } else if (status && status.ecs) {
      const fIdx = Math.max(0, Math.min(FISHER_STATES.length - 1, Math.round(Number(status.ecs.fisherState) || 0)));
      this._summaryRefs.fisherState.textContent = FISHER_STATES[fIdx];
      this._summaryRefs.fishCaught.textContent = `${Math.round(Number(status.ecs.fishCaught) || 0)}`;
    }

    const denom = Math.max(1, totalBirds);
    this._setBar('flying', flying, flying / denom);
    this._setBar('burst', burst, burst / denom);
    this._setBar('perched', perched, perched / denom);
    this._setBar('hawk', hawkActive ? 1 : 0, hawkActive ? 1 : 0);

    this._drawSparkline();

    // Col 2: Tuning & Audio Params
    this._c2Centroid.textContent = `cx ${fmt(cx, 1)} cy ${fmt(cy, 1)} cz ${fmt(cz, 1)}`;
    const p = params || (status && status.params) || null;
    const readParam = (k, telIdx, digits = 2) => {
      if (p && p[k] !== undefined && Number.isFinite(Number(p[k]))) return Number(p[k]).toFixed(digits);
      if (tel && telIdx !== null && tel.length > telIdx && Number.isFinite(Number(tel[telIdx]))) {
        return Number(tel[telIdx]).toFixed(digits);
      }
      return '—';
    };
    this._paramRefs.sep.textContent = readParam('sep', 20);
    this._paramRefs.align.textContent = readParam('align', 21);
    this._paramRefs.coh.textContent = readParam('coh', 22);
    this._paramRefs.speed.textContent = readParam('speed', 23);
    this._paramRefs.chirpPitch.textContent = readParam('chirp_pitch', 24);
    this._paramRefs.chirpRate.textContent = readParam('chirp_rate', 25);
    this._paramRefs.wingVol.textContent = readParam('wing_vol', 26);
    this._paramRefs.callGain.textContent = readParam('call_gain', 27);

    // Recent ECS Audio Cues feed
    if (Array.isArray(recentCues)) {
      this._renderCues(recentCues);
    }

    // Col 3: ECS Entity Explorer
    this._renderEntityExplorer({
      birds,
      totalBirds,
      camPos,
      tel,
      fisher,
      fish,
      fishCount,
      hawkPose,
      treesMeta,
    });
  }

  _setBar(key, val, ratio) {
    const ref = this._barRefs[key];
    if (!ref) return;
    ref.fill.style.width = `${clamp(ratio, 0, 1) * 100}%`;
    ref.val.textContent = `${val}`;
  }

  _drawSparkline() {
    const ctx = this._sparkCtx;
    const canvas = this._spark;
    if (!ctx || !canvas) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (this._histCount === 0) return;
    let peak = 2.0;
    for (let i = 0; i < this._histCount; i++) {
      const idx = (this._histHead - this._histCount + i + SPARKLINE_SAMPLES) % SPARKLINE_SAMPLES;
      if (this._ecsHist[idx] > peak) peak = this._ecsHist[idx];
    }
    peak *= 1.15;

    ctx.strokeStyle = 'rgba(248, 206, 174, 0.14)';
    ctx.lineWidth = 1;
    const midY = Math.floor(h * 0.5) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    ctx.strokeStyle = '#f1b486';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < this._histCount; i++) {
      const idx = (this._histHead - this._histCount + i + SPARKLINE_SAMPLES) % SPARKLINE_SAMPLES;
      const x = this._histCount > 1 ? (i / (SPARKLINE_SAMPLES - 1)) * w : 0;
      const y = h - 3 - clamp(this._ecsHist[idx] / peak, 0, 1) * (h - 6);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  _renderCues(cues) {
    const first = cues[0];
    const sig = `${cues.length}:${first ? `${first.name}:${first.birdId}:${first.at}:${first.pitch}` : ''}`;
    if (sig === this._lastCueSig) return;
    this._lastCueSig = sig;
    this._cuesCount.textContent = `${cues.length}`;

    const list = this._cuesList;
    while (list.firstChild) list.removeChild(list.firstChild);
    if (cues.length === 0) {
      list.appendChild(this._cuesEmpty);
      return;
    }
    const maxRows = Math.min(cues.length, 14);
    for (let i = 0; i < maxRows; i++) {
      const c = cues[i];
      const name = c && c.name ? String(c.name) : `CUE_${c && c.kind ? c.kind : 0}`;
      const row = el('div', 'fdp-cue-row');
      const kindEl = el('span', 'fdp-cue-kind', name);
      kindEl.style.color = CUE_COLORS[name] || '#faf0e6';
      row.appendChild(kindEl);
      const srcLabel = c && typeof c.birdId === 'number' && c.birdId >= 0 ? `#${c.birdId}` : c && c.birdId === -2 ? 'LAKE' : name === 'HAWK' ? 'HAWK' : 'FLK';
      row.appendChild(el('span', '', srcLabel));
      row.appendChild(el('span', '', `x${fmt(c ? c.pitch : 1, 2)}`));
      row.appendChild(el('span', '', `${fmt(c ? c.dist : 0, 1)}m`));
      row.appendChild(el('span', '', `i ${fmt(c ? c.intensity : 0, 2)}`));
      list.appendChild(row);
    }
  }

  _renderEntityExplorer({ birds, totalBirds, camPos, tel, fisher, fish, fishCount, hawkPose, treesMeta }) {
    const availableBirds = birds ? Math.min(totalBirds || Math.floor(birds.length / BIRD_STRIDE), Math.floor(birds.length / BIRD_STRIDE)) : 0;
    const availableFish = fish ? Math.min(fishCount || Math.floor(fish.length / FISH_STRIDE), Math.floor(fish.length / FISH_STRIDE)) : 0;
    this._lastBirdCount = availableBirds;
    this._lastFishData = fish;
    this._lastFishCount = availableFish;
    this._lastTreeCount = Array.isArray(treesMeta) && treesMeta.length > 0 ? treesMeta.length : 9;
    this._lastHawkActive = Boolean(hawkPose || (tel && Number(tel[6]) > 0.5));

    const sel = this._selection;
    const type = sel && EXPLORER_SCHEMAS[sel.type] ? sel.type : 'bird';
    this._ensureExplorerSchema(type);
    const refs = this._inspRefs;
    const set = (k, val) => {
      if (refs[k]) refs[k].textContent = val;
    };

    const hasFisher = fisher && fisher.length >= 12;
    const bobX = hasFisher ? Number(fisher[3]) || 0 : 17.75;
    const bobY = hasFisher ? Number(fisher[4]) || 0 : 0.02;
    const bobZ = hasFisher ? Number(fisher[5]) || 0 : 30.10;
    const fStateCode = hasFisher ? Math.max(0, Math.min(FISHER_STATES.length - 1, Math.round(Number(fisher[0]) || 0))) : 0;
    const fStateLabel = FISHER_STATES[fStateCode];

    if (type === 'bird') {
      if (!birds || availableBirds <= 0) {
        for (const key of Object.keys(refs)) set(key, '—');
        return;
      }
      let idx = sel && sel.type === 'bird' ? sel.index : -1;
      let isAuto = false;
      if (idx < 0 || idx >= availableBirds) {
        isAuto = true;
        const cx = camPos ? Number(camPos[0]) || 0 : 0;
        const cy = camPos ? Number(camPos[1]) || 0 : 0;
        const cz = camPos ? Number(camPos[2]) || 0 : 0;
        let bestD2 = Infinity;
        let bestI = 0;
        for (let i = 0; i < availableBirds; i++) {
          const o = i * BIRD_STRIDE;
          const dx = birds[o] - cx;
          const dy = birds[o + 1] - cy;
          const dz = birds[o + 2] - cz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestI = i;
          }
        }
        this._lastNearestIdx = bestI;
        idx = bestI;
      }
      const o = idx * BIRD_STRIDE;
      const stateCode = Math.round(birds[o + 10] || 0);
      set('entity', isAuto ? `Bird #${idx} (nearest)` : `Bird #${idx}`);
      set('archetype', 'pos · vel · wing · behavior · meta · bird');
      set('state', STATE_NAMES[stateCode] || `STATE_${stateCode}`);
      set('pos', `${fmt(birds[o], 2)}, ${fmt(birds[o + 1], 2)}, ${fmt(birds[o + 2], 2)}`);
      set('fwd', `${fmt(birds[o + 4], 2)}, ${fmt(birds[o + 5], 2)}, ${fmt(birds[o + 6], 2)}`);
      set('bank', `${fmt(birds[o + 7], 3)} rad`);
      set('wingPhase', `${fmt(birds[o + 8], 2)}`);
      set('wingAmp', `${fmt(birds[o + 9], 2)}`);
      set('scale', `${fmt(birds[o + 3], 3)}`);
      set('tint', `${fmt(birds[o + 11], 3)}`);
      return;
    }

    if (type === 'hawk') {
      const isPlayer = Boolean(hawkPose);
      const px = isPlayer ? hawkPose.x : tel ? Number(tel[7]) || 0 : 0;
      const py = isPlayer ? hawkPose.y : tel ? Number(tel[8]) || 0 : 0;
      const pz = isPlayer ? hawkPose.z : tel ? Number(tel[9]) || 0 : 0;
      const vx = tel ? Number(tel[10]) || 0 : 0;
      const vy = tel ? Number(tel[11]) || 0 : 0;
      const vz = tel ? Number(tel[12]) || 0 : 0;
      const spd = Math.hypot(vx, vy, vz);
      const tuck = isPlayer ? Number(hawkPose.diveTuck) || 0 : spd > 0.1 ? clamp((-vy / spd - 0.12) / 0.55, 0, 1) : 0;
      const bank = isPlayer ? Number(hawkPose.bank) || 0 : 0;
      set('entity', 'Predator Hawk');
      set('control', this._lastHawkActive ? (isPlayer ? 'PLAYER 3P' : 'AI PURSUIT') : 'INACTIVE');
      set('pos', `${fmt(px, 2)}, ${fmt(py, 2)}, ${fmt(pz, 2)}`);
      set('vel', `${fmt(vx, 2)}, ${fmt(vy, 2)}, ${fmt(vz, 2)}`);
      set('speed', `${fmt(spd, 1)} m/s`);
      set('altitude', `${fmt(py, 1)} m`);
      set('diveTuck', `${fmt(tuck * 100, 0)}%`);
      set('bank', `${fmt(bank, 3)} rad`);
      return;
    }

    if (type === 'fish') {
      const idx = sel ? sel.index : 0;
      if (!fish || idx < 0 || idx >= availableFish) {
        for (const key of Object.keys(refs)) set(key, '—');
        return;
      }
      const o = idx * FISH_STRIDE;
      const fx = fish[o], fy = fish[o + 1], fz = fish[o + 2];
      const fsc = fish[o + 3], hx = fish[o + 4], hz = fish[o + 5], fph = fish[o + 6], kind = fish[o + 7];
      const stLbl = kind >= 1.5 ? 'CAUGHT IN BOAT' : kind >= 0.5 ? 'HOOKED (REELING)' : 'SWIMMING';
      const distBob = Math.hypot(fx - bobX, fz - bobZ);
      set('entity', `Fish #${idx}`);
      set('archetype', 'pos · fish');
      set('state', stLbl);
      set('pos', `${fmt(fx, 2)}, ${fmt(fy, 2)}, ${fmt(fz, 2)}`);
      set('heading', `${fmt(hx, 2)}, ${fmt(hz, 2)}`);
      set('phase', `${fmt(fph, 2)}`);
      set('scale', `${fmt(fsc, 3)}`);
      set('distBobber', `${fmt(distBob, 2)} m`);
      return;
    }

    if (type === 'bread') {
      const idx = sel ? sel.index : 0;
      const valid = fish && idx >= 0 && idx < availableFish && fish[idx * FISH_STRIDE + 7] >= 2.5;
      set('entity', `Bread Crumb #${idx}`);
      if (!valid) {
        set('state', 'EATEN');
        set('pos', '—');
        set('scale', '—');
        set('distBobber', '—');
        set('nearbyFish', '0');
        return;
      }
      const o = idx * FISH_STRIDE;
      const bx = fish[o], by = fish[o + 1], bz = fish[o + 2], bsc = fish[o + 3];
      let nearby = 0;
      for (let i = 0; i < availableFish; i++) {
        const fo = i * FISH_STRIDE;
        if (fish[fo + 7] >= 0.5) continue;
        if (Math.hypot(fish[fo] - bx, fish[fo + 2] - bz) <= 4.0) nearby++;
      }
      set('state', by > 0.08 ? 'IN FLIGHT' : 'FLOATING');
      set('pos', `${fmt(bx, 2)}, ${fmt(by, 2)}, ${fmt(bz, 2)}`);
      set('scale', `${fmt(bsc, 3)}`);
      set('distBobber', `${fmt(Math.hypot(bx - bobX, bz - bobZ), 2)} m`);
      set('nearbyFish', `${nearby}`);
      return;
    }

    if (type === 'fisher') {
      set('entity', 'Old Man & Boat');
      if (!hasFisher) {
        for (const key of Object.keys(refs)) if (key !== 'entity') set(key, '—');
        return;
      }
      set('state', fStateLabel);
      set('timer', `${fmt(fisher[1], 2)} s`);
      set('caught', `${Math.round(Number(fisher[6]) || 0)}`);
      set('rodBend', `${fmt(fisher[2], 3)}`);
      set('armPose', `${fmt(fisher[7], 3)}`);
      set('baitOut', Number(fisher[11]) > 0.5 ? 'YES' : 'NO');
      set('bobber', `${fmt(bobX, 2)}, ${fmt(bobY, 2)}, ${fmt(bobZ, 2)}`);
      set('splash', `${fmt(fisher[8], 2)}`);
      return;
    }

    if (type === 'bobber') {
      let nearestIdx = -1;
      let nearestDist = Infinity;
      if (fish) {
        for (let i = 0; i < availableFish; i++) {
          const fo = i * FISH_STRIDE;
          if (fish[fo + 7] >= 0.5) continue;
          const d = Math.hypot(fish[fo] - bobX, fish[fo + 2] - bobZ);
          if (d < nearestDist) {
            nearestDist = d;
            nearestIdx = i;
          }
        }
      }
      const bState = !hasFisher ? '—' : fStateCode === 4 ? 'BITING' : fStateCode === 5 ? 'REELING' : Number(fisher[11]) > 0.5 ? 'IN WATER' : 'STOWED';
      set('entity', 'Fishing Bobber');
      set('state', bState);
      set('pos', `${fmt(bobX, 2)}, ${fmt(bobY, 2)}, ${fmt(bobZ, 2)}`);
      set('fisher', fStateLabel);
      set('splash', hasFisher ? `${fmt(fisher[8], 2)}` : '—');
      set('nearestFish', nearestIdx >= 0 ? `Fish #${nearestIdx} (${fmt(nearestDist, 2)}m)` : '—');
      return;
    }

    if (type === 'tree') {
      const idx = sel ? sel.index : 0;
      const meta = Array.isArray(treesMeta) && treesMeta[idx] ? treesMeta[idx] : null;
      let perchedInTree = 0;
      if (meta && birds && availableBirds > 0) {
        const r = Math.max(4.5, meta.radius || 6.0);
        const r2 = r * r;
        const cx = meta.center[0], cz = meta.center[2];
        for (let i = 0; i < availableBirds; i++) {
          const o = i * BIRD_STRIDE;
          const st = birds[o + 10];
          if (st <= 0.5 || st >= 1.5) continue;
          const dx = birds[o] - cx;
          const dz = birds[o + 2] - cz;
          if (dx * dx + dz * dz <= r2) perchedInTree++;
        }
      }
      set('entity', meta ? `Tree #${idx} · ${meta.name}` : `Tree #${idx}`);
      set('archetype', 'pos · tree');
      set('rootPos', meta ? `${fmt(meta.rootPos[0], 1)}, ${fmt(meta.rootPos[1], 1)}, ${fmt(meta.rootPos[2], 1)}` : '—');
      set('segments', meta ? `${meta.segCount}` : '—');
      set('canopyTop', meta ? `${fmt(meta.canopyTop, 2)} m` : '—');
      set('perched', `${perchedInTree}`);
      return;
    }

    if (type === 'island') {
      const hp = sel && sel.hitPos ? sel.hitPos : [0, 0, 0];
      set('entity', 'Island Terrain');
      set('hitPos', `${fmt(hp[0], 2)}, ${fmt(hp[1], 2)}, ${fmt(hp[2], 2)}`);
      set('elevation', `${fmt(hp[1], 2)} m`);
      set('footprint', '96m × 44m irregular');
      set('trees', `${this._lastTreeCount}`);
      set('reeds', '900');
      return;
    }

    if (type === 'lake') {
      const hp = sel && sel.hitPos ? sel.hitPos : [0, 0, 0];
      let swFish = 0;
      let activeBread = 0;
      if (fish) {
        for (let i = 0; i < availableFish; i++) {
          if (fish[i * FISH_STRIDE + 7] >= 2.5) activeBread++;
          else swFish++;
        }
      }
      set('entity', 'Lake Water');
      set('hitPos', `${fmt(hp[0], 2)}, ${fmt(hp[1], 2)}, ${fmt(hp[2], 2)}`);
      set('distBoat', `${fmt(Math.hypot(hp[0] - 22.0, hp[2] - 31.0), 1)} m`);
      set('distBobber', `${fmt(Math.hypot(hp[0] - bobX, hp[2] - bobZ), 1)} m`);
      set('fishCount', `${swFish}`);
      set('activeBread', `${activeBread}`);
      set('caught', hasFisher ? `${Math.round(Number(fisher[6]) || 0)}` : '0');
    }
  }

  // ── PlasmaScript Workspace ─────────────────────────────────────────────────

  _findSlot(slotId) {
    const slots = this._scriptStatus && Array.isArray(this._scriptStatus.slots)
      ? this._scriptStatus.slots
      : [];
    for (let i = 0; i < slots.length; i++) {
      if (Number(slots[i].id) === slotId) return slots[i];
    }
    return null;
  }

  _selectScriptSlot(slotId, forceRead = false) {
    this._selectedSlotId = slotId;
    if (!forceRead && this._dirtySlots.has(slotId) && this._draftSources.has(slotId)) {
      this._psEditor.value = this._draftSources.get(slotId) || '';
    } else {
      const src = this.onScriptReadSource ? this.onScriptReadSource(slotId) : '';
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
    this._selectScriptSlot(this._selectedSlotId, true);
  }

  _applySelectedScript() {
    if (this._selectedSlotId === null || !this.onScriptUpsert) return;
    const slotId = this._selectedSlotId;
    const slot = this._findSlot(slotId);
    const enabled = slot ? Boolean(slot.enabled) : true;
    const source = this._psEditor.value;
    const result = this.onScriptUpsert(slotId, enabled, source);
    const ok = Boolean(result && result.ok);
    const status = result && result.status ? result.status : null;
    if (status) {
      this.updateScriptStatus(status);
    } else if (this.onRequestStatus) {
      const next = this.onRequestStatus();
      if (next) this.updateScriptStatus(next);
    }
    const updatedSlot = this._findSlot(slotId);
    const hasErr = Boolean(updatedSlot && updatedSlot.error);
    if (ok && !hasErr) {
      this._dirtySlots.delete(slotId);
      this._draftSources.delete(slotId);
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
    if (!this._psEdTitle) return;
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

    const row = el('div', 'fdp-ps-slot');
    const main = el('div', 'fdp-ps-slot-main');
    const top = el('div', 'fdp-ps-slot-top');
    const errDot = el('span', 'fdp-err-dot');
    const nameEl = el('span', '', '');
    top.appendChild(errDot);
    top.appendChild(nameEl);

    const meta = el('div', 'fdp-ps-slot-meta');
    const invEl = el('span', '', 'inv 0');
    const fiberEl = el('span', 'fdp-ps-fiber-pill', 'F:0');
    meta.appendChild(invEl);
    meta.appendChild(fiberEl);
    main.appendChild(top);
    main.appendChild(meta);

    const toggleBtn = el('button', 'fdp-ps-toggle', 'OFF');
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const s = this._findSlot(slotId);
      const nextEnabled = !(s && s.enabled);
      if (this.onScriptToggle) {
        const nextStatus = this.onScriptToggle(slotId, nextEnabled);
        if (nextStatus) {
          this.updateScriptStatus(nextStatus);
        } else if (this.onRequestStatus) {
          const polled = this.onRequestStatus();
          if (polled) this.updateScriptStatus(polled);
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

  updateScriptStatus(status) {
    if (!this._shell) return;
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
      : '';

    if (slots.length > 0 && (this._selectedSlotId === null || !seenIds.has(this._selectedSlotId))) {
      this._selectScriptSlot(Number(slots[0].id));
    } else if (slots.length === 0 && this._selectedSlotId !== null) {
      this._selectedSlotId = null;
      this._syncEditorHeader();
    } else if (this._selectedSlotId !== null) {
      this._syncEditorHeader();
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
          container.appendChild(el('div', 'fdp-ps-log-line', String(logs[i])));
        }
        if (nearBottom) {
          container.scrollTop = container.scrollHeight;
        }
      }
    }
  }

  dispose() {
    if (this._explorer) {
      try { this._explorer.dispose(); } catch {}
      this._explorer = null;
    }
    this._handleResizeEnd();
    if (this._shell && this._shell.parentNode) {
      this._shell.parentNode.removeChild(this._shell);
    }
    this._shell = null;
    this._psSlotRefs.clear();
    this._draftSources.clear();
    this._dirtySlots.clear();
  }
}
