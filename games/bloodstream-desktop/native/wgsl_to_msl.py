#!/usr/bin/env python3
"""Deterministic 1:1 WGSL -> Metal Shading Language translator for Bloodstream shaders.

Reads  apps/web/public/game_shaders.wgsl
Writes games/bloodstream-desktop/native/game_shaders.metal.inc

Usage:
    python3 games/bloodstream-desktop/native/wgsl_to_msl.py
"""
from __future__ import annotations

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[3]
SRC = ROOT / "apps" / "web" / "public" / "game_shaders.wgsl"
DST = pathlib.Path(__file__).resolve().parent / "game_shaders.metal.inc"

CTX_GLOBALS = [
    "u",
    "lobes",
    "vessels",
    "organs",
    "cells",
    "links",
    "hazards",
    "grid_items",
]

STORAGE_NAMES = CTX_GLOBALS[1:]

TYPE_MAP = {
    "f32": "float",
    "i32": "int",
    "u32": "uint",
    "vec2f": "float2",
    "vec3f": "float3",
    "vec4f": "float4",
    "vec2i": "int2",
    "vec3i": "int3",
    "vec4i": "int4",
    "vec2u": "uint2",
    "vec3u": "uint3",
    "vec4u": "uint4",
    "vec2<f32>": "float2",
    "vec3<f32>": "float3",
    "vec4<f32>": "float4",
    "vec2<i32>": "int2",
    "vec3<i32>": "int3",
    "vec4<i32>": "int4",
    "vec2<u32>": "uint2",
    "vec3<u32>": "uint3",
    "vec4<u32>": "uint4",
}

IDENT_RE = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]*\b")


def map_type(t: str) -> str:
    t = t.strip()
    if t in TYPE_MAP:
        return TYPE_MAP[t]
    return t


def strip_comments_keep_lines(s: str) -> str:
    return re.sub(r"//.*", "", s)


def find_matching(s: str, start: int, open_ch: str, close_ch: str) -> int:
    depth = 0
    i = start
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == "/" and i + 1 < n and s[i + 1] == "/":
            nl = s.find("\n", i)
            i = n if nl == -1 else nl + 1
            continue
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    raise ValueError(f"Unmatched {open_ch} at index {start}")


def split_top_level_commas(s: str) -> list[str]:
    parts: list[str] = []
    depth = 0
    start = 0
    i = 0
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == "/" and i + 1 < n and s[i + 1] == "/":
            nl = s.find("\n", i)
            i = n if nl == -1 else nl + 1
            continue
        if ch in "([{<":
            depth += 1
        elif ch in ")]}>":
            depth = max(0, depth - 1)
        elif ch == "," and depth == 0:
            part = s[start:i].strip()
            if part:
                parts.append(part)
            start = i + 1
        i += 1
    tail = s[start:].strip()
    if tail:
        parts.append(tail)
    return parts


def parse_top_level(src: str):
    """Split WGSL into ordered top-level items: const, struct, fn, skip(group/binding)."""
    items = []
    i = 0
    n = len(src)
    while i < n:
        # Skip whitespace and comments
        while i < n and src[i] in " \t\r\n":
            i += 1
        if i >= n:
            break
        if src.startswith("//", i):
            nl = src.find("\n", i)
            i = n if nl == -1 else nl + 1
            continue
        if src.startswith("@group", i):
            semi = src.find(";", i)
            i = n if semi == -1 else semi + 1
            continue
        if src.startswith("const ", i):
            semi = src.find(";", i)
            items.append(("const", src[i : semi + 1].strip()))
            i = semi + 1
            continue
        if src.startswith("struct ", i):
            ob = src.find("{", i)
            cb = find_matching(src, ob, "{", "}")
            items.append(("struct", src[i : cb + 1].strip()))
            i = cb + 1
            continue
        stage = None
        if src.startswith("@vertex", i):
            stage = "vertex"
            i += len("@vertex")
        elif src.startswith("@fragment", i):
            stage = "fragment"
            i += len("@fragment")
        while i < n and src[i] in " \t\r\n":
            i += 1
        if src.startswith("fn ", i):
            op = src.find("(", i)
            cp = find_matching(src, op, "(", ")")
            ob = src.find("{", cp)
            cb = find_matching(src, ob, "{", "}")
            name = src[i + 3 : op].strip()
            params = src[op + 1 : cp].strip()
            ret_raw = src[cp + 1 : ob].strip()
            ret = ret_raw[2:].strip() if ret_raw.startswith("->") else "void"
            body = src[ob + 1 : cb]
            items.append(("fn", (stage, name, params, ret, body)))
            i = cb + 1
            continue
        raise ValueError(f"Unexpected WGSL token near index {i}: {src[i:i+60]!r}")
    return items


