// Shared Unified ECS World Tree & Live State Explorer for all cells WebAssembly demos.
// Zero-dependency ES module connecting to the uniform 9-export `<prefix>ecs_*` WASM ABI.

const STYLE_ID = 'cells-ecs-explorer-styles';
const PAGE_SIZE = 100;
const POLL_INTERVAL_MS = 300;

const CSS = /* css */ `
.ee-root {
  --ee-accent: #4df0ff;
  --ee-bg: #05070d;
  --ee-bg2: #080b13;
  --ee-border: rgba(255, 255, 255, 0.11);
  --ee-border-hi: rgba(255, 255, 255, 0.24);
  --ee-ink: #eef4fa;
  --ee-dim: rgba(238, 244, 250, 0.56);
  --ee-ok: #5be09d;
  --ee-warn: #ffb84d;
  --ee-err: #ff5d73;
  display: grid;
  grid-template-columns: minmax(250px, 34%) 1fr;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--ee-bg);
  color: var(--ee-ink);
  font-family: "OpenMono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 10px;
  line-height: 1.35;
  box-sizing: border-box;
  user-select: text;
  -webkit-user-select: text;
}
.ee-root *, .ee-root *::before, .ee-root *::after {
  box-sizing: border-box;
  border-radius: 0;
}
.ee-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.ee-left {
  border-right: 1px solid var(--ee-border);
  background: var(--ee-bg2);
}
.ee-right {
  background: var(--ee-bg);
}
.ee-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-bottom: 1px solid var(--ee-border);
  background: rgba(255, 255, 255, 0.02);
  flex: 0 0 auto;
  flex-wrap: wrap;
}
.ee-input, .ee-select {
  appearance: none;
  background: rgba(0, 0, 0, 0.45);
  border: 1px solid var(--ee-border);
  color: var(--ee-ink);
  font-family: inherit;
  font-size: 9.5px;
  padding: 2px 5px;
  min-width: 0;
  outline: none;
}
.ee-input:focus, .ee-select:focus {
  border-color: var(--ee-accent);
}
.ee-filter-input {
  flex: 1 1 110px;
}
.ee-btn {
  appearance: none;
  border: 1px solid var(--ee-border);
  background: rgba(255, 255, 255, 0.04);
  color: var(--ee-ink);
  font-family: inherit;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.03em;
  padding: 2px 6px;
  cursor: pointer;
  white-space: nowrap;
}
.ee-btn:hover:not(:disabled) {
  border-color: var(--ee-accent);
  background: rgba(255, 255, 255, 0.09);
}
.ee-btn:disabled {
  opacity: 0.38;
  cursor: default;
}
.ee-btn.is-on {
  border-color: var(--ee-accent);
  color: var(--ee-accent);
  background: rgba(255, 255, 255, 0.08);
}
.ee-btn.is-accent {
  border-color: var(--ee-accent);
  color: var(--ee-accent);
}
.ee-btn.is-danger {
  border-color: rgba(255, 93, 115, 0.55);
  color: #ff99a8;
}
.ee-btn.is-danger.is-confirm {
  background: rgba(255, 93, 115, 0.25);
  border-color: var(--ee-err);
  color: #fff;
}
.ee-meta-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 6px;
  border-bottom: 1px solid var(--ee-border);
  color: var(--ee-dim);
  font-size: 8.5px;
  font-variant-numeric: tabular-nums;
  flex: 0 0 auto;
  flex-wrap: wrap;
}
.ee-meta-bar strong {
  color: var(--ee-ink);
  font-weight: 700;
}
.ee-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--ee-accent);
  color: var(--ee-accent);
  padding: 0 4px;
  cursor: pointer;
  font-size: 8.5px;
}
.ee-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 0;
}
.ee-section-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px 6px;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ee-dim);
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  background: rgba(255, 255, 255, 0.02);
  cursor: pointer;
  user-select: none;
}
.ee-section-hdr:hover {
  color: var(--ee-ink);
}
.ee-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 2px 8px 2px 14px;
  cursor: pointer;
  border-left: 2px solid transparent;
  font-size: 9.2px;
  min-width: 0;
}
.ee-row:hover {
  background: rgba(255, 255, 255, 0.045);
}
.ee-row.is-active {
  border-left-color: var(--ee-accent);
  background: rgba(255, 255, 255, 0.075);
  color: var(--ee-accent);
}
.ee-row-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1 1 auto;
}
.ee-row-badge {
  color: var(--ee-dim);
  font-size: 8.3px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  flex: 0 0 auto;
}
.ee-arch-row {
  padding-left: 10px;
}
.ee-ent-row {
  padding-left: 24px;
  font-size: 9px;
  font-variant-numeric: tabular-nums;
}
.ee-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 2px 8px 3px 24px;
  color: var(--ee-dim);
  font-size: 8.5px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
}
.ee-pager-btns {
  display: inline-flex;
  gap: 3px;
}
.ee-empty {
  padding: 12px 10px;
  color: var(--ee-dim);
  font-size: 9.5px;
}
.ee-insp-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--ee-border);
  background: rgba(255, 255, 255, 0.02);
  flex: 0 0 auto;
  flex-wrap: wrap;
}
.ee-insp-title {
  font-weight: 700;
  font-size: 9.8px;
  color: var(--ee-accent);
  white-space: nowrap;
}
.ee-insp-sub {
  color: var(--ee-dim);
  font-size: 8.8px;
  font-variant-numeric: tabular-nums;
}
.ee-insp-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.ee-toast {
  padding: 2px 8px;
  font-size: 8.8px;
  border-bottom: 1px solid var(--ee-border);
  display: none;
  flex: 0 0 auto;
}
.ee-toast.show { display: block; }
.ee-toast.ok { color: var(--ee-ok); }
.ee-toast.warn { color: var(--ee-warn); }
.ee-toast.err { color: var(--ee-err); }
.ee-cards {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ee-card {
  border: 1px solid var(--ee-border);
  background: rgba(255, 255, 255, 0.018);
}
.ee-card.is-dirty {
  border-color: var(--ee-warn);
}
.ee-card-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px 6px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(255, 255, 255, 0.025);
  flex-wrap: wrap;
}
.ee-card-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ee-card-key {
  font-weight: 700;
  color: var(--ee-ink);
}
.ee-card-meta {
  color: var(--ee-dim);
  font-size: 8.4px;
  font-variant-numeric: tabular-nums;
}
.ee-card-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ee-card-body {
  padding: 5px 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ee-lanes {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 4px;
}
.ee-lane {
  display: flex;
  align-items: center;
  gap: 3px;
}
.ee-lane-lbl {
  color: var(--ee-dim);
  font-size: 8.4px;
  flex: 0 0 18px;
}
.ee-lane-input {
  width: 100%;
  min-width: 0;
}
.ee-bytes-modes {
  display: inline-flex;
  gap: 3px;
  margin-bottom: 2px;
}
.ee-bytes-input {
  width: 100%;
  min-height: 36px;
  resize: vertical;
}
.ee-tag-pill {
  color: var(--ee-dim);
  font-size: 8.8px;
}
.ee-enable-lbl {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 8.4px;
  color: var(--ee-dim);
  cursor: pointer;
}
.ee-rel-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  font-size: 9px;
}
.ee-rel-link {
  background: none;
  border: none;
  color: var(--ee-accent);
  font-family: inherit;
  font-size: 9px;
  cursor: pointer;
  padding: 0;
  text-decoration: underline;
}
@media (max-width: 720px) {
  .ee-root {
    grid-template-columns: 1fr;
    grid-template-rows: 44% 56%;
  }
  .ee-left {
    border-right: none;
    border-bottom: 1px solid var(--ee-border);
  }
}
`;

