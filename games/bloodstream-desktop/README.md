# Bloodstream Desktop

Native desktop build of Bloodstream written in Blood. It uses `pkg/ui` and shares [games/bloodstream](../bloodstream) with the WebGPU web build.

On macOS, the app renders the same 14-pass GPU shaders as the web build (`apps/web/public/game_shaders.wgsl`). A generator script translates them to Metal (`native/game_shaders.metal.inc`) for offscreen rendering through `native/metal_arena.m`.

## Run

```bash
blood run games.bloodstream_desktop.main --release
```

Run a headless smoke check:

```bash
blood run games.bloodstream_desktop.main --release -- --smoke
```

## Regenerate Metal Shaders

After you edit `apps/web/public/game_shaders.wgsl`, regenerate `native/game_shaders.metal.inc`:

```bash
python3 games/bloodstream-desktop/native/wgsl_to_msl.py
```

## Platform Notes

- **macOS (Apple Silicon, macOS 15+, Xcode CLT 16.3+):** Runs the full 14-pass Metal renderer under the `pkg/ui` HUD.
- **Linux and Windows:** Uses `native/stub_arena.c` and falls back to `ui.canvas` vector layers.
- **Linux build note:** On Linux with Wayland or XCB headers installed, use `blood check`, `blood lint`, and `blood test games/bloodstream-desktop --engine vm` until the upstream `pkg/ui` inline-asm build issue is fixed.

## Controls

- **Title screen:** Click `PLAY`, `LEVELS`, or `ENDLESS`, or press `Enter`.
- **Tools:** `1` Hold, `2` Slice, `3` Chop, `4` Burn, `5` Grow, `6` Boost or Shock (`Tab` switches mode).
- **Camera:** Scroll to zoom. Drag with the right or middle mouse button to pan.
- **Retry / Menu:** Press `R` to retry or `Esc` to open the menu.
