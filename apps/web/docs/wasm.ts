// WebAssembly bridge for /docs.wasm.

export interface EntityHandleSnap {
  raw: string;
  hex: string;
  index: number;
  gen: number;
  flags: number;
  role: string;
  alive: boolean;
}

export interface EntityDemoSnap {
  live: number;
  step: number;
  locked_raw: string;
  locked_index: number;
  locked_gen: number;
  locked_alive: boolean;
  last_fire_blocked: boolean;
  last_probe: string;
  handles: EntityHandleSnap[];
}

export interface ArchetypeSummary {
  tick: number;
  liveCount: number;
  archetypeCount: number;
  edgeCount: number;
}

export interface ArchetypeEntitySnap {
  raw: string;
  index: number;
  label: string;
  arch_id: number;
  arch_label: string;
  has_pos: boolean;
  has_hp: boolean;
  has_active: boolean;
  has_overheat: boolean;
  x: number;
  y: number;
  hp: number;
}

export interface ArchetypeDemoSnap {
  summary: ArchetypeSummary;
  row_moves: number;
  last_kind: string;
  last_moved_raw: string;
  last_from: string;
  last_to: string;
  last_event: string;
  entities: ArchetypeEntitySnap[];
}

export interface QueryEntitySnap {
  raw: string;
  index: number;
  x: number;
  y: number;
  active: boolean;
  dead: boolean;
  shield: boolean;
  matched: boolean;
}

export interface QueryDemoSnap {
  tick: number;
  since_tick: number;
  last_mutated_raw: string;
  matched_count: number;
  entities: QueryEntitySnap[];
}

export interface TreeNodeSnap {
  raw: string;
  index: number;
  label: string;
  parent: string;
  depth: number;
}

export interface PrefabInstanceSnap {
  raw: string;
  index: number;
  label: string;
  hp: number;
  hp_overridden: boolean;
  armor: number;
}

export interface RelationDemoSnap {
  last_event: string;
  cycle_rejected: boolean;
  tree: TreeNodeSnap[];
  prefab_hp: number;
  prefab_armor: number;
  instances: PrefabInstanceSnap[];
}

export interface CommandEntitySnap {
  raw: string;
  index: number;
  label: string;
  hp: number;
  active: boolean;
}

export interface CommandPendingSnap {
  op: string;
  target: string;
}

export interface CommandDemoSnap {
  live: number;
  flush_count: number;
  last_rejected: boolean;
  last_event: string;
  entities: CommandEntitySnap[];
  pending: CommandPendingSnap[];
}

export interface ObserverEventDemoSnap {
  hero_has_key: boolean;
  door_unlocked: boolean;
  pending_observers: number;
  flush_count: number;
  swap_count: number;
  write_buf: number[];
  read_buf: number[];
  last_event: string;
}

export interface SpatialEntitySnap {
  index: number;
  x: number;
  y: number;
  dormant: boolean;
  cx: number;
  cy: number;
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
  index: number;
  x: number;
  y: number;
  hp: number;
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

export interface QueryFilterState {
  withActive: boolean;
  withoutDead: boolean;
  withShield: boolean;
  changedOnly: boolean;
}

interface DocsWasmExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (size: number, align: number) => number;
  blood_free: (ptr: number, size: number) => void;
  docs_init: () => bigint | number;
  docs_destroy: (handle: bigint) => void;

  docs_ent_spawn: (h: bigint) => void;
  docs_ent_despawn: (h: bigint, raw: bigint) => void;
  docs_ent_probe: (h: bigint, raw: bigint) => void;
  docs_ent_fire: (h: bigint) => void;
  docs_ent_step: (h: bigint, step: number) => void;
  docs_ent_reset: (h: bigint) => void;
  docs_ent_json: (h: bigint, ptr: number, len: number) => number;

  docs_arch_spawn: (h: bigint) => void;
  docs_arch_despawn: (h: bigint, raw: bigint) => void;
  docs_arch_toggle: (h: bigint, raw: bigint, compIdx: number) => void;
  docs_arch_reset: (h: bigint) => void;
  docs_arch_json: (h: bigint, ptr: number, len: number) => number;

  docs_query_step: (h: bigint, dt: number) => void;
  docs_query_toggle: (h: bigint, raw: bigint, flagKind: number) => void;
  docs_query_mutate: (h: bigint, raw: bigint) => void;
  docs_query_reset: (h: bigint) => void;
  docs_query_json: (
    h: bigint,
    withActive: number,
    withoutDead: number,
    withShield: number,
    changedOnly: number,
    ptr: number,
    len: number,
  ) => number;

  docs_cmd_queue_spawn: (h: bigint) => void;
  docs_cmd_queue_despawn: (h: bigint, raw: bigint) => void;
  docs_cmd_queue_tag: (h: bigint, raw: bigint) => void;
  docs_cmd_flush: (h: bigint, guarded: number) => void;
  docs_cmd_reset: (h: bigint) => void;
  docs_cmd_json: (h: bigint, ptr: number, len: number) => number;

  docs_obs_give_key: (h: bigint) => void;
  docs_obs_flush: (h: bigint) => void;
  docs_obs_push: (h: bigint, code: bigint) => void;
  docs_obs_swap: (h: bigint) => void;
  docs_obs_reset: (h: bigint) => void;
  docs_obs_json: (h: bigint, ptr: number, len: number) => number;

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

