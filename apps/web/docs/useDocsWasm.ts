import { useEffect, useReducer, useRef } from "react";
import { DocsWasm } from "./wasm.ts";

export type WasmState =
  | { status: "loading" }
  | { status: "ready"; wasm: DocsWasm }
  | { status: "error"; error: string };

type WasmEvent =
  | { type: "loaded"; wasm: DocsWasm }
  | { type: "failed"; error: string };

function assertNever(x: never): never {
  throw new Error(`Unhandled event: ${JSON.stringify(x)}`);
}

function wasmReducer(state: WasmState, event: WasmEvent): WasmState {
  switch (event.type) {
    case "loaded":
      return state.status === "loading" ? { status: "ready", wasm: event.wasm } : state;
    case "failed":
      return state.status === "loading" ? { status: "error", error: event.error } : state;
    default:
      return assertNever(event);
  }
}

export function useDocsWasm(): WasmState {
  const [state, dispatch] = useReducer(wasmReducer, { status: "loading" });

  // Synchronize with external WebAssembly module lifecycle (/docs.wasm).
  useEffect(() => {
    let cancelled = false;
    let instance: DocsWasm | null = null;
    DocsWasm.load("/docs.wasm").then(
      (wasm) => {
        if (cancelled) {
          wasm.destroy();
          return;
        }
        instance = wasm;
        dispatch({ type: "loaded", wasm });
      },
      (err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        dispatch({ type: "failed", error: msg });
      },
    );
    return () => {
      cancelled = true;
      if (instance) {
        instance.destroy();
        instance = null;
      }
    };
  }, []);

  return state;
}

export function useStepLoop(running: boolean, onStep: (dt: number) => void): void {
  const stepRef = useRef(onStep);
  stepRef.current = onStep;

  // Synchronize simulation ticks with browser requestAnimationFrame clock.
  useEffect(() => {
    if (!running) return;
    let rafId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.008, (now - last) / 1000));
      last = now;
      stepRef.current(dt);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [running]);
}
