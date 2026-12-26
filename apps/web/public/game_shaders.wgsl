// Bloodstream Game — Portable WGSL 1.0 Shaders (ABI v3, Zero Extensions)
// Matches games/bloodstream/sim.blood ABI_VERSION = 3 flat array<f32> strides.

const PI: f32 = 3.14159265359;
const TWO_PI: f32 = 6.28318530718;

const STRIDE_LOBE: u32 = 20u;
const STRIDE_VESSEL: u32 = 12u;
const STRIDE_ORGAN: u32 = 12u;
const STRIDE_CELL: u32 = 8u;
const STRIDE_LINK: u32 = 6u;
const STRIDE_HAZARD: u32 = 10u;
const STRIDE_GRID_ITEM: u32 = 8u;

// Lobe types & game flags
const LOBE_CORE: i32 = 0;
const LOBE_ALVEOLAR: i32 = 1;
const LOBE_MARROW: i32 = 2;
const LOBE_RESERVOIR: i32 = 3;
const GFLAG_ANCHOR: u32 = 1u;
const GFLAG_DETACHED: u32 = 2u;
const GFLAG_BEACON: u32 = 4u;

// Grid item kinds
const ITEM_SLOT: i32 = 0;
const ITEM_ANCHOR: i32 = 1;
const ITEM_BEACON: i32 = 2;
const ITEM_ARTIFACT: i32 = 3;

// Hazard kinds
const HAZ_SPORE_CLOUD: i32 = 1;
const HAZ_LACERATOR: i32 = 2;
const HAZ_CYST: i32 = 3;

// Organ kinds
const ORG_HEART: i32 = 1;
const ORG_LUNG: i32 = 2;
const ORG_EYE: i32 = 4;
const ORG_MOUTH: i32 = 5;
const ORG_WOUND: i32 = 11;

// Cell kinds
const CELL_ERY: i32 = 7;
const CELL_THR: i32 = 8;
const CELL_LEU: i32 = 9;
const CELL_BAC: i32 = 10;
const CELL_DROP: i32 = 12;
const CELL_GAS: i32 = 13;

// Link kinds
const LINK_FIBRIN: i32 = 1;
const LINK_PSEUDOPOD: i32 = 2;

const MAX_LINK_LEN_SQ: f32 = 784.0; // 28.0 * 28.0

// 96-byte uniform block (24 x f32, 16-byte aligned)
struct FrameUniforms {
    world_w: f32,
    world_h: f32,
    time_sec: f32,
    skin_opacity: f32,
    lobe_count: f32,
    vessel_count: f32,
    organ_count: f32,
    cell_count: f32,
    link_count: f32,
    avg_o2: f32,
    avg_blood_vol: f32,
    avg_infl: f32,
    avg_temp: f32,
    organism_dead: f32,
    pad0: f32, // canvas_w (physical pixels)
    pad1: f32, // canvas_h (physical pixels)
    cam_x: f32,
    cam_y: f32,
    cam_zoom: f32,
    hazard_count: f32,
    grid_item_count: f32,
    pad2: f32,
    pad3: f32,
    pad4: f32,
}

@group(0) @binding(0) var<uniform> u: FrameUniforms;
@group(0) @binding(1) var<storage, read> lobes: array<f32>;
@group(0) @binding(2) var<storage, read> vessels: array<f32>;
@group(0) @binding(3) var<storage, read> organs: array<f32>;
@group(0) @binding(4) var<storage, read> cells: array<f32>;
@group(0) @binding(5) var<storage, read> links: array<f32>;
@group(0) @binding(6) var<storage, read> hazards: array<f32>;
@group(0) @binding(7) var<storage, read> grid_items: array<f32>;

// =============================================================================
// Shared Coordinate, Math, Hash & Noise Helpers
// =============================================================================

fn world_to_ndc(wp: vec2f) -> vec4f {
    let cw = max(u.pad0, 1.0);
    let ch = max(u.pad1, 1.0);
    let eff_scale = min(cw / max(u.world_w, 1.0), ch / max(u.world_h, 1.0)) * max(u.cam_zoom, 0.1);
    let px = cw * 0.5 + (wp.x - u.cam_x) * eff_scale;
    let py = ch * 0.5 + (wp.y - u.cam_y) * eff_scale;
    return vec4f((px / cw) * 2.0 - 1.0, 1.0 - (py / ch) * 2.0, 0.0, 1.0);
}

fn ndc_to_world(ndc: vec2f) -> vec2f {
    let cw = max(u.pad0, 1.0);
    let ch = max(u.pad1, 1.0);
    let eff_scale = min(cw / max(u.world_w, 1.0), ch / max(u.world_h, 1.0)) * max(u.cam_zoom, 0.1);
    let px = (ndc.x * 0.5 + 0.5) * cw;
    let py = (0.5 - ndc.y * 0.5) * ch;
    return vec2f(u.cam_x, u.cam_y) + (vec2f(px, py) - vec2f(cw, ch) * 0.5) / eff_scale;
}

fn world_pixel_size() -> f32 {
    let cw = max(u.pad0, 1.0);
    let ch = max(u.pad1, 1.0);
    let eff_scale = min(cw / max(u.world_w, 1.0), ch / max(u.world_h, 1.0)) * max(u.cam_zoom, 0.1);
    return 1.0 / max(eff_scale, 1e-4);
}

fn quad_corner(vid: u32) -> vec2f {
    var corners = array<vec2f, 6>(
        vec2f(-1.0, -1.0),
        vec2f( 1.0, -1.0),
        vec2f(-1.0,  1.0),
        vec2f(-1.0,  1.0),
        vec2f( 1.0, -1.0),
        vec2f( 1.0,  1.0),
    );
    return corners[vid];
}

fn safe_normalize(v: vec2f) -> vec2f {
    let l = length(v);
    if (l < 1e-5) {
        return vec2f(1.0, 0.0);
    }
    return v / l;
}

fn safe_normalize3(v: vec3f) -> vec3f {
    let l = length(v);
    if (l < 1e-5) {
        return vec3f(0.0, 0.0, 1.0);
    }
    return v / l;
}

fn rot2(p: vec2f, a: f32) -> vec2f {
    let c = cos(a);
    let s = sin(a);
    return vec2f(p.x * c - p.y * s, p.x * s + p.y * c);
}

