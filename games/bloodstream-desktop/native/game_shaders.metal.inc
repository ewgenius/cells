// Generated from apps/web/public/game_shaders.wgsl by wgsl_to_msl.py.
// Do not edit by hand; regenerate after changing game_shaders.wgsl.
#include <metal_stdlib>
using namespace metal;

constant float PI = 3.14159265359f;
constant float TWO_PI = 6.28318530718f;
constant uint STRIDE_LOBE = 20u;
constant uint STRIDE_VESSEL = 12u;
constant uint STRIDE_ORGAN = 12u;
constant uint STRIDE_CELL = 8u;
constant uint STRIDE_LINK = 6u;
constant uint STRIDE_HAZARD = 10u;
constant uint STRIDE_GRID_ITEM = 8u;
constant int LOBE_CORE = 0;
constant int LOBE_ALVEOLAR = 1;
constant int LOBE_MARROW = 2;
constant int LOBE_RESERVOIR = 3;
constant uint GFLAG_ANCHOR = 1u;
constant uint GFLAG_DETACHED = 2u;
constant uint GFLAG_BEACON = 4u;
constant int ITEM_SLOT = 0;
constant int ITEM_ANCHOR = 1;
constant int ITEM_BEACON = 2;
constant int ITEM_ARTIFACT = 3;
constant int HAZ_SPORE_CLOUD = 1;
constant int HAZ_LACERATOR = 2;
constant int HAZ_CYST = 3;
constant int ORG_HEART = 1;
constant int ORG_LUNG = 2;
constant int ORG_EYE = 4;
constant int ORG_MOUTH = 5;
constant int ORG_WOUND = 11;
constant int CELL_ERY = 7;
constant int CELL_THR = 8;
constant int CELL_LEU = 9;
constant int CELL_BAC = 10;
constant int CELL_DROP = 12;
constant int CELL_GAS = 13;
constant int LINK_FIBRIN = 1;
constant int LINK_PSEUDOPOD = 2;
constant float MAX_LINK_LEN_SQ = 784.0f;

struct FrameUniforms {
    float world_w;
    float world_h;
    float time_sec;
    float skin_opacity;
    float lobe_count;
    float vessel_count;
    float organ_count;
    float cell_count;
    float link_count;
    float avg_o2;
    float avg_blood_vol;
    float avg_infl;
    float avg_temp;
    float organism_dead;
    float pad0; // canvas_w (physical pixels)
    float pad1; // canvas_h (physical pixels)
    float cam_x;
    float cam_y;
    float cam_zoom;
    float hazard_count;
    float grid_item_count;
    float pad2;
    float pad3;
    float pad4;
};

struct ArenaCtx {
    constant FrameUniforms* u;
    device const float* lobes;
    device const float* vessels;
    device const float* organs;
    device const float* cells;
    device const float* links;
    device const float* hazards;
    device const float* grid_items;
};

float4 world_to_ndc(thread const ArenaCtx& _ctx, float2 wp) {

    const auto cw = max(_ctx.u->pad0, 1.0f);
    const auto ch = max(_ctx.u->pad1, 1.0f);
    const auto eff_scale = min(cw / max(_ctx.u->world_w, 1.0f), ch / max(_ctx.u->world_h, 1.0f)) * max(_ctx.u->cam_zoom, 0.1f);
    const auto px = cw * 0.5f + (wp.x - _ctx.u->cam_x) * eff_scale;
    const auto py = ch * 0.5f + (wp.y - _ctx.u->cam_y) * eff_scale;
    return float4((px / cw) * 2.0f - 1.0f, 1.0f - (py / ch) * 2.0f, 0.0f, 1.0f);
}

float2 ndc_to_world(thread const ArenaCtx& _ctx, float2 ndc) {

    const auto cw = max(_ctx.u->pad0, 1.0f);
    const auto ch = max(_ctx.u->pad1, 1.0f);
    const auto eff_scale = min(cw / max(_ctx.u->world_w, 1.0f), ch / max(_ctx.u->world_h, 1.0f)) * max(_ctx.u->cam_zoom, 0.1f);
    const auto px = (ndc.x * 0.5f + 0.5f) * cw;
    const auto py = (0.5f - ndc.y * 0.5f) * ch;
    return float2(_ctx.u->cam_x, _ctx.u->cam_y) + (float2(px, py) - float2(cw, ch) * 0.5f) / eff_scale;
}

float world_pixel_size(thread const ArenaCtx& _ctx) {

    const auto cw = max(_ctx.u->pad0, 1.0f);
    const auto ch = max(_ctx.u->pad1, 1.0f);
    const auto eff_scale = min(cw / max(_ctx.u->world_w, 1.0f), ch / max(_ctx.u->world_h, 1.0f)) * max(_ctx.u->cam_zoom, 0.1f);
    return 1.0f / max(eff_scale, 1e-4f);
}

float2 quad_corner(uint vid) {

    float2 corners[6] = { float2(-1.0f, -1.0f),
        float2( 1.0f, -1.0f),
        float2(-1.0f,  1.0f),
        float2(-1.0f,  1.0f),
        float2( 1.0f, -1.0f),
        float2( 1.0f,  1.0f) };
    return corners[vid];
}

float2 safe_normalize(float2 v) {

    const auto l = length(v);
    if (l < 1e-5f) {
        return float2(1.0f, 0.0f);
    }
    return v / l;
}

float3 safe_normalize3(float3 v) {

    const auto l = length(v);
    if (l < 1e-5f) {
        return float3(0.0f, 0.0f, 1.0f);
    }
    return v / l;
}

float2 rot2(float2 p, float a) {

    const auto c = cos(a);
    const auto s = sin(a);
    return float2(p.x * c - p.y * s, p.x * s + p.y * c);
}

float smin(float a, float b, float k) {

    const auto h = clamp(0.5f + 0.5f * (b - a) / max(k, 1e-4f), 0.0f, 1.0f);
    return mix(b, a, h) - k * h * (1.0f - h);
}

float sd_rounded_box(float2 p, float2 c, float hw, float hh, float r) {

    const auto cr = min(r, min(hw, hh));
    const auto q = abs(p - c) - float2(hw - cr, hh - cr);
    return length(max(q, float2(0.0f))) + min(max(q.x, q.y), 0.0f) - cr;
}

float2 sd_segment_t(float2 p, float2 a, float2 b) {

    const auto pa = p - a;
    const auto ba = b - a;
    const auto denom = max(dot(ba, ba), 1e-5f);
    const auto t = clamp(dot(pa, ba) / denom, 0.0f, 1.0f);
    return float2(length(pa - ba * t), t);
}

float sd_ellipse_approx(float2 p, float2 r) {

    const auto rr = max(r, float2(1e-4f));
    const auto k0 = length(p / rr);
    const auto k1 = length(p / (rr * rr));
    if (k1 < 1e-5f) {
        return -min(rr.x, rr.y);
    }
    return k0 * (k0 - 1.0f) / k1;
}

float sd_capsule(float2 p, float2 a, float2 b, float r) {

    return sd_segment_t(p, a, b).x - r;
}

float2 eval_quad(float2 p0, float2 p1, float2 p2, float t) {

    const auto mt = 1.0f - t;
    return mt * mt * p0 + 2.0f * mt * t * p1 + t * t * p2;
}

float2 split_quad_p0(float2 p0, float2 cp, float2 p1, float t0) {

    return eval_quad(p0, cp, p1, t0);
}

float2 split_quad_cp(float2 p0, float2 cp, float2 p1, float t0, float t1) {

    const auto a = eval_quad(p0, cp, p1, t0);
    const auto b = eval_quad(p0, cp, p1, t1);
    const auto m = eval_quad(p0, cp, p1, (t0 + t1) * 0.5f);
    return 2.0f * m - 0.5f * (a + b);
}

float2 sd_quad_bezier_t(float2 p, float2 p0, float2 cp, float2 p2) {

    auto best_d = 1e9f;
    auto best_t = 0.0f;
    const auto steps = 5;
    auto prev = p0;
    for (auto i = 1; i <= steps; i = i + 1) {
        const auto t1 = float(i) / float(steps);
        const auto t0 = float(i - 1) / float(steps);
        const auto curr = eval_quad(p0, cp, p2, t1);
        const auto st = sd_segment_t(p, prev, curr);
        if (st.x < best_d) {
            best_d = st.x;
            best_t = mix(t0, t1, st.y);
        }
        prev = curr;
    }
    // Single Gauss-Newton refinement step for razor-sharp curvature
    const auto q = eval_quad(p0, cp, p2, best_t);
    const auto dq = 2.0f * ((1.0f - best_t) * (cp - p0) + best_t * (p2 - cp));
    const auto ddq = 2.0f * (p0 - 2.0f * cp + p2);
    const auto diff = q - p;
    const auto denom = dot(dq, dq) + dot(diff, ddq);
    if (denom > 1e-4f) {
        const auto nt = clamp(best_t - dot(diff, dq) / denom, 0.0f, 1.0f);
        const auto nq = eval_quad(p0, cp, p2, nt);
        const auto nd = length(p - nq);
        if (nd < best_d) {
            best_d = nd;
            best_t = nt;
        }
    }
    return float2(best_d, best_t);
}

float hash_pair(float x0, float y0, float x1, float y1) {

    const auto a = as_type<uint>(int(round(x0 * 10.0f)));
    const auto b = as_type<uint>(int(round(y0 * 10.0f)));
    const auto c = as_type<uint>(int(round(x1 * 10.0f)));
    const auto d = as_type<uint>(int(round(y1 * 10.0f)));
    auto h = (a * 73856093u) ^ (b * 19349663u) ^ (c * 83492791u) ^ (d * 2971215073u);
    h = h ^ (h >> 16u);
    h = h * 2246822507u;
    return float(h) / 4294967296.0f;
}

float hash21(float2 p) {

    auto p3 = fract(float3(p.x, p.y, p.x) * 0.1031f);
    p3 = p3 + dot(p3, p3.yzx + 33.33f);
    return fract((p3.x + p3.y) * p3.z);
}

float hash11(float x) {

    auto p = fract(x * 0.1031f);
    p = p * (p + 33.33f);
    p = p * (p + p);
    return fract(p);
}

float vnoise(float2 p) {

    const auto i = floor(p);
    const auto f = fract(p);
    const auto u2 = f * f * (3.0f - 2.0f * f);
    const auto a = hash21(i);
    const auto b = hash21(i + float2(1.0f, 0.0f));
    const auto c = hash21(i + float2(0.0f, 1.0f));
    const auto d = hash21(i + float2(1.0f, 1.0f));
    return mix(mix(a, b, u2.x), mix(c, d, u2.x), u2.y);
}

float fbm2(float2 p) {

    auto acc = 0.0f;
    auto amp = 0.5f;
    auto pos = p;
    for (auto i = 0; i < 4; i = i + 1) {
        acc = acc + vnoise(pos) * amp;
        pos = rot2(pos * 2.03f + float2(13.7f, 7.1f), 0.62f);
        amp = amp * 0.5f;
    }
    return acc;
}

float spawn_bounce_scale(float spawn_anim) {

    if (spawn_anim >= 0.999f) {
        return 1.0f;
    }
    const auto t = clamp(spawn_anim, 0.0f, 1.0f);
    const auto inv = 1.0f - t;
    // Elastic viscous jelly overshoot (~1.16x peak) with gentle damped wobble, landing at 1.0
    return max(0.08f, 1.0f - inv * inv * exp(-t * 2.7f) * cos(t * 2.7f * PI) * 0.90f);
}

float lobe_graft_factor(float spawn_anim) {

    if (spawn_anim >= 0.85f) {
        return 0.0f;
    }
    return 1.0f - smoothstep(0.18f, 0.85f, clamp(spawn_anim, 0.0f, 1.0f));
}

float2 lobe_shudder(thread const ArenaCtx& _ctx, int lobe_idx, float time) {

    const auto n = int(round(_ctx.u->lobe_count));
    if (lobe_idx < 0 || lobe_idx >= n) {
        return float2(0.0f);
    }
    const auto o = uint(lobe_idx) * STRIDE_LOBE;
    const auto death_cause = int(round(_ctx.lobes[o + 15u]));
    const auto death_anim = clamp(_ctx.lobes[o + 16u], 0.0f, 1.0f);
    if (death_cause > 0 && death_anim < 0.35f) {
        const auto mag = (1.0f - death_anim / 0.35f) * 4.5f;
        const auto fi = float(lobe_idx);
        return float2(
            sin(time * 58.0f + fi * 3.1f) * mag,
            cos(time * 51.0f + fi * 1.7f) * mag * 0.85f
        );
    }
    return float2(0.0f);
}

bool lobe_is_dead(thread const ArenaCtx& _ctx, int lobe_idx) {

    const auto n = int(round(_ctx.u->lobe_count));
    if (lobe_idx < 0 || lobe_idx >= n) {
        return false;
    }
    const auto o = uint(lobe_idx) * STRIDE_LOBE;
    return int(round(_ctx.lobes[o + 15u])) > 0;
}

int find_nearest_lobe(thread const ArenaCtx& _ctx, float2 p) {

    const auto n = uint(max(_ctx.u->lobe_count, 0.0f));
    int best_idx = -1;
    auto best_d = 1e9f;
    for (auto i = 0u; i < n; i = i + 1u) {
        const auto o = i * STRIDE_LOBE;
        const auto dx = p.x - _ctx.lobes[o];
        const auto dy = p.y - _ctx.lobes[o + 1u];
        const auto d = dx * dx + dy * dy;
        if (d < best_d) {
            best_d = d;
            best_idx = int(i);
        }
    }
    return best_idx;
}

struct BodySample {
    float dist;
    float crease; // [0..1] inter-lobe seam groove strength
    float2 crease_dir;
};

float eval_lobe_sdf(thread const ArenaCtx& _ctx, float2 p, uint idx) {

    const auto o = idx * STRIDE_LOBE;
    const auto cx = _ctx.lobes[o];
    const auto cy = _ctx.lobes[o + 1u];
    const auto hw = max(_ctx.lobes[o + 2u], 8.0f);
    const auto hh = max(_ctx.lobes[o + 3u], 8.0f);
    // Cheap box early-out skips atan2 & 6 trig calls for distant lobes
    const auto rough_d = sd_rounded_box(p, float2(cx, cy), hw * 1.12f, hh * 1.12f, min(hw, hh) * 0.34f);
    if (rough_d > 105.0f) {
        return rough_d;
    }
    const auto breath = _ctx.lobes[o + 8u];
    const auto flags = uint(max(_ctx.lobes[o + 11u], 0.0f));
    const auto seed = float((flags >> 7u) & 63u);
    const auto death_cause = _ctx.lobes[o + 15u];
    const auto death_anim = clamp(_ctx.lobes[o + 16u], 0.0f, 1.0f);
    const auto spawn_anim = clamp(_ctx.lobes[o + 17u], 0.0f, 1.0f);

    const auto s = spawn_bounce_scale(spawn_anim);
    const auto breath_wave = sin(breath * TWO_PI);
    const auto breath_amp = select(0.048f, 0.0f, death_cause > 0.5f);
    const auto breathe_x = 1.0f + breath_wave * breath_amp;
    const auto breathe_y = 1.0f + breath_wave * (breath_amp * 1.15f);
    const auto breath_lift = float2(0.0f, -breath_wave * select(2.6f, 0.0f, death_cause > 0.5f));

    // Liquid sway & subtle volume-preserving jelly squash-stretch during graft emergence
    auto jelly_sx = 1.0f;
    auto jelly_sy = 1.0f;
    auto sway = float2(0.0f);
    if (spawn_anim < 0.999f) {
        const auto j_env = (1.0f - spawn_anim) * (1.0f - spawn_anim);
        const auto j_slosh = sin(spawn_anim * 13.0f + seed * 0.45f) * 0.11f * j_env;
        jelly_sx = 1.0f + j_slosh;
        jelly_sy = 1.0f - j_slosh * 0.85f;
        sway = float2(
            sin(spawn_anim * 11.0f + seed + _ctx.u->time_sec * 6.5f),
            cos(spawn_anim * 9.0f + seed * 1.3f + _ctx.u->time_sec * 5.8f) * 0.72f
        ) * (7.5f * j_env);
    }

    auto shudder = float2(0.0f);
    if (death_cause > 0.5f && death_anim < 0.35f) {
        const auto mag = (1.0f - death_anim / 0.35f) * 4.5f;
        const auto fi = float(idx);
        shudder = float2(sin(_ctx.u->time_sec * 58.0f + fi * 3.1f), cos(_ctx.u->time_sec * 51.0f + fi * 1.7f) * 0.85f) * mag;
    }

    const auto c = float2(cx, cy) + sway + shudder + breath_lift;
    const auto rel = p - c;
    const auto ang = select(atan2(rel.y, rel.x), 0.0f, dot(rel, rel) < 1e-4f);

    // Chaotic per-lobe organic contour perturbation (scaled down while spawn_anim < 0.3)
    const auto warp_raw = cos(ang * 3.0f + seed) * 6.5f
        + sin(ang * 5.0f - seed * 1.7f) * 4.2f
        + cos(ang * 2.0f + seed * 0.6f) * 5.5f;
    const auto warp = warp_raw * 0.72f * smoothstep(0.0f, 0.3f, spawn_anim);
    const auto live_wobble = (sin(ang * 3.0f + _ctx.u->time_sec * 1.4f + float(idx) * 1.9f) * 1.6f
        + cos(ang * 5.0f - _ctx.u->time_sec * 1.0f + float(idx) * 2.7f) * 0.85f)
        * select(1.0f, 0.25f, death_cause > 0.5f);

    const auto shw = hw * s * jelly_sx * breathe_x;
    const auto shh = hh * s * jelly_sy * breathe_y;
    return sd_rounded_box(p, c, shw, shh, min(shw, shh) * 0.34f) - warp - live_wobble;
}

float eval_drips_sdf(thread const ArenaCtx& _ctx, float2 p) {

    const auto n = uint(max(_ctx.u->lobe_count, 0.0f));
    if (n == 0u) {
        return 1e5f;
    }
    auto max_y = -1e9f;
    for (auto i = 0u; i < n; i = i + 1u) {
        const auto o = i * STRIDE_LOBE;
        max_y = max(max_y, _ctx.lobes[o + 1u] + _ctx.lobes[o + 3u]);
    }
    if (p.y < max_y - 95.0f || p.y > max_y + 82.0f) {
        return 1e5f;
    }

    const auto time = _ctx.u->time_sec;
    auto d_all = 1e5f;
    float anchors[3] = { -0.46f, 0.08f, 0.48f };
    for (auto i = 0u; i < n; i = i + 1u) {
        const auto o = i * STRIDE_LOBE;
        const auto cx = _ctx.lobes[o];
        const auto cy = _ctx.lobes[o + 1u];
        const auto hw = max(_ctx.lobes[o + 2u], 8.0f);
        const auto hh = max(_ctx.lobes[o + 3u], 8.0f);
        if (cy + hh < max_y - 36.0f) {
            continue;
        }
        const auto spawn_anim = clamp(_ctx.lobes[o + 17u], 0.0f, 1.0f);
        if (spawn_anim <= 0.45f) {
            continue;
        }
        const auto drip_grow = smoothstep(0.45f, 1.0f, spawn_anim);
        const auto s = spawn_bounce_scale(spawn_anim);
        const auto breath = _ctx.lobes[o + 8u];
        const auto death_cause = _ctx.lobes[o + 15u];
        const auto breath_wave = sin(breath * TWO_PI);
        const auto breath_amp = select(0.048f, 0.0f, death_cause > 0.5f);
        const auto shw = hw * s * (1.0f + breath_wave * breath_amp);
        const auto shh = hh * s * (1.0f + breath_wave * (breath_amp * 1.15f));
        const auto breath_lift_y = -breath_wave * select(2.6f, 0.0f, death_cause > 0.5f);

        for (auto k = 0u; k < 3u; k = k + 1u) {
            if (((i + k) % 2u) == 1u && n > 2u) {
                continue;
            }
            const auto x = cx + anchors[k] * shw;
            const auto top_y = cy + breath_lift_y + shh - 10.0f;
            const auto base_len = (16.0f + float((i * 7u + k * 5u) % 16u)) * drip_grow;
            const auto r = (4.8f + float((i + k * 3u) % 3u) * 1.15f) * drip_grow;
            const auto phase = float(i) * 1.7f + float(k) * 2.3f;
            const auto droop = base_len + sin(time * 1.65f + phase) * 3.6f * drip_grow;
            const auto tip = float2(x, top_y + droop);

            if (abs(p.x - x) > 48.0f || p.y < top_y - 28.0f || p.y > tip.y + 44.0f) {
                continue;
            }

            const auto d_neck = sd_capsule(p, float2(x, top_y - 6.0f), tip - float2(0.0f, r * 0.35f), r * 0.38f);
            const auto d_bulb = length(float2((p.x - tip.x) * 1.04f, (p.y - tip.y) * 0.88f)) - r;
            const auto d_drop = smin(d_neck, d_bulb, r * 1.1f);
            d_all = min(d_all, d_drop);
        }
    }
    return d_all;
}

float eval_body_sdf(thread const ArenaCtx& _ctx, float2 p) {

    const auto n = uint(max(_ctx.u->lobe_count, 0.0f));
    if (n == 0u) {
        return 1e5f;
    }
    auto d = eval_lobe_sdf(_ctx, p, 0u);
    auto acc_graft = lobe_graft_factor(_ctx.lobes[17u]) * (1.0f - smoothstep(45.0f, 175.0f, d));
    for (auto i = 1u; i < n; i = i + 1u) {
        const auto di = eval_lobe_sdf(_ctx, p, i);
        const auto g_i = lobe_graft_factor(_ctx.lobes[i * STRIDE_LOBE + 17u]) * (1.0f - smoothstep(45.0f, 175.0f, di));
        const auto near_d = 1.0f - smoothstep(45.0f, 175.0f, d);
        const auto k = mix(28.0f, 58.0f, clamp(max(g_i, acc_graft * near_d), 0.0f, 1.0f));
        d = smin(d, di, k);
        acc_graft = max(acc_graft, g_i);
    }
    const auto d_drips = eval_drips_sdf(_ctx, p);
    if (d_drips < 60.0f) {
        d = smin(d, d_drips, 14.0f);
    }
    return d;
}

