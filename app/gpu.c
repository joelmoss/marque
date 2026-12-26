// Flat calls over WebGPU's C interface, whose nested descriptors Blood cannot build. It decides
// nothing: what to draw, and how, is all in Blood. Handles cross as 64-bit numbers, 0 for none.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

static WGPUInstance instance;
static WGPUAdapter adapter;
static WGPUDevice device;
static WGPUQueue queue;
static WGPUCommandEncoder encoder;
static WGPURenderPassEncoder pass;
static char fault[2048];
static bool lost;

static void *ptr(uint64_t h) { return (void *)(uintptr_t)h; }
static uint64_t num(const void *p) { return (uint64_t)(uintptr_t)p; }
static WGPUStringView view_of(const char *s, size_t n) { return (WGPUStringView){ s, n }; }

static size_t copy_out(const char *from, size_t n, uint8_t *out, size_t cap) {
    if (n > cap) n = cap;
    if (n) memcpy(out, from, n);
    return n;
}

// Keeps the first fault: later ones usually follow from it.
static void keep_fault(WGPUStringView m) {
    if (fault[0] || !m.data) return;
    size_t n = m.length == WGPU_STRLEN ? strlen(m.data) : m.length;
    if (n >= sizeof fault) n = sizeof fault - 1;
    memcpy(fault, m.data, n);
    fault[n] = 0;
}

static void on_adapter(WGPURequestAdapterStatus s, WGPUAdapter a, WGPUStringView m, void *u1, void *u2) {
    (void)u1; (void)u2;
    if (s == WGPURequestAdapterStatus_Success) adapter = a; else keep_fault(m);
}
static void on_device(WGPURequestDeviceStatus s, WGPUDevice d, WGPUStringView m, void *u1, void *u2) {
    (void)u1; (void)u2;
    if (s == WGPURequestDeviceStatus_Success) device = d; else keep_fault(m);
}
static void on_error(WGPUDevice const *d, WGPUErrorType t, WGPUStringView m, void *u1, void *u2) {
    (void)d; (void)t; (void)u1; (void)u2;
    keep_fault(m);
}
// The driver has given up on the device, and using it again would end the program.
static void on_lost(WGPUDevice const *d, WGPUDeviceLostReason why, WGPUStringView m, void *u1, void *u2) {
    (void)d; (void)u1; (void)u2;
    if (why == WGPUDeviceLostReason_Destroyed) return;
    lost = true;
    keep_fault(m);
}
static void on_map(WGPUMapAsyncStatus s, WGPUStringView m, void *done, void *u2) {
    (void)u2;
    if (s == WGPUMapAsyncStatus_Success) *(bool *)done = true; else keep_fault(m);
}

uint32_t mq_gpu_open(void) {
    if (device) return 1;
    instance = wgpuCreateInstance(NULL);
    if (!instance) return 0;
    WGPURequestAdapterOptions want = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    want.powerPreference = WGPUPowerPreference_HighPerformance;
    WGPURequestAdapterCallbackInfo got = WGPU_REQUEST_ADAPTER_CALLBACK_INFO_INIT;
    got.mode = WGPUCallbackMode_AllowProcessEvents;
    got.callback = on_adapter;
    wgpuInstanceRequestAdapter(instance, &want, got);
    wgpuInstanceProcessEvents(instance);
    if (!adapter) return 0;
    WGPUDeviceDescriptor ask = WGPU_DEVICE_DESCRIPTOR_INIT;
    ask.uncapturedErrorCallbackInfo.callback = on_error;
    ask.deviceLostCallbackInfo.mode = WGPUCallbackMode_AllowProcessEvents;
    ask.deviceLostCallbackInfo.callback = on_lost;
    WGPURequestDeviceCallbackInfo have = WGPU_REQUEST_DEVICE_CALLBACK_INFO_INIT;
    have.mode = WGPUCallbackMode_AllowProcessEvents;
    have.callback = on_device;
    wgpuAdapterRequestDevice(adapter, &ask, have);
    wgpuInstanceProcessEvents(instance);
    if (!device) return 0;
    queue = wgpuDeviceGetQueue(device);
    return 1;
}

uint32_t mq_gpu_lost(void) { wgpuInstanceProcessEvents(instance); return lost; }

