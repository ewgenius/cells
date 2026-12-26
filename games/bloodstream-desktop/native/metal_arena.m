// Native macOS Metal renderer for Bloodstream desktop.
// Runs the exact same 14-pass procedural shaders translated 1:1 from
// apps/web/public/game_shaders.wgsl into game_shaders.metal.inc, rendering
// into a 3-slot BGRA8Unorm ring with zero-copy BGRA8Unorm_sRGB views for
// pkg/ui's Window.bind_external (ExternalSource.MetalTexture).
#if !__has_feature(objc_arc)
#error "games/bloodstream-desktop/native/metal_arena.m requires -fobjc-arc"
#endif

#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static const char kArenaShadersMsl[] = {
#embed "game_shaders.metal.inc" suffix(,)
    0
};

// Exact ABI_VERSION = 3 float strides (games/bloodstream/sim.blood).
enum {
    STRIDE_LOBE = 20u,
    STRIDE_VESSEL = 12u,
    STRIDE_ORGAN = 12u,
    STRIDE_CELL = 8u,
    STRIDE_LINK = 6u,
    STRIDE_HAZARD = 10u,
    STRIDE_GRID_ITEM = 8u,
    UNIFORM_FLOATS = 24u,
    UNIFORM_BYTES = UNIFORM_FLOATS * 4u,
    MIN_BUFFER_FLOATS = 16u,
    RING_SLOTS = 3u,
    MAX_TEX_DIM = 8192u,
};

typedef struct {
    id<MTLBuffer> buffer;
    size_t floats;
} ArenaBufSlot;

@interface ArenaMetalState : NSObject {
@public
    id<MTLDevice> device;
    id<MTLCommandQueue> queue;
    id<MTLLibrary> library;

    id<MTLRenderPipelineState> pipeBackdrop;
    id<MTLRenderPipelineState> pipeGridItems;
    id<MTLRenderPipelineState> pipeVesselWall;
    id<MTLRenderPipelineState> pipeVesselLumen;
    id<MTLRenderPipelineState> pipeOrganInternal;
    id<MTLRenderPipelineState> pipeLinks;
    id<MTLRenderPipelineState> pipeCells;
    id<MTLRenderPipelineState> pipeSkinOverlay;
    id<MTLRenderPipelineState> pipeOrganLung;
    id<MTLRenderPipelineState> pipeOrganWound;
    id<MTLRenderPipelineState> pipeOrganMouth;
    id<MTLRenderPipelineState> pipeOrganEye;
    id<MTLRenderPipelineState> pipeGlasses;
    id<MTLRenderPipelineState> pipeHazards;

    id<MTLBuffer> uniformBuf;
    ArenaBufSlot lobes;
    ArenaBufSlot vessels;
    ArenaBufSlot organs;
    ArenaBufSlot cells;
    ArenaBufSlot links;
    ArenaBufSlot hazards;
    ArenaBufSlot gridItems;

    id<MTLTexture> targetTex[RING_SLOTS];
    id<MTLTexture> targetSrgbView[RING_SLOTS];
    uint32_t targetW;
    uint32_t targetH;
    uint32_t ringIdx;
}
@end

@implementation ArenaMetalState
@end

static size_t next_pow2(size_t n) {
    size_t v = n < MIN_BUFFER_FLOATS ? MIN_BUFFER_FLOATS : n;
    v -= 1u;
    v |= v >> 1u;
    v |= v >> 2u;
    v |= v >> 4u;
    v |= v >> 8u;
    v |= v >> 16u;
    if (sizeof(size_t) > 4u) {
        v |= v >> 32u;
    }
    return v + 1u;
}

static bool init_slot(id<MTLDevice> dev, ArenaBufSlot *slot) {
    slot->floats = MIN_BUFFER_FLOATS;
    slot->buffer = [dev newBufferWithLength:(NSUInteger)(slot->floats * sizeof(float))
                                    options:MTLResourceStorageModeShared];
    return slot->buffer != nil;
}

static bool upload_slot(id<MTLDevice> dev, ArenaBufSlot *slot, const float *data, size_t count) {
    if (count == 0u || !data) {
        return true;
    }
    if (count > slot->floats) {
        size_t next_floats = next_pow2(count);
        if (next_floats < count || next_floats > (SIZE_MAX / sizeof(float))) {
            return false;
        }
        id<MTLBuffer> buf = [dev newBufferWithLength:(NSUInteger)(next_floats * sizeof(float))
                                             options:MTLResourceStorageModeShared];
        if (!buf) {
            return false;
        }
        slot->buffer = buf;
        slot->floats = next_floats;
    }
    memcpy(slot->buffer.contents, data, count * sizeof(float));
    return true;
}