function injectStylesOnce() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = CSS;
  document.head.appendChild(st);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function parseBigIntInput(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  try {
    const v = BigInt(s);
    if (v < 0n || v > 0xffffffffffffffffn) return null;
    return v;
  } catch {
    return null;
  }
}

function formatBytesView(bytes, mode) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(Array.isArray(bytes) ? bytes : []);
  if (mode === 'u8') {
    return Array.from(arr).join(', ');
  }
  if (mode === 'u32' && arr.length >= 4 && arr.length % 4 === 0) {
    const dv = new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
    const out = [];
    for (let i = 0; i < arr.length; i += 4) out.push(String(dv.getUint32(i, true)));
    return out.join(', ');
  }
  if (mode === 'f32' && arr.length >= 4 && arr.length % 4 === 0) {
    const dv = new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
    const out = [];
    for (let i = 0; i < arr.length; i += 4) {
      const f = dv.getFloat32(i, true);
      out.push(Number.isFinite(f) ? String(Number(f.toPrecision(6))) : '0');
    }
    return out.join(', ');
  }
  return Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join(' ');
}

function parseBytesInput(text, mode, expectedLen) {
  const raw = String(text ?? '').trim();
  if (mode === 'hex') {
    const clean = raw.replace(/[\s,]+/g, '').replace(/^0x/i, '');
    if (!clean) return new Uint8Array(0);
    if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i += 1) {
      out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }
  const parts = raw ? raw.split(/[\s,]+/).filter(Boolean) : [];
  if (mode === 'u8') {
    const out = new Uint8Array(parts.length);
    for (let i = 0; i < parts.length; i += 1) {
      const n = Number(parts[i]);
      if (!Number.isInteger(n) || n < 0 || n > 255) return null;
      out[i] = n;
    }
    return out;
  }
  if (mode === 'u32') {
    const out = new Uint8Array(parts.length * 4);
    const dv = new DataView(out.buffer);
    for (let i = 0; i < parts.length; i += 1) {
      const n = Number(parts[i]);
      if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) return null;
      dv.setUint32(i * 4, n >>> 0, true);
    }
    return out;
  }
  if (mode === 'f32') {
    const out = new Uint8Array(parts.length * 4);
    const dv = new DataView(out.buffer);
    for (let i = 0; i < parts.length; i += 1) {
      const n = Number(parts[i]);
      if (!Number.isFinite(n)) return null;
      dv.setFloat32(i * 4, n, true);
    }
    return out;
  }
  if (expectedLen === 0) return new Uint8Array(0);
  return null;
}

/**
 * Uniform WASM bridge for the 9-export `<prefix>ecs_*` live inspector protocol.
 */