size_t mq_gpu_name(uint8_t *out, size_t cap) {
    WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
    if (!adapter || wgpuAdapterGetInfo(adapter, &info) != WGPUStatus_Success) return 0;
    size_t n = copy_out(info.device.data, info.device.length, out, cap);
    wgpuAdapterInfoFreeMembers(info);
    return n;
}

// The first fault since the last call, or nothing.
size_t mq_gpu_fault(uint8_t *out, size_t cap) {
    size_t n = copy_out(fault, strlen(fault), out, cap);
    fault[0] = 0;
    return n;
}

// Formats, in the order of `Format` in gpu.blood.
static WGPUTextureFormat format_of(uint32_t f) {
    switch (f) {
        case 1: return WGPUTextureFormat_RGBA16Float;
        case 2: return WGPUTextureFormat_Depth32Float;
        case 3: return WGPUTextureFormat_RGBA8Unorm;
        case 4: return WGPUTextureFormat_BGRA8Unorm;
        case 5: return WGPUTextureFormat_R8Unorm;
        default: return WGPUTextureFormat_Undefined;
    }
}

uint64_t mq_gpu_shader(const uint8_t *code, size_t n) {
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = view_of((const char *)code, n);
    WGPUShaderModuleDescriptor d = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    d.nextInChain = &source.chain;
    return num(wgpuDeviceCreateShaderModule(device, &d));
}

// What a buffer holds: 0 numbers for shaders, 1 vertices, 2 indices.
uint64_t mq_gpu_buffer(uint32_t holds, uint64_t bytes) {
    WGPUBufferDescriptor d = WGPU_BUFFER_DESCRIPTOR_INIT;
    d.usage = WGPUBufferUsage_CopyDst | (holds == 0 ? WGPUBufferUsage_Uniform : holds == 1 ? WGPUBufferUsage_Vertex : WGPUBufferUsage_Index);
    d.size = (bytes + 3) & ~3ull;
    return num(wgpuDeviceCreateBuffer(device, &d));
}

void mq_gpu_write(uint64_t buffer, uint64_t at, const float *data, size_t n) {
    if (n) wgpuQueueWriteBuffer(queue, ptr(buffer), at, data, n * sizeof *data);
}

// Drawn textures are targets, and 2 makes one with several samples readable too. Those not drawn
// are filled with mq_gpu_fill.
uint64_t mq_gpu_texture(uint32_t w, uint32_t h, uint32_t format, uint32_t samples, uint32_t levels, uint32_t drawn) {
    WGPUTextureDescriptor d = WGPU_TEXTURE_DESCRIPTOR_INIT;
    d.size = (WGPUExtent3D){ w, h, 1 };
    d.format = format_of(format);
    d.sampleCount = samples;
    d.mipLevelCount = levels;
    d.usage = drawn ? WGPUTextureUsage_RenderAttachment : WGPUTextureUsage_CopyDst;
    if (samples == 1) d.usage |= WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopySrc;
    else if (drawn == 2) d.usage |= WGPUTextureUsage_TextureBinding;
    return num(wgpuDeviceCreateTexture(device, &d));
}

uint64_t mq_gpu_view(uint64_t texture, uint32_t level, uint32_t levels) {
    WGPUTextureViewDescriptor d = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
    d.baseMipLevel = level;
    d.mipLevelCount = levels;
    return num(wgpuTextureCreateView(ptr(texture), &d));
}

void mq_gpu_fill(uint64_t texture, uint32_t x, uint32_t y, uint32_t w, uint32_t h, const uint8_t *pixels, size_t n) {
    WGPUTexelCopyTextureInfo to = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    to.texture = ptr(texture);
    to.origin = (WGPUOrigin3D){ x, y, 0 };
    WGPUTexelCopyBufferLayout from = WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT;
    from.bytesPerRow = (uint32_t)(n / h);
    from.rowsPerImage = h;
    WGPUExtent3D size = { w, h, 1 };
    wgpuQueueWriteTexture(queue, &to, pixels, n, &from, &size);
}