static id<MTLRenderPipelineState> make_pipeline(
    id<MTLDevice> dev,
    id<MTLLibrary> lib,
    NSString *label,
    NSString *vsName,
    NSString *fsName,
    bool alphaBlend
) {
    id<MTLFunction> vs = [lib newFunctionWithName:vsName];
    id<MTLFunction> fs = [lib newFunctionWithName:fsName];
    if (!vs || !fs) {
        fprintf(stderr, "bloodstream-desktop: missing Metal shader entry %s / %s\n",
                vsName.UTF8String, fsName.UTF8String);
        return nil;
    }
    MTLRenderPipelineDescriptor *desc = [[MTLRenderPipelineDescriptor alloc] init];
    desc.label = label;
    desc.vertexFunction = vs;
    desc.fragmentFunction = fs;
    MTLRenderPipelineColorAttachmentDescriptor *ca = desc.colorAttachments[0];
    ca.pixelFormat = MTLPixelFormatBGRA8Unorm;
    if (alphaBlend) {
        ca.blendingEnabled = YES;
        ca.sourceRGBBlendFactor = MTLBlendFactorSourceAlpha;
        ca.destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        ca.rgbBlendOperation = MTLBlendOperationAdd;
        ca.sourceAlphaBlendFactor = MTLBlendFactorOne;
        ca.destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        ca.alphaBlendOperation = MTLBlendOperationAdd;
    } else {
        ca.blendingEnabled = NO;
    }
    NSError *err = nil;
    id<MTLRenderPipelineState> pso = [dev newRenderPipelineStateWithDescriptor:desc error:&err];
    if (!pso) {
        fprintf(stderr, "bloodstream-desktop: Metal pipeline %s failed: %s\n",
                label.UTF8String, err ? err.localizedDescription.UTF8String : "unknown");
    }
    return pso;
}

static bool ensure_targets(ArenaMetalState *st, uint32_t w, uint32_t h) {
    if (w == 0u || h == 0u) return false;
    if (w > MAX_TEX_DIM) w = MAX_TEX_DIM;
    if (h > MAX_TEX_DIM) h = MAX_TEX_DIM;
    if (st->targetW == w && st->targetH == h && st->targetSrgbView[0] != nil) {
        return true;
    }
    MTLTextureDescriptor *td = [MTLTextureDescriptor
        texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                     width:w
                                    height:h
                                 mipmapped:NO];
    td.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead | MTLTextureUsagePixelFormatView;
    td.storageMode = MTLStorageModePrivate;

    for (uint32_t i = 0u; i < RING_SLOTS; i++) {
        id<MTLTexture> tex = [st->device newTextureWithDescriptor:td];
        if (!tex) {
            return false;
        }
        id<MTLTexture> view = [tex newTextureViewWithPixelFormat:MTLPixelFormatBGRA8Unorm_sRGB];
        if (!view) {
            return false;
        }
        st->targetTex[i] = tex;
        st->targetSrgbView[i] = view;
    }
    st->targetW = w;
    st->targetH = h;
    st->ringIdx = 0u;
    return true;
}