def transform_struct(raw: str) -> tuple[str, str]:
    m = re.match(r"struct\s+(\w+)\s*\{([\s\S]*)\}", raw)
    assert m
    name = m.group(1)
    body = m.group(2)
    lines = [f"struct {name} {{"]
    for raw_line in body.splitlines():
        comment = ""
        code = raw_line
        if "//" in raw_line:
            idx = raw_line.index("//")
            code = raw_line[:idx]
            comment = " " + raw_line[idx:].strip()
        code = code.strip().rstrip(",")
        if not code:
            continue
        is_pos = "@builtin(position)" in code
        is_flat = "@interpolate(flat)" in code
        code = re.sub(r"@builtin\([^)]*\)\s*", "", code)
        code = re.sub(r"@location\([^)]*\)\s*", "", code)
        code = re.sub(r"@interpolate\([^)]*\)\s*", "", code)
        fm = re.match(r"(\w+)\s*:\s*(.+)", code.strip())
        if not fm:
            raise ValueError(f"Bad struct field in {name}: {raw_line!r}")
        fname = fm.group(1)
        ftype = map_type(fm.group(2))
        if ftype in ("int", "uint") and name != "FrameUniforms" and name.endswith("Out"):
            is_flat = True
        attrs = []
        if is_pos:
            attrs.append("[[position]]")
        if is_flat:
            attrs.append("[[flat]]")
        attr_str = (" " + " ".join(attrs)) if attrs else ""
        lines.append(f"    {ftype} {fname}{attr_str};{comment}")
    lines.append("};")
    return name, "\n".join(lines)


def append_float_suffix(s: str) -> str:
    # Convert unsuffixed decimal/scientific float literals to explicit `f` (32-bit float)
    # so both MSL and C++17 host syntax checks match exact f32 types.
    return re.sub(
        r"(?<![A-Za-z0-9_.])(\d+\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+)(?![A-Za-z0-9_fF])",
        r"\1f",
        s,
    )


def strip_trailing_commas(s: str) -> str:
    return re.sub(r",(\s*[)\]}])", r"\1", s)


def transform_const(raw: str) -> str:
    m = re.match(r"const\s+(\w+)\s*:\s*([^=]+)=\s*([^;]+);", raw)
    assert m, f"Bad const: {raw!r}"
    name = m.group(1)
    ctype = map_type(m.group(2))
    val = append_float_suffix(m.group(3).strip())
    return f"constant {ctype} {name} = {val};"


def mask_comments(s: str) -> tuple[str, list[str]]:
    comments: list[str] = []

    def repl(m: re.Match[str]) -> str:
        comments.append(m.group(0))
        return f"\x00C{len(comments) - 1}\x00"

    return re.sub(r"//.*", repl, s), comments


def unmask_comments(s: str, comments: list[str]) -> str:
    return re.sub(r"\x00C(\d+)\x00", lambda m: comments[int(m.group(1))], s)