uint64_t mq_gpu_sampler(uint32_t compares) {
    WGPUSamplerDescriptor d = WGPU_SAMPLER_DESCRIPTOR_INIT;
    d.magFilter = d.minFilter = WGPUFilterMode_Linear;
    if (compares) d.compare = WGPUCompareFunction_LessEqual; else d.mipmapFilter = WGPUMipmapFilterMode_Linear;
    return num(wgpuDeviceCreateSampler(device, &d));
}

enum { MAX_SLOTS = 8, MAX_ATTRIBUTES = 16 };

// Slot kinds, in the order of `Slot` in gpu.blood.
uint64_t mq_gpu_layout(const uint32_t *kinds, size_t n) {
    WGPUBindGroupLayoutEntry e[MAX_SLOTS];
    if (n > MAX_SLOTS) return 0;
    for (size_t i = 0; i < n; i++) {
        e[i] = (WGPUBindGroupLayoutEntry)WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
        e[i].binding = (uint32_t)i;
        e[i].visibility = WGPUShaderStage_Vertex | WGPUShaderStage_Fragment;
        switch (kinds[i]) {
            case 0: e[i].buffer.type = WGPUBufferBindingType_Uniform; break;
            case 1: e[i].texture.sampleType = WGPUTextureSampleType_Float; e[i].texture.viewDimension = WGPUTextureViewDimension_2D; break;
            case 2: e[i].texture.sampleType = WGPUTextureSampleType_Depth; e[i].texture.viewDimension = WGPUTextureViewDimension_2D; break;
            case 3: e[i].sampler.type = WGPUSamplerBindingType_Filtering; break;
            case 5: e[i].texture.sampleType = WGPUTextureSampleType_Depth; e[i].texture.viewDimension = WGPUTextureViewDimension_2D; e[i].texture.multisampled = true; break;
            default: e[i].sampler.type = WGPUSamplerBindingType_Comparison; break;
        }
    }
    WGPUBindGroupLayoutDescriptor d = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
    d.entryCount = n;
    d.entries = e;
    return num(wgpuDeviceCreateBindGroupLayout(device, &d));
}

uint64_t mq_gpu_group(uint64_t layout, const uint32_t *kinds, size_t n, const uint64_t *things, size_t count) {
    WGPUBindGroupEntry e[MAX_SLOTS];
    if (n > MAX_SLOTS || count != n) return 0;
    for (size_t i = 0; i < n; i++) {
        e[i] = (WGPUBindGroupEntry)WGPU_BIND_GROUP_ENTRY_INIT;
        e[i].binding = (uint32_t)i;
        if (kinds[i] == 0) e[i].buffer = ptr(things[i]);
        else if (kinds[i] <= 2 || kinds[i] == 5) e[i].textureView = ptr(things[i]);
        else e[i].sampler = ptr(things[i]);
    }
    WGPUBindGroupDescriptor d = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
    d.layout = ptr(layout);
    d.entryCount = n;
    d.entries = e;
    return num(wgpuDeviceCreateBindGroup(device, &d));
}

// `Recipe` in gpu.blood, field for field.
typedef struct {
    uint64_t shader;
    uint32_t target;      // a format, or 0 to draw depth alone
    uint32_t blend;       // 0 replaces, 1 lays premultiplied colour over, 2 adds, 3 multiplies
    uint32_t depth;       // 0 none, 1 nearer wins and is written, 2 nearer wins unwritten, 3 ignored
    uint32_t samples;
    int32_t bias;
    float slope;
} Recipe;

