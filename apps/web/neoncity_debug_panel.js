// Neon City — Flat, edge-to-edge resizable monospace ECS & PlasmaScript debug panel
// Live 8x8 chunk streamer map, layer offload badges, audio cue log, entity explorer, and PlasmaScript editor.

import * as NC from './neoncity_constants.js';
import { EcsWorldExplorer } from './ecs_explorer.js';
import {
  CHUNK_GRID,
  CHUNK_SIZE,
  HALF_CITY,
  BUILDING_STRIDE,
  SIGNAL_STRIDE,
  CAR_STRIDE,
  FLYER_STRIDE,
  PED_STRIDE,
  LOD_NAMES,
  SIGNAL_STATES,
  LAYER_BUILDINGS,
  LAYER_SIGNALS,
  LAYER_CARS,
  LAYER_SKY_L1,
  LAYER_SKY_L23,
  LAYER_PEDS,
} from './neoncity_constants.js';

const DEFAULT_CAR_KINDS = ['MUSCLE', 'SEDAN', 'CAB', 'TRUCK', 'NCPD'];
const DEFAULT_FLYER_KINDS = ['SPINNER', 'AV4', 'DRONE', 'SKY NCPD'];
const DEFAULT_PED_STATES = ['WALKING', 'CHATTING', 'BROWSING', 'HAILING', 'FLEEING', 'WATCHING'];
const DEFAULT_BUILDING_STYLES = ['CORPO MEGA', 'DOWNTOWN NEON', 'SPRAWL', 'WATERFRONT'];
const DEFAULT_SKY_LEVELS = [28.0, 64.0, 118.0];

function getCarKinds() {
  return Array.isArray(NC.CAR_KINDS) && NC.CAR_KINDS.length >= 5 ? NC.CAR_KINDS : DEFAULT_CAR_KINDS;
}

function getFlyerKinds() {
  return Array.isArray(NC.FLYER_KINDS) && NC.FLYER_KINDS.includes('AV4') ? NC.FLYER_KINDS : DEFAULT_FLYER_KINDS;
}

function getPedStates() {
  return Array.isArray(NC.PED_STATES) && NC.PED_STATES.length > 0 ? NC.PED_STATES : DEFAULT_PED_STATES;
}

function getBuildingStyles() {
  return Array.isArray(NC.BUILDING_STYLES) && NC.BUILDING_STYLES.length > 0 ? NC.BUILDING_STYLES : DEFAULT_BUILDING_STYLES;
}

function getSkyLevels() {
  return Array.isArray(NC.SKY_LEVELS) && NC.SKY_LEVELS.length >= 3 && NC.SKY_LEVELS[0] >= 28 ? NC.SKY_LEVELS : DEFAULT_SKY_LEVELS;
}

const SPARKLINE_SAMPLES = 96;
const MONO_FONT = '"OpenMono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

const CUE_COLORS = Object.freeze({
  SIREN: '#ff4dc4',
  FLYBY: '#4df0ff',
  HORN: '#ffb84d',
  HUM: '#a78bfa',
  CHIME: '#6cf5c2',
  SURGE: '#ff5d73',
});

const LAYER_BADGES = Object.freeze([
  { bit: LAYER_BUILDINGS, label: 'BLDG', title: 'Building footprints & neon towers' },
  { bit: LAYER_SIGNALS, label: 'SIG', title: 'Intersection traffic signals' },
  { bit: LAYER_CARS, label: 'CARS', title: 'Ground street traffic' },
  { bit: LAYER_SKY_L1, label: 'SKY1', title: 'Low-altitude skyway cruisers (Level 1)' },
  { bit: LAYER_SKY_L23, label: 'SKY23', title: 'Mid/high skyline traffic (Levels 2–3)' },
  { bit: LAYER_PEDS, label: 'PEDS', title: 'Sidewalk pedestrians' },
]);

const EXPLORER_SCHEMAS = Object.freeze({
  building: [
    ['entity', 'ENTITY'],
    ['archetype', 'ARCHETYPE'],
    ['style', 'STYLE'],
    ['pos', 'POS (x, z)'],
    ['footprint', 'FOOTPRINT (w × d)'],
    ['height', 'HEIGHT / SPIRE'],
    ['neonHue', 'NEON HUE / MASK'],
    ['chunk', 'CHUNK'],
    ['winSeed', 'WIN SEED'],
  ],
  signal: [
    ['entity', 'ENTITY'],
    ['archetype', 'ARCHETYPE'],
    ['nsState', 'N/S SIGNAL'],
    ['ewState', 'E/W SIGNAL'],
    ['pos', 'POS (x, z)'],
    ['timer', 'TIMER'],
    ['queue', 'QUEUE'],
    ['chunk', 'CHUNK'],
  ],
  car: [
    ['entity', 'ENTITY'],
    ['archetype', 'ARCHETYPE'],
    ['kind', 'KIND'],
    ['pos', 'POS (x, y, z)'],
    ['yaw', 'YAW'],
    ['speed', 'SPEED'],
    ['size', 'SIZE (L × W)'],
    ['brakeSiren', 'BRAKE / SIREN'],
    ['chunk', 'CHUNK'],
  ],
  flyer: [
    ['entity', 'ENTITY'],
    ['archetype', 'ARCHETYPE'],
    ['kind', 'KIND'],
    ['level', 'SKY LEVEL'],
    ['pos', 'POS (x, y, z)'],
    ['attitude', 'YAW / PITCH / BANK'],
    ['speed', 'SPEED'],
    ['thrust', 'THRUST'],
    ['chunk', 'CHUNK'],
  ],
  ped: [
    ['entity', 'ENTITY'],
    ['archetype', 'ARCHETYPE'],
    ['state', 'STATE'],
    ['pos', 'POS (x, y, z)'],
    ['yaw', 'YAW'],
    ['phase', 'GAIT PHASE'],
    ['hue', 'HUE'],
    ['umbrella', 'UMBRELLA'],
    ['chunk', 'CHUNK'],
  ],
  road: [
    ['entity', 'ENTITY'],
    ['hitPos', 'HIT POS (x, z)'],
    ['chunk', 'CHUNK'],
    ['nearestSignal', 'NEAREST SIGNAL'],
    ['axis', 'SURFACE'],
    ['wetness', 'RAIN WETNESS'],
  ],
});