def replace_types_in_expr(s: str) -> str:
    s = re.sub(r"\bdpdx\s*\(", "dfdx(", s)
    s = re.sub(r"\bdpdy\s*\(", "dfdy(", s)
    s = re.sub(r"\bdpdxFine\s*\(", "dfdx(", s)
    s = re.sub(r"\bdpdyFine\s*\(", "dfdy(", s)
    s = re.sub(r"\bdpdxCoarse\s*\(", "dfdx(", s)
    s = re.sub(r"\bdpdyCoarse\s*\(", "dfdy(", s)
    s = re.sub(r"\binverseSqrt\s*\(", "rsqrt(", s)
    s = re.sub(r"\bbitcast<u32>\s*\(", "as_type<uint>(", s)
    s = re.sub(r"\bbitcast<i32>\s*\(", "as_type<int>(", s)
    s = re.sub(r"\bbitcast<f32>\s*\(", "as_type<float>(", s)
    # Replace WGSL type names (avoid replacing field names after '.')
    for wgsl_t, msl_t in sorted(TYPE_MAP.items(), key=lambda kv: -len(kv[0])):
        if "<" in wgsl_t:
            s = s.replace(wgsl_t, msl_t)
        else:
            s = re.sub(rf"(?<!\.)\b{re.escape(wgsl_t)}\b", msl_t, s)
    return s


def convert_struct_ctors(s: str, struct_names: set[str]) -> str:
    """Convert StructName(a, b, c) into StructName{ a, b, c }."""
    pattern = re.compile(r"\b(" + "|".join(sorted(struct_names)) + r")\s*\(")
    out = []
    pos = 0
    while True:
        m = pattern.search(s, pos)
        if not m:
            out.append(s[pos:])
            break
        # Do not convert after 'struct ' or 'return ' is fine
        before = s[max(0, m.start() - 1) : m.start()]
        if before == ".":
            out.append(s[pos : m.end()])
            pos = m.end()
            continue
        open_idx = m.end() - 1
        close_idx = find_matching(s, open_idx, "(", ")")
        inner = convert_struct_ctors(s[open_idx + 1 : close_idx], struct_names)
        out.append(s[pos : m.start()])
        out.append(f"{m.group(1)}{{ {inner} }}")
        pos = close_idx + 1
    return "".join(out)


def rewrite_local_decls(s: str) -> str:
    # Handle array<T, N>(...) initializers: var name = array<T, N>(...);
    def arr_repl(m: re.Match[str]) -> str:
        kw, name, elem, count, elems = m.group(1), m.group(2), m.group(3), m.group(4), m.group(5)
        prefix = "const " if kw == "let" else ""
        return f"{prefix}{map_type(elem)} {name}[{count.strip()}] = {{ {elems.strip()} }};"

    s = re.sub(
        r"\b(let|var)\s+(\w+)\s*=\s*array<\s*([^,>]+)\s*,\s*([^>]+)>\s*\(([\s\S]*?)\)\s*;",
        arr_repl,
        s,
    )
    # Typed let/var with initializer
    s = re.sub(
        r"\blet\s+(\w+)\s*:\s*([^=;]+?)\s*=\s*",
        lambda m: f"const {map_type(m.group(2))} {m.group(1)} = ",
        s,
    )
    s = re.sub(
        r"\bvar\s+(\w+)\s*:\s*([^=;]+?)\s*=\s*",
        lambda m: f"{map_type(m.group(2))} {m.group(1)} = ",
        s,
    )
    # Typed var without initializer
    s = re.sub(
        r"\bvar\s+(\w+)\s*:\s*([^=;]+?)\s*;",
        lambda m: f"{map_type(m.group(2))} {m.group(1)} = {{}};",
        s,
    )
    # Untyped let/var
    s = re.sub(r"\blet\s+(\w+)\s*=\s*", r"const auto \1 = ", s)
    s = re.sub(r"\bvar\s+(\w+)\s*=\s*", r"auto \1 = ", s)
    return s


