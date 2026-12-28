// WebAssembly bridge for /docs.wasm.

export interface SonarEntitySnap {
  raw: string;
  hex: string;
  index: number;
  gen: number;
  label: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  depth: number;
  pinged: boolean;
  matched: boolean;
  arch_label: string;
}

export interface SonarDemoSnap {
  tick: number;
  ping_x: number;
  ping_y: number;
  ping_r: number;
  ping_active: boolean;
  ping_count: number;
  observer_hits: number;
  queue_len: number;
  matched_count: number;
  last_event: string;
  recent_blips: number[];
  entities: SonarEntitySnap[];
}

export interface TreeNodeSnap {
  raw: string;
  hex: string;
  index: number;
  gen: number;
  label: string;
  parent: string;
  depth: number;
  x: number;
  y: number;
  arch_label: string;
}

export interface PrefabInstanceSnap {
  raw: string;
  hex: string;
  index: number;
  gen: number;
  label: string;
  hp: number;
  hp_overridden: boolean;
  armor: number;
  x: number;
  y: number;
  arch_label: string;
}

export interface RelationDemoSnap {
  tick: number;
  last_event: string;
  cycle_rejected: boolean;
  tree: TreeNodeSnap[];
  prefab_hp: number;
  prefab_armor: number;
  instances: PrefabInstanceSnap[];
}

export interface SpatialEntitySnap {
  raw: string;
  hex: string;
  index: number;
  gen: number;
  label: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  dormant: boolean;
  cx: number;
  cy: number;
  arch_label: string;
}

export interface RollbackHistoryEntry {
  tick: number;
  hash: string;
}

export interface SpatialRollbackSnap {
  tick: number;
  checksum: string;
  grid_cells: number;
  obs_x: number;
  obs_y: number;
  obs_hw: number;
  obs_hh: number;
  last_shock_x: number;
  last_shock_y: number;
  last_shock_tick: number;
  last_event: string;
  entities: SpatialEntitySnap[];
  active_count: number;
  history: RollbackHistoryEntry[];
}

export interface ScriptEntitySnap {
  raw: string;
  hex: string;
  index: number;
  gen: number;
  label: string;
  x: number;
  y: number;
  hp: number;
  arch_label: string;
}

export interface ScriptDemoSnap {
  tick: number;
  status: string;
  error: string;
  beacon_x: number;
  beacon_y: number;
  invocations: number;
  steps: number;
  pulses: number[];
  entities: ScriptEntitySnap[];
}

interface DocsWasmExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (size: number, align: number) => number;
  blood_free: (ptr: number, size: number) => void;
  docs_init: () => bigint | number;
  docs_destroy: (handle: bigint) => void;

  docs_sonar_step: (h: bigint, dt: number) => void;
  docs_sonar_ping: (h: bigint, x: number, y: number) => void;
  docs_sonar_reset: (h: bigint) => void;
  docs_sonar_json: (h: bigint, pingedOnly: number, ptr: number, len: number) => number;

  docs_rel_step: (h: bigint, dt: number) => void;
  docs_rel_add_child: (h: bigint, parentRaw: bigint) => void;
  docs_rel_reparent: (h: bigint, childRaw: bigint, parentRaw: bigint) => void;
  docs_rel_try_cycle: (h: bigint) => void;
  docs_rel_despawn: (h: bigint, raw: bigint) => void;
  docs_rel_instantiate: (h: bigint) => void;
  docs_rel_set_prefab_hp: (h: bigint, hp: bigint) => void;
  docs_rel_override_hp: (h: bigint, raw: bigint, hp: bigint) => void;
  docs_rel_reset: (h: bigint) => void;
  docs_rel_json: (h: bigint, ptr: number, len: number) => number;

  docs_sr_step: (h: bigint, dt: number) => void;
  docs_sr_observer: (h: bigint, cx: number, cy: number, hw: number, hh: number) => void;
  docs_sr_restore: (h: bigint, tick: bigint) => void;
  docs_sr_shockwave: (h: bigint, x: number, y: number) => void;
  docs_sr_late_input: (h: bigint, ticksBack: bigint) => void;
  docs_sr_reset: (h: bigint) => void;
  docs_sr_json: (h: bigint, ptr: number, len: number) => number;

  docs_ps_step: (h: bigint, dt: number) => void;
  docs_ps_beacon: (h: bigint, bx: number, by: number) => void;
  docs_ps_upsert: (h: bigint, ptr: number, len: number) => number;
  docs_ps_reset: (h: bigint) => void;
  docs_ps_json: (h: bigint, ptr: number, len: number) => number;
}