uint64_t bgame_arena_open(void) {
    @autoreleasepool {
        id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
        if (!dev) {
            fprintf(stderr, "bloodstream-desktop: MTLCreateSystemDefaultDevice returned nil\n");
            return 0u;
        }
        id<MTLCommandQueue> queue = [dev newCommandQueue];
        if (!queue) {
            return 0u;
        }

        NSString *src = [[NSString alloc] initWithBytes:kArenaShadersMsl
                                                 length:sizeof(kArenaShadersMsl) - 1u
                                               encoding:NSUTF8StringEncoding];
        if (!src) {
            return 0u;
        }
        NSError *err = nil;
        MTLCompileOptions *opts = [[MTLCompileOptions alloc] init];
        id<MTLLibrary> lib = [dev newLibraryWithSource:src options:opts error:&err];
        if (!lib) {
            fprintf(stderr, "bloodstream-desktop: Metal shader compile failed:\n%s\n",
                    err ? err.localizedDescription.UTF8String : "unknown");
            return 0u;
        }

        ArenaMetalState *st = [[ArenaMetalState alloc] init];
        st->device = dev;
        st->queue = queue;
        st->library = lib;

        st->pipeBackdrop      = make_pipeline(dev, lib, @"backdrop-back",  @"vs_quad",           @"fs_backdrop_back",  false);
        st->pipeGridItems     = make_pipeline(dev, lib, @"grid-items",     @"vs_grid_item",      @"fs_grid_item",      true);
        st->pipeVesselWall    = make_pipeline(dev, lib, @"vessel-wall",    @"vs_vessel",         @"fs_vessel_wall",    true);
        st->pipeVesselLumen   = make_pipeline(dev, lib, @"vessel-lumen",   @"vs_vessel",         @"fs_vessel_lumen",   true);
        st->pipeOrganInternal = make_pipeline(dev, lib, @"organ-internal", @"vs_organ_internal", @"fs_organ_internal", true);
        st->pipeLinks         = make_pipeline(dev, lib, @"links",          @"vs_link",           @"fs_link",           true);
        st->pipeCells         = make_pipeline(dev, lib, @"cells",          @"vs_cell",           @"fs_cell",           true);
        st->pipeSkinOverlay   = make_pipeline(dev, lib, @"skin-overlay",   @"vs_body_bounds",    @"fs_skin_overlay",   true);
        st->pipeOrganLung     = make_pipeline(dev, lib, @"organ-lung",     @"vs_organ_lung",     @"fs_organ_lung",     true);
        st->pipeOrganWound    = make_pipeline(dev, lib, @"organ-wound",    @"vs_organ_wound",    @"fs_organ_wound",    true);
        st->pipeOrganMouth    = make_pipeline(dev, lib, @"organ-mouth",    @"vs_organ_mouth",    @"fs_organ_mouth",    true);
        st->pipeOrganEye      = make_pipeline(dev, lib, @"organ-eye",      @"vs_organ_eye",      @"fs_organ_eye",      true);
        st->pipeGlasses       = make_pipeline(dev, lib, @"glasses",        @"vs_glasses",        @"fs_glasses",        true);
        st->pipeHazards       = make_pipeline(dev, lib, @"hazards",        @"vs_hazard",         @"fs_hazard",         true);

        if (!st->pipeBackdrop || !st->pipeGridItems || !st->pipeVesselWall ||
            !st->pipeVesselLumen || !st->pipeOrganInternal || !st->pipeLinks ||
            !st->pipeCells || !st->pipeSkinOverlay || !st->pipeOrganLung ||
            !st->pipeOrganWound || !st->pipeOrganMouth || !st->pipeOrganEye ||
            !st->pipeGlasses || !st->pipeHazards) {
            return 0u;
        }

        st->uniformBuf = [dev newBufferWithLength:UNIFORM_BYTES options:MTLResourceStorageModeShared];
        if (!st->uniformBuf ||
            !init_slot(dev, &st->lobes) ||
            !init_slot(dev, &st->vessels) ||
            !init_slot(dev, &st->organs) ||
            !init_slot(dev, &st->cells) ||
            !init_slot(dev, &st->links) ||
            !init_slot(dev, &st->hazards) ||
            !init_slot(dev, &st->gridItems)) {
            return 0u;
        }

        return (uint64_t)(uintptr_t)(__bridge_retained void *)st;
    }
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
    if (handle == 0u || !uniforms || u_len < UNIFORM_FLOATS) {
        return 0u;
    }
    @autoreleasepool {
        ArenaMetalState *st = (__bridge ArenaMetalState *)(void *)(uintptr_t)handle;
        if (!ensure_targets(st, w_px, h_px)) {
            return 0u;
        }

        NSUInteger nLobes     = (NSUInteger)(lobes_len      / STRIDE_LOBE);
        NSUInteger nVessels   = (NSUInteger)(vessels_len    / STRIDE_VESSEL);
        NSUInteger nOrgans    = (NSUInteger)(organs_len     / STRIDE_ORGAN);
        NSUInteger nCells     = (NSUInteger)(cells_len      / STRIDE_CELL);
        NSUInteger nLinks     = (NSUInteger)(links_len      / STRIDE_LINK);
        NSUInteger nHazards   = (NSUInteger)(hazards_len    / STRIDE_HAZARD);
        NSUInteger nGridItems = (NSUInteger)(grid_items_len / STRIDE_GRID_ITEM);

        memcpy(st->uniformBuf.contents, uniforms, UNIFORM_BYTES);
        if (!upload_slot(st->device, &st->lobes,     lobes,      (size_t)nLobes     * STRIDE_LOBE) ||
            !upload_slot(st->device, &st->vessels,   vessels,    (size_t)nVessels   * STRIDE_VESSEL) ||
            !upload_slot(st->device, &st->organs,    organs,     (size_t)nOrgans    * STRIDE_ORGAN) ||
            !upload_slot(st->device, &st->cells,     cells,      (size_t)nCells     * STRIDE_CELL) ||
            !upload_slot(st->device, &st->links,     links,      (size_t)nLinks     * STRIDE_LINK) ||
            !upload_slot(st->device, &st->hazards,   hazards,    (size_t)nHazards   * STRIDE_HAZARD) ||
            !upload_slot(st->device, &st->gridItems, grid_items, (size_t)nGridItems * STRIDE_GRID_ITEM)) {
            return 0u;
        }

        uint32_t slot = st->ringIdx;
        id<MTLTexture> target = st->targetTex[slot];
        id<MTLTexture> view = st->targetSrgbView[slot];

        MTLRenderPassDescriptor *rpd = [MTLRenderPassDescriptor renderPassDescriptor];
        MTLRenderPassColorAttachmentDescriptor *ca = rpd.colorAttachments[0];
        ca.texture = target;
        ca.loadAction = MTLLoadActionClear;
        ca.storeAction = MTLStoreActionStore;
        ca.clearColor = MTLClearColorMake(0.02, 0.004, 0.004, 1.0);

        id<MTLCommandBuffer> cmd = [st->queue commandBuffer];
        if (!cmd) return 0u;
        id<MTLRenderCommandEncoder> enc = [cmd renderCommandEncoderWithDescriptor:rpd];
        if (!enc) return 0u;

        // Bind frame uniforms + all 7 storage buffers on indices 0..7 for both stages.
        id<MTLBuffer> bufs[8] = {
            st->uniformBuf,
            st->lobes.buffer,
            st->vessels.buffer,
            st->organs.buffer,
            st->cells.buffer,
            st->links.buffer,
            st->hazards.buffer,
            st->gridItems.buffer,
        };
        NSUInteger offs[8] = { 0, 0, 0, 0, 0, 0, 0, 0 };
        NSRange range = NSMakeRange(0, 8);
        [enc setVertexBuffers:bufs offsets:offs withRange:range];
        [enc setFragmentBuffers:bufs offsets:offs withRange:range];

        // 1. Abyssal backdrop, branching capillary roots & flesh cavity
        [enc setRenderPipelineState:st->pipeBackdrop];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:1];

        // 2. Arena 4x4 grid slots, Anchor A, Beacon B & Field Artifacts
        if (nGridItems > 0u) {
            [enc setRenderPipelineState:st->pipeGridItems];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nGridItems];
        }

        // 3. Curved vascular network
        if (nVessels > 0u) {
            [enc setRenderPipelineState:st->pipeVesselWall];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nVessels];
            [enc setRenderPipelineState:st->pipeVesselLumen];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nVessels];
        }

        // 4. Internal organs (Heart) under skin overlay
        if (nOrgans > 0u) {
            [enc setRenderPipelineState:st->pipeOrganInternal];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nOrgans];
        }

        // 5. Fibrin strands & leukocyte pseudopods
        if (nLinks > 0u) {
            [enc setRenderPipelineState:st->pipeLinks];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nLinks];
        }

        // 6. All blood cells, bacteria, droplets & gas puffs
        if (nCells > 0u) {
            [enc setRenderPipelineState:st->pipeCells];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nCells];
        }

        // 7. Translucent wet glossy skin overlay + lobe rims
        if (nLobes > 0u) {
            [enc setRenderPipelineState:st->pipeSkinOverlay];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:1];
        }

        // 8. Surface organs (exact layering)
        if (nOrgans > 0u) {
            [enc setRenderPipelineState:st->pipeOrganLung];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nOrgans];
            [enc setRenderPipelineState:st->pipeOrganWound];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nOrgans];
            [enc setRenderPipelineState:st->pipeOrganMouth];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nOrgans];
            [enc setRenderPipelineState:st->pipeOrganEye];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nOrgans];
            [enc setRenderPipelineState:st->pipeGlasses];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nOrgans];
        }

        // 9. Hazards drawn last so telegraphs, spores, lacerators & cysts are always legible
        if (nHazards > 0u) {
            [enc setRenderPipelineState:st->pipeHazards];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:nHazards];
        }

        [enc endEncoding];
        [cmd commit];
        [cmd waitUntilCompleted];

        if (cmd.status != MTLCommandBufferStatusCompleted) {
            return 0u;
        }

        st->ringIdx = (slot + 1u) % RING_SLOTS;
        return (uint64_t)(uintptr_t)(__bridge void *)view;
    }
}

void bgame_arena_close(uint64_t handle) {
    if (handle == 0u) return;
    @autoreleasepool {
        ArenaMetalState *st = (__bridge_transfer ArenaMetalState *)(void *)(uintptr_t)handle;
        (void)st;
    }
}