BodySample eval_body_full(thread const ArenaCtx& _ctx, float2 p) {

    BodySample out = {};
    out.dist = 1e5f;
    out.crease = 0.0f;
    out.crease_dir = float2(1.0f, 0.0f);

    const auto n = uint(max(_ctx.u->lobe_count, 0.0f));
    if (n == 0u) {
        return out;
    }

    auto d1 = 1e5f;
    auto d2 = 1e5f;
    auto i1 = 0u;
    auto i2 = 0u;
    auto merged = eval_lobe_sdf(_ctx, p, 0u);
    auto acc_graft = lobe_graft_factor(_ctx.lobes[17u]) * (1.0f - smoothstep(45.0f, 175.0f, merged));
    d1 = merged;
    i1 = 0u;

    for (auto i = 1u; i < n; i = i + 1u) {
        const auto di = eval_lobe_sdf(_ctx, p, i);
        const auto g_i = lobe_graft_factor(_ctx.lobes[i * STRIDE_LOBE + 17u]) * (1.0f - smoothstep(45.0f, 175.0f, di));
        const auto near_d = 1.0f - smoothstep(45.0f, 175.0f, merged);
        const auto k = mix(28.0f, 58.0f, clamp(max(g_i, acc_graft * near_d), 0.0f, 1.0f));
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

    const auto d_drips = eval_drips_sdf(_ctx, p);
    if (d_drips < 60.0f) {
        merged = smin(merged, d_drips, 14.0f);
    }

    out.dist = merged;
    if (n >= 2u && merged < 8.0f) {
        const auto gap = abs(d2 - d1);
        const auto seam = (1.0f - smoothstep(0.0f, 26.0f, gap)) * smoothstep(2.0f, -34.0f, merged);
        // Only emphasize true adjacent lobe folds, softened while freshly grafting
        const auto c1 = float2(_ctx.lobes[i1 * STRIDE_LOBE], _ctx.lobes[i1 * STRIDE_LOBE + 1u]);
        const auto c2 = float2(_ctx.lobes[i2 * STRIDE_LOBE], _ctx.lobes[i2 * STRIDE_LOBE + 1u]);
        const auto cdist = length(c2 - c1);
        const auto adj = 1.0f - smoothstep(228.0f, 290.0f, cdist);
        const auto pair_graft = max(
            lobe_graft_factor(_ctx.lobes[i1 * STRIDE_LOBE + 17u]),
            lobe_graft_factor(_ctx.lobes[i2 * STRIDE_LOBE + 17u])
        );
        out.crease = seam * adj * (1.0f - pair_graft * 0.72f);
        out.crease_dir = safe_normalize(c2 - c1);
    }
    return out;
}

struct PhysioBlend {
    float o2;
    float blood_vol;
    float infl;
    float temp_c;
    float panic;
    float death_mix;
    float death_anim;
    float crack_mask;
};

PhysioBlend eval_lobe_weights(thread const ArenaCtx& _ctx, float2 p) {

    PhysioBlend out = {};
    out.o2 = 0.85f;
    out.blood_vol = 1.0f;
    out.infl = 0.0f;
    out.temp_c = 37.0f;
    out.panic = 0.0f;
    out.death_mix = 0.0f;
    out.death_anim = 0.0f;
    out.crack_mask = 0.0f;

    const auto n = uint(max(_ctx.u->lobe_count, 0.0f));
    if (n == 0u) {
        return out;
    }

    auto wsum = 0.0f;
    auto o2_s = 0.0f;
    auto bv_s = 0.0f;
    auto inf_s = 0.0f;
    auto tc_s = 0.0f;
    auto pn_s = 0.0f;
    auto dm_s = 0.0f;
    auto da_s = 0.0f;
    auto crack_s = 0.0f;

    for (auto i = 0u; i < n; i = i + 1u) {
        const auto o = i * STRIDE_LOBE;
        const auto c = float2(_ctx.lobes[o], _ctx.lobes[o + 1u]);
        const auto hw = max(_ctx.lobes[o + 2u], 20.0f);
        const auto hh = max(_ctx.lobes[o + 3u], 20.0f);
        const auto lr = max(hw, hh);
        const auto rel = p - c;
        const auto dist = length(rel);
        const auto w = exp(-(dist * dist) / max(lr * lr * 1.15f, 1.0f));
        wsum = wsum + w;

        const auto o2_i = clamp(_ctx.lobes[o + 4u], 0.0f, 1.0f);
        const auto bv_i = clamp(_ctx.lobes[o + 5u], 0.0f, 1.2f);
        const auto inf_i = clamp(_ctx.lobes[o + 6u], 0.0f, 1.4f);
        const auto pn_i = clamp(_ctx.lobes[o + 10u], 0.0f, 1.0f);
        const auto raw_tc = _ctx.lobes[o + 13u];
        const auto tc_i = select(37.0f, raw_tc, raw_tc > 1.0f && raw_tc < 60.0f);
        const auto dc_i = _ctx.lobes[o + 15u];
        const auto da_i = clamp(_ctx.lobes[o + 16u], 0.0f, 1.0f);
        const auto is_dead = select(0.0f, smoothstep(0.0f, 0.7f, da_i), dc_i > 0.5f);

        o2_s = o2_s + o2_i * w;
        bv_s = bv_s + bv_i * w;
        inf_s = inf_s + inf_i * w;
        tc_s = tc_s + tc_i * w;
        pn_s = pn_s + pn_i * w;
        dm_s = dm_s + is_dead * w;
        da_s = da_s + da_i * w;

        // Sharp necrotic fissure cracks radiating from dead lobe centers
        if (dc_i > 0.5f && dist < lr * 1.05f) {
            const auto ang = atan2(rel.y, rel.x);
            const auto spoke = ang * 5.0f + float(i) * 4.5f + sin(dist * 0.08f + float(i) * 1.7f) * 0.65f;
            const auto ridge = abs(sin(spoke * 0.5f));
            const auto line = (1.0f - smoothstep(0.015f, 0.065f, ridge))
                * smoothstep(hw * 0.14f, hw * 0.28f, dist)
                * (1.0f - smoothstep(lr * 0.72f, lr * 0.98f, dist));
            crack_s = max(crack_s, line * is_dead);
        }
    }

    if (wsum > 1e-5f) {
        const auto inv = 1.0f / wsum;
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

float3 vessel_color(float o2, float infl, float flow_rate) {

    const auto o = clamp(o2, 0.0f, 1.0f);
    auto col = mix(float3(109.0f, 30.0f, 90.0f), float3(255.0f, 47.0f, 66.0f), o) / 255.0f;
    if (infl > 0.05f) {
        const auto inf = clamp((infl - 0.05f) / 0.85f, 0.0f, 1.0f);
        col = mix(col, float3(255.0f, 134.0f, 28.0f) / 255.0f, inf);
    }
    if (flow_rate < 0.15f) {
        const auto stall = clamp(1.0f - flow_rate / 0.15f, 0.0f, 1.0f);
        col = mix(col, float3(64.0f, 16.0f, 32.0f) / 255.0f, stall * 0.78f);
    }
    return col;
}

float4 blend_over(float4 dst, float4 src) {

    const auto a = src.a + dst.a * (1.0f - src.a);
    if (a < 1e-5f) {
        return float4(0.0f);
    }
    const auto rgb = (src.rgb * src.a + dst.rgb * dst.a * (1.0f - src.a)) / a;
    return float4(rgb, a);
}

struct QuadOut {
    float4 pos [[position]];
    float2 world_pos;
    float2 ndc;
};

vertex QuadOut vs_quad(
    uint vid [[vertex_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    QuadOut out = {};
    const auto ndc = quad_corner(vid);
    out.pos = float4(ndc, 0.0f, 1.0f);
    out.ndc = ndc;
    out.world_pos = ndc_to_world(_ctx, ndc);
    return out;
}

float3 eval_capillary_roots(thread const ArenaCtx& _ctx, float2 p, float time, float avg_infl) {

    const auto center = float2(_ctx.u->world_w * 0.5f, _ctx.u->world_h * 0.5f);
    const auto rel = p - center;
    const auto scaled = float2(rel.x * 0.86f, rel.y * 1.08f);
    const auto r = length(scaled);
    if (r < 45.0f) {
        return float3(0.0f);
    }
    const auto ang = atan2(scaled.y, scaled.x);
    const auto sector_count = 26.0f;
    const auto sec_norm = (ang + PI) / TWO_PI * sector_count;
    const auto sec_id = floor(sec_norm);
    const auto sec_f = fract(sec_norm) - 0.5f;

    const auto rnd = hash11(sec_id * 17.31f + 3.7f);
    const auto rnd2 = hash11(sec_id * 43.17f + 11.9f);
    const auto max_len = 360.0f + rnd * 460.0f;
    if (r > max_len + 40.0f) {
        return float3(0.0f);
    }

    // Sinuous root wobble + fork branch
    const auto warp = sin(r * 0.011f + rnd * TWO_PI) * 0.16f + sin(r * 0.025f + rnd2 * TWO_PI) * 0.07f;
    const auto d_main = abs(sec_f - warp) * (TWO_PI * r / sector_count);
    const auto fork_start = 150.0f + rnd2 * 130.0f;
    const auto fork_sign = select(-1.0f, 1.0f, rnd > 0.5f);
    const auto fork_off = warp + fork_sign * max(r - fork_start, 0.0f) * 0.0018f;
    const auto d_fork = abs(sec_f - fork_off) * (TWO_PI * r / sector_count);

    const auto speed = 0.24f + rnd * 0.48f;
    const auto phase = rnd2 * TWO_PI;
    const auto breathe = 0.58f + 0.42f * sin(time * speed + phase);
    const auto rad_t = clamp((r - 55.0f) / max(max_len - 55.0f, 1.0f), 0.0f, 1.0f);
    const auto end_fade = smoothstep(1.0f, 0.65f, rad_t) * smoothstep(55.0f, 115.0f, r);

    const auto w_main = 1.1f + rnd2 * 2.1f;
    const auto core = smoothstep(w_main * 1.4f, 0.0f, d_main) + smoothstep(w_main * 0.78f, 0.0f, d_main) * 0.65f;
    const auto glow = exp(-d_main * 0.22f) * 0.24f;
    const auto fork_mask = smoothstep(fork_start, fork_start + 32.0f, r);
    const auto fork = (smoothstep(w_main * 0.9f, 0.0f, d_fork) * 0.7f + exp(-d_fork * 0.3f) * 0.12f) * fork_mask;

    // Traveling warm amber pulse along each capillary root
    const auto pulse_t = fract(time * speed * 0.24f + rnd);
    const auto pulse_r = mix(65.0f, max_len, pulse_t);
    const auto pulse_fade = sin(pulse_t * PI);
    const auto pulse = exp(-abs(r - pulse_r) * 0.045f) * exp(-d_main * 0.085f) * pulse_fade * 0.58f;

    const auto base_col = mix(float3(0.36f, 0.063f, 0.039f), float3(0.77f, 0.188f, 0.094f), smoothstep(0.0f, 0.48f, rad_t));
    const auto tip_col = mix(base_col, float3(1.0f, mix(0.38f, 0.52f, rnd2), mix(0.14f, 0.22f, rnd2)), smoothstep(0.42f, 0.88f, rad_t));
    const auto intensity = (core * 0.42f + glow + fork * 0.36f) * end_fade * (0.55f + 0.45f * breathe)
        * (1.0f + min(avg_infl, 0.7f) * 0.38f);
    const auto pulse_col = float3(1.0f, 0.72f, 0.38f) * pulse * end_fade;
    return tip_col * intensity + pulse_col;
}

float3 eval_bokeh_spores(float2 p, float time) {

    auto col = float3(0.0f);
    // Layer 1: soft drifting golden bokeh orbs
    const auto cs1 = 150.0f;
    const auto gp1 = float2(p.x + sin(time * 0.2f + p.y * 0.005f) * 18.0f, p.y + time * 14.0f) / cs1;
    const auto id1 = floor(gp1);
    const auto f1 = fract(gp1) - 0.5f;
    const auto h1 = hash21(id1);
    if (h1 > 0.42f) {
        const auto j = float2(hash21(id1 + float2(17.1f, 3.2f)) - 0.5f, hash21(id1 + float2(9.7f, 29.3f)) - 0.5f) * 0.56f;
        const auto d = length(f1 - j) * cs1;
        const auto rad = 7.0f + hash21(id1 + float2(5.5f, 41.2f)) * 12.0f;
        const auto tw = 0.58f + 0.42f * sin(time * 1.4f + h1 * TWO_PI);
        const auto a = smoothstep(rad, 0.0f, d) * 0.095f * tw;
        const auto c = select(float3(1.0f, 0.38f, 0.28f), float3(1.0f, 0.68f, 0.34f), h1 > 0.58f);
        col = col + c * a;
    }
    // Layer 2: fine warm drifting dust motes
    const auto cs2 = 72.0f;
    const auto gp2 = float2(p.x + cos(time * 0.28f + p.y * 0.01f) * 10.0f, p.y + time * 22.0f) / cs2;
    const auto id2 = floor(gp2);
    const auto f2 = fract(gp2) - 0.5f;
    const auto h2 = hash21(id2 + float2(71.3f, 19.8f));
    if (h2 > 0.52f) {
        const auto j2 = float2(hash21(id2 + float2(11.3f, 7.7f)) - 0.5f, hash21(id2 + float2(23.1f, 4.9f)) - 0.5f) * 0.68f;
        const auto d2 = length(f2 - j2) * cs2;
        const auto rad2 = 1.2f + hash21(id2 + float2(3.3f, 13.7f)) * 2.2f;
        const auto tw2 = 0.55f + 0.45f * sin(time * 2.2f + h2 * TWO_PI);
        const auto a2 = smoothstep(rad2, 0.0f, d2) * 0.34f * tw2;
        const auto c2 = select(float3(1.0f, 0.36f, 0.33f), float3(1.0f, 0.66f, 0.36f), h2 > 0.64f);
        col = col + c2 * a2;
    }
    return col;
}

fragment float4 fs_backdrop_back(
    QuadOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto p = in.world_pos;
    const auto time = u.time_sec;
    const auto aa = world_pixel_size(_ctx) * 1.1f;

    // Organism AABB + SDF check FIRST so hidden backdrop work behind opaque flesh is skipped
    const auto n_lobes = uint(max(u.lobe_count, 0.0f));
    auto bmin = float2(1e9f);
    auto bmax = float2(-1e9f);
    auto bc = float2(0.0f);
    auto d_body = 1e5f;
    if (n_lobes > 0u) {
        for (auto i = 0u; i < n_lobes; i = i + 1u) {
            const auto o = i * STRIDE_LOBE;
            const auto c = float2(lobes[o], lobes[o + 1u]);
            const auto h = float2(lobes[o + 2u], lobes[o + 3u]);
            bmin = min(bmin, c - h);
            bmax = max(bmax, c + h);
        }
        bc = (bmin + bmax) * 0.5f;
        if (p.x >= bmin.x - 95.0f && p.x <= bmax.x + 95.0f && p.y >= bmin.y - 95.0f && p.y <= bmax.y + 115.0f) {
            d_body = eval_body_sdf(_ctx, p);
        }
    }

    // Fast path: strictly inside opaque flesh cavity — skip void, capillaries, spores & halo
    if (n_lobes > 0u && d_body <= -aa) {
        const auto max_dim = max(bmax.x - bmin.x, bmax.y - bmin.y) * 0.72f;
        const auto light_c = bc - float2(max_dim * 0.16f, max_dim * 0.2f);
        const auto bd = clamp(length(p - light_c) / max(max_dim * 1.18f, 1.0f), 0.0f, 1.0f);
        auto flesh = mix(float3(0.357f, 0.059f, 0.059f), float3(0.196f, 0.027f, 0.035f), smoothstep(0.08f, 0.55f, bd));
        flesh = mix(flesh, float3(0.102f, 0.012f, 0.020f), smoothstep(0.55f, 1.0f, bd));

        const auto wall = smoothstep(-18.0f, 0.0f, d_body);
        flesh = mix(flesh, float3(0.176f, 0.024f, 0.027f), wall * 0.78f);
        const auto edge = smoothstep(-3.0f, 0.5f, d_body);
        flesh = mix(flesh, float3(0.118f, 0.012f, 0.016f), edge * 0.85f);
        return float4(flesh, 1.0f);
    }

    const auto center = float2(u.world_w * 0.5f, u.world_h * 0.48f);
    const auto max_r = length(float2(u.world_w, u.world_h)) * 0.64f;
    const auto pulse = sin(time * 1.15f) * 0.035f;
    const auto dist_n = clamp(length(p - center) / max(max_r, 1.0f), 0.0f, 1.0f);

    // Deep pitch-crimson abyssal void
    auto c0 = float3(0.102f, 0.020f, 0.012f); // #1a0503
    if (u.avg_infl > 0.2f) {
        c0 = float3((46.0f + min(u.avg_infl, 1.4f) * 28.0f) / 255.0f, 0.031f, 0.024f);
    }
    auto col = mix(c0, float3(0.067f, 0.012f, 0.008f), smoothstep(0.02f, 0.28f + pulse * 0.4f, dist_n));
    col = mix(col, float3(0.035f, 0.004f, 0.004f), smoothstep(0.28f, 0.62f, dist_n));
    col = mix(col, float3(0.020f, 0.004f, 0.004f), smoothstep(0.62f, 1.0f, dist_n));

    // Branching fiery orange-red capillary roots + amber pulses
    col = col + eval_capillary_roots(_ctx, p, time, u.avg_infl);

    // Drifting golden bokeh dust motes
    col = col + eval_bokeh_spores(p, time);

    if (n_lobes > 0u) {
        // Soft ambient radial halo behind the creature
        const auto br = max(max((bmax.x - bmin.x) * 0.85f, (bmax.y - bmin.y) * 0.85f), 200.0f) * (1.0f + sin(time * 2.1f) * 0.025f);
        const auto hd = clamp(length(p - bc) / br, 0.0f, 1.0f);
        const auto halo_col = select(
            float3(0.83f, mix(0.11f, 0.20f, u.avg_o2), mix(0.28f, 0.13f, u.avg_o2)),
            float3(1.0f, 0.376f, 0.14f),
            u.avg_infl > 0.2f
        );
        const auto halo_a = mix(0.24f, 0.0f, smoothstep(0.14f, 1.0f, hd));
        col = mix(col, halo_col, halo_a);

        // Soft ambient contact darkening around body + fused drips (no harsh shifted cutout)
        if (d_body > 0.0f && d_body < 44.0f) {
            const auto ao = 1.0f - smoothstep(0.0f, 44.0f, d_body);
            col = col * (1.0f - ao * ao * 0.42f);
        }

        // Anti-aliased outer body rim transition (-aa < d_body < 3.0)
        if (d_body < 3.0f) {
            const auto max_dim = max(bmax.x - bmin.x, bmax.y - bmin.y) * 0.72f;
            const auto light_c = bc - float2(max_dim * 0.16f, max_dim * 0.2f);
            const auto bd = clamp(length(p - light_c) / max(max_dim * 1.18f, 1.0f), 0.0f, 1.0f);
            auto flesh = mix(float3(0.357f, 0.059f, 0.059f), float3(0.196f, 0.027f, 0.035f), smoothstep(0.08f, 0.55f, bd));
            flesh = mix(flesh, float3(0.102f, 0.012f, 0.020f), smoothstep(0.55f, 1.0f, bd));

            const auto wall = smoothstep(-18.0f, 0.0f, d_body);
            flesh = mix(flesh, float3(0.176f, 0.024f, 0.027f), wall * 0.78f);
            const auto edge = smoothstep(-3.0f, 0.5f, d_body);
            flesh = mix(flesh, float3(0.118f, 0.012f, 0.016f), edge * 0.85f);

            const auto body_a = smoothstep(aa, -aa, d_body);
            col = mix(col, flesh, body_a);
        }
    }

    return float4(col, 1.0f);
}

struct VesselOut {
    float4 pos [[position]];
    float2 world_pos;
    uint v_idx [[flat]];
    float4 cp_r [[flat]]; // (cp.x, cp.y, r, h)
    float4 nrm_len [[flat]]; // (nrm.x, nrm.y, len, 0.0)
};

float2 vessel_cp(thread const ArenaCtx& _ctx, float2 p0, float2 p1, float h) {

    const auto d = p1 - p0;
    const auto len = max(length(d), 1e-4f);
    const auto n = float2(-d.y / len, d.x / len);
    const auto bend = (h - 0.5f) * min(len * 0.22f, 20.0f) + sin(_ctx.u->time_sec * 2.1f + h * TWO_PI) * 1.3f;
    return (p0 + p1) * 0.5f + n * bend;
}

vertex VesselOut vs_vessel(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    VesselOut out = {};
    out.v_idx = iid;
    out.cp_r = float4(0.0f);
    out.nrm_len = float4(0.0f);
    const auto o = iid * STRIDE_VESSEL;
    const auto p0 = float2(vessels[o], vessels[o + 1u]);
    const auto p1 = float2(vessels[o + 2u], vessels[o + 3u]);
    const auto diff = p1 - p0;
    const auto len = length(diff);
    if (len < 1.0f) {
        out.pos = float4(2.0f, 2.0f, 0.0f, 1.0f);
        out.world_pos = p0;
        return out;
    }

    const auto tdir = diff / len;
    const auto ndir = float2(-tdir.y, tdir.x);
    const auto base_r = max(vessels[o + 4u], 1.4f);
    const auto flow_pulse = vessels[o + 6u];
    const auto infl = vessels[o + 7u];
    const auto wound_sev = vessels[o + 9u];
    const auto flow_rate = clamp(vessels[o + 10u], 0.0f, 2.0f);
    const auto sev_code = vessels[o + 11u];
    const auto is_quarantine = sev_code >= 1.5f;
    const auto swell = 1.0f + select(0.0f, min(infl, 1.35f) * 0.42f, infl > 0.05f)
        + select(0.0f, flow_pulse * 0.07f, flow_rate > 0.15f && !is_quarantine);
    const auto r = max(1.2f, base_r * 0.78f * swell);
    const auto h = hash_pair(p0.x, p0.y, p1.x, p1.y);
    const auto cp = vessel_cp(_ctx, p0, p1, h);

    out.cp_r = float4(cp.x, cp.y, r, h);
    out.nrm_len = float4(ndir.x, ndir.y, len, 0.0f);

    // Tight oriented bounding quad aligned to vessel axis (slashes diagonal overdraw 3-4x)
    const auto bend = dot(cp - (p0 + p1) * 0.5f, ndir);
    const auto needs_wide = infl > 0.05f || sev_code >= 0.5f || wound_sev > 0.08f;
    const auto pad = select(max(r * 1.75f, 10.0f), max(r * 2.45f, 16.0f), needs_wide);
    const auto c = quad_corner(vid);
    const auto u_coord = mix(-pad, len + pad, c.x * 0.5f + 0.5f);
    const auto v_lo = min(0.0f, bend * 0.5f) - pad;
    const auto v_hi = max(0.0f, bend * 0.5f) + pad;
    const auto v_coord = mix(v_lo, v_hi, c.y * 0.5f + 0.5f);
    const auto wp = p0 + tdir * u_coord + ndir * v_coord;
    out.world_pos = wp;
    out.pos = world_to_ndc(_ctx, wp);
    return out;
}

float2 eval_vessel_dt(float2 p, float2 p0, float2 cp, float2 p1, bool severed) {

    if (!severed) {
        return sd_quad_bezier_t(p, p0, cp, p1);
    }
    // Split cleanly with a torn gap at t = 0.42 .. 0.58
    const auto a0 = p0;
    const auto acp = split_quad_cp(p0, cp, p1, 0.0f, 0.42f);
    const auto a1 = split_quad_p0(p0, cp, p1, 0.42f);
    const auto da = sd_quad_bezier_t(p, a0, acp, a1);

    const auto b0 = split_quad_p0(p0, cp, p1, 0.58f);
    const auto bcp = split_quad_cp(p0, cp, p1, 0.58f, 1.0f);
    const auto b1 = p1;
    const auto db = sd_quad_bezier_t(p, b0, bcp, b1);

    if (da.x <= db.x) {
        return float2(da.x, da.y * 0.42f);
    }
    return float2(db.x, 0.58f + db.y * 0.42f);
}

fragment float4 fs_vessel_wall(
    VesselOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto o = in.v_idx * STRIDE_VESSEL;
    const auto p0 = float2(vessels[o], vessels[o + 1u]);
    const auto p1 = float2(vessels[o + 2u], vessels[o + 3u]);
    const auto infl = vessels[o + 7u];
    const auto is_bridge = vessels[o + 8u] > 0.5f;
    const auto flow_rate = clamp(vessels[o + 10u], 0.0f, 2.0f);
    const auto sev_code = vessels[o + 11u];
    const auto is_severed = (sev_code > 0.5f) && (sev_code < 1.5f);
    const auto is_quarantine = sev_code >= 1.5f;

    const auto cp = in.cp_r.xy;
    const auto r = in.cp_r.z;
    const auto aa = world_pixel_size(_ctx) * 1.0f;

    auto accum = float4(0.0f);

    const auto dt = eval_vessel_dt(in.world_pos, p0, cp, p1, is_severed);
    const auto d = dt.x;
    const auto q_pt = eval_quad(p0, cp, p1, dt.y);

    // 1. Soft dark tissue-recess shadow (+1.8px Y) reusing single closest-point sample
    const auto ds = length((in.world_pos - float2(0.0f, 1.8f)) - q_pt);
    const auto sh_a = smoothstep(r * 1.55f + aa * 2.0f, r * 0.75f, ds) * 0.42f;
    accum = blend_over(accum, float4(0.07f, 0.008f, 0.016f, sh_a));

    // 2. Fiery orange inflammation glow
    if (infl > 0.05f) {
        const auto inf_a = clamp((infl - 0.05f) * 0.55f, 0.0f, 0.56f);
        const auto ga = smoothstep(r * 1.85f, r * 0.8f, d) * inf_a;
        accum = blend_over(accum, float4(1.0f, 0.463f, 0.11f, ga));
    }

    // 3. Subtle warm bridge glow
    if (is_bridge) {
        const auto ba = smoothstep(r * 1.32f, r * 0.8f, d) * 0.16f;
        accum = blend_over(accum, float4(1.0f, 0.68f, 0.45f, ba));
    }

    // 3b. Quarantine clot dam warm amber wall aura
    auto dam_bulge = 0.0f;
    if (is_quarantine) {
        const auto q_prog = clamp(vessels[o + 9u], 0.2f, 1.0f);
        const auto q_half = 0.20f * (0.5f + 0.5f * q_prog);
        const auto q_edge = abs(dt.y - 0.5f);
        const auto q_mask = 1.0f - smoothstep(q_half - 0.03f, q_half + 0.06f, q_edge);
        const auto q_glow = (1.0f - smoothstep(r * 0.72f, r * 2.15f, d)) * q_mask * (0.30f + 0.26f * q_prog);
        accum = blend_over(accum, float4(0.95f, 0.62f, 0.16f, q_glow));
        dam_bulge = r * 0.18f * q_mask;
    }

    // 4. Outer maroon muscular wall (diameter = r * 2.15 => radius = r * 1.075)
    const auto wall_col = select(
        select(float3(0.239f, 0.039f, 0.071f), float3(0.349f, 0.086f, 0.055f), infl > 0.35f),
        float3(0.137f, 0.031f, 0.055f),
        (flow_rate < 0.15f) || is_quarantine
    );
    const auto wall_r = r * 1.15f + dam_bulge;
    const auto wall_a = smoothstep(wall_r + aa, wall_r - aa, d);
    accum = blend_over(accum, float4(wall_col, wall_a));

    if (accum.a < 0.005f) {
        discard_fragment();
    }
    return accum;
}

fragment float4 fs_vessel_lumen(
    VesselOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto o = in.v_idx * STRIDE_VESSEL;
    const auto p0 = float2(vessels[o], vessels[o + 1u]);
    const auto p1 = float2(vessels[o + 2u], vessels[o + 3u]);
    const auto o2 = vessels[o + 5u];
    const auto flow_pulse = vessels[o + 6u];
    const auto infl = vessels[o + 7u];
    const auto wound_sev = vessels[o + 9u];
    const auto flow_rate = clamp(vessels[o + 10u], 0.0f, 2.0f);
    const auto sev_code = vessels[o + 11u];
    const auto is_severed = (sev_code > 0.5f) && (sev_code < 1.5f);
    const auto is_quarantine = sev_code >= 1.5f;

    const auto cp = in.cp_r.xy;
    const auto r = in.cp_r.z;
    const auto h = in.cp_r.w;
    const auto nrm = in.nrm_len.xy;
    const auto len = in.nrm_len.z;
    const auto aa = world_pixel_size(_ctx) * 1.0f;

    const auto dt = eval_vessel_dt(in.world_pos, p0, cp, p1, is_severed);
    const auto d = dt.x;
    const auto eff_flow = select(flow_rate, min(flow_rate, 0.08f), is_quarantine);
    auto lum_col = vessel_color(o2, infl, eff_flow);
    if (is_quarantine) {
        lum_col = mix(lum_col, float3(0.16f, 0.04f, 0.07f), 0.42f);
    }
    auto accum = float4(0.0f);

    // 1. Inner translucent blood lumen (radius = r * 0.72)
    const auto lum_r = r * 0.72f;
    const auto lum_a = smoothstep(lum_r + aa, lum_r - aa, d) * select(0.84f, 0.72f, eff_flow < 0.15f);
    accum = blend_over(accum, float4(lum_col, lum_a));

    // 2. Bright core highlight when flowing
    if (eff_flow >= 0.15f) {
        const auto hi_col = min(float3(1.0f), lum_col + float3(0.20f, 0.16f, 0.16f));
        const auto hi_a = smoothstep(max(0.5f, r * 0.31f) + aa, 0.0f, d) * 0.34f;
        accum = blend_over(accum, float4(hi_col, hi_a));
    }

    // 3. Wet sheen ridge reusing single closest-point sample (skip outside lumen)
    if (d <= lum_r + 1.0f) {
        const auto q_pt = eval_quad(p0, cp, p1, dt.y);
        const auto d_sheen = length((in.world_pos - nrm * (r * 0.28f)) - q_pt);
        const auto sheen_a = smoothstep(max(0.45f, r * 0.13f) + aa, 0.0f, d_sheen) * select(0.24f, 0.11f, is_quarantine);
        accum = blend_over(accum, float4(1.0f, 0.88f, 0.85f, sheen_a));
    }

    // 4. Traveling systolic pulse wave (stopped when stalled, severed, or quarantined)
    if (!is_severed && !is_quarantine && flow_rate >= 0.15f) {
        const auto pt = fract(u.time_sec * (0.65f * flow_rate + flow_pulse * 0.38f) + h);
        const auto pp = eval_quad(p0, cp, p1, pt);
        const auto pfade = sin(pt * PI);
        if (pfade > 0.12f) {
            const auto pr = max(2.6f, r * 1.15f);
            const auto pd = length(in.world_pos - pp);
            const auto pa = smoothstep(pr, 0.0f, pd) * pfade * (0.36f + flow_pulse * 0.22f);
            const auto pcol = mix(min(float3(1.0f), lum_col + float3(0.2f, 0.16f, 0.14f)), float3(1.0f, 0.93f, 0.88f), smoothstep(pr * 0.5f, 0.0f, pd));
            accum = blend_over(accum, float4(pcol, pa));
        }
    }

    // 5. Torn dark open cuffs & crimson rings when severed (1.0), or golden-amber fibrin clot dam when quarantined (2.0)
    if (is_severed) {
        const auto end_a = eval_quad(p0, cp, p1, 0.42f);
        const auto end_b = eval_quad(p0, cp, p1, 0.58f);
        const auto cuff_r = max(2.6f, r * 1.18f);
        const auto ring_r = max(2.2f, r * 0.92f);
        const auto de = min(length(in.world_pos - end_a), length(in.world_pos - end_b));
        const auto cuff_a = smoothstep(cuff_r + aa, cuff_r - aa, de);
        accum = blend_over(accum, float4(0.078f, 0.012f, 0.027f, cuff_a));
        const auto ring_a = smoothstep(1.3f + aa, 0.3f, abs(de - ring_r)) * 0.82f;
        accum = blend_over(accum, float4(1.0f, 0.267f, 0.298f, ring_a));
    } else if (is_quarantine) {
        const auto q_prog = clamp(wound_sev, 0.2f, 1.0f);
        const auto dam_scale = 0.5f + 0.5f * q_prog;
        const auto dam_half = 0.20f * dam_scale;
        const auto t_rel = (dt.y - 0.5f) / max(dam_half, 1e-4f);
        const auto c_pt = eval_quad(p0, cp, p1, dt.y);
        const auto tang = safe_normalize(2.0f * ((1.0f - dt.y) * (cp - p0) + dt.y * (p1 - cp)));
        const auto loc_n = float2(-tang.y, tang.x);
        const auto s_lat = dot(in.world_pos - c_pt, loc_n);

        const auto plug_r = r * (1.02f + 0.22f * q_prog) * (0.92f + 0.08f * sin(dt.y * 28.0f + h * TWO_PI));
        const auto end_round = sqrt(max(1.0f - clamp(t_rel * t_rel, 0.0f, 1.0f) * 0.65f, 0.15f));
        const auto plug_rad_here = plug_r * end_round;

        const auto d_plug_x = (abs(dt.y - 0.5f) - dam_half) * max(len, 1.0f);
        const auto d_plug_y = abs(s_lat) - plug_rad_here;
        const auto d_plug = length(max(float2(d_plug_x, d_plug_y), float2(0.0f))) + min(max(d_plug_x, d_plug_y), 0.0f);

        const auto q_uv = float2(t_rel * 3.8f + h * 11.3f, s_lat / max(r, 1.0f) * 2.2f);
        const auto edge_bump = (vnoise(q_uv * 2.1f + float2(h * 7.0f, 3.1f)) - 0.5f) * r * 0.20f;
        const auto d_plug_org = d_plug - edge_bump;

        const auto q_pulse = 0.84f + 0.16f * sin(u.time_sec * 3.2f + h * TWO_PI);

        // Warm amber sealing glow halo around the clot dam
        const auto halo_a = (1.0f - smoothstep(-r * 0.1f, r * 1.45f, d_plug_org)) * (0.28f + 0.24f * q_prog) * q_pulse;
        accum = blend_over(accum, float4(1.0f, 0.66f, 0.14f, halo_a));

        // Dense fibrous fibrin plug body with criss-cross woven strands
        const auto plug_a = 1.0f - smoothstep(-aa, aa, d_plug_org);
        if (plug_a > 0.004f) {
            const auto strand_p = float2((dt.y - 0.5f) * max(len, 16.0f) / max(r, 2.0f), s_lat / max(r, 2.0f));
            const auto sw = (vnoise(strand_p * 1.4f + float2(h * 13.7f, 4.2f)) - 0.5f) * 0.85f;
            const auto diag1 = abs(sin((strand_p.x * 2.6f + strand_p.y * 2.2f + sw) * PI));
            const auto diag2 = abs(sin((strand_p.x * 2.6f - strand_p.y * 2.2f - sw * 0.9f) * PI));
            const auto weave = abs(sin((strand_p.x * 1.7f + sin(strand_p.y * 2.0f) * 0.55f + h * 6.0f) * PI));
            const auto f1 = 1.0f - smoothstep(0.06f, 0.28f, diag1);
            const auto f2 = 1.0f - smoothstep(0.06f, 0.28f, diag2);
            const auto f3 = 1.0f - smoothstep(0.08f, 0.30f, weave);
            const auto strands = clamp(max(f1, f2) * 0.92f + f3 * 0.40f, 0.0f, 1.0f);
            const auto knots = smoothstep(0.28f, 0.72f, f1 * f2);

            const auto lat_norm = clamp(abs(s_lat) / max(plug_rad_here, 1e-4f), 0.0f, 1.0f);
            const auto edge_shade = 1.0f - smoothstep(0.45f, 1.0f, lat_norm) * 0.28f;
            const auto end_seam = 1.0f - smoothstep(0.78f, 1.0f, clamp(abs(t_rel), 0.0f, 1.0f));

            const auto base_dam = mix(float3(0.38f, 0.16f, 0.025f), float3(0.68f, 0.34f, 0.05f), end_seam * edge_shade);
            const auto hot_gold = mix(float3(1.0f, 0.82f, 0.28f), float3(1.0f, 0.95f, 0.68f), knots);
            auto dam_col = mix(base_dam, hot_gold, strands * (0.72f + 0.22f * q_pulse));

            // Warm golden-amber rim highlight along the sealed dam contour
            const auto rim_hi = (1.0f - smoothstep(0.0f, max(1.4f, r * 0.30f) + aa, abs(d_plug_org + max(0.8f, r * 0.14f)))) * (0.72f + 0.28f * q_pulse);
            dam_col = mix(dam_col, float3(1.0f, 0.88f, 0.42f), rim_hi * 0.78f);

            // Darkened wedge cuff right where the dam meets the stalled vessel ends
            const auto cuff_end = smoothstep(0.86f, 1.0f, clamp(abs(t_rel), 0.0f, 1.0f)) * 0.38f;
            dam_col = mix(dam_col, float3(0.24f, 0.09f, 0.02f), cuff_end);

            accum = blend_over(accum, float4(dam_col, plug_a));
        }
    } else if (wound_sev > 0.08f) {
        // Active wound bleed glow at midpoint
        const auto mp = eval_quad(p0, cp, p1, 0.5f);
        const auto wr = r * (1.1f + wound_sev * 1.0f);
        const auto wd = length(in.world_pos - mp);
        const auto wa = smoothstep(wr, 0.0f, wd) * clamp(wound_sev * 0.78f, 0.0f, 0.85f);
        accum = blend_over(accum, float4(1.0f, 0.165f, 0.212f, wa));
    }

    if (accum.a < 0.005f) {
        discard_fragment();
    }
    return accum;
}

struct OrganOut {
    float4 pos [[position]];
    float2 world_pos;
    uint o_idx [[flat]];
};

OrganOut vs_organ_kind(thread const ArenaCtx& _ctx, uint vid, uint iid, int target_kind) {

    OrganOut out = {};
    out.o_idx = iid;
    const auto o = iid * STRIDE_ORGAN;
    const auto kind = int(round(_ctx.organs[o + 3u]));
    if (kind != target_kind) {
        out.world_pos = float2(0.0f);
        out.pos = float4(2.0f, 2.0f, 0.0f, 1.0f);
        return out;
    }
    const auto ox = _ctx.organs[o];
    const auto oy = _ctx.organs[o + 1u];
    const auto r = max(_ctx.organs[o + 2u], 6.0f);
    const auto lobe_idx = int(round(_ctx.organs[o + 4u]));
    const auto extra0 = _ctx.organs[o + 10u];
    const auto extra1 = _ctx.organs[o + 11u];

    auto pad = r * 2.2f;
    if (kind == ORG_HEART) {
        const auto sc = clamp(extra0, 1.0f, 3.0f);
        pad = r * (2.30f + sc * 0.14f);
    } else if (kind == ORG_LUNG) {
        pad = r * 1.95f;
    } else if (kind == ORG_EYE) {
        pad = r * 2.45f;
    } else if (kind == ORG_MOUTH) {
        pad = r * 2.75f;
    } else if (kind == ORG_WOUND) {
        const auto hl = select(r * 1.25f, clamp(extra1, 10.0f, 34.0f), extra1 > 0.1f);
        pad = hl * 1.85f;
    }

    const auto sh = lobe_shudder(_ctx, lobe_idx, _ctx.u->time_sec);
    const auto wp = float2(ox, oy) + sh + quad_corner(vid) * (pad + 6.0f);
    out.world_pos = wp;
    out.pos = world_to_ndc(_ctx, wp);
    return out;
}

vertex OrganOut vs_organ_internal(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    return vs_organ_kind(_ctx, vid, iid, ORG_HEART);
}

vertex OrganOut vs_organ_lung(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    return vs_organ_kind(_ctx, vid, iid, ORG_LUNG);
}

vertex OrganOut vs_organ_wound(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    return vs_organ_kind(_ctx, vid, iid, ORG_WOUND);
}

vertex OrganOut vs_organ_mouth(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    return vs_organ_kind(_ctx, vid, iid, ORG_MOUTH);
}

vertex OrganOut vs_organ_eye(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    return vs_organ_kind(_ctx, vid, iid, ORG_EYE);
}

float2 eval_heart_bulge(float2 p, float r, float contract, float phase_rad, float shared_count, float alive) {

    const auto dist_c = length(p);
    const auto ang = atan2(p.y, p.x);
    const auto ripple_mask = smoothstep(r * 0.25f, r * 0.65f, dist_c);
    const auto ripple = (sin(ang * 3.0f + phase_rad) * 0.032f
        + cos(ang * 5.0f - phase_rad * 0.72f) * 0.018f) * r * alive * ripple_mask;

    // Systolic muscular bulge wave expands outward with val1; subtle peristaltic lag across chambers.
    const auto p_lag1 = 0.5f + 0.5f * sin(phase_rad - 0.85f);
    const auto p_lag2 = 0.5f + 0.5f * sin(phase_rad + 0.95f);
    const auto swell_main = float2(1.0f + contract * 0.19f, 1.0f + contract * 0.14f);
    const auto swell_sub = float2(
        1.0f + contract * 0.15f + p_lag1 * 0.035f * alive,
        1.0f + contract * 0.12f - p_lag1 * 0.020f * alive
    );
    const auto swell_tri = float2(
        1.0f + contract * 0.14f + p_lag2 * 0.032f * alive,
        1.0f + contract * 0.16f - p_lag2 * 0.018f * alive
    );
    const auto swell_mid = 1.0f + contract * 0.15f;

    if (shared_count < 1.5f) {
        // Solo: plump organic cardiac bulge with slight offset atrium lobe
        const auto d_belly = sd_ellipse_approx(p - float2(-r * 0.06f, r * 0.07f), float2(r * 0.80f, r * 0.68f) * swell_main);
        const auto d_atrium = sd_ellipse_approx(p - float2(r * 0.36f, -r * 0.28f), float2(r * 0.48f, r * 0.42f) * swell_sub);
        const auto d_root = sd_ellipse_approx(p - float2(-r * 0.46f, -r * 0.20f), float2(r * 0.30f, r * 0.26f) * swell_tri);
        const auto d12 = smin(d_belly, d_atrium, r * 0.42f);
        const auto d_all = smin(d12, d_root, r * 0.34f) - ripple;
        const auto gap = abs(d_belly - d_atrium);
        const auto sep = (1.0f - smoothstep(0.0f, r * 0.26f, gap)) * smoothstep(r * 0.04f, -r * 0.26f, d_all);
        return float2(d_all, sep * 0.72f);
    }

    if (shared_count < 2.5f) {
        // 2-way shared: fuller asymmetrical twin-chamber bulge
        const auto d_a = sd_ellipse_approx(p - float2(-r * 0.31f, r * 0.08f), float2(r * 0.72f, r * 0.63f) * swell_main);
        const auto d_b = sd_ellipse_approx(p - float2(r * 0.34f, -r * 0.10f), float2(r * 0.66f, r * 0.58f) * swell_sub);
        const auto d_mid = sd_ellipse_approx(p, float2(r * 0.52f, r * 0.48f) * swell_mid);
        const auto d_ab = smin(d_a, d_b, r * 0.38f);
        const auto d_all = smin(d_ab, d_mid, r * 0.34f) - ripple;
        const auto gap = abs(d_a - d_b);
        const auto sep = (1.0f - smoothstep(0.0f, r * 0.24f, gap)) * smoothstep(r * 0.04f, -r * 0.28f, d_all);
        return float2(d_all, sep * 0.88f);
    }

    // 3-way shared: massive triple-chamber pulsating cardiac hub
    const auto d_a = sd_ellipse_approx(p - float2(-r * 0.36f, -r * 0.24f), float2(r * 0.63f, r * 0.56f) * swell_main);
    const auto d_b = sd_ellipse_approx(p - float2(r * 0.38f, -r * 0.18f), float2(r * 0.59f, r * 0.53f) * swell_sub);
    const auto d_c = sd_ellipse_approx(p - float2(-r * 0.02f, r * 0.37f), float2(r * 0.65f, r * 0.56f) * swell_tri);
    const auto d_mid = sd_ellipse_approx(p, float2(r * 0.56f, r * 0.54f) * swell_mid);
    const auto k_tri = r * 0.36f;
    const auto d_ab = smin(d_a, d_b, k_tri);
    const auto d_abc = smin(d_ab, d_c, k_tri);
    const auto d_all = smin(d_abc, d_mid, r * 0.32f) - ripple;
    const auto min_g = min(abs(d_a - d_b), min(abs(d_b - d_c), abs(d_c - d_a)));
    const auto sep = (1.0f - smoothstep(0.0f, r * 0.22f, min_g)) * smoothstep(r * 0.04f, -r * 0.28f, d_all);
    return float2(d_all, sep * 0.92f);
}

float sd_heart(float2 p, float r, float contract, float phase_rad, float shared_count, float alive) {

    return eval_heart_bulge(p, r, contract, phase_rad, shared_count, alive).x;
}

fragment float4 fs_organ_internal(
    OrganOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto o = in.o_idx * STRIDE_ORGAN;
    const auto center = float2(organs[o], organs[o + 1u]);
    const auto r = max(organs[o + 2u], 8.0f);
    const auto kind = int(round(organs[o + 3u]));
    const auto lobe_idx = int(round(organs[o + 4u]));
    const auto phase = organs[o + 5u];
    const auto val0 = organs[o + 6u];
    const auto val1 = organs[o + 8u];
    const auto infl = clamp(organs[o + 9u], 0.0f, 1.5f);
    const auto is_dead = lobe_is_dead(_ctx, lobe_idx);
    const auto aa = world_pixel_size(_ctx) * 1.1f;

    if (kind == ORG_HEART) {
        const auto lp = in.world_pos - center;
        const auto bpm_norm = clamp(val0, 0.0f, 1.0f);
        const auto look_angle = organs[o + 7u];
        const auto shared_count = clamp(organs[o + 10u], 1.0f, 3.0f);
        const auto actual_bpm = organs[o + 11u];
        const auto is_stopped = (actual_bpm <= 0.5f) || is_dead;
        const auto alive = select(1.0f, 0.0f, is_stopped);
        const auto contract = select(clamp(val1, 0.0f, 1.0f), 0.0f, is_stopped);
        const auto phase_rad = phase * TWO_PI;

        const auto septic_t = select(0.0f, clamp((infl - 0.12f) / 0.88f, 0.0f, 1.0f), infl > 0.12f);
        const auto septic_active = (infl > 0.12f) && !is_stopped;
        const auto septic_pulse = 0.5f + 0.5f * sin(u.time_sec * (7.5f + septic_t * 6.0f) + phase_rad);
        const auto tremor_wave = sin(u.time_sec * 23.0f + phase * 17.3f) * 0.55f
            + sin(u.time_sec * 37.0f - phase * 9.1f) * 0.45f;
        const auto phase_eff = phase_rad + select(0.0f, tremor_wave * (0.28f + 0.52f * septic_t), septic_active);
        const auto tremor_off = select(
            float2(0.0f),
            float2(
                sin(u.time_sec * 31.0f + phase * 13.1f),
                cos(u.time_sec * 27.0f + phase * 7.9f)
            ) * (r * 0.026f * septic_t),
            septic_active
        );

        const auto tilt = look_angle + sin(phase_eff) * 0.025f * alive
            + select(0.0f, sin(u.time_sec * 29.0f + phase * 11.7f) * 0.032f * septic_t, septic_active);
        const auto rp = rot2(lp, -tilt) + tremor_off;

        const auto hs = eval_heart_bulge(rp, r, contract, phase_eff, shared_count, alive);
        const auto d_h = hs.x;
        const auto septum = hs.y;

        auto accum = float4(0.0f);

        // 1. Warm crimson-scarlet subsurface pulse halo (live only, driven by val1 + BPM)
        if (!is_stopped) {
            const auto glow_span = r * (0.90f + contract * 0.38f + bpm_norm * 0.08f);
            const auto gt = clamp(max(d_h, 0.0f) / max(glow_span, 1.0f), 0.0f, 1.0f);
            const auto gf = 1.0f - smoothstep(0.0f, 1.0f, gt);
            const auto ga = gf * gf * (0.28f + contract * 0.36f + infl * 0.12f);
            const auto gcol = mix(float3(0.92f, 0.14f, 0.18f), float3(1.0f, 0.36f, 0.16f), clamp(infl * 0.55f, 0.0f, 0.6f));
            accum = blend_over(accum, float4(gcol, ga));

            // Endocarditis: soft pulsing toxic lime-amber outer septic halo
            if (septic_t > 0.0f) {
                const auto sep_span = r * (0.95f + septic_t * 0.35f + septic_pulse * 0.14f);
                const auto st = clamp(max(d_h, 0.0f) / max(sep_span, 1.0f), 0.0f, 1.0f);
                const auto sf = 1.0f - smoothstep(0.0f, 1.0f, st);
                const auto sep_col = mix(float3(0.76f, 0.88f, 0.12f), float3(0.98f, 0.70f, 0.10f), 0.38f + 0.30f * septic_pulse);
                const auto sep_a = sf * sf * (0.28f + septic_t * 0.48f) * (0.72f + 0.28f * septic_pulse);
                accum = blend_over(accum, float4(sep_col, sep_a));
            }
        }

        // 2. Deep oxblood vascular root collar feathering smoothly around the perimeter
        const auto collar_w = r * (0.50f + (shared_count - 1.0f) * 0.10f + contract * 0.06f);
        const auto c_ang = atan2(rp.y, rp.x);
        const auto c_ribs = 0.86f + 0.14f * sin(c_ang * (8.0f + floor(shared_count + 0.5f) * 2.0f) + sin(d_h * 0.18f));
        const auto c_dist = max(d_h, 0.0f) / max(collar_w * c_ribs, 1.0f);
        if (c_dist < 1.0f) {
            const auto ca = pow(max(1.0f - c_dist, 0.0f), 1.65f) * select(0.80f, 0.64f, is_stopped);
            auto ccol = select(
                mix(float3(0.28f, 0.026f, 0.048f), float3(0.12f, 0.010f, 0.024f), smoothstep(0.0f, 0.72f, c_dist)),
                mix(float3(0.18f, 0.12f, 0.16f), float3(0.09f, 0.058f, 0.084f), smoothstep(0.0f, 0.72f, c_dist)),
                is_stopped
            );
            if (septic_active) {
                ccol = mix(ccol, float3(0.32f, 0.30f, 0.04f), septic_t * 0.42f * (1.0f - c_dist));
            }
            accum = blend_over(accum, float4(ccol, ca));
        }

        // 3. Organic wet 3D muscular bulge body
        if (d_h < aa * 1.5f) {
            const auto eps = max(1.0f, r * 0.055f);
            const auto gx = sd_heart(rp + float2(eps, 0.0f), r, contract, phase_eff, shared_count, alive)
                - sd_heart(rp - float2(eps, 0.0f), r, contract, phase_eff, shared_count, alive);
            const auto gy = sd_heart(rp + float2(0.0f, eps), r, contract, phase_eff, shared_count, alive)
                - sd_heart(rp - float2(0.0f, eps), r, contract, phase_eff, shared_count, alive);
            const auto n2 = safe_normalize(float2(gx, gy));

            const auto depth = max(-d_h, 0.0f);
            const auto dome_depth = r * (0.64f + (shared_count - 1.0f) * 0.08f + contract * 0.08f);
            const auto h_raw = sqrt(clamp(depth / max(dome_depth, 1.0f), 0.0f, 1.0f));
            const auto h_dome = max(0.04f, h_raw - septum * 0.24f);
            const auto slope = clamp((1.0f - h_raw * 0.68f) * 1.28f, 0.12f, 1.50f);

            // Curved procedural myocardial fiber striation ripples
            const auto np = rp / max(r, 1.0f);
            const auto nrad = length(np);
            const auto nang = atan2(np.y, np.x);
            const auto warp_n = vnoise(np * 3.1f + float2(2.7f, 5.4f)) - 0.5f;
            const auto f_coord = nrad * 9.5f + sin(nang * 2.0f + np.x * 1.6f - np.y * 1.2f) * 1.35f + warp_n * 1.1f - contract * 0.28f * alive;
            const auto stria_a = sin(f_coord * PI);
            const auto stria_b = sin((f_coord * 2.15f + nang * 2.0f) * PI);
            const auto stria = stria_a * 0.68f + stria_b * 0.32f;
            const auto stria_slope = cos(f_coord * PI) * 0.16f;
            const auto tang = float2(-n2.y, n2.x);
            const auto fiber_n = n2 * stria_slope + tang * (stria_b * 0.055f);
            const auto n3 = safe_normalize3(float3(n2 * slope + fiber_n * smoothstep(0.0f, 0.35f, h_raw), max(h_dome, 0.16f)));

            const auto view = float3(0.0f, 0.0f, 1.0f);
            const auto l_dir = safe_normalize3(float3(-0.42f, -0.56f, 0.71f));
            const auto l_rim = safe_normalize3(float3(0.56f, 0.44f, 0.70f));
            const auto ndotl = clamp(dot(n3, l_dir) * 0.65f + 0.35f, 0.0f, 1.0f);
            const auto ndotv = clamp(dot(n3, view), 0.0f, 1.0f);
            const auto fresnel = pow(max(1.0f - ndotv, 0.0f), 2.5f);
            const auto h1 = safe_normalize3(l_dir + view);
            const auto h2 = safe_normalize3(l_rim + view);
            const auto ndoth1 = clamp(dot(n3, h1), 0.0f, 1.0f);
            const auto ndoth2 = clamp(dot(n3, h2), 0.0f, 1.0f);

            auto hcol = float3(0.0f);
            if (is_stopped) {
                // Cold still necrotic ash-plum tint when actual_bpm <= 0.5 or lobe is dead
                hcol = mix(float3(0.115f, 0.075f, 0.108f), float3(0.255f, 0.185f, 0.240f), smoothstep(0.0f, 0.58f, ndotl * h_dome + 0.14f));
                hcol = mix(hcol, float3(0.395f, 0.310f, 0.365f), smoothstep(0.56f, 0.98f, ndotl * h_dome + 0.12f) * 0.65f);
                hcol = hcol * (0.90f + stria * 0.08f);
                hcol = mix(hcol, float3(0.085f, 0.055f, 0.082f), septum * 0.60f);
                // Muted cold sheen
                const auto cold_spec = pow(max(ndoth1, 0.0f), 18.0f) * 0.16f;
                hcol = mix(hcol, float3(0.68f, 0.62f, 0.70f), cold_spec);
                const auto rim = smoothstep(-2.4f, 0.3f, d_h);
                hcol = mix(hcol, float3(0.075f, 0.048f, 0.072f), rim * 0.72f);
            } else {
                // Deep oxblood -> arterial crimson -> warm scarlet crown
                const auto shade = clamp(ndotl * (0.58f + 0.42f * h_dome), 0.0f, 1.0f);
                hcol = mix(float3(0.20f, 0.016f, 0.042f), float3(0.68f, 0.062f, 0.118f), smoothstep(0.0f, 0.52f, shade));
                hcol = mix(hcol, float3(0.96f, 0.22f, 0.21f), smoothstep(0.50f, 0.96f, shade) * 0.78f);

                // Muscle fiber striation contrast (deep venous troughs vs bright arterial ridges)
                hcol = mix(hcol * float3(0.76f, 0.68f, 0.74f), min(float3(1.0f), hcol * float3(1.14f, 1.08f, 1.04f)), clamp(stria * 0.5f + 0.5f, 0.0f, 1.0f));

                // Inter-chamber muscular septum fold
                hcol = mix(hcol, float3(0.14f, 0.010f, 0.028f), septum * 0.62f);

                // Warm crimson-scarlet subsurface glow pulsing brighter on peak systole (val1)
                const auto sss_peak = pow(clamp(h_dome, 0.0f, 1.0f), 1.35f) * (0.18f + contract * 0.68f);
                const auto sss_col = mix(float3(1.0f, 0.25f, 0.22f), float3(1.0f, 0.46f, 0.18f), clamp(infl * 0.55f, 0.0f, 0.65f));
                hcol = mix(hcol, sss_col, clamp(sss_peak * 0.56f, 0.0f, 0.62f));

                // Endocarditis: pulsing toxic lime-amber septic mottling creeping across the myocardium
                if (septic_t > 0.0f) {
                    const auto mot_p = np * 3.4f + float2(phase * 3.7f, -phase * 2.1f);
                    const auto mot_n = fbm2(mot_p + float2(sin(u.time_sec * 1.6f) * 0.25f, cos(u.time_sec * 1.3f) * 0.25f));
                    const auto mot_n2 = vnoise(np * 6.8f - float2(u.time_sec * 0.9f, u.time_sec * 0.7f));
                    const auto creep = smoothstep(0.68f - septic_t * 0.34f, 0.88f - septic_t * 0.26f, mot_n * 0.74f + mot_n2 * 0.26f);
                    const auto vein_mottle = (1.0f - smoothstep(0.0f, 0.14f, abs(mot_n - 0.52f))) * septic_t * 0.58f;
                    const auto sep_mask = clamp(max(creep, vein_mottle) * (0.55f + 0.45f * septic_t) * (0.72f + 0.28f * septic_pulse), 0.0f, 0.92f);
                    const auto sep_lime = float3(0.56f, 0.94f, 0.14f);
                    const auto sep_amber = float3(0.98f, 0.68f, 0.10f);
                    const auto sep_surf = mix(sep_amber, sep_lime, smoothstep(0.32f, 0.78f, mot_n2));
                    hcol = mix(hcol, sep_surf, sep_mask * 0.84f);
                    const auto sep_rim_dark = smoothstep(0.45f - septic_t * 0.25f, 0.68f - septic_t * 0.34f, mot_n) * (1.0f - creep);
                    hcol = mix(hcol, float3(0.18f, 0.22f, 0.04f), sep_rim_dark * septic_t * 0.36f);
                }

                // Crisp wet Blinn-Phong specular catchlights wrapped over muscle ripples
                const auto spec_broad = pow(max(ndoth1, 0.0f), 14.0f) * 0.30f;
                const auto spec_sharp = pow(max(ndoth1, 0.0f), 58.0f) * 0.78f;
                const auto spec_back = pow(max(ndoth2, 0.0f), 20.0f) * 0.18f;
                const auto spec_a = clamp(spec_broad + spec_sharp + spec_back, 0.0f, 0.92f);
                hcol = mix(hcol, float3(1.0f, 0.90f, 0.87f), spec_a);

                // Wet Fresnel scarlet rim inside edge + dark oxblood contact lip
                hcol = mix(hcol, float3(0.98f, 0.34f, 0.28f), fresnel * smoothstep(-r * 0.38f, -0.5f, d_h) * (0.26f + contract * 0.22f));
                const auto rim = smoothstep(-2.4f, 0.3f, d_h);
                hcol = mix(hcol, float3(0.14f, 0.012f, 0.032f), rim * 0.70f);
            }

            accum = blend_over(accum, float4(hcol, smoothstep(aa * 1.1f, -aa * 1.1f, d_h)));
        }
        if (accum.a < 0.005f) { discard_fragment(); }
        return accum;
    }

    discard_fragment();
    return float4(0.0f);
}

fragment float4 fs_organ_lung(
    OrganOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto o = in.o_idx * STRIDE_ORGAN;
    const auto kind = int(round(organs[o + 3u]));
    if (kind != ORG_LUNG) {
        discard_fragment();
    }
    const auto lobe_idx = int(round(organs[o + 4u]));
    const auto center = float2(organs[o], organs[o + 1u]) + lobe_shudder(_ctx, lobe_idx, u.time_sec);
    const auto r = max(organs[o + 2u], 8.0f);
    const auto phase = organs[o + 5u];
    const auto val0 = organs[o + 6u];
    const auto val1 = organs[o + 8u];
    const auto is_dead = lobe_is_dead(_ctx, lobe_idx);
    const auto aa = world_pixel_size(_ctx) * 1.1f;

    const auto lp = in.world_pos - center;
    const auto dilation = select(clamp(val0, 0.0f, 1.3f), 0.0f, is_dead);
    const auto pinched = val1 > 0.5f;
    auto accum = float4(0.0f);
    const auto ld = length(lp);

    if (!is_dead) {
        if (!pinched) {
            const auto mr = r * (1.2f + dilation * 0.45f);
            const auto ma = smoothstep(mr, r * 0.35f, ld) * (0.08f + dilation * 0.14f);
            accum = blend_over(accum, float4(0.43f, 0.894f, 0.98f, ma));
        } else {
            const auto ring_r = r * 1.18f;
            const auto ang = atan2(lp.y, lp.x);
            const auto dash = step(0.0f, sin(ang * 10.0f));
            const auto ra = smoothstep(1.5f + aa, 0.2f, abs(ld - ring_r)) * dash * 0.55f;
            accum = blend_over(accum, float4(0.349f, 0.89f, 0.96f, ra));
        }
    }

    const auto er = float2(
        r * select(0.94f + dilation * 0.12f, 0.86f, is_dead),
        r * select(0.86f + dilation * 0.10f, 0.78f, is_dead)
    );
    const auto d_out = sd_ellipse_approx(lp, er);
    if (d_out < aa * 2.0f) {
        const auto g = clamp(length(lp - float2(-r * 0.2f, -r * 0.2f)) / (r * 1.05f), 0.0f, 1.0f);
        auto lcol = select(
            mix(float3(0.784f, 0.294f, 0.361f), float3(0.478f, 0.098f, 0.165f), smoothstep(0.15f, 0.68f, g)),
            mix(float3(0.353f, 0.290f, 0.322f), float3(0.212f, 0.169f, 0.196f), smoothstep(0.15f, 0.68f, g)),
            is_dead
        );
        lcol = mix(lcol, select(float3(0.212f, 0.027f, 0.067f), float3(0.102f, 0.075f, 0.094f), is_dead), smoothstep(0.68f, 1.0f, g));

        // Recessed central bronchus hole
        const auto hole_s = select(select(0.46f + dilation * 0.30f, 0.24f, pinched), 0.28f, is_dead);
        const auto hr = float2(r * hole_s * 1.04f, r * hole_s * select(0.90f, 0.42f, pinched || is_dead));
        const auto d_hole = sd_ellipse_approx(lp, hr);
        if (d_hole < 1.5f) {
            const auto hg = clamp(length(lp / max(hr * 1.15f, float2(1.0f))), 0.0f, 1.0f);
            auto hcol = mix(float3(0.035f, 0.004f, 0.020f), select(float3(0.133f, 0.024f, 0.059f), float3(0.11f, 0.086f, 0.106f), is_dead), smoothstep(0.0f, 0.72f, hg));
            hcol = mix(hcol, select(float3(0.345f, 0.067f, 0.122f), float3(0.212f, 0.165f, 0.192f), is_dead), smoothstep(0.72f, 1.0f, hg));
            if (!pinched && !is_dead) {
                const auto ring_wave = sin(hg * 18.0f - phase) * 0.5f + 0.5f;
                hcol = mix(hcol, float3(0.67f, 0.36f, 0.42f), smoothstep(0.84f, 0.98f, ring_wave) * 0.28f);
            }
            lcol = mix(lcol, hcol, smoothstep(1.2f, -0.5f, d_hole));
        }

        // Crisp top cyan O2 rim arc when open
        if (!pinched && !is_dead) {
            const auto ang = atan2(lp.y, lp.x);
            const auto arc_m = smoothstep(-PI * 0.85f, -PI * 0.68f, ang) * smoothstep(-PI * 0.1f, -PI * 0.25f, ang);
            const auto arc_d = abs(ld - r * (0.88f + dilation * 0.08f));
            lcol = mix(lcol, float3(0.71f, 0.94f, 1.0f), smoothstep(1.5f, 0.0f, arc_d) * arc_m * 0.4f);
        }

        accum = blend_over(accum, float4(lcol, smoothstep(aa, -aa, d_out)));
    }

    // Pinched X marker
    if (pinched) {
        const auto s = r * 0.52f;
        const auto d1 = sd_segment_t(lp, float2(-s, -s * 0.75f), float2(s, s * 0.75f)).x;
        const auto d2 = sd_segment_t(lp, float2(s, -s * 0.75f), float2(-s, s * 0.75f)).x;
        const auto dx = min(d1, d2);
        accum = blend_over(accum, float4(0.078f, 0.016f, 0.031f, smoothstep(3.0f + aa, 2.2f, dx) * 0.85f));
        const auto xcol = select(float3(0.451f, 0.925f, 1.0f), float3(0.435f, 0.545f, 0.573f), is_dead);
        accum = blend_over(accum, float4(xcol, smoothstep(1.4f + aa, 0.7f, dx)));
    }

    if (accum.a < 0.005f) { discard_fragment(); }
    return accum;
}

fragment float4 fs_organ_wound(
    OrganOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto o = in.o_idx * STRIDE_ORGAN;
    const auto kind = int(round(organs[o + 3u]));
    if (kind != ORG_WOUND) {
        discard_fragment();
    }
    const auto center = float2(organs[o], organs[o + 1u]);
    const auto r = max(organs[o + 2u], 6.0f);
    const auto phase = organs[o + 5u];
    const auto clot = clamp(organs[o + 6u], 0.0f, 1.0f);
    const auto look_ang = organs[o + 7u];
    const auto bleed = clamp(organs[o + 8u], 0.0f, 1.0f);
    const auto raw_ang = organs[o + 10u];
    const auto raw_hl = organs[o + 11u];
    const auto angle = select(select(phase, look_ang, abs(look_ang) > 1e-4f), raw_ang, raw_hl > 0.1f);
    const auto half_l = select(r * 1.25f, clamp(raw_hl, 10.0f, 34.0f), raw_hl > 0.1f);
    const auto aa = world_pixel_size(_ctx) * 1.0f;

    const auto lp = rot2(in.world_pos - center, -angle);
    auto accum = float4(0.0f);

    // 1. Glowing crimson ooze halo
    const auto ooze = (1.0f - clot * 0.62f) * (0.45f + bleed * 0.55f);
    const auto hd = length(lp / float2(half_l * 1.42f, half_l * 0.85f));
    const auto ha = smoothstep(1.0f, 0.08f, hd) * 0.52f * ooze;
    accum = blend_over(accum, float4(0.855f, 0.086f, 0.125f, ha));

    // 2. Jagged wound lip & dark torn slit
    const auto open_amt = 1.0f - clot * 0.72f;
    const auto pulse = select(0.0f, sin(u.time_sec * 6.5f + phase) * 0.55f * bleed, bleed > 0.1f);
    const auto tear_w = max(1.8f, r * 0.44f * open_amt + pulse);
    const auto u_x = clamp(lp.x / max(half_l, 1.0f), -1.0f, 1.0f);
    const auto taper = max(0.0f, 1.0f - u_x * u_x);
    const auto jag = sin(phase * 13.7f + lp.x * 0.42f) * tear_w * 0.24f * taper;
    const auto outer_hw = tear_w * 1.18f * sqrt(taper);
    const auto inner_hw = tear_w * 0.84f * sqrt(taper);

    if (abs(lp.x) < half_l * 1.08f) {
        const auto d_lip = abs(lp.y - jag) - outer_hw;
        accum = blend_over(accum, float4(0.769f, 0.204f, 0.188f, smoothstep(aa, -aa, d_lip) * 0.55f * (1.0f - clot * 0.45f)));

        const auto d_slit = abs(lp.y - jag) - inner_hw;
        const auto slit_a = smoothstep(aa, -aa, d_slit);
        accum = blend_over(accum, float4(0.094f, 0.008f, 0.020f, slit_a));

        // Wet crimson blood pool inside unclotted slit
        if (clot < 0.85f) {
            const auto pool_d = length((lp - float2(0.0f, tear_w * 0.12f)) / float2(half_l * 0.68f, max(1.4f, tear_w * 0.48f)));
            const auto pool_a = smoothstep(1.0f, 0.65f, pool_d) * (1.0f - clot / 0.85f) * (0.55f + bleed * 0.45f);
            accum = blend_over(accum, float4(0.824f, 0.071f, 0.110f, pool_a * slit_a));
        }

        // Rim glow / crusted edge
        const auto edge_col = select(float3(1.0f, 0.243f, 0.259f), float3(0.706f, 0.376f, 0.141f), clot > 0.7f);
        const auto edge_a = smoothstep(1.1f + aa, 0.2f, abs(d_slit)) * 0.82f;
        accum = blend_over(accum, float4(edge_col, edge_a));
    }

    // 3. Golden fibrin cross-stitches when clotting
    if (clot > 0.05f) {
        const auto stitches = 4 + int(clot * 4.0f);
        const auto sy = max(2.2f, tear_w * 0.95f);
        auto min_sd = 1e9f;
        for (auto k = 0; k < 8; k = k + 1) {
            if (k >= stitches) {
                break;
            }
            const auto uf = (float(k) + 0.5f) / float(stitches);
            const auto sx = mix(-half_l * 0.74f, half_l * 0.74f, uf);
            const auto tilt = select(-2.6f, 2.6f, (k % 2) == 0);
            const auto d_st = sd_segment_t(lp, float2(sx - tilt, -sy), float2(sx + tilt, sy)).x;
            min_sd = min(min_sd, d_st);
        }
        const auto st_a = smoothstep(0.95f + aa, 0.35f, min_sd) * clamp(clot * 0.95f, 0.0f, 0.95f) * 0.84f;
        accum = blend_over(accum, float4(1.0f, 0.839f, 0.376f, st_a));
    }

    if (accum.a < 0.005f) { discard_fragment(); }
    return accum;
}

float surface_feature_alpha(thread const ArenaCtx& _ctx) {

    return clamp(_ctx.u->skin_opacity / 0.48f, 0.0f, 1.0f);
}

fragment float4 fs_organ_mouth(
    OrganOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto o = in.o_idx * STRIDE_ORGAN;
    const auto kind = int(round(organs[o + 3u]));
    if (kind != ORG_MOUTH) {
        discard_fragment();
    }
    const auto face_alpha = surface_feature_alpha(_ctx);
    if (face_alpha < 0.005f) {
        discard_fragment();
    }
    const auto lobe_idx = int(round(organs[o + 4u]));
    const auto is_dead = lobe_is_dead(_ctx, lobe_idx);
    const auto sh = lobe_shudder(_ctx, lobe_idx, u.time_sec);
    const auto center = float2(organs[o], organs[o + 1u]) + sh;
    const auto r = max(organs[o + 2u], 8.0f);
    const auto mood = select(clamp(organs[o + 6u], -1.0f, 1.0f), -0.95f, is_dead);
    const auto distress = select(clamp(organs[o + 7u], 0.0f, 1.0f), 0.0f, is_dead);
    const auto open_in = clamp(organs[o + 8u], 0.0f, 1.0f);
    const auto style = int(round(clamp(organs[o + 10u], 0.0f, 5.0f)));
    const auto tilt = clamp(organs[o + 11u], -0.45f, 0.45f);
    const auto n_lobes = uint(max(u.lobe_count, 0.0f));
    const auto lo2 = select(0.9f, lobes[uint(max(lobe_idx, 0)) * STRIDE_LOBE + 4u], lobe_idx >= 0 && uint(lobe_idx) < n_lobes);
    const auto aa = world_pixel_size(_ctx) * 1.0f;

    // Expression blend weights (alive only)
    const auto wince = select(smoothstep(0.14f, 0.34f, distress) * (1.0f - smoothstep(0.42f, 0.62f, distress)), 0.0f, is_dead);
    const auto cry = select(smoothstep(0.40f, 0.64f, distress), 0.0f, is_dead);
    const auto scream = select(smoothstep(0.72f, 0.92f, distress), 0.0f, is_dead);
    const auto gasp = select(smoothstep(0.50f, 0.25f, lo2) * (1.0f - cry), 0.0f, is_dead);

    // High-frequency jaw/lip quiver when crying or screaming
    const auto quiver_amp = r * (0.04f * cry + 0.06f * scream);
    const auto quiver = float2(
        sin(u.time_sec * 36.0f + float(lobe_idx) * 2.7f),
        cos(u.time_sec * 41.0f + float(lobe_idx) * 1.9f)
    ) * quiver_amp;

    const auto lp = rot2(in.world_pos - center - quiver, -tilt);
    const auto up_col = select(float3(0.424f, 0.051f, 0.106f), float3(0.282f, 0.208f, 0.247f), is_dead);
    const auto low_col = select(mix(float3(1.0f, 0.596f, 0.588f), float3(0.96f, 0.88f, 0.92f), cry * 0.45f), float3(0.58f, 0.502f, 0.549f), is_dead);
    const auto low_op = select(0.48f + cry * 0.32f, 0.28f, is_dead);
    const auto cavity_col = select(mix(float3(0.078f, 0.008f, 0.031f), float3(0.042f, 0.002f, 0.015f), scream), float3(0.078f, 0.008f, 0.031f), is_dead);
    const auto tongue_col = float3(0.54f, 0.098f, 0.165f);
    auto accum = float4(0.0f);

    // Hypoxic gasp O-shape
    if (!is_dead && gasp > 0.22f) {
        const auto g_pulse = 0.72f + open_in * 0.48f;
        const auto rx = r * (0.44f + gasp * 0.18f) * g_pulse;
        const auto ry = r * (0.58f + gasp * 0.36f) * g_pulse;
        const auto d_g = sd_ellipse_approx(lp, float2(rx, ry));
        if (d_g > r * 1.35f) { discard_fragment(); }
        const auto cav_a = smoothstep(aa, -aa, d_g);
        if (cav_a > 0.005f) {
            auto ccol = cavity_col;
            const auto td = length((lp - float2(0.0f, ry * 0.42f)) / float2(max(rx * 0.72f, 1.0f), max(ry * 0.42f, 1.0f)));
            ccol = mix(ccol, tongue_col, smoothstep(1.0f, 0.35f, td) * 0.78f);
            accum = blend_over(accum, float4(ccol, cav_a));
        }
        const auto rim_hw = max(1.3f, r * 0.09f);
        accum = blend_over(accum, float4(up_col, smoothstep(rim_hw + aa, rim_hw * 0.25f, abs(d_g))));
        if (accum.a < 0.005f) { discard_fragment(); }
        return float4(accum.rgb, accum.a * face_alpha);
    }

    // Style 3: small round "o" pout (calm only; crying/screaming fall through so every lobe expresses distress)
    if (!is_dead && style == 3 && distress < 0.35f && gasp < 0.35f) {
        const auto rx = r * (0.34f + open_in * 0.14f);
        const auto ry = r * (0.30f + open_in * 0.24f + (1.0f - mood) * 0.05f);
        const auto d_o = sd_ellipse_approx(lp, float2(rx, ry));
        if (d_o > r * 0.85f) {
            discard_fragment();
        }
        const auto cav_a = smoothstep(aa, -aa, d_o);
        if (cav_a > 0.005f) {
            auto ccol = cavity_col;
            const auto td = length((lp - float2(0.0f, ry * 0.34f)) / float2(max(rx * 0.65f, 1.0f), max(ry * 0.45f, 1.0f)));
            ccol = mix(ccol, tongue_col, smoothstep(1.0f, 0.4f, td) * 0.72f);
            accum = blend_over(accum, float4(ccol, cav_a));
        }
        const auto rim_hw = max(1.2f, r * 0.085f);
        accum = blend_over(accum, float4(up_col, smoothstep(rim_hw + aa, rim_hw * 0.25f, abs(d_o))));
        const auto sheen_m = smoothstep(0.0f, ry * 0.7f, lp.y) * smoothstep(rx * 0.85f, rx * 0.2f, abs(lp.x));
        accum = blend_over(accum, float4(low_col, smoothstep(max(0.8f, r * 0.055f) + aa, 0.15f, abs(d_o - 1.1f)) * sheen_m * low_op));
        if (accum.a < 0.005f) { discard_fragment(); }
        return float4(accum.rgb, accum.a * face_alpha);
    }

    // Style 5: shy off-center smirk (re-centers when crying/screaming)
    const auto mp = select(lp, lp - float2(r * 0.22f * (1.0f - cry), r * 0.04f * (1.0f - cry)), !is_dead && style == 5);
    auto w = r * mix(0.95f, 1.42f, (mood + 1.0f) * 0.5f);
    if (!is_dead) {
        if (style == 1) {
            w = w * 1.08f;
        } else if (style == 2) {
            w = w * 0.96f;
        } else if (style == 4) {
            w = w * 1.14f;
        } else if (style == 5) {
            w = w * mix(0.70f, 1.05f, cry);
        }
        w = w * (1.0f + wince * 0.18f + cry * 0.10f + scream * 0.06f);
    }

    const auto curve = select(mood * r * 0.52f, -r * 0.46f, is_dead);
    auto open_base = select(
        mix(r * 0.54f, r * 0.12f, smoothstep(-0.8f, 0.4f, mood)) + sin(u.time_sec * 2.8f) * 0.8f,
        r * 0.34f,
        is_dead
    );
    if (!is_dead) {
        if (style == 0 || style == 5) {
            open_base = open_base * 0.62f;
        } else if (style == 1) {
            open_base = max(open_base, r * 0.26f);
        } else if (style == 2) {
            open_base = min(open_base * 0.38f, r * 0.16f);
        } else if (style == 4) {
            open_base = max(open_base, r * 0.42f);
        }
        open_base = mix(open_base, r * 0.28f, wince);
    }
    auto open_h = max(open_base, open_in * r * 0.55f);
    if (!is_dead) {
        open_h = mix(open_h, max(open_h, r * (0.64f + open_in * 0.36f)), cry);
        open_h = mix(open_h, r * (1.12f + open_in * 0.34f), scream);
    }

    if (abs(mp.x) > w + 10.0f || abs(mp.y) > r * 2.45f) {
        discard_fragment();
    }

    const auto nx = clamp(mp.x / max(w, 1.0f), -1.0f, 1.0f);
    const auto arch = 1.0f - nx * nx;
    auto y_top = mix(-curve * 0.25f, curve * 0.5f - open_h * 0.225f, arch);
    auto y_bot = mix(-curve * 0.25f, curve * 0.5f + open_h * 0.575f, arch);

    if (!is_dead) {
        const auto calm_w = 1.0f - cry;
        if (style == 0) {
            // Asymmetric smirk: lifted right corner
            const auto lift = (-nx * r * 0.16f - max(nx, 0.0f) * r * 0.10f) * calm_w;
            y_top = y_top + lift;
            y_bot = y_bot + lift;
        } else if (style == 1) {
            // Crooked grin: pronounced diagonal slant
            const auto slant = -nx * r * 0.22f * calm_w;
            y_top = y_top + slant;
            y_bot = y_bot + slant;
        } else if (style == 2) {
            // Wavy squiggle line
            const auto wave = sin(nx * PI * 2.5f + u.time_sec * 1.1f) * r * 0.16f * (1.0f - nx * nx * 0.3f);
            const auto center_y = curve * 0.22f * arch + wave;
            y_top = mix(y_top, center_y - open_h * 0.35f, calm_w);
            y_bot = mix(y_bot, center_y + open_h * 0.35f, calm_w);
        } else if (style == 4) {
            // Wide toothy grin: flatter top edge for tooth row
            y_top = mix(y_top, mix(-curve * 0.12f, curve * 0.18f - open_h * 0.36f, arch), calm_w);
            y_bot = mix(y_bot, mix(-curve * 0.12f, curve * 0.36f + open_h * 0.62f, arch), calm_w);
        } else if (style == 5) {
            // Shy smirk: delicate curved-up outer tip
            const auto coy = -max(nx, 0.0f) * max(nx, 0.0f) * r * 0.22f * calm_w;
            y_top = y_top + coy;
            y_bot = y_bot + coy;
        }

        // Wince / clenched grimace tension
        if (wince > 0.01f) {
            const auto tension = sin(nx * PI * 3.0f) * r * 0.08f * wince;
            y_top = y_top + tension;
            y_bot = y_bot + tension * 0.7f;
        }

        // Crying / sobbing: deep drooping corners + trembling lower lip
        if (cry > 0.01f) {
            const auto cry_top = mix(r * 0.36f, -r * 0.32f - open_h * 0.18f, arch);
            const auto lip_tremble = sin(u.time_sec * 22.0f + nx * 6.0f + float(lobe_idx)) * r * 0.07f * cry;
            const auto cry_bot = mix(r * 0.44f, -r * 0.12f + open_h * 0.72f, arch) + lip_tremble;
            y_top = mix(y_top, cry_top, cry);
            y_bot = mix(y_bot, cry_bot, cry);
        }

        // Full agony scream: tall gaping oval jaw cavern
        if (scream > 0.01f) {
            const auto ov = sqrt(max(1.0f - nx * nx * 0.92f, 0.0f));
            const auto sc_top = -open_h * 0.46f * ov + r * 0.06f;
            const auto sc_bot = open_h * 0.54f * ov + r * 0.06f;
            y_top = mix(y_top, sc_top, scream);
            y_bot = mix(y_bot, sc_bot, scream);
        }
    }

    const auto y_lo = min(y_top, y_bot);
    const auto y_hi = max(y_top, y_bot);
    const auto inside_x = step(abs(mp.x), w);
    const auto d_cav = max(abs(mp.x) - w, max(y_lo - mp.y, mp.y - y_hi));

    const auto cav_a = smoothstep(aa, -aa, d_cav);
    if (cav_a > 0.005f) {
        auto ccol = cavity_col;
        // Deep throat darkening on full scream
        if (!is_dead && scream > 0.05f) {
            const auto throat = length(mp / float2(max(w * 0.52f, 1.0f), max(open_h * 0.42f, 1.0f)));
            ccol = mix(float3(0.024f, 0.0f, 0.008f), ccol, smoothstep(0.15f, 0.95f, throat));
        }
        if (!is_dead && open_h > r * 0.2f) {
            const auto t_cy = mix(curve * 0.5f + open_h * 0.22f, y_hi - open_h * 0.22f, max(cry, scream));
            const auto t_w = w * mix(0.48f, 0.58f, scream);
            const auto td = length((mp - float2(0.0f, t_cy)) / float2(max(t_w, 1.0f), max(open_h * 0.28f, 1.5f)));
            ccol = mix(ccol, tongue_col, smoothstep(1.0f, 0.52f, td) * 0.80f);
        }
        // Dangling uvula at top-center during scream
        if (!is_dead && scream > 0.25f) {
            const auto uv_y = y_lo + r * 0.22f + sin(u.time_sec * 24.0f + float(lobe_idx)) * r * 0.03f;
            const auto d_uv = sd_ellipse_approx(mp - float2(0.0f, uv_y), float2(r * 0.14f, r * 0.22f));
            const auto uv_a = smoothstep(aa, -aa, d_uv) * smoothstep(0.25f, 0.65f, scream);
            ccol = mix(ccol, float3(0.68f, 0.14f, 0.22f), uv_a);
        }
        // Style 1: tiny ivory fang peeking down from lifted corner (calm only)
        if (!is_dead && style == 1 && cry < 0.2f) {
            const auto fang_h = max(r * 0.26f, open_h * 0.52f);
            const auto fx = (mp.x - w * 0.36f) / max(r * 0.15f, 1.0f);
            const auto fy = (mp.y - y_top) / max(fang_h, 1.0f);
            if (fy >= -0.08f && fy <= 1.08f) {
                const auto d_fang = (abs(fx) - (1.0f - fy)) * max(r * 0.15f, 1.0f);
                const auto fang_a = smoothstep(aa * 0.85f, -aa * 0.85f, d_fang) * smoothstep(1.05f, 0.90f, fy);
                const auto fang_col = mix(float3(0.90f, 0.84f, 0.72f), float3(0.99f, 0.97f, 0.90f), clamp(fy, 0.0f, 1.0f));
                ccol = mix(ccol, fang_col, fang_a);
            }
        }
        // Upper teeth row: style 4, wince clenched grimace, crying, or screaming
        const auto show_upper = select(0.0f, max(select(0.0f, 1.0f, style == 4), max(wince, max(cry * 0.92f, scream))), !is_dead);
        if (show_upper > 0.05f && abs(mp.x) < w * 0.88f) {
            const auto tooth_h = max(r * 0.16f, (y_hi - y_lo) * mix(0.46f, 0.24f, scream));
            const auto ty = (mp.y - y_lo) / max(tooth_h, 1.0f);
            if (ty >= 0.0f && ty <= 1.1f) {
                const auto cell_x = fract((nx + 1.0f) * 3.0f);
                const auto gap = smoothstep(0.06f, 0.16f, cell_x) * smoothstep(0.94f, 0.84f, cell_x);
                const auto bottom_round = smoothstep(1.05f, 0.72f, ty + pow(abs(cell_x - 0.5f) * 2.0f, 2.2f) * 0.25f);
                const auto tooth_a = gap * bottom_round * smoothstep(0.88f, 0.76f, abs(nx)) * show_upper;
                const auto tooth_col = mix(float3(0.86f, 0.80f, 0.70f), float3(0.99f, 0.97f, 0.90f), clamp(1.0f - ty * 0.35f, 0.0f, 1.0f));
                ccol = mix(ccol, tooth_col, tooth_a);
            }
        }
        // Lower teeth row during wince or screaming
        const auto show_lower = select(0.0f, max(wince * 0.85f, scream), !is_dead);
        if (show_lower > 0.05f && abs(mp.x) < w * 0.84f) {
            const auto tooth_h = max(r * 0.14f, (y_hi - y_lo) * mix(0.40f, 0.20f, scream));
            const auto ty = (y_hi - mp.y) / max(tooth_h, 1.0f);
            if (ty >= 0.0f && ty <= 1.1f) {
                const auto cell_x = fract((nx + 1.0f) * 3.0f + 0.15f);
                const auto gap = smoothstep(0.07f, 0.17f, cell_x) * smoothstep(0.93f, 0.83f, cell_x);
                const auto top_round = smoothstep(1.05f, 0.72f, ty + pow(abs(cell_x - 0.5f) * 2.0f, 2.2f) * 0.25f);
                const auto tooth_a = gap * top_round * smoothstep(0.84f, 0.72f, abs(nx)) * show_lower;
                const auto tooth_col = mix(float3(0.84f, 0.78f, 0.68f), float3(0.98f, 0.95f, 0.88f), clamp(1.0f - ty * 0.35f, 0.0f, 1.0f));
                ccol = mix(ccol, tooth_col, tooth_a);
            }
        }
        accum = blend_over(accum, float4(ccol, cav_a));
    }

    // Upper & strained scream lip lines
    const auto d_up = abs(mp.y - y_top);
    const auto up_hw = max(select(1.3f, 1.45f, !is_dead && (style == 2 || scream > 0.2f)), r * (0.08f + scream * 0.03f));
    const auto up_a = smoothstep(up_hw + aa, 0.3f, d_up) * inside_x;
    accum = blend_over(accum, float4(up_col, up_a));

    if (!is_dead && scream > 0.15f) {
        const auto d_bot_lip = abs(mp.y - y_bot);
        const auto bot_a = smoothstep(up_hw + aa, 0.3f, d_bot_lip) * inside_x * scream * 0.82f;
        accum = blend_over(accum, float4(up_col, bot_a));
    }

    // Tiny coy corner dimple for style 5 (calm only)
    if (!is_dead && style == 5 && cry < 0.2f) {
        const auto d_dim = length(mp - float2(w + r * 0.10f, y_top - r * 0.04f));
        accum = blend_over(accum, float4(up_col, smoothstep(r * 0.10f + aa, r * 0.02f, d_dim) * 0.72f));
    }

    // Lower lip sheen (brighter wet glossy tear/saliva highlight when crying)
    const auto low_mask = smoothstep(w * 0.72f, w * 0.52f, abs(mp.x));
    const auto d_low = abs(mp.y - (y_bot + 1.0f));
    const auto low_a = smoothstep(max(0.85f, r * 0.05f) + aa, 0.2f, d_low) * low_mask * low_op;
    accum = blend_over(accum, float4(low_col, low_a));

    if (accum.a < 0.005f) { discard_fragment(); }
    return float4(accum.rgb, accum.a * face_alpha);
}

fragment float4 fs_organ_eye(
    OrganOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto o = in.o_idx * STRIDE_ORGAN;
    const auto kind = int(round(organs[o + 3u]));
    if (kind != ORG_EYE) {
        discard_fragment();
    }
    const auto face_alpha = surface_feature_alpha(_ctx);
    if (face_alpha < 0.005f) {
        discard_fragment();
    }
    const auto lobe_idx = int(round(organs[o + 4u]));
    const auto is_dead = lobe_is_dead(_ctx, lobe_idx);
    const auto sh = lobe_shudder(_ctx, lobe_idx, u.time_sec);
    const auto center = float2(organs[o], organs[o + 1u]) + sh;
    const auto base_r = max(organs[o + 2u], 7.0f);
    const auto pupil_val = clamp(organs[o + 6u], 0.15f, 1.0f);
    const auto look_ang = organs[o + 7u];
    const auto raw_lid = clamp(organs[o + 8u], 0.0f, 1.0f);
    const auto eyelid = select(max(raw_lid, 0.18f), max(raw_lid, 0.38f), is_dead);
    const auto iris_hue = int(round(clamp(organs[o + 11u], 0.0f, 5.0f)));
    const auto r = base_r;
    const auto aa = world_pixel_size(_ctx) * 1.0f;

    const auto lp = in.world_pos - center;
    const auto dist = length(lp);
    auto accum = float4(0.0f);

    // 1. Recessed fleshy socket shadow
    const auto sd = length(lp - float2(0.0f, r * 0.06f));
    const auto sock_a = smoothstep(r * 1.62f, r * 0.72f, sd) * select(0.82f, 0.88f, is_dead);
    const auto sock_col = select(
        mix(float3(0.086f, 0.008f, 0.020f), float3(0.212f, 0.027f, 0.039f), smoothstep(r * 0.72f, r * 1.22f, sd)),
        mix(float3(0.071f, 0.047f, 0.086f), float3(0.165f, 0.125f, 0.180f), smoothstep(r * 0.72f, r * 1.22f, sd)),
        is_dead
    );
    accum = blend_over(accum, float4(sock_col, sock_a));

    // 2. Eyeball interior clipped to circle r
    if (dist < r + aa) {
        auto ecol = float3(0.0f);
        if (is_dead) {
            const auto sg = clamp(length(lp - float2(-r * 0.15f, -r * 0.18f)) / (r * 1.15f), 0.0f, 1.0f);
            ecol = mix(float3(0.812f, 0.831f, 0.847f), float3(0.596f, 0.620f, 0.647f), smoothstep(0.0f, 0.6f, sg));
            ecol = mix(ecol, float3(0.345f, 0.353f, 0.384f), smoothstep(0.6f, 1.0f, sg));
            // Crisp dark X-pupil
            const auto xr = r * 0.36f;
            const auto xp = lp - float2(0.0f, r * 0.06f);
            const auto xd = min(
                sd_segment_t(xp, float2(-xr, -xr), float2(xr, xr)).x,
                sd_segment_t(xp, float2(xr, -xr), float2(-xr, xr)).x
            );
            const auto lw = max(1.3f, r * 0.095f);
            ecol = mix(ecol, float3(0.094f, 0.067f, 0.086f), smoothstep(lw + aa, lw - aa * 0.5f, xd));
        } else {
            // Bloodshot cream sclera
            const auto sg = clamp(length(lp - float2(-r * 0.2f, -r * 0.24f)) / (r * 1.18f), 0.0f, 1.0f);
            ecol = mix(float3(1.0f, 0.976f, 0.933f), float3(0.937f, 0.839f, 0.769f), smoothstep(0.0f, 0.58f, sg));
            ecol = mix(ecol, float3(0.722f, 0.408f, 0.384f), smoothstep(0.58f, 1.0f, sg));

            // 8 radiating crimson sclera veins
            const auto ang = atan2(lp.y, lp.x);
            const auto vein_v = abs(sin((ang - 0.3f + sin(dist * 0.16f) * 0.12f) * 4.0f));
            const auto vein_m = (1.0f - smoothstep(0.02f, 0.075f, vein_v)) * smoothstep(r * 0.46f, r * 0.88f, dist);
            ecol = mix(ecol, float3(0.769f, 0.118f, 0.149f), vein_m * 0.46f);

            // Cursor-tracking fibrous iris with per-eye hue variant (extra1: 0..5)
            const auto gaze = float2(cos(look_ang) * r * 0.26f, sin(look_ang) * r * 0.22f);
            const auto ip = lp - gaze;
            const auto id = length(ip);
            const auto iris_r = r * 0.47f;
            if (id < iris_r + aa) {
                auto i_inner = float3(0.969f, 0.773f, 0.361f); // 0: warm amber
                auto i_mid = float3(0.788f, 0.463f, 0.133f);
                auto i_outer = float3(0.400f, 0.169f, 0.063f);
                auto i_limb = float3(0.149f, 0.043f, 0.024f);
                auto i_fiber = float3(1.0f, 0.894f, 0.573f);
                if (iris_hue == 1) {
                    // 1: olive hazel
                    i_inner = float3(0.761f, 0.796f, 0.388f);
                    i_mid = float3(0.478f, 0.518f, 0.192f);
                    i_outer = float3(0.247f, 0.255f, 0.086f);
                    i_limb = float3(0.098f, 0.094f, 0.031f);
                    i_fiber = float3(0.882f, 0.914f, 0.569f);
                } else if (iris_hue == 2) {
                    // 2: fiery copper
                    i_inner = float3(0.988f, 0.624f, 0.322f);
                    i_mid = float3(0.824f, 0.318f, 0.114f);
                    i_outer = float3(0.427f, 0.106f, 0.043f);
                    i_limb = float3(0.169f, 0.031f, 0.020f);
                    i_fiber = float3(1.0f, 0.816f, 0.545f);
                } else if (iris_hue == 3) {
                    // 3: honey-gold
                    i_inner = float3(1.0f, 0.898f, 0.459f);
                    i_mid = float3(0.878f, 0.647f, 0.169f);
                    i_outer = float3(0.494f, 0.314f, 0.067f);
                    i_limb = float3(0.184f, 0.098f, 0.020f);
                    i_fiber = float3(1.0f, 0.957f, 0.686f);
                } else if (iris_hue == 4) {
                    // 4: moss green
                    i_inner = float3(0.624f, 0.835f, 0.443f);
                    i_mid = float3(0.302f, 0.569f, 0.243f);
                    i_outer = float3(0.125f, 0.282f, 0.114f);
                    i_limb = float3(0.047f, 0.106f, 0.043f);
                    i_fiber = float3(0.796f, 0.941f, 0.635f);
                } else if (iris_hue == 5) {
                    // 5: pale icy yellow
                    i_inner = float3(0.988f, 0.976f, 0.722f);
                    i_mid = float3(0.875f, 0.855f, 0.486f);
                    i_outer = float3(0.525f, 0.510f, 0.251f);
                    i_limb = float3(0.204f, 0.184f, 0.075f);
                    i_fiber = float3(1.0f, 0.996f, 0.863f);
                }

                const auto ig = clamp(id / iris_r, 0.0f, 1.0f);
                auto icol = mix(i_inner, i_mid, smoothstep(0.06f, 0.45f, ig));
                icol = mix(icol, i_outer, smoothstep(0.45f, 0.84f, ig));
                icol = mix(icol, i_limb, smoothstep(0.84f, 1.0f, ig));

                const auto iang = atan2(ip.y, ip.x);
                const auto fiber = pow(max(0.0f, abs(sin(iang * 7.0f))), 6.0f) * smoothstep(0.28f, 0.42f, ig) * (1.0f - smoothstep(0.82f, 0.94f, ig));
                icol = mix(icol, i_fiber, fiber * 0.38f);

                const auto pupil_r = iris_r * (0.30f + pupil_val * 0.36f);
                icol = mix(icol, float3(0.047f, 0.012f, 0.020f), smoothstep(pupil_r + aa * 0.6f, pupil_r - aa * 0.6f, id));

                // Primary & secondary wet catchlights
                const auto c1 = length(rot2(ip - float2(-iris_r * 0.34f, -iris_r * 0.36f), 0.45f) / float2(r * 0.15f, r * 0.10f));
                icol = mix(icol, float3(1.0f), smoothstep(1.0f, 0.3f, c1) * 0.92f);
                const auto c2 = length(ip - float2(iris_r * 0.32f, iris_r * 0.34f));
                icol = mix(icol, float3(1.0f, 0.98f, 0.94f), smoothstep(r * 0.065f, r * 0.02f, c2) * 0.72f);

                ecol = mix(ecol, icol, smoothstep(iris_r + aa, iris_r - aa, id));
            }
        }

        // Heavy upper & lower eyelids (with subtle trembling pain squint when crying)
        const auto n_lobes_e = uint(max(u.lobe_count, 0.0f));
        const auto lobe_panic_e = select(0.0f, lobes[uint(max(lobe_idx, 0)) * STRIDE_LOBE + 10u], lobe_idx >= 0 && uint(lobe_idx) < n_lobes_e);
        const auto tear_lvl = select(smoothstep(0.42f, 0.72f, lobe_panic_e), 0.0f, is_dead);
        const auto squint = tear_lvl * 0.16f + sin(u.time_sec * 24.0f + float(lobe_idx)) * tear_lvl * 0.03f;

        const auto lid_base = -r + r * (0.14f + min(eyelid + squint, 0.92f) * 1.12f);
        const auto nx = clamp(lp.x / r, -1.0f, 1.0f);
        const auto upper_y = lid_base + r * 0.08f * (2.0f * nx * nx - 1.0f);
        const auto lower_base = r - r * (0.08f + min(eyelid + squint * 0.7f, 0.92f) * 0.58f);
        const auto lower_y = lower_base - r * 0.06f * (2.0f * nx * nx - 1.0f);

        // Lid cast shadow
        const auto sh_m = smoothstep(upper_y + r * 0.34f, upper_y, lp.y) * step(upper_y, lp.y);
        ecol = mix(ecol, float3(0.094f, 0.016f, 0.031f), sh_m * 0.56f);

        const auto up_lid_col = select(float3(0.545f, 0.106f, 0.125f), float3(0.290f, 0.239f, 0.286f), is_dead);
        ecol = mix(ecol, up_lid_col, smoothstep(upper_y + aa, upper_y - aa, lp.y));
        const auto lo_lid_col = select(float3(0.443f, 0.078f, 0.094f), float3(0.231f, 0.188f, 0.227f), is_dead);
        ecol = mix(ecol, lo_lid_col, smoothstep(lower_y - aa, lower_y + aa, lp.y));

        // Watery tear meniscus along lower eyelid rim
        if (tear_lvl > 0.02f) {
            const auto t_rim = smoothstep(r * 0.18f, 0.0f, abs(lp.y - (lower_y - r * 0.06f))) * smoothstep(r * 0.88f, r * 0.25f, abs(lp.x));
            const auto t_glint = 0.72f + 0.28f * sin(u.time_sec * 8.0f + lp.x * 0.35f + float(lobe_idx));
            ecol = mix(ecol, float3(0.85f, 0.95f, 1.0f), t_rim * tear_lvl * 0.65f * t_glint);
        }

        accum = blend_over(accum, float4(ecol, smoothstep(r + aa, r - aa, dist)));
    }

    // 3. Dark fleshy outer socket rim ring
    const auto rim_hw = max(0.95f, r * 0.055f);
    const auto rim_a = smoothstep(rim_hw + aa, rim_hw * 0.3f, abs(dist - r));
    accum = blend_over(accum, float4(select(float3(0.20f, 0.024f, 0.035f), float3(0.133f, 0.102f, 0.141f), is_dead), rim_a));

    // 4. Rolling translucent teardrop beads when crying
    const auto n_lobes_t = uint(max(u.lobe_count, 0.0f));
    const auto lobe_panic_t = select(0.0f, lobes[uint(max(lobe_idx, 0)) * STRIDE_LOBE + 10u], lobe_idx >= 0 && uint(lobe_idx) < n_lobes_t);
    const auto tear_drop_lvl = select(smoothstep(0.42f, 0.72f, lobe_panic_t), 0.0f, is_dead);
    if (tear_drop_lvl > 0.02f && lp.y > r * 0.18f) {
        for (auto k = 0; k < 2; k = k + 1) {
            const auto kf = float(k);
            const auto td = fract(u.time_sec * 0.52f + float(lobe_idx) * 0.37f + base_r * 0.11f + kf * 0.5f);
            const auto side = select(-0.34f, 0.30f, k == 1);
            const auto drop_pos = float2(r * side + sin(td * PI * 2.0f + kf) * r * 0.05f, r * (0.58f + td * 1.48f));
            const auto drop_r = r * mix(0.13f, 0.19f, 1.0f - kf * 0.25f);
            const auto rel_d = float2((lp.x - drop_pos.x) * 1.15f, (lp.y - drop_pos.y) * 0.78f);
            const auto d_t = length(rel_d) - drop_r;
            const auto fade = smoothstep(0.0f, 0.14f, td) * smoothstep(1.0f, 0.72f, td);
            if (d_t < aa && fade > 0.01f) {
                const auto da = smoothstep(aa, -aa, d_t) * fade * tear_drop_lvl * 0.85f;
                const auto sp = length(rel_d - float2(-drop_r * 0.28f, -drop_r * 0.24f));
                const auto tc = mix(float3(0.74f, 0.90f, 0.99f), float3(1.0f, 1.0f, 1.0f), smoothstep(drop_r * 0.52f, 0.0f, sp) * 0.85f);
                accum = blend_over(accum, float4(tc, da));
            }
        }
    }

    if (accum.a < 0.005f) { discard_fragment(); }
    return float4(accum.rgb, accum.a * face_alpha);
}

struct GlassesOut {
    float4 pos [[position]];
    float2 local_pos;
    float4 geom0 [[flat]]; // (lens_w, lens_h, bridge_gap, r_avg)
    float2 geom1 [[flat]]; // (is_dead, is_single)
};

vertex GlassesOut vs_glasses(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    GlassesOut out = {};
    out.local_pos = float2(0.0f);
    out.geom0 = float4(0.0f);
    out.geom1 = float2(0.0f);

    const auto n_org = uint(max(u.organ_count, 0.0f));
    const auto o = iid * STRIDE_ORGAN;
    const auto kind = int(round(organs[o + 3u]));
    const auto code = int(round(organs[o + 10u]));
    if (kind != ORG_EYE || (code != 1 && code != 2)) {
        out.pos = float4(2.0f, 2.0f, 0.0f, 1.0f);
        return out;
    }

    const auto lobe_idx = int(round(organs[o + 4u]));
    const auto is_dead = select(0.0f, 1.0f, lobe_is_dead(_ctx, lobe_idx));
    const auto sh = lobe_shudder(_ctx, lobe_idx, u.time_sec);
    const auto my_pos = float2(organs[o], organs[o + 1u]) + sh;
    const auto my_r = max(organs[o + 2u], 7.0f);

    // Find paired mate on same lobe (code 2 pairs with code 1; code 1 emits fallback only if unpaired)
    int mate_idx = -1;
    const auto want_code = select(1, 2, code == 1);
    for (auto j = 0u; j < n_org; j = j + 1u) {
        const auto jo = j * STRIDE_ORGAN;
        if (int(round(organs[jo + 3u])) == ORG_EYE
            && int(round(organs[jo + 4u])) == lobe_idx
            && int(round(organs[jo + 10u])) == want_code) {
            mate_idx = int(j);
            break;
        }
    }

    // Paired glasses are emitted exclusively by code == 2 instance
    if (code == 1 && mate_idx >= 0) {
        out.pos = float4(2.0f, 2.0f, 0.0f, 1.0f);
        return out;
    }

    if (mate_idx < 0) {
        // Single-lens fallback
        const auto fw = my_r * 1.28f;
        const auto fh = my_r * 1.06f;
        const auto pad = 12.0f;
        const auto lp = quad_corner(vid) * float2(fw + pad, fh + pad);
        out.local_pos = lp;
        out.geom0 = float4(fw * 2.0f, fh * 2.0f, 0.0f, my_r);
        out.geom1 = float2(is_dead, 1.0f);
        out.pos = world_to_ndc(_ctx, my_pos + lp);
        return out;
    }

    const auto mo = uint(mate_idx) * STRIDE_ORGAN;
    auto lp0 = float2(organs[mo], organs[mo + 1u]) + sh;
    auto lp1 = my_pos;
    auto lr = max(organs[mo + 2u], 7.0f);
    auto rr = my_r;
    if (lp0.x > lp1.x) {
        const auto tmp = lp0; lp0 = lp1; lp1 = tmp;
        const auto tr = lr; lr = rr; rr = tr;
    }

    const auto r_avg = (lr + rr) * 0.5f;
    const auto delta = lp1 - lp0;
    const auto sep = max(length(delta), r_avg * 2.2f);
    const auto mid = (lp0 + lp1) * 0.5f;
    const auto ang = clamp(atan2(delta.y, delta.x), -0.22f, 0.22f) + is_dead * 0.06f;

    const auto max_lw = max(r_avg * 1.65f, sep - 6.0f);
    const auto lens_w = clamp(sep * 0.78f, min(r_avg * 1.9f, max_lw), min(r_avg * 2.55f, max_lw));
    const auto bridge = max(6.0f, sep - lens_w);
    const auto lens_h = clamp(r_avg * 2.04f, 22.0f, lens_w * 0.86f);

    const auto ext = float2(bridge * 0.5f + lens_w + 14.0f, lens_h * 0.5f + 16.0f);
    const auto local = quad_corner(vid) * ext;
    out.local_pos = local;
    out.geom0 = float4(lens_w, lens_h, bridge, r_avg);
    out.geom1 = float2(is_dead, 0.0f);
    out.pos = world_to_ndc(_ctx, mid + rot2(local, ang));
    return out;
}

fragment float4 fs_glasses(
    GlassesOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto face_alpha = surface_feature_alpha(_ctx);
    if (face_alpha < 0.005f) {
        discard_fragment();
    }
    const auto lens_w = in.geom0.x;
    const auto lens_h = in.geom0.y;
    const auto bridge = in.geom0.z;
    const auto r_avg = in.geom0.w;
    const auto is_dead = in.geom1.x > 0.5f;
    const auto is_single = in.geom1.y > 0.5f;
    const auto cr = min(lens_w, lens_h) * 0.18f;
    const auto aa = world_pixel_size(_ctx) * 1.0f;

    const auto p = in.local_pos;
    auto d_frame = 1e5f;
    auto d_lens = 1e5f;

    if (is_single) {
        d_lens = sd_rounded_box(p, float2(0.0f), lens_w * 0.5f, lens_h * 0.5f, cr);
        d_frame = abs(d_lens);
    } else {
        const auto lcx = -(bridge * 0.5f + lens_w * 0.5f);
        const auto rcx = bridge * 0.5f + lens_w * 0.5f;
        const auto dl = sd_rounded_box(p, float2(lcx, 0.0f), lens_w * 0.5f, lens_h * 0.5f, cr);
        const auto dr = sd_rounded_box(p, float2(rcx, 0.0f), lens_w * 0.5f, lens_h * 0.5f, cr);
        d_lens = min(dl, dr);
        const auto d_br = sd_quad_bezier_t(
            p,
            float2(lcx + lens_w * 0.5f, -lens_h * 0.14f),
            float2(0.0f, -lens_h * 0.28f),
            float2(rcx - lens_w * 0.5f, -lens_h * 0.14f)
        ).x;
        d_frame = min(abs(d_lens), d_br);
    }

    auto accum = float4(0.0f);

    // Subtle glass drop shadow
    const auto ps = p - float2(1.5f, 3.2f);
    auto ds = 1e5f;
    if (is_single) {
        ds = abs(sd_rounded_box(ps, float2(0.0f), lens_w * 0.5f, lens_h * 0.5f, cr));
    } else {
        const auto lcx = -(bridge * 0.5f + lens_w * 0.5f);
        const auto rcx = bridge * 0.5f + lens_w * 0.5f;
        const auto dsl = abs(sd_rounded_box(ps, float2(lcx, 0.0f), lens_w * 0.5f, lens_h * 0.5f, cr));
        const auto dsr = abs(sd_rounded_box(ps, float2(rcx, 0.0f), lens_w * 0.5f, lens_h * 0.5f, cr));
        const auto dsbr = sd_quad_bezier_t(
            ps,
            float2(lcx + lens_w * 0.5f, -lens_h * 0.14f),
            float2(0.0f, -lens_h * 0.28f),
            float2(rcx - lens_w * 0.5f, -lens_h * 0.14f)
        ).x;
        ds = min(min(dsl, dsr), dsbr);
    }
    const auto sh_hw = max(1.6f, r_avg * 0.08f);
    accum = blend_over(accum, float4(0.094f, 0.012f, 0.020f, smoothstep(sh_hw + 1.0f, sh_hw * 0.3f, ds) * 0.48f));

    // Faint blue glass tint + crisp diagonal lens glare
    if (d_lens < aa) {
        const auto glass_col = select(float3(0.80f, 0.925f, 1.0f), float3(0.706f, 0.745f, 0.784f), is_dead);
        auto ga = select(0.09f, 0.075f, is_dead);
        const auto glare = smoothstep(3.5f, 0.0f, abs((p.x + p.y * 0.9f) - lens_w * 0.28f)) * 0.10f;
        ga = ga + select(glare, 0.0f, is_dead);
        accum = blend_over(accum, float4(glass_col, smoothstep(aa, -aa, d_lens) * ga));
    }

    // Bronze outer bevel + gold shimmer wire
    const auto shimmer = select(0.88f + 0.12f * sin(u.time_sec * 2.1f), 0.56f, is_dead);
    const auto outer_hw = max(2.0f, r_avg * 0.09f);
    const auto inner_hw = max(1.2f, r_avg * 0.055f);
    accum = blend_over(accum, float4(0.435f, 0.282f, 0.055f, smoothstep(outer_hw + aa, outer_hw - aa * 0.5f, d_frame)));
    const auto gold_col = select(float3(0.961f, 0.784f, 0.322f), float3(0.635f, 0.541f, 0.361f), is_dead);
    accum = blend_over(accum, float4(gold_col, smoothstep(inner_hw + aa, inner_hw - aa * 0.5f, d_frame) * shimmer));

    if (accum.a < 0.005f) { discard_fragment(); }
    return float4(accum.rgb, accum.a * face_alpha);
}

struct CellOut {
    float4 pos [[position]];
    float2 local_pos;
    uint c_idx [[flat]];
};

vertex CellOut vs_cell(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    CellOut out = {};
    out.c_idx = iid;
    const auto o = iid * STRIDE_CELL;
    const auto cx = cells[o];
    const auto cy = cells[o + 1u];
    const auto r = max(cells[o + 2u], 1.2f);
    const auto kind = int(round(cells[o + 4u]));

    auto pad = r * 1.5f;
    if (kind == CELL_ERY) {
        pad = r * 1.3f;
    } else if (kind == CELL_THR) {
        pad = r * 2.3f;
    } else if (kind == CELL_LEU) {
        pad = r * 2.1f;
    } else if (kind == CELL_BAC) {
        pad = r * 3.45f;
    } else if (kind == CELL_DROP) {
        pad = r * 2.0f;
    } else if (kind == CELL_GAS) {
        pad = r * 1.45f;
    }

    const auto lp = quad_corner(vid) * pad;
    out.local_pos = lp;
    out.pos = world_to_ndc(_ctx, float2(cx, cy) + lp);
    return out;
}

fragment float4 fs_cell(
    CellOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto o = in.c_idx * STRIDE_CELL;
    const auto r = max(cells[o + 2u], 1.2f);
    const auto angle = cells[o + 3u];
    const auto kind = int(round(cells[o + 4u]));
    const auto o2 = clamp(cells[o + 5u], 0.0f, 1.0f);
    const auto flags = cells[o + 6u];
    const auto phase = cells[o + 7u];
    const auto time = u.time_sec;
    const auto aa = world_pixel_size(_ctx) * 0.9f;

    // 7: Erythrocyte — analytical biconcave disc with inner dimple & rim specular
    if (kind == CELL_ERY) {
        const auto er = r * 0.9f;
        const auto tilt = 0.62f + 0.14f * sin(phase * 1.4f + time * 1.8f);
        const auto rp = rot2(in.local_pos, -angle);
        const auto ep = float2(rp.x, rp.y / max(tilt, 0.2f));
        const auto d = length(ep);
        if (d > er + aa * 2.0f) { discard_fragment(); }

        const auto base = mix(float3(116.0f, 30.0f, 94.0f), float3(255.0f, 46.0f, 64.0f), o2) / 255.0f;
        const auto dimple = smoothstep(er * 0.56f, er * 0.18f, d);
        auto col = mix(base, base * float3(0.34f, 0.22f, 0.34f), dimple * 0.8f);
        const auto ang = atan2(ep.y, ep.x);
        const auto spec_arc = smoothstep(-PI * 0.9f, -PI * 0.4f, ang) * smoothstep(PI * 0.22f, -PI * 0.1f, ang);
        const auto rim = smoothstep(er * 0.22f, 0.0f, abs(d - er * 0.82f)) * spec_arc;
        col = mix(col, min(float3(1.0f), base + float3(0.28f, 0.30f, 0.27f)), rim * 0.78f);
        return float4(col, smoothstep(er + aa, er - aa, d));
    }

    // 8: Thrombocyte — spiky 7-point golden star SDF
    if (kind == CELL_THR) {
        const auto clotting = flags > 0.5f;
        const auto pulse = select(1.0f, 1.12f + 0.14f * sin(time * 12.0f + phase), clotting);
        const auto pr = r * 0.84f * pulse;
        const auto rp = rot2(in.local_pos, -(angle + time * select(0.6f, 2.4f, clotting)));
        const auto d = length(rp);
        const auto ang = atan2(rp.y, rp.x);

        const auto hr = pr * select(1.55f, 2.1f, clotting);
        auto accum = float4(0.0f);
        accum = blend_over(accum, float4(1.0f, 0.85f, 0.35f, smoothstep(hr, 0.0f, d) * select(0.28f, 0.68f, clotting)));

        const auto star_r = pr * mix(0.48f, 1.24f, pow(max(0.0f, cos(ang * 7.0f) * 0.5f + 0.5f), 1.6f));
        const auto star_a = smoothstep(star_r + aa, star_r - aa, d);
        const auto scol = select(float3(0.961f, 0.776f, 0.298f), float3(1.0f, 0.910f, 0.486f), clotting);
        accum = blend_over(accum, float4(scol, star_a));
        accum = blend_over(accum, float4(1.0f, 0.973f, 0.863f, smoothstep(pr * 0.28f + aa, pr * 0.12f, d)));
        if (accum.a < 0.005f) { discard_fragment(); }
        return accum;
    }

    // 9: Leukocyte — large soft glowing ivory-white amoeboid membrane + bi-lobed nucleus
    if (kind == CELL_LEU) {
        const auto attacking = flags > 0.5f;
        const auto lr = r * 0.9f;
        const auto d = length(in.local_pos);
        const auto ang = atan2(in.local_pos.y, in.local_pos.x);
        auto accum = float4(0.0f);

        const auto hr = lr * select(1.4f, 1.85f, attacking);
        accum = blend_over(accum, float4(0.88f, 0.95f, 1.0f, smoothstep(hr, lr * 0.2f, d) * select(0.20f, 0.52f, attacking)));

        const auto bump = 1.0f + 0.14f * sin(ang * 7.0f + time * 3.5f + phase) + 0.08f * cos(ang * 3.0f - time * 2.2f);
        const auto m_r = lr * bump;
        if (d < m_r + aa * 1.5f) {
            const auto m_a = smoothstep(m_r + aa, m_r - aa, d);
            auto lcol = select(float3(0.894f, 0.933f, 0.988f), float3(0.973f, 0.988f, 1.0f), attacking);
            const auto lop = select(0.62f, 0.78f, attacking);
            // Bi-lobed blue-violet nucleus
            const auto n1 = smoothstep(lr * 0.34f, lr * 0.16f, length(in.local_pos - float2(-lr * 0.22f, -lr * 0.10f)));
            const auto n2 = smoothstep(lr * 0.30f, lr * 0.14f, length(in.local_pos - float2(lr * 0.20f, lr * 0.14f)));
            lcol = mix(lcol, float3(0.502f, 0.494f, 0.808f), max(n1, n2) * 0.52f);
            accum = blend_over(accum, float4(lcol, m_a * lop));
            // Outer membrane rim
            const auto rim = smoothstep(1.0f + aa, 0.2f, abs(d - m_r)) * select(0.45f, 0.85f, attacking);
            accum = blend_over(accum, float4(select(float3(0.729f, 0.831f, 0.973f), float3(0.753f, 0.925f, 1.0f), attacking), rim));
        }
        if (accum.a < 0.005f) { discard_fragment(); }
        return accum;
    }

    // 10: Bacteria — wriggling luminous toxic lime-green capsule + waving flagellum tail
    if (kind == CELL_BAC) {
        const auto ang = angle + sin(time * 8.0f + phase) * 0.18f;
        const auto rp = rot2(in.local_pos, -ang);
        const auto len = r * 1.45f;
        const auto rad = max(r * 0.58f, 2.2f);
        auto accum = float4(0.0f);

        // Soft toxic lime-green glow
        accum = blend_over(accum, float4(0.533f, 1.0f, 0.227f, smoothstep(len * 1.65f, 0.0f, length(rp)) * 0.55f));

        // 3 waving flagellum tails trailing behind capsule
        if (rp.x < -len * 0.45f) {
            const auto tail_t = clamp((-rp.x - len * 0.55f) / (len * 1.45f), 0.0f, 1.0f);
            for (auto f = -1; f <= 1; f = f + 1) {
                const auto ff = float(f);
                const auto wave_y = ff * rad * 0.35f + sin(time * 14.0f + phase + ff * 1.6f - tail_t * 5.2f) * rad * (0.4f + tail_t * 0.9f);
                const auto fa = smoothstep(0.85f + aa, 0.2f, abs(rp.y - wave_y)) * (1.0f - tail_t * 0.65f) * 0.82f;
                accum = blend_over(accum, float4(0.604f, 1.0f, 0.337f, fa));
            }
        }

        // Capsule rod body
        const auto d_cap = sd_rounded_box(rp, float2(0.0f), len * 0.72f, rad, rad);
        if (d_cap < aa * 1.5f) {
            const auto g = clamp((rp.y + rad) / max(rad * 2.0f, 1.0f), 0.0f, 1.0f);
            auto bcol = mix(float3(0.863f, 1.0f, 0.612f), float3(0.427f, 0.949f, 0.161f), smoothstep(0.0f, 0.5f, g));
            bcol = mix(bcol, float3(0.149f, 0.490f, 0.047f), smoothstep(0.5f, 1.0f, g));
            const auto v1 = smoothstep(rad * 0.38f, rad * 0.15f, length(rp - float2(-len * 0.25f, 0.0f)));
            const auto v2 = smoothstep(rad * 0.36f, rad * 0.15f, length(rp - float2(len * 0.22f, 0.0f)));
            bcol = mix(bcol, float3(0.078f, 0.290f, 0.031f), max(v1, v2) * 0.5f);
            accum = blend_over(accum, float4(bcol, smoothstep(aa, -aa, d_cap)));
        }
        if (accum.a < 0.005f) { discard_fragment(); }
        return accum;
    }

    // 12: Blood Droplet — glossy crimson teardrop
    if (kind == CELL_DROP) {
        const auto rp = rot2(in.local_pos, -(angle + PI * 0.5f));
        const auto d_tip = sd_capsule(rp, float2(0.0f, -r * 1.15f), float2(0.0f, r * 0.12f), r * 0.28f);
        const auto d_b = length(rp - float2(0.0f, r * 0.12f)) - r * 0.88f;
        const auto d = smin(d_tip, d_b, r * 0.65f);
        if (d > aa * 2.0f) { discard_fragment(); }
        const auto g = clamp(length(rp - float2(-r * 0.2f, -r * 0.2f)) / (r * 1.3f), 0.0f, 1.0f);
        auto dcol = mix(float3(1.0f, 0.557f, 0.573f), float3(0.878f, 0.086f, 0.169f), smoothstep(0.0f, 0.42f, g));
        dcol = mix(dcol, float3(0.408f, 0.020f, 0.063f), smoothstep(0.42f, 1.0f, g));
        const auto sp = smoothstep(max(0.8f, r * 0.26f), 0.0f, length(rp - float2(-r * 0.28f, r * 0.12f)));
        dcol = mix(dcol, float3(1.0f, 0.886f, 0.863f), sp * 0.82f);
        return float4(dcol, smoothstep(aa, -aa, d));
    }

    // 13: Gas Puff — soft translucent cyan (O2) or dusky plum (CO2) ring
    if (kind == CELL_GAS) {
        const auto is_o2 = o2 > 0.5f;
        const auto d = length(in.local_pos);
        if (d > r + aa * 2.0f) { discard_fragment(); }
        const auto fill_col = select(float3(0.384f, 0.204f, 0.361f), float3(0.349f, 0.890f, 0.961f), is_o2);
        const auto ring_col = select(float3(0.604f, 0.376f, 0.580f), float3(0.451f, 0.941f, 1.0f), is_o2);
        const auto fill_a = smoothstep(r + aa, r - aa, d) * select(0.22f, 0.16f, is_o2) * 0.62f;
        const auto ring_hw = max(0.6f, r * select(0.09f, 0.11f, is_o2));
        const auto ring_a = smoothstep(ring_hw + aa, ring_hw * 0.3f, abs(d - r)) * 0.62f;
        return blend_over(float4(fill_col, fill_a), float4(ring_col, ring_a));
    }

    discard_fragment();
    return float4(0.0f);
}

struct LinkOut {
    float4 pos [[position]];
    float2 world_pos;
    uint l_idx [[flat]];
};

vertex LinkOut vs_link(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    LinkOut out = {};
    out.l_idx = iid;
    const auto o = iid * STRIDE_LINK;
    const auto p0 = float2(links[o], links[o + 1u]);
    const auto p1 = float2(links[o + 2u], links[o + 3u]);
    const auto alpha = clamp(links[o + 5u], 0.0f, 1.0f);
    const auto d = p1 - p0;
    const auto len_sq = dot(d, d);
    if (len_sq > MAX_LINK_LEN_SQ || len_sq < 0.25f || alpha <= 0.02f) {
        out.pos = float4(2.0f, 2.0f, 0.0f, 1.0f);
        out.world_pos = p0;
        return out;
    }

    const auto len = sqrt(len_sq);
    const auto tdir = d / len;
    const auto ndir = float2(-tdir.y, tdir.x);
    const auto mid = (p0 + p1) * 0.5f;
    const auto c = quad_corner(vid);
    const auto wp = mid + tdir * (c.x * (len * 0.5f + 6.0f)) + ndir * (c.y * 7.5f);
    out.world_pos = wp;
    out.pos = world_to_ndc(_ctx, wp);
    return out;
}

fragment float4 fs_link(
    LinkOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto o = in.l_idx * STRIDE_LINK;
    const auto p0 = float2(links[o], links[o + 1u]);
    const auto p1 = float2(links[o + 2u], links[o + 3u]);
    const auto kind = int(round(links[o + 4u]));
    const auto alpha = clamp(links[o + 5u], 0.0f, 1.0f);
    const auto diff = p1 - p0;
    const auto len_sq = dot(diff, diff);
    if (len_sq > MAX_LINK_LEN_SQ || len_sq < 0.25f || alpha <= 0.02f) {
        discard_fragment();
    }

    const auto len = sqrt(len_sq);
    const auto nrm = float2(-diff.y / len, diff.x / len);
    const auto fi = float(in.l_idx);
    const auto wobble_amp = select(2.6f, 2.1f, kind == LINK_FIBRIN);
    const auto wobble_spd = select(8.0f, 6.0f, kind == LINK_FIBRIN);
    const auto wobble_frq = select(2.3f, 1.7f, kind == LINK_FIBRIN);
    const auto cp = (p0 + p1) * 0.5f + nrm * (sin(u.time_sec * wobble_spd + fi * wobble_frq) * wobble_amp);
    const auto d = sd_quad_bezier_t(in.world_pos, p0, cp, p1).x;
    const auto aa = world_pixel_size(_ctx) * 0.85f;

    if (kind == LINK_FIBRIN) {
        const auto glow = smoothstep(2.6f + aa, 0.2f, d) * alpha * 0.34f;
        const auto core = smoothstep(0.95f + aa, 0.2f, d) * alpha * 0.90f;
        return blend_over(float4(1.0f, 0.745f, 0.188f, glow), float4(1.0f, 0.910f, 0.510f, core));
    }
    if (kind == LINK_PSEUDOPOD) {
        const auto glow = smoothstep(3.2f + aa, 0.3f, d) * alpha * 0.28f;
        const auto core = smoothstep(1.25f + aa, 0.25f, d) * alpha * 0.78f;
        return blend_over(float4(0.667f, 0.878f, 1.0f, glow), float4(0.949f, 0.980f, 1.0f, core));
    }

    discard_fragment();
    return float4(0.0f);
}

vertex QuadOut vs_body_bounds(
    uint vid [[vertex_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    QuadOut out = {};
    const auto n_lobes = uint(max(u.lobe_count, 0.0f));
    if (n_lobes == 0u) {
        out.world_pos = float2(0.0f);
        out.pos = float4(2.0f, 2.0f, 0.0f, 1.0f);
        return out;
    }
    auto bmin = float2(1e9f);
    auto bmax = float2(-1e9f);
    for (auto i = 0u; i < n_lobes; i = i + 1u) {
        const auto o = i * STRIDE_LOBE;
        const auto c = float2(lobes[o], lobes[o + 1u]);
        const auto h = float2(lobes[o + 2u], lobes[o + 3u]);
        bmin = min(bmin, c - h);
        bmax = max(bmax, c + h);
    }
    const auto pad = 125.0f;
    const auto bc = (bmin + bmax) * 0.5f;
    const auto bh = (bmax - bmin) * 0.5f + float2(pad, pad);
    const auto wp = bc + quad_corner(vid) * bh;
    out.world_pos = wp;
    out.pos = world_to_ndc(_ctx, wp);
    return out;
}

fragment float4 fs_skin_overlay(
    QuadOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto n_lobes = uint(max(u.lobe_count, 0.0f));
    if (n_lobes == 0u) {
        discard_fragment();
    }

    const auto p = in.world_pos;
    const auto time = u.time_sec;
    const auto sample = eval_body_full(_ctx, p);
    const auto d = sample.dist;
    const auto aa = world_pixel_size(_ctx) * 1.1f;

    // 1-sample hardware derivative normals (must stay in uniform control flow before branch/discard)
    const auto ddx_d = dfdx(d);
    const auto ddy_d = dfdy(d);
    const auto ddx_x = dfdx(p.x);
    const auto ddy_y = dfdy(p.y);
    const auto n2 = safe_normalize(float2(
        select(-ddx_d, ddx_d, ddx_x >= 0.0f),
        select(-ddy_d, ddy_d, ddy_y >= 0.0f)
    ));

    auto accum = float4(0.0f);

    // 1. Outside body: fever shimmer rings, elastic graft spawn blooms & wet Fresnel rim
    if (d >= 0.0f) {
        if (d < 86.0f) {
            for (auto i = 0u; i < n_lobes; i = i + 1u) {
                const auto o = i * STRIDE_LOBE;
                const auto c = float2(lobes[o], lobes[o + 1u]);
                const auto lr = max(lobes[o + 2u], lobes[o + 3u]);
                const auto raw_tc = lobes[o + 13u];
                const auto tc = select(37.0f, raw_tc, raw_tc > 1.0f && raw_tc < 60.0f);
                const auto dc = lobes[o + 15u];
                const auto sa = lobes[o + 17u];

                if (sa < 0.999f) {
                    const auto t = clamp(sa, 0.0f, 1.0f);
                    const auto fade = 1.0f - t;
                    const auto rr = lr * (0.55f + t * 0.85f);
                    const auto ld = length(p - c);
                    const auto ring_a = smoothstep(2.6f * fade + 1.0f, 0.0f, abs(ld - rr)) * fade * 0.78f;
                    const auto bloom_a = smoothstep(rr, rr * 0.2f, ld) * fade * 0.28f;
                    accum = blend_over(accum, float4(1.0f, 0.60f, 0.46f, bloom_a));
                    accum = blend_over(accum, float4(1.0f, 0.83f, 0.66f, ring_a));
                }

                if (dc < 0.5f && tc > 38.6f) {
                    const auto inten = clamp((tc - 38.6f) / 3.0f, 0.2f, 1.0f);
                    for (auto k = 0; k < 2; k = k + 1) {
                        const auto pt = fract(time * 0.7f + float(k) * 0.5f + float(i) * 0.31f);
                        const auto f = sin(pt * PI) * inten;
                        const auto rp = float2(p.x - c.x, (p.y - (c.y - pt * 44.0f)) / 0.72f);
                        const auto rr = lr * (0.85f + pt * 0.32f);
                        const auto ring_a = smoothstep(2.0f + f, 0.0f, abs(length(rp) - rr)) * f * 0.48f;
                        accum = blend_over(accum, float4(1.0f, 0.604f, 0.204f, ring_a));
                    }
                }
            }
        }
        // Crisp outer wet Fresnel rim halo right along silhouette
        const auto rim_a = smoothstep(3.0f, 0.0f, d) * mix(0.28f, 0.52f, clamp(u.skin_opacity, 0.0f, 1.0f));
        accum = blend_over(accum, float4(0.92f, 0.36f, 0.31f, rim_a));
        if (accum.a < 0.004f) {
            discard_fragment();
        }
        return accum;
    }

    // 2. Inside body: 3D pillow dome normal derived directly from dpdx/dpdy(d)

    const auto depth = max(-d, 0.0f);
    const auto dome_r = 92.0f;
    const auto h_raw = sqrt(clamp(depth / dome_r, 0.0f, 1.0f));
    // Smooth dip along inter-lobe creases for authentic plump fused segments
    const auto h = max(0.02f, h_raw - sample.crease * 0.14f);
    const auto slope = clamp((1.0f - h_raw * 0.72f) * 1.15f, 0.08f, 1.35f);
    const auto n_base = safe_normalize3(float3(n2 * slope, max(h, 0.14f)));
    const auto n_creased = safe_normalize3(n_base + float3(sample.crease_dir * (sample.crease * 0.38f * sin(dot(p, sample.crease_dir) * 0.12f)), 0.0f));
    const auto view = float3(0.0f, 0.0f, 1.0f);
    const auto ndotv = clamp(dot(n_creased, view), 0.0f, 1.0f);
    const auto fresnel = pow(max(1.0f - ndotv, 0.0f), 2.8f);

    // Smooth physiological state across fused seams
    const auto ph = eval_lobe_weights(_ctx, p);
    const auto alpha = clamp(u.skin_opacity, 0.0f, 1.0f);
    const auto gloss_a = mix(0.28f, 0.92f, alpha);

    // Base translucent crimson/oxygenated fleshy dermis
    auto mid_c = mix(float3(0.439f, 0.102f, 0.204f), float3(0.682f, 0.149f, 0.110f), ph.o2);
    auto hi_c = mix(float3(0.596f, 0.188f, 0.322f), float3(0.855f, 0.267f, 0.180f), ph.o2);
    if (ph.infl > 0.05f) {
        const auto inf = clamp(ph.infl * 0.65f, 0.0f, 0.8f);
        mid_c = mix(mid_c, float3(0.933f, 0.345f, 0.102f), inf);
        hi_c = mix(hi_c, float3(1.0f, 0.525f, 0.204f), inf);
    }
    if (ph.blood_vol < 0.72f) {
        const auto pale = clamp((0.72f - ph.blood_vol) * 0.58f, 0.0f, 0.42f);
        mid_c = mix(mid_c, float3(0.580f, 0.424f, 0.416f), pale);
    }

    auto col = mix(float3(0.176f, 0.024f, 0.027f), float3(0.357f, 0.059f, 0.059f), smoothstep(0.0f, 0.28f, h_raw));
    col = mix(col, mid_c, smoothstep(0.24f, 0.66f, h_raw));
    col = mix(col, hi_c, smoothstep(0.58f, 0.98f, h_raw) * 0.72f);

    // Subsurface crimson & violet hairline capillaries (skip 4x fbm2 on flat interior dome)
    const auto rim_bias = smoothstep(0.92f, 0.22f, h_raw);
    if (rim_bias > 0.005f && alpha > 0.01f) {
        const auto w1 = fbm2(p * 0.012f + float2(time * 0.02f, -time * 0.01f));
        const auto w2 = fbm2(p * 0.012f + float2(4.2f, 9.7f));
        const auto wp_cap = p * 0.024f + float2(w1, w2) * 1.4f;
        const auto r_cap1 = 1.0f - smoothstep(0.0f, 0.048f, abs(fbm2(wp_cap) - 0.5f));
        const auto r_cap2 = 1.0f - smoothstep(0.0f, 0.042f, abs(fbm2(wp_cap * 1.7f + float2(17.3f, 5.1f)) - 0.5f));
        col = mix(col, float3(0.769f, 0.141f, 0.173f), r_cap1 * rim_bias * 0.34f);
        col = mix(col, float3(0.455f, 0.110f, 0.282f), r_cap2 * rim_bias * 0.28f);
    }

    // Subtle organic skin pores
    if (alpha > 0.01f && h_raw > 0.15f) {
        const auto pore_grid = vnoise(p * 0.13f + float2(3.1f, 7.4f));
        const auto pore_m = smoothstep(0.82f, 0.96f, pore_grid) * smoothstep(0.15f, 0.6f, h_raw);
        col = mix(col, float3(0.188f, 0.016f, 0.039f), pore_m * 0.16f);
    }

    // Recessed inter-lobe crease fold shading + glistening crease edge
    col = mix(col, float3(0.098f, 0.008f, 0.020f), sample.crease * (0.34f + alpha * 0.34f));

    // Base translucent dermis layer
    accum = float4(col, alpha * 0.90f);

    // 3. Physiological overlays (visible across all X-ray settings)
    if (ph.death_mix > 0.01f) {
        const auto nec = mix(float3(0.290f, 0.243f, 0.298f), float3(0.173f, 0.133f, 0.188f), smoothstep(0.8f, 0.2f, h_raw));
        accum = blend_over(accum, float4(nec, ph.death_mix * 0.72f));
        if (ph.crack_mask > 0.01f) {
            accum = blend_over(accum, float4(0.055f, 0.031f, 0.063f, ph.crack_mask * 0.65f));
        }
    } else {
        if (ph.temp_c > 38.6f) {
            const auto f = clamp((ph.temp_c - 38.6f) / 3.2f, 0.0f, 1.0f);
            accum = blend_over(accum, float4(1.0f, 0.525f, 0.141f, f * 0.34f));
        } else if (ph.infl > 0.12f) {
            accum = blend_over(accum, float4(1.0f, 0.463f, 0.141f, clamp(ph.infl * 0.32f, 0.0f, 0.38f)));
        }
        if (ph.temp_c < 35.0f) {
            const auto cold = clamp((35.0f - ph.temp_c) / 4.2f, 0.0f, 1.0f);
            const auto ice_c = mix(float3(0.690f, 0.808f, 0.965f), float3(0.463f, 0.573f, 0.824f), smoothstep(0.85f, 0.25f, h_raw));
            accum = blend_over(accum, float4(ice_c, cold * 0.34f));
        }
        if (ph.o2 < 0.45f) {
            const auto hy = clamp((0.45f - ph.o2) / 0.45f, 0.0f, 1.0f);
            accum = blend_over(accum, float4(0.322f, 0.102f, 0.455f, hy * 0.40f));
        }
        if (ph.blood_vol < 0.45f) {
            const auto sh = clamp((0.45f - ph.blood_vol) / 0.45f, 0.0f, 1.0f);
            accum = blend_over(accum, float4(0.855f, 0.776f, 0.769f, sh * 0.34f));
        }
    }

    // Soft inner bevel shadow
    const auto bevel_a = smoothstep(-16.0f, -0.5f, d) * (0.28f + alpha * 0.26f);
    accum = blend_over(accum, float4(0.110f, 0.012f, 0.020f, bevel_a));

    // 4. Blinn-Phong + Fresnel wet glossy specular catchlights (THE SHOWSTOPPER)
    const auto sheen_shift = sin(time * 0.9f) * 0.03f;
    const auto light1 = safe_normalize3(float3(-0.46f + sheen_shift, -0.58f, 0.67f));
    const auto half1 = safe_normalize3(light1 + view);
    const auto ndoth1 = clamp(dot(n_creased, half1), 0.0f, 1.0f);
    const auto spec_broad = pow(max(ndoth1, 0.0f), 14.0f) * 0.36f;
    const auto spec_pin = pow(max(ndoth1, 0.0f), 68.0f) * 0.62f;

    // Subtle cool rim bounce light from lower right
    const auto light2 = safe_normalize3(float3(0.55f, 0.45f, 0.70f));
    const auto half2 = safe_normalize3(light2 + view);
    const auto spec_rim = pow(max(dot(n_creased, half2), 0.0f), 22.0f) * 0.14f;

    const auto spec_col = mix(float3(1.0f, 0.72f, 0.62f), float3(1.0f, 0.95f, 0.92f), clamp(spec_pin * 1.6f, 0.0f, 1.0f));
    const auto spec_a = clamp((spec_broad + spec_pin + spec_rim) * gloss_a * (1.0f - ph.death_mix * 0.68f), 0.0f, 0.85f);
    accum = blend_over(accum, float4(spec_col, spec_a));

    // Wet Fresnel rim highlight
    const auto fres_col = select(float3(0.922f, 0.361f, 0.306f), float3(1.0f, 0.525f, 0.439f), ph.panic > 0.4f);
    const auto fres_a = fresnel * gloss_a * select(0.46f, 0.62f, ph.panic > 0.4f) * smoothstep(-32.0f, -1.0f, d);
    accum = blend_over(accum, float4(fres_col, fres_a));

    // Extra glistening wet specular shimmer ripples around freshly grafting lobes (spawn_anim < 0.92)
    auto graft_shimmer = 0.0f;
    for (auto i = 0u; i < n_lobes; i = i + 1u) {
        const auto o = i * STRIDE_LOBE;
        const auto sa = lobes[o + 17u];
        if (sa < 0.92f) {
            const auto t = clamp(sa / 0.92f, 0.0f, 1.0f);
            const auto fade = (1.0f - t) * (1.0f - t * 0.4f);
            const auto c = float2(lobes[o], lobes[o + 1u]);
            const auto lr = max(lobes[o + 2u], lobes[o + 3u]);
            const auto rel = p - c;
            const auto dist = length(rel);
            const auto ang = select(atan2(rel.y, rel.x), 0.0f, dist < 1e-4f);
            const auto env = smoothstep(lr * 1.65f, lr * 0.25f, dist) * fade;
            if (env > 0.005f) {
                const auto ripple = sin(dist * 0.14f - time * 8.5f + ang * 2.0f - t * 10.0f) * 0.5f + 0.5f;
                const auto ridge = pow(ripple, 5.0f);
                const auto wet_band = smoothstep(0.65f, 0.98f, ripple) * (0.45f + 0.55f * fresnel);
                const auto ring_edge = smoothstep(10.0f, 0.0f, abs(dist - lr * (0.68f + t * 0.62f)));
                graft_shimmer = graft_shimmer + (ridge * 0.68f + wet_band * 0.35f + ring_edge * 0.42f) * env;
            }
        }
    }
    if (graft_shimmer > 0.005f) {
        const auto sh_a = clamp(graft_shimmer * mix(0.45f, 0.92f, alpha) * (1.0f - ph.death_mix * 0.7f), 0.0f, 0.88f);
        const auto sh_col = mix(float3(1.0f, 0.76f, 0.66f), float3(1.0f, 0.97f, 0.93f), clamp(graft_shimmer, 0.0f, 1.0f));
        accum = blend_over(accum, float4(sh_col, sh_a));
    }

    // Subtle game specialization tinting & detached/anchor/beacon highlights
    auto g_tint = float3(0.0f);
    auto g_rim = float3(0.0f);
    auto g_rim_a = 0.0f;
    for (auto i = 0u; i < n_lobes; i = i + 1u) {
        const auto o = i * STRIDE_LOBE;
        const auto c = float2(lobes[o], lobes[o + 1u]);
        const auto lr = max(lobes[o + 2u], lobes[o + 3u]);
        const auto ldist = length(p - c);
        if (ldist > lr * 1.18f) { continue; }
        const auto w = smoothstep(lr * 1.15f, lr * 0.35f, ldist);
        const auto lt = int(round(lobes[o + 18u]));
        const auto gf = uint(round(max(lobes[o + 19u], 0.0f)));
        if (lt == LOBE_ALVEOLAR) {
            g_tint = mix(g_tint, float3(0.35f, 0.85f, 0.96f), w * 0.22f);
        } else if (lt == LOBE_MARROW) {
            g_tint = mix(g_tint, float3(0.98f, 0.78f, 0.36f), w * 0.20f);
        } else if (lt == LOBE_RESERVOIR) {
            g_tint = mix(g_tint, float3(0.95f, 0.16f, 0.32f), w * 0.18f);
        }
        if ((gf & GFLAG_DETACHED) != 0u) {
            const auto pulse = 0.5f + 0.5f * sin(time * 9.0f);
            g_rim = mix(g_rim, float3(0.75f, 0.28f, 0.78f), w);
            g_rim_a = max(g_rim_a, (0.35f + pulse * 0.45f) * w);
        } else if ((gf & GFLAG_BEACON) != 0u) {
            const auto pulse = 0.5f + 0.5f * sin(time * 5.0f);
            g_rim = mix(g_rim, float3(0.28f, 0.96f, 0.68f), w);
            g_rim_a = max(g_rim_a, (0.28f + pulse * 0.30f) * w);
        } else if ((gf & GFLAG_ANCHOR) != 0u) {
            g_rim = mix(g_rim, float3(0.98f, 0.82f, 0.42f), w);
            g_rim_a = max(g_rim_a, 0.24f * w);
        }
    }
    if (length(g_tint) > 0.001f) {
        accum = blend_over(accum, float4(g_tint, 0.18f * (1.0f - ph.death_mix * 0.75f)));
    }
    if (g_rim_a > 0.005f) {
        const auto edge_band = smoothstep(-28.0f, -2.0f, d);
        accum = blend_over(accum, float4(g_rim, g_rim_a * edge_band * 0.85f));
    }

    // Soft AA edge right at SDF boundary
    const auto edge_fade = smoothstep(aa, -aa, d);
    return float4(accum.rgb, accum.a * edge_fade);
}

struct GridItemOut {
    float4 pos [[position]];
    float2 local_p;
    int item_kind [[flat]];
    int sub_kind [[flat]];
    float state [[flat]];
    float progress [[flat]];
};

vertex GridItemOut vs_grid_item(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    GridItemOut out = {};
    const auto n = uint(max(u.grid_item_count, 0.0f));
    if (iid >= n) {
        out.pos = float4(2.0f, 2.0f, 0.0f, 1.0f);
        out.local_p = float2(0.0f);
        out.item_kind = -1;
        out.sub_kind = 0;
        out.state = 0.0f;
        out.progress = 0.0f;
        return out;
    }
    const auto o = iid * STRIDE_GRID_ITEM;
    const auto cx = grid_items[o];
    const auto cy = grid_items[o + 1u];
    const auto kind = int(round(grid_items[o + 4u]));
    const auto sub = int(round(grid_items[o + 5u]));
    const auto st = grid_items[o + 6u];
    const auto prog = grid_items[o + 7u];
    const auto half_sz = select(104.0f, 118.0f, kind == ITEM_ANCHOR || kind == ITEM_BEACON);
    const auto corner = quad_corner(vid);
    const auto wp = float2(cx, cy) + corner * half_sz;
    out.pos = world_to_ndc(_ctx, wp);
    out.local_p = corner * half_sz;
    out.item_kind = kind;
    out.sub_kind = sub;
    out.state = st;
    out.progress = prog;
    return out;
}

fragment float4 fs_grid_item(
    GridItemOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto p = in.local_p;
    const auto d = length(p);
    const auto t = u.time_sec;
    const auto aa = max(world_pixel_size(_ctx) * 1.4f, 1.0f);

    if (in.item_kind == ITEM_SLOT) {
        if (in.state > 1.5f) { discard_fragment(); } // occupied
        const auto box_d = sd_rounded_box(p, float2(0.0f), 84.0f, 84.0f, 22.0f);
        const auto border = smoothstep(aa + 1.5f, 0.0f, abs(box_d));
        const auto ang = atan2(p.y, p.x);
        const auto dash = smoothstep(-0.1f, 0.1f, sin(ang * 16.0f));
        if (in.state > 0.5f) {
            // Graftable adjacent slot
            const auto pulse = 0.72f + 0.28f * sin(t * 2.8f);
            const auto fill_a = smoothstep(aa, -aa, box_d) * 0.045f;
            const auto a = clamp(fill_a + border * dash * 0.36f * pulse, 0.0f, 0.65f);
            if (a < 0.005f) { discard_fragment(); }
            return float4(0.95f, 0.56f, 0.44f, a);
        } else {
            // Distant grid cell
            const auto a = border * dash * 0.11f;
            if (a < 0.005f) { discard_fragment(); }
            return float4(0.75f, 0.35f, 0.32f, a);
        }
    }

    if (in.item_kind == ITEM_ANCHOR) {
        const auto ring = smoothstep(3.2f + aa, 0.0f, abs(d - 102.0f));
        const auto glow = smoothstep(14.0f, 0.0f, abs(d - 102.0f)) * 0.22f;
        const auto ang = atan2(p.y, p.x);
        const auto segs = smoothstep(-0.2f, 0.2f, sin(ang * 4.0f + 0.78f));
        const auto a = clamp(ring * segs * 0.72f + glow * 0.55f, 0.0f, 0.85f);
        if (a < 0.005f) { discard_fragment(); }
        return float4(0.98f, 0.78f, 0.38f, a);
    }

    if (in.item_kind == ITEM_BEACON) {
        const auto pulse = 0.65f + 0.35f * sin(t * 3.8f);
        const auto outer = smoothstep(3.6f + aa, 0.0f, abs(d - 98.0f));
        const auto inner = smoothstep(2.4f + aa, 0.0f, abs(d - 42.0f)) * 0.65f;
        const auto ang = atan2(-p.y, -p.x);
        const auto norm_a = (ang + PI) / TWO_PI; // 0..1 clockwise from top
        const auto arc_on = smoothstep(in.progress + 0.015f, in.progress - 0.015f, norm_a);
        const auto prog_ring = smoothstep(6.2f + aa, 0.0f, abs(d - 98.0f)) * arc_on * step(0.005f, in.progress);
        const auto col = mix(float3(0.22f, 0.88f, 0.64f), float3(0.55f, 1.0f, 0.82f), in.state * 0.5f + prog_ring * 0.5f);
        const auto glow = smoothstep(80.0f, 12.0f, d) * (0.06f + in.state * 0.14f) * pulse;
        const auto a = clamp(outer * 0.52f * pulse + inner * 0.55f + prog_ring * 0.95f + glow, 0.0f, 0.95f);
        if (a < 0.005f) { discard_fragment(); }
        return float4(col, a);
    }

    if (in.item_kind == ITEM_ARTIFACT) {
        const auto bob = sin(t * 3.2f + float(in.sub_kind) * 1.1f) * 4.5f;
        const auto lp = float2(p.x, p.y - bob);
        const auto ld = length(lp);
        auto col = float3(0.98f, 0.80f, 0.34f);
        if (in.sub_kind == 1) { col = float3(0.98f, 0.78f, 0.28f); } // Biomass
        else if (in.sub_kind == 2) { col = float3(0.32f, 0.86f, 0.98f); } // Hemo Coil
        else if (in.sub_kind == 3) { col = float3(0.98f, 0.94f, 0.38f); } // Rapid Cap
        else if (in.sub_kind == 4) { col = float3(0.45f, 0.78f, 1.0f); } // Coolant
        else if (in.sub_kind == 5) { col = float3(0.98f, 0.55f, 0.82f); } // Free Graft
        else if (in.sub_kind == 6) { col = float3(0.38f, 0.96f, 0.62f); } // Quarantine

        const auto halo = smoothstep(46.0f, 10.0f, ld) * (0.28f + 0.12f * sin(t * 4.2f));
        const auto ring = smoothstep(2.6f + aa, 0.0f, abs(ld - 28.0f)) * 0.88f;
        const auto core_d = sd_rounded_box(lp, float2(0.0f), 14.0f, 14.0f, 6.0f);
        const auto core_fill = smoothstep(aa, -aa, core_d);
        const auto spec = smoothstep(10.0f, 0.0f, length(lp - float2(-5.0f, -5.0f))) * core_fill * 0.65f;
        auto out_c = mix(col * 0.75f, col, core_fill);
        out_c = mix(out_c, float3(1.0f, 0.98f, 0.94f), spec);
        const auto a = clamp(halo + ring + core_fill * 0.92f, 0.0f, 0.98f);
        if (a < 0.005f) { discard_fragment(); }
        return float4(out_c, a);
    }

    discard_fragment();
    return float4(0.0f);
}

struct HazardOut {
    float4 pos [[position]];
    float2 world_p;
    float hx [[flat]];
    float hy [[flat]];
    float tx [[flat]];
    float ty [[flat]];
    int kind [[flat]];
    float frac [[flat]];
    float rad [[flat]];
    int flags [[flat]];
};

vertex HazardOut vs_hazard(
    uint vid [[vertex_id]],
    uint iid [[instance_id]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    HazardOut out = {};
    const auto n = uint(max(u.hazard_count, 0.0f));
    if (iid >= n) {
        out.pos = float4(2.0f, 2.0f, 0.0f, 1.0f);
        out.world_p = float2(0.0f);
        out.hx = 0.0f; out.hy = 0.0f; out.tx = 0.0f; out.ty = 0.0f;
        out.kind = -1; out.frac = 0.0f; out.rad = 1.0f; out.flags = 0;
        return out;
    }
    const auto o = iid * STRIDE_HAZARD;
    const auto hx = hazards[o];
    const auto hy = hazards[o + 1u];
    const auto tx = hazards[o + 2u];
    const auto ty = hazards[o + 3u];
    const auto kind = int(round(hazards[o + 4u]));
    const auto timer = max(hazards[o + 5u], 0.0f);
    const auto max_t = max(hazards[o + 6u], 0.001f);
    const auto rad = max(hazards[o + 7u], 10.0f);
    const auto fl = int(round(hazards[o + 9u]));

    const auto pad = rad + 36.0f;
    const auto bmin = float2(min(hx, tx) - pad, min(hy, ty) - pad);
    const auto bmax = float2(max(hx, tx) + pad, max(hy, ty) + pad);
    const auto bc = (bmin + bmax) * 0.5f;
    const auto bh = (bmax - bmin) * 0.5f;
    const auto wp = bc + quad_corner(vid) * bh;

    out.pos = world_to_ndc(_ctx, wp);
    out.world_p = wp;
    out.hx = hx; out.hy = hy; out.tx = tx; out.ty = ty;
    out.kind = kind;
    out.frac = clamp(timer / max_t, 0.0f, 1.0f);
    out.rad = rad;
    out.flags = fl;
    return out;
}

fragment float4 fs_hazard(
    HazardOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    device const float* lobes [[buffer(1)]],
    device const float* vessels [[buffer(2)]],
    device const float* organs [[buffer(3)]],
    device const float* cells [[buffer(4)]],
    device const float* links [[buffer(5)]],
    device const float* hazards [[buffer(6)]],
    device const float* grid_items [[buffer(7)]]
) {
    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };
    (void)_ctx;

    const auto p = in.world_p;
    const auto hp = float2(in.hx, in.hy);
    const auto tp = float2(in.tx, in.ty);
    const auto d_h = length(p - hp);
    const auto d_t = length(p - tp);
    const auto t = u.time_sec;
    const auto aa = max(world_pixel_size(_ctx) * 1.4f, 1.0f);

    if (in.flags == 2) {
        // Blocked/deflected puff
        const auto a = smoothstep(in.rad * 1.2f, 0.0f, d_h) * in.frac * 0.8f;
        if (a < 0.005f) { discard_fragment(); }
        return float4(0.45f, 0.96f, 0.72f, a);
    }

    if (in.kind == HAZ_SPORE_CLOUD) {
        const auto seg_d = sd_segment_t(p, hp, tp).x;
        const auto path_line = smoothstep(2.2f + aa, 0.0f, seg_d) * 0.16f;
        const auto target_ring = smoothstep(2.8f + aa, 0.0f, abs(d_t - 18.0f)) * (0.45f + 0.35f * sin(t * 7.0f));
        const auto wob = 1.0f + 0.14f * sin(atan2(p.y - hp.y, p.x - hp.x) * 5.0f + t * 4.5f);
        const auto cloud = smoothstep(in.rad * wob, in.rad * 0.15f, d_h);
        const auto core = smoothstep(in.rad * 0.45f, 0.0f, d_h);
        const auto col = mix(float3(0.32f, 0.92f, 0.24f), float3(0.84f, 1.0f, 0.42f), core);
        const auto a = clamp(cloud * 0.62f + target_ring * 0.8f + path_line, 0.0f, 0.94f);
        if (a < 0.005f) { discard_fragment(); }
        return float4(col, a);
    }

    if (in.kind == HAZ_LACERATOR) {
        const auto seg_d = sd_segment_t(p, hp, tp).x;
        const auto urgency = 1.0f - in.frac;
        const auto blink = 0.55f + 0.45f * sin(t * (10.0f + urgency * 18.0f));
        const auto line_a = smoothstep(2.6f + aa, 0.0f, seg_d) * (0.4f + urgency * 0.45f) * blink;
        const auto tgt_r = 22.0f + in.frac * 18.0f;
        const auto tgt_ring = smoothstep(3.0f + aa, 0.0f, abs(d_t - tgt_r)) * 0.85f * blink;
        const auto dir = safe_normalize(tp - hp);
        const auto nrm = float2(-dir.y, dir.x);
        const auto rel = p - hp;
        const auto fwd = dot(rel, dir);
        const auto lat = abs(dot(rel, nrm));
        const auto barb_m = step(-in.rad * 0.7f, fwd) * step(fwd, in.rad * 0.9f) * smoothstep(in.rad * 0.42f * (1.0f - fwd / (in.rad * 1.1f)), 0.0f, lat);
        const auto col = mix(float3(1.0f, 0.24f, 0.26f), float3(1.0f, 0.88f, 0.42f), barb_m * 0.45f + urgency * 0.25f);
        const auto a = clamp(line_a + tgt_ring + barb_m * 0.95f, 0.0f, 0.98f);
        if (a < 0.005f) { discard_fragment(); }
        return float4(col, a);
    }

    if (in.kind == HAZ_CYST) {
        const auto urgency = 1.0f - in.frac;
        const auto pulse = 1.0f + sin(t * (5.0f + urgency * 14.0f)) * (0.06f + urgency * 0.12f);
        const auto r = in.rad * pulse;
        const auto sac = smoothstep(r + aa, r - aa, d_h);
        const auto inner = smoothstep(r * 0.65f, 0.0f, d_h);
        const auto ang = atan2(-(p.y - hp.y), -(p.x - hp.x));
        const auto norm_a = (ang + PI) / TWO_PI;
        const auto arc = smoothstep(in.frac + 0.02f, in.frac - 0.02f, norm_a);
        const auto ring = smoothstep(3.8f + aa, 0.0f, abs(d_h - (r + 7.0f))) * arc;
        const auto rim = smoothstep(2.5f + aa, 0.0f, abs(d_h - r)) * 0.88f;
        const auto sac_col = mix(float3(0.46f, 0.12f, 0.48f), float3(0.95f, 0.86f, 0.24f), inner * (0.45f + urgency * 0.45f));
        const auto out_c = mix(sac_col, float3(1.0f, 0.36f, 0.28f), ring);
        const auto a = clamp(sac * 0.88f + ring * 0.95f + rim * 0.6f, 0.0f, 0.98f);
        if (a < 0.005f) { discard_fragment(); }
        return float4(out_c, a);
    }

    discard_fragment();
    return float4(0.0f);
}