fn smin(a: f32, b: f32, k: f32) -> f32 {
    let h = clamp(0.5 + 0.5 * (b - a) / max(k, 1e-4), 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

fn sd_rounded_box(p: vec2f, c: vec2f, hw: f32, hh: f32, r: f32) -> f32 {
    let cr = min(r, min(hw, hh));
    let q = abs(p - c) - vec2f(hw - cr, hh - cr);
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - cr;
}

fn sd_segment_t(p: vec2f, a: vec2f, b: vec2f) -> vec2f {
    let pa = p - a;
    let ba = b - a;
    let denom = max(dot(ba, ba), 1e-5);
    let t = clamp(dot(pa, ba) / denom, 0.0, 1.0);
    return vec2f(length(pa - ba * t), t);
}

fn sd_ellipse_approx(p: vec2f, r: vec2f) -> f32 {
    let rr = max(r, vec2f(1e-4));
    let k0 = length(p / rr);
    let k1 = length(p / (rr * rr));
    if (k1 < 1e-5) {
        return -min(rr.x, rr.y);
    }
    return k0 * (k0 - 1.0) / k1;
}

fn sd_capsule(p: vec2f, a: vec2f, b: vec2f, r: f32) -> f32 {
    return sd_segment_t(p, a, b).x - r;
}

fn eval_quad(p0: vec2f, p1: vec2f, p2: vec2f, t: f32) -> vec2f {
    let mt = 1.0 - t;
    return mt * mt * p0 + 2.0 * mt * t * p1 + t * t * p2;
}

fn split_quad_p0(p0: vec2f, cp: vec2f, p1: vec2f, t0: f32) -> vec2f {
    return eval_quad(p0, cp, p1, t0);
}

fn split_quad_cp(p0: vec2f, cp: vec2f, p1: vec2f, t0: f32, t1: f32) -> vec2f {
    let a = eval_quad(p0, cp, p1, t0);
    let b = eval_quad(p0, cp, p1, t1);
    let m = eval_quad(p0, cp, p1, (t0 + t1) * 0.5);
    return 2.0 * m - 0.5 * (a + b);
}

// High-accuracy quadratic Bezier distance + curve parameter t in [0, 1]
fn sd_quad_bezier_t(p: vec2f, p0: vec2f, cp: vec2f, p2: vec2f) -> vec2f {
    var best_d = 1e9;
    var best_t = 0.0;
    let steps = 5;
    var prev = p0;
    for (var i = 1; i <= steps; i = i + 1) {
        let t1 = f32(i) / f32(steps);
        let t0 = f32(i - 1) / f32(steps);
        let curr = eval_quad(p0, cp, p2, t1);
        let st = sd_segment_t(p, prev, curr);
        if (st.x < best_d) {
            best_d = st.x;
            best_t = mix(t0, t1, st.y);
        }
        prev = curr;
    }
    // Single Gauss-Newton refinement step for razor-sharp curvature
    let q = eval_quad(p0, cp, p2, best_t);
    let dq = 2.0 * ((1.0 - best_t) * (cp - p0) + best_t * (p2 - cp));
    let ddq = 2.0 * (p0 - 2.0 * cp + p2);
    let diff = q - p;
    let denom = dot(dq, dq) + dot(diff, ddq);
    if (denom > 1e-4) {
        let nt = clamp(best_t - dot(diff, dq) / denom, 0.0, 1.0);
        let nq = eval_quad(p0, cp, p2, nt);
        let nd = length(p - nq);
        if (nd < best_d) {
            best_d = nd;
            best_t = nt;
        }
    }
    return vec2f(best_d, best_t);
}

// Exact match to renderer.js hashPair() using wrapping u32 multiplication
fn hash_pair(x0: f32, y0: f32, x1: f32, y1: f32) -> f32 {
    let a = bitcast<u32>(i32(round(x0 * 10.0)));
    let b = bitcast<u32>(i32(round(y0 * 10.0)));
    let c = bitcast<u32>(i32(round(x1 * 10.0)));
    let d = bitcast<u32>(i32(round(y1 * 10.0)));
    var h = (a * 73856093u) ^ (b * 19349663u) ^ (c * 83492791u) ^ (d * 2971215073u);
    h = h ^ (h >> 16u);
    h = h * 2246822507u;
    return f32(h) / 4294967296.0;
}

fn hash21(p: vec2f) -> f32 {
    var p3 = fract(vec3f(p.x, p.y, p.x) * 0.1031);
    p3 = p3 + dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

fn hash11(x: f32) -> f32 {
    var p = fract(x * 0.1031);
    p = p * (p + 33.33);
    p = p * (p + p);
    return fract(p);
}

fn vnoise(p: vec2f) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u2 = f * f * (3.0 - 2.0 * f);
    let a = hash21(i);
    let b = hash21(i + vec2f(1.0, 0.0));
    let c = hash21(i + vec2f(0.0, 1.0));
    let d = hash21(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, u2.x), mix(c, d, u2.x), u2.y);
}

fn fbm2(p: vec2f) -> f32 {
    var acc = 0.0;
    var amp = 0.5;
    var pos = p;
    for (var i = 0; i < 4; i = i + 1) {
        acc = acc + vnoise(pos) * amp;
        pos = rot2(pos * 2.03 + vec2f(13.7, 7.1), 0.62);
        amp = amp * 0.5;
    }
    return acc;
}

fn spawn_bounce_scale(spawn_anim: f32) -> f32 {
    if (spawn_anim >= 0.999) {
        return 1.0;
    }
    let t = clamp(spawn_anim, 0.0, 1.0);
    let inv = 1.0 - t;
    // Elastic viscous jelly overshoot (~1.16x peak) with gentle damped wobble, landing at 1.0
    return max(0.08, 1.0 - inv * inv * exp(-t * 2.7) * cos(t * 2.7 * PI) * 0.90);
}

fn lobe_graft_factor(spawn_anim: f32) -> f32 {
    if (spawn_anim >= 0.85) {
        return 0.0;
    }
    return 1.0 - smoothstep(0.18, 0.85, clamp(spawn_anim, 0.0, 1.0));
}

fn lobe_shudder(lobe_idx: i32, time: f32) -> vec2f {
    let n = i32(round(u.lobe_count));
    if (lobe_idx < 0 || lobe_idx >= n) {
        return vec2f(0.0);
    }
    let o = u32(lobe_idx) * STRIDE_LOBE;
    let death_cause = i32(round(lobes[o + 15u]));
    let death_anim = clamp(lobes[o + 16u], 0.0, 1.0);
    if (death_cause > 0 && death_anim < 0.35) {
        let mag = (1.0 - death_anim / 0.35) * 4.5;
        let fi = f32(lobe_idx);
        return vec2f(
            sin(time * 58.0 + fi * 3.1) * mag,
            cos(time * 51.0 + fi * 1.7) * mag * 0.85,
        );
    }
    return vec2f(0.0);
}

fn lobe_is_dead(lobe_idx: i32) -> bool {
    let n = i32(round(u.lobe_count));
    if (lobe_idx < 0 || lobe_idx >= n) {
        return false;
    }
    let o = u32(lobe_idx) * STRIDE_LOBE;
    return i32(round(lobes[o + 15u])) > 0;
}

fn find_nearest_lobe(p: vec2f) -> i32 {
    let n = u32(max(u.lobe_count, 0.0));
    var best_idx: i32 = -1;
    var best_d = 1e9;
    for (var i = 0u; i < n; i = i + 1u) {
        let o = i * STRIDE_LOBE;
        let dx = p.x - lobes[o];
        let dy = p.y - lobes[o + 1u];
        let d = dx * dx + dy * dy;
        if (d < best_d) {
            best_d = d;
            best_idx = i32(i);
        }
    }
    return best_idx;
}

// =============================================================================
// Shared Smooth-Min Metaball Body SDF & Local Physiological Blend
// =============================================================================

struct BodySample {
    dist: f32,
    crease: f32,     // [0..1] inter-lobe seam groove strength
    crease_dir: vec2f,
}

fn eval_lobe_sdf(p: vec2f, idx: u32) -> f32 {
    let o = idx * STRIDE_LOBE;
    let cx = lobes[o];
    let cy = lobes[o + 1u];
    let hw = max(lobes[o + 2u], 8.0);
    let hh = max(lobes[o + 3u], 8.0);
    // Cheap box early-out skips atan2 & 6 trig calls for distant lobes
    let rough_d = sd_rounded_box(p, vec2f(cx, cy), hw * 1.12, hh * 1.12, min(hw, hh) * 0.34);
    if (rough_d > 105.0) {
        return rough_d;
    }
    let breath = lobes[o + 8u];
    let flags = u32(max(lobes[o + 11u], 0.0));
    let seed = f32((flags >> 7u) & 63u);
    let death_cause = lobes[o + 15u];
    let death_anim = clamp(lobes[o + 16u], 0.0, 1.0);
    let spawn_anim = clamp(lobes[o + 17u], 0.0, 1.0);

    let s = spawn_bounce_scale(spawn_anim);
    let breath_wave = sin(breath * TWO_PI);
    let breath_amp = select(0.048, 0.0, death_cause > 0.5);
    let breathe_x = 1.0 + breath_wave * breath_amp;
    let breathe_y = 1.0 + breath_wave * (breath_amp * 1.15);
    let breath_lift = vec2f(0.0, -breath_wave * select(2.6, 0.0, death_cause > 0.5));

    // Liquid sway & subtle volume-preserving jelly squash-stretch during graft emergence
    var jelly_sx = 1.0;
    var jelly_sy = 1.0;
    var sway = vec2f(0.0);
    if (spawn_anim < 0.999) {
        let j_env = (1.0 - spawn_anim) * (1.0 - spawn_anim);
        let j_slosh = sin(spawn_anim * 13.0 + seed * 0.45) * 0.11 * j_env;
        jelly_sx = 1.0 + j_slosh;
        jelly_sy = 1.0 - j_slosh * 0.85;
        sway = vec2f(
            sin(spawn_anim * 11.0 + seed + u.time_sec * 6.5),
            cos(spawn_anim * 9.0 + seed * 1.3 + u.time_sec * 5.8) * 0.72,
        ) * (7.5 * j_env);
    }

    var shudder = vec2f(0.0);
    if (death_cause > 0.5 && death_anim < 0.35) {
        let mag = (1.0 - death_anim / 0.35) * 4.5;
        let fi = f32(idx);
        shudder = vec2f(sin(u.time_sec * 58.0 + fi * 3.1), cos(u.time_sec * 51.0 + fi * 1.7) * 0.85) * mag;
    }

    let c = vec2f(cx, cy) + sway + shudder + breath_lift;
    let rel = p - c;
    let ang = select(atan2(rel.y, rel.x), 0.0, dot(rel, rel) < 1e-4);

    // Chaotic per-lobe organic contour perturbation (scaled down while spawn_anim < 0.3)
    let warp_raw = cos(ang * 3.0 + seed) * 6.5
        + sin(ang * 5.0 - seed * 1.7) * 4.2
        + cos(ang * 2.0 + seed * 0.6) * 5.5;
    let warp = warp_raw * 0.72 * smoothstep(0.0, 0.3, spawn_anim);
    let live_wobble = (sin(ang * 3.0 + u.time_sec * 1.4 + f32(idx) * 1.9) * 1.6
        + cos(ang * 5.0 - u.time_sec * 1.0 + f32(idx) * 2.7) * 0.85)
        * select(1.0, 0.25, death_cause > 0.5);

    let shw = hw * s * jelly_sx * breathe_x;
    let shh = hh * s * jelly_sy * breathe_y;
    return sd_rounded_box(p, c, shw, shh, min(shw, shh) * 0.34) - warp - live_wobble;
}

fn eval_drips_sdf(p: vec2f) -> f32 {
    let n = u32(max(u.lobe_count, 0.0));
    if (n == 0u) {
        return 1e5;
    }
    var max_y = -1e9;
    for (var i = 0u; i < n; i = i + 1u) {
        let o = i * STRIDE_LOBE;
        max_y = max(max_y, lobes[o + 1u] + lobes[o + 3u]);
    }
    if (p.y < max_y - 95.0 || p.y > max_y + 82.0) {
        return 1e5;
    }

    let time = u.time_sec;
    var d_all = 1e5;
    var anchors = array<f32, 3>(-0.46, 0.08, 0.48);
    for (var i = 0u; i < n; i = i + 1u) {
        let o = i * STRIDE_LOBE;
        let cx = lobes[o];
        let cy = lobes[o + 1u];
        let hw = max(lobes[o + 2u], 8.0);
        let hh = max(lobes[o + 3u], 8.0);
        if (cy + hh < max_y - 36.0) {
            continue;
        }
        let spawn_anim = clamp(lobes[o + 17u], 0.0, 1.0);
        if (spawn_anim <= 0.45) {
            continue;
        }
        let drip_grow = smoothstep(0.45, 1.0, spawn_anim);
        let s = spawn_bounce_scale(spawn_anim);
        let breath = lobes[o + 8u];
        let death_cause = lobes[o + 15u];
        let breath_wave = sin(breath * TWO_PI);
        let breath_amp = select(0.048, 0.0, death_cause > 0.5);
        let shw = hw * s * (1.0 + breath_wave * breath_amp);
        let shh = hh * s * (1.0 + breath_wave * (breath_amp * 1.15));
        let breath_lift_y = -breath_wave * select(2.6, 0.0, death_cause > 0.5);

        for (var k = 0u; k < 3u; k = k + 1u) {
            if (((i + k) % 2u) == 1u && n > 2u) {
                continue;
            }
            let x = cx + anchors[k] * shw;
            let top_y = cy + breath_lift_y + shh - 10.0;
            let base_len = (16.0 + f32((i * 7u + k * 5u) % 16u)) * drip_grow;
            let r = (4.8 + f32((i + k * 3u) % 3u) * 1.15) * drip_grow;
            let phase = f32(i) * 1.7 + f32(k) * 2.3;
            let droop = base_len + sin(time * 1.65 + phase) * 3.6 * drip_grow;
            let tip = vec2f(x, top_y + droop);

            if (abs(p.x - x) > 48.0 || p.y < top_y - 28.0 || p.y > tip.y + 44.0) {
                continue;
            }

            let d_neck = sd_capsule(p, vec2f(x, top_y - 6.0), tip - vec2f(0.0, r * 0.35), r * 0.38);
            let d_bulb = length(vec2f((p.x - tip.x) * 1.04, (p.y - tip.y) * 0.88)) - r;
            let d_drop = smin(d_neck, d_bulb, r * 1.1);
            d_all = min(d_all, d_drop);
        }
    }
    return d_all;
}

fn eval_body_sdf(p: vec2f) -> f32 {
    let n = u32(max(u.lobe_count, 0.0));
    if (n == 0u) {
        return 1e5;
    }
    var d = eval_lobe_sdf(p, 0u);
    var acc_graft = lobe_graft_factor(lobes[17u]) * (1.0 - smoothstep(45.0, 175.0, d));
    for (var i = 1u; i < n; i = i + 1u) {
        let di = eval_lobe_sdf(p, i);
        let g_i = lobe_graft_factor(lobes[i * STRIDE_LOBE + 17u]) * (1.0 - smoothstep(45.0, 175.0, di));
        let near_d = 1.0 - smoothstep(45.0, 175.0, d);
        let k = mix(28.0, 58.0, clamp(max(g_i, acc_graft * near_d), 0.0, 1.0));
        d = smin(d, di, k);
        acc_graft = max(acc_graft, g_i);
    }
    let d_drips = eval_drips_sdf(p);
    if (d_drips < 60.0) {
        d = smin(d, d_drips, 14.0);
    }
    return d;
}

fn eval_body_full(p: vec2f) -> BodySample {
    var out: BodySample;
    out.dist = 1e5;
    out.crease = 0.0;
    out.crease_dir = vec2f(1.0, 0.0);

    let n = u32(max(u.lobe_count, 0.0));
    if (n == 0u) {
        return out;
    }

    var d1 = 1e5;
    var d2 = 1e5;
    var i1 = 0u;
    var i2 = 0u;
    var merged = eval_lobe_sdf(p, 0u);
    var acc_graft = lobe_graft_factor(lobes[17u]) * (1.0 - smoothstep(45.0, 175.0, merged));
    d1 = merged;
    i1 = 0u;

    for (var i = 1u; i < n; i = i + 1u) {
        let di = eval_lobe_sdf(p, i);
        let g_i = lobe_graft_factor(lobes[i * STRIDE_LOBE + 17u]) * (1.0 - smoothstep(45.0, 175.0, di));
        let near_d = 1.0 - smoothstep(45.0, 175.0, merged);
        let k = mix(28.0, 58.0, clamp(max(g_i, acc_graft * near_d), 0.0, 1.0));
        merged = smin(merged, di, k);
        acc_graft = max(acc_graft, g_i);
        if (di < d1) {
            d2 = d1;
            i2 = i1;
            d1 = di;
            i1 = i;
        } else if (di < d2) {
            d2 = di;
            i2 = i;
        }
    }

    let d_drips = eval_drips_sdf(p);
    if (d_drips < 60.0) {
        merged = smin(merged, d_drips, 14.0);
    }

    out.dist = merged;
    if (n >= 2u && merged < 8.0) {
        let gap = abs(d2 - d1);
        let seam = (1.0 - smoothstep(0.0, 26.0, gap)) * smoothstep(2.0, -34.0, merged);
        // Only emphasize true adjacent lobe folds, softened while freshly grafting
        let c1 = vec2f(lobes[i1 * STRIDE_LOBE], lobes[i1 * STRIDE_LOBE + 1u]);
        let c2 = vec2f(lobes[i2 * STRIDE_LOBE], lobes[i2 * STRIDE_LOBE + 1u]);
        let cdist = length(c2 - c1);
        let adj = 1.0 - smoothstep(228.0, 290.0, cdist);
        let pair_graft = max(
            lobe_graft_factor(lobes[i1 * STRIDE_LOBE + 17u]),
            lobe_graft_factor(lobes[i2 * STRIDE_LOBE + 17u]),
        );
        out.crease = seam * adj * (1.0 - pair_graft * 0.72);
        out.crease_dir = safe_normalize(c2 - c1);
    }
    return out;
}

struct PhysioBlend {
    o2: f32,
    blood_vol: f32,
    infl: f32,
    temp_c: f32,
    panic: f32,
    death_mix: f32,
    death_anim: f32,
    crack_mask: f32,
}

fn eval_lobe_weights(p: vec2f) -> PhysioBlend {
    var out: PhysioBlend;
    out.o2 = 0.85;
    out.blood_vol = 1.0;
    out.infl = 0.0;
    out.temp_c = 37.0;
    out.panic = 0.0;
    out.death_mix = 0.0;
    out.death_anim = 0.0;
    out.crack_mask = 0.0;

    let n = u32(max(u.lobe_count, 0.0));
    if (n == 0u) {
        return out;
    }

    var wsum = 0.0;
    var o2_s = 0.0;
    var bv_s = 0.0;
    var inf_s = 0.0;
    var tc_s = 0.0;
    var pn_s = 0.0;
    var dm_s = 0.0;
    var da_s = 0.0;
    var crack_s = 0.0;

    for (var i = 0u; i < n; i = i + 1u) {
        let o = i * STRIDE_LOBE;
        let c = vec2f(lobes[o], lobes[o + 1u]);
        let hw = max(lobes[o + 2u], 20.0);
        let hh = max(lobes[o + 3u], 20.0);
        let lr = max(hw, hh);
        let rel = p - c;
        let dist = length(rel);
        let w = exp(-(dist * dist) / max(lr * lr * 1.15, 1.0));
        wsum = wsum + w;

        let o2_i = clamp(lobes[o + 4u], 0.0, 1.0);
        let bv_i = clamp(lobes[o + 5u], 0.0, 1.2);
        let inf_i = clamp(lobes[o + 6u], 0.0, 1.4);
        let pn_i = clamp(lobes[o + 10u], 0.0, 1.0);
        let raw_tc = lobes[o + 13u];
        let tc_i = select(37.0, raw_tc, raw_tc > 1.0 && raw_tc < 60.0);
        let dc_i = lobes[o + 15u];
        let da_i = clamp(lobes[o + 16u], 0.0, 1.0);
        let is_dead = select(0.0, smoothstep(0.0, 0.7, da_i), dc_i > 0.5);

        o2_s = o2_s + o2_i * w;
        bv_s = bv_s + bv_i * w;
        inf_s = inf_s + inf_i * w;
        tc_s = tc_s + tc_i * w;
        pn_s = pn_s + pn_i * w;
        dm_s = dm_s + is_dead * w;
        da_s = da_s + da_i * w;

        // Sharp necrotic fissure cracks radiating from dead lobe centers
        if (dc_i > 0.5 && dist < lr * 1.05) {
            let ang = atan2(rel.y, rel.x);
            let spoke = ang * 5.0 + f32(i) * 4.5 + sin(dist * 0.08 + f32(i) * 1.7) * 0.65;
            let ridge = abs(sin(spoke * 0.5));
            let line = (1.0 - smoothstep(0.015, 0.065, ridge))
                * smoothstep(hw * 0.14, hw * 0.28, dist)
                * (1.0 - smoothstep(lr * 0.72, lr * 0.98, dist));
            crack_s = max(crack_s, line * is_dead);
        }
    }

    if (wsum > 1e-5) {
        let inv = 1.0 / wsum;
        out.o2 = o2_s * inv;
        out.blood_vol = bv_s * inv;
        out.infl = inf_s * inv;
        out.temp_c = tc_s * inv;
        out.panic = pn_s * inv;
        out.death_mix = dm_s * inv;
        out.death_anim = da_s * inv;
    }
    out.crack_mask = crack_s;
    return out;
}

fn vessel_color(o2: f32, infl: f32, flow_rate: f32) -> vec3f {
    let o = clamp(o2, 0.0, 1.0);
    var col = mix(vec3f(109.0, 30.0, 90.0), vec3f(255.0, 47.0, 66.0), o) / 255.0;
    if (infl > 0.05) {
        let inf = clamp((infl - 0.05) / 0.85, 0.0, 1.0);
        col = mix(col, vec3f(255.0, 134.0, 28.0) / 255.0, inf);
    }
    if (flow_rate < 0.15) {
        let stall = clamp(1.0 - flow_rate / 0.15, 0.0, 1.0);
        col = mix(col, vec3f(64.0, 16.0, 32.0) / 255.0, stall * 0.78);
    }
    return col;
}

fn blend_over(dst: vec4f, src: vec4f) -> vec4f {
    let a = src.a + dst.a * (1.0 - src.a);
    if (a < 1e-5) {
        return vec4f(0.0);
    }
    let rgb = (src.rgb * src.a + dst.rgb * dst.a * (1.0 - src.a)) / a;
    return vec4f(rgb, a);
}

// =============================================================================
// PASS 1: Fullscreen Quad (vs_quad) + Backdrop & Flesh Base (fs_backdrop_back)
// =============================================================================

struct QuadOut {
    @builtin(position) pos: vec4f,
    @location(0) world_pos: vec2f,
    @location(1) ndc: vec2f,
}

@vertex
fn vs_quad(@builtin(vertex_index) vid: u32) -> QuadOut {
    var out: QuadOut;
    let ndc = quad_corner(vid);
    out.pos = vec4f(ndc, 0.0, 1.0);
    out.ndc = ndc;
    out.world_pos = ndc_to_world(ndc);
    return out;
}

fn eval_capillary_roots(p: vec2f, time: f32, avg_infl: f32) -> vec3f {
    let center = vec2f(u.world_w * 0.5, u.world_h * 0.5);
    let rel = p - center;
    let scaled = vec2f(rel.x * 0.86, rel.y * 1.08);
    let r = length(scaled);
    if (r < 45.0) {
        return vec3f(0.0);
    }
    let ang = atan2(scaled.y, scaled.x);
    let sector_count = 26.0;
    let sec_norm = (ang + PI) / TWO_PI * sector_count;
    let sec_id = floor(sec_norm);
    let sec_f = fract(sec_norm) - 0.5;

    let rnd = hash11(sec_id * 17.31 + 3.7);
    let rnd2 = hash11(sec_id * 43.17 + 11.9);
    let max_len = 360.0 + rnd * 460.0;
    if (r > max_len + 40.0) {
        return vec3f(0.0);
    }

    // Sinuous root wobble + fork branch
    let warp = sin(r * 0.011 + rnd * TWO_PI) * 0.16 + sin(r * 0.025 + rnd2 * TWO_PI) * 0.07;
    let d_main = abs(sec_f - warp) * (TWO_PI * r / sector_count);
    let fork_start = 150.0 + rnd2 * 130.0;
    let fork_sign = select(-1.0, 1.0, rnd > 0.5);
    let fork_off = warp + fork_sign * max(r - fork_start, 0.0) * 0.0018;
    let d_fork = abs(sec_f - fork_off) * (TWO_PI * r / sector_count);

    let speed = 0.24 + rnd * 0.48;
    let phase = rnd2 * TWO_PI;
    let breathe = 0.58 + 0.42 * sin(time * speed + phase);
    let rad_t = clamp((r - 55.0) / max(max_len - 55.0, 1.0), 0.0, 1.0);
    let end_fade = smoothstep(1.0, 0.65, rad_t) * smoothstep(55.0, 115.0, r);

    let w_main = 1.1 + rnd2 * 2.1;
    let core = smoothstep(w_main * 1.4, 0.0, d_main) + smoothstep(w_main * 0.78, 0.0, d_main) * 0.65;
    let glow = exp(-d_main * 0.22) * 0.24;
    let fork_mask = smoothstep(fork_start, fork_start + 32.0, r);
    let fork = (smoothstep(w_main * 0.9, 0.0, d_fork) * 0.7 + exp(-d_fork * 0.3) * 0.12) * fork_mask;

    // Traveling warm amber pulse along each capillary root
    let pulse_t = fract(time * speed * 0.24 + rnd);
    let pulse_r = mix(65.0, max_len, pulse_t);
    let pulse_fade = sin(pulse_t * PI);
    let pulse = exp(-abs(r - pulse_r) * 0.045) * exp(-d_main * 0.085) * pulse_fade * 0.58;

    let base_col = mix(vec3f(0.36, 0.063, 0.039), vec3f(0.77, 0.188, 0.094), smoothstep(0.0, 0.48, rad_t));
    let tip_col = mix(base_col, vec3f(1.0, mix(0.38, 0.52, rnd2), mix(0.14, 0.22, rnd2)), smoothstep(0.42, 0.88, rad_t));
    let intensity = (core * 0.42 + glow + fork * 0.36) * end_fade * (0.55 + 0.45 * breathe)
        * (1.0 + min(avg_infl, 0.7) * 0.38);
    let pulse_col = vec3f(1.0, 0.72, 0.38) * pulse * end_fade;
    return tip_col * intensity + pulse_col;
}

fn eval_bokeh_spores(p: vec2f, time: f32) -> vec3f {
    var col = vec3f(0.0);
    // Layer 1: soft drifting golden bokeh orbs
    let cs1 = 150.0;
    let gp1 = vec2f(p.x + sin(time * 0.2 + p.y * 0.005) * 18.0, p.y + time * 14.0) / cs1;
    let id1 = floor(gp1);
    let f1 = fract(gp1) - 0.5;
    let h1 = hash21(id1);
    if (h1 > 0.42) {
        let j = vec2f(hash21(id1 + vec2f(17.1, 3.2)) - 0.5, hash21(id1 + vec2f(9.7, 29.3)) - 0.5) * 0.56;
        let d = length(f1 - j) * cs1;
        let rad = 7.0 + hash21(id1 + vec2f(5.5, 41.2)) * 12.0;
        let tw = 0.58 + 0.42 * sin(time * 1.4 + h1 * TWO_PI);
        let a = smoothstep(rad, 0.0, d) * 0.095 * tw;
        let c = select(vec3f(1.0, 0.38, 0.28), vec3f(1.0, 0.68, 0.34), h1 > 0.58);
        col = col + c * a;
    }
    // Layer 2: fine warm drifting dust motes
    let cs2 = 72.0;
    let gp2 = vec2f(p.x + cos(time * 0.28 + p.y * 0.01) * 10.0, p.y + time * 22.0) / cs2;
    let id2 = floor(gp2);
    let f2 = fract(gp2) - 0.5;
    let h2 = hash21(id2 + vec2f(71.3, 19.8));
    if (h2 > 0.52) {
        let j2 = vec2f(hash21(id2 + vec2f(11.3, 7.7)) - 0.5, hash21(id2 + vec2f(23.1, 4.9)) - 0.5) * 0.68;
        let d2 = length(f2 - j2) * cs2;
        let rad2 = 1.2 + hash21(id2 + vec2f(3.3, 13.7)) * 2.2;
        let tw2 = 0.55 + 0.45 * sin(time * 2.2 + h2 * TWO_PI);
        let a2 = smoothstep(rad2, 0.0, d2) * 0.34 * tw2;
        let c2 = select(vec3f(1.0, 0.36, 0.33), vec3f(1.0, 0.66, 0.36), h2 > 0.64);
        col = col + c2 * a2;
    }
    return col;
}

@fragment
fn fs_backdrop_back(in: QuadOut) -> @location(0) vec4f {
    let p = in.world_pos;
    let time = u.time_sec;
    let aa = world_pixel_size() * 1.1;

    // Organism AABB + SDF check FIRST so hidden backdrop work behind opaque flesh is skipped
    let n_lobes = u32(max(u.lobe_count, 0.0));
    var bmin = vec2f(1e9);
    var bmax = vec2f(-1e9);
    var bc = vec2f(0.0);
    var d_body = 1e5;
    if (n_lobes > 0u) {
        for (var i = 0u; i < n_lobes; i = i + 1u) {
            let o = i * STRIDE_LOBE;
            let c = vec2f(lobes[o], lobes[o + 1u]);
            let h = vec2f(lobes[o + 2u], lobes[o + 3u]);
            bmin = min(bmin, c - h);
            bmax = max(bmax, c + h);
        }
        bc = (bmin + bmax) * 0.5;
        if (p.x >= bmin.x - 95.0 && p.x <= bmax.x + 95.0 && p.y >= bmin.y - 95.0 && p.y <= bmax.y + 115.0) {
            d_body = eval_body_sdf(p);
        }
    }

    // Fast path: strictly inside opaque flesh cavity — skip void, capillaries, spores & halo
    if (n_lobes > 0u && d_body <= -aa) {
        let max_dim = max(bmax.x - bmin.x, bmax.y - bmin.y) * 0.72;
        let light_c = bc - vec2f(max_dim * 0.16, max_dim * 0.2);
        let bd = clamp(length(p - light_c) / max(max_dim * 1.18, 1.0), 0.0, 1.0);
        var flesh = mix(vec3f(0.357, 0.059, 0.059), vec3f(0.196, 0.027, 0.035), smoothstep(0.08, 0.55, bd));
        flesh = mix(flesh, vec3f(0.102, 0.012, 0.020), smoothstep(0.55, 1.0, bd));

        let wall = smoothstep(-18.0, 0.0, d_body);
        flesh = mix(flesh, vec3f(0.176, 0.024, 0.027), wall * 0.78);
        let edge = smoothstep(-3.0, 0.5, d_body);
        flesh = mix(flesh, vec3f(0.118, 0.012, 0.016), edge * 0.85);
        return vec4f(flesh, 1.0);
    }

    let center = vec2f(u.world_w * 0.5, u.world_h * 0.48);
    let max_r = length(vec2f(u.world_w, u.world_h)) * 0.64;
    let pulse = sin(time * 1.15) * 0.035;
    let dist_n = clamp(length(p - center) / max(max_r, 1.0), 0.0, 1.0);

    // Deep pitch-crimson abyssal void
    var c0 = vec3f(0.102, 0.020, 0.012); // #1a0503
    if (u.avg_infl > 0.2) {
        c0 = vec3f((46.0 + min(u.avg_infl, 1.4) * 28.0) / 255.0, 0.031, 0.024);
    }
    var col = mix(c0, vec3f(0.067, 0.012, 0.008), smoothstep(0.02, 0.28 + pulse * 0.4, dist_n));
    col = mix(col, vec3f(0.035, 0.004, 0.004), smoothstep(0.28, 0.62, dist_n));
    col = mix(col, vec3f(0.020, 0.004, 0.004), smoothstep(0.62, 1.0, dist_n));

    // Branching fiery orange-red capillary roots + amber pulses
    col = col + eval_capillary_roots(p, time, u.avg_infl);

    // Drifting golden bokeh dust motes
    col = col + eval_bokeh_spores(p, time);

    if (n_lobes > 0u) {
        // Soft ambient radial halo behind the creature
        let br = max(max((bmax.x - bmin.x) * 0.85, (bmax.y - bmin.y) * 0.85), 200.0) * (1.0 + sin(time * 2.1) * 0.025);
        let hd = clamp(length(p - bc) / br, 0.0, 1.0);
        let halo_col = select(
            vec3f(0.83, mix(0.11, 0.20, u.avg_o2), mix(0.28, 0.13, u.avg_o2)),
            vec3f(1.0, 0.376, 0.14),
            u.avg_infl > 0.2
        );
        let halo_a = mix(0.24, 0.0, smoothstep(0.14, 1.0, hd));
        col = mix(col, halo_col, halo_a);

        // Soft ambient contact darkening around body + fused drips (no harsh shifted cutout)
        if (d_body > 0.0 && d_body < 44.0) {
            let ao = 1.0 - smoothstep(0.0, 44.0, d_body);
            col = col * (1.0 - ao * ao * 0.42);
        }

        // Anti-aliased outer body rim transition (-aa < d_body < 3.0)
        if (d_body < 3.0) {
            let max_dim = max(bmax.x - bmin.x, bmax.y - bmin.y) * 0.72;
            let light_c = bc - vec2f(max_dim * 0.16, max_dim * 0.2);
            let bd = clamp(length(p - light_c) / max(max_dim * 1.18, 1.0), 0.0, 1.0);
            var flesh = mix(vec3f(0.357, 0.059, 0.059), vec3f(0.196, 0.027, 0.035), smoothstep(0.08, 0.55, bd));
            flesh = mix(flesh, vec3f(0.102, 0.012, 0.020), smoothstep(0.55, 1.0, bd));

            let wall = smoothstep(-18.0, 0.0, d_body);
            flesh = mix(flesh, vec3f(0.176, 0.024, 0.027), wall * 0.78);
            let edge = smoothstep(-3.0, 0.5, d_body);
            flesh = mix(flesh, vec3f(0.118, 0.012, 0.016), edge * 0.85);

            let body_a = smoothstep(aa, -aa, d_body);
            col = mix(col, flesh, body_a);
        }
    }

    return vec4f(col, 1.0);
}

// =============================================================================
// PASS 2: Curved Vessels (vs_vessel + fs_vessel_wall / fs_vessel_lumen)
// =============================================================================

struct VesselOut {
    @builtin(position) pos: vec4f,
    @location(0) world_pos: vec2f,
    @location(1) @interpolate(flat) v_idx: u32,
    @location(2) @interpolate(flat) cp_r: vec4f,    // (cp.x, cp.y, r, h)
    @location(3) @interpolate(flat) nrm_len: vec4f, // (nrm.x, nrm.y, len, 0.0)
}

fn vessel_cp(p0: vec2f, p1: vec2f, h: f32) -> vec2f {
    let d = p1 - p0;
    let len = max(length(d), 1e-4);
    let n = vec2f(-d.y / len, d.x / len);
    let bend = (h - 0.5) * min(len * 0.22, 20.0) + sin(u.time_sec * 2.1 + h * TWO_PI) * 1.3;
    return (p0 + p1) * 0.5 + n * bend;
}

@vertex
fn vs_vessel(
    @builtin(vertex_index) vid: u32,
    @builtin(instance_index) iid: u32,
) -> VesselOut {
    var out: VesselOut;
    out.v_idx = iid;
    out.cp_r = vec4f(0.0);
    out.nrm_len = vec4f(0.0);
    let o = iid * STRIDE_VESSEL;
    let p0 = vec2f(vessels[o], vessels[o + 1u]);
    let p1 = vec2f(vessels[o + 2u], vessels[o + 3u]);
    let diff = p1 - p0;
    let len = length(diff);
    if (len < 1.0) {
        out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
        out.world_pos = p0;
        return out;
    }

    let tdir = diff / len;
    let ndir = vec2f(-tdir.y, tdir.x);
    let base_r = max(vessels[o + 4u], 1.4);
    let flow_pulse = vessels[o + 6u];
    let infl = vessels[o + 7u];
    let wound_sev = vessels[o + 9u];
    let flow_rate = clamp(vessels[o + 10u], 0.0, 2.0);
    let sev_code = vessels[o + 11u];
    let is_quarantine = sev_code >= 1.5;
    let swell = 1.0 + select(0.0, min(infl, 1.35) * 0.42, infl > 0.05)
        + select(0.0, flow_pulse * 0.07, flow_rate > 0.15 && !is_quarantine);
    let r = max(1.2, base_r * 0.78 * swell);
    let h = hash_pair(p0.x, p0.y, p1.x, p1.y);
    let cp = vessel_cp(p0, p1, h);

    out.cp_r = vec4f(cp.x, cp.y, r, h);
    out.nrm_len = vec4f(ndir.x, ndir.y, len, 0.0);

    // Tight oriented bounding quad aligned to vessel axis (slashes diagonal overdraw 3-4x)
    let bend = dot(cp - (p0 + p1) * 0.5, ndir);
    let needs_wide = infl > 0.05 || sev_code >= 0.5 || wound_sev > 0.08;
    let pad = select(max(r * 1.75, 10.0), max(r * 2.45, 16.0), needs_wide);
    let c = quad_corner(vid);
    let u_coord = mix(-pad, len + pad, c.x * 0.5 + 0.5);
    let v_lo = min(0.0, bend * 0.5) - pad;
    let v_hi = max(0.0, bend * 0.5) + pad;
    let v_coord = mix(v_lo, v_hi, c.y * 0.5 + 0.5);
    let wp = p0 + tdir * u_coord + ndir * v_coord;
    out.world_pos = wp;
    out.pos = world_to_ndc(wp);
    return out;
}

fn eval_vessel_dt(p: vec2f, p0: vec2f, cp: vec2f, p1: vec2f, severed: bool) -> vec2f {
    if (!severed) {
        return sd_quad_bezier_t(p, p0, cp, p1);
    }
    // Split cleanly with a torn gap at t = 0.42 .. 0.58
    let a0 = p0;
    let acp = split_quad_cp(p0, cp, p1, 0.0, 0.42);
    let a1 = split_quad_p0(p0, cp, p1, 0.42);
    let da = sd_quad_bezier_t(p, a0, acp, a1);

    let b0 = split_quad_p0(p0, cp, p1, 0.58);
    let bcp = split_quad_cp(p0, cp, p1, 0.58, 1.0);
    let b1 = p1;
    let db = sd_quad_bezier_t(p, b0, bcp, b1);

    if (da.x <= db.x) {
        return vec2f(da.x, da.y * 0.42);
    }
    return vec2f(db.x, 0.58 + db.y * 0.42);
}

@fragment
fn fs_vessel_wall(in: VesselOut) -> @location(0) vec4f {
    let o = in.v_idx * STRIDE_VESSEL;
    let p0 = vec2f(vessels[o], vessels[o + 1u]);
    let p1 = vec2f(vessels[o + 2u], vessels[o + 3u]);
    let infl = vessels[o + 7u];
    let is_bridge = vessels[o + 8u] > 0.5;
    let flow_rate = clamp(vessels[o + 10u], 0.0, 2.0);
    let sev_code = vessels[o + 11u];
    let is_severed = (sev_code > 0.5) && (sev_code < 1.5);
    let is_quarantine = sev_code >= 1.5;

    let cp = in.cp_r.xy;
    let r = in.cp_r.z;
    let aa = world_pixel_size() * 1.0;

    var accum = vec4f(0.0);

    let dt = eval_vessel_dt(in.world_pos, p0, cp, p1, is_severed);
    let d = dt.x;
    let q_pt = eval_quad(p0, cp, p1, dt.y);

    // 1. Soft dark tissue-recess shadow (+1.8px Y) reusing single closest-point sample
    let ds = length((in.world_pos - vec2f(0.0, 1.8)) - q_pt);
    let sh_a = smoothstep(r * 1.55 + aa * 2.0, r * 0.75, ds) * 0.42;
    accum = blend_over(accum, vec4f(0.07, 0.008, 0.016, sh_a));

    // 2. Fiery orange inflammation glow
    if (infl > 0.05) {
        let inf_a = clamp((infl - 0.05) * 0.55, 0.0, 0.56);
        let ga = smoothstep(r * 1.85, r * 0.8, d) * inf_a;
        accum = blend_over(accum, vec4f(1.0, 0.463, 0.11, ga));
    }

    // 3. Subtle warm bridge glow
    if (is_bridge) {
        let ba = smoothstep(r * 1.32, r * 0.8, d) * 0.16;
        accum = blend_over(accum, vec4f(1.0, 0.68, 0.45, ba));
    }

    // 3b. Quarantine clot dam warm amber wall aura
    var dam_bulge = 0.0;
    if (is_quarantine) {
        let q_prog = clamp(vessels[o + 9u], 0.2, 1.0);
        let q_half = 0.20 * (0.5 + 0.5 * q_prog);
        let q_edge = abs(dt.y - 0.5);
        let q_mask = 1.0 - smoothstep(q_half - 0.03, q_half + 0.06, q_edge);
        let q_glow = (1.0 - smoothstep(r * 0.72, r * 2.15, d)) * q_mask * (0.30 + 0.26 * q_prog);
        accum = blend_over(accum, vec4f(0.95, 0.62, 0.16, q_glow));
        dam_bulge = r * 0.18 * q_mask;
    }

    // 4. Outer maroon muscular wall (diameter = r * 2.15 => radius = r * 1.075)
    let wall_col = select(
        select(vec3f(0.239, 0.039, 0.071), vec3f(0.349, 0.086, 0.055), infl > 0.35),
        vec3f(0.137, 0.031, 0.055),
        (flow_rate < 0.15) || is_quarantine
    );
    let wall_r = r * 1.15 + dam_bulge;
    let wall_a = smoothstep(wall_r + aa, wall_r - aa, d);
    accum = blend_over(accum, vec4f(wall_col, wall_a));

    if (accum.a < 0.005) {
        discard;
    }
    return accum;
}

@fragment
fn fs_vessel_lumen(in: VesselOut) -> @location(0) vec4f {
    let o = in.v_idx * STRIDE_VESSEL;
    let p0 = vec2f(vessels[o], vessels[o + 1u]);
    let p1 = vec2f(vessels[o + 2u], vessels[o + 3u]);
    let o2 = vessels[o + 5u];
    let flow_pulse = vessels[o + 6u];
    let infl = vessels[o + 7u];
    let wound_sev = vessels[o + 9u];
    let flow_rate = clamp(vessels[o + 10u], 0.0, 2.0);
    let sev_code = vessels[o + 11u];
    let is_severed = (sev_code > 0.5) && (sev_code < 1.5);
    let is_quarantine = sev_code >= 1.5;

    let cp = in.cp_r.xy;
    let r = in.cp_r.z;
    let h = in.cp_r.w;
    let nrm = in.nrm_len.xy;
    let len = in.nrm_len.z;
    let aa = world_pixel_size() * 1.0;

    let dt = eval_vessel_dt(in.world_pos, p0, cp, p1, is_severed);
    let d = dt.x;
    let eff_flow = select(flow_rate, min(flow_rate, 0.08), is_quarantine);
    var lum_col = vessel_color(o2, infl, eff_flow);
    if (is_quarantine) {
        lum_col = mix(lum_col, vec3f(0.16, 0.04, 0.07), 0.42);
    }
    var accum = vec4f(0.0);

    // 1. Inner translucent blood lumen (radius = r * 0.72)
    let lum_r = r * 0.72;
    let lum_a = smoothstep(lum_r + aa, lum_r - aa, d) * select(0.84, 0.72, eff_flow < 0.15);
    accum = blend_over(accum, vec4f(lum_col, lum_a));

    // 2. Bright core highlight when flowing
    if (eff_flow >= 0.15) {
        let hi_col = min(vec3f(1.0), lum_col + vec3f(0.20, 0.16, 0.16));
        let hi_a = smoothstep(max(0.5, r * 0.31) + aa, 0.0, d) * 0.34;
        accum = blend_over(accum, vec4f(hi_col, hi_a));
    }

    // 3. Wet sheen ridge reusing single closest-point sample (skip outside lumen)
    if (d <= lum_r + 1.0) {
        let q_pt = eval_quad(p0, cp, p1, dt.y);
        let d_sheen = length((in.world_pos - nrm * (r * 0.28)) - q_pt);
        let sheen_a = smoothstep(max(0.45, r * 0.13) + aa, 0.0, d_sheen) * select(0.24, 0.11, is_quarantine);
        accum = blend_over(accum, vec4f(1.0, 0.88, 0.85, sheen_a));
    }

    // 4. Traveling systolic pulse wave (stopped when stalled, severed, or quarantined)
    if (!is_severed && !is_quarantine && flow_rate >= 0.15) {
        let pt = fract(u.time_sec * (0.65 * flow_rate + flow_pulse * 0.38) + h);
        let pp = eval_quad(p0, cp, p1, pt);
        let pfade = sin(pt * PI);
        if (pfade > 0.12) {
            let pr = max(2.6, r * 1.15);
            let pd = length(in.world_pos - pp);
            let pa = smoothstep(pr, 0.0, pd) * pfade * (0.36 + flow_pulse * 0.22);
            let pcol = mix(min(vec3f(1.0), lum_col + vec3f(0.2, 0.16, 0.14)), vec3f(1.0, 0.93, 0.88), smoothstep(pr * 0.5, 0.0, pd));
            accum = blend_over(accum, vec4f(pcol, pa));
        }
    }

    // 5. Torn dark open cuffs & crimson rings when severed (1.0), or golden-amber fibrin clot dam when quarantined (2.0)
    if (is_severed) {
        let end_a = eval_quad(p0, cp, p1, 0.42);
        let end_b = eval_quad(p0, cp, p1, 0.58);
        let cuff_r = max(2.6, r * 1.18);
        let ring_r = max(2.2, r * 0.92);
        let de = min(length(in.world_pos - end_a), length(in.world_pos - end_b));
        let cuff_a = smoothstep(cuff_r + aa, cuff_r - aa, de);
        accum = blend_over(accum, vec4f(0.078, 0.012, 0.027, cuff_a));
        let ring_a = smoothstep(1.3 + aa, 0.3, abs(de - ring_r)) * 0.82;
        accum = blend_over(accum, vec4f(1.0, 0.267, 0.298, ring_a));
    } else if (is_quarantine) {
        let q_prog = clamp(wound_sev, 0.2, 1.0);
        let dam_scale = 0.5 + 0.5 * q_prog;
        let dam_half = 0.20 * dam_scale;
        let t_rel = (dt.y - 0.5) / max(dam_half, 1e-4);
        let c_pt = eval_quad(p0, cp, p1, dt.y);
        let tang = safe_normalize(2.0 * ((1.0 - dt.y) * (cp - p0) + dt.y * (p1 - cp)));
        let loc_n = vec2f(-tang.y, tang.x);
        let s_lat = dot(in.world_pos - c_pt, loc_n);

        let plug_r = r * (1.02 + 0.22 * q_prog) * (0.92 + 0.08 * sin(dt.y * 28.0 + h * TWO_PI));
        let end_round = sqrt(max(1.0 - clamp(t_rel * t_rel, 0.0, 1.0) * 0.65, 0.15));
        let plug_rad_here = plug_r * end_round;

        let d_plug_x = (abs(dt.y - 0.5) - dam_half) * max(len, 1.0);
        let d_plug_y = abs(s_lat) - plug_rad_here;
        let d_plug = length(max(vec2f(d_plug_x, d_plug_y), vec2f(0.0))) + min(max(d_plug_x, d_plug_y), 0.0);

        let q_uv = vec2f(t_rel * 3.8 + h * 11.3, s_lat / max(r, 1.0) * 2.2);
        let edge_bump = (vnoise(q_uv * 2.1 + vec2f(h * 7.0, 3.1)) - 0.5) * r * 0.20;
        let d_plug_org = d_plug - edge_bump;

        let q_pulse = 0.84 + 0.16 * sin(u.time_sec * 3.2 + h * TWO_PI);

        // Warm amber sealing glow halo around the clot dam
        let halo_a = (1.0 - smoothstep(-r * 0.1, r * 1.45, d_plug_org)) * (0.28 + 0.24 * q_prog) * q_pulse;
        accum = blend_over(accum, vec4f(1.0, 0.66, 0.14, halo_a));

        // Dense fibrous fibrin plug body with criss-cross woven strands
        let plug_a = 1.0 - smoothstep(-aa, aa, d_plug_org);
        if (plug_a > 0.004) {
            let strand_p = vec2f((dt.y - 0.5) * max(len, 16.0) / max(r, 2.0), s_lat / max(r, 2.0));
            let sw = (vnoise(strand_p * 1.4 + vec2f(h * 13.7, 4.2)) - 0.5) * 0.85;
            let diag1 = abs(sin((strand_p.x * 2.6 + strand_p.y * 2.2 + sw) * PI));
            let diag2 = abs(sin((strand_p.x * 2.6 - strand_p.y * 2.2 - sw * 0.9) * PI));
            let weave = abs(sin((strand_p.x * 1.7 + sin(strand_p.y * 2.0) * 0.55 + h * 6.0) * PI));
            let f1 = 1.0 - smoothstep(0.06, 0.28, diag1);
            let f2 = 1.0 - smoothstep(0.06, 0.28, diag2);
            let f3 = 1.0 - smoothstep(0.08, 0.30, weave);
            let strands = clamp(max(f1, f2) * 0.92 + f3 * 0.40, 0.0, 1.0);
            let knots = smoothstep(0.28, 0.72, f1 * f2);

            let lat_norm = clamp(abs(s_lat) / max(plug_rad_here, 1e-4), 0.0, 1.0);
            let edge_shade = 1.0 - smoothstep(0.45, 1.0, lat_norm) * 0.28;
            let end_seam = 1.0 - smoothstep(0.78, 1.0, clamp(abs(t_rel), 0.0, 1.0));

            let base_dam = mix(vec3f(0.38, 0.16, 0.025), vec3f(0.68, 0.34, 0.05), end_seam * edge_shade);
            let hot_gold = mix(vec3f(1.0, 0.82, 0.28), vec3f(1.0, 0.95, 0.68), knots);
            var dam_col = mix(base_dam, hot_gold, strands * (0.72 + 0.22 * q_pulse));

            // Warm golden-amber rim highlight along the sealed dam contour
            let rim_hi = (1.0 - smoothstep(0.0, max(1.4, r * 0.30) + aa, abs(d_plug_org + max(0.8, r * 0.14)))) * (0.72 + 0.28 * q_pulse);
            dam_col = mix(dam_col, vec3f(1.0, 0.88, 0.42), rim_hi * 0.78);

            // Darkened wedge cuff right where the dam meets the stalled vessel ends
            let cuff_end = smoothstep(0.86, 1.0, clamp(abs(t_rel), 0.0, 1.0)) * 0.38;
            dam_col = mix(dam_col, vec3f(0.24, 0.09, 0.02), cuff_end);

            accum = blend_over(accum, vec4f(dam_col, plug_a));
        }
    } else if (wound_sev > 0.08) {
        // Active wound bleed glow at midpoint
        let mp = eval_quad(p0, cp, p1, 0.5);
        let wr = r * (1.1 + wound_sev * 1.0);
        let wd = length(in.world_pos - mp);
        let wa = smoothstep(wr, 0.0, wd) * clamp(wound_sev * 0.78, 0.0, 0.85);
        accum = blend_over(accum, vec4f(1.0, 0.165, 0.212, wa));
    }

    if (accum.a < 0.005) {
        discard;
    }
    return accum;
}

// =============================================================================
// PASS 3: Organs (vs_organ + fs_organ_internal / wound / mouth / eye)
// =============================================================================

struct OrganOut {
    @builtin(position) pos: vec4f,
    @location(0) world_pos: vec2f,
    @location(1) @interpolate(flat) o_idx: u32,
}

fn vs_organ_kind(vid: u32, iid: u32, target_kind: i32) -> OrganOut {
    var out: OrganOut;
    out.o_idx = iid;
    let o = iid * STRIDE_ORGAN;
    let kind = i32(round(organs[o + 3u]));
    if (kind != target_kind) {
        out.world_pos = vec2f(0.0);
        out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
        return out;
    }
    let ox = organs[o];
    let oy = organs[o + 1u];
    let r = max(organs[o + 2u], 6.0);
    let lobe_idx = i32(round(organs[o + 4u]));
    let extra0 = organs[o + 10u];
    let extra1 = organs[o + 11u];

    var pad = r * 2.2;
    if (kind == ORG_HEART) {
        let sc = clamp(extra0, 1.0, 3.0);
        pad = r * (2.30 + sc * 0.14);
    } else if (kind == ORG_LUNG) {
        pad = r * 1.95;
    } else if (kind == ORG_EYE) {
        pad = r * 2.45;
    } else if (kind == ORG_MOUTH) {
        pad = r * 2.75;
    } else if (kind == ORG_WOUND) {
        let hl = select(r * 1.25, clamp(extra1, 10.0, 34.0), extra1 > 0.1);
        pad = hl * 1.85;
    }

    let sh = lobe_shudder(lobe_idx, u.time_sec);
    let wp = vec2f(ox, oy) + sh + quad_corner(vid) * (pad + 6.0);
    out.world_pos = wp;
    out.pos = world_to_ndc(wp);
    return out;
}

@vertex
fn vs_organ_internal(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> OrganOut {
    return vs_organ_kind(vid, iid, ORG_HEART);
}

@vertex
fn vs_organ_lung(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> OrganOut {
    return vs_organ_kind(vid, iid, ORG_LUNG);
}

@vertex
fn vs_organ_wound(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> OrganOut {
    return vs_organ_kind(vid, iid, ORG_WOUND);
}

@vertex
fn vs_organ_mouth(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> OrganOut {
    return vs_organ_kind(vid, iid, ORG_MOUTH);
}

@vertex
fn vs_organ_eye(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> OrganOut {
    return vs_organ_kind(vid, iid, ORG_EYE);
}

// Returns vec2f(signed_distance, septum_groove [0..1])
// Organic pulsating muscular vascular bulge in heart-local rotated coordinates.
fn eval_heart_bulge(p: vec2f, r: f32, contract: f32, phase_rad: f32, shared_count: f32, alive: f32) -> vec2f {
    let dist_c = length(p);
    let ang = atan2(p.y, p.x);
    let ripple_mask = smoothstep(r * 0.25, r * 0.65, dist_c);
    let ripple = (sin(ang * 3.0 + phase_rad) * 0.032
        + cos(ang * 5.0 - phase_rad * 0.72) * 0.018) * r * alive * ripple_mask;

    // Systolic muscular bulge wave expands outward with val1; subtle peristaltic lag across chambers.
    let p_lag1 = 0.5 + 0.5 * sin(phase_rad - 0.85);
    let p_lag2 = 0.5 + 0.5 * sin(phase_rad + 0.95);
    let swell_main = vec2f(1.0 + contract * 0.19, 1.0 + contract * 0.14);
    let swell_sub = vec2f(
        1.0 + contract * 0.15 + p_lag1 * 0.035 * alive,
        1.0 + contract * 0.12 - p_lag1 * 0.020 * alive,
    );
    let swell_tri = vec2f(
        1.0 + contract * 0.14 + p_lag2 * 0.032 * alive,
        1.0 + contract * 0.16 - p_lag2 * 0.018 * alive,
    );
    let swell_mid = 1.0 + contract * 0.15;

    if (shared_count < 1.5) {
        // Solo: plump organic cardiac bulge with slight offset atrium lobe
        let d_belly = sd_ellipse_approx(p - vec2f(-r * 0.06, r * 0.07), vec2f(r * 0.80, r * 0.68) * swell_main);
        let d_atrium = sd_ellipse_approx(p - vec2f(r * 0.36, -r * 0.28), vec2f(r * 0.48, r * 0.42) * swell_sub);
        let d_root = sd_ellipse_approx(p - vec2f(-r * 0.46, -r * 0.20), vec2f(r * 0.30, r * 0.26) * swell_tri);
        let d12 = smin(d_belly, d_atrium, r * 0.42);
        let d_all = smin(d12, d_root, r * 0.34) - ripple;
        let gap = abs(d_belly - d_atrium);
        let sep = (1.0 - smoothstep(0.0, r * 0.26, gap)) * smoothstep(r * 0.04, -r * 0.26, d_all);
        return vec2f(d_all, sep * 0.72);
    }

    if (shared_count < 2.5) {
        // 2-way shared: fuller asymmetrical twin-chamber bulge
        let d_a = sd_ellipse_approx(p - vec2f(-r * 0.31, r * 0.08), vec2f(r * 0.72, r * 0.63) * swell_main);
        let d_b = sd_ellipse_approx(p - vec2f(r * 0.34, -r * 0.10), vec2f(r * 0.66, r * 0.58) * swell_sub);
        let d_mid = sd_ellipse_approx(p, vec2f(r * 0.52, r * 0.48) * swell_mid);
        let d_ab = smin(d_a, d_b, r * 0.38);
        let d_all = smin(d_ab, d_mid, r * 0.34) - ripple;
        let gap = abs(d_a - d_b);
        let sep = (1.0 - smoothstep(0.0, r * 0.24, gap)) * smoothstep(r * 0.04, -r * 0.28, d_all);
        return vec2f(d_all, sep * 0.88);
    }

    // 3-way shared: massive triple-chamber pulsating cardiac hub
    let d_a = sd_ellipse_approx(p - vec2f(-r * 0.36, -r * 0.24), vec2f(r * 0.63, r * 0.56) * swell_main);
    let d_b = sd_ellipse_approx(p - vec2f(r * 0.38, -r * 0.18), vec2f(r * 0.59, r * 0.53) * swell_sub);
    let d_c = sd_ellipse_approx(p - vec2f(-r * 0.02, r * 0.37), vec2f(r * 0.65, r * 0.56) * swell_tri);
    let d_mid = sd_ellipse_approx(p, vec2f(r * 0.56, r * 0.54) * swell_mid);
    let k_tri = r * 0.36;
    let d_ab = smin(d_a, d_b, k_tri);
    let d_abc = smin(d_ab, d_c, k_tri);
    let d_all = smin(d_abc, d_mid, r * 0.32) - ripple;
    let min_g = min(abs(d_a - d_b), min(abs(d_b - d_c), abs(d_c - d_a)));
    let sep = (1.0 - smoothstep(0.0, r * 0.22, min_g)) * smoothstep(r * 0.04, -r * 0.28, d_all);
    return vec2f(d_all, sep * 0.92);
}

fn sd_heart(p: vec2f, r: f32, contract: f32, phase_rad: f32, shared_count: f32, alive: f32) -> f32 {
    return eval_heart_bulge(p, r, contract, phase_rad, shared_count, alive).x;
}

@fragment
fn fs_organ_internal(in: OrganOut) -> @location(0) vec4f {
    let o = in.o_idx * STRIDE_ORGAN;
    let center = vec2f(organs[o], organs[o + 1u]);
    let r = max(organs[o + 2u], 8.0);
    let kind = i32(round(organs[o + 3u]));
    let lobe_idx = i32(round(organs[o + 4u]));
    let phase = organs[o + 5u];
    let val0 = organs[o + 6u];
    let val1 = organs[o + 8u];
    let infl = clamp(organs[o + 9u], 0.0, 1.5);
    let is_dead = lobe_is_dead(lobe_idx);
    let aa = world_pixel_size() * 1.1;

    if (kind == ORG_HEART) {
        let lp = in.world_pos - center;
        let bpm_norm = clamp(val0, 0.0, 1.0);
        let look_angle = organs[o + 7u];
        let shared_count = clamp(organs[o + 10u], 1.0, 3.0);
        let actual_bpm = organs[o + 11u];
        let is_stopped = (actual_bpm <= 0.5) || is_dead;
        let alive = select(1.0, 0.0, is_stopped);
        let contract = select(clamp(val1, 0.0, 1.0), 0.0, is_stopped);
        let phase_rad = phase * TWO_PI;

        let septic_t = select(0.0, clamp((infl - 0.12) / 0.88, 0.0, 1.0), infl > 0.12);
        let septic_active = (infl > 0.12) && !is_stopped;
        let septic_pulse = 0.5 + 0.5 * sin(u.time_sec * (7.5 + septic_t * 6.0) + phase_rad);
        let tremor_wave = sin(u.time_sec * 23.0 + phase * 17.3) * 0.55
            + sin(u.time_sec * 37.0 - phase * 9.1) * 0.45;
        let phase_eff = phase_rad + select(0.0, tremor_wave * (0.28 + 0.52 * septic_t), septic_active);
        let tremor_off = select(
            vec2f(0.0),
            vec2f(
                sin(u.time_sec * 31.0 + phase * 13.1),
                cos(u.time_sec * 27.0 + phase * 7.9),
            ) * (r * 0.026 * septic_t),
            septic_active,
        );

        let tilt = look_angle + sin(phase_eff) * 0.025 * alive
            + select(0.0, sin(u.time_sec * 29.0 + phase * 11.7) * 0.032 * septic_t, septic_active);
        let rp = rot2(lp, -tilt) + tremor_off;

        let hs = eval_heart_bulge(rp, r, contract, phase_eff, shared_count, alive);
        let d_h = hs.x;
        let septum = hs.y;

        var accum = vec4f(0.0);

        // 1. Warm crimson-scarlet subsurface pulse halo (live only, driven by val1 + BPM)
        if (!is_stopped) {
            let glow_span = r * (0.90 + contract * 0.38 + bpm_norm * 0.08);
            let gt = clamp(max(d_h, 0.0) / max(glow_span, 1.0), 0.0, 1.0);
            let gf = 1.0 - smoothstep(0.0, 1.0, gt);
            let ga = gf * gf * (0.28 + contract * 0.36 + infl * 0.12);
            let gcol = mix(vec3f(0.92, 0.14, 0.18), vec3f(1.0, 0.36, 0.16), clamp(infl * 0.55, 0.0, 0.6));
            accum = blend_over(accum, vec4f(gcol, ga));

            // Endocarditis: soft pulsing toxic lime-amber outer septic halo
            if (septic_t > 0.0) {
                let sep_span = r * (0.95 + septic_t * 0.35 + septic_pulse * 0.14);
                let st = clamp(max(d_h, 0.0) / max(sep_span, 1.0), 0.0, 1.0);
                let sf = 1.0 - smoothstep(0.0, 1.0, st);
                let sep_col = mix(vec3f(0.76, 0.88, 0.12), vec3f(0.98, 0.70, 0.10), 0.38 + 0.30 * septic_pulse);
                let sep_a = sf * sf * (0.28 + septic_t * 0.48) * (0.72 + 0.28 * septic_pulse);
                accum = blend_over(accum, vec4f(sep_col, sep_a));
            }
        }

        // 2. Deep oxblood vascular root collar feathering smoothly around the perimeter
        let collar_w = r * (0.50 + (shared_count - 1.0) * 0.10 + contract * 0.06);
        let c_ang = atan2(rp.y, rp.x);
        let c_ribs = 0.86 + 0.14 * sin(c_ang * (8.0 + floor(shared_count + 0.5) * 2.0) + sin(d_h * 0.18));
        let c_dist = max(d_h, 0.0) / max(collar_w * c_ribs, 1.0);
        if (c_dist < 1.0) {
            let ca = pow(max(1.0 - c_dist, 0.0), 1.65) * select(0.80, 0.64, is_stopped);
            var ccol = select(
                mix(vec3f(0.28, 0.026, 0.048), vec3f(0.12, 0.010, 0.024), smoothstep(0.0, 0.72, c_dist)),
                mix(vec3f(0.18, 0.12, 0.16), vec3f(0.09, 0.058, 0.084), smoothstep(0.0, 0.72, c_dist)),
                is_stopped,
            );
            if (septic_active) {
                ccol = mix(ccol, vec3f(0.32, 0.30, 0.04), septic_t * 0.42 * (1.0 - c_dist));
            }
            accum = blend_over(accum, vec4f(ccol, ca));
        }

        // 3. Organic wet 3D muscular bulge body
        if (d_h < aa * 1.5) {
            let eps = max(1.0, r * 0.055);
            let gx = sd_heart(rp + vec2f(eps, 0.0), r, contract, phase_eff, shared_count, alive)
                - sd_heart(rp - vec2f(eps, 0.0), r, contract, phase_eff, shared_count, alive);
            let gy = sd_heart(rp + vec2f(0.0, eps), r, contract, phase_eff, shared_count, alive)
                - sd_heart(rp - vec2f(0.0, eps), r, contract, phase_eff, shared_count, alive);
            let n2 = safe_normalize(vec2f(gx, gy));

            let depth = max(-d_h, 0.0);
            let dome_depth = r * (0.64 + (shared_count - 1.0) * 0.08 + contract * 0.08);
            let h_raw = sqrt(clamp(depth / max(dome_depth, 1.0), 0.0, 1.0));
            let h_dome = max(0.04, h_raw - septum * 0.24);
            let slope = clamp((1.0 - h_raw * 0.68) * 1.28, 0.12, 1.50);

            // Curved procedural myocardial fiber striation ripples
            let np = rp / max(r, 1.0);
            let nrad = length(np);
            let nang = atan2(np.y, np.x);
            let warp_n = vnoise(np * 3.1 + vec2f(2.7, 5.4)) - 0.5;
            let f_coord = nrad * 9.5 + sin(nang * 2.0 + np.x * 1.6 - np.y * 1.2) * 1.35 + warp_n * 1.1 - contract * 0.28 * alive;
            let stria_a = sin(f_coord * PI);
            let stria_b = sin((f_coord * 2.15 + nang * 2.0) * PI);
            let stria = stria_a * 0.68 + stria_b * 0.32;
            let stria_slope = cos(f_coord * PI) * 0.16;
            let tang = vec2f(-n2.y, n2.x);
            let fiber_n = n2 * stria_slope + tang * (stria_b * 0.055);
            let n3 = safe_normalize3(vec3f(n2 * slope + fiber_n * smoothstep(0.0, 0.35, h_raw), max(h_dome, 0.16)));

            let view = vec3f(0.0, 0.0, 1.0);
            let l_dir = safe_normalize3(vec3f(-0.42, -0.56, 0.71));
            let l_rim = safe_normalize3(vec3f(0.56, 0.44, 0.70));
            let ndotl = clamp(dot(n3, l_dir) * 0.65 + 0.35, 0.0, 1.0);
            let ndotv = clamp(dot(n3, view), 0.0, 1.0);
            let fresnel = pow(max(1.0 - ndotv, 0.0), 2.5);
            let h1 = safe_normalize3(l_dir + view);
            let h2 = safe_normalize3(l_rim + view);
            let ndoth1 = clamp(dot(n3, h1), 0.0, 1.0);
            let ndoth2 = clamp(dot(n3, h2), 0.0, 1.0);

            var hcol = vec3f(0.0);
            if (is_stopped) {
                // Cold still necrotic ash-plum tint when actual_bpm <= 0.5 or lobe is dead
                hcol = mix(vec3f(0.115, 0.075, 0.108), vec3f(0.255, 0.185, 0.240), smoothstep(0.0, 0.58, ndotl * h_dome + 0.14));
                hcol = mix(hcol, vec3f(0.395, 0.310, 0.365), smoothstep(0.56, 0.98, ndotl * h_dome + 0.12) * 0.65);
                hcol = hcol * (0.90 + stria * 0.08);
                hcol = mix(hcol, vec3f(0.085, 0.055, 0.082), septum * 0.60);
                // Muted cold sheen
                let cold_spec = pow(max(ndoth1, 0.0), 18.0) * 0.16;
                hcol = mix(hcol, vec3f(0.68, 0.62, 0.70), cold_spec);
                let rim = smoothstep(-2.4, 0.3, d_h);
                hcol = mix(hcol, vec3f(0.075, 0.048, 0.072), rim * 0.72);
            } else {
                // Deep oxblood -> arterial crimson -> warm scarlet crown
                let shade = clamp(ndotl * (0.58 + 0.42 * h_dome), 0.0, 1.0);
                hcol = mix(vec3f(0.20, 0.016, 0.042), vec3f(0.68, 0.062, 0.118), smoothstep(0.0, 0.52, shade));
                hcol = mix(hcol, vec3f(0.96, 0.22, 0.21), smoothstep(0.50, 0.96, shade) * 0.78);

                // Muscle fiber striation contrast (deep venous troughs vs bright arterial ridges)
                hcol = mix(hcol * vec3f(0.76, 0.68, 0.74), min(vec3f(1.0), hcol * vec3f(1.14, 1.08, 1.04)), clamp(stria * 0.5 + 0.5, 0.0, 1.0));

                // Inter-chamber muscular septum fold
                hcol = mix(hcol, vec3f(0.14, 0.010, 0.028), septum * 0.62);

                // Warm crimson-scarlet subsurface glow pulsing brighter on peak systole (val1)
                let sss_peak = pow(clamp(h_dome, 0.0, 1.0), 1.35) * (0.18 + contract * 0.68);
                let sss_col = mix(vec3f(1.0, 0.25, 0.22), vec3f(1.0, 0.46, 0.18), clamp(infl * 0.55, 0.0, 0.65));
                hcol = mix(hcol, sss_col, clamp(sss_peak * 0.56, 0.0, 0.62));

                // Endocarditis: pulsing toxic lime-amber septic mottling creeping across the myocardium
                if (septic_t > 0.0) {
                    let mot_p = np * 3.4 + vec2f(phase * 3.7, -phase * 2.1);
                    let mot_n = fbm2(mot_p + vec2f(sin(u.time_sec * 1.6) * 0.25, cos(u.time_sec * 1.3) * 0.25));
                    let mot_n2 = vnoise(np * 6.8 - vec2f(u.time_sec * 0.9, u.time_sec * 0.7));
                    let creep = smoothstep(0.68 - septic_t * 0.34, 0.88 - septic_t * 0.26, mot_n * 0.74 + mot_n2 * 0.26);
                    let vein_mottle = (1.0 - smoothstep(0.0, 0.14, abs(mot_n - 0.52))) * septic_t * 0.58;
                    let sep_mask = clamp(max(creep, vein_mottle) * (0.55 + 0.45 * septic_t) * (0.72 + 0.28 * septic_pulse), 0.0, 0.92);
                    let sep_lime = vec3f(0.56, 0.94, 0.14);
                    let sep_amber = vec3f(0.98, 0.68, 0.10);
                    let sep_surf = mix(sep_amber, sep_lime, smoothstep(0.32, 0.78, mot_n2));
                    hcol = mix(hcol, sep_surf, sep_mask * 0.84);
                    let sep_rim_dark = smoothstep(0.45 - septic_t * 0.25, 0.68 - septic_t * 0.34, mot_n) * (1.0 - creep);
                    hcol = mix(hcol, vec3f(0.18, 0.22, 0.04), sep_rim_dark * septic_t * 0.36);
                }

                // Crisp wet Blinn-Phong specular catchlights wrapped over muscle ripples
                let spec_broad = pow(max(ndoth1, 0.0), 14.0) * 0.30;
                let spec_sharp = pow(max(ndoth1, 0.0), 58.0) * 0.78;
                let spec_back = pow(max(ndoth2, 0.0), 20.0) * 0.18;
                let spec_a = clamp(spec_broad + spec_sharp + spec_back, 0.0, 0.92);
                hcol = mix(hcol, vec3f(1.0, 0.90, 0.87), spec_a);

                // Wet Fresnel scarlet rim inside edge + dark oxblood contact lip
                hcol = mix(hcol, vec3f(0.98, 0.34, 0.28), fresnel * smoothstep(-r * 0.38, -0.5, d_h) * (0.26 + contract * 0.22));
                let rim = smoothstep(-2.4, 0.3, d_h);
                hcol = mix(hcol, vec3f(0.14, 0.012, 0.032), rim * 0.70);
            }

            accum = blend_over(accum, vec4f(hcol, smoothstep(aa * 1.1, -aa * 1.1, d_h)));
        }
        if (accum.a < 0.005) { discard; }
        return accum;
    }

    discard;
    return vec4f(0.0);
}

@fragment
fn fs_organ_lung(in: OrganOut) -> @location(0) vec4f {
    let o = in.o_idx * STRIDE_ORGAN;
    let kind = i32(round(organs[o + 3u]));
    if (kind != ORG_LUNG) {
        discard;
    }
    let lobe_idx = i32(round(organs[o + 4u]));
    let center = vec2f(organs[o], organs[o + 1u]) + lobe_shudder(lobe_idx, u.time_sec);
    let r = max(organs[o + 2u], 8.0);
    let phase = organs[o + 5u];
    let val0 = organs[o + 6u];
    let val1 = organs[o + 8u];
    let is_dead = lobe_is_dead(lobe_idx);
    let aa = world_pixel_size() * 1.1;

    let lp = in.world_pos - center;
    let dilation = select(clamp(val0, 0.0, 1.3), 0.0, is_dead);
    let pinched = val1 > 0.5;
    var accum = vec4f(0.0);
    let ld = length(lp);

    if (!is_dead) {
        if (!pinched) {
            let mr = r * (1.2 + dilation * 0.45);
            let ma = smoothstep(mr, r * 0.35, ld) * (0.08 + dilation * 0.14);
            accum = blend_over(accum, vec4f(0.43, 0.894, 0.98, ma));
        } else {
            let ring_r = r * 1.18;
            let ang = atan2(lp.y, lp.x);
            let dash = step(0.0, sin(ang * 10.0));
            let ra = smoothstep(1.5 + aa, 0.2, abs(ld - ring_r)) * dash * 0.55;
            accum = blend_over(accum, vec4f(0.349, 0.89, 0.96, ra));
        }
    }

    let er = vec2f(
        r * select(0.94 + dilation * 0.12, 0.86, is_dead),
        r * select(0.86 + dilation * 0.10, 0.78, is_dead)
    );
    let d_out = sd_ellipse_approx(lp, er);
    if (d_out < aa * 2.0) {
        let g = clamp(length(lp - vec2f(-r * 0.2, -r * 0.2)) / (r * 1.05), 0.0, 1.0);
        var lcol = select(
            mix(vec3f(0.784, 0.294, 0.361), vec3f(0.478, 0.098, 0.165), smoothstep(0.15, 0.68, g)),
            mix(vec3f(0.353, 0.290, 0.322), vec3f(0.212, 0.169, 0.196), smoothstep(0.15, 0.68, g)),
            is_dead
        );
        lcol = mix(lcol, select(vec3f(0.212, 0.027, 0.067), vec3f(0.102, 0.075, 0.094), is_dead), smoothstep(0.68, 1.0, g));

        // Recessed central bronchus hole
        let hole_s = select(select(0.46 + dilation * 0.30, 0.24, pinched), 0.28, is_dead);
        let hr = vec2f(r * hole_s * 1.04, r * hole_s * select(0.90, 0.42, pinched || is_dead));
        let d_hole = sd_ellipse_approx(lp, hr);
        if (d_hole < 1.5) {
            let hg = clamp(length(lp / max(hr * 1.15, vec2f(1.0))), 0.0, 1.0);
            var hcol = mix(vec3f(0.035, 0.004, 0.020), select(vec3f(0.133, 0.024, 0.059), vec3f(0.11, 0.086, 0.106), is_dead), smoothstep(0.0, 0.72, hg));
            hcol = mix(hcol, select(vec3f(0.345, 0.067, 0.122), vec3f(0.212, 0.165, 0.192), is_dead), smoothstep(0.72, 1.0, hg));
            if (!pinched && !is_dead) {
                let ring_wave = sin(hg * 18.0 - phase) * 0.5 + 0.5;
                hcol = mix(hcol, vec3f(0.67, 0.36, 0.42), smoothstep(0.84, 0.98, ring_wave) * 0.28);
            }
            lcol = mix(lcol, hcol, smoothstep(1.2, -0.5, d_hole));
        }

        // Crisp top cyan O2 rim arc when open
        if (!pinched && !is_dead) {
            let ang = atan2(lp.y, lp.x);
            let arc_m = smoothstep(-PI * 0.85, -PI * 0.68, ang) * smoothstep(-PI * 0.1, -PI * 0.25, ang);
            let arc_d = abs(ld - r * (0.88 + dilation * 0.08));
            lcol = mix(lcol, vec3f(0.71, 0.94, 1.0), smoothstep(1.5, 0.0, arc_d) * arc_m * 0.4);
        }

        accum = blend_over(accum, vec4f(lcol, smoothstep(aa, -aa, d_out)));
    }

    // Pinched X marker
    if (pinched) {
        let s = r * 0.52;
        let d1 = sd_segment_t(lp, vec2f(-s, -s * 0.75), vec2f(s, s * 0.75)).x;
        let d2 = sd_segment_t(lp, vec2f(s, -s * 0.75), vec2f(-s, s * 0.75)).x;
        let dx = min(d1, d2);
        accum = blend_over(accum, vec4f(0.078, 0.016, 0.031, smoothstep(3.0 + aa, 2.2, dx) * 0.85));
        let xcol = select(vec3f(0.451, 0.925, 1.0), vec3f(0.435, 0.545, 0.573), is_dead);
        accum = blend_over(accum, vec4f(xcol, smoothstep(1.4 + aa, 0.7, dx)));
    }

    if (accum.a < 0.005) { discard; }
    return accum;
}

@fragment
fn fs_organ_wound(in: OrganOut) -> @location(0) vec4f {
    let o = in.o_idx * STRIDE_ORGAN;
    let kind = i32(round(organs[o + 3u]));
    if (kind != ORG_WOUND) {
        discard;
    }
    let center = vec2f(organs[o], organs[o + 1u]);
    let r = max(organs[o + 2u], 6.0);
    let phase = organs[o + 5u];
    let clot = clamp(organs[o + 6u], 0.0, 1.0);
    let look_ang = organs[o + 7u];
    let bleed = clamp(organs[o + 8u], 0.0, 1.0);
    let raw_ang = organs[o + 10u];
    let raw_hl = organs[o + 11u];
    let angle = select(select(phase, look_ang, abs(look_ang) > 1e-4), raw_ang, raw_hl > 0.1);
    let half_l = select(r * 1.25, clamp(raw_hl, 10.0, 34.0), raw_hl > 0.1);
    let aa = world_pixel_size() * 1.0;

    let lp = rot2(in.world_pos - center, -angle);
    var accum = vec4f(0.0);

    // 1. Glowing crimson ooze halo
    let ooze = (1.0 - clot * 0.62) * (0.45 + bleed * 0.55);
    let hd = length(lp / vec2f(half_l * 1.42, half_l * 0.85));
    let ha = smoothstep(1.0, 0.08, hd) * 0.52 * ooze;
    accum = blend_over(accum, vec4f(0.855, 0.086, 0.125, ha));

    // 2. Jagged wound lip & dark torn slit
    let open_amt = 1.0 - clot * 0.72;
    let pulse = select(0.0, sin(u.time_sec * 6.5 + phase) * 0.55 * bleed, bleed > 0.1);
    let tear_w = max(1.8, r * 0.44 * open_amt + pulse);
    let u_x = clamp(lp.x / max(half_l, 1.0), -1.0, 1.0);
    let taper = max(0.0, 1.0 - u_x * u_x);
    let jag = sin(phase * 13.7 + lp.x * 0.42) * tear_w * 0.24 * taper;
    let outer_hw = tear_w * 1.18 * sqrt(taper);
    let inner_hw = tear_w * 0.84 * sqrt(taper);

    if (abs(lp.x) < half_l * 1.08) {
        let d_lip = abs(lp.y - jag) - outer_hw;
        accum = blend_over(accum, vec4f(0.769, 0.204, 0.188, smoothstep(aa, -aa, d_lip) * 0.55 * (1.0 - clot * 0.45)));

        let d_slit = abs(lp.y - jag) - inner_hw;
        let slit_a = smoothstep(aa, -aa, d_slit);
        accum = blend_over(accum, vec4f(0.094, 0.008, 0.020, slit_a));

        // Wet crimson blood pool inside unclotted slit
        if (clot < 0.85) {
            let pool_d = length((lp - vec2f(0.0, tear_w * 0.12)) / vec2f(half_l * 0.68, max(1.4, tear_w * 0.48)));
            let pool_a = smoothstep(1.0, 0.65, pool_d) * (1.0 - clot / 0.85) * (0.55 + bleed * 0.45);
            accum = blend_over(accum, vec4f(0.824, 0.071, 0.110, pool_a * slit_a));
        }

        // Rim glow / crusted edge
        let edge_col = select(vec3f(1.0, 0.243, 0.259), vec3f(0.706, 0.376, 0.141), clot > 0.7);
        let edge_a = smoothstep(1.1 + aa, 0.2, abs(d_slit)) * 0.82;
        accum = blend_over(accum, vec4f(edge_col, edge_a));
    }

    // 3. Golden fibrin cross-stitches when clotting
    if (clot > 0.05) {
        let stitches = 4 + i32(clot * 4.0);
        let sy = max(2.2, tear_w * 0.95);
        var min_sd = 1e9;
        for (var k = 0; k < 8; k = k + 1) {
            if (k >= stitches) {
                break;
            }
            let uf = (f32(k) + 0.5) / f32(stitches);
            let sx = mix(-half_l * 0.74, half_l * 0.74, uf);
            let tilt = select(-2.6, 2.6, (k % 2) == 0);
            let d_st = sd_segment_t(lp, vec2f(sx - tilt, -sy), vec2f(sx + tilt, sy)).x;
            min_sd = min(min_sd, d_st);
        }
        let st_a = smoothstep(0.95 + aa, 0.35, min_sd) * clamp(clot * 0.95, 0.0, 0.95) * 0.84;
        accum = blend_over(accum, vec4f(1.0, 0.839, 0.376, st_a));
    }

    if (accum.a < 0.005) { discard; }
    return accum;
}

fn surface_feature_alpha() -> f32 {
    return clamp(u.skin_opacity / 0.48, 0.0, 1.0);
}

@fragment
fn fs_organ_mouth(in: OrganOut) -> @location(0) vec4f {
    let o = in.o_idx * STRIDE_ORGAN;
    let kind = i32(round(organs[o + 3u]));
    if (kind != ORG_MOUTH) {
        discard;
    }
    let face_alpha = surface_feature_alpha();
    if (face_alpha < 0.005) {
        discard;
    }
    let lobe_idx = i32(round(organs[o + 4u]));
    let is_dead = lobe_is_dead(lobe_idx);
    let sh = lobe_shudder(lobe_idx, u.time_sec);
    let center = vec2f(organs[o], organs[o + 1u]) + sh;
    let r = max(organs[o + 2u], 8.0);
    let mood = select(clamp(organs[o + 6u], -1.0, 1.0), -0.95, is_dead);
    let distress = select(clamp(organs[o + 7u], 0.0, 1.0), 0.0, is_dead);
    let open_in = clamp(organs[o + 8u], 0.0, 1.0);
    let style = i32(round(clamp(organs[o + 10u], 0.0, 5.0)));
    let tilt = clamp(organs[o + 11u], -0.45, 0.45);
    let n_lobes = u32(max(u.lobe_count, 0.0));
    let lo2 = select(0.9, lobes[u32(max(lobe_idx, 0)) * STRIDE_LOBE + 4u], lobe_idx >= 0 && u32(lobe_idx) < n_lobes);
    let aa = world_pixel_size() * 1.0;

    // Expression blend weights (alive only)
    let wince = select(smoothstep(0.14, 0.34, distress) * (1.0 - smoothstep(0.42, 0.62, distress)), 0.0, is_dead);
    let cry = select(smoothstep(0.40, 0.64, distress), 0.0, is_dead);
    let scream = select(smoothstep(0.72, 0.92, distress), 0.0, is_dead);
    let gasp = select(smoothstep(0.50, 0.25, lo2) * (1.0 - cry), 0.0, is_dead);

    // High-frequency jaw/lip quiver when crying or screaming
    let quiver_amp = r * (0.04 * cry + 0.06 * scream);
    let quiver = vec2f(
        sin(u.time_sec * 36.0 + f32(lobe_idx) * 2.7),
        cos(u.time_sec * 41.0 + f32(lobe_idx) * 1.9),
    ) * quiver_amp;

    let lp = rot2(in.world_pos - center - quiver, -tilt);
    let up_col = select(vec3f(0.424, 0.051, 0.106), vec3f(0.282, 0.208, 0.247), is_dead);
    let low_col = select(mix(vec3f(1.0, 0.596, 0.588), vec3f(0.96, 0.88, 0.92), cry * 0.45), vec3f(0.58, 0.502, 0.549), is_dead);
    let low_op = select(0.48 + cry * 0.32, 0.28, is_dead);
    let cavity_col = select(mix(vec3f(0.078, 0.008, 0.031), vec3f(0.042, 0.002, 0.015), scream), vec3f(0.078, 0.008, 0.031), is_dead);
    let tongue_col = vec3f(0.54, 0.098, 0.165);
    var accum = vec4f(0.0);

    // Hypoxic gasp O-shape
    if (!is_dead && gasp > 0.22) {
        let g_pulse = 0.72 + open_in * 0.48;
        let rx = r * (0.44 + gasp * 0.18) * g_pulse;
        let ry = r * (0.58 + gasp * 0.36) * g_pulse;
        let d_g = sd_ellipse_approx(lp, vec2f(rx, ry));
        if (d_g > r * 1.35) { discard; }
        let cav_a = smoothstep(aa, -aa, d_g);
        if (cav_a > 0.005) {
            var ccol = cavity_col;
            let td = length((lp - vec2f(0.0, ry * 0.42)) / vec2f(max(rx * 0.72, 1.0), max(ry * 0.42, 1.0)));
            ccol = mix(ccol, tongue_col, smoothstep(1.0, 0.35, td) * 0.78);
            accum = blend_over(accum, vec4f(ccol, cav_a));
        }
        let rim_hw = max(1.3, r * 0.09);
        accum = blend_over(accum, vec4f(up_col, smoothstep(rim_hw + aa, rim_hw * 0.25, abs(d_g))));
        if (accum.a < 0.005) { discard; }
        return vec4f(accum.rgb, accum.a * face_alpha);
    }

    // Style 3: small round "o" pout (calm only; crying/screaming fall through so every lobe expresses distress)
    if (!is_dead && style == 3 && distress < 0.35 && gasp < 0.35) {
        let rx = r * (0.34 + open_in * 0.14);
        let ry = r * (0.30 + open_in * 0.24 + (1.0 - mood) * 0.05);
        let d_o = sd_ellipse_approx(lp, vec2f(rx, ry));
        if (d_o > r * 0.85) {
            discard;
        }
        let cav_a = smoothstep(aa, -aa, d_o);
        if (cav_a > 0.005) {
            var ccol = cavity_col;
            let td = length((lp - vec2f(0.0, ry * 0.34)) / vec2f(max(rx * 0.65, 1.0), max(ry * 0.45, 1.0)));
            ccol = mix(ccol, tongue_col, smoothstep(1.0, 0.4, td) * 0.72);
            accum = blend_over(accum, vec4f(ccol, cav_a));
        }
        let rim_hw = max(1.2, r * 0.085);
        accum = blend_over(accum, vec4f(up_col, smoothstep(rim_hw + aa, rim_hw * 0.25, abs(d_o))));
        let sheen_m = smoothstep(0.0, ry * 0.7, lp.y) * smoothstep(rx * 0.85, rx * 0.2, abs(lp.x));
        accum = blend_over(accum, vec4f(low_col, smoothstep(max(0.8, r * 0.055) + aa, 0.15, abs(d_o - 1.1)) * sheen_m * low_op));
        if (accum.a < 0.005) { discard; }
        return vec4f(accum.rgb, accum.a * face_alpha);
    }

    // Style 5: shy off-center smirk (re-centers when crying/screaming)
    let mp = select(lp, lp - vec2f(r * 0.22 * (1.0 - cry), r * 0.04 * (1.0 - cry)), !is_dead && style == 5);
    var w = r * mix(0.95, 1.42, (mood + 1.0) * 0.5);
    if (!is_dead) {
        if (style == 1) {
            w = w * 1.08;
        } else if (style == 2) {
            w = w * 0.96;
        } else if (style == 4) {
            w = w * 1.14;
        } else if (style == 5) {
            w = w * mix(0.70, 1.05, cry);
        }
        w = w * (1.0 + wince * 0.18 + cry * 0.10 + scream * 0.06);
    }

    let curve = select(mood * r * 0.52, -r * 0.46, is_dead);
    var open_base = select(
        mix(r * 0.54, r * 0.12, smoothstep(-0.8, 0.4, mood)) + sin(u.time_sec * 2.8) * 0.8,
        r * 0.34,
        is_dead
    );
    if (!is_dead) {
        if (style == 0 || style == 5) {
            open_base = open_base * 0.62;
        } else if (style == 1) {
            open_base = max(open_base, r * 0.26);
        } else if (style == 2) {
            open_base = min(open_base * 0.38, r * 0.16);
        } else if (style == 4) {
            open_base = max(open_base, r * 0.42);
        }
        open_base = mix(open_base, r * 0.28, wince);
    }
    var open_h = max(open_base, open_in * r * 0.55);
    if (!is_dead) {
        open_h = mix(open_h, max(open_h, r * (0.64 + open_in * 0.36)), cry);
        open_h = mix(open_h, r * (1.12 + open_in * 0.34), scream);
    }

    if (abs(mp.x) > w + 10.0 || abs(mp.y) > r * 2.45) {
        discard;
    }

    let nx = clamp(mp.x / max(w, 1.0), -1.0, 1.0);
    let arch = 1.0 - nx * nx;
    var y_top = mix(-curve * 0.25, curve * 0.5 - open_h * 0.225, arch);
    var y_bot = mix(-curve * 0.25, curve * 0.5 + open_h * 0.575, arch);

    if (!is_dead) {
        let calm_w = 1.0 - cry;
        if (style == 0) {
            // Asymmetric smirk: lifted right corner
            let lift = (-nx * r * 0.16 - max(nx, 0.0) * r * 0.10) * calm_w;
            y_top = y_top + lift;
            y_bot = y_bot + lift;
        } else if (style == 1) {
            // Crooked grin: pronounced diagonal slant
            let slant = -nx * r * 0.22 * calm_w;
            y_top = y_top + slant;
            y_bot = y_bot + slant;
        } else if (style == 2) {
            // Wavy squiggle line
            let wave = sin(nx * PI * 2.5 + u.time_sec * 1.1) * r * 0.16 * (1.0 - nx * nx * 0.3);
            let center_y = curve * 0.22 * arch + wave;
            y_top = mix(y_top, center_y - open_h * 0.35, calm_w);
            y_bot = mix(y_bot, center_y + open_h * 0.35, calm_w);
        } else if (style == 4) {
            // Wide toothy grin: flatter top edge for tooth row
            y_top = mix(y_top, mix(-curve * 0.12, curve * 0.18 - open_h * 0.36, arch), calm_w);
            y_bot = mix(y_bot, mix(-curve * 0.12, curve * 0.36 + open_h * 0.62, arch), calm_w);
        } else if (style == 5) {
            // Shy smirk: delicate curved-up outer tip
            let coy = -max(nx, 0.0) * max(nx, 0.0) * r * 0.22 * calm_w;
            y_top = y_top + coy;
            y_bot = y_bot + coy;
        }

        // Wince / clenched grimace tension
        if (wince > 0.01) {
            let tension = sin(nx * PI * 3.0) * r * 0.08 * wince;
            y_top = y_top + tension;
            y_bot = y_bot + tension * 0.7;
        }

        // Crying / sobbing: deep drooping corners + trembling lower lip
        if (cry > 0.01) {
            let cry_top = mix(r * 0.36, -r * 0.32 - open_h * 0.18, arch);
            let lip_tremble = sin(u.time_sec * 22.0 + nx * 6.0 + f32(lobe_idx)) * r * 0.07 * cry;
            let cry_bot = mix(r * 0.44, -r * 0.12 + open_h * 0.72, arch) + lip_tremble;
            y_top = mix(y_top, cry_top, cry);
            y_bot = mix(y_bot, cry_bot, cry);
        }

        // Full agony scream: tall gaping oval jaw cavern
        if (scream > 0.01) {
            let ov = sqrt(max(1.0 - nx * nx * 0.92, 0.0));
            let sc_top = -open_h * 0.46 * ov + r * 0.06;
            let sc_bot = open_h * 0.54 * ov + r * 0.06;
            y_top = mix(y_top, sc_top, scream);
            y_bot = mix(y_bot, sc_bot, scream);
        }
    }

    let y_lo = min(y_top, y_bot);
    let y_hi = max(y_top, y_bot);
    let inside_x = step(abs(mp.x), w);
    let d_cav = max(abs(mp.x) - w, max(y_lo - mp.y, mp.y - y_hi));

    let cav_a = smoothstep(aa, -aa, d_cav);
    if (cav_a > 0.005) {
        var ccol = cavity_col;
        // Deep throat darkening on full scream
        if (!is_dead && scream > 0.05) {
            let throat = length(mp / vec2f(max(w * 0.52, 1.0), max(open_h * 0.42, 1.0)));
            ccol = mix(vec3f(0.024, 0.0, 0.008), ccol, smoothstep(0.15, 0.95, throat));
        }
        if (!is_dead && open_h > r * 0.2) {
            let t_cy = mix(curve * 0.5 + open_h * 0.22, y_hi - open_h * 0.22, max(cry, scream));
            let t_w = w * mix(0.48, 0.58, scream);
            let td = length((mp - vec2f(0.0, t_cy)) / vec2f(max(t_w, 1.0), max(open_h * 0.28, 1.5)));
            ccol = mix(ccol, tongue_col, smoothstep(1.0, 0.52, td) * 0.80);
        }
        // Dangling uvula at top-center during scream
        if (!is_dead && scream > 0.25) {
            let uv_y = y_lo + r * 0.22 + sin(u.time_sec * 24.0 + f32(lobe_idx)) * r * 0.03;
            let d_uv = sd_ellipse_approx(mp - vec2f(0.0, uv_y), vec2f(r * 0.14, r * 0.22));
            let uv_a = smoothstep(aa, -aa, d_uv) * smoothstep(0.25, 0.65, scream);
            ccol = mix(ccol, vec3f(0.68, 0.14, 0.22), uv_a);
        }
        // Style 1: tiny ivory fang peeking down from lifted corner (calm only)
        if (!is_dead && style == 1 && cry < 0.2) {
            let fang_h = max(r * 0.26, open_h * 0.52);
            let fx = (mp.x - w * 0.36) / max(r * 0.15, 1.0);
            let fy = (mp.y - y_top) / max(fang_h, 1.0);
            if (fy >= -0.08 && fy <= 1.08) {
                let d_fang = (abs(fx) - (1.0 - fy)) * max(r * 0.15, 1.0);
                let fang_a = smoothstep(aa * 0.85, -aa * 0.85, d_fang) * smoothstep(1.05, 0.90, fy);
                let fang_col = mix(vec3f(0.90, 0.84, 0.72), vec3f(0.99, 0.97, 0.90), clamp(fy, 0.0, 1.0));
                ccol = mix(ccol, fang_col, fang_a);
            }
        }
        // Upper teeth row: style 4, wince clenched grimace, crying, or screaming
        let show_upper = select(0.0, max(select(0.0, 1.0, style == 4), max(wince, max(cry * 0.92, scream))), !is_dead);
        if (show_upper > 0.05 && abs(mp.x) < w * 0.88) {
            let tooth_h = max(r * 0.16, (y_hi - y_lo) * mix(0.46, 0.24, scream));
            let ty = (mp.y - y_lo) / max(tooth_h, 1.0);
            if (ty >= 0.0 && ty <= 1.1) {
                let cell_x = fract((nx + 1.0) * 3.0);
                let gap = smoothstep(0.06, 0.16, cell_x) * smoothstep(0.94, 0.84, cell_x);
                let bottom_round = smoothstep(1.05, 0.72, ty + pow(abs(cell_x - 0.5) * 2.0, 2.2) * 0.25);
                let tooth_a = gap * bottom_round * smoothstep(0.88, 0.76, abs(nx)) * show_upper;
                let tooth_col = mix(vec3f(0.86, 0.80, 0.70), vec3f(0.99, 0.97, 0.90), clamp(1.0 - ty * 0.35, 0.0, 1.0));
                ccol = mix(ccol, tooth_col, tooth_a);
            }
        }
        // Lower teeth row during wince or screaming
        let show_lower = select(0.0, max(wince * 0.85, scream), !is_dead);
        if (show_lower > 0.05 && abs(mp.x) < w * 0.84) {
            let tooth_h = max(r * 0.14, (y_hi - y_lo) * mix(0.40, 0.20, scream));
            let ty = (y_hi - mp.y) / max(tooth_h, 1.0);
            if (ty >= 0.0 && ty <= 1.1) {
                let cell_x = fract((nx + 1.0) * 3.0 + 0.15);
                let gap = smoothstep(0.07, 0.17, cell_x) * smoothstep(0.93, 0.83, cell_x);
                let top_round = smoothstep(1.05, 0.72, ty + pow(abs(cell_x - 0.5) * 2.0, 2.2) * 0.25);
                let tooth_a = gap * top_round * smoothstep(0.84, 0.72, abs(nx)) * show_lower;
                let tooth_col = mix(vec3f(0.84, 0.78, 0.68), vec3f(0.98, 0.95, 0.88), clamp(1.0 - ty * 0.35, 0.0, 1.0));
                ccol = mix(ccol, tooth_col, tooth_a);
            }
        }
        accum = blend_over(accum, vec4f(ccol, cav_a));
    }

    // Upper & strained scream lip lines
    let d_up = abs(mp.y - y_top);
    let up_hw = max(select(1.3, 1.45, !is_dead && (style == 2 || scream > 0.2)), r * (0.08 + scream * 0.03));
    let up_a = smoothstep(up_hw + aa, 0.3, d_up) * inside_x;
    accum = blend_over(accum, vec4f(up_col, up_a));

    if (!is_dead && scream > 0.15) {
        let d_bot_lip = abs(mp.y - y_bot);
        let bot_a = smoothstep(up_hw + aa, 0.3, d_bot_lip) * inside_x * scream * 0.82;
        accum = blend_over(accum, vec4f(up_col, bot_a));
    }

    // Tiny coy corner dimple for style 5 (calm only)
    if (!is_dead && style == 5 && cry < 0.2) {
        let d_dim = length(mp - vec2f(w + r * 0.10, y_top - r * 0.04));
        accum = blend_over(accum, vec4f(up_col, smoothstep(r * 0.10 + aa, r * 0.02, d_dim) * 0.72));
    }

    // Lower lip sheen (brighter wet glossy tear/saliva highlight when crying)
    let low_mask = smoothstep(w * 0.72, w * 0.52, abs(mp.x));
    let d_low = abs(mp.y - (y_bot + 1.0));
    let low_a = smoothstep(max(0.85, r * 0.05) + aa, 0.2, d_low) * low_mask * low_op;
    accum = blend_over(accum, vec4f(low_col, low_a));

    if (accum.a < 0.005) { discard; }
    return vec4f(accum.rgb, accum.a * face_alpha);
}

@fragment
fn fs_organ_eye(in: OrganOut) -> @location(0) vec4f {
    let o = in.o_idx * STRIDE_ORGAN;
    let kind = i32(round(organs[o + 3u]));
    if (kind != ORG_EYE) {
        discard;
    }
    let face_alpha = surface_feature_alpha();
    if (face_alpha < 0.005) {
        discard;
    }
    let lobe_idx = i32(round(organs[o + 4u]));
    let is_dead = lobe_is_dead(lobe_idx);
    let sh = lobe_shudder(lobe_idx, u.time_sec);
    let center = vec2f(organs[o], organs[o + 1u]) + sh;
    let base_r = max(organs[o + 2u], 7.0);
    let pupil_val = clamp(organs[o + 6u], 0.15, 1.0);
    let look_ang = organs[o + 7u];
    let raw_lid = clamp(organs[o + 8u], 0.0, 1.0);
    let eyelid = select(max(raw_lid, 0.18), max(raw_lid, 0.38), is_dead);
    let iris_hue = i32(round(clamp(organs[o + 11u], 0.0, 5.0)));
    let r = base_r;
    let aa = world_pixel_size() * 1.0;

    let lp = in.world_pos - center;
    let dist = length(lp);
    var accum = vec4f(0.0);

    // 1. Recessed fleshy socket shadow
    let sd = length(lp - vec2f(0.0, r * 0.06));
    let sock_a = smoothstep(r * 1.62, r * 0.72, sd) * select(0.82, 0.88, is_dead);
    let sock_col = select(
        mix(vec3f(0.086, 0.008, 0.020), vec3f(0.212, 0.027, 0.039), smoothstep(r * 0.72, r * 1.22, sd)),
        mix(vec3f(0.071, 0.047, 0.086), vec3f(0.165, 0.125, 0.180), smoothstep(r * 0.72, r * 1.22, sd)),
        is_dead
    );
    accum = blend_over(accum, vec4f(sock_col, sock_a));

    // 2. Eyeball interior clipped to circle r
    if (dist < r + aa) {
        var ecol = vec3f(0.0);
        if (is_dead) {
            let sg = clamp(length(lp - vec2f(-r * 0.15, -r * 0.18)) / (r * 1.15), 0.0, 1.0);
            ecol = mix(vec3f(0.812, 0.831, 0.847), vec3f(0.596, 0.620, 0.647), smoothstep(0.0, 0.6, sg));
            ecol = mix(ecol, vec3f(0.345, 0.353, 0.384), smoothstep(0.6, 1.0, sg));
            // Crisp dark X-pupil
            let xr = r * 0.36;
            let xp = lp - vec2f(0.0, r * 0.06);
            let xd = min(
                sd_segment_t(xp, vec2f(-xr, -xr), vec2f(xr, xr)).x,
                sd_segment_t(xp, vec2f(xr, -xr), vec2f(-xr, xr)).x
            );
            let lw = max(1.3, r * 0.095);
            ecol = mix(ecol, vec3f(0.094, 0.067, 0.086), smoothstep(lw + aa, lw - aa * 0.5, xd));
        } else {
            // Bloodshot cream sclera
            let sg = clamp(length(lp - vec2f(-r * 0.2, -r * 0.24)) / (r * 1.18), 0.0, 1.0);
            ecol = mix(vec3f(1.0, 0.976, 0.933), vec3f(0.937, 0.839, 0.769), smoothstep(0.0, 0.58, sg));
            ecol = mix(ecol, vec3f(0.722, 0.408, 0.384), smoothstep(0.58, 1.0, sg));

            // 8 radiating crimson sclera veins
            let ang = atan2(lp.y, lp.x);
            let vein_v = abs(sin((ang - 0.3 + sin(dist * 0.16) * 0.12) * 4.0));
            let vein_m = (1.0 - smoothstep(0.02, 0.075, vein_v)) * smoothstep(r * 0.46, r * 0.88, dist);
            ecol = mix(ecol, vec3f(0.769, 0.118, 0.149), vein_m * 0.46);

            // Cursor-tracking fibrous iris with per-eye hue variant (extra1: 0..5)
            let gaze = vec2f(cos(look_ang) * r * 0.26, sin(look_ang) * r * 0.22);
            let ip = lp - gaze;
            let id = length(ip);
            let iris_r = r * 0.47;
            if (id < iris_r + aa) {
                var i_inner = vec3f(0.969, 0.773, 0.361); // 0: warm amber
                var i_mid = vec3f(0.788, 0.463, 0.133);
                var i_outer = vec3f(0.400, 0.169, 0.063);
                var i_limb = vec3f(0.149, 0.043, 0.024);
                var i_fiber = vec3f(1.0, 0.894, 0.573);
                if (iris_hue == 1) {
                    // 1: olive hazel
                    i_inner = vec3f(0.761, 0.796, 0.388);
                    i_mid = vec3f(0.478, 0.518, 0.192);
                    i_outer = vec3f(0.247, 0.255, 0.086);
                    i_limb = vec3f(0.098, 0.094, 0.031);
                    i_fiber = vec3f(0.882, 0.914, 0.569);
                } else if (iris_hue == 2) {
                    // 2: fiery copper
                    i_inner = vec3f(0.988, 0.624, 0.322);
                    i_mid = vec3f(0.824, 0.318, 0.114);
                    i_outer = vec3f(0.427, 0.106, 0.043);
                    i_limb = vec3f(0.169, 0.031, 0.020);
                    i_fiber = vec3f(1.0, 0.816, 0.545);
                } else if (iris_hue == 3) {
                    // 3: honey-gold
                    i_inner = vec3f(1.0, 0.898, 0.459);
                    i_mid = vec3f(0.878, 0.647, 0.169);
                    i_outer = vec3f(0.494, 0.314, 0.067);
                    i_limb = vec3f(0.184, 0.098, 0.020);
                    i_fiber = vec3f(1.0, 0.957, 0.686);
                } else if (iris_hue == 4) {
                    // 4: moss green
                    i_inner = vec3f(0.624, 0.835, 0.443);
                    i_mid = vec3f(0.302, 0.569, 0.243);
                    i_outer = vec3f(0.125, 0.282, 0.114);
                    i_limb = vec3f(0.047, 0.106, 0.043);
                    i_fiber = vec3f(0.796, 0.941, 0.635);
                } else if (iris_hue == 5) {
                    // 5: pale icy yellow
                    i_inner = vec3f(0.988, 0.976, 0.722);
                    i_mid = vec3f(0.875, 0.855, 0.486);
                    i_outer = vec3f(0.525, 0.510, 0.251);
                    i_limb = vec3f(0.204, 0.184, 0.075);
                    i_fiber = vec3f(1.0, 0.996, 0.863);
                }

                let ig = clamp(id / iris_r, 0.0, 1.0);
                var icol = mix(i_inner, i_mid, smoothstep(0.06, 0.45, ig));
                icol = mix(icol, i_outer, smoothstep(0.45, 0.84, ig));
                icol = mix(icol, i_limb, smoothstep(0.84, 1.0, ig));

                let iang = atan2(ip.y, ip.x);
                let fiber = pow(max(0.0, abs(sin(iang * 7.0))), 6.0) * smoothstep(0.28, 0.42, ig) * (1.0 - smoothstep(0.82, 0.94, ig));
                icol = mix(icol, i_fiber, fiber * 0.38);

                let pupil_r = iris_r * (0.30 + pupil_val * 0.36);
                icol = mix(icol, vec3f(0.047, 0.012, 0.020), smoothstep(pupil_r + aa * 0.6, pupil_r - aa * 0.6, id));

                // Primary & secondary wet catchlights
                let c1 = length(rot2(ip - vec2f(-iris_r * 0.34, -iris_r * 0.36), 0.45) / vec2f(r * 0.15, r * 0.10));
                icol = mix(icol, vec3f(1.0), smoothstep(1.0, 0.3, c1) * 0.92);
                let c2 = length(ip - vec2f(iris_r * 0.32, iris_r * 0.34));
                icol = mix(icol, vec3f(1.0, 0.98, 0.94), smoothstep(r * 0.065, r * 0.02, c2) * 0.72);

                ecol = mix(ecol, icol, smoothstep(iris_r + aa, iris_r - aa, id));
            }
        }

        // Heavy upper & lower eyelids (with subtle trembling pain squint when crying)
        let n_lobes_e = u32(max(u.lobe_count, 0.0));
        let lobe_panic_e = select(0.0, lobes[u32(max(lobe_idx, 0)) * STRIDE_LOBE + 10u], lobe_idx >= 0 && u32(lobe_idx) < n_lobes_e);
        let tear_lvl = select(smoothstep(0.42, 0.72, lobe_panic_e), 0.0, is_dead);
        let squint = tear_lvl * 0.16 + sin(u.time_sec * 24.0 + f32(lobe_idx)) * tear_lvl * 0.03;

        let lid_base = -r + r * (0.14 + min(eyelid + squint, 0.92) * 1.12);
        let nx = clamp(lp.x / r, -1.0, 1.0);
        let upper_y = lid_base + r * 0.08 * (2.0 * nx * nx - 1.0);
        let lower_base = r - r * (0.08 + min(eyelid + squint * 0.7, 0.92) * 0.58);
        let lower_y = lower_base - r * 0.06 * (2.0 * nx * nx - 1.0);

        // Lid cast shadow
        let sh_m = smoothstep(upper_y + r * 0.34, upper_y, lp.y) * step(upper_y, lp.y);
        ecol = mix(ecol, vec3f(0.094, 0.016, 0.031), sh_m * 0.56);

        let up_lid_col = select(vec3f(0.545, 0.106, 0.125), vec3f(0.290, 0.239, 0.286), is_dead);
        ecol = mix(ecol, up_lid_col, smoothstep(upper_y + aa, upper_y - aa, lp.y));
        let lo_lid_col = select(vec3f(0.443, 0.078, 0.094), vec3f(0.231, 0.188, 0.227), is_dead);
        ecol = mix(ecol, lo_lid_col, smoothstep(lower_y - aa, lower_y + aa, lp.y));

        // Watery tear meniscus along lower eyelid rim
        if (tear_lvl > 0.02) {
            let t_rim = smoothstep(r * 0.18, 0.0, abs(lp.y - (lower_y - r * 0.06))) * smoothstep(r * 0.88, r * 0.25, abs(lp.x));
            let t_glint = 0.72 + 0.28 * sin(u.time_sec * 8.0 + lp.x * 0.35 + f32(lobe_idx));
            ecol = mix(ecol, vec3f(0.85, 0.95, 1.0), t_rim * tear_lvl * 0.65 * t_glint);
        }

        accum = blend_over(accum, vec4f(ecol, smoothstep(r + aa, r - aa, dist)));
    }

    // 3. Dark fleshy outer socket rim ring
    let rim_hw = max(0.95, r * 0.055);
    let rim_a = smoothstep(rim_hw + aa, rim_hw * 0.3, abs(dist - r));
    accum = blend_over(accum, vec4f(select(vec3f(0.20, 0.024, 0.035), vec3f(0.133, 0.102, 0.141), is_dead), rim_a));

    // 4. Rolling translucent teardrop beads when crying
    let n_lobes_t = u32(max(u.lobe_count, 0.0));
    let lobe_panic_t = select(0.0, lobes[u32(max(lobe_idx, 0)) * STRIDE_LOBE + 10u], lobe_idx >= 0 && u32(lobe_idx) < n_lobes_t);
    let tear_drop_lvl = select(smoothstep(0.42, 0.72, lobe_panic_t), 0.0, is_dead);
    if (tear_drop_lvl > 0.02 && lp.y > r * 0.18) {
        for (var k = 0; k < 2; k = k + 1) {
            let kf = f32(k);
            let td = fract(u.time_sec * 0.52 + f32(lobe_idx) * 0.37 + base_r * 0.11 + kf * 0.5);
            let side = select(-0.34, 0.30, k == 1);
            let drop_pos = vec2f(r * side + sin(td * PI * 2.0 + kf) * r * 0.05, r * (0.58 + td * 1.48));
            let drop_r = r * mix(0.13, 0.19, 1.0 - kf * 0.25);
            let rel_d = vec2f((lp.x - drop_pos.x) * 1.15, (lp.y - drop_pos.y) * 0.78);
            let d_t = length(rel_d) - drop_r;
            let fade = smoothstep(0.0, 0.14, td) * smoothstep(1.0, 0.72, td);
            if (d_t < aa && fade > 0.01) {
                let da = smoothstep(aa, -aa, d_t) * fade * tear_drop_lvl * 0.85;
                let sp = length(rel_d - vec2f(-drop_r * 0.28, -drop_r * 0.24));
                let tc = mix(vec3f(0.74, 0.90, 0.99), vec3f(1.0, 1.0, 1.0), smoothstep(drop_r * 0.52, 0.0, sp) * 0.85);
                accum = blend_over(accum, vec4f(tc, da));
            }
        }
    }

    if (accum.a < 0.005) { discard; }
    return vec4f(accum.rgb, accum.a * face_alpha);
}

// =============================================================================
// PASS 3b: Unified Gold Wireframe Square Glasses (vs_glasses + fs_glasses)
// =============================================================================

struct GlassesOut {
    @builtin(position) pos: vec4f,
    @location(0) local_pos: vec2f,
    @location(1) @interpolate(flat) geom0: vec4f, // (lens_w, lens_h, bridge_gap, r_avg)
    @location(2) @interpolate(flat) geom1: vec2f, // (is_dead, is_single)
}

@vertex
fn vs_glasses(
    @builtin(vertex_index) vid: u32,
    @builtin(instance_index) iid: u32,
) -> GlassesOut {
    var out: GlassesOut;
    out.local_pos = vec2f(0.0);
    out.geom0 = vec4f(0.0);
    out.geom1 = vec2f(0.0);

    let n_org = u32(max(u.organ_count, 0.0));
    let o = iid * STRIDE_ORGAN;
    let kind = i32(round(organs[o + 3u]));
    let code = i32(round(organs[o + 10u]));
    if (kind != ORG_EYE || (code != 1 && code != 2)) {
        out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
        return out;
    }

    let lobe_idx = i32(round(organs[o + 4u]));
    let is_dead = select(0.0, 1.0, lobe_is_dead(lobe_idx));
    let sh = lobe_shudder(lobe_idx, u.time_sec);
    let my_pos = vec2f(organs[o], organs[o + 1u]) + sh;
    let my_r = max(organs[o + 2u], 7.0);

    // Find paired mate on same lobe (code 2 pairs with code 1; code 1 emits fallback only if unpaired)
    var mate_idx: i32 = -1;
    let want_code = select(1, 2, code == 1);
    for (var j = 0u; j < n_org; j = j + 1u) {
        let jo = j * STRIDE_ORGAN;
        if (i32(round(organs[jo + 3u])) == ORG_EYE
            && i32(round(organs[jo + 4u])) == lobe_idx
            && i32(round(organs[jo + 10u])) == want_code) {
            mate_idx = i32(j);
            break;
        }
    }

    // Paired glasses are emitted exclusively by code == 2 instance
    if (code == 1 && mate_idx >= 0) {
        out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
        return out;
    }

    if (mate_idx < 0) {
        // Single-lens fallback
        let fw = my_r * 1.28;
        let fh = my_r * 1.06;
        let pad = 12.0;
        let lp = quad_corner(vid) * vec2f(fw + pad, fh + pad);
        out.local_pos = lp;
        out.geom0 = vec4f(fw * 2.0, fh * 2.0, 0.0, my_r);
        out.geom1 = vec2f(is_dead, 1.0);
        out.pos = world_to_ndc(my_pos + lp);
        return out;
    }

    let mo = u32(mate_idx) * STRIDE_ORGAN;
    var lp0 = vec2f(organs[mo], organs[mo + 1u]) + sh;
    var lp1 = my_pos;
    var lr = max(organs[mo + 2u], 7.0);
    var rr = my_r;
    if (lp0.x > lp1.x) {
        let tmp = lp0; lp0 = lp1; lp1 = tmp;
        let tr = lr; lr = rr; rr = tr;
    }

    let r_avg = (lr + rr) * 0.5;
    let delta = lp1 - lp0;
    let sep = max(length(delta), r_avg * 2.2);
    let mid = (lp0 + lp1) * 0.5;
    let ang = clamp(atan2(delta.y, delta.x), -0.22, 0.22) + is_dead * 0.06;

    let max_lw = max(r_avg * 1.65, sep - 6.0);
    let lens_w = clamp(sep * 0.78, min(r_avg * 1.9, max_lw), min(r_avg * 2.55, max_lw));
    let bridge = max(6.0, sep - lens_w);
    let lens_h = clamp(r_avg * 2.04, 22.0, lens_w * 0.86);

    let ext = vec2f(bridge * 0.5 + lens_w + 14.0, lens_h * 0.5 + 16.0);
    let local = quad_corner(vid) * ext;
    out.local_pos = local;
    out.geom0 = vec4f(lens_w, lens_h, bridge, r_avg);
    out.geom1 = vec2f(is_dead, 0.0);
    out.pos = world_to_ndc(mid + rot2(local, ang));
    return out;
}

@fragment
fn fs_glasses(in: GlassesOut) -> @location(0) vec4f {
    let face_alpha = surface_feature_alpha();
    if (face_alpha < 0.005) {
        discard;
    }
    let lens_w = in.geom0.x;
    let lens_h = in.geom0.y;
    let bridge = in.geom0.z;
    let r_avg = in.geom0.w;
    let is_dead = in.geom1.x > 0.5;
    let is_single = in.geom1.y > 0.5;
    let cr = min(lens_w, lens_h) * 0.18;
    let aa = world_pixel_size() * 1.0;

    let p = in.local_pos;
    var d_frame = 1e5;
    var d_lens = 1e5;

    if (is_single) {
        d_lens = sd_rounded_box(p, vec2f(0.0), lens_w * 0.5, lens_h * 0.5, cr);
        d_frame = abs(d_lens);
    } else {
        let lcx = -(bridge * 0.5 + lens_w * 0.5);
        let rcx = bridge * 0.5 + lens_w * 0.5;
        let dl = sd_rounded_box(p, vec2f(lcx, 0.0), lens_w * 0.5, lens_h * 0.5, cr);
        let dr = sd_rounded_box(p, vec2f(rcx, 0.0), lens_w * 0.5, lens_h * 0.5, cr);
        d_lens = min(dl, dr);
        let d_br = sd_quad_bezier_t(
            p,
            vec2f(lcx + lens_w * 0.5, -lens_h * 0.14),
            vec2f(0.0, -lens_h * 0.28),
            vec2f(rcx - lens_w * 0.5, -lens_h * 0.14)
        ).x;
        d_frame = min(abs(d_lens), d_br);
    }

    var accum = vec4f(0.0);

    // Subtle glass drop shadow
    let ps = p - vec2f(1.5, 3.2);
    var ds = 1e5;
    if (is_single) {
        ds = abs(sd_rounded_box(ps, vec2f(0.0), lens_w * 0.5, lens_h * 0.5, cr));
    } else {
        let lcx = -(bridge * 0.5 + lens_w * 0.5);
        let rcx = bridge * 0.5 + lens_w * 0.5;
        let dsl = abs(sd_rounded_box(ps, vec2f(lcx, 0.0), lens_w * 0.5, lens_h * 0.5, cr));
        let dsr = abs(sd_rounded_box(ps, vec2f(rcx, 0.0), lens_w * 0.5, lens_h * 0.5, cr));
        let dsbr = sd_quad_bezier_t(
            ps,
            vec2f(lcx + lens_w * 0.5, -lens_h * 0.14),
            vec2f(0.0, -lens_h * 0.28),
            vec2f(rcx - lens_w * 0.5, -lens_h * 0.14)
        ).x;
        ds = min(min(dsl, dsr), dsbr);
    }
    let sh_hw = max(1.6, r_avg * 0.08);
    accum = blend_over(accum, vec4f(0.094, 0.012, 0.020, smoothstep(sh_hw + 1.0, sh_hw * 0.3, ds) * 0.48));

    // Faint blue glass tint + crisp diagonal lens glare
    if (d_lens < aa) {
        let glass_col = select(vec3f(0.80, 0.925, 1.0), vec3f(0.706, 0.745, 0.784), is_dead);
        var ga = select(0.09, 0.075, is_dead);
        let glare = smoothstep(3.5, 0.0, abs((p.x + p.y * 0.9) - lens_w * 0.28)) * 0.10;
        ga = ga + select(glare, 0.0, is_dead);
        accum = blend_over(accum, vec4f(glass_col, smoothstep(aa, -aa, d_lens) * ga));
    }

    // Bronze outer bevel + gold shimmer wire
    let shimmer = select(0.88 + 0.12 * sin(u.time_sec * 2.1), 0.56, is_dead);
    let outer_hw = max(2.0, r_avg * 0.09);
    let inner_hw = max(1.2, r_avg * 0.055);
    accum = blend_over(accum, vec4f(0.435, 0.282, 0.055, smoothstep(outer_hw + aa, outer_hw - aa * 0.5, d_frame)));
    let gold_col = select(vec3f(0.961, 0.784, 0.322), vec3f(0.635, 0.541, 0.361), is_dead);
    accum = blend_over(accum, vec4f(gold_col, smoothstep(inner_hw + aa, inner_hw - aa * 0.5, d_frame) * shimmer));

    if (accum.a < 0.005) { discard; }
    return vec4f(accum.rgb, accum.a * face_alpha);
}

// =============================================================================
// PASS 4: Instanced Cells (vs_cell + fs_cell)
// =============================================================================

struct CellOut {
    @builtin(position) pos: vec4f,
    @location(0) local_pos: vec2f,
    @location(1) @interpolate(flat) c_idx: u32,
}

@vertex
fn vs_cell(
    @builtin(vertex_index) vid: u32,
    @builtin(instance_index) iid: u32,
) -> CellOut {
    var out: CellOut;
    out.c_idx = iid;
    let o = iid * STRIDE_CELL;
    let cx = cells[o];
    let cy = cells[o + 1u];
    let r = max(cells[o + 2u], 1.2);
    let kind = i32(round(cells[o + 4u]));

    var pad = r * 1.5;
    if (kind == CELL_ERY) {
        pad = r * 1.3;
    } else if (kind == CELL_THR) {
        pad = r * 2.3;
    } else if (kind == CELL_LEU) {
        pad = r * 2.1;
    } else if (kind == CELL_BAC) {
        pad = r * 3.45;
    } else if (kind == CELL_DROP) {
        pad = r * 2.0;
    } else if (kind == CELL_GAS) {
        pad = r * 1.45;
    }

    let lp = quad_corner(vid) * pad;
    out.local_pos = lp;
    out.pos = world_to_ndc(vec2f(cx, cy) + lp);
    return out;
}

@fragment
fn fs_cell(in: CellOut) -> @location(0) vec4f {
    let o = in.c_idx * STRIDE_CELL;
    let r = max(cells[o + 2u], 1.2);
    let angle = cells[o + 3u];
    let kind = i32(round(cells[o + 4u]));
    let o2 = clamp(cells[o + 5u], 0.0, 1.0);
    let flags = cells[o + 6u];
    let phase = cells[o + 7u];
    let time = u.time_sec;
    let aa = world_pixel_size() * 0.9;

    // 7: Erythrocyte — analytical biconcave disc with inner dimple & rim specular
    if (kind == CELL_ERY) {
        let er = r * 0.9;
        let tilt = 0.62 + 0.14 * sin(phase * 1.4 + time * 1.8);
        let rp = rot2(in.local_pos, -angle);
        let ep = vec2f(rp.x, rp.y / max(tilt, 0.2));
        let d = length(ep);
        if (d > er + aa * 2.0) { discard; }

        let base = mix(vec3f(116.0, 30.0, 94.0), vec3f(255.0, 46.0, 64.0), o2) / 255.0;
        let dimple = smoothstep(er * 0.56, er * 0.18, d);
        var col = mix(base, base * vec3f(0.34, 0.22, 0.34), dimple * 0.8);
        let ang = atan2(ep.y, ep.x);
        let spec_arc = smoothstep(-PI * 0.9, -PI * 0.4, ang) * smoothstep(PI * 0.22, -PI * 0.1, ang);
        let rim = smoothstep(er * 0.22, 0.0, abs(d - er * 0.82)) * spec_arc;
        col = mix(col, min(vec3f(1.0), base + vec3f(0.28, 0.30, 0.27)), rim * 0.78);
        return vec4f(col, smoothstep(er + aa, er - aa, d));
    }

    // 8: Thrombocyte — spiky 7-point golden star SDF
    if (kind == CELL_THR) {
        let clotting = flags > 0.5;
        let pulse = select(1.0, 1.12 + 0.14 * sin(time * 12.0 + phase), clotting);
        let pr = r * 0.84 * pulse;
        let rp = rot2(in.local_pos, -(angle + time * select(0.6, 2.4, clotting)));
        let d = length(rp);
        let ang = atan2(rp.y, rp.x);

        let hr = pr * select(1.55, 2.1, clotting);
        var accum = vec4f(0.0);
        accum = blend_over(accum, vec4f(1.0, 0.85, 0.35, smoothstep(hr, 0.0, d) * select(0.28, 0.68, clotting)));

        let star_r = pr * mix(0.48, 1.24, pow(max(0.0, cos(ang * 7.0) * 0.5 + 0.5), 1.6));
        let star_a = smoothstep(star_r + aa, star_r - aa, d);
        let scol = select(vec3f(0.961, 0.776, 0.298), vec3f(1.0, 0.910, 0.486), clotting);
        accum = blend_over(accum, vec4f(scol, star_a));
        accum = blend_over(accum, vec4f(1.0, 0.973, 0.863, smoothstep(pr * 0.28 + aa, pr * 0.12, d)));
        if (accum.a < 0.005) { discard; }
        return accum;
    }

    // 9: Leukocyte — large soft glowing ivory-white amoeboid membrane + bi-lobed nucleus
    if (kind == CELL_LEU) {
        let attacking = flags > 0.5;
        let lr = r * 0.9;
        let d = length(in.local_pos);
        let ang = atan2(in.local_pos.y, in.local_pos.x);
        var accum = vec4f(0.0);

        let hr = lr * select(1.4, 1.85, attacking);
        accum = blend_over(accum, vec4f(0.88, 0.95, 1.0, smoothstep(hr, lr * 0.2, d) * select(0.20, 0.52, attacking)));

        let bump = 1.0 + 0.14 * sin(ang * 7.0 + time * 3.5 + phase) + 0.08 * cos(ang * 3.0 - time * 2.2);
        let m_r = lr * bump;
        if (d < m_r + aa * 1.5) {
            let m_a = smoothstep(m_r + aa, m_r - aa, d);
            var lcol = select(vec3f(0.894, 0.933, 0.988), vec3f(0.973, 0.988, 1.0), attacking);
            let lop = select(0.62, 0.78, attacking);
            // Bi-lobed blue-violet nucleus
            let n1 = smoothstep(lr * 0.34, lr * 0.16, length(in.local_pos - vec2f(-lr * 0.22, -lr * 0.10)));
            let n2 = smoothstep(lr * 0.30, lr * 0.14, length(in.local_pos - vec2f(lr * 0.20, lr * 0.14)));
            lcol = mix(lcol, vec3f(0.502, 0.494, 0.808), max(n1, n2) * 0.52);
            accum = blend_over(accum, vec4f(lcol, m_a * lop));
            // Outer membrane rim
            let rim = smoothstep(1.0 + aa, 0.2, abs(d - m_r)) * select(0.45, 0.85, attacking);
            accum = blend_over(accum, vec4f(select(vec3f(0.729, 0.831, 0.973), vec3f(0.753, 0.925, 1.0), attacking), rim));
        }
        if (accum.a < 0.005) { discard; }
        return accum;
    }

    // 10: Bacteria — wriggling luminous toxic lime-green capsule + waving flagellum tail
    if (kind == CELL_BAC) {
        let ang = angle + sin(time * 8.0 + phase) * 0.18;
        let rp = rot2(in.local_pos, -ang);
        let len = r * 1.45;
        let rad = max(r * 0.58, 2.2);
        var accum = vec4f(0.0);

        // Soft toxic lime-green glow
        accum = blend_over(accum, vec4f(0.533, 1.0, 0.227, smoothstep(len * 1.65, 0.0, length(rp)) * 0.55));

        // 3 waving flagellum tails trailing behind capsule
        if (rp.x < -len * 0.45) {
            let tail_t = clamp((-rp.x - len * 0.55) / (len * 1.45), 0.0, 1.0);
            for (var f = -1; f <= 1; f = f + 1) {
                let ff = f32(f);
                let wave_y = ff * rad * 0.35 + sin(time * 14.0 + phase + ff * 1.6 - tail_t * 5.2) * rad * (0.4 + tail_t * 0.9);
                let fa = smoothstep(0.85 + aa, 0.2, abs(rp.y - wave_y)) * (1.0 - tail_t * 0.65) * 0.82;
                accum = blend_over(accum, vec4f(0.604, 1.0, 0.337, fa));
            }
        }

        // Capsule rod body
        let d_cap = sd_rounded_box(rp, vec2f(0.0), len * 0.72, rad, rad);
        if (d_cap < aa * 1.5) {
            let g = clamp((rp.y + rad) / max(rad * 2.0, 1.0), 0.0, 1.0);
            var bcol = mix(vec3f(0.863, 1.0, 0.612), vec3f(0.427, 0.949, 0.161), smoothstep(0.0, 0.5, g));
            bcol = mix(bcol, vec3f(0.149, 0.490, 0.047), smoothstep(0.5, 1.0, g));
            let v1 = smoothstep(rad * 0.38, rad * 0.15, length(rp - vec2f(-len * 0.25, 0.0)));
            let v2 = smoothstep(rad * 0.36, rad * 0.15, length(rp - vec2f(len * 0.22, 0.0)));
            bcol = mix(bcol, vec3f(0.078, 0.290, 0.031), max(v1, v2) * 0.5);
            accum = blend_over(accum, vec4f(bcol, smoothstep(aa, -aa, d_cap)));
        }
        if (accum.a < 0.005) { discard; }
        return accum;
    }

    // 12: Blood Droplet — glossy crimson teardrop
    if (kind == CELL_DROP) {
        let rp = rot2(in.local_pos, -(angle + PI * 0.5));
        let d_tip = sd_capsule(rp, vec2f(0.0, -r * 1.15), vec2f(0.0, r * 0.12), r * 0.28);
        let d_b = length(rp - vec2f(0.0, r * 0.12)) - r * 0.88;
        let d = smin(d_tip, d_b, r * 0.65);
        if (d > aa * 2.0) { discard; }
        let g = clamp(length(rp - vec2f(-r * 0.2, -r * 0.2)) / (r * 1.3), 0.0, 1.0);
        var dcol = mix(vec3f(1.0, 0.557, 0.573), vec3f(0.878, 0.086, 0.169), smoothstep(0.0, 0.42, g));
        dcol = mix(dcol, vec3f(0.408, 0.020, 0.063), smoothstep(0.42, 1.0, g));
        let sp = smoothstep(max(0.8, r * 0.26), 0.0, length(rp - vec2f(-r * 0.28, r * 0.12)));
        dcol = mix(dcol, vec3f(1.0, 0.886, 0.863), sp * 0.82);
        return vec4f(dcol, smoothstep(aa, -aa, d));
    }

    // 13: Gas Puff — soft translucent cyan (O2) or dusky plum (CO2) ring
    if (kind == CELL_GAS) {
        let is_o2 = o2 > 0.5;
        let d = length(in.local_pos);
        if (d > r + aa * 2.0) { discard; }
        let fill_col = select(vec3f(0.384, 0.204, 0.361), vec3f(0.349, 0.890, 0.961), is_o2);
        let ring_col = select(vec3f(0.604, 0.376, 0.580), vec3f(0.451, 0.941, 1.0), is_o2);
        let fill_a = smoothstep(r + aa, r - aa, d) * select(0.22, 0.16, is_o2) * 0.62;
        let ring_hw = max(0.6, r * select(0.09, 0.11, is_o2));
        let ring_a = smoothstep(ring_hw + aa, ring_hw * 0.3, abs(d - r)) * 0.62;
        return blend_over(vec4f(fill_col, fill_a), vec4f(ring_col, ring_a));
    }

    discard;
    return vec4f(0.0);
}

// =============================================================================
// PASS 5: Links (vs_link + fs_link) — golden fibrin & leukocyte pseudopods
// =============================================================================

struct LinkOut {
    @builtin(position) pos: vec4f,
    @location(0) world_pos: vec2f,
    @location(1) @interpolate(flat) l_idx: u32,
}

@vertex
fn vs_link(
    @builtin(vertex_index) vid: u32,
    @builtin(instance_index) iid: u32,
) -> LinkOut {
    var out: LinkOut;
    out.l_idx = iid;
    let o = iid * STRIDE_LINK;
    let p0 = vec2f(links[o], links[o + 1u]);
    let p1 = vec2f(links[o + 2u], links[o + 3u]);
    let alpha = clamp(links[o + 5u], 0.0, 1.0);
    let d = p1 - p0;
    let len_sq = dot(d, d);
    if (len_sq > MAX_LINK_LEN_SQ || len_sq < 0.25 || alpha <= 0.02) {
        out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
        out.world_pos = p0;
        return out;
    }

    let len = sqrt(len_sq);
    let tdir = d / len;
    let ndir = vec2f(-tdir.y, tdir.x);
    let mid = (p0 + p1) * 0.5;
    let c = quad_corner(vid);
    let wp = mid + tdir * (c.x * (len * 0.5 + 6.0)) + ndir * (c.y * 7.5);
    out.world_pos = wp;
    out.pos = world_to_ndc(wp);
    return out;
}

@fragment
fn fs_link(in: LinkOut) -> @location(0) vec4f {
    let o = in.l_idx * STRIDE_LINK;
    let p0 = vec2f(links[o], links[o + 1u]);
    let p1 = vec2f(links[o + 2u], links[o + 3u]);
    let kind = i32(round(links[o + 4u]));
    let alpha = clamp(links[o + 5u], 0.0, 1.0);
    let diff = p1 - p0;
    let len_sq = dot(diff, diff);
    if (len_sq > MAX_LINK_LEN_SQ || len_sq < 0.25 || alpha <= 0.02) {
        discard;
    }

    let len = sqrt(len_sq);
    let nrm = vec2f(-diff.y / len, diff.x / len);
    let fi = f32(in.l_idx);
    let wobble_amp = select(2.6, 2.1, kind == LINK_FIBRIN);
    let wobble_spd = select(8.0, 6.0, kind == LINK_FIBRIN);
    let wobble_frq = select(2.3, 1.7, kind == LINK_FIBRIN);
    let cp = (p0 + p1) * 0.5 + nrm * (sin(u.time_sec * wobble_spd + fi * wobble_frq) * wobble_amp);
    let d = sd_quad_bezier_t(in.world_pos, p0, cp, p1).x;
    let aa = world_pixel_size() * 0.85;

    if (kind == LINK_FIBRIN) {
        let glow = smoothstep(2.6 + aa, 0.2, d) * alpha * 0.34;
        let core = smoothstep(0.95 + aa, 0.2, d) * alpha * 0.90;
        return blend_over(vec4f(1.0, 0.745, 0.188, glow), vec4f(1.0, 0.910, 0.510, core));
    }
    if (kind == LINK_PSEUDOPOD) {
        let glow = smoothstep(3.2 + aa, 0.3, d) * alpha * 0.28;
        let core = smoothstep(1.25 + aa, 0.25, d) * alpha * 0.78;
        return blend_over(vec4f(0.667, 0.878, 1.0, glow), vec4f(0.949, 0.980, 1.0, core));
    }

    discard;
    return vec4f(0.0);
}

// =============================================================================
// PASS 6: 3D Wet Glossy Skin Overlay & Auras (vs_quad + fs_skin_overlay)
// =============================================================================

@vertex
fn vs_body_bounds(@builtin(vertex_index) vid: u32) -> QuadOut {
    var out: QuadOut;
    let n_lobes = u32(max(u.lobe_count, 0.0));
    if (n_lobes == 0u) {
        out.world_pos = vec2f(0.0);
        out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
        return out;
    }
    var bmin = vec2f(1e9);
    var bmax = vec2f(-1e9);
    for (var i = 0u; i < n_lobes; i = i + 1u) {
        let o = i * STRIDE_LOBE;
        let c = vec2f(lobes[o], lobes[o + 1u]);
        let h = vec2f(lobes[o + 2u], lobes[o + 3u]);
        bmin = min(bmin, c - h);
        bmax = max(bmax, c + h);
    }
    let pad = 125.0;
    let bc = (bmin + bmax) * 0.5;
    let bh = (bmax - bmin) * 0.5 + vec2f(pad, pad);
    let wp = bc + quad_corner(vid) * bh;
    out.world_pos = wp;
    out.pos = world_to_ndc(wp);
    return out;
}

@fragment
fn fs_skin_overlay(in: QuadOut) -> @location(0) vec4f {
    let n_lobes = u32(max(u.lobe_count, 0.0));
    if (n_lobes == 0u) {
        discard;
    }

    let p = in.world_pos;
    let time = u.time_sec;
    let sample = eval_body_full(p);
    let d = sample.dist;
    let aa = world_pixel_size() * 1.1;

    // 1-sample hardware derivative normals (must stay in uniform control flow before branch/discard)
    let ddx_d = dpdx(d);
    let ddy_d = dpdy(d);
    let ddx_x = dpdx(p.x);
    let ddy_y = dpdy(p.y);
    let n2 = safe_normalize(vec2f(
        select(-ddx_d, ddx_d, ddx_x >= 0.0),
        select(-ddy_d, ddy_d, ddy_y >= 0.0),
    ));

    var accum = vec4f(0.0);

    // 1. Outside body: fever shimmer rings, elastic graft spawn blooms & wet Fresnel rim
    if (d >= 0.0) {
        if (d < 86.0) {
            for (var i = 0u; i < n_lobes; i = i + 1u) {
                let o = i * STRIDE_LOBE;
                let c = vec2f(lobes[o], lobes[o + 1u]);
                let lr = max(lobes[o + 2u], lobes[o + 3u]);
                let raw_tc = lobes[o + 13u];
                let tc = select(37.0, raw_tc, raw_tc > 1.0 && raw_tc < 60.0);
                let dc = lobes[o + 15u];
                let sa = lobes[o + 17u];

                if (sa < 0.999) {
                    let t = clamp(sa, 0.0, 1.0);
                    let fade = 1.0 - t;
                    let rr = lr * (0.55 + t * 0.85);
                    let ld = length(p - c);
                    let ring_a = smoothstep(2.6 * fade + 1.0, 0.0, abs(ld - rr)) * fade * 0.78;
                    let bloom_a = smoothstep(rr, rr * 0.2, ld) * fade * 0.28;
                    accum = blend_over(accum, vec4f(1.0, 0.60, 0.46, bloom_a));
                    accum = blend_over(accum, vec4f(1.0, 0.83, 0.66, ring_a));
                }

                if (dc < 0.5 && tc > 38.6) {
                    let inten = clamp((tc - 38.6) / 3.0, 0.2, 1.0);
                    for (var k = 0; k < 2; k = k + 1) {
                        let pt = fract(time * 0.7 + f32(k) * 0.5 + f32(i) * 0.31);
                        let f = sin(pt * PI) * inten;
                        let rp = vec2f(p.x - c.x, (p.y - (c.y - pt * 44.0)) / 0.72);
                        let rr = lr * (0.85 + pt * 0.32);
                        let ring_a = smoothstep(2.0 + f, 0.0, abs(length(rp) - rr)) * f * 0.48;
                        accum = blend_over(accum, vec4f(1.0, 0.604, 0.204, ring_a));
                    }
                }
            }
        }
        // Crisp outer wet Fresnel rim halo right along silhouette
        let rim_a = smoothstep(3.0, 0.0, d) * mix(0.28, 0.52, clamp(u.skin_opacity, 0.0, 1.0));
        accum = blend_over(accum, vec4f(0.92, 0.36, 0.31, rim_a));
        if (accum.a < 0.004) {
            discard;
        }
        return accum;
    }

    // 2. Inside body: 3D pillow dome normal derived directly from dpdx/dpdy(d)

    let depth = max(-d, 0.0);
    let dome_r = 92.0;
    let h_raw = sqrt(clamp(depth / dome_r, 0.0, 1.0));
    // Smooth dip along inter-lobe creases for authentic plump fused segments
    let h = max(0.02, h_raw - sample.crease * 0.14);
    let slope = clamp((1.0 - h_raw * 0.72) * 1.15, 0.08, 1.35);
    let n_base = safe_normalize3(vec3f(n2 * slope, max(h, 0.14)));
    let n_creased = safe_normalize3(n_base + vec3f(sample.crease_dir * (sample.crease * 0.38 * sin(dot(p, sample.crease_dir) * 0.12)), 0.0));
    let view = vec3f(0.0, 0.0, 1.0);
    let ndotv = clamp(dot(n_creased, view), 0.0, 1.0);
    let fresnel = pow(max(1.0 - ndotv, 0.0), 2.8);

    // Smooth physiological state across fused seams
    let ph = eval_lobe_weights(p);
    let alpha = clamp(u.skin_opacity, 0.0, 1.0);
    let gloss_a = mix(0.28, 0.92, alpha);

    // Base translucent crimson/oxygenated fleshy dermis
    var mid_c = mix(vec3f(0.439, 0.102, 0.204), vec3f(0.682, 0.149, 0.110), ph.o2);
    var hi_c = mix(vec3f(0.596, 0.188, 0.322), vec3f(0.855, 0.267, 0.180), ph.o2);
    if (ph.infl > 0.05) {
        let inf = clamp(ph.infl * 0.65, 0.0, 0.8);
        mid_c = mix(mid_c, vec3f(0.933, 0.345, 0.102), inf);
        hi_c = mix(hi_c, vec3f(1.0, 0.525, 0.204), inf);
    }
    if (ph.blood_vol < 0.72) {
        let pale = clamp((0.72 - ph.blood_vol) * 0.58, 0.0, 0.42);
        mid_c = mix(mid_c, vec3f(0.580, 0.424, 0.416), pale);
    }

    var col = mix(vec3f(0.176, 0.024, 0.027), vec3f(0.357, 0.059, 0.059), smoothstep(0.0, 0.28, h_raw));
    col = mix(col, mid_c, smoothstep(0.24, 0.66, h_raw));
    col = mix(col, hi_c, smoothstep(0.58, 0.98, h_raw) * 0.72);

    // Subsurface crimson & violet hairline capillaries (skip 4x fbm2 on flat interior dome)
    let rim_bias = smoothstep(0.92, 0.22, h_raw);
    if (rim_bias > 0.005 && alpha > 0.01) {
        let w1 = fbm2(p * 0.012 + vec2f(time * 0.02, -time * 0.01));
        let w2 = fbm2(p * 0.012 + vec2f(4.2, 9.7));
        let wp_cap = p * 0.024 + vec2f(w1, w2) * 1.4;
        let r_cap1 = 1.0 - smoothstep(0.0, 0.048, abs(fbm2(wp_cap) - 0.5));
        let r_cap2 = 1.0 - smoothstep(0.0, 0.042, abs(fbm2(wp_cap * 1.7 + vec2f(17.3, 5.1)) - 0.5));
        col = mix(col, vec3f(0.769, 0.141, 0.173), r_cap1 * rim_bias * 0.34);
        col = mix(col, vec3f(0.455, 0.110, 0.282), r_cap2 * rim_bias * 0.28);
    }

    // Subtle organic skin pores
    if (alpha > 0.01 && h_raw > 0.15) {
        let pore_grid = vnoise(p * 0.13 + vec2f(3.1, 7.4));
        let pore_m = smoothstep(0.82, 0.96, pore_grid) * smoothstep(0.15, 0.6, h_raw);
        col = mix(col, vec3f(0.188, 0.016, 0.039), pore_m * 0.16);
    }

    // Recessed inter-lobe crease fold shading + glistening crease edge
    col = mix(col, vec3f(0.098, 0.008, 0.020), sample.crease * (0.34 + alpha * 0.34));

    // Base translucent dermis layer
    accum = vec4f(col, alpha * 0.90);

    // 3. Physiological overlays (visible across all X-ray settings)
    if (ph.death_mix > 0.01) {
        let nec = mix(vec3f(0.290, 0.243, 0.298), vec3f(0.173, 0.133, 0.188), smoothstep(0.8, 0.2, h_raw));
        accum = blend_over(accum, vec4f(nec, ph.death_mix * 0.72));
        if (ph.crack_mask > 0.01) {
            accum = blend_over(accum, vec4f(0.055, 0.031, 0.063, ph.crack_mask * 0.65));
        }
    } else {
        if (ph.temp_c > 38.6) {
            let f = clamp((ph.temp_c - 38.6) / 3.2, 0.0, 1.0);
            accum = blend_over(accum, vec4f(1.0, 0.525, 0.141, f * 0.34));
        } else if (ph.infl > 0.12) {
            accum = blend_over(accum, vec4f(1.0, 0.463, 0.141, clamp(ph.infl * 0.32, 0.0, 0.38)));
        }
        if (ph.temp_c < 35.0) {
            let cold = clamp((35.0 - ph.temp_c) / 4.2, 0.0, 1.0);
            let ice_c = mix(vec3f(0.690, 0.808, 0.965), vec3f(0.463, 0.573, 0.824), smoothstep(0.85, 0.25, h_raw));
            accum = blend_over(accum, vec4f(ice_c, cold * 0.34));
        }
        if (ph.o2 < 0.45) {
            let hy = clamp((0.45 - ph.o2) / 0.45, 0.0, 1.0);
            accum = blend_over(accum, vec4f(0.322, 0.102, 0.455, hy * 0.40));
        }
        if (ph.blood_vol < 0.45) {
            let sh = clamp((0.45 - ph.blood_vol) / 0.45, 0.0, 1.0);
            accum = blend_over(accum, vec4f(0.855, 0.776, 0.769, sh * 0.34));
        }
    }

    // Soft inner bevel shadow
    let bevel_a = smoothstep(-16.0, -0.5, d) * (0.28 + alpha * 0.26);
    accum = blend_over(accum, vec4f(0.110, 0.012, 0.020, bevel_a));

    // 4. Blinn-Phong + Fresnel wet glossy specular catchlights (THE SHOWSTOPPER)
    let sheen_shift = sin(time * 0.9) * 0.03;
    let light1 = safe_normalize3(vec3f(-0.46 + sheen_shift, -0.58, 0.67));
    let half1 = safe_normalize3(light1 + view);
    let ndoth1 = clamp(dot(n_creased, half1), 0.0, 1.0);
    let spec_broad = pow(max(ndoth1, 0.0), 14.0) * 0.36;
    let spec_pin = pow(max(ndoth1, 0.0), 68.0) * 0.62;

    // Subtle cool rim bounce light from lower right
    let light2 = safe_normalize3(vec3f(0.55, 0.45, 0.70));
    let half2 = safe_normalize3(light2 + view);
    let spec_rim = pow(max(dot(n_creased, half2), 0.0), 22.0) * 0.14;

    let spec_col = mix(vec3f(1.0, 0.72, 0.62), vec3f(1.0, 0.95, 0.92), clamp(spec_pin * 1.6, 0.0, 1.0));
    let spec_a = clamp((spec_broad + spec_pin + spec_rim) * gloss_a * (1.0 - ph.death_mix * 0.68), 0.0, 0.85);
    accum = blend_over(accum, vec4f(spec_col, spec_a));

    // Wet Fresnel rim highlight
    let fres_col = select(vec3f(0.922, 0.361, 0.306), vec3f(1.0, 0.525, 0.439), ph.panic > 0.4);
    let fres_a = fresnel * gloss_a * select(0.46, 0.62, ph.panic > 0.4) * smoothstep(-32.0, -1.0, d);
    accum = blend_over(accum, vec4f(fres_col, fres_a));

    // Extra glistening wet specular shimmer ripples around freshly grafting lobes (spawn_anim < 0.92)
    var graft_shimmer = 0.0;
    for (var i = 0u; i < n_lobes; i = i + 1u) {
        let o = i * STRIDE_LOBE;
        let sa = lobes[o + 17u];
        if (sa < 0.92) {
            let t = clamp(sa / 0.92, 0.0, 1.0);
            let fade = (1.0 - t) * (1.0 - t * 0.4);
            let c = vec2f(lobes[o], lobes[o + 1u]);
            let lr = max(lobes[o + 2u], lobes[o + 3u]);
            let rel = p - c;
            let dist = length(rel);
            let ang = select(atan2(rel.y, rel.x), 0.0, dist < 1e-4);
            let env = smoothstep(lr * 1.65, lr * 0.25, dist) * fade;
            if (env > 0.005) {
                let ripple = sin(dist * 0.14 - time * 8.5 + ang * 2.0 - t * 10.0) * 0.5 + 0.5;
                let ridge = pow(ripple, 5.0);
                let wet_band = smoothstep(0.65, 0.98, ripple) * (0.45 + 0.55 * fresnel);
                let ring_edge = smoothstep(10.0, 0.0, abs(dist - lr * (0.68 + t * 0.62)));
                graft_shimmer = graft_shimmer + (ridge * 0.68 + wet_band * 0.35 + ring_edge * 0.42) * env;
            }
        }
    }
    if (graft_shimmer > 0.005) {
        let sh_a = clamp(graft_shimmer * mix(0.45, 0.92, alpha) * (1.0 - ph.death_mix * 0.7), 0.0, 0.88);
        let sh_col = mix(vec3f(1.0, 0.76, 0.66), vec3f(1.0, 0.97, 0.93), clamp(graft_shimmer, 0.0, 1.0));
        accum = blend_over(accum, vec4f(sh_col, sh_a));
    }

    // Subtle game specialization tinting & detached/anchor/beacon highlights
    var g_tint = vec3f(0.0);
    var g_rim = vec3f(0.0);
    var g_rim_a = 0.0;
    for (var i = 0u; i < n_lobes; i = i + 1u) {
        let o = i * STRIDE_LOBE;
        let c = vec2f(lobes[o], lobes[o + 1u]);
        let lr = max(lobes[o + 2u], lobes[o + 3u]);
        let ldist = length(p - c);
        if (ldist > lr * 1.18) { continue; }
        let w = smoothstep(lr * 1.15, lr * 0.35, ldist);
        let lt = i32(round(lobes[o + 18u]));
        let gf = u32(round(max(lobes[o + 19u], 0.0)));
        if (lt == LOBE_ALVEOLAR) {
            g_tint = mix(g_tint, vec3f(0.35, 0.85, 0.96), w * 0.22);
        } else if (lt == LOBE_MARROW) {
            g_tint = mix(g_tint, vec3f(0.98, 0.78, 0.36), w * 0.20);
        } else if (lt == LOBE_RESERVOIR) {
            g_tint = mix(g_tint, vec3f(0.95, 0.16, 0.32), w * 0.18);
        }
        if ((gf & GFLAG_DETACHED) != 0u) {
            let pulse = 0.5 + 0.5 * sin(time * 9.0);
            g_rim = mix(g_rim, vec3f(0.75, 0.28, 0.78), w);
            g_rim_a = max(g_rim_a, (0.35 + pulse * 0.45) * w);
        } else if ((gf & GFLAG_BEACON) != 0u) {
            let pulse = 0.5 + 0.5 * sin(time * 5.0);
            g_rim = mix(g_rim, vec3f(0.28, 0.96, 0.68), w);
            g_rim_a = max(g_rim_a, (0.28 + pulse * 0.30) * w);
        } else if ((gf & GFLAG_ANCHOR) != 0u) {
            g_rim = mix(g_rim, vec3f(0.98, 0.82, 0.42), w);
            g_rim_a = max(g_rim_a, 0.24 * w);
        }
    }
    if (length(g_tint) > 0.001) {
        accum = blend_over(accum, vec4f(g_tint, 0.18 * (1.0 - ph.death_mix * 0.75)));
    }
    if (g_rim_a > 0.005) {
        let edge_band = smoothstep(-28.0, -2.0, d);
        accum = blend_over(accum, vec4f(g_rim, g_rim_a * edge_band * 0.85));
    }

    // Soft AA edge right at SDF boundary
    let edge_fade = smoothstep(aa, -aa, d);
    return vec4f(accum.rgb, accum.a * edge_fade);
}

// =============================================================================
// Game Layer: Grid Slots, Anchor A, Beacon B & Field Artifacts
// =============================================================================

struct GridItemOut {
    @builtin(position) pos: vec4f,
    @location(0) local_p: vec2f,
    @location(1) @interpolate(flat) item_kind: i32,
    @location(2) @interpolate(flat) sub_kind: i32,
    @location(3) @interpolate(flat) state: f32,
    @location(4) @interpolate(flat) progress: f32,
}

@vertex
fn vs_grid_item(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> GridItemOut {
    var out: GridItemOut;
    let n = u32(max(u.grid_item_count, 0.0));
    if (iid >= n) {
        out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
        out.local_p = vec2f(0.0);
        out.item_kind = -1;
        out.sub_kind = 0;
        out.state = 0.0;
        out.progress = 0.0;
        return out;
    }
    let o = iid * STRIDE_GRID_ITEM;
    let cx = grid_items[o];
    let cy = grid_items[o + 1u];
    let kind = i32(round(grid_items[o + 4u]));
    let sub = i32(round(grid_items[o + 5u]));
    let st = grid_items[o + 6u];
    let prog = grid_items[o + 7u];
    let half_sz = select(104.0, 118.0, kind == ITEM_ANCHOR || kind == ITEM_BEACON);
    let corner = quad_corner(vid);
    let wp = vec2f(cx, cy) + corner * half_sz;
    out.pos = world_to_ndc(wp);
    out.local_p = corner * half_sz;
    out.item_kind = kind;
    out.sub_kind = sub;
    out.state = st;
    out.progress = prog;
    return out;
}

@fragment
fn fs_grid_item(in: GridItemOut) -> @location(0) vec4f {
    let p = in.local_p;
    let d = length(p);
    let t = u.time_sec;
    let aa = max(world_pixel_size() * 1.4, 1.0);

    if (in.item_kind == ITEM_SLOT) {
        if (in.state > 1.5) { discard; } // occupied
        let box_d = sd_rounded_box(p, vec2f(0.0), 84.0, 84.0, 22.0);
        let border = smoothstep(aa + 1.5, 0.0, abs(box_d));
        let ang = atan2(p.y, p.x);
        let dash = smoothstep(-0.1, 0.1, sin(ang * 16.0));
        if (in.state > 0.5) {
            // Graftable adjacent slot
            let pulse = 0.72 + 0.28 * sin(t * 2.8);
            let fill_a = smoothstep(aa, -aa, box_d) * 0.045;
            let a = clamp(fill_a + border * dash * 0.36 * pulse, 0.0, 0.65);
            if (a < 0.005) { discard; }
            return vec4f(0.95, 0.56, 0.44, a);
        } else {
            // Distant grid cell
            let a = border * dash * 0.11;
            if (a < 0.005) { discard; }
            return vec4f(0.75, 0.35, 0.32, a);
        }
    }

    if (in.item_kind == ITEM_ANCHOR) {
        let ring = smoothstep(3.2 + aa, 0.0, abs(d - 102.0));
        let glow = smoothstep(14.0, 0.0, abs(d - 102.0)) * 0.22;
        let ang = atan2(p.y, p.x);
        let segs = smoothstep(-0.2, 0.2, sin(ang * 4.0 + 0.78));
        let a = clamp(ring * segs * 0.72 + glow * 0.55, 0.0, 0.85);
        if (a < 0.005) { discard; }
        return vec4f(0.98, 0.78, 0.38, a);
    }

    if (in.item_kind == ITEM_BEACON) {
        let pulse = 0.65 + 0.35 * sin(t * 3.8);
        let outer = smoothstep(3.6 + aa, 0.0, abs(d - 98.0));
        let inner = smoothstep(2.4 + aa, 0.0, abs(d - 42.0)) * 0.65;
        let ang = atan2(-p.y, -p.x);
        let norm_a = (ang + PI) / TWO_PI; // 0..1 clockwise from top
        let arc_on = smoothstep(in.progress + 0.015, in.progress - 0.015, norm_a);
        let prog_ring = smoothstep(6.2 + aa, 0.0, abs(d - 98.0)) * arc_on * step(0.005, in.progress);
        let col = mix(vec3f(0.22, 0.88, 0.64), vec3f(0.55, 1.0, 0.82), in.state * 0.5 + prog_ring * 0.5);
        let glow = smoothstep(80.0, 12.0, d) * (0.06 + in.state * 0.14) * pulse;
        let a = clamp(outer * 0.52 * pulse + inner * 0.55 + prog_ring * 0.95 + glow, 0.0, 0.95);
        if (a < 0.005) { discard; }
        return vec4f(col, a);
    }

    if (in.item_kind == ITEM_ARTIFACT) {
        let bob = sin(t * 3.2 + f32(in.sub_kind) * 1.1) * 4.5;
        let lp = vec2f(p.x, p.y - bob);
        let ld = length(lp);
        var col = vec3f(0.98, 0.80, 0.34);
        if (in.sub_kind == 1) { col = vec3f(0.98, 0.78, 0.28); } // Biomass
        else if (in.sub_kind == 2) { col = vec3f(0.32, 0.86, 0.98); } // Hemo Coil
        else if (in.sub_kind == 3) { col = vec3f(0.98, 0.94, 0.38); } // Rapid Cap
        else if (in.sub_kind == 4) { col = vec3f(0.45, 0.78, 1.0); } // Coolant
        else if (in.sub_kind == 5) { col = vec3f(0.98, 0.55, 0.82); } // Free Graft
        else if (in.sub_kind == 6) { col = vec3f(0.38, 0.96, 0.62); } // Quarantine

        let halo = smoothstep(46.0, 10.0, ld) * (0.28 + 0.12 * sin(t * 4.2));
        let ring = smoothstep(2.6 + aa, 0.0, abs(ld - 28.0)) * 0.88;
        let core_d = sd_rounded_box(lp, vec2f(0.0), 14.0, 14.0, 6.0);
        let core_fill = smoothstep(aa, -aa, core_d);
        let spec = smoothstep(10.0, 0.0, length(lp - vec2f(-5.0, -5.0))) * core_fill * 0.65;
        var out_c = mix(col * 0.75, col, core_fill);
        out_c = mix(out_c, vec3f(1.0, 0.98, 0.94), spec);
        let a = clamp(halo + ring + core_fill * 0.92, 0.0, 0.98);
        if (a < 0.005) { discard; }
        return vec4f(out_c, a);
    }

    discard;
    return vec4f(0.0);
}

// =============================================================================
// Game Layer: Hazards (Spore Cloud, Lacerator Barb + Telegraph, Parasite Cyst)
// =============================================================================

struct HazardOut {
    @builtin(position) pos: vec4f,
    @location(0) world_p: vec2f,
    @location(1) @interpolate(flat) hx: f32,
    @location(2) @interpolate(flat) hy: f32,
    @location(3) @interpolate(flat) tx: f32,
    @location(4) @interpolate(flat) ty: f32,
    @location(5) @interpolate(flat) kind: i32,
    @location(6) @interpolate(flat) frac: f32,
    @location(7) @interpolate(flat) rad: f32,
    @location(8) @interpolate(flat) flags: i32,
}

@vertex
fn vs_hazard(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> HazardOut {
    var out: HazardOut;
    let n = u32(max(u.hazard_count, 0.0));
    if (iid >= n) {
        out.pos = vec4f(2.0, 2.0, 0.0, 1.0);
        out.world_p = vec2f(0.0);
        out.hx = 0.0; out.hy = 0.0; out.tx = 0.0; out.ty = 0.0;
        out.kind = -1; out.frac = 0.0; out.rad = 1.0; out.flags = 0;
        return out;
    }
    let o = iid * STRIDE_HAZARD;
    let hx = hazards[o];
    let hy = hazards[o + 1u];
    let tx = hazards[o + 2u];
    let ty = hazards[o + 3u];
    let kind = i32(round(hazards[o + 4u]));
    let timer = max(hazards[o + 5u], 0.0);
    let max_t = max(hazards[o + 6u], 0.001);
    let rad = max(hazards[o + 7u], 10.0);
    let fl = i32(round(hazards[o + 9u]));

    let pad = rad + 36.0;
    let bmin = vec2f(min(hx, tx) - pad, min(hy, ty) - pad);
    let bmax = vec2f(max(hx, tx) + pad, max(hy, ty) + pad);
    let bc = (bmin + bmax) * 0.5;
    let bh = (bmax - bmin) * 0.5;
    let wp = bc + quad_corner(vid) * bh;

    out.pos = world_to_ndc(wp);
    out.world_p = wp;
    out.hx = hx; out.hy = hy; out.tx = tx; out.ty = ty;
    out.kind = kind;
    out.frac = clamp(timer / max_t, 0.0, 1.0);
    out.rad = rad;
    out.flags = fl;
    return out;
}

@fragment
fn fs_hazard(in: HazardOut) -> @location(0) vec4f {
    let p = in.world_p;
    let hp = vec2f(in.hx, in.hy);
    let tp = vec2f(in.tx, in.ty);
    let d_h = length(p - hp);
    let d_t = length(p - tp);
    let t = u.time_sec;
    let aa = max(world_pixel_size() * 1.4, 1.0);

    if (in.flags == 2) {
        // Blocked/deflected puff
        let a = smoothstep(in.rad * 1.2, 0.0, d_h) * in.frac * 0.8;
        if (a < 0.005) { discard; }
        return vec4f(0.45, 0.96, 0.72, a);
    }

    if (in.kind == HAZ_SPORE_CLOUD) {
        let seg_d = sd_segment_t(p, hp, tp).x;
        let path_line = smoothstep(2.2 + aa, 0.0, seg_d) * 0.16;
        let target_ring = smoothstep(2.8 + aa, 0.0, abs(d_t - 18.0)) * (0.45 + 0.35 * sin(t * 7.0));
        let wob = 1.0 + 0.14 * sin(atan2(p.y - hp.y, p.x - hp.x) * 5.0 + t * 4.5);
        let cloud = smoothstep(in.rad * wob, in.rad * 0.15, d_h);
        let core = smoothstep(in.rad * 0.45, 0.0, d_h);
        let col = mix(vec3f(0.32, 0.92, 0.24), vec3f(0.84, 1.0, 0.42), core);
        let a = clamp(cloud * 0.62 + target_ring * 0.8 + path_line, 0.0, 0.94);
        if (a < 0.005) { discard; }
        return vec4f(col, a);
    }

    if (in.kind == HAZ_LACERATOR) {
        let seg_d = sd_segment_t(p, hp, tp).x;
        let urgency = 1.0 - in.frac;
        let blink = 0.55 + 0.45 * sin(t * (10.0 + urgency * 18.0));
        let line_a = smoothstep(2.6 + aa, 0.0, seg_d) * (0.4 + urgency * 0.45) * blink;
        let tgt_r = 22.0 + in.frac * 18.0;
        let tgt_ring = smoothstep(3.0 + aa, 0.0, abs(d_t - tgt_r)) * 0.85 * blink;
        let dir = safe_normalize(tp - hp);
        let nrm = vec2f(-dir.y, dir.x);
        let rel = p - hp;
        let fwd = dot(rel, dir);
        let lat = abs(dot(rel, nrm));
        let barb_m = step(-in.rad * 0.7, fwd) * step(fwd, in.rad * 0.9) * smoothstep(in.rad * 0.42 * (1.0 - fwd / (in.rad * 1.1)), 0.0, lat);
        let col = mix(vec3f(1.0, 0.24, 0.26), vec3f(1.0, 0.88, 0.42), barb_m * 0.45 + urgency * 0.25);
        let a = clamp(line_a + tgt_ring + barb_m * 0.95, 0.0, 0.98);
        if (a < 0.005) { discard; }
        return vec4f(col, a);
    }

    if (in.kind == HAZ_CYST) {
        let urgency = 1.0 - in.frac;
        let pulse = 1.0 + sin(t * (5.0 + urgency * 14.0)) * (0.06 + urgency * 0.12);
        let r = in.rad * pulse;
        let sac = smoothstep(r + aa, r - aa, d_h);
        let inner = smoothstep(r * 0.65, 0.0, d_h);
        let ang = atan2(-(p.y - hp.y), -(p.x - hp.x));
        let norm_a = (ang + PI) / TWO_PI;
        let arc = smoothstep(in.frac + 0.02, in.frac - 0.02, norm_a);
        let ring = smoothstep(3.8 + aa, 0.0, abs(d_h - (r + 7.0))) * arc;
        let rim = smoothstep(2.5 + aa, 0.0, abs(d_h - r)) * 0.88;
        let sac_col = mix(vec3f(0.46, 0.12, 0.48), vec3f(0.95, 0.86, 0.24), inner * (0.45 + urgency * 0.45));
        let out_c = mix(sac_col, vec3f(1.0, 0.36, 0.28), ring);
        let a = clamp(sac * 0.88 + ring * 0.95 + rim * 0.6, 0.0, 0.98);
        if (a < 0.005) { discard; }
        return vec4f(out_c, a);
    }

    discard;
    return vec4f(0.0);
}