const TYPE_BADGE_COLORS = Object.freeze({
  building: '#4df0ff',
  signal: '#ffb84d',
  car: '#ff6ad5',
  flyer: '#7ef9ff',
  ped: '#a78bfa',
  road: '#8da9c4',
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

function worldToChunk(x, z) {
  const cx = clamp(Math.floor((x + HALF_CITY) / CHUNK_SIZE), 0, CHUNK_GRID - 1);
  const cz = clamp(Math.floor((z + HALF_CITY) / CHUNK_SIZE), 0, CHUNK_GRID - 1);
  return [cx, cz];
}

function isChunkBitSet(maskLo, maskHi, bit) {
  if (bit < 32) return (((maskLo >>> bit) & 1) === 1);
  return (((maskHi >>> (bit - 32)) & 1) === 1);
}

function popcount32(n) {
  let x = n >>> 0;
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function safeName(table, idx, fallback) {
  if (Array.isArray(table) && idx >= 0 && idx < table.length && table[idx] !== undefined) {
    return String(table[idx]);
  }
  if (table && typeof table === 'object' && table[idx] !== undefined) {
    return String(table[idx]);
  }
  return fallback;
}

function injectStylesOnce() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('neoncity-dp-styles')) return;
  const style = document.createElement('style');
  style.id = 'neoncity-dp-styles';
  style.textContent = `
    .ndp-shell {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      height: var(--debug-h, 268px);
      min-height: 150px;
      max-height: 76vh;
      display: flex;
      flex-direction: column;
      background: rgba(5, 7, 14, 0.96);
      color: #eef8ff;
      border-top: 1px solid rgba(77, 240, 255, 0.28);
      border-radius: 0;
      font-family: ${MONO_FONT};
      font-size: 10px;
      z-index: 40;
      box-sizing: border-box;
      user-select: text;
      -webkit-user-select: text;
    }
    .ndp-shell.is-embedded {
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
    .ndp-shell.is-hidden {
      display: none;
    }
    .ndp-shell *, .ndp-shell *::before, .ndp-shell *::after {
      box-sizing: border-box;
      border-radius: 0;
    }
    .ndp-resize {
      position: absolute;
      top: -4px;
      left: 0;
      right: 0;
      height: 8px;
      cursor: ns-resize;
      z-index: 2;
    }
    .ndp-resize:hover::after {
      content: '';
      position: absolute;
      left: 0;
      right: 0;
      top: 3px;
      height: 2px;
      background: rgba(77, 240, 255, 0.55);
    }
    .ndp-modebar {
      display: flex;
      align-items: center;
      gap: 0;
      flex: 0 0 26px;
      height: 26px;
      padding: 0 8px 0 0;
      border-bottom: 1px solid rgba(77, 240, 255, 0.16);
      background: #04050c;
      user-select: none;
      -webkit-user-select: none;
    }
    .ndp-mode-btn {
      appearance: none;
      border: none;
      border-right: 1px solid rgba(77, 240, 255, 0.12);
      border-bottom: 2px solid transparent;
      background: transparent;
      color: rgba(238, 248, 255, 0.56);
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
    .ndp-mode-btn:hover {
      color: #eef8ff;
      background: rgba(77, 240, 255, 0.06);
    }
    .ndp-mode-btn.active {
      color: #9ff8ff;
      border-bottom-color: #4df0ff;
      background: rgba(77, 240, 255, 0.1);
    }
    .ndp-mode-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 8.5px;
      color: rgba(238, 248, 255, 0.5);
    }
    .ndp-mode-badge.is-live {
      color: #ff4dc4;
    }
    .ndp-err-dot {
      display: none;
      width: 5px;
      height: 5px;
      background: #ff5d73;
    }
    .ndp-err-dot.show {
      display: inline-block;
    }
    .ndp-mode-meta {
      margin-left: auto;
      font-size: 9px;
      color: rgba(238, 248, 255, 0.55);
      padding-right: 10px;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .ndp-close-btn {
      appearance: none;
      border: none;
      border-left: 1px solid rgba(77, 240, 255, 0.14);
      background: transparent;
      color: rgba(238, 248, 255, 0.62);
      font-family: inherit;
      font-size: 13px;
      line-height: 1;
      width: 28px;
      height: 100%;
      cursor: pointer;
    }
    .ndp-close-btn:hover {
      color: #fff;
      background: rgba(255, 77, 196, 0.22);
    }
    .ndp-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: 1.18fr 1.04fr 0.96fr;
      overflow: hidden;
    }
    .ndp-grid.is-hidden,
    .ndp-tree-root.is-hidden {
      display: none;
    }
    .ndp-tree-root {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .ndp-ps-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(190px, 0.72fr) minmax(280px, 1.5fr) minmax(210px, 0.85fr);
      overflow: hidden;
    }
    .ndp-ps-grid.is-hidden {
      display: none;
    }
    .ndp-col {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 8px 10px;
      border-right: 1px solid rgba(77, 240, 255, 0.14);
      overflow: hidden;
    }
    .ndp-col:last-child {
      border-right: none;
    }
    .ndp-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 5px;
      font-size: 8.5px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: rgba(77, 240, 255, 0.84);
      flex: 0 0 auto;
    }
    .ndp-sub-hdr {
      margin-top: 6px;
      padding-top: 5px;
      border-top: 1px solid rgba(77, 240, 255, 0.12);
    }
    .ndp-kv-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 3px 8px;
      padding-bottom: 5px;
      border-bottom: 1px solid rgba(77, 240, 255, 0.12);
      flex: 0 0 auto;
    }
    .ndp-kv {
      display: flex;
      flex-direction: column;
      min-width: 0;
      font-variant-numeric: tabular-nums;
    }
    .ndp-k {
      font-size: 7.2px;
      letter-spacing: 0.06em;
      color: rgba(238, 248, 255, 0.48);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ndp-v {
      font-size: 9.8px;
      font-weight: 700;
      color: #eef8ff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ndp-v.cyan { color: #4df0ff; }
    .ndp-v.magenta { color: #ff4dc4; }
    .ndp-v.amber { color: #ffb84d; }
    .ndp-v.good { color: #6cf5c2; }

    /* Live 8x8 Chunk Streamer Map + Layer Offload Badges + Sparkline */
    .ndp-stream-row {
      display: flex;
      align-items: stretch;
      gap: 10px;
      padding: 6px 0 4px;
      flex: 1 1 auto;
      min-height: 68px;
    }
    .ndp-chunk-wrap {
      display: flex;
      flex-direction: column;
      gap: 3px;
      flex: 0 0 auto;
    }
    .ndp-chunk-lbl {
      font-size: 7px;
      letter-spacing: 0.07em;
      color: rgba(238, 248, 255, 0.46);
      text-transform: uppercase;
    }
    .ndp-chunk-grid {
      display: grid;
      grid-template-columns: repeat(8, 8px);
      grid-template-rows: repeat(8, 8px);
      gap: 2px;
      padding: 3px;
      background: #03040a;
      border: 1px solid rgba(77, 240, 255, 0.2);
    }
    .ndp-chunk-cell {
      width: 8px;
      height: 8px;
      background: rgba(77, 240, 255, 0.08);
      border: 1px solid rgba(77, 240, 255, 0.09);
      transition: background 90ms linear, border-color 90ms linear;
    }
    .ndp-chunk-cell.is-active {
      background: rgba(77, 240, 255, 0.72);
      border-color: rgba(159, 248, 255, 0.92);
      box-shadow: 0 0 4px rgba(77, 240, 255, 0.45);
    }
    .ndp-chunk-cell.is-core.is-active {
      background: rgba(255, 77, 196, 0.82);
      border-color: rgba(255, 168, 224, 0.95);
      box-shadow: 0 0 4px rgba(255, 77, 196, 0.45);
    }
    .ndp-chunk-cell.is-focus {
      outline: 1px solid #ffb84d;
      outline-offset: 0px;
    }
    .ndp-stream-side {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      flex: 1 1 auto;
      min-width: 0;
      gap: 5px;
    }
    .ndp-layers-row {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .ndp-layer-badge {
      padding: 2px 5px;
      font-size: 7.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      border: 1px solid rgba(238, 248, 255, 0.14);
      color: rgba(238, 248, 255, 0.34);
      background: rgba(255, 255, 255, 0.02);
      text-decoration: line-through;
      white-space: nowrap;
    }
    .ndp-layer-badge.is-on {
      border-color: rgba(77, 240, 255, 0.56);
      color: #a8f9ff;
      background: rgba(77, 240, 255, 0.12);
      text-decoration: none;
    }
    .ndp-spark-wrap {
      flex: 1 1 auto;
      min-height: 30px;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
    }
    .ndp-spark {
      width: 100%;
      height: 38px;
      display: block;
      background: rgba(77, 240, 255, 0.03);
      border-bottom: 1px solid rgba(77, 240, 255, 0.16);
    }

    .ndp-cues-list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.5px;
      font-variant-numeric: tabular-nums;
    }
    .ndp-cue-row {
      display: grid;
      grid-template-columns: 50px 48px 1fr 48px 42px;
      align-items: center;
      gap: 6px;
      padding: 1.5px 0;
      border-bottom: 1px solid rgba(77, 240, 255, 0.07);
      color: rgba(238, 248, 255, 0.82);
    }
    .ndp-cue-kind {
      font-weight: 700;
      letter-spacing: 0.04em;
    }
    .ndp-cue-empty {
      color: rgba(238, 248, 255, 0.42);
      font-style: italic;
      padding-top: 4px;
    }
    .ndp-insp-actions {
      display: inline-flex;
      gap: 4px;
    }
    .ndp-hdr-left {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .ndp-type-badge {
      padding: 1px 4px;
      font-size: 7.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      border: 1px solid rgba(77, 240, 255, 0.48);
      color: #4df0ff;
      background: rgba(77, 240, 255, 0.08);
      text-transform: uppercase;
      white-space: nowrap;
    }
    .ndp-btn {
      appearance: none;
      border: 1px solid rgba(77, 240, 255, 0.24);
      background: transparent;
      color: rgba(238, 248, 255, 0.84);
      font-family: inherit;
      font-size: 8.5px;
      font-weight: 700;
      padding: 2px 6px;
      cursor: pointer;
    }
    .ndp-btn:hover:not(:disabled) {
      border-color: rgba(77, 240, 255, 0.65);
      background: rgba(77, 240, 255, 0.14);
      color: #fff;
    }
    .ndp-btn:disabled {
      opacity: 0.42;
      cursor: default;
    }
    .ndp-btn.apply {
      border-color: rgba(255, 77, 196, 0.58);
      color: #ffd0f0;
      background: rgba(255, 77, 196, 0.12);
    }
    .ndp-insp-body {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-variant-numeric: tabular-nums;
    }
    .ndp-insp-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      padding: 1.5px 0;
      border-bottom: 1px solid rgba(77, 240, 255, 0.07);
      font-size: 9px;
    }
    .ndp-insp-k {
      color: rgba(238, 248, 255, 0.52);
    }
    .ndp-insp-v {
      color: #eef8ff;
      text-align: right;
    }
    .ndp-ps-list {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 0;
    }
    .ndp-ps-slot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px 6px;
      border-bottom: 1px solid rgba(77, 240, 255, 0.1);
      cursor: pointer;
    }
    .ndp-ps-slot:hover {
      background: rgba(77, 240, 255, 0.05);
    }
    .ndp-ps-slot.is-selected {
      background: rgba(77, 240, 255, 0.12);
      border-left: 2px solid #4df0ff;
      padding-left: 4px;
    }
    .ndp-ps-slot.has-error .ndp-err-dot {
      display: inline-block;
    }
    .ndp-ps-slot-main {
      min-width: 0;
      flex: 1 1 auto;
    }
    .ndp-ps-slot-top {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 9.5px;
      font-weight: 700;
      color: #eef8ff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ndp-ps-slot-meta {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 8px;
      color: rgba(238, 248, 255, 0.5);
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
    }
    .ndp-ps-fiber-pill {
      color: #ffb84d;
      font-weight: 700;
    }
    .ndp-ps-toggle {
      appearance: none;
      border: 1px solid rgba(77, 240, 255, 0.24);
      background: transparent;
      color: rgba(238, 248, 255, 0.62);
      font-family: inherit;
      font-size: 8px;
      font-weight: 700;
      padding: 2px 6px;
      cursor: pointer;
      flex: 0 0 auto;
    }
    .ndp-ps-toggle.is-on {
      border-color: rgba(108, 245, 194, 0.58);
      background: rgba(108, 245, 194, 0.14);
      color: #c8ffea;
    }
    .ndp-ps-ed-hdr {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 5px;
      flex: 0 0 auto;
    }
    .ndp-ps-ed-title {
      font-size: 9.5px;
      font-weight: 700;
      color: #eef8ff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ndp-ps-dirty {
      display: none;
      font-size: 8.5px;
      color: #ffb84d;
      font-weight: 700;
    }
    .ndp-ps-dirty.show {
      display: inline;
    }
    .ndp-ps-actions {
      margin-left: auto;
      display: inline-flex;
      gap: 5px;
    }
    .ndp-ps-err-banner {
      display: none;
      padding: 4px 6px;
      margin-bottom: 5px;
      border-left: 2px solid #ff5d73;
      background: rgba(255, 93, 115, 0.12);
      color: #ffd0d8;
      font-size: 8.5px;
      white-space: pre-wrap;
      word-break: break-word;
      flex: 0 0 auto;
    }
    .ndp-ps-err-banner.show {
      display: block;
    }
    .ndp-ps-editor {
      flex: 1 1 auto;
      min-height: 68px;
      width: 100%;
      resize: none;
      padding: 6px 8px;
      border: 1px solid rgba(77, 240, 255, 0.18);
      background: #030409;
      color: #eef8ff;
      font-family: ${MONO_FONT};
      font-size: 10px;
      line-height: 1.45;
      tab-size: 2;
      outline: none;
    }
    .ndp-ps-editor:focus {
      border-color: rgba(77, 240, 255, 0.65);
    }
    .ndp-ps-editor:disabled {
      opacity: 0.45;
    }
    .ndp-ps-chips {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 0;
      margin-bottom: 6px;
      padding-bottom: 5px;
      border-bottom: 1px solid rgba(77, 240, 255, 0.14);
      flex: 0 0 auto;
    }
    .ndp-ps-chip {
      display: flex;
      flex-direction: column;
      font-variant-numeric: tabular-nums;
      min-width: 0;
    }
    .ndp-ps-chip-k {
      font-size: 7.5px;
      letter-spacing: 0.06em;
      color: rgba(238, 248, 255, 0.48);
    }
    .ndp-ps-chip-v {
      font-size: 9.5px;
      font-weight: 700;
      color: #eef8ff;
    }
    .ndp-ps-logs {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 8.5px;
      line-height: 1.35;
    }
    .ndp-ps-log-line {
      color: rgba(238, 248, 255, 0.78);
      white-space: pre-wrap;
      word-break: break-word;
      border-bottom: 1px solid rgba(77, 240, 255, 0.06);
      padding-bottom: 1px;
    }
    .ndp-ps-empty {
      color: rgba(238, 248, 255, 0.42);
      font-style: italic;
      font-size: 8.5px;
      padding-top: 6px;
    }
    @media (max-width: 980px) {
      .ndp-grid,
      .ndp-ps-grid {
        grid-template-columns: 1fr 1fr;
        overflow-y: auto;
      }
      .ndp-col:nth-child(3) {
        grid-column: 1 / -1;
        border-right: none;
        border-top: 1px solid rgba(77, 240, 255, 0.14);
        min-height: 110px;
      }
    }
    @media (max-width: 680px) {
      .ndp-grid,
      .ndp-ps-grid {
        display: flex;
        flex-direction: column;
        overflow-y: auto;
      }
      .ndp-col {
        border-right: none;
        border-bottom: 1px solid rgba(77, 240, 255, 0.14);
        flex: 0 0 auto;
      }
      .ndp-ps-editor {
        min-height: 120px;
      }
    }
  `;
  document.head.appendChild(style);
}

export class NeonDebugPanel {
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
    this._height = 268;
    this._resizing = false;
    this._resizeStartY = 0;
    this._resizeStartH = 268;

    this._ecsHist = new Float32Array(SPARKLINE_SAMPLES);
    this._histHead = 0;
    this._histCount = 0;

    this._selection = null; // null = auto nearest dynamic entity
    this._activeSchemaType = '';
    this._lastCounts = { building: 0, signal: 0, car: 0, flyer: 0, ped: 0 };
    this._lastCueSig = '';

    this._scriptStatus = null;
    this._selectedSlotId = null;
    this._dirtySlots = new Set();
    this._draftSources = new Map();
    this._psSlotRefs = new Map();
    this._psLogCount = -1;
    this._psLastLogText = '';

    this._summaryRefs = {};
    this._paramRefs = {};
    this._chunkCells = [];
    this._layerRefs = new Map();
    this._inspRefs = {};

    this._onPointerMove = (ev) => this._handleResizeMove(ev);
    this._onPointerUp = () => this._handleResizeEnd();

    injectStylesOnce();
    this._mount();
  }

  _mount() {
    if (!this.containerEl || typeof document === 'undefined') return;

    const isEmbedded = Boolean(this.containerEl !== document.body);
    const shell = el('div', isEmbedded ? 'ndp-shell is-embedded is-hidden' : 'ndp-shell is-hidden');
    this._shell = shell;

    const resizeHandle = el('div', 'ndp-resize');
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
    const modebar = el('div', 'ndp-modebar');
    this._modeEcsBtn = el('button', 'ndp-mode-btn active', 'ECS');
    this._modeEcsBtn.type = 'button';
    this._modeEcsBtn.addEventListener('click', () => this.setViewMode('ecs'));

    this._modeTreeBtn = el('button', 'ndp-mode-btn', 'World Tree');
    this._modeTreeBtn.type = 'button';
    this._modeTreeBtn.addEventListener('click', () => this.setViewMode('tree'));

    this._modePsBtn = el('button', 'ndp-mode-btn');
    this._modePsBtn.type = 'button';
    this._modePsBtn.appendChild(el('span', '', 'PlasmaScript'));
    this._modePsBadge = el('span', 'ndp-mode-badge');
    this._modePsCount = el('span', '', '0');
    this._modePsErrDot = el('span', 'ndp-err-dot');
    this._modePsBadge.appendChild(this._modePsCount);
    this._modePsBadge.appendChild(this._modePsErrDot);
    this._modePsBtn.appendChild(this._modePsBadge);
    this._modePsBtn.addEventListener('click', () => this.setViewMode('script'));

    this._modeMeta = el('span', 'ndp-mode-meta', '');
    const closeBtn = el('button', 'ndp-close-btn', '×');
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
    const ecsGrid = el('div', 'ndp-grid');
    this._ecsGrid = ecsGrid;

    // Col 1: World & Chunk Streamer
    const c1 = el('div', 'ndp-col');
    const c1Hdr = el('div', 'ndp-hdr');
    c1Hdr.appendChild(el('span', '', 'World & Chunk Streamer'));
    this._c1LodLbl = el('span', '', 'L1 DOWNTOWN');
    c1Hdr.appendChild(this._c1LodLbl);
    c1.appendChild(c1Hdr);

    const summaryGrid = el('div', 'ndp-kv-grid');
    const summaryKeys = [
      ['tick', 'TICK', ''],
      ['entities', 'ENTITIES', ''],
      ['archetypes', 'ARCHETYPES', ''],
      ['lodTier', 'LOD TIER', 'cyan'],
      ['chunks', 'CHUNKS', 'magenta'],
      ['buildings', 'BUILDINGS', ''],
      ['signals', 'SIGNALS', ''],
      ['cars', 'CARS', ''],
      ['flyers', 'FLYERS', ''],
      ['peds', 'PEDS', ''],
      ['queued', 'QUEUED', 'amber'],
      ['ecsMs', 'ECS MS', 'good'],
    ];
    for (const [key, label, cls] of summaryKeys) {
      const box = el('div', 'ndp-kv');
      box.appendChild(el('span', 'ndp-k', label));
      const v = el('span', cls ? `ndp-v ${cls}` : 'ndp-v', '—');
      box.appendChild(v);
      summaryGrid.appendChild(box);
      this._summaryRefs[key] = v;
    }
    c1.appendChild(summaryGrid);

    const streamRow = el('div', 'ndp-stream-row');
    const chunkWrap = el('div', 'ndp-chunk-wrap');
    chunkWrap.appendChild(el('span', 'ndp-chunk-lbl', '8×8 CHUNKS'));
    const chunkGrid = el('div', 'ndp-chunk-grid');
    for (let z = 0; z < CHUNK_GRID; z++) {
      for (let x = 0; x < CHUNK_GRID; x++) {
        const isCore = x >= 2 && x <= 5 && z >= 2 && z <= 5;
        const cell = el('div', isCore ? 'ndp-chunk-cell is-core' : 'ndp-chunk-cell');
        cell.title = `Chunk (${x}, ${z})`;
        chunkGrid.appendChild(cell);
        this._chunkCells.push(cell);
      }
    }
    chunkWrap.appendChild(chunkGrid);

    const streamSide = el('div', 'ndp-stream-side');
    const layersWrap = el('div', 'ndp-chunk-wrap');
    layersWrap.appendChild(el('span', 'ndp-chunk-lbl', 'LAYERS (OFFLOAD)'));
    const layersRow = el('div', 'ndp-layers-row');
    for (const spec of LAYER_BADGES) {
      const badge = el('span', 'ndp-layer-badge is-on', spec.label);
      badge.title = spec.title;
      layersRow.appendChild(badge);
      this._layerRefs.set(spec.bit, badge);
    }
    layersWrap.appendChild(layersRow);

    const sparkWrap = el('div', 'ndp-spark-wrap');
    this._spark = document.createElement('canvas');
    this._spark.className = 'ndp-spark';
    this._spark.width = 240;
    this._spark.height = 38;
    this._sparkCtx = typeof this._spark.getContext === 'function' ? this._spark.getContext('2d') : null;
    sparkWrap.appendChild(this._spark);

    streamSide.appendChild(layersWrap);
    streamSide.appendChild(sparkWrap);
    streamRow.appendChild(chunkWrap);
    streamRow.appendChild(streamSide);
    c1.appendChild(streamRow);

    // Col 2: City Params & Audio Cues
    const c2 = el('div', 'ndp-col');
    const c2Hdr = el('div', 'ndp-hdr');
    c2Hdr.appendChild(el('span', '', 'City Params & Audio Cues'));
    this._c2FocusLbl = el('span', '', 'fx 0.0 fz 0.0');
    c2Hdr.appendChild(this._c2FocusLbl);
    c2.appendChild(c2Hdr);

    const paramGrid = el('div', 'ndp-kv-grid');
    const paramKeys = [
      ['rain', 'RAIN', 'cyan'],
      ['rush', 'RUSH', 'magenta'],
      ['neon', 'NEON', 'amber'],
      ['blackout', 'BLACKOUT', ''],
      ['avgSpeed', 'AVG SPD', ''],
      ['focus', 'FOCUS', ''],
      ['speedMul', 'SPD MUL', ''],
      ['viewRadius', 'VIEW RAD', ''],
    ];
    for (const [key, label, cls] of paramKeys) {
      const box = el('div', 'ndp-kv');
      box.appendChild(el('span', 'ndp-k', label));
      const v = el('span', cls ? `ndp-v ${cls}` : 'ndp-v', '—');
      box.appendChild(v);
      paramGrid.appendChild(box);
      this._paramRefs[key] = v;
    }
    c2.appendChild(paramGrid);

    const cuesHdr = el('div', 'ndp-hdr ndp-sub-hdr');
    cuesHdr.appendChild(el('span', '', 'Recent ECS Audio Cues'));
    this._cuesCount = el('span', '', '0');
    cuesHdr.appendChild(this._cuesCount);
    c2.appendChild(cuesHdr);

    this._cuesList = el('div', 'ndp-cues-list');
    this._cuesEmpty = el('div', 'ndp-cue-empty', 'No audio cues emitted yet.');
    this._cuesList.appendChild(this._cuesEmpty);
    c2.appendChild(this._cuesList);

    // Col 3: ECS Entity Explorer
    const c3 = el('div', 'ndp-col');
    const c3Hdr = el('div', 'ndp-hdr');
    const c3Left = el('div', 'ndp-hdr-left');
    c3Left.appendChild(el('span', '', 'ECS Entity Explorer'));
    this._inspTypeBadge = el('span', 'ndp-type-badge', 'CAR');
    c3Left.appendChild(this._inspTypeBadge);
    c3Hdr.appendChild(c3Left);

    const inspBtns = el('div', 'ndp-insp-actions');
    const prevBtn = el('button', 'ndp-btn', 'Prev');
    prevBtn.type = 'button';
    prevBtn.addEventListener('click', () => this._stepSelection(-1));
    const nextBtn = el('button', 'ndp-btn', 'Next');
    nextBtn.type = 'button';
    nextBtn.addEventListener('click', () => this._stepSelection(1));
    const autoBtn = el('button', 'ndp-btn', 'Auto');
    autoBtn.type = 'button';
    autoBtn.title = 'Track nearest dynamic entity automatically';
    autoBtn.addEventListener('click', () => {
      this._selection = null;
      if (this.onSelectionChange) this.onSelectionChange(null);
    });
    inspBtns.appendChild(prevBtn);
    inspBtns.appendChild(nextBtn);
    inspBtns.appendChild(autoBtn);
    c3Hdr.appendChild(inspBtns);
    c3.appendChild(c3Hdr);

    this._inspBody = el('div', 'ndp-insp-body');
    this._ensureExplorerSchema('car');
    c3.appendChild(this._inspBody);

    ecsGrid.appendChild(c1);
    ecsGrid.appendChild(c2);
    ecsGrid.appendChild(c3);
    shell.appendChild(ecsGrid);

    // ── PlasmaScript Tab (3 columns) ───────────────────────────────────────
    const psGrid = el('div', 'ndp-ps-grid is-hidden');
    this._psGrid = psGrid;

    // Left: Scripts list
    const psLeft = el('div', 'ndp-col');
    const psLeftHdr = el('div', 'ndp-hdr');
    psLeftHdr.appendChild(el('span', '', 'Scripts'));
    this._psSlotSummary = el('span', '', '0/0 active');
    psLeftHdr.appendChild(this._psSlotSummary);
    psLeft.appendChild(psLeftHdr);

    this._psList = el('div', 'ndp-ps-list');
    this._psEmpty = el('div', 'ndp-ps-empty', 'No PlasmaScript slots available.');
    this._psList.appendChild(this._psEmpty);
    psLeft.appendChild(this._psList);

    // Center: Editor
    const psCenter = el('div', 'ndp-col');
    const psEdHdr = el('div', 'ndp-ps-ed-hdr');
    this._psEdTitle = el('span', 'ndp-ps-ed-title', 'Select a script');
    this._psDirtyFlag = el('span', 'ndp-ps-dirty', '● edited');
    const psActions = el('div', 'ndp-ps-actions');

    this._psRevertBtn = el('button', 'ndp-btn', 'Revert');
    this._psRevertBtn.type = 'button';
    this._psRevertBtn.disabled = true;
    this._psRevertBtn.addEventListener('click', () => this._revertSelectedScript());

    this._psApplyBtn = el('button', 'ndp-btn apply', 'Apply & Run');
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

    this._psErrBanner = el('div', 'ndp-ps-err-banner', '');
    psCenter.appendChild(this._psErrBanner);

    this._psEditor = document.createElement('textarea');
    this._psEditor.className = 'ndp-ps-editor';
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
    const psRight = el('div', 'ndp-col');
    const psRightHdr = el('div', 'ndp-hdr');
    psRightHdr.appendChild(el('span', '', 'Console'));
    psRight.appendChild(psRightHdr);

    const psChips = el('div', 'ndp-ps-chips');
    const mkChip = (label) => {
      const c = el('div', 'ndp-ps-chip');
      c.appendChild(el('span', 'ndp-ps-chip-k', label));
      const v = el('span', 'ndp-ps-chip-v', '0');
      c.appendChild(v);
      psChips.appendChild(c);
      return v;
    };
    this._psStepsVal = mkChip('STEPS');
    this._psFibersVal = mkChip('FIBERS');
    this._psLogsVal = mkChip('LOGS');
    psRight.appendChild(psChips);

    this._psLogs = el('div', 'ndp-ps-logs');
    this._psLogsEmpty = el('div', 'ndp-ps-empty', 'No script logs yet.');
    this._psLogs.appendChild(this._psLogsEmpty);
    psRight.appendChild(this._psLogs);

    psGrid.appendChild(psLeft);
    psGrid.appendChild(psCenter);
    psGrid.appendChild(psRight);
    this._treeRoot = el('div', 'ndp-tree-root is-hidden');
    if (this.ecsBridge) {
      this._explorer = new EcsWorldExplorer({
        containerEl: this._treeRoot,
        bridge: this.ecsBridge,
        accent: '#4df0ff',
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
    const key = EXPLORER_SCHEMAS[type] ? type : 'car';
    if (this._activeSchemaType === key) return;
    this._activeSchemaType = key;
    const body = this._inspBody;
    if (body) {
      while (body.firstChild) body.removeChild(body.firstChild);
      this._inspRefs = {};
      const rows = EXPLORER_SCHEMAS[key];
      for (let i = 0; i < rows.length; i++) {
        const [fieldKey, label] = rows[i];
        const row = el('div', 'ndp-insp-row');
        row.appendChild(el('span', 'ndp-insp-k', label));
        const v = el('span', 'ndp-insp-v', '—');
        row.appendChild(v);
        body.appendChild(row);
        this._inspRefs[fieldKey] = v;
      }
    }
    if (this._inspTypeBadge) {
      const col = TYPE_BADGE_COLORS[key] || '#4df0ff';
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

    const counts = this._lastCounts;
    const typeOrder = ['car', 'flyer', 'ped', 'signal', 'building', 'road'];

    if (!sel) {
      const firstType = typeOrder.find((t) => counts[t] > 0) || 'road';
      emit({ type: firstType, index: 0, hitPos: firstType === 'road' ? [0, 0, 0] : undefined });
      return;
    }

    const total = counts[sel.type] || 0;
    if (total > 0 && sel.type !== 'road') {
      const nextIdx = (sel.index + delta + total) % total;
      emit({ type: sel.type, index: nextIdx });
      return;
    }

    const curPos = typeOrder.indexOf(sel.type);
    for (let step = 1; step <= typeOrder.length; step++) {
      const idx = (curPos + (delta >= 0 ? step : -step) + typeOrder.length) % typeOrder.length;
      const cand = typeOrder[idx];
      if (cand === 'road' || counts[cand] > 0) {
        emit({ type: cand, index: 0, hitPos: cand === 'road' ? [0, 0, 0] : undefined });
        return;
      }
    }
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
   *   buildings?: Float32Array | number[] | null,
   *   buildingCount?: number,
   *   signals?: Float32Array | number[] | null,
   *   signalCount?: number,
   *   cars?: Float32Array | number[] | null,
   *   carCount?: number,
   *   flyers?: Float32Array | number[] | null,
   *   flyerCount?: number,
   *   peds?: Float32Array | number[] | null,
   *   pedCount?: number,
   *   chunkMaskLo?: number,
   *   chunkMaskHi?: number,
   *   layerMask?: number,
   *   lodTier?: number,
   *   viewRadius?: number,
   *   focusX?: number,
   *   focusZ?: number,
   *   rainOn?: boolean,
   *   rushHour?: boolean,
   *   neonIntensity?: number,
   *   speedMul?: number,
   *   blackout?: number,
   *   camPos?: Float32Array | number[] | null,
   *   ecsMs?: number,
   *   recentCues?: Array<{ kind?: number, name?: string, entityId?: number, pitch?: number, dist?: number, intensity?: number, at?: number }>,
   *   status?: any,
   *   selection?: any,
   * }} [payload]
   */
  update({
    telemetry = null,
    buildings = null,
    buildingCount = 0,
    signals = null,
    signalCount = 0,
    cars = null,
    carCount = 0,
    flyers = null,
    flyerCount = 0,
    peds = null,
    pedCount = 0,
    chunkMaskLo = 0xffffffff,
    chunkMaskHi = 0xffffffff,
    layerMask = 63,
    lodTier = 1,
    viewRadius = 290,
    focusX = 0,
    focusZ = 0,
    rainOn = true,
    rushHour = false,
    neonIntensity = 1.0,
    speedMul = 1.0,
    blackout = 0,
    camPos = null,
    ecsMs = 0,
    recentCues = undefined,
    status = undefined,
    selection = undefined,
  } = {}) {
    if (selection !== undefined) {
      this.setSelection(selection);
    }
    if (status !== undefined && status !== null) {
      this.updateScriptStatus(status);
    }

    const ms = Number.isFinite(ecsMs) ? Math.max(0, ecsMs) : 0;
    this._ecsHist[this._histHead] = ms;
    this._histHead = (this._histHead + 1) % SPARKLINE_SAMPLES;
    if (this._histCount < SPARKLINE_SAMPLES) this._histCount++;

    if (!this._open || !this._shell || this._viewMode !== 'ecs') return;

    const tel = telemetry && telemetry.length >= 24 ? telemetry : null;
    const tick = tel ? Math.round(Number(tel[0]) || 0) : 0;
    const effLodTier = tel ? clamp(Math.round(Number(tel[1]) || 0), 0, 3) : lodTier;
    const activeChunks = tel ? Math.round(Number(tel[2]) || 0) : (popcount32(chunkMaskLo) + popcount32(chunkMaskHi));
    const totalChunks = tel ? Math.max(1, Math.round(Number(tel[3]) || 64)) : 64;
    const visBldg = tel ? Math.round(Number(tel[4]) || buildingCount) : buildingCount;
    const visCars = tel ? Math.round(Number(tel[5]) || carCount) : carCount;
    const visFlyers = tel ? Math.round(Number(tel[6]) || flyerCount) : flyerCount;
    const visPeds = tel ? Math.round(Number(tel[7]) || pedCount) : pedCount;
    const totalCars = tel ? Math.round(Number(tel[8]) || carCount) : carCount;
    const totalFlyers = tel ? Math.round(Number(tel[9]) || flyerCount) : flyerCount;
    const totalPeds = tel ? Math.round(Number(tel[10]) || pedCount) : pedCount;
    const queued = tel ? Math.max(0, Math.round(Number(tel[11]) || 0)) : 0;
    const effRain = tel ? Number(tel[12]) > 0.5 : rainOn;
    const effNeon = tel ? Number(tel[13]) || 0 : neonIntensity;
    const effLayerMask = tel ? (Math.round(Number(tel[15]) || 0) >>> 0) : layerMask;
    const effFocusX = tel ? Number(tel[16]) || 0 : focusX;
    const effFocusZ = tel ? Number(tel[17]) || 0 : focusZ;
    const avgSpd = tel ? Number(tel[18]) || 0 : null;
    const effRush = tel ? Number(tel[19]) > 0.5 : rushHour;
    const effBlackout = tel ? Number(tel[20]) > 0.5 : blackout > 0.05;
    const visSignals = tel ? Math.round(Number(tel[21]) || signalCount) : signalCount;
    const effViewRadius = tel ? Number(tel[23]) || viewRadius : viewRadius;

    const totalEntities = buildingCount + 64 + totalCars + totalFlyers + totalPeds;
    const archetypes = 6;
    const lodName = safeName(LOD_NAMES, effLodTier, `L${effLodTier}`);

    this._lastCounts = {
      building: buildingCount,
      signal: signalCount,
      car: carCount,
      flyer: flyerCount,
      ped: pedCount,
    };

    if (this._c1LodLbl) this._c1LodLbl.textContent = `L${effLodTier} ${lodName.toUpperCase()}`;
    this._summaryRefs.tick.textContent = `${tick}`;
    this._summaryRefs.entities.textContent = `${totalEntities}`;
    this._summaryRefs.archetypes.textContent = `${archetypes}`;
    this._summaryRefs.lodTier.textContent = `L${effLodTier}`;
    this._summaryRefs.chunks.textContent = `${activeChunks}/${totalChunks}`;
    this._summaryRefs.buildings.textContent = `${visBldg}`;
    this._summaryRefs.signals.textContent = `${visSignals}`;
    this._summaryRefs.cars.textContent = `${visCars}/${totalCars}`;
    this._summaryRefs.flyers.textContent = `${visFlyers}/${totalFlyers}`;
    this._summaryRefs.peds.textContent = `${visPeds}/${totalPeds}`;
    this._summaryRefs.queued.textContent = `${queued}`;
    this._summaryRefs.ecsMs.textContent = `${ms.toFixed(2)}ms`;

    // Update 8×8 chunk streamer activity grid
    const [focusCx, focusCz] = worldToChunk(effFocusX, effFocusZ);
    for (let z = 0; z < CHUNK_GRID; z++) {
      for (let x = 0; x < CHUNK_GRID; x++) {
        const bit = z * CHUNK_GRID + x;
        const cell = this._chunkCells[bit];
        if (!cell) continue;
        const active = isChunkBitSet(chunkMaskLo, chunkMaskHi, bit);
        cell.classList.toggle('is-active', active);
        cell.classList.toggle('is-focus', x === focusCx && z === focusCz);
        cell.title = `Chunk (${x}, ${z}) · ${active ? 'ACTIVE' : 'OFFLOADED'}`;
      }
    }

    // Update 6 layer offload badges
    for (const spec of LAYER_BADGES) {
      const badge = this._layerRefs.get(spec.bit);
      if (badge) badge.classList.toggle('is-on', (effLayerMask & spec.bit) !== 0);
    }

    this._drawSparkline();

    // Col 2: City Params & Audio Cues
    const ecsObj = (status && status.ecs) || (this._scriptStatus && this._scriptStatus.ecs) || null;
    const seedHex = ecsObj && ecsObj.seed !== undefined
      ? ` · #${(BigInt(ecsObj.seed) & 0xffffn).toString(16).toUpperCase().padStart(4, '0')}`
      : '';
    this._c2FocusLbl.textContent = `fx ${fmt(effFocusX, 1)} fz ${fmt(effFocusZ, 1)}${seedHex}`;
    this._paramRefs.rain.textContent = effRain ? 'ON' : 'OFF';
    this._paramRefs.rush.textContent = effRush ? 'PEAK' : 'NORM';
    this._paramRefs.neon.textContent = `${Math.round(effNeon * 100)}%`;
    this._paramRefs.blackout.textContent = effBlackout ? 'SURGE' : 'OK';
    this._paramRefs.blackout.classList.toggle('magenta', effBlackout);
    this._paramRefs.avgSpeed.textContent = avgSpd !== null ? `${fmt(avgSpd, 1)} m/s` : this._computeAvgCarSpeed(cars, carCount);
    this._paramRefs.focus.textContent = `${fmt(effFocusX, 0)}, ${fmt(effFocusZ, 0)}`;
    this._paramRefs.speedMul.textContent = `${fmt(speedMul, 2)}×`;
    this._paramRefs.viewRadius.textContent = `${Math.round(effViewRadius)}m`;

    if (Array.isArray(recentCues)) {
      this._renderCues(recentCues);
    }

    // Col 3: ECS Entity Explorer
    this._renderEntityExplorer({
      buildings, buildingCount,
      signals, signalCount,
      cars, carCount,
      flyers, flyerCount,
      peds, pedCount,
      focusX: effFocusX, focusZ: effFocusZ,
      camPos,
      rainOn: effRain,
    });
  }

  _computeAvgCarSpeed(cars, carCount) {
    if (!cars || carCount <= 0) return '0.0 m/s';
    let sum = 0;
    const n = Math.min(carCount, Math.floor(cars.length / CAR_STRIDE));
    if (n <= 0) return '0.0 m/s';
    for (let i = 0; i < n; i++) {
      sum += Math.abs(Number(cars[i * CAR_STRIDE + 4]) || 0);
    }
    return `${fmt(sum / n, 1)} m/s`;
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

    ctx.strokeStyle = 'rgba(77, 240, 255, 0.14)';
    ctx.lineWidth = 1;
    const midY = Math.floor(h * 0.5) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    ctx.strokeStyle = '#4df0ff';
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
    const sig = `${cues.length}:${first ? `${first.name}:${first.entityId}:${first.at}:${first.pitch}` : ''}`;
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
      const row = el('div', 'ndp-cue-row');
      const kindEl = el('span', 'ndp-cue-kind', name);
      kindEl.style.color = CUE_COLORS[name] || '#eef8ff';
      row.appendChild(kindEl);
      const src = c && typeof c.entityId === 'number' && c.entityId >= 0 ? `#${c.entityId}` : 'CITY';
      row.appendChild(el('span', '', src));
      row.appendChild(el('span', '', `x${fmt(c ? c.pitch : 1, 2)}`));
      row.appendChild(el('span', '', `${fmt(c ? c.dist : 0, 1)}m`));
      row.appendChild(el('span', '', `i ${fmt(c ? c.intensity : 0, 2)}`));
      list.appendChild(row);
    }
  }

  _renderEntityExplorer({
    buildings, buildingCount,
    signals, signalCount,
    cars, carCount,
    flyers, flyerCount,
    peds, pedCount,
    focusX, focusZ,
    rainOn,
  }) {
    let sel = this._selection;
    let isAuto = false;

    if (!sel || !EXPLORER_SCHEMAS[sel.type]) {
      isAuto = true;
      if (carCount > 0 && cars) {
        let bestI = 0;
        let bestD2 = Infinity;
        const n = Math.min(carCount, Math.floor(cars.length / CAR_STRIDE));
        for (let i = 0; i < n; i++) {
          const o = i * CAR_STRIDE;
          const d2 = (cars[o] - focusX) ** 2 + (cars[o + 2] - focusZ) ** 2;
          if (d2 < bestD2) { bestD2 = d2; bestI = i; }
        }
        sel = { type: 'car', index: bestI };
      } else if (flyerCount > 0 && flyers) {
        sel = { type: 'flyer', index: 0 };
      } else if (buildingCount > 0 && buildings) {
        sel = { type: 'building', index: 0 };
      } else {
        sel = { type: 'road', index: 0, hitPos: [focusX, 0, focusZ] };
      }
    }

    const type = sel.type;
    this._ensureExplorerSchema(type);
    const refs = this._inspRefs;
    const set = (k, val) => {
      if (refs[k]) refs[k].textContent = val;
    };

    if (type === 'building') {
      const avail = buildings ? Math.min(buildingCount, Math.floor(buildings.length / BUILDING_STRIDE)) : 0;
      if (!buildings || avail <= 0) {
        for (const k of Object.keys(refs)) set(k, '—');
        return;
      }
      const idx = clamp(sel.index | 0, 0, avail - 1);
      const o = idx * BUILDING_STRIDE;
      const x = buildings[o], z = buildings[o + 1];
      const w = buildings[o + 2], d = buildings[o + 3], h = buildings[o + 4];
      const style = Math.round(buildings[o + 5] || 0);
      const hue = buildings[o + 6] || 0;
      const winSeed = buildings[o + 7] || 0;
      const spireH = buildings[o + 8] || 0;
      const neonMask = Math.round(buildings[o + 9] || 0);
      const chunkId = Math.round(buildings[o + 10] || 0);
      const eid = Math.round(buildings[o + 11] || idx);
      const cx = chunkId % CHUNK_GRID;
      const cz = Math.floor(chunkId / CHUNK_GRID);
      set('entity', isAuto ? `Building #${eid} (auto)` : `Building #${eid}`);
      set('archetype', 'lot · tower · neon · chunk');
      set('style', safeName(getBuildingStyles(), style, `STYLE ${style}`));
      set('pos', `${fmt(x, 1)}, ${fmt(z, 1)}`);
      set('footprint', `${fmt(w, 1)} × ${fmt(d, 1)} m`);
      set('height', `${fmt(h, 1)} m (+${fmt(spireH, 1)}m spire)`);
      set('neonHue', `${fmt(hue, 2)} · mask 0x${(neonMask >>> 0).toString(16)}`);
      set('chunk', `#${chunkId} (${cx}, ${cz})`);
      set('winSeed', `${fmt(winSeed, 3)}`);
      return;
    }

    if (type === 'signal') {
      const avail = signals ? Math.min(signalCount, Math.floor(signals.length / SIGNAL_STRIDE)) : 0;
      if (!signals || avail <= 0) {
        for (const k of Object.keys(refs)) set(k, '—');
        return;
      }
      const idx = clamp(sel.index | 0, 0, avail - 1);
      const o = idx * SIGNAL_STRIDE;
      const x = signals[o], z = signals[o + 1];
      const nsCode = Math.round(signals[o + 2] || 0);
      const ewCode = Math.round(signals[o + 3] || 0);
      const timer = signals[o + 4] || 0;
      const queue = Math.round(signals[o + 5] || 0);
      const chunkId = Math.round(signals[o + 6] || 0);
      const eid = Math.round(signals[o + 7] || idx);
      const cx = chunkId % CHUNK_GRID;
      const cz = Math.floor(chunkId / CHUNK_GRID);
      set('entity', `Signal #${eid}`);
      set('archetype', 'pos · signal · intersection');
      set('nsState', safeName(SIGNAL_STATES, nsCode, `S_${nsCode}`));
      set('ewState', safeName(SIGNAL_STATES, ewCode, `S_${ewCode}`));
      set('pos', `${fmt(x, 1)}, ${fmt(z, 1)}`);
      set('timer', `${fmt(timer, 2)} s`);
      set('queue', `${queue} cars`);
      set('chunk', `#${chunkId} (${cx}, ${cz})`);
      return;
    }

    if (type === 'car') {
      const avail = cars ? Math.min(carCount, Math.floor(cars.length / CAR_STRIDE)) : 0;
      if (!cars || avail <= 0) {
        for (const k of Object.keys(refs)) set(k, '—');
        return;
      }
      const idx = clamp(sel.index | 0, 0, avail - 1);
      const o = idx * CAR_STRIDE;
      const x = cars[o], y = cars[o + 1], z = cars[o + 2];
      const yaw = cars[o + 3] || 0;
      const spd = cars[o + 4] || 0;
      const len = cars[o + 5] || 4.0;
      const wid = cars[o + 6] || 1.8;
      const kindCode = Math.round(cars[o + 7] || 0);
      const brake = cars[o + 9] || 0;
      const siren = cars[o + 10] || 0;
      const eid = Math.round(cars[o + 11] || idx);
      const [cx, cz] = worldToChunk(x, z);
      set('entity', isAuto ? `Car #${eid} (nearest)` : `Car #${eid}`);
      set('archetype', 'pos · yaw · speed · lane · lights');
      set('kind', safeName(getCarKinds(), kindCode, `KIND_${kindCode}`));
      set('pos', `${fmt(x, 1)}, ${fmt(y, 1)}, ${fmt(z, 1)}`);
      set('yaw', `${fmt(yaw, 2)} rad`);
      set('speed', `${fmt(spd, 1)} m/s`);
      set('size', `${fmt(len, 1)} × ${fmt(wid, 1)} m`);
      set('brakeSiren', `${brake > 0.5 ? 'BRAKE' : 'CRUISE'} · ${siren > 0.5 ? 'SIREN ON' : 'quiet'}`);
      set('chunk', `(${cx}, ${cz})`);
      return;
    }

    if (type === 'flyer') {
      const avail = flyers ? Math.min(flyerCount, Math.floor(flyers.length / FLYER_STRIDE)) : 0;
      if (!flyers || avail <= 0) {
        for (const k of Object.keys(refs)) set(k, '—');
        return;
      }
      const idx = clamp(sel.index | 0, 0, avail - 1);
      const o = idx * FLYER_STRIDE;
      const x = flyers[o], y = flyers[o + 1], z = flyers[o + 2];
      const yaw = flyers[o + 3] || 0;
      const pitch = flyers[o + 4] || 0;
      const bank = flyers[o + 5] || 0;
      const spd = flyers[o + 6] || 0;
      const rawLevel = flyers[o + 7] || 0;
      const kindCode = Math.round(flyers[o + 8] || 0);
      const thrust = flyers[o + 10] || 0;
      const isVtol = rawLevel >= 2.5 || thrust > 1.2;
      const skyLevels = getSkyLevels();
      const lvlIdx = clamp(Math.round(rawLevel), 0, 2);
      const levelLabel = isVtol
        ? 'VTOL TRANSITION'
        : `L${lvlIdx + 1} ${Math.round(skyLevels[lvlIdx])}m`;
      const eid = Math.round(flyers[o + 11] || idx);
      const [cx, cz] = worldToChunk(x, z);
      set('entity', isAuto ? `Flyer #${eid} (auto)` : `Flyer #${eid}`);
      set('archetype', 'pos · attitude · skyway · thruster');
      set('kind', safeName(getFlyerKinds(), kindCode, `FLYER_${kindCode}`));
      set('level', levelLabel);
      set('pos', `${fmt(x, 1)}, ${fmt(y, 1)}, ${fmt(z, 1)}`);
      set('attitude', `${fmt(yaw, 2)} / ${fmt(pitch, 2)} / ${fmt(bank, 2)}`);
      set('speed', `${fmt(spd, 1)} m/s`);
      set('thrust', `${fmt(thrust, 2)}`);
      set('chunk', `(${cx}, ${cz})`);
      return;
    }

    if (type === 'ped') {
      const avail = peds ? Math.min(pedCount, Math.floor(peds.length / PED_STRIDE)) : 0;
      if (!peds || avail <= 0) {
        for (const k of Object.keys(refs)) set(k, '—');
        return;
      }
      const idx = clamp(sel.index | 0, 0, avail - 1);
      const o = idx * PED_STRIDE;
      const x = peds[o], y = peds[o + 1], z = peds[o + 2];
      const yaw = peds[o + 3] || 0;
      const phase = peds[o + 4] || 0;
      const hue = peds[o + 5] || 0;
      const flags = peds[o + 6] || 0;
      const stateIdx = Math.floor(((flags % 16) + 16) % 16);
      const hasUmbrella = flags >= 16.0;
      const eid = Math.round(peds[o + 7] || idx);
      const [cx, cz] = worldToChunk(x, z);
      set('entity', `Pedestrian #${eid}`);
      set('archetype', 'pos · yaw · gait · state · umbrella');
      set('state', safeName(getPedStates(), stateIdx, `STATE_${stateIdx}`));
      set('pos', `${fmt(x, 1)}, ${fmt(y, 1)}, ${fmt(z, 1)}`);
      set('yaw', `${fmt(yaw, 2)} rad`);
      set('phase', `${fmt(phase, 2)} rad`);
      set('hue', `${fmt(hue, 2)}`);
      set('umbrella', hasUmbrella ? 'YES' : 'NO');
      set('chunk', `(${cx}, ${cz})`);
      return;
    }

    // road
    const hp = sel.hitPos || [focusX, 0, focusZ];
    const [cx, cz] = worldToChunk(hp[0], hp[2]);
    let nearestSig = '—';
    let bestD = Infinity;
    if (signals && signalCount > 0) {
      const n = Math.min(signalCount, Math.floor(signals.length / SIGNAL_STRIDE));
      for (let i = 0; i < n; i++) {
        const o = i * SIGNAL_STRIDE;
        const d = Math.hypot(signals[o] - hp[0], signals[o + 1] - hp[2]);
        if (d < bestD) {
          bestD = d;
          nearestSig = `Signal #${Math.round(signals[o + 7] || i)} (${fmt(d, 1)}m)`;
        }
      }
    }
    set('entity', 'City Street Grid');
    set('hitPos', `${fmt(hp[0], 1)}, ${fmt(hp[2], 1)}`);
    set('chunk', `(${cx}, ${cz})`);
    set('nearestSignal', nearestSig);
    set('axis', 'WET ASPHALT');
    set('wetness', rainOn ? '100% (RAIN)' : '25% (DAMP)');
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
    const ok = Boolean(result && (result === true || result.ok));
    const status = result && typeof result === 'object' ? result.status : null;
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

    const row = el('div', 'ndp-ps-slot');
    const main = el('div', 'ndp-ps-slot-main');
    const top = el('div', 'ndp-ps-slot-top');
    const errDot = el('span', 'ndp-err-dot');
    const nameEl = el('span', '', '');
    top.appendChild(errDot);
    top.appendChild(nameEl);

    const meta = el('div', 'ndp-ps-slot-meta');
    const invEl = el('span', '', 'inv 0');
    const fiberEl = el('span', 'ndp-ps-fiber-pill', 'F:0');
    meta.appendChild(invEl);
    meta.appendChild(fiberEl);
    main.appendChild(top);
    main.appendChild(meta);

    const toggleBtn = el('button', 'ndp-ps-toggle', 'OFF');
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const s = this._findSlot(slotId);
      const nextEnabled = !(s && s.enabled);
      if (this.onScriptToggle) {
        const res = this.onScriptToggle(slotId, nextEnabled);
        if (res && typeof res === 'object' && res.status) {
          this.updateScriptStatus(res.status);
        } else if (res && typeof res === 'object' && Array.isArray(res.slots)) {
          this.updateScriptStatus(res);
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
          container.appendChild(el('div', 'ndp-ps-log-line', String(logs[i])));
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
    this._layerRefs.clear();
    this._chunkCells = [];
  }
}