// Each vertex buffer is its stride, 1 if it moves on per instance, then floats per attribute, then 0.
uint64_t mq_gpu_pipeline(const Recipe *r, const uint8_t *vs, size_t vs_len, const uint8_t *fs, size_t fs_len,
                         const uint64_t *layouts, size_t layout_count, const uint32_t *buffers, size_t buffer_len) {
    static const WGPUVertexFormat floats[] = { 0, WGPUVertexFormat_Float32, WGPUVertexFormat_Float32x2, WGPUVertexFormat_Float32x3, WGPUVertexFormat_Float32x4 };
    WGPUBindGroupLayout groups[4];
    WGPUVertexAttribute a[MAX_ATTRIBUTES];
    WGPUVertexBufferLayout b[4];
    size_t used = 0, count = 0;
    if (layout_count > 4) return 0;
    for (size_t i = 0; i < layout_count; i++) groups[i] = ptr(layouts[i]);
    for (size_t i = 0; i + 1 < buffer_len; count++) {
        if (count == 4) return 0;
        b[count] = (WGPUVertexBufferLayout)WGPU_VERTEX_BUFFER_LAYOUT_INIT;
        b[count].arrayStride = buffers[i];
        b[count].stepMode = buffers[i + 1] ? WGPUVertexStepMode_Instance : WGPUVertexStepMode_Vertex;
        b[count].attributes = &a[used];
        uint64_t at = 0;
        for (i += 2; i < buffer_len && buffers[i]; i++) {
            if (used == MAX_ATTRIBUTES || buffers[i] > 4) return 0;
            a[used] = (WGPUVertexAttribute)WGPU_VERTEX_ATTRIBUTE_INIT;
            a[used].format = floats[buffers[i]];
            a[used].offset = at;
            a[used].shaderLocation = (uint32_t)used;
            at += buffers[i] * 4u;
            used++;
            b[count].attributeCount++;
        }
        i++;
    }
    WGPUPipelineLayoutDescriptor pl = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    pl.bindGroupLayoutCount = layout_count;
    pl.bindGroupLayouts = groups;
    WGPUPipelineLayout layout = wgpuDeviceCreatePipelineLayout(device, &pl);

    WGPUBlendComponent mix = { WGPUBlendOperation_Add, WGPUBlendFactor_One, r->blend == 2 ? WGPUBlendFactor_One : WGPUBlendFactor_OneMinusSrcAlpha };
    if (r->blend == 3) mix = (WGPUBlendComponent){ WGPUBlendOperation_Add, WGPUBlendFactor_Zero, WGPUBlendFactor_Src };
    WGPUBlendState blend = { mix, mix };
    WGPUColorTargetState color = WGPU_COLOR_TARGET_STATE_INIT;
    color.format = format_of(r->target);
    color.blend = r->blend ? &blend : NULL;
    WGPUFragmentState f = WGPU_FRAGMENT_STATE_INIT;
    f.module = ptr(r->shader);
    f.entryPoint = view_of((const char *)fs, fs_len);
    f.targetCount = r->target ? 1 : 0;
    f.targets = &color;
    WGPUDepthStencilState depth = WGPU_DEPTH_STENCIL_STATE_INIT;
    depth.format = WGPUTextureFormat_Depth32Float;
    depth.depthWriteEnabled = r->depth == 1 ? WGPUOptionalBool_True : WGPUOptionalBool_False;
    depth.depthCompare = r->depth == 3 ? WGPUCompareFunction_Always : WGPUCompareFunction_Less;
    depth.depthBias = r->bias;
    depth.depthBiasSlopeScale = r->slope;

    WGPURenderPipelineDescriptor d = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    d.layout = layout;
    d.vertex.module = ptr(r->shader);
    d.vertex.entryPoint = view_of((const char *)vs, vs_len);
    d.vertex.bufferCount = count;
    d.vertex.buffers = b;
    d.primitive.topology = WGPUPrimitiveTopology_TriangleList;
    d.depthStencil = r->depth ? &depth : NULL;
    d.multisample.count = r->samples;
    d.fragment = &f;
    WGPURenderPipeline p = wgpuDeviceCreateRenderPipeline(device, &d);
    wgpuPipelineLayoutRelease(layout);
    return num(p);
}

// ---- Drawing ------------------------------------------------------------------------------------

// Starts a pass, ending the one before. `keep` draws over what `color` already holds.
void mq_gpu_pass(uint64_t color, uint64_t resolve, uint64_t depth, uint32_t keep, uint32_t keep_depth) {
    if (pass) { wgpuRenderPassEncoderEnd(pass); wgpuRenderPassEncoderRelease(pass); }
    if (!encoder) encoder = wgpuDeviceCreateCommandEncoder(device, NULL);
    WGPURenderPassColorAttachment c = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    c.view = ptr(color);
    c.resolveTarget = ptr(resolve);
    c.loadOp = keep ? WGPULoadOp_Load : WGPULoadOp_Clear;
    c.storeOp = resolve ? WGPUStoreOp_Discard : WGPUStoreOp_Store;
    WGPURenderPassDepthStencilAttachment z = WGPU_RENDER_PASS_DEPTH_STENCIL_ATTACHMENT_INIT;
    z.view = ptr(depth);
    z.depthLoadOp = WGPULoadOp_Clear;
    z.depthStoreOp = keep_depth ? WGPUStoreOp_Store : WGPUStoreOp_Discard;
    z.depthClearValue = 1.0f;
    WGPURenderPassDescriptor d = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    d.colorAttachmentCount = color ? 1 : 0;
    d.colorAttachments = &c;
    d.depthStencilAttachment = depth ? &z : NULL;
    pass = wgpuCommandEncoderBeginRenderPass(encoder, &d);
}

