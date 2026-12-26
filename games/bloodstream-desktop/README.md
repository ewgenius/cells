# Bloodstream Desktop (Pure Blood `pkg/ui` + Native Metal Shaders)

Pure-Blood native GPU desktop build of **Bloodstream** using `pkg/ui` (`ui.WindowHost` + zero-copy `Window.bind_external`) and sharing [games/bloodstream](../bloodstream) directly with the WebGPU browser build. Zero Rust.

On **macOS**, the arena renders using the **exact same 14-pass procedural GPU shaders** as the WebGPU build (`apps/web/public/game_shaders.wgsl`), translated 1:1 into Metal Shading Language (`native/game_shaders.metal.inc`) and drawn offscreen on Metal via `native/metal_arena.m`.

## Run

```bash
blood run games.bloodstream_desktop.main --release
```

Headless smoke check (no display server required):

```bash
blood run games.bloodstream_desktop.main --release -- --smoke
```

## Regenerating Metal Shaders

After editing `apps/web/public/game_shaders.wgsl`, regenerate `native/game_shaders.metal.inc`:

```bash
python3 games/bloodstream-desktop/native/wgsl_to_msl.py
```

## Platform Notes

- **macOS (Apple Silicon, macOS 15+, Xcode CLT 16.3+):** Runs the full 14-pass procedural shaders natively on Metal into a 3-slot `BGRA8Unorm` ring with zero-copy `BGRA8Unorm_sRGB` views composited under the `pkg/ui` HUD.
- **Linux / Windows:** Uses `native/stub_arena.c` and falls back to the built-in `ui.canvas` vector layers until native shader hosts are wired for those platforms.
- **Upstream Blood `0.0.21`–`0.0.23` Linux note:** When Wayland/XCB headers are present, `blood build` / `blood test --release` currently fails compiling `pkg/ui`'s external `linux/shell_linux.c` because Blood passes `-fno-gnu-inline-asm` against `UI_LINUX_DEP_LIB` (`__asm__`) in `pkg/ui/linux/ui_linux.h:75`. Until upstream fixes that, Linux verification uses `blood check`, `blood lint`, and `blood test games/bloodstream-desktop --engine vm`.

## Controls

- **Title screen:** Click `PLAY` / `LEVELS` / `ENDLESS` (or press `Enter`).
- **Tools:** `1` Hold (lungs vs spores), `2` Slice (pop cysts / cut), `3` Chop (remove sick cube), `4` Burn (1 charge), `5` Grow (choose Heart / Lung / Guard / Tank), `6` Boost / Shock (`Tab` toggles).
- **Camera:** Scroll wheel zooms, right/middle drag (or Hold drag) pans.
- **Retry / Menu:** `R` / `Esc`.
