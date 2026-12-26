#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
OUT_WASM="$SCRIPT_DIR/bloodstream.wasm"

SERVE=0
PORT=8080
PORT_EXPLICIT=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --serve)
            SERVE=1
            shift
            if [[ $# -gt 0 && "$1" =~ ^[0-9]+$ ]]; then
                PORT="$1"
                PORT_EXPLICIT=1
                shift
            fi
            ;;
        -h|--help)
            echo "usage: $(basename "$0") [--serve [PORT]]"
            exit 0
            ;;
        *)
            echo "error: unknown argument: $1" >&2
            echo "usage: $(basename "$0") [--serve [PORT]]" >&2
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
echo "Building bloodstream WASM module -> $OUT_WASM"

(
    cd "$REPO_ROOT"
    blood build example-bloodstream --target wasm32-unknown-unknown --emit cdylib --release -o "$OUT_WASM"
)

if [[ -f "$OUT_WASM" ]]; then
    SIZE="$(wc -c < "$OUT_WASM" | tr -d ' ')"
    echo "Built $OUT_WASM ($SIZE bytes)"
else
    echo "error: expected output not found at $OUT_WASM" >&2
    exit 1
fi

if [[ "$SERVE" -eq 1 ]]; then
    if [[ "$PORT_EXPLICIT" -eq 0 ]]; then
        PORT="$(python3 -c '
import socket
for p in range(8080, 8100):
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", p))
            print(p)
            break
        except OSError:
            continue
else:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        print(s.getsockname()[1])
')"
    fi
    echo "Serving $SCRIPT_DIR at http://127.0.0.1:$PORT"
    exec python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$SCRIPT_DIR"
fi