class WasmBuffer {
  private e: DocsWasmExports;
  private ptr = 0;
  private bytes = 0;

  constructor(exports: DocsWasmExports) {
    this.e = exports;
  }

  ensure(needed: number): number {
    const req = Math.max(needed, 16) >>> 0;
    if (req <= this.bytes && this.ptr !== 0) return this.ptr;
    const next = Math.max(req, this.bytes ? this.bytes * 2 : 512) >>> 0;
    if (this.ptr !== 0) {
      this.e.blood_free(this.ptr, this.bytes);
    }
    const p = this.e.blood_alloc(next, 16) >>> 0;
    if (!p) throw new Error(`blood_alloc(${next}) returned 0`);
    this.ptr = p;
    this.bytes = next;
    return p;
  }

  free(): void {
    if (this.ptr !== 0) {
      this.e.blood_free(this.ptr, this.bytes);
      this.ptr = 0;
      this.bytes = 0;
    }
  }
}

export class DocsWasm {
  private e: DocsWasmExports;
  private h: bigint;
  private outBuf: WasmBuffer;
  private inBuf: WasmBuffer;
  private enc = new TextEncoder();
  private dec = new TextDecoder();

  private constructor(exports: DocsWasmExports, handle: bigint) {
    this.e = exports;
    this.h = handle;
    this.outBuf = new WasmBuffer(exports);
    this.inBuf = new WasmBuffer(exports);
  }

  static async load(url = "/docs.wasm"): Promise<DocsWasm> {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    let instance: WebAssembly.Instance;
    if (typeof WebAssembly.instantiateStreaming === "function") {
      try {
        const result = await WebAssembly.instantiateStreaming(res.clone(), {});
        instance = result.instance;
      } catch {
        const buf = await res.arrayBuffer();
        const result = (await WebAssembly.instantiate(buf, {})) as unknown as WebAssembly.WebAssemblyInstantiatedSource;
        instance = result.instance;
      }
    } else {
      const buf = await res.arrayBuffer();
      const result = (await WebAssembly.instantiate(buf, {})) as unknown as WebAssembly.WebAssemblyInstantiatedSource;
      instance = result.instance;
    }
    const exports = instance.exports as unknown as DocsWasmExports;
    if (typeof exports.__wasm_call_ctors === "function") {
      exports.__wasm_call_ctors();
    }
    const handle = BigInt(exports.docs_init());
    if (handle === 0n) throw new Error("docs_init returned 0");
    return new DocsWasm(exports, handle);
  }

  destroy(): void {
    if (this.h === 0n) return;
    this.outBuf.free();
    this.inBuf.free();
    this.e.docs_destroy(this.h);
    this.h = 0n;
  }

  private readJson<T>(call: (ptr: number, len: number) => number): T {
    const need = call(0, 0) >>> 0;
    if (need === 0) throw new Error("empty JSON response from docs.wasm");
    const ptr = this.outBuf.ensure(need);
    const got = call(ptr, need) >>> 0;
    const text = this.dec.decode(new Uint8Array(this.e.memory.buffer, ptr, Math.min(got, need)));
    return JSON.parse(text) as T;
  }

  // Abyssal Sonar showcase
  sonarSnap(pingedOnly = false): SonarDemoSnap {
    return this.readJson<SonarDemoSnap>((p, n) =>
      this.e.docs_sonar_json(this.h, pingedOnly ? 1 : 0, p, n),
    );
  }
  sonarStep(dt: number, pingedOnly = false): SonarDemoSnap {
    this.e.docs_sonar_step(this.h, dt);
    return this.sonarSnap(pingedOnly);
  }
  sonarPing(x: number, y: number, pingedOnly = false): SonarDemoSnap {
    this.e.docs_sonar_ping(this.h, x, y);
    return this.sonarSnap(pingedOnly);
  }
  sonarReset(pingedOnly = false): SonarDemoSnap {
    this.e.docs_sonar_reset(this.h);
    return this.sonarSnap(pingedOnly);
  }