def rewrite_ctx_access(s: str, shadowed: set[str]) -> str:
    # u.field -> _ctx.u->field (when u is not shadowed)
    if "u" not in shadowed:
        s = re.sub(r"(?<!\.)\bu\.", "_ctx.u->", s)
    for arr in STORAGE_NAMES:
        if arr not in shadowed:
            s = re.sub(rf"(?<!\.)\b{arr}\s*\[", f"_ctx.{arr}[", s)
    return s


def rewrite_helper_calls(s: str, ctx_helpers: set[str]) -> str:
    # Pass _ctx as the first argument to helper functions that require it.
    if not ctx_helpers:
        return s
    pattern = re.compile(r"\b(" + "|".join(sorted(ctx_helpers, key=len, reverse=True)) + r")\s*\(")
    out = []
    pos = 0
    while True:
        m = pattern.search(s, pos)
        if not m:
            out.append(s[pos:])
            break
        before = s[max(0, m.start() - 1) : m.start()]
        if before == ".":
            out.append(s[pos : m.end()])
            pos = m.end()
            continue
        open_idx = m.end() - 1
        close_idx = find_matching(s, open_idx, "(", ")")
        inner = rewrite_helper_calls(s[open_idx + 1 : close_idx], ctx_helpers)
        stripped = inner.strip()
        new_inner = f"_ctx, {stripped}" if stripped else "_ctx"
        out.append(s[pos : m.start()])
        out.append(f"{m.group(1)}({new_inner})")
        pos = close_idx + 1
    return "".join(out)


def fn_uses_direct_ctx(body: str, params_raw: str) -> bool:
    clean = strip_comments_keep_lines(body)
    param_names = set()
    for p in split_top_level_commas(params_raw):
        p = re.sub(r"@\w+(?:\([^)]*\))?\s*", "", p).strip()
        if ":" in p:
            param_names.add(p.split(":", 1)[0].strip())
    if "u" not in param_names and re.search(r"(?<!\.)\bu\.", clean):
        return True
    for arr in STORAGE_NAMES:
        if arr not in param_names and re.search(rf"(?<!\.)\b{arr}\s*\[", clean):
            return True
    return False


def compute_ctx_helpers(fn_items) -> set[str]:
    direct: set[str] = set()
    calls: dict[str, set[str]] = {}
    all_helpers: set[str] = set()
    for stage, name, params, _ret, body in fn_items:
        if stage is None:
            all_helpers.add(name)
        if fn_uses_direct_ctx(body, params):
            direct.add(name)
        clean = strip_comments_keep_lines(body)
        calls[name] = set(IDENT_RE.findall(clean))
    need = {n for n in direct if n in all_helpers}
    changed = True
    while changed:
        changed = False
        for h in all_helpers:
            if h not in need and (calls[h] & need):
                need.add(h)
                changed = True
    return need


def transform_params(stage: str | None, params_raw: str, needs_ctx: bool) -> list[str]:
    out: list[str] = []
    if stage is None:
        if needs_ctx:
            out.append("thread const ArenaCtx& _ctx")
        for p in split_top_level_commas(params_raw):
            pm = re.match(r"(\w+)\s*:\s*(.+)", p.strip())
            assert pm, f"Bad helper param: {p!r}"
            out.append(f"{map_type(pm.group(2))} {pm.group(1)}")
        return out

    # Entry point: stage-in / builtins first, then buffers 0..7
    for p in split_top_level_commas(params_raw):
        p = p.strip()
        bm = re.match(r"@builtin\((\w+)\)\s*(\w+)\s*:\s*(.+)", p)
        if bm:
            bname, pname, ptype = bm.group(1), bm.group(2), map_type(bm.group(3))
            msl_attr = {
                "vertex_index": "[[vertex_id]]",
                "instance_index": "[[instance_id]]",
                "position": "[[position]]",
            }[bname]
            out.append(f"{ptype} {pname} {msl_attr}")
            continue
        pm = re.match(r"(\w+)\s*:\s*(.+)", p)
        assert pm, f"Bad entry param: {p!r}"
        pname, ptype = pm.group(1), map_type(pm.group(2))
        if stage == "fragment":
            out.append(f"{ptype} {pname} [[stage_in]]")
        else:
            out.append(f"{ptype} {pname}")

    out.extend([
        "constant FrameUniforms& u [[buffer(0)]]",
        "device const float* lobes [[buffer(1)]]",
        "device const float* vessels [[buffer(2)]]",
        "device const float* organs [[buffer(3)]]",
        "device const float* cells [[buffer(4)]]",
        "device const float* links [[buffer(5)]]",
        "device const float* hazards [[buffer(6)]]",
        "device const float* grid_items [[buffer(7)]]",
    ])
    return out


