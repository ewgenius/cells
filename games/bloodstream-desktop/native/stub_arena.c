// Non-macOS stub for the native arena shader host.
// Linux/Windows fall back to the built-in vector canvas until native shader hosts are wired.
#include <stddef.h>
#include <stdint.h>

uint64_t bgame_arena_open(void) {
    return 0u;
}

uint64_t bgame_arena_render(
    uint64_t handle,
    uint32_t w_px,
    uint32_t h_px,
    const float *uniforms, size_t u_len,
    const float *lobes, size_t lobes_len,
    const float *vessels, size_t vessels_len,
    const float *organs, size_t organs_len,
    const float *cells, size_t cells_len,
    const float *links, size_t links_len,
    const float *hazards, size_t hazards_len,
    const float *grid_items, size_t grid_items_len
) {
    (void)handle;
    (void)w_px;
    (void)h_px;
    (void)uniforms;
    (void)u_len;
    (void)lobes;
    (void)lobes_len;
    (void)vessels;
    (void)vessels_len;
    (void)organs;
    (void)organs_len;
    (void)cells;
    (void)cells_len;
    (void)links;
    (void)links_len;
    (void)hazards;
    (void)hazards_len;
    (void)grid_items;
    (void)grid_items_len;
    return 0u;
}

void bgame_arena_close(uint64_t handle) {
    (void)handle;
}