void mq_gpu_use(uint64_t pipeline) { wgpuRenderPassEncoderSetPipeline(pass, ptr(pipeline)); }
void mq_gpu_bind(uint32_t at, uint64_t group) { wgpuRenderPassEncoderSetBindGroup(pass, at, ptr(group), 0, NULL); }
void mq_gpu_vertices(uint32_t at, uint64_t buffer) { wgpuRenderPassEncoderSetVertexBuffer(pass, at, ptr(buffer), 0, WGPU_WHOLE_SIZE); }
void mq_gpu_clip(uint32_t x, uint32_t y, uint32_t w, uint32_t h) { wgpuRenderPassEncoderSetScissorRect(pass, x, y, w, h); }
void mq_gpu_draw(uint32_t first, uint32_t count, uint32_t instance_at, uint32_t instances) {
    wgpuRenderPassEncoderDraw(pass, count, instances, first, instance_at);
}

void mq_gpu_submit(void) {
    if (pass) { wgpuRenderPassEncoderEnd(pass); wgpuRenderPassEncoderRelease(pass); pass = NULL; }
    if (!encoder) return;
    WGPUCommandBuffer done = wgpuCommandEncoderFinish(encoder, NULL);
    wgpuCommandEncoderRelease(encoder);
    encoder = NULL;
    if (!done) return;
    if (lost) { wgpuCommandBufferRelease(done); return; }
    wgpuQueueSubmit(queue, 1, &done);
    wgpuCommandBufferRelease(done);
}

// ---- The window's surface -----------------------------------------------------------------------

static WGPUSurface surface;
static WGPUTextureFormat surface_format;
static WGPUSurfaceTexture shown;
static WGPUTextureView shown_view;
static uint32_t surface_w, surface_h;

static void drop_shown(void) {
    if (shown_view) { wgpuTextureViewRelease(shown_view); shown_view = NULL; }
    if (shown.texture) { wgpuTextureRelease(shown.texture); shown.texture = NULL; }
}

// Takes the handles from mq_win_native. Returns the format to draw in, or 0.
uint32_t mq_gpu_surface(uint32_t kind, uint64_t a, uint64_t b) {
    WGPUSurfaceDescriptor d = WGPU_SURFACE_DESCRIPTOR_INIT;
    WGPUSurfaceSourceMetalLayer layer = WGPU_SURFACE_SOURCE_METAL_LAYER_INIT;
    WGPUSurfaceSourceWindowsHWND win = WGPU_SURFACE_SOURCE_WINDOWS_HWND_INIT;
    WGPUSurfaceSourceWaylandSurface way = WGPU_SURFACE_SOURCE_WAYLAND_SURFACE_INIT;
    WGPUSurfaceSourceXlibWindow x11 = WGPU_SURFACE_SOURCE_XLIB_WINDOW_INIT;
    switch (kind) {
        case 1: layer.layer = ptr(a); d.nextInChain = &layer.chain; break;
        case 2: win.hinstance = ptr(a); win.hwnd = ptr(b); d.nextInChain = &win.chain; break;
        case 3: way.display = ptr(a); way.surface = ptr(b); d.nextInChain = &way.chain; break;
        case 4: x11.display = ptr(a); x11.window = b; d.nextInChain = &x11.chain; break;
        default: return 0;
    }
    surface = wgpuInstanceCreateSurface(instance, &d);
    if (!surface) return 0;
    WGPUSurfaceCapabilities can = WGPU_SURFACE_CAPABILITIES_INIT;
    if (wgpuSurfaceGetCapabilities(surface, adapter, &can) != WGPUStatus_Success) return 0;
    uint32_t found = 0;
    for (size_t i = 0; i < can.formatCount && !found; i++) {
        if (can.formats[i] == WGPUTextureFormat_BGRA8Unorm) found = 4;
        else if (can.formats[i] == WGPUTextureFormat_RGBA8Unorm) found = 3;
    }
    wgpuSurfaceCapabilitiesFreeMembers(can);
    surface_format = format_of(found);
    return found;
}