export function createWasmEcsBridge({ exports = null, getExports = null, getHandle, prefix = '', onMutated = null }) {
  const dec = new TextDecoder();
  let lastExports = null;
  let ptr = 0;
  let cap = 0;

  const getExp = () => {
    let next = null;
    try {
      next = (typeof getExports === 'function' ? getExports() : exports) || null;
    } catch {
      next = null;
    }
    if (next !== lastExports) {
      lastExports = next;
      ptr = 0;
      cap = 0;
    }
    return next;
  };

  const ensureBytes = (e, need) => {
    const req = Math.max(need | 0, 16) >>> 0;
    if (ptr !== 0 && req <= cap) return ptr;
    const next = Math.max(req, cap ? cap * 2 : 512) >>> 0;
    if (ptr !== 0 && typeof e.blood_free === 'function') {
      e.blood_free(ptr, cap);
    }
    const alloc = e.blood_alloc(next, 16) >>> 0;
    if (!alloc) throw new Error(`blood_alloc(${next}) returned 0`);
    ptr = alloc;
    cap = next;
    return ptr;
  };

  const handleOf = () => {
    try {
      const h = typeof getHandle === 'function' ? getHandle() : 0n;
      return typeof h === 'bigint' ? h : BigInt(h || 0);
    } catch {
      return 0n;
    }
  };

  const readJson = (suffix, extraArgs = []) => {
    const e = getExp();
    if (!e) return null;
    const fn = e[`${prefix}${suffix}`];
    if (typeof fn !== 'function') return null;
    const h = handleOf();
    if (h === 0n) return null;
    const need = fn(h, ...extraArgs, 0, 0) >>> 0;
    if (need === 0) return null;
    const p = ensureBytes(e, need);
    const read = fn(h, ...extraArgs, p, need) >>> 0;
    if (read === 0) return null;
    const slice = new Uint8Array(e.memory.buffer, p, Math.min(read, need));
    const text = dec.decode(slice);
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };

  const notifyMutated = () => {
    if (typeof onMutated === 'function') {
      try { onMutated(); } catch {}
    }
  };

  return {
    isSupported() {
      const e = getExp();
      if (!e) return false;
      return typeof e[`${prefix}ecs_summary`] === 'function'
        && typeof e[`${prefix}ecs_archetype`] === 'function'
        && typeof e[`${prefix}ecs_entity`] === 'function';
    },

    readSummary() {
      return readJson('ecs_summary', []);
    },

    readArchetype(archId, offset = 0, limit = PAGE_SIZE) {
      return readJson('ecs_archetype', [archId >>> 0, offset >>> 0, limit >>> 0]);
    },

    readEntity(entityRaw) {
      if (entityRaw === null || entityRaw === undefined || entityRaw === '') return null;
      let raw;
      try {
        raw = typeof entityRaw === 'bigint' ? entityRaw : BigInt(entityRaw);
      } catch {
        return null;
      }
      return readJson('ecs_entity', [raw]);
    },

    setFloats(entityRaw, compId, floatArr) {
      const e = getExp();
      if (!e) return false;
      const fn = e[`${prefix}ecs_set_floats`];
      if (typeof fn !== 'function') return false;
      const h = handleOf();
      if (h === 0n) return false;
      const arr = floatArr instanceof Float32Array ? floatArr : new Float32Array(floatArr);
      const bytes = arr.length * 4;
      const p = ensureBytes(e, Math.max(bytes, 4));
      if (arr.length > 0) {
        new Float32Array(e.memory.buffer, p, arr.length).set(arr);
      }
      const ok = (fn(h, BigInt(entityRaw), compId >>> 0, p, arr.length) >>> 0) === 1;
      if (ok) notifyMutated();
      return ok;
    },

    setWord(entityRaw, compId, value) {
      const e = getExp();
      if (!e) return false;
      const fn = e[`${prefix}ecs_set_word`];
      if (typeof fn !== 'function') return false;
      const h = handleOf();
      if (h === 0n) return false;
      const ok = (fn(h, BigInt(entityRaw), compId >>> 0, BigInt(value)) >>> 0) === 1;
      if (ok) notifyMutated();
      return ok;
    },

    setBytes(entityRaw, compId, uint8Arr) {
      const e = getExp();
      if (!e) return false;
      const fn = e[`${prefix}ecs_set_bytes`];
      if (typeof fn !== 'function') return false;
      const h = handleOf();
      if (h === 0n) return false;
      const arr = uint8Arr instanceof Uint8Array ? uint8Arr : new Uint8Array(uint8Arr);
      const p = ensureBytes(e, Math.max(arr.length, 4));
      if (arr.length > 0) {
        new Uint8Array(e.memory.buffer, p, arr.length).set(arr);
      }
      const ok = (fn(h, BigInt(entityRaw), compId >>> 0, p, arr.length) >>> 0) === 1;
      if (ok) notifyMutated();
      return ok;
    },

    setEnabled(entityRaw, compId, enabled) {
      const e = getExp();
      if (!e) return false;
      const fn = e[`${prefix}ecs_set_enabled`];
      if (typeof fn !== 'function') return false;
      const h = handleOf();
      if (h === 0n) return false;
      const ok = (fn(h, BigInt(entityRaw), compId >>> 0, enabled ? 1 : 0) >>> 0) === 1;
      if (ok) notifyMutated();
      return ok;
    },

    toggleComponent(entityRaw, compId, add) {
      const e = getExp();
      if (!e) return false;
      const fn = e[`${prefix}ecs_toggle_component`];
      if (typeof fn !== 'function') return false;
      const h = handleOf();
      if (h === 0n) return false;
      const ok = (fn(h, BigInt(entityRaw), compId >>> 0, add ? 1 : 0) >>> 0) === 1;
      if (ok) notifyMutated();
      return ok;
    },

    despawn(entityRaw) {
      const e = getExp();
      if (!e) return false;
      const fn = e[`${prefix}ecs_despawn`];
      if (typeof fn !== 'function') return false;
      const h = handleOf();
      if (h === 0n) return false;
      const ok = (fn(h, BigInt(entityRaw)) >>> 0) === 1;
      if (ok) notifyMutated();
      return ok;
    },

    dispose() {
      const e = lastExports;
      if (e && ptr !== 0 && typeof e.blood_free === 'function') {
        e.blood_free(ptr, cap);
      }
      lastExports = null;
      ptr = 0;
      cap = 0;
    },
  };
}

/**
 * Shared ECS World TreeView + Live Component State Editor.
 */
export class EcsWorldExplorer {
  constructor({ containerEl, bridge, accent = '#4df0ff', onStatus = null } = {}) {
    this.containerEl = containerEl;
    this.bridge = bridge || null;
    this.accent = accent;
    this.onStatus = typeof onStatus === 'function' ? onStatus : null;

    this._active = false;
    this._autoPoll = true;
    this._pollTimer = 0;
    this._summary = null;
    this._compMap = new Map();
    this._filterText = '';
    this._filterCompId = null;
    this._compsOpen = true;
    this._archsOpen = true;
    this._expandedArchs = new Set();
    this._archPages = new Map(); // archId -> { offset, total, entities }
    this._selectedRaw = null;
    this._entity = null;
    this._dirtyComps = new Set();
    this._byteModes = new Map(); // compId -> 'hex'|'u8'|'u32'|'f32'
    this._draftValues = new Map(); // compId -> float[] | string
    this._cardRefs = new Map(); // compId -> DOM refs
    this._despawnConfirmUntil = 0;
    this._toastTimer = 0;
    this._disposed = false;

    injectStylesOnce();
    this._mount();
  }