def main() -> int:
    src = SRC.read_text()
    items = parse_top_level(src)

    struct_names: set[str] = set()
    fn_items = [val for kind, val in items if kind == "fn"]
    ctx_helpers = compute_ctx_helpers(fn_items)

    for kind, val in items:
        if kind == "struct":
            m = re.match(r"struct\s+(\w+)", val)
            if m:
                struct_names.add(m.group(1))

    out_lines = [
        "// Generated from apps/web/public/game_shaders.wgsl by wgsl_to_msl.py.",
        "// Do not edit by hand; regenerate after changing game_shaders.wgsl.",
        "#include <metal_stdlib>",
        "using namespace metal;",
        "",
    ]

    emitted_ctx = False
    for kind, val in items:
        if kind == "const":
            out_lines.append(transform_const(val))
        elif kind == "struct":
            sname, stext = transform_struct(val)
            out_lines.append("")
            out_lines.append(stext)
            if sname == "FrameUniforms" and not emitted_ctx:
                out_lines.extend([
                    "",
                    "struct ArenaCtx {",
                    "    constant FrameUniforms* u;",
                    "    device const float* lobes;",
                    "    device const float* vessels;",
                    "    device const float* organs;",
                    "    device const float* cells;",
                    "    device const float* links;",
                    "    device const float* hazards;",
                    "    device const float* grid_items;",
                    "};",
                ])
                emitted_ctx = True
        elif kind == "fn":
            stage, name, params_raw, ret_raw, body = val
            ret = re.sub(r"@location\(\d+\)\s*", "", ret_raw).strip()
            ret = map_type(ret)
            needs_ctx = (stage is not None) or (name in ctx_helpers)
            msl_params = transform_params(stage, params_raw, needs_ctx)

            shadowed: set[str] = set()
            if stage is None:
                for p in split_top_level_commas(params_raw):
                    if ":" in p:
                        shadowed.add(p.split(":", 1)[0].strip())

            masked, comments = mask_comments(body)
            masked = rewrite_local_decls(masked)
            masked = replace_types_in_expr(masked)
            masked = re.sub(r"\bdiscard\s*;", "discard_fragment();", masked)
            masked = convert_struct_ctors(masked, struct_names)
            masked = rewrite_helper_calls(masked, ctx_helpers)
            if stage is None:
                masked = rewrite_ctx_access(masked, shadowed)
            masked = append_float_suffix(masked)
            masked = strip_trailing_commas(masked)
            body_out = unmask_comments(masked, comments)

            qual = ""
            if stage == "vertex":
                qual = "vertex "
            elif stage == "fragment":
                qual = "fragment "

            sig_params = ", ".join(msl_params)
            if len(sig_params) > 100:
                sig_params = "\n    " + ",\n    ".join(msl_params) + "\n"
            out_lines.append("")
            out_lines.append(f"{qual}{ret} {name}({sig_params}) {{")
            if stage is not None:
                out_lines.append("    const ArenaCtx _ctx = { &u, lobes, vessels, organs, cells, links, hazards, grid_items };")
                out_lines.append("    (void)_ctx;")
            out_lines.append(body_out.rstrip())
            out_lines.append("}")

    DST.write_text("\n".join(out_lines) + "\n")
    print(f"wrote {DST} ({len(out_lines)} lines, {len(ctx_helpers)} ctx helpers)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