  // Leviathan & Brood showcase
  relSnap(): RelationDemoSnap {
    return this.readJson<RelationDemoSnap>((p, n) => this.e.docs_rel_json(this.h, p, n));
  }
  relStep(dt: number): RelationDemoSnap {
    this.e.docs_rel_step(this.h, dt);
    return this.relSnap();
  }
  relAddChild(parentRaw: string): RelationDemoSnap {
    this.e.docs_rel_add_child(this.h, BigInt(parentRaw));
    return this.relSnap();
  }
  relReparent(childRaw: string, parentRaw: string): RelationDemoSnap {
    this.e.docs_rel_reparent(this.h, BigInt(childRaw), BigInt(parentRaw));
    return this.relSnap();
  }
  relTryCycle(): RelationDemoSnap {
    this.e.docs_rel_try_cycle(this.h);
    return this.relSnap();
  }
  relDespawn(raw: string): RelationDemoSnap {
    this.e.docs_rel_despawn(this.h, BigInt(raw));
    return this.relSnap();
  }
  relInstantiate(): RelationDemoSnap {
    this.e.docs_rel_instantiate(this.h);
    return this.relSnap();
  }
  relSetPrefabHp(hp: number): RelationDemoSnap {
    this.e.docs_rel_set_prefab_hp(this.h, BigInt(Math.max(1, Math.round(hp))));
    return this.relSnap();
  }
  relOverrideHp(raw: string, hp: number): RelationDemoSnap {
    this.e.docs_rel_override_hp(this.h, BigInt(raw), BigInt(Math.max(0, Math.round(hp))));
    return this.relSnap();
  }
  relReset(): RelationDemoSnap {
    this.e.docs_rel_reset(this.h);
    return this.relSnap();
  }

  // Containment Sector 09 showcase
  srSnap(): SpatialRollbackSnap {
    return this.readJson<SpatialRollbackSnap>((p, n) => this.e.docs_sr_json(this.h, p, n));
  }
  srStep(dt: number): SpatialRollbackSnap {
    this.e.docs_sr_step(this.h, dt);
    return this.srSnap();
  }
  srObserver(cx: number, cy: number, hw: number, hh: number): SpatialRollbackSnap {
    this.e.docs_sr_observer(this.h, cx, cy, hw, hh);
    return this.srSnap();
  }
  srRestore(tick: number): SpatialRollbackSnap {
    this.e.docs_sr_restore(this.h, BigInt(tick));
    return this.srSnap();
  }
  srShockwave(x: number, y: number): SpatialRollbackSnap {
    this.e.docs_sr_shockwave(this.h, x, y);
    return this.srSnap();
  }
  srLateInput(ticksBack: number): SpatialRollbackSnap {
    this.e.docs_sr_late_input(this.h, BigInt(Math.max(1, Math.round(ticksBack))));
    return this.srSnap();
  }
  srReset(): SpatialRollbackSnap {
    this.e.docs_sr_reset(this.h);
    return this.srSnap();
  }

  // Possessed Swarm (PlasmaScript) showcase
  psSnap(): ScriptDemoSnap {
    return this.readJson<ScriptDemoSnap>((p, n) => this.e.docs_ps_json(this.h, p, n));
  }
  psStep(dt: number): ScriptDemoSnap {
    this.e.docs_ps_step(this.h, dt);
    return this.psSnap();
  }
  psBeacon(bx: number, by: number): ScriptDemoSnap {
    this.e.docs_ps_beacon(this.h, bx, by);
    return this.psSnap();
  }
  psUpsert(src: string): { ok: boolean; snap: ScriptDemoSnap } {
    const bytes = this.enc.encode(src);
    const ptr = this.inBuf.ensure(Math.max(bytes.length, 1));
    new Uint8Array(this.e.memory.buffer, ptr, bytes.length).set(bytes);
    const ok = (this.e.docs_ps_upsert(this.h, ptr, bytes.length) >>> 0) === 1;
    return { ok, snap: this.psSnap() };
  }
  psReset(): ScriptDemoSnap {
    this.e.docs_ps_reset(this.h);
    return this.psSnap();
  }
}
