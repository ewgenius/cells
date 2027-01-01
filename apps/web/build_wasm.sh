#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_GAME_WASM="$SCRIPT_DIR/public/bloodstream-game.wasm"
OUT_FLOCK_WASM="$SCRIPT_DIR/public/flock.wasm"
OUT_NEON_WASM="$SCRIPT_DIR/public/neoncity.wasm"
OUT_ROBOT_WASM="$SCRIPT_DIR/public/robot.wasm"
OUT_TESS_WASM="$SCRIPT_DIR/public/tesseract.wasm"
OUT_MTX_WASM="$SCRIPT_DIR/public/matrix.wasm"
OUT_ARTERY_WASM="$SCRIPT_DIR/public/artery.wasm"
OUT_DOCS_WASM="$SCRIPT_DIR/public/docs.wasm"
OUT_HEAD_WASM="$SCRIPT_DIR/public/head.wasm"
OUT_TORN_WASM="$SCRIPT_DIR/public/tornado.wasm"

SERVE=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --serve)
            SERVE=1
            shift
            ;;
        -h|--help)
            echo "usage: $(basename "$0") [--serve]"
            exit 0
            ;;
        *)
            echo "error: unknown argument: $1" >&2
            echo "usage: $(basename "$0") [--serve]" >&2
            exit 2
            ;;
    esac
done

TMP_DIR=""
cleanup() {
    if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
        rm -rf "$TMP_DIR"
    fi
}
trap cleanup EXIT

if command -v wasm-ld >/dev/null 2>&1; then
    export BLOOD_WASM_LD="$(command -v wasm-ld)"
else
    RUST_LLD=""
    for cand in "$HOME/.rustup/toolchains/stable"*"/lib/rustlib/"*"/bin/rust-lld"; do
        if [[ -x "$cand" ]]; then
            RUST_LLD="$cand"
            break
        fi
    done
    if [[ -z "$RUST_LLD" ]]; then
        for cand in "$HOME/.rustup/toolchains/"*"/lib/rustlib/"*"/bin/rust-lld"; do
            if [[ -x "$cand" ]]; then
                RUST_LLD="$cand"
                break
            fi
        done
    fi
    if [[ -z "$RUST_LLD" ]]; then
        echo "error: neither wasm-ld nor rustup's rust-lld was found" >&2
        exit 1
    fi
    TMP_DIR="$(mktemp -d)"
    WRAPPER="$TMP_DIR/wasm-ld"
    cat > "$WRAPPER" <<EOF
#!/bin/sh
exec "$RUST_LLD" -flavor wasm "\$@"
EOF
    chmod +x "$WRAPPER"
    export BLOOD_WASM_LD="$WRAPPER"
fi

echo "Using BLOOD_WASM_LD=$BLOOD_WASM_LD"
echo "Building bloodstream-game, flock, neoncity, robot, tesseract, matrix, artery, docs, head & tornado WASM modules -> $OUT_GAME_WASM, $OUT_FLOCK_WASM, $OUT_NEON_WASM, $OUT_ROBOT_WASM, $OUT_TESS_WASM, $OUT_MTX_WASM, $OUT_ARTERY_WASM, $OUT_DOCS_WASM, $OUT_HEAD_WASM, $OUT_TORN_WASM"

mkdir -p "$SCRIPT_DIR/public"

(
    cd "$REPO_ROOT"
    blood build bloodstream-game --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_GAME_WASM"
    blood build example-flock --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_FLOCK_WASM"
    blood build example-neoncity --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_NEON_WASM"
    blood build example-robot --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_ROBOT_WASM"
    blood build example-tesseract --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_TESS_WASM"
    blood build example-matrix --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_MTX_WASM"
    blood build example-artery --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_ARTERY_WASM"
    blood build example-docs --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_DOCS_WASM"
    blood build example-head --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_HEAD_WASM"
    blood build example-tornado --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_TORN_WASM"
)

for target_wasm in "$OUT_GAME_WASM" "$OUT_FLOCK_WASM" "$OUT_NEON_WASM" "$OUT_ROBOT_WASM" "$OUT_TESS_WASM" "$OUT_MTX_WASM" "$OUT_ARTERY_WASM" "$OUT_DOCS_WASM" "$OUT_HEAD_WASM" "$OUT_TORN_WASM"; do
    if [[ -f "$target_wasm" ]]; then
        SIZE="$(wc -c < "$target_wasm" | tr -d ' ')"
        echo "Built $target_wasm ($SIZE bytes)"
    else
        echo "error: expected output not found at $target_wasm" >&2
        exit 1
    fi
done

if [[ "$SERVE" -eq 1 ]]; then
    (cd "$SCRIPT_DIR" && exec cf dev)
fi