  // Entity lab
  entSnap(): EntityDemoSnap {
    return this.readJson<EntityDemoSnap>((p, n) => this.e.docs_ent_json(this.h, p, n));
  }
  entSpawn(): EntityDemoSnap {
    this.e.docs_ent_spawn(this.h);
    return this.entSnap();
  }
  entDespawn(raw: string): EntityDemoSnap {
    this.e.docs_ent_despawn(this.h, BigInt(raw));
    return this.entSnap();
  }
  entProbe(raw: string): EntityDemoSnap {
    this.e.docs_ent_probe(this.h, BigInt(raw));
    return this.entSnap();
  }
  entFire(): EntityDemoSnap {
    this.e.docs_ent_fire(this.h);
    return this.entSnap();
  }
  entStep(step: number): EntityDemoSnap {
    this.e.docs_ent_step(this.h, step >>> 0);
    return this.entSnap();
  }
  entReset(): EntityDemoSnap {
    this.e.docs_ent_reset(this.h);
    return this.entSnap();
  }

  // Archetype lab
  archSnap(): ArchetypeDemoSnap {
    return this.readJson<ArchetypeDemoSnap>((p, n) => this.e.docs_arch_json(this.h, p, n));
  }
  archSpawn(): ArchetypeDemoSnap {
    this.e.docs_arch_spawn(this.h);
    return this.archSnap();
  }
  archDespawn(raw: string): ArchetypeDemoSnap {
    this.e.docs_arch_despawn(this.h, BigInt(raw));
    return this.archSnap();
  }
  archToggle(raw: string, compIdx: number): ArchetypeDemoSnap {
    this.e.docs_arch_toggle(this.h, BigInt(raw), compIdx >>> 0);
    return this.archSnap();
  }
  archReset(): ArchetypeDemoSnap {
    this.e.docs_arch_reset(this.h);
    return this.archSnap();
  }

  // Query lab
  querySnap(f: QueryFilterState): QueryDemoSnap {
    return this.readJson<QueryDemoSnap>((p, n) =>
      this.e.docs_query_json(
        this.h,
        f.withActive ? 1 : 0,
        f.withoutDead ? 1 : 0,
        f.withShield ? 1 : 0,
        f.changedOnly ? 1 : 0,
        p,
        n,
      ),
    );
  }
  queryStep(dt: number, f: QueryFilterState): QueryDemoSnap {
    this.e.docs_query_step(this.h, dt);
    return this.querySnap(f);
  }
  queryToggle(raw: string, flagKind: number, f: QueryFilterState): QueryDemoSnap {
    this.e.docs_query_toggle(this.h, BigInt(raw), flagKind >>> 0);
    return this.querySnap(f);
  }
  queryMutate(raw: string, f: QueryFilterState): QueryDemoSnap {
    this.e.docs_query_mutate(this.h, BigInt(raw));
    return this.querySnap(f);
  }
  queryReset(f: QueryFilterState): QueryDemoSnap {
    this.e.docs_query_reset(this.h);
    return this.querySnap(f);
  }

  // CommandBuffer lab
  cmdSnap(): CommandDemoSnap {
    return this.readJson<CommandDemoSnap>((p, n) => this.e.docs_cmd_json(this.h, p, n));
  }
  cmdQueueSpawn(): CommandDemoSnap {
    this.e.docs_cmd_queue_spawn(this.h);
    return this.cmdSnap();
  }
  cmdQueueDespawn(raw: string): CommandDemoSnap {
    this.e.docs_cmd_queue_despawn(this.h, BigInt(raw));
    return this.cmdSnap();
  }
  cmdQueueTag(raw: string): CommandDemoSnap {
    this.e.docs_cmd_queue_tag(this.h, BigInt(raw));
    return this.cmdSnap();
  }
  cmdFlush(guarded: boolean): CommandDemoSnap {
    this.e.docs_cmd_flush(this.h, guarded ? 1 : 0);
    return this.cmdSnap();
  }
  cmdReset(): CommandDemoSnap {
    this.e.docs_cmd_reset(this.h);
    return this.cmdSnap();
  }

  // Observers & EventQueue lab
  obsSnap(): ObserverEventDemoSnap {
    return this.readJson<ObserverEventDemoSnap>((p, n) => this.e.docs_obs_json(this.h, p, n));
  }
  obsGiveKey(): ObserverEventDemoSnap {
    this.e.docs_obs_give_key(this.h);
    return this.obsSnap();
  }
  obsFlush(): ObserverEventDemoSnap {
    this.e.docs_obs_flush(this.h);
    return this.obsSnap();
  }
  obsPush(code: number): ObserverEventDemoSnap {
    this.e.docs_obs_push(this.h, BigInt(code));
    return this.obsSnap();
  }
  obsSwap(): ObserverEventDemoSnap {
    this.e.docs_obs_swap(this.h);
    return this.obsSnap();
  }
  obsReset(): ObserverEventDemoSnap {
    this.e.docs_obs_reset(this.h);
    return this.obsSnap();
  }

  // Relation & Prefab lab
  relSnap(): RelationDemoSnap {
    return this.readJson<RelationDemoSnap>((p, n) => this.e.docs_rel_json(this.h, p, n));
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

  // Spatial & Rollback lab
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

  // PlasmaScript lab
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