  _mount() {
    if (!this.containerEl || typeof document === 'undefined') return;
    const root = el('div', 'ee-root');
    root.style.setProperty('--ee-accent', this.accent);
    this._root = root;

    // ── Left Pane: World TreeView ──
    const left = el('div', 'ee-pane ee-left');

    const toolbar = el('div', 'ee-toolbar');
    this._filterInput = el('input', 'ee-input ee-filter-input');
    this._filterInput.type = 'text';
    this._filterInput.placeholder = 'Filter or #entityId + Enter';
    this._filterInput.addEventListener('input', () => {
      this._filterText = this._filterInput.value.trim().toLowerCase();
      this._renderTree();
    });
    this._filterInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const m = this._filterInput.value.trim().match(/^#?(\d+)$/);
        if (m) {
          e.preventDefault();
          this.selectEntity(m[1]);
        }
      }
    });

    this._autoBtn = el('button', 'ee-btn is-on', 'Auto');
    this._autoBtn.type = 'button';
    this._autoBtn.title = 'Toggle live polling (300ms)';
    this._autoBtn.addEventListener('click', () => {
      this._autoPoll = !this._autoPoll;
      this._autoBtn.classList.toggle('is-on', this._autoPoll);
      this._syncPollTimer();
    });

    const refreshBtn = el('button', 'ee-btn', '↻');
    refreshBtn.type = 'button';
    refreshBtn.title = 'Refresh ECS world tree';
    refreshBtn.addEventListener('click', () => this.refresh());

    toolbar.appendChild(this._filterInput);
    toolbar.appendChild(this._autoBtn);
    toolbar.appendChild(refreshBtn);
    left.appendChild(toolbar);

    this._metaBar = el('div', 'ee-meta-bar');
    left.appendChild(this._metaBar);

    this._treeScroll = el('div', 'ee-scroll');
    left.appendChild(this._treeScroll);

    // ── Right Pane: Entity State Editor ──
    const right = el('div', 'ee-pane ee-right');
    this._inspHdr = el('div', 'ee-insp-hdr');
    right.appendChild(this._inspHdr);

    this._toastEl = el('div', 'ee-toast');
    right.appendChild(this._toastEl);

    this._cardsEl = el('div', 'ee-cards');
    this._cardsEl.appendChild(el('div', 'ee-empty', 'Expand an archetype and click an entity, or type #index in the filter box and press Enter.'));
    right.appendChild(this._cardsEl);

    root.appendChild(left);
    root.appendChild(right);
    this.containerEl.innerHTML = '';
    this.containerEl.appendChild(root);
  }

  _showToast(msg, level = 'ok') {
    if (!this._toastEl) return;
    this._toastEl.textContent = msg;
    this._toastEl.className = `ee-toast show ${level}`;
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      if (this._toastEl) this._toastEl.className = 'ee-toast';
    }, 2400);
    if (this.onStatus) this.onStatus(msg, level);
  }

  setActive(active) {
    const next = Boolean(active);
    if (this._active === next) return;
    this._active = next;
    this._syncPollTimer();
    if (next) this.refresh();
  }

  _syncPollTimer() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = 0;
    }
    if (this._active && this._autoPoll && !this._disposed) {
      this._pollTimer = setInterval(() => this._pollTick(), POLL_INTERVAL_MS);
    }
  }

  _pollTick() {
    if (!this._active || this._disposed || !this.bridge || !this.bridge.isSupported()) return;
    const sum = this.bridge.readSummary();
    if (sum) {
      const prevArchSig = this._summarySig(this._summary);
      this._setSummary(sum);
      if (this._summarySig(sum) !== prevArchSig) {
        this._renderTree();
      } else {
        this._renderMetaBar();
      }
    }
    if (this._selectedRaw !== null) {
      const ent = this.bridge.readEntity(this._selectedRaw);
      if (!ent || !ent.alive) {
        this._entity = null;
        this._dirtyComps.clear();
        this._draftValues.clear();
        this._renderEntityFull();
      } else if (this._entity && this._entity.raw === ent.raw && this._sameCompSet(this._entity, ent)) {
        this._entity = ent;
        this._patchEntityValues(ent);
      } else {
        this._entity = ent;
        this._renderEntityFull();
      }
    }
  }

  _summarySig(s) {
    if (!s) return '';
    const cs = Array.isArray(s.components) ? s.components.length : 0;
    const as = Array.isArray(s.archetypes) ? s.archetypes.map((a) => `${a.id}:${a.count}`).join(',') : '';
    return `${cs}|${as}`;
  }

  _sameCompSet(a, b) {
    const ac = a && Array.isArray(a.components) ? a.components : [];
    const bc = b && Array.isArray(b.components) ? b.components : [];
    if (ac.length !== bc.length) return false;
    for (let i = 0; i < ac.length; i += 1) {
      if (ac[i].id !== bc[i].id) return false;
    }
    return true;
  }

  _setSummary(sum) {
    this._summary = sum;
    this._compMap.clear();
    if (sum && Array.isArray(sum.components)) {
      for (const c of sum.components) {
        this._compMap.set(c.id, c);
      }
    }
  }

  refresh() {
    if (this._disposed || !this.bridge) return;
    if (!this.bridge.isSupported()) {
      this._treeScroll.innerHTML = '';
      this._treeScroll.appendChild(el('div', 'ee-empty', 'WASM ECS inspector exports not available in this build.'));
      return;
    }
    const sum = this.bridge.readSummary();
    if (sum) {
      this._setSummary(sum);
    }
    for (const archId of this._expandedArchs) {
      const prev = this._archPages.get(archId);
      const offset = prev ? prev.offset : 0;
      const page = this.bridge.readArchetype(archId, offset, PAGE_SIZE);
      if (page) this._archPages.set(archId, page);
    }
    this._renderMetaBar();
    this._renderTree();
    if (this._selectedRaw !== null) {
      const ent = this.bridge.readEntity(this._selectedRaw);
      this._entity = ent && ent.alive ? ent : null;
      this._renderEntityFull();
    }
  }

  selectEntity(entityRaw) {
    if (!this.bridge || !this.bridge.isSupported()) return;
    const ent = this.bridge.readEntity(entityRaw);
    this._dirtyComps.clear();
    this._draftValues.clear();
    this._despawnConfirmUntil = 0;
    if (!ent || !ent.alive) {
      this._selectedRaw = null;
      this._entity = null;
      this._renderEntityFull();
      this._showToast(`Entity ${entityRaw} not alive`, 'warn');
      return;
    }
    this._selectedRaw = ent.raw;
    this._entity = ent;
    this._renderTree();
    this._renderEntityFull();
  }

  _compLabel(id) {
    const c = this._compMap.get(id);
    return c && c.key ? c.key : `comp#${id}`;
  }

  _renderMetaBar() {
    if (!this._metaBar) return;
    const s = this._summary;
    this._metaBar.innerHTML = '';
    const mk = (lbl, val) => {
      const sp = el('span', '', `${lbl} `);
      sp.appendChild(el('strong', '', val));
      return sp;
    };
    this._metaBar.appendChild(mk('T', s ? s.tick : '—'));
    this._metaBar.appendChild(mk('ENT', s ? s.liveCount : '—'));
    this._metaBar.appendChild(mk('ARCH', s ? s.archetypes.length : '—'));
    this._metaBar.appendChild(mk('EDGE', s ? s.edgeCount : '—'));
    if (this._filterCompId !== null) {
      const chip = el('span', 'ee-filter-chip', `${this._compLabel(this._filterCompId)} ×`);
      chip.title = 'Clear component filter';
      chip.addEventListener('click', () => {
        this._filterCompId = null;
        this._renderMetaBar();
        this._renderTree();
      });
      this._metaBar.appendChild(chip);
    }
  }

  _renderTree() {
    if (!this._treeScroll) return;
    this._renderMetaBar();
    this._treeScroll.innerHTML = '';
    const s = this._summary;
    if (!s) {
      this._treeScroll.appendChild(el('div', 'ee-empty', 'Loading ECS world…'));
      return;
    }

    const q = this._filterText;
    const comps = Array.isArray(s.components) ? s.components : [];
    const filteredComps = q
      ? comps.filter((c) => `${c.key} ${c.id} ${c.storage} ${c.kind}`.toLowerCase().includes(q))
      : comps;

    // ── Components Schema Branch ──
    const compHdr = el('div', 'ee-section-hdr');
    compHdr.appendChild(el('span', '', `${this._compsOpen ? '▾' : '▸'} Components (${filteredComps.length})`));
    compHdr.addEventListener('click', () => {
      this._compsOpen = !this._compsOpen;
      this._renderTree();
    });
    this._treeScroll.appendChild(compHdr);

    if (this._compsOpen) {
      for (const c of filteredComps) {
        const row = el('div', `ee-row${this._filterCompId === c.id ? ' is-active' : ''}`);
        row.appendChild(el('span', 'ee-row-name', c.key || `#${c.id}`));
        const kindTxt = c.kind === 'Floats' ? `f32×${c.lanes}` : c.kind === 'Bytes' ? `B[${c.stride}]` : c.kind;
        row.appendChild(el('span', 'ee-row-badge', `${c.storage}·${kindTxt}`));
        row.title = `Click to filter archetypes containing ${c.key}`;
        row.addEventListener('click', () => {
          this._filterCompId = this._filterCompId === c.id ? null : c.id;
          this._renderTree();
        });
        this._treeScroll.appendChild(row);
      }
    }

    // ── Archetypes & Entities Branch ──
    const archs = Array.isArray(s.archetypes) ? s.archetypes : [];
    const filteredArchs = archs.filter((a) => {
      if (this._filterCompId !== null && !a.components.includes(this._filterCompId)) return false;
      if (!q) return true;
      const sig = a.components.map((id) => this._compLabel(id)).join(' ').toLowerCase();
      return sig.includes(q) || `arch ${a.id}`.includes(q) || `${a.id}`.includes(q);
    });

    const archHdr = el('div', 'ee-section-hdr');
    archHdr.appendChild(el('span', '', `${this._archsOpen ? '▾' : '▸'} Archetypes (${filteredArchs.length})`));
    archHdr.addEventListener('click', () => {
      this._archsOpen = !this._archsOpen;
      this._renderTree();
    });
    this._treeScroll.appendChild(archHdr);

    if (this._archsOpen) {
      for (const a of filteredArchs) {
        const expanded = this._expandedArchs.has(a.id);
        const sig = a.components.length
          ? a.components.map((id) => this._compLabel(id)).join(' · ')
          : '<empty>';
        const row = el('div', 'ee-row ee-arch-row');
        row.appendChild(el('span', 'ee-row-name', `${expanded ? '▾' : '▸'} #${a.id} ${sig}`));
        row.appendChild(el('span', 'ee-row-badge', `${a.count}`));
        row.title = sig;
        row.addEventListener('click', () => {
          if (this._expandedArchs.has(a.id)) {
            this._expandedArchs.delete(a.id);
          } else {
            this._expandedArchs.add(a.id);
            const page = this.bridge.readArchetype(a.id, 0, PAGE_SIZE);
            if (page) this._archPages.set(a.id, page);
          }
          this._renderTree();
        });
        this._treeScroll.appendChild(row);

        if (expanded) {
          const page = this._archPages.get(a.id);
          if (page && Array.isArray(page.entities)) {
            for (const ent of page.entities) {
              const er = el('div', `ee-row ee-ent-row${this._selectedRaw === ent.raw ? ' is-active' : ''}`);
              er.appendChild(el('span', 'ee-row-name', `Entity #${ent.index}`));
              er.appendChild(el('span', 'ee-row-badge', `g${ent.gen}`));
              er.addEventListener('click', (ev) => {
                ev.stopPropagation();
                this.selectEntity(ent.raw);
              });
              this._treeScroll.appendChild(er);
            }
            if (page.total > PAGE_SIZE) {
              const pager = el('div', 'ee-pager');
              const start = page.offset + 1;
              const end = Math.min(page.total, page.offset + page.entities.length);
              pager.appendChild(el('span', '', `${start}–${end} / ${page.total}`));
              const btns = el('span', 'ee-pager-btns');
              const prevBtn = el('button', 'ee-btn', 'Prev');
              prevBtn.type = 'button';
              prevBtn.disabled = page.offset <= 0;
              prevBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const nextOff = Math.max(0, page.offset - PAGE_SIZE);
                const nextPage = this.bridge.readArchetype(a.id, nextOff, PAGE_SIZE);
                if (nextPage) this._archPages.set(a.id, nextPage);
                this._renderTree();
              });
              const nextBtn = el('button', 'ee-btn', 'Next');
              nextBtn.type = 'button';
              nextBtn.disabled = page.offset + PAGE_SIZE >= page.total;
              nextBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const nextOff = page.offset + PAGE_SIZE;
                const nextPage = this.bridge.readArchetype(a.id, nextOff, PAGE_SIZE);
                if (nextPage) this._archPages.set(a.id, nextPage);
                this._renderTree();
              });
              btns.appendChild(prevBtn);
              btns.appendChild(nextBtn);
              pager.appendChild(btns);
              this._treeScroll.appendChild(pager);
            }
          }
        }
      }
    }
  }

  _applyComponent(comp) {
    if (!this._entity || !this.bridge) return false;
    const raw = this._entity.raw;
    const cid = comp.id;
    const draft = this._draftValues.get(cid);
    let ok = false;
    if (comp.kind === 'Floats') {
      const vals = Array.isArray(draft) ? draft.map((v) => Number(v)) : (comp.values || []);
      if (!vals.every((v) => Number.isFinite(v))) {
        this._showToast(`${comp.key}: invalid float`, 'err');
        return false;
      }
      ok = this.bridge.setFloats(raw, cid, vals);
    } else if (comp.kind === 'Words') {
      const parsed = parseBigIntInput(draft !== undefined ? draft : comp.word);
      if (parsed === null) {
        this._showToast(`${comp.key}: invalid u64`, 'err');
        return false;
      }
      ok = this.bridge.setWord(raw, cid, parsed);
    } else if (comp.kind === 'Bytes' || comp.kind === 'Blobs') {
      const mode = this._byteModes.get(cid) || 'hex';
      const parsed = parseBytesInput(
        draft !== undefined ? draft : formatBytesView(comp.bytes, mode),
        mode,
        comp.kind === 'Bytes' ? comp.stride : undefined,
      );
      if (!parsed) {
        this._showToast(`${comp.key}: invalid ${mode} bytes`, 'err');
        return false;
      }
      ok = this.bridge.setBytes(raw, cid, parsed);
    }
    if (ok) {
      this._dirtyComps.delete(cid);
      this._draftValues.delete(cid);
      const refreshed = this.bridge.readEntity(raw);
      if (refreshed && refreshed.alive) {
        this._entity = refreshed;
      }
      this._renderEntityFull();
      this._showToast(`Applied ${comp.key} ✓`, 'ok');
      return true;
    }
    this._showToast(`Rejected ${comp.key} (size/type mismatch)`, 'err');
    return false;
  }

  _applyAllDirty() {
    if (!this._entity) return;
    let applied = 0;
    const comps = Array.isArray(this._entity.components) ? [...this._entity.components] : [];
    for (const c of comps) {
      if (this._dirtyComps.has(c.id)) {
        if (this._applyComponent(c)) applied += 1;
      }
    }
    if (applied > 0) this._showToast(`Applied ${applied} component(s) ✓`, 'ok');
  }

  _renderEntityHeader() {
    if (!this._inspHdr) return;
    this._inspHdr.innerHTML = '';
    if (!this._entity) {
      this._inspHdr.appendChild(el('span', 'ee-insp-sub', 'No entity selected'));
      return;
    }
    const e = this._entity;
    const titleWrap = el('div', 'ee-card-left');
    titleWrap.appendChild(el('span', 'ee-insp-title', `Entity #${e.index}`));
    titleWrap.appendChild(el('span', 'ee-insp-sub', `g${e.gen} · Arch #${e.archetypeId} · T${e.tick}`));
    if (this._dirtyComps.size > 0) {
      titleWrap.appendChild(el('span', 'ee-insp-sub', `(${this._dirtyComps.size} dirty)`));
    }
    this._inspHdr.appendChild(titleWrap);

    const actions = el('div', 'ee-insp-actions');
    const applyAllBtn = el('button', 'ee-btn is-accent', 'Apply All');
    applyAllBtn.type = 'button';
    applyAllBtn.disabled = this._dirtyComps.size === 0;
    applyAllBtn.addEventListener('click', () => this._applyAllDirty());

    const revertBtn = el('button', 'ee-btn', 'Revert');
    revertBtn.type = 'button';
    revertBtn.disabled = this._dirtyComps.size === 0;
    revertBtn.addEventListener('click', () => {
      this._dirtyComps.clear();
      this._draftValues.clear();
      const fresh = this.bridge.readEntity(e.raw);
      if (fresh && fresh.alive) this._entity = fresh;
      this._renderEntityFull();
    });

    // + Add Component selector
    const present = new Set((e.components || []).map((c) => c.id));
    const missing = this._summary && Array.isArray(this._summary.components)
      ? this._summary.components.filter((c) => !present.has(c.id))
      : [];
    const addSel = el('select', 'ee-select');
    addSel.disabled = missing.length === 0;
    const placeholder = el('option', '', missing.length ? '+ Component…' : 'All attached');
    placeholder.value = '';
    addSel.appendChild(placeholder);
    for (const c of missing) {
      const opt = el('option', '', `${c.key} (${c.kind})`);
      opt.value = String(c.id);
      addSel.appendChild(opt);
    }
    const addBtn = el('button', 'ee-btn', 'Add');
    addBtn.type = 'button';
    addBtn.disabled = missing.length === 0;
    addBtn.addEventListener('click', () => {
      const cid = Number(addSel.value);
      if (!Number.isFinite(cid) || cid <= 0) return;
      if (this.bridge.toggleComponent(e.raw, cid, true)) {
        this._showToast(`Added ${this._compLabel(cid)} ✓`, 'ok');
        this.refresh();
      } else {
        this._showToast(`Failed to add ${this._compLabel(cid)}`, 'err');
      }
    });

    const isConfirm = Date.now() < this._despawnConfirmUntil;
    const despawnBtn = el('button', `ee-btn is-danger${isConfirm ? ' is-confirm' : ''}`, isConfirm ? 'Confirm?' : 'Despawn');
    despawnBtn.type = 'button';
    despawnBtn.addEventListener('click', () => {
      if (Date.now() < this._despawnConfirmUntil) {
        this._despawnConfirmUntil = 0;
        if (this.bridge.despawn(e.raw)) {
          this._showToast(`Despawned #${e.index}`, 'ok');
          this._selectedRaw = null;
          this._entity = null;
          this._dirtyComps.clear();
          this._draftValues.clear();
          this.refresh();
        } else {
          this._showToast(`Entity #${e.index} is protected by simulation`, 'warn');
          this._renderEntityHeader();
        }
      } else {
        this._despawnConfirmUntil = Date.now() + 2600;
        this._renderEntityHeader();
      }
    });

    actions.appendChild(applyAllBtn);
    actions.appendChild(revertBtn);
    actions.appendChild(addSel);
    actions.appendChild(addBtn);
    actions.appendChild(despawnBtn);
    this._inspHdr.appendChild(actions);
  }

  _markDirty(compId, draft) {
    this._dirtyComps.add(compId);
    this._draftValues.set(compId, draft);
    const ref = this._cardRefs.get(compId);
    if (ref) {
      ref.card.classList.add('is-dirty');
      if (ref.applyBtn) ref.applyBtn.disabled = false;
    }
    this._renderEntityHeader();
  }

  _renderEntityFull() {
    this._cardRefs.clear();
    this._renderEntityHeader();
    if (!this._cardsEl) return;
    this._cardsEl.innerHTML = '';

    if (!this._entity) {
      this._cardsEl.appendChild(el('div', 'ee-empty', 'Expand an archetype and click an entity, or type #index in the filter box and press Enter.'));
      return;
    }

    const e = this._entity;
    const comps = Array.isArray(e.components) ? e.components : [];
    for (const c of comps) {
      const card = el('div', `ee-card${this._dirtyComps.has(c.id) ? ' is-dirty' : ''}`);
      const hdr = el('div', 'ee-card-hdr');
      const left = el('div', 'ee-card-left');
      left.appendChild(el('span', 'ee-card-key', c.key || `comp#${c.id}`));
      const kindTxt = c.kind === 'Floats' ? `f32×${c.lanes}` : c.kind === 'Bytes' ? `Bytes[${c.stride}]` : c.kind;
      left.appendChild(el('span', 'ee-card-meta', `${c.storage} · ${kindTxt} · Δt ${c.changedTick}`));
      hdr.appendChild(left);

      const right = el('div', 'ee-card-right');
      if (c.enableable) {
        const lbl = el('label', 'ee-enable-lbl');
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = Boolean(c.enabled);
        chk.addEventListener('change', () => {
          if (this.bridge.setEnabled(e.raw, c.id, chk.checked)) {
            this._showToast(`${c.key}: ${chk.checked ? 'enabled' : 'disabled'}`, 'ok');
          } else {
            chk.checked = !chk.checked;
            this._showToast(`Failed to toggle ${c.key}`, 'err');
          }
        });
        lbl.appendChild(chk);
        lbl.appendChild(el('span', '', 'on'));
        right.appendChild(lbl);
      }

      let applyBtn = null;
      if (c.kind !== 'Tag') {
        applyBtn = el('button', 'ee-btn is-accent', 'Apply');
        applyBtn.type = 'button';
        applyBtn.disabled = !this._dirtyComps.has(c.id);
        applyBtn.addEventListener('click', () => this._applyComponent(c));
        right.appendChild(applyBtn);
      }

      const remBtn = el('button', 'ee-btn is-danger', '×');
      remBtn.type = 'button';
      remBtn.title = `Remove ${c.key}`;
      remBtn.addEventListener('click', () => {
        if (this.bridge.toggleComponent(e.raw, c.id, false)) {
          this._dirtyComps.delete(c.id);
          this._draftValues.delete(c.id);
          this._showToast(`Removed ${c.key}`, 'ok');
          this.refresh();
        } else {
          this._showToast(`Failed to remove ${c.key}`, 'err');
        }
      });
      right.appendChild(remBtn);
      hdr.appendChild(right);
      card.appendChild(hdr);

      const body = el('div', 'ee-card-body');
      const ref = { card, applyBtn, tickSpan: hdr.querySelector('.ee-card-meta'), inputs: [], wordInput: null, bytesInput: null };

      if (c.kind === 'Tag') {
        body.appendChild(el('span', 'ee-tag-pill', 'Tag component (no payload)'));
      } else if (c.kind === 'Floats') {
        const grid = el('div', 'ee-lanes');
        const vals = this._dirtyComps.has(c.id) && Array.isArray(this._draftValues.get(c.id))
          ? this._draftValues.get(c.id)
          : (c.values || []);
        for (let k = 0; k < vals.length; k += 1) {
          const lw = el('div', 'ee-lane');
          lw.appendChild(el('span', 'ee-lane-lbl', `[${k}]`));
          const inp = el('input', 'ee-input ee-lane-input');
          inp.type = 'number';
          inp.step = 'any';
          inp.value = String(vals[k]);
          inp.addEventListener('input', () => {
            const cur = ref.inputs.map((x) => x.value);
            this._markDirty(c.id, cur);
          });
          inp.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              this._applyComponent(c);
            }
          });
          ref.inputs.push(inp);
          lw.appendChild(inp);
          grid.appendChild(lw);
        }
        body.appendChild(grid);
      } else if (c.kind === 'Words') {
        const inp = el('input', 'ee-input');
        inp.type = 'text';
        inp.value = this._dirtyComps.has(c.id) ? String(this._draftValues.get(c.id)) : String(c.word ?? '0');
        inp.addEventListener('input', () => this._markDirty(c.id, inp.value));
        inp.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            this._applyComponent(c);
          }
        });
        ref.wordInput = inp;
        body.appendChild(inp);
      } else if (c.kind === 'Bytes' || c.kind === 'Blobs') {
        const bytesArr = Array.isArray(c.bytes) ? c.bytes : [];
        const canWord = bytesArr.length >= 4 && bytesArr.length % 4 === 0;
        const mode = this._byteModes.get(c.id) || 'hex';
        const modesRow = el('div', 'ee-bytes-modes');
        const modes = canWord ? ['hex', 'u8', 'u32', 'f32'] : ['hex', 'u8'];
        for (const m of modes) {
          const mb = el('button', `ee-btn${mode === m ? ' is-on' : ''}`, m);
          mb.type = 'button';
          mb.addEventListener('click', () => {
            this._byteModes.set(c.id, m);
            this._draftValues.delete(c.id);
            this._dirtyComps.delete(c.id);
            this._renderEntityFull();
          });
          modesRow.appendChild(mb);
        }
        body.appendChild(modesRow);

        const ta = el('textarea', 'ee-input ee-bytes-input');
        ta.value = this._dirtyComps.has(c.id)
          ? String(this._draftValues.get(c.id))
          : formatBytesView(bytesArr, mode);
        ta.addEventListener('input', () => this._markDirty(c.id, ta.value));
        ref.bytesInput = ta;
        body.appendChild(ta);
      }

      card.appendChild(body);
      this._cardRefs.set(c.id, ref);
      this._cardsEl.appendChild(card);
    }

    // Outgoing Relations section
    const rels = Array.isArray(e.relations) ? e.relations : [];
    if (rels.length > 0) {
      const rCard = el('div', 'ee-card');
      const rHdr = el('div', 'ee-card-hdr');
      rHdr.appendChild(el('span', 'ee-card-key', `Relations (${rels.length})`));
      rCard.appendChild(rHdr);
      const rBody = el('div', 'ee-card-body');
      for (const rel of rels) {
        const row = el('div', 'ee-rel-row');
        row.appendChild(el('span', 'ee-card-meta', rel.relKey || `rel#${rel.relId}`));
        const link = el('button', 'ee-rel-link', `→ Entity #${rel.dstIndex} g${rel.dstGen}`);
        link.type = 'button';
        link.addEventListener('click', () => this.selectEntity(rel.dstRaw));
        row.appendChild(link);
        rBody.appendChild(row);
      }
      rCard.appendChild(rBody);
      this._cardsEl.appendChild(rCard);
    }
  }

  _patchEntityValues(ent) {
    this._renderEntityHeader();
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    for (const c of ent.components || []) {
      const ref = this._cardRefs.get(c.id);
      if (!ref) continue;
      if (ref.tickSpan) {
        const kindTxt = c.kind === 'Floats' ? `f32×${c.lanes}` : c.kind === 'Bytes' ? `Bytes[${c.stride}]` : c.kind;
        ref.tickSpan.textContent = `${c.storage} · ${kindTxt} · Δt ${c.changedTick}`;
      }
      if (this._dirtyComps.has(c.id)) continue;
      if (c.kind === 'Floats' && Array.isArray(c.values)) {
        for (let k = 0; k < ref.inputs.length && k < c.values.length; k += 1) {
          if (ref.inputs[k] !== active) {
            const nextVal = String(c.values[k]);
            if (ref.inputs[k].value !== nextVal) ref.inputs[k].value = nextVal;
          }
        }
      } else if (c.kind === 'Words' && ref.wordInput && ref.wordInput !== active) {
        const nextVal = String(c.word ?? '0');
        if (ref.wordInput.value !== nextVal) ref.wordInput.value = nextVal;
      } else if ((c.kind === 'Bytes' || c.kind === 'Blobs') && ref.bytesInput && ref.bytesInput !== active) {
        const mode = this._byteModes.get(c.id) || 'hex';
        const nextVal = formatBytesView(c.bytes, mode);
        if (ref.bytesInput.value !== nextVal) ref.bytesInput.value = nextVal;
      }
    }
  }

  dispose() {
    this._disposed = true;
    this._active = false;
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = 0;
    }
    if (this._toastTimer) {
      clearTimeout(this._toastTimer);
      this._toastTimer = 0;
    }
  }
}