// Matches the surface to the window's pixels.
void mq_gpu_fit(uint32_t w, uint32_t h) {
    WGPUSurfaceConfiguration c = WGPU_SURFACE_CONFIGURATION_INIT;
    c.device = device;
    c.format = surface_format;
    c.usage = WGPUTextureUsage_RenderAttachment;
    c.width = surface_w = w;
    c.height = surface_h = h;
    c.presentMode = WGPUPresentMode_Fifo;
    drop_shown();
    wgpuSurfaceConfigure(surface, &c);
}

// The view to draw the next frame on, or 0 when the window has nowhere to show one.
uint64_t mq_gpu_acquire(void) {
    if (lost) return 0;
    for (int again = 0; again < 2; again++) {
        drop_shown();
        wgpuSurfaceGetCurrentTexture(surface, &shown);
        if (shown.texture && (shown.status == WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal || shown.status == WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal)) {
            shown_view = wgpuTextureCreateView(shown.texture, NULL);
            return num(shown_view);
        }
        if (shown.status != WGPUSurfaceGetCurrentTextureStatus_Outdated && shown.status != WGPUSurfaceGetCurrentTextureStatus_Lost) break;
        mq_gpu_fit(surface_w, surface_h);
    }
    drop_shown();
    return 0;
}

void mq_gpu_present(void) {
    mq_gpu_submit();
    if (!lost) wgpuSurfacePresent(surface);
    drop_shown();
}

// Copies a texture of four bytes a pixel into `out`, waiting for the GPU to finish with it.
uint32_t mq_gpu_read(uint64_t texture, uint32_t w, uint32_t h, uint8_t *out, size_t cap) {
    uint32_t row = (w * 4 + 255) & ~255u;
    if (cap < (size_t)w * h * 4) return 0;
    mq_gpu_submit();
    if (lost) return 0;
    WGPUBufferDescriptor bd = WGPU_BUFFER_DESCRIPTOR_INIT;
    bd.usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead;
    bd.size = (uint64_t)row * h;
    WGPUBuffer b = wgpuDeviceCreateBuffer(device, &bd);
    WGPUTexelCopyTextureInfo from = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    from.texture = ptr(texture);
    WGPUTexelCopyBufferInfo to = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;
    to.buffer = b;
    to.layout.bytesPerRow = row;
    to.layout.rowsPerImage = h;
    WGPUExtent3D size = { w, h, 1 };
    encoder = wgpuDeviceCreateCommandEncoder(device, NULL);
    wgpuCommandEncoderCopyTextureToBuffer(encoder, &from, &to, &size);
    mq_gpu_submit();
    bool ready = false;
    WGPUBufferMapCallbackInfo cb = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_AllowProcessEvents;
    cb.callback = on_map;
    cb.userdata1 = &ready;
    wgpuBufferMapAsync(b, WGPUMapMode_Read, 0, bd.size, cb);
    wgpuDevicePoll(device, true, NULL);
    const uint8_t *bytes = ready ? wgpuBufferGetConstMappedRange(b, 0, bd.size) : NULL;
    for (uint32_t y = 0; bytes && y < h; y++) memcpy(out + (size_t)y * w * 4, bytes + (size_t)y * row, (size_t)w * 4);
    wgpuBufferRelease(b);
    return bytes != NULL;
}

// Kinds: 0 buffer, 1 texture, 2 view, 3 bind group.
void mq_gpu_free(uint32_t kind, uint64_t h) {
    if (!h) return;
    switch (kind) {
        case 0: wgpuBufferRelease(ptr(h)); break;
        case 1: wgpuTextureRelease(ptr(h)); break;
        case 2: wgpuTextureViewRelease(ptr(h)); break;
        default: wgpuBindGroupRelease(ptr(h)); break;
    }
}
