#define _POSIX_C_SOURCE 200809L

#include <EGL/egl.h>
#include <GLES3/gl3.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/keysym.h>

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define MAX_SLOTS 4
#define EV_QUEUE_CAP 256

#define EV_NONE 0
#define EV_QUIT 1
#define EV_RESIZE 2
#define EV_KEY_DOWN 3
#define EV_KEY_UP 4
#define EV_MOUSE_DOWN 5
#define EV_MOUSE_UP 6
#define EV_MOUSE_MOVE 7

#define KEY_LEFT 1001
#define KEY_RIGHT 1002
#define KEY_UP 1003
#define KEY_DOWN 1004

#define INST_BYTES 64u
#define LINE_BYTES 36u
#define HUD_RECT_BYTES 33u
#define HUD_TEXT_HDR_BYTES 30u

#define HUD_TOP_BAR 44.0f
#define HUD_BOT_BAR 72.0f

typedef struct {
    int32_t kind;
    int32_t a;
    int32_t b;
    int32_t c;
} RtsEvent;

typedef struct {
    int used;

    Display *dpy;
    Window win;
    Atom wm_delete;
    EGLDisplay egl_dpy;
    EGLContext egl_ctx;
    EGLSurface egl_surf;

    int width;
    int height;

    RtsEvent ev_q[EV_QUEUE_CAP];
    int ev_head;
    int ev_tail;

    GLuint prog_terrain;
    GLint u_ter_res;
    GLint u_ter_origin;
    GLint u_ter_scale;
    GLint u_ter_world;
    GLint u_ter_sun;
    GLint u_ter_time;

    GLuint prog_light;
    GLint u_lgt_res;
    GLint u_lgt_origin;
    GLint u_lgt_scale;
    GLint u_lgt_sun;
    GLint u_lgt_time;

    GLuint prog_line;
    GLint u_lin_res;
    GLint u_lin_origin;
    GLint u_lin_scale;

    GLuint prog_sprite;
    GLint u_spr_res;
    GLint u_spr_origin;
    GLint u_spr_scale;
    GLint u_spr_sun;
    GLint u_spr_time;

    GLuint prog_hud_rect;
    GLint u_hrect_res;

    GLuint prog_hud_text;
    GLint u_htxt_res;
    GLint u_htxt_tex;

    GLuint vao_quad;
    GLuint vbo_quad;

    GLuint vao_inst;
    GLuint vbo_inst;
    size_t cap_inst;

    GLuint vao_line;
    GLuint vbo_line;
    size_t cap_line;

    GLuint vao_hud_rect;
    GLuint vbo_hud_rect;
    size_t cap_hud_rect_vbo;
    float *cpu_hud_rect;
    size_t cap_hud_rect_floats;

    GLuint vao_hud_text;
    GLuint vbo_hud_text;
    size_t cap_hud_text_vbo;
    float *cpu_hud_text;
    size_t cap_hud_text_floats;

    GLuint tex_font;
} RtsGpuSlot;

static RtsGpuSlot g_slots[MAX_SLOTS];

static const uint8_t FONT_8X8[95][8] = {
    {0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00}, /* 0x20 ' ' */
    {0x18,0x3C,0x3C,0x18,0x18,0x00,0x18,0x00}, /* 0x21 '!' */
    {0x66,0x66,0x24,0x00,0x00,0x00,0x00,0x00}, /* 0x22 '"' */
    {0x6C,0x6C,0xFE,0x6C,0xFE,0x6C,0x6C,0x00}, /* 0x23 '#' */
    {0x18,0x3E,0x60,0x3C,0x06,0x7C,0x18,0x00}, /* 0x24 '$' */
    {0x00,0xC6,0xCC,0x18,0x30,0x66,0xC6,0x00}, /* 0x25 '%' */
    {0x38,0x6C,0x38,0x76,0xDC,0xCC,0x76,0x00}, /* 0x26 '&' */
    {0x18,0x18,0x30,0x00,0x00,0x00,0x00,0x00}, /* 0x27 ''' */
    {0x0C,0x18,0x30,0x30,0x30,0x18,0x0C,0x00}, /* 0x28 '(' */
    {0x30,0x18,0x0C,0x0C,0x0C,0x18,0x30,0x00}, /* 0x29 ')' */
    {0x00,0x66,0x3C,0xFF,0x3C,0x66,0x00,0x00}, /* 0x2A '*' */
    {0x00,0x18,0x18,0x7E,0x18,0x18,0x00,0x00}, /* 0x2B '+' */
    {0x00,0x00,0x00,0x00,0x00,0x18,0x18,0x30}, /* 0x2C ',' */
    {0x00,0x00,0x00,0x7E,0x00,0x00,0x00,0x00}, /* 0x2D '-' */
    {0x00,0x00,0x00,0x00,0x00,0x18,0x18,0x00}, /* 0x2E '.' */
    {0x02,0x06,0x0C,0x18,0x30,0x60,0xC0,0x00}, /* 0x2F '/' */
    {0x7C,0xC6,0xCE,0xDE,0xF6,0xE6,0x7C,0x00}, /* 0x30 '0' */
    {0x18,0x38,0x18,0x18,0x18,0x18,0x7E,0x00}, /* 0x31 '1' */
    {0x7C,0xC6,0x0C,0x18,0x30,0x60,0xFE,0x00}, /* 0x32 '2' */
    {0x7C,0xC6,0x06,0x3C,0x06,0xC6,0x7C,0x00}, /* 0x33 '3' */
    {0x0C,0x1C,0x3C,0x6C,0xFE,0x0C,0x0C,0x00}, /* 0x34 '4' */
    {0xFE,0xC0,0xFC,0x06,0x06,0xC6,0x7C,0x00}, /* 0x35 '5' */
    {0x38,0x60,0xC0,0xFC,0xC6,0xC6,0x7C,0x00}, /* 0x36 '6' */
    {0xFE,0xC6,0x0C,0x18,0x30,0x30,0x30,0x00}, /* 0x37 '7' */
    {0x7C,0xC6,0xC6,0x7C,0xC6,0xC6,0x7C,0x00}, /* 0x38 '8' */
    {0x7C,0xC6,0xC6,0x7E,0x06,0x0C,0x78,0x00}, /* 0x39 '9' */
    {0x00,0x18,0x18,0x00,0x00,0x18,0x18,0x00}, /* 0x3A ':' */
    {0x00,0x18,0x18,0x00,0x00,0x18,0x18,0x30}, /* 0x3B ';' */
    {0x0C,0x18,0x30,0x60,0x30,0x18,0x0C,0x00}, /* 0x3C '<' */
    {0x00,0x00,0x7E,0x00,0x7E,0x00,0x00,0x00}, /* 0x3D '=' */
    {0x60,0x30,0x18,0x0C,0x18,0x30,0x60,0x00}, /* 0x3E '>' */
    {0x7C,0xC6,0x0C,0x18,0x18,0x00,0x18,0x00}, /* 0x3F '?' */
    {0x7C,0xC6,0xDE,0xDE,0xDE,0xC0,0x78,0x00}, /* 0x40 '@' */
    {0x38,0x6C,0xC6,0xC6,0xFE,0xC6,0xC6,0x00}, /* 0x41 'A' */
    {0xFC,0xC6,0xC6,0xFC,0xC6,0xC6,0xFC,0x00}, /* 0x42 'B' */
    {0x7C,0xC6,0xC0,0xC0,0xC0,0xC6,0x7C,0x00}, /* 0x43 'C' */
    {0xF8,0xCC,0xC6,0xC6,0xC6,0xCC,0xF8,0x00}, /* 0x44 'D' */
    {0xFE,0xC0,0xC0,0xF8,0xC0,0xC0,0xFE,0x00}, /* 0x45 'E' */
    {0xFE,0xC0,0xC0,0xF8,0xC0,0xC0,0xC0,0x00}, /* 0x46 'F' */
    {0x7C,0xC6,0xC0,0xCE,0xC6,0xC6,0x7E,0x00}, /* 0x47 'G' */
    {0xC6,0xC6,0xC6,0xFE,0xC6,0xC6,0xC6,0x00}, /* 0x48 'H' */
    {0x3C,0x18,0x18,0x18,0x18,0x18,0x3C,0x00}, /* 0x49 'I' */
    {0x1E,0x0C,0x0C,0x0C,0xCC,0xCC,0x78,0x00}, /* 0x4A 'J' */
    {0xC6,0xCC,0xD8,0xF0,0xD8,0xCC,0xC6,0x00}, /* 0x4B 'K' */
    {0xC0,0xC0,0xC0,0xC0,0xC0,0xC0,0xFE,0x00}, /* 0x4C 'L' */
    {0xC6,0xEE,0xFE,0xD6,0xC6,0xC6,0xC6,0x00}, /* 0x4D 'M' */
    {0xC6,0xE6,0xF6,0xDE,0xCE,0xC6,0xC6,0x00}, /* 0x4E 'N' */
    {0x7C,0xC6,0xC6,0xC6,0xC6,0xC6,0x7C,0x00}, /* 0x4F 'O' */
    {0xFC,0xC6,0xC6,0xFC,0xC0,0xC0,0xC0,0x00}, /* 0x50 'P' */
    {0x7C,0xC6,0xC6,0xC6,0xD6,0xCC,0x76,0x00}, /* 0x51 'Q' */
    {0xFC,0xC6,0xC6,0xFC,0xD8,0xCC,0xC6,0x00}, /* 0x52 'R' */
    {0x7C,0xC6,0xC0,0x7C,0x06,0xC6,0x7C,0x00}, /* 0x53 'S' */
    {0x7E,0x18,0x18,0x18,0x18,0x18,0x18,0x00}, /* 0x54 'T' */
    {0xC6,0xC6,0xC6,0xC6,0xC6,0xC6,0x7C,0x00}, /* 0x55 'U' */
    {0xC6,0xC6,0xC6,0x6C,0x6C,0x38,0x10,0x00}, /* 0x56 'V' */
    {0xC6,0xC6,0xC6,0xD6,0xFE,0xEE,0xC6,0x00}, /* 0x57 'W' */
    {0xC6,0xC6,0x6C,0x38,0x6C,0xC6,0xC6,0x00}, /* 0x58 'X' */
    {0x66,0x66,0x66,0x3C,0x18,0x18,0x18,0x00}, /* 0x59 'Y' */
    {0xFE,0x06,0x0C,0x18,0x30,0x60,0xFE,0x00}, /* 0x5A 'Z' */
    {0x3C,0x30,0x30,0x30,0x30,0x30,0x3C,0x00}, /* 0x5B '[' */
    {0xC0,0x60,0x30,0x18,0x0C,0x06,0x02,0x00}, /* 0x5C '\' */
    {0x3C,0x0C,0x0C,0x0C,0x0C,0x0C,0x3C,0x00}, /* 0x5D ']' */
    {0x10,0x38,0x6C,0xC6,0x00,0x00,0x00,0x00}, /* 0x5E '^' */
    {0x00,0x00,0x00,0x00,0x00,0x00,0xFF,0x00}, /* 0x5F '_' */
    {0x30,0x18,0x0C,0x00,0x00,0x00,0x00,0x00}, /* 0x60 '`' */
    {0x00,0x00,0x78,0x0C,0x7C,0xCC,0x76,0x00}, /* 0x61 'a' */
    {0xC0,0xC0,0xF8,0xCC,0xC6,0xCC,0xF8,0x00}, /* 0x62 'b' */
    {0x00,0x00,0x7C,0xC6,0xC0,0xC6,0x7C,0x00}, /* 0x63 'c' */
    {0x06,0x06,0x7E,0xC6,0xC6,0xC6,0x7E,0x00}, /* 0x64 'd' */
    {0x00,0x00,0x7C,0xC6,0xFE,0xC0,0x7C,0x00}, /* 0x65 'e' */
    {0x1C,0x36,0x30,0x7C,0x30,0x30,0x30,0x00}, /* 0x66 'f' */
    {0x00,0x00,0x76,0xCE,0xC6,0x7E,0x06,0x7C}, /* 0x67 'g' */
    {0xC0,0xC0,0xF8,0xCC,0xC6,0xC6,0xC6,0x00}, /* 0x68 'h' */
    {0x18,0x00,0x38,0x18,0x18,0x18,0x3C,0x00}, /* 0x69 'i' */
    {0x0C,0x00,0x1C,0x0C,0x0C,0xCC,0xCC,0x78}, /* 0x6A 'j' */
    {0xC0,0xC0,0xCC,0xD8,0xF0,0xD8,0xCC,0x00}, /* 0x6B 'k' */
    {0x38,0x18,0x18,0x18,0x18,0x18,0x3C,0x00}, /* 0x6C 'l' */
    {0x00,0x00,0xCC,0xFE,0xD6,0xC6,0xC6,0x00}, /* 0x6D 'm' */
    {0x00,0x00,0xF8,0xCC,0xC6,0xC6,0xC6,0x00}, /* 0x6E 'n' */
    {0x00,0x00,0x7C,0xC6,0xC6,0xC6,0x7C,0x00}, /* 0x6F 'o' */
    {0x00,0x00,0xFC,0xC6,0xC6,0xFC,0xC0,0xC0}, /* 0x70 'p' */
    {0x00,0x00,0x7E,0xC6,0xC6,0x7E,0x06,0x06}, /* 0x71 'q' */
    {0x00,0x00,0xDC,0xE6,0xC0,0xC0,0xC0,0x00}, /* 0x72 'r' */
    {0x00,0x00,0x7E,0xC0,0x7C,0x06,0xFC,0x00}, /* 0x73 's' */
    {0x30,0x30,0x7C,0x30,0x30,0x36,0x1C,0x00}, /* 0x74 't' */
    {0x00,0x00,0xC6,0xC6,0xC6,0xC6,0x7E,0x00}, /* 0x75 'u' */
    {0x00,0x00,0xC6,0xC6,0x6C,0x38,0x10,0x00}, /* 0x76 'v' */
    {0x00,0x00,0xC6,0xC6,0xD6,0xFE,0x6C,0x00}, /* 0x77 'w' */
    {0x00,0x00,0xC6,0x6C,0x38,0x6C,0xC6,0x00}, /* 0x78 'x' */
    {0x00,0x00,0xC6,0xC6,0xC6,0x7E,0x06,0x7C}, /* 0x79 'y' */
    {0x00,0x00,0xFE,0x0C,0x38,0x60,0xFE,0x00}, /* 0x7A 'z' */
    {0x1C,0x30,0x30,0xE0,0x30,0x30,0x1C,0x00}, /* 0x7B '{' */
    {0x18,0x18,0x18,0x00,0x18,0x18,0x18,0x00}, /* 0x7C '|' */
    {0xE0,0x30,0x30,0x1C,0x30,0x30,0xE0,0x00}, /* 0x7D '}' */
    {0x76,0xDC,0x00,0x00,0x00,0x00,0x00,0x00}, /* 0x7E '~' */
};

static inline float read_f32_le(const uint8_t *p) {
    uint32_t u = (uint32_t)p[0]
               | ((uint32_t)p[1] << 8)
               | ((uint32_t)p[2] << 16)
               | ((uint32_t)p[3] << 24);
    float f;
    memcpy(&f, &u, sizeof(f));
    return f;
}

static void compute_viewport(int win_w, int win_h, float world_w, float world_h,
                             float *out_ox, float *out_oy, float *out_scale) {
    float top_bar = HUD_TOP_BAR;
    float bot_bar = HUD_BOT_BAR;
    float arena_w = (float)win_w;
    float arena_h = (float)win_h - top_bar - bot_bar;
    if (arena_h < 64.0f) arena_h = 64.0f;
    float safe_w = (world_w < 1.0f) ? 1.0f : world_w;
    float safe_h = (world_h < 1.0f) ? 1.0f : world_h;
    float sx = arena_w / safe_w;
    float sy = arena_h / safe_h;
    float scale = (sx < sy) ? sx : sy;
    float draw_w = safe_w * scale;
    float draw_h = safe_h * scale;
    *out_ox = (arena_w - draw_w) * 0.5f;
    *out_oy = top_bar + (arena_h - draw_h) * 0.5f;
    *out_scale = scale;
}

static void ev_push(RtsGpuSlot *s, int32_t kind, int32_t a, int32_t b, int32_t c) {
    int next = (s->ev_head + 1) % EV_QUEUE_CAP;
    if (next == s->ev_tail) {
        return;
    }
    s->ev_q[s->ev_head].kind = kind;
    s->ev_q[s->ev_head].a = a;
    s->ev_q[s->ev_head].b = b;
    s->ev_q[s->ev_head].c = c;
    s->ev_head = next;
}

static int32_t map_keysym(KeySym ks) {
    if (ks == XK_Escape) return 27;
    if (ks == XK_space) return 32;
    if (ks == XK_Left) return KEY_LEFT;
    if (ks == XK_Right) return KEY_RIGHT;
    if (ks == XK_Up) return KEY_UP;
    if (ks == XK_Down) return KEY_DOWN;
    if (ks >= 'A' && ks <= 'Z') return (int32_t)(ks - 'A' + 'a');
    if (ks >= 'a' && ks <= 'z') return (int32_t)ks;
    if (ks >= '0' && ks <= '9') return (int32_t)ks;
    return 0;
}

static int32_t map_mods(unsigned int state) {
    int32_t m = 0;
    if (state & ShiftMask) m |= 1;
    if (state & ControlMask) m |= 2;
    if (state & Mod1Mask) m |= 4;
    return m;
}

static void drain_x11_events(RtsGpuSlot *s) {
    while (XPending(s->dpy) > 0) {
        XEvent ev;
        XNextEvent(s->dpy, &ev);
        switch (ev.type) {
        case ClientMessage:
            if ((Atom)ev.xclient.data.l[0] == s->wm_delete) {
                ev_push(s, EV_QUIT, 0, 0, 0);
            }
            break;
        case DestroyNotify:
            ev_push(s, EV_QUIT, 0, 0, 0);
            break;
        case ConfigureNotify:
            if (ev.xconfigure.width > 0 && ev.xconfigure.height > 0 &&
                (ev.xconfigure.width != s->width || ev.xconfigure.height != s->height)) {
                s->width = ev.xconfigure.width;
                s->height = ev.xconfigure.height;
                ev_push(s, EV_RESIZE, s->width, s->height, 0);
            }
            break;
        case KeyPress: {
            KeySym ks = XLookupKeysym(&ev.xkey, 0);
            int32_t code = map_keysym(ks);
            if (code != 0) {
                ev_push(s, EV_KEY_DOWN, code, map_mods(ev.xkey.state), 0);
            }
            break;
        }
        case KeyRelease: {
            KeySym ks = XLookupKeysym(&ev.xkey, 0);
            int32_t code = map_keysym(ks);
            if (code != 0) {
                ev_push(s, EV_KEY_UP, code, map_mods(ev.xkey.state), 0);
            }
            break;
        }
        case ButtonPress: {
            int32_t btn = 0;
            if (ev.xbutton.button == Button1) btn = 1;
            else if (ev.xbutton.button == Button2) btn = 2;
            else if (ev.xbutton.button == Button3) btn = 3;
            if (btn != 0) {
                ev_push(s, EV_MOUSE_DOWN, ev.xbutton.x, ev.xbutton.y, btn);
            }
            break;
        }
        case ButtonRelease: {
            int32_t btn = 0;
            if (ev.xbutton.button == Button1) btn = 1;
            else if (ev.xbutton.button == Button2) btn = 2;
            else if (ev.xbutton.button == Button3) btn = 3;
            if (btn != 0) {
                ev_push(s, EV_MOUSE_UP, ev.xbutton.x, ev.xbutton.y, btn);
            }
            break;
        }
        case MotionNotify: {
            int32_t mask = 0;
            if (ev.xmotion.state & Button1Mask) mask |= 1;
            if (ev.xmotion.state & Button2Mask) mask |= 2;
            if (ev.xmotion.state & Button3Mask) mask |= 4;
            ev_push(s, EV_MOUSE_MOVE, ev.xmotion.x, ev.xmotion.y, mask);
            break;
        }
        default:
            break;
        }
    }
}

static GLuint compile_shader(GLenum type, const char *src, const char *label) {
    GLuint sh = glCreateShader(type);
    glShaderSource(sh, 1, &src, NULL);
    glCompileShader(sh);
    GLint ok = 0;
    glGetShaderiv(sh, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        char log[1024];
        glGetShaderInfoLog(sh, (GLsizei)sizeof(log), NULL, log);
        fprintf(stderr, "rts-gpu shader compile error (%s): %s\n", label, log);
        glDeleteShader(sh);
        return 0;
    }
    return sh;
}

static GLuint link_program(const char *vs_src, const char *fs_src, const char *label) {
    GLuint vs = compile_shader(GL_VERTEX_SHADER, vs_src, label);
    GLuint fs = compile_shader(GL_FRAGMENT_SHADER, fs_src, label);
    if (!vs || !fs) {
        if (vs) glDeleteShader(vs);
        if (fs) glDeleteShader(fs);
        return 0;
    }
    GLuint prog = glCreateProgram();
    glAttachShader(prog, vs);
    glAttachShader(prog, fs);
    glLinkProgram(prog);
    glDeleteShader(vs);
    glDeleteShader(fs);
    GLint ok = 0;
    glGetProgramiv(prog, GL_LINK_STATUS, &ok);
    if (!ok) {
        char log[1024];
        glGetProgramInfoLog(prog, (GLsizei)sizeof(log), NULL, log);
        fprintf(stderr, "rts-gpu program link error (%s): %s\n", label, log);
        glDeleteProgram(prog);
        return 0;
    }
    return prog;
}

/* ==================== Shaders (GLES 3.0) ==================== */

static const char *VS_TERRAIN =
    "#version 300 es\n"
    "layout(location=0) in vec2 a_corner;\n"
    "out vec2 v_uv;\n"
    "void main() {\n"
    "    v_uv = a_corner;\n"
    "    gl_Position = vec4(a_corner * 2.0 - 1.0, 0.0, 1.0);\n"
    "}\n";

static const char *FS_TERRAIN =
    "#version 300 es\n"
    "precision highp float;\n"
    "in vec2 v_uv;\n"
    "uniform vec2 u_res;\n"
    "uniform vec2 u_origin;\n"
    "uniform float u_scale;\n"
    "uniform vec2 u_world;\n"
    "uniform float u_sun;\n"
    "uniform float u_time;\n"
    "out vec4 fragColor;\n"
    "\n"
    "float hash21(vec2 p) {\n"
    "    p = fract(p * vec2(123.34, 456.21));\n"
    "    p += dot(p, p + 45.32);\n"
    "    return fract(p.x * p.y);\n"
    "}\n"
    "\n"
    "float vnoise(vec2 p) {\n"
    "    vec2 i = floor(p);\n"
    "    vec2 f = fract(p);\n"
    "    f = f * f * (3.0 - 2.0 * f);\n"
    "    float a = hash21(i);\n"
    "    float b = hash21(i + vec2(1.0, 0.0));\n"
    "    float c = hash21(i + vec2(0.0, 1.0));\n"
    "    float d = hash21(i + vec2(1.0, 1.0));\n"
    "    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);\n"
    "}\n"
    "\n"
    "float fbm(vec2 p) {\n"
    "    float v = 0.0;\n"
    "    float amp = 0.5;\n"
    "    for (int i = 0; i < 3; i++) {\n"
    "        v += amp * vnoise(p);\n"
    "        p *= 2.07;\n"
    "        amp *= 0.5;\n"
    "    }\n"
    "    return v;\n"
    "}\n"
    "\n"
    "float sdSegment(vec2 p, vec2 a, vec2 b) {\n"
    "    vec2 pa = p - a, ba = b - a;\n"
    "    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);\n"
    "    return length(pa - ba * h);\n"
    "}\n"
    "\n"
    "void main() {\n"
    "    vec2 px = vec2(v_uv.x * u_res.x, (1.0 - v_uv.y) * u_res.y);\n"
    "    vec2 wp = (px - u_origin) / max(u_scale, 1e-4);\n"
    "    vec3 slate = vec3(0.043, 0.059, 0.090);\n"
    "    if (wp.x < 0.0 || wp.y < 0.0 || wp.x > u_world.x || wp.y > u_world.y) {\n"
    "        float dx = max(0.0, max(-wp.x, wp.x - u_world.x)) * u_scale;\n"
    "        float dy = max(0.0, max(-wp.y, wp.y - u_world.y)) * u_scale;\n"
    "        float bd = max(dx, dy);\n"
    "        vec3 col = (bd < 1.5) ? vec3(0.24, 0.34, 0.46) : slate;\n"
    "        fragColor = vec4(col, 1.0);\n"
    "        return;\n"
    "    }\n"
    "\n"
    "    vec2 uv = wp / u_world;\n"
    "    float n1 = fbm(wp * 0.011);\n"
    "    float n2 = fbm(wp * 0.029 + vec2(17.3, 9.1));\n"
    "    float micro = vnoise(wp * 0.085);\n"
    "\n"
    "    // Lush muted grass plains\n"
    "    vec3 grassLow = vec3(0.15, 0.24, 0.17);\n"
    "    vec3 grassMid = vec3(0.21, 0.31, 0.21);\n"
    "    vec3 grassHi  = vec3(0.28, 0.37, 0.23);\n"
    "    vec3 col = mix(grassLow, grassMid, smoothstep(0.25, 0.65, n1));\n"
    "    col = mix(col, grassHi, smoothstep(0.55, 0.90, n2) * 0.55);\n"
    "    col += (micro - 0.5) * 0.025;\n"
    "\n"
    "    // Subtle contour bands\n"
    "    float elev = n1 * 0.75 + n2 * 0.25;\n"
    "    float contour = abs(fract(elev * 6.0) - 0.5);\n"
    "    col *= 1.0 - (1.0 - smoothstep(0.0, 0.05, contour)) * 0.05;\n"
    "\n"
    "    // West (Blue) and East (Red) fortified plateaus\n"
    "    float westD = 0.23 - uv.x - (n1 - 0.5) * 0.045;\n"
    "    float eastD = uv.x - 0.77 - (n1 - 0.5) * 0.045;\n"
    "    float westPlat = smoothstep(-0.012, 0.025, westD);\n"
    "    float eastPlat = smoothstep(-0.012, 0.025, eastD);\n"
    "    vec3 platTintW = vec3(0.21, 0.27, 0.28);\n"
    "    vec3 platTintE = vec3(0.28, 0.24, 0.23);\n"
    "    col = mix(col, platTintW + (n2 - 0.5) * 0.04, westPlat * 0.58);\n"
    "    col = mix(col, platTintE + (n2 - 0.5) * 0.04, eastPlat * 0.58);\n"
    "    float rimW = smoothstep(0.022, 0.0, abs(westD));\n"
    "    float rimE = smoothstep(0.022, 0.0, abs(eastD));\n"
    "    col = mix(col, vec3(0.32, 0.34, 0.30), (rimW + rimE) * 0.45);\n"
    "\n"
    "    // Subtle tactical dirt roads connecting bases to bridges\n"
    "    vec2 baseB = vec2(0.12, 0.50) * u_world;\n"
    "    vec2 baseR = vec2(0.88, 0.50) * u_world;\n"
    "    vec2 brTop = vec2(0.50, 0.28) * u_world;\n"
    "    vec2 brBot = vec2(0.50, 0.72) * u_world;\n"
    "    float road = min(min(sdSegment(wp, baseB, brTop), sdSegment(wp, baseB, brBot)),\n"
    "                     min(sdSegment(wp, baseR, brTop), sdSegment(wp, baseR, brBot)));\n"
    "    float roadMask = 1.0 - smoothstep(14.0, 34.0, road + (n2 - 0.5) * 10.0);\n"
    "    col = mix(col, vec3(0.36, 0.33, 0.25), roadMask * 0.32);\n"
    "\n"
    "    // Landing pad markings at home bases\n"
    "    float padB = length(wp - baseB);\n"
    "    float padR = length(wp - baseR);\n"
    "    float padMaskB = 1.0 - smoothstep(50.0, 62.0, padB);\n"
    "    float padMaskR = 1.0 - smoothstep(50.0, 62.0, padR);\n"
    "    col = mix(col, vec3(0.20, 0.28, 0.36), padMaskB * 0.38);\n"
    "    col = mix(col, vec3(0.36, 0.22, 0.22), padMaskR * 0.38);\n"
    "    float ringB = smoothstep(2.2, 0.0, abs(padB - 56.0));\n"
    "    float ringR = smoothstep(2.2, 0.0, abs(padR - 56.0));\n"
    "    col += vec3(0.18, 0.42, 0.75) * ringB * 0.30;\n"
    "    col += vec3(0.78, 0.26, 0.22) * ringR * 0.30;\n"
    "\n"
    "    // Mineral glow pads\n"
    "    float minD = min(min(length(uv - vec2(0.22, 0.20)), length(uv - vec2(0.22, 0.80))),\n"
    "                     min(length(uv - vec2(0.78, 0.20)), length(uv - vec2(0.78, 0.80))));\n"
    "    float minGlow = (1.0 - smoothstep(0.02, 0.11, minD));\n"
    "    col = mix(col, vec3(0.18, 0.34, 0.38), minGlow * 0.35);\n"
    "\n"
    "    // Winding central river\n"
    "    float riverCenter = 0.50 + sin(uv.y * 6.2831853 * 1.45 + 0.45) * 0.032\n"
    "                      + sin(uv.y * 6.2831853 * 3.1 - 0.8) * 0.010;\n"
    "    float riverDist = abs(uv.x - riverCenter);\n"
    "    float riverW = 0.034 + (n2 - 0.5) * 0.008;\n"
    "    float bankMask = 1.0 - smoothstep(riverW, riverW + 0.019, riverDist);\n"
    "    float waterMask = 1.0 - smoothstep(riverW - 0.006, riverW + 0.002, riverDist);\n"
    "\n"
    "    // Wet sandy bank\n"
    "    col = mix(col, vec3(0.29, 0.28, 0.22), bankMask * 0.70);\n"
    "\n"
    "    // Animated shimmering water\n"
    "    vec2 wuv = wp * 0.045 + vec2(0.0, -u_time * 0.45);\n"
    "    float ripple1 = vnoise(wuv * vec2(1.6, 0.9));\n"
    "    float ripple2 = vnoise(wuv * vec2(2.8, 1.5) + vec2(5.2, -u_time * 0.35));\n"
    "    float depth = clamp(1.0 - riverDist / max(riverW, 0.001), 0.0, 1.0);\n"
    "    vec3 shallowCol = vec3(0.14, 0.34, 0.42);\n"
    "    vec3 deepCol    = vec3(0.07, 0.19, 0.30);\n"
    "    vec3 waterCol = mix(shallowCol, deepCol, smoothstep(0.0, 0.75, depth));\n"
    "    float spec = pow(clamp((ripple1 * 0.5 + ripple2 * 0.5), 0.0, 1.0), 4.0);\n"
    "    waterCol += vec3(0.32, 0.56, 0.72) * spec * 0.42;\n"
    "    // Foam along banks\n"
    "    float foam = smoothstep(riverW - 0.006, riverW - 0.001, riverDist) * waterMask;\n"
    "    waterCol = mix(waterCol, vec3(0.55, 0.72, 0.80), foam * (0.28 + 0.18 * ripple1));\n"
    "    col = mix(col, waterCol, waterMask);\n"
    "\n"
    "    // Two stone bridge / ford crossings at y=0.28 and y=0.72\n"
    "    float brY1 = abs(uv.y - 0.28);\n"
    "    float brY2 = abs(uv.y - 0.72);\n"
    "    float brSpan = riverW + 0.020;\n"
    "    float brHalfH = 0.046;\n"
    "    float onBridge = max(step(brY1, brHalfH), step(brY2, brHalfH)) * step(riverDist, brSpan);\n"
    "    float by = (brY1 < brY2) ? brY1 : brY2;\n"
    "    if (onBridge > 0.5) {\n"
    "        float stone = vnoise(wp * 0.19);\n"
    "        vec3 deck = vec3(0.36, 0.37, 0.35) + (stone - 0.5) * 0.07;\n"
    "        // Cobblestone seams\n"
    "        float seamX = abs(fract(wp.x / 12.0) - 0.5);\n"
    "        float seamY = abs(fract(wp.y / 10.0) - 0.5);\n"
    "        float mortar = 1.0 - smoothstep(0.0, 0.08, min(seamX, seamY));\n"
    "        deck *= 1.0 - mortar * 0.18;\n"
    "        // Parapet walls\n"
    "        float rail = smoothstep(brHalfH - 0.009, brHalfH - 0.003, by);\n"
    "        deck = mix(deck, vec3(0.50, 0.51, 0.48), rail * 0.85);\n"
    "        // Subtle shadow at bridge edge over water\n"
    "        float lane = 1.0 - smoothstep(0.001, 0.004, by);\n"
    "        deck = mix(deck, vec3(0.62, 0.60, 0.52), lane * 0.22);\n"
    "        col = deck;\n"
    "    } else {\n"
    "        // Soft bridge drop shadow on water\n"
    "        float sh = max(smoothstep(brHalfH + 0.018, brHalfH, brY1),\n"
    "                       smoothstep(brHalfH + 0.018, brHalfH, brY2)) * waterMask;\n"
    "        col *= 1.0 - sh * 0.30;\n"
    "    }\n"
    "\n"
    "    // Subtle tactical sector grid\n"
    "    vec2 g = abs(fract(wp / 100.0) - 0.5);\n"
    "    float gridLine = 1.0 - smoothstep(0.0, 0.012, min(g.x, g.y));\n"
    "    col = mix(col, col + vec3(0.10, 0.16, 0.20), gridLine * 0.16);\n"
    "\n"
    "    // Day / night cycle lighting (u_sun: 0=midnight, 0.25=dawn, 0.5=noon, 0.75=dusk)\n"
    "    float sun = 0.5 - 0.5 * cos(u_sun * 6.2831853);\n"
    "    float dawnDusk = pow(max(0.0, 1.0 - abs(sun * 2.0 - 1.0)), 1.6);\n"
    "    float isDawn = smoothstep(0.5, 0.0, u_sun);\n"
    "    vec3 nightTint = vec3(0.36, 0.43, 0.68);\n"
    "    vec3 dayTint   = vec3(1.04, 1.03, 0.96);\n"
    "    vec3 twiTint   = mix(vec3(1.10, 0.70, 0.48), vec3(1.08, 0.78, 0.64), isDawn);\n"
    "    vec3 lightTint = mix(nightTint, dayTint, sun);\n"
    "    lightTint = mix(lightTint, twiTint, dawnDusk * 0.52);\n"
    "    col *= lightTint;\n"
    "\n"
    "    // Moonlight sparkle on river at night\n"
    "    float night = 1.0 - sun;\n"
    "    col += vec3(0.18, 0.28, 0.48) * waterMask * spec * night * 0.60;\n"
    "\n"
    "    // Subtle arena vignette\n"
    "    vec2 vc = uv - 0.5;\n"
    "    float vig = 1.0 - dot(vc, vc) * 0.42;\n"
    "    col *= clamp(vig, 0.72, 1.0);\n"
    "\n"
    "    fragColor = vec4(col, 1.0);\n"
    "}\n";

static const char *VS_LIGHT =
    "#version 300 es\n"
    "layout(location=0) in vec2 a_corner;\n"
    "layout(location=1) in vec4 a_i0;\n" /* x, y, radius, angle */
    "layout(location=2) in vec4 a_i1;\n" /* r, g, b, a */
    "layout(location=3) in vec4 a_i2;\n" /* kind, hp, faction, flags */
    "layout(location=4) in vec4 a_i3;\n" /* aux0, aux1, light_r, light_i */
    "uniform vec2 u_res;\n"
    "uniform vec2 u_origin;\n"
    "uniform float u_scale;\n"
    "uniform float u_sun;\n"
    "uniform float u_time;\n"
    "out vec2 v_local;\n"
    "out vec4 v_color;\n"
    "out float v_intensity;\n"
    "void main() {\n"
    "    float lr = a_i3.z;\n"
    "    float li = a_i3.w;\n"
    "    if (lr <= 0.01 || li <= 0.001) {\n"
    "        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);\n"
    "        v_local = vec2(2.0);\n"
    "        v_color = vec4(0.0);\n"
    "        v_intensity = 0.0;\n"
    "        return;\n"
    "    }\n"
    "    float sun = 0.5 - 0.5 * cos(u_sun * 6.2831853);\n"
    "    float nightBoost = mix(1.20, 0.24, sun);\n"
    "    vec2 local = a_corner * 2.0 - 1.0;\n"
    "    vec2 wp = a_i0.xy + local * lr;\n"
    "    vec2 px = u_origin + wp * u_scale;\n"
    "    vec2 ndc = vec2((px.x / u_res.x) * 2.0 - 1.0, 1.0 - (px.y / u_res.y) * 2.0);\n"
    "    gl_Position = vec4(ndc, 0.0, 1.0);\n"
    "    v_local = local;\n"
    "    float pulse = 0.94 + 0.06 * sin(u_time * 3.1 + a_i3.y * 6.28318);\n"
    "    v_color = a_i1;\n"
    "    v_intensity = li * nightBoost * pulse;\n"
    "}\n";

static const char *FS_LIGHT =
    "#version 300 es\n"
    "precision highp float;\n"
    "in vec2 v_local;\n"
    "in vec4 v_color;\n"
    "in float v_intensity;\n"
    "out vec4 fragColor;\n"
    "void main() {\n"
    "    float d = length(v_local);\n"
    "    if (d >= 1.0 || v_intensity <= 0.0) discard;\n"
    "    float fall = pow(1.0 - d, 2.2);\n"
    "    float core = exp(-d * d * 10.0) * 0.45;\n"
    "    vec3 col = mix(v_color.rgb, vec3(1.0, 0.97, 0.90), core * 0.5);\n"
    "    float alpha = clamp((fall * 0.58 + core * 0.35) * v_intensity * v_color.a, 0.0, 0.85);\n"
    "    fragColor = vec4(col, alpha);\n"
    "}\n";

static const char *VS_LINE =
    "#version 300 es\n"
    "layout(location=0) in vec2 a_corner;\n"
    "layout(location=1) in vec4 a_seg;\n"   /* x0, y0, x1, y1 */
    "layout(location=2) in vec4 a_color;\n" /* r, g, b, a */
    "layout(location=3) in float a_width;\n"
    "uniform vec2 u_res;\n"
    "uniform vec2 u_origin;\n"
    "uniform float u_scale;\n"
    "out vec2 v_uv;\n"
    "out vec4 v_color;\n"
    "void main() {\n"
    "    vec2 p0 = u_origin + a_seg.xy * u_scale;\n"
    "    vec2 p1 = u_origin + a_seg.zw * u_scale;\n"
    "    vec2 dir = p1 - p0;\n"
    "    float len = max(length(dir), 0.001);\n"
    "    vec2 fwd = dir / len;\n"
    "    vec2 nrm = vec2(-fwd.y, fwd.x);\n"
    "    float halfW = max(a_width * u_scale * 0.5, 1.4) + 2.2;\n"
    "    float t = a_corner.x;\n"
    "    float side = a_corner.y * 2.0 - 1.0;\n"
    "    vec2 px = mix(p0, p1, t) + nrm * (side * halfW);\n"
    "    vec2 ndc = vec2((px.x / u_res.x) * 2.0 - 1.0, 1.0 - (px.y / u_res.y) * 2.0);\n"
    "    gl_Position = vec4(ndc, 0.0, 1.0);\n"
    "    v_uv = vec2(t, side);\n"
    "    v_color = a_color;\n"
    "}\n";

static const char *FS_LINE =
    "#version 300 es\n"
    "precision highp float;\n"
    "in vec2 v_uv;\n"
    "in vec4 v_color;\n"
    "out vec4 fragColor;\n"
    "void main() {\n"
    "    float ad = abs(v_uv.y);\n"
    "    float glow = exp(-ad * ad * 4.5);\n"
    "    float core = 1.0 - smoothstep(0.0, 0.36, ad);\n"
    "    vec3 col = mix(v_color.rgb, vec3(1.0), core * 0.58);\n"
    "    float endFade = smoothstep(0.0, 0.05, v_uv.x) * smoothstep(1.0, 0.95, v_uv.x);\n"
    "    float alpha = (glow * 0.58 + core * 0.45) * v_color.a * max(endFade, 0.35);\n"
    "    if (alpha < 0.01) discard;\n"
    "    fragColor = vec4(col, alpha);\n"
    "}\n";

static const char *VS_SPRITE =
    "#version 300 es\n"
    "layout(location=0) in vec2 a_corner;\n"
    "layout(location=1) in vec4 a_i0;\n" /* x, y, radius, angle */
    "layout(location=2) in vec4 a_i1;\n" /* r, g, b, a */
    "layout(location=3) in vec4 a_i2;\n" /* kind, hp_ratio, faction, flags */
    "layout(location=4) in vec4 a_i3;\n" /* aux0, aux1, light_r, light_i */
    "uniform vec2 u_res;\n"
    "uniform vec2 u_origin;\n"
    "uniform float u_scale;\n"
    "out vec2 v_local;\n"
    "out vec4 v_color;\n"
    "out vec4 v_i2;\n"
    "out vec4 v_i3;\n"
    "out float v_angle;\n"
    "void main() {\n"
    "    float kind = floor(a_i2.x + 0.5);\n"
    "    float pad = 2.4;\n"
    "    if (kind > 6.5 && kind < 9.5) pad = 1.55;\n"
    "    if (kind > 10.5) pad = 1.08;\n"
    "    vec2 local = (a_corner * 2.0 - 1.0) * pad;\n"
    "    vec2 wp = a_i0.xy + local * a_i0.z;\n"
    "    vec2 px = u_origin + wp * u_scale;\n"
    "    vec2 ndc = vec2((px.x / u_res.x) * 2.0 - 1.0, 1.0 - (px.y / u_res.y) * 2.0);\n"
    "    gl_Position = vec4(ndc, 0.0, 1.0);\n"
    "    v_local = local;\n"
    "    v_color = a_i1;\n"
    "    v_i2 = a_i2;\n"
    "    v_i3 = a_i3;\n"
    "    v_angle = a_i0.w;\n"
    "}\n";

static const char *FS_SPRITE =
    "#version 300 es\n"
    "precision highp float;\n"
    "in vec2 v_local;\n"
    "in vec4 v_color;\n"
    "in vec4 v_i2;\n"
    "in vec4 v_i3;\n"
    "in float v_angle;\n"
    "uniform float u_sun;\n"
    "uniform float u_time;\n"
    "out vec4 fragColor;\n"
    "\n"
    "vec2 rot(vec2 p, float a) {\n"
    "    float c = cos(a), s = sin(a);\n"
    "    return vec2(c * p.x + s * p.y, -s * p.x + c * p.y);\n"
    "}\n"
    "\n"
    "float sdBox(vec2 p, vec2 b) {\n"
    "    vec2 d = abs(p) - b;\n"
    "    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);\n"
    "}\n"
    "\n"
    "float sdRoundBox(vec2 p, vec2 b, float r) {\n"
    "    return sdBox(p, b - vec2(r)) - r;\n"
    "}\n"
    "\n"
    "float sdSeg(vec2 p, vec2 a, vec2 b) {\n"
    "    vec2 pa = p - a, ba = b - a;\n"
    "    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);\n"
    "    return length(pa - ba * h);\n"
    "}\n"
    "\n"
    "float sdOctagon(vec2 p, float r) {\n"
    "    const vec3 k = vec3(-0.9238795325, 0.3826834323, 0.4142135623);\n"
    "    p = abs(p);\n"
    "    p -= 2.0 * min(dot(vec2(k.x, k.y), p), 0.0) * vec2(k.x, k.y);\n"
    "    p -= 2.0 * min(dot(vec2(-k.x, k.y), p), 0.0) * vec2(-k.x, k.y);\n"
    "    p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);\n"
    "    return length(p) * sign(p.y);\n"
    "}\n"
    "\n"
    "float sdHexagon(vec2 p, float r) {\n"
    "    const vec3 k = vec3(-0.866025404, 0.5, 0.577350269);\n"
    "    p = abs(p);\n"
    "    p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;\n"
    "    p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);\n"
    "    return length(p) * sign(p.y);\n"
    "}\n"
    "\n"
    "float sdTri(vec2 p, vec2 p0, vec2 p1, vec2 p2) {\n"
    "    vec2 e0 = p1 - p0, e1 = p2 - p1, e2 = p0 - p2;\n"
    "    vec2 v0 = p - p0, v1 = p - p1, v2 = p - p2;\n"
    "    vec2 pq0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);\n"
    "    vec2 pq1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);\n"
    "    vec2 pq2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);\n"
    "    float s = sign(e0.x * e2.y - e0.y * e2.x);\n"
    "    vec2 d = min(min(vec2(dot(pq0, pq0), s * (v0.x * e0.y - v0.y * e0.x)),\n"
    "                     vec2(dot(pq1, pq1), s * (v1.x * e1.y - v1.y * e1.x))),\n"
    "                     vec2(dot(pq2, pq2), s * (v2.x * e2.y - v2.y * e2.x)));\n"
    "    return -sqrt(d.x) * sign(d.y);\n"
    "}\n"
    "\n"
    "vec4 blendOver(vec4 dst, vec4 src) {\n"
    "    float a = src.a + dst.a * (1.0 - src.a);\n"
    "    vec3 c = (a > 1e-4) ? (src.rgb * src.a + dst.rgb * dst.a * (1.0 - src.a)) / a : vec3(0.0);\n"
    "    return vec4(c, a);\n"
    "}\n"
    "\n"
    "vec4 drawHpBar(vec2 p, float barY, float halfW, float halfH, float ratio) {\n"
    "    vec2 bp = p - vec2(0.0, barY);\n"
    "    float aa = max(fwidth(p.x) * 1.1, 0.015);\n"
    "    float bg = sdBox(bp, vec2(halfW + 0.06, halfH + 0.04));\n"
    "    float bgA = 1.0 - smoothstep(-aa, aa, bg);\n"
    "    if (bgA <= 0.001) return vec4(0.0);\n"
    "    vec4 outC = vec4(0.04, 0.06, 0.09, 0.88 * bgA);\n"
    "    float r = clamp(ratio, 0.0, 1.0);\n"
    "    float fillW = halfW * r;\n"
    "    float fillD = sdBox(bp - vec2(-halfW + fillW, 0.0), vec2(max(fillW, 0.0), halfH));\n"
    "    float fillA = 1.0 - smoothstep(-aa, aa, fillD);\n"
    "    vec3 fcol = mix(vec3(0.95, 0.25, 0.20), vec3(0.98, 0.80, 0.20), smoothstep(0.0, 0.5, r));\n"
    "    fcol = mix(fcol, vec3(0.22, 0.90, 0.42), smoothstep(0.5, 0.95, r));\n"
    "    return blendOver(outC, vec4(fcol, fillA * step(0.001, r)));\n"
    "}\n"
    "\n"
    "void main() {\n"
    "    vec2 p = v_local;\n"
    "    vec2 rp = rot(p, v_angle);\n"
    "    int kind = int(floor(v_i2.x + 0.5));\n"
    "    float hp = v_i2.y;\n"
    "    int faction = int(floor(v_i2.z + 0.5));\n"
    "    int flags = int(floor(v_i2.w + 0.5));\n"
    "    bool underFire = (flags & 1) != 0;\n"
    "    bool carrying  = (flags & 2) != 0;\n"
    "    bool selected  = (flags & 4) != 0;\n"
    "    float aux0 = v_i3.x;\n"
    "    float aux1 = v_i3.y;\n"
    "    float aa = max(fwidth(p.x) * 1.15, 0.015);\n"
    "    float sun = 0.5 - 0.5 * cos(u_sun * 6.2831853);\n"
    "    float unitLit = mix(0.80, 1.06, sun);\n"
    "    vec3 base = v_color.rgb;\n"
    "    vec3 teamAccent = (faction == 1) ? vec3(0.32, 0.72, 1.00)\n"
    "                    : (faction == 2) ? vec3(1.00, 0.36, 0.30)\n"
    "                                     : vec3(0.65, 0.88, 0.95);\n"
    "    vec4 outC = vec4(0.0);\n"
    "\n"
    "    if (selected && kind <= 6) {\n"
    "        float selRing = abs(length(p) - 1.18) - 0.045;\n"
    "        float selA = 1.0 - smoothstep(-aa, aa, selRing);\n"
    "        outC = blendOver(outC, vec4(0.98, 0.95, 0.40, selA * 0.85));\n"
    "    }\n"
    "\n"
    "    if (kind == 0) { // Base citadel\n"
    "        float sh = 1.0 - smoothstep(-aa, aa, sdOctagon(p - vec2(0.10, 0.14), 1.02));\n"
    "        outC = blendOver(outC, vec4(0.0, 0.0, 0.0, sh * 0.38));\n"
    "        float d = sdOctagon(p, 0.96);\n"
    "        float fill = 1.0 - smoothstep(-aa, aa, d);\n"
    "        vec3 hull = mix(base * 0.42, base * 0.72, smoothstep(0.9, 0.0, length(p))) * unitLit;\n"
    "        float outline = 1.0 - smoothstep(0.0, 0.10, abs(d));\n"
    "        hull = mix(hull, vec3(0.06, 0.08, 0.12), outline * 0.75);\n"
    "        outC = blendOver(outC, vec4(hull, fill * v_color.a));\n"
    "        // Inner armored ring\n"
    "        float inner = abs(length(p) - 0.62) - 0.08;\n"
    "        float innerA = 1.0 - smoothstep(-aa, aa, inner);\n"
    "        outC = blendOver(outC, vec4(teamAccent * 0.95, innerA * 0.95));\n"
    "        // Rotating radar sweep arm\n"
    "        float radAng = u_time * 1.8 + aux1 * 6.28318;\n"
    "        vec2 rd = rot(p, radAng);\n"
    "        float arm = sdSeg(rd, vec2(0.0), vec2(0.84, 0.0)) - 0.055;\n"
    "        float armA = 1.0 - smoothstep(-aa, aa, arm);\n"
    "        outC = blendOver(outC, vec4(mix(teamAccent, vec3(1.0), 0.55), armA * 0.92));\n"
    "        // Glowing reactor core\n"
    "        float pulse = 0.34 + 0.04 * sin(u_time * 4.0);\n"
    "        float coreD = length(p) - pulse;\n"
    "        float coreA = 1.0 - smoothstep(-aa, aa, coreD);\n"
    "        vec3 coreCol = mix(teamAccent, vec3(0.92, 0.99, 1.0), smoothstep(pulse, 0.0, length(p)));\n"
    "        outC = blendOver(outC, vec4(coreCol, coreA));\n"
    "        // Overhead HP bar\n"
    "        outC = blendOver(outC, drawHpBar(p, -1.36, 1.05, 0.11, hp));\n"
    "    } else if (kind == 1) { // Barracks\n"
    "        float sh = 1.0 - smoothstep(-aa, aa, sdRoundBox(p - vec2(0.10, 0.13), vec2(0.96, 0.78), 0.10));\n"
    "        outC = blendOver(outC, vec4(0.0, 0.0, 0.0, sh * 0.36));\n"
    "        float d = sdRoundBox(p, vec2(0.94, 0.76), 0.10);\n"
    "        float fill = 1.0 - smoothstep(-aa, aa, d);\n"
    "        float stripe = step(0.5, fract((p.x + p.y) * 2.8));\n"
    "        vec3 hull = mix(base * 0.62, base * 0.80, stripe * 0.25) * unitLit;\n"
    "        hull = mix(hull, vec3(0.06, 0.08, 0.12), (1.0 - smoothstep(0.0, 0.09, abs(d))) * 0.75);\n"
    "        outC = blendOver(outC, vec4(hull, fill * v_color.a));\n"
    "        // Lit bay doorway\n"
    "        float door = sdBox(p - vec2(0.0, 0.44), vec2(0.32, 0.22));\n"
    "        float doorA = 1.0 - smoothstep(-aa, aa, door);\n"
    "        vec3 doorCol = mix(vec3(0.08, 0.12, 0.16), teamAccent, 0.55);\n"
    "        outC = blendOver(outC, vec4(doorCol, doorA));\n"
    "        // Roof beacon trim\n"
    "        float trim = sdBox(p - vec2(0.0, -0.32), vec2(0.66, 0.12));\n"
    "        outC = blendOver(outC, vec4(teamAccent, (1.0 - smoothstep(-aa, aa, trim)) * 0.9));\n"
    "        // Build progress arc around center\n"
    "        if (aux0 > 0.01 && aux0 < 0.999) {\n"
    "            float ang = atan(p.y, p.x) + 3.14159265;\n"
    "            float prog = aux0 * 6.2831853;\n"
    "            float arcD = abs(length(p) - 1.12) - 0.075;\n"
    "            float arcA = (1.0 - smoothstep(-aa, aa, arcD)) * step(ang, prog);\n"
    "            outC = blendOver(outC, vec4(0.98, 0.88, 0.28, arcA));\n"
    "        }\n"
    "        outC = blendOver(outC, drawHpBar(p, -1.16, 0.88, 0.10, hp));\n"
    "    } else if (kind == 2) { // Turret\n"
    "        float sh = 1.0 - smoothstep(-aa, aa, sdHexagon(p - vec2(0.09, 0.12), 0.86));\n"
    "        outC = blendOver(outC, vec4(0.0, 0.0, 0.0, sh * 0.36));\n"
    "        float d = sdHexagon(p, 0.82);\n"
    "        float fill = 1.0 - smoothstep(-aa, aa, d);\n"
    "        vec3 bunker = mix(vec3(0.24, 0.27, 0.31), base * 0.72, 0.45) * unitLit;\n"
    "        bunker = mix(bunker, vec3(0.05, 0.07, 0.10), (1.0 - smoothstep(0.0, 0.10, abs(d))) * 0.8);\n"
    "        outC = blendOver(outC, vec4(bunker, fill * v_color.a));\n"
    "        // Rotating gun mount + twin barrel\n"
    "        float b1 = sdRoundBox(rp - vec2(0.62, -0.15), vec2(0.55, 0.09), 0.04);\n"
    "        float b2 = sdRoundBox(rp - vec2(0.62,  0.15), vec2(0.55, 0.09), 0.04);\n"
    "        float barA = 1.0 - smoothstep(-aa, aa, min(b1, b2));\n"
    "        outC = blendOver(outC, vec4(vec3(0.76, 0.80, 0.86) * unitLit, barA));\n"
    "        float cap = length(rp) - 0.42;\n"
    "        float capA = 1.0 - smoothstep(-aa, aa, cap);\n"
    "        outC = blendOver(outC, vec4(teamAccent * unitLit, capA));\n"
    "        outC = blendOver(outC, drawHpBar(p, -1.16, 0.78, 0.10, hp));\n"
    "    } else if (kind == 3) { // Crystal cluster\n"
    "        float sh = 1.0 - smoothstep(-aa, aa, length(p - vec2(0.08, 0.12)) - 0.72);\n"
    "        outC = blendOver(outC, vec4(0.0, 0.0, 0.0, sh * 0.28));\n"
    "        float c1 = sdTri(p, vec2(-0.10, -0.95), vec2(-0.46, 0.35), vec2(0.28, 0.35));\n"
    "        float c2 = sdTri(rot(p - vec2(0.36, 0.08), -0.45), vec2(0.0, -0.78), vec2(-0.28, 0.32), vec2(0.28, 0.32));\n"
    "        float c3 = sdTri(rot(p - vec2(-0.42, 0.14), 0.48), vec2(0.0, -0.70), vec2(-0.26, 0.28), vec2(0.26, 0.28));\n"
    "        float dc = min(min(c1, c2), c3);\n"
    "        float fill = 1.0 - smoothstep(-aa, aa, dc);\n"
    "        float facet = clamp(0.55 - p.x * 0.65 - p.y * 0.45, 0.0, 1.0);\n"
    "        vec3 ccol = mix(base * 0.65, vec3(0.84, 0.99, 1.0), facet * 0.78);\n"
    "        float rim = 1.0 - smoothstep(0.0, 0.09, abs(dc));\n"
    "        ccol = mix(ccol, vec3(0.06, 0.20, 0.28), rim * 0.45);\n"
    "        outC = blendOver(outC, vec4(ccol, fill * v_color.a));\n"
    "    } else if (kind == 4) { // Worker harvester\n"
    "        float sh = 1.0 - smoothstep(-aa, aa, length(p - vec2(0.10, 0.13)) - 0.76);\n"
    "        outC = blendOver(outC, vec4(0.0, 0.0, 0.0, sh * 0.34));\n"
    "        // Mining prongs in front\n"
    "        float pr1 = sdSeg(rp, vec2(0.45, -0.34), vec2(0.96, -0.20)) - 0.09;\n"
    "        float pr2 = sdSeg(rp, vec2(0.45,  0.34), vec2(0.96,  0.20)) - 0.09;\n"
    "        float prA = 1.0 - smoothstep(-aa, aa, min(pr1, pr2));\n"
    "        outC = blendOver(outC, vec4(vec3(0.75, 0.78, 0.82) * unitLit, prA));\n"
    "        float body = sdRoundBox(rp + vec2(0.08, 0.0), vec2(0.66, 0.54), 0.30);\n"
    "        float fill = 1.0 - smoothstep(-aa, aa, body);\n"
    "        vec3 hcol = mix(base * 0.75, base * 1.15, clamp(-p.y + 0.5, 0.0, 1.0)) * unitLit;\n"
    "        hcol = mix(hcol, vec3(0.06, 0.08, 0.12), (1.0 - smoothstep(0.0, 0.11, abs(body))) * 0.78);\n"
    "        outC = blendOver(outC, vec4(hcol, fill * v_color.a));\n"
    "        // Cockpit dome\n"
    "        float dome = length(rp - vec2(0.16, 0.0)) - 0.24;\n"
    "        outC = blendOver(outC, vec4(mix(teamAccent, vec3(1.0), 0.45), 1.0 - smoothstep(-aa, aa, dome)));\n"
    "        if (carrying) {\n"
    "            float orb = length(rp - vec2(0.84, 0.0)) - 0.32;\n"
    "            float orbA = 1.0 - smoothstep(-aa, aa, orb);\n"
    "            vec3 gcol = mix(vec3(0.98, 0.76, 0.16), vec3(1.0, 0.98, 0.72), smoothstep(0.32, 0.0, length(rp - vec2(0.84, 0.0))));\n"
    "            outC = blendOver(outC, vec4(gcol, orbA));\n"
    "        }\n"
    "        if (hp < 0.995) outC = blendOver(outC, drawHpBar(p, -1.16, 0.72, 0.11, hp));\n"
    "    } else if (kind == 5) { // Trooper delta/chevron\n"
    "        vec2 rps = rot(p - vec2(0.10, 0.12), v_angle);\n"
    "        float sh = 1.0 - smoothstep(-aa, aa, sdTri(rps, vec2(0.96, 0.0), vec2(-0.70, -0.66), vec2(-0.70, 0.66)));\n"
    "        outC = blendOver(outC, vec4(0.0, 0.0, 0.0, sh * 0.34));\n"
    "        float tri = sdTri(rp, vec2(0.98, 0.0), vec2(-0.68, -0.64), vec2(-0.68, 0.64));\n"
    "        float cut = length(rp - vec2(-0.78, 0.0)) - 0.40;\n"
    "        float hull = max(tri, -cut);\n"
    "        float fill = 1.0 - smoothstep(-aa, aa, hull);\n"
    "        vec3 tcol = mix(base * 0.78, mix(base, vec3(1.0), 0.25), clamp(rp.x * 0.6 + 0.5, 0.0, 1.0)) * unitLit;\n"
    "        tcol = mix(tcol, vec3(0.05, 0.07, 0.10), (1.0 - smoothstep(0.0, 0.12, abs(hull))) * 0.8);\n"
    "        outC = blendOver(outC, vec4(tcol, fill * v_color.a));\n"
    "        // Bright nose tip\n"
    "        float nose = length(rp - vec2(0.62, 0.0)) - 0.15;\n"
    "        outC = blendOver(outC, vec4(vec3(0.96, 0.99, 1.0), 1.0 - smoothstep(-aa, aa, nose)));\n"
    "        if (underFire) {\n"
    "            float halo = abs(length(p) - 1.05) - 0.09;\n"
    "            outC = blendOver(outC, vec4(1.0, 0.92, 0.55, (1.0 - smoothstep(-aa, aa, halo)) * 0.88));\n"
    "        }\n"
    "        if (hp < 0.995) outC = blendOver(outC, drawHpBar(p, -1.16, 0.72, 0.11, hp));\n"
    "    } else if (kind == 6) { // Armored Tank\n"
    "        vec2 rps = rot(p - vec2(0.10, 0.14), v_angle);\n"
    "        float sh = 1.0 - smoothstep(-aa, aa, sdRoundBox(rps, vec2(0.98, 0.80), 0.14));\n"
    "        outC = blendOver(outC, vec4(0.0, 0.0, 0.0, sh * 0.38));\n"
    "        // Treads\n"
    "        float trL = sdRoundBox(rp - vec2(0.0, -0.64), vec2(0.94, 0.22), 0.08);\n"
    "        float trR = sdRoundBox(rp - vec2(0.0,  0.64), vec2(0.94, 0.22), 0.08);\n"
    "        float trA = 1.0 - smoothstep(-aa, aa, min(trL, trR));\n"
    "        outC = blendOver(outC, vec4(vec3(0.14, 0.16, 0.19), trA));\n"
    "        // Chassis\n"
    "        float ch = sdRoundBox(rp, vec2(0.84, 0.56), 0.12);\n"
    "        float chA = 1.0 - smoothstep(-aa, aa, ch);\n"
    "        vec3 hcol = base * unitLit;\n"
    "        hcol = mix(hcol, vec3(0.05, 0.07, 0.10), (1.0 - smoothstep(0.0, 0.10, abs(ch))) * 0.82);\n"
    "        outC = blendOver(outC, vec4(hcol, chA));\n"
    "        // Long cannon barrel\n"
    "        float brl = sdRoundBox(rp - vec2(0.76, 0.0), vec2(0.78, 0.11), 0.04);\n"
    "        float brlA = 1.0 - smoothstep(-aa, aa, brl);\n"
    "        outC = blendOver(outC, vec4(vec3(0.72, 0.77, 0.84) * unitLit, brlA));\n"
    "        // Cupola turret\n"
    "        float cup = length(rp + vec2(0.06, 0.0)) - 0.39;\n"
    "        float cupA = 1.0 - smoothstep(-aa, aa, cup);\n"
    "        vec3 ccol = mix(base, vec3(1.0), 0.20) * unitLit;\n"
    "        ccol = mix(ccol, vec3(0.05, 0.07, 0.10), (1.0 - smoothstep(0.0, 0.09, abs(cup))) * 0.72);\n"
    "        outC = blendOver(outC, vec4(ccol, cupA));\n"
    "        if (underFire) {\n"
    "            float halo = abs(length(p) - 1.18) - 0.09;\n"
    "            outC = blendOver(outC, vec4(1.0, 0.90, 0.45, (1.0 - smoothstep(-aa, aa, halo)) * 0.85));\n"
    "        }\n"
    "        if (hp < 0.995) outC = blendOver(outC, drawHpBar(p, -1.24, 0.84, 0.11, hp));\n"
    "    } else if (kind == 7) { // Projectile bolt\n"
    "        vec2 bp = rp * vec2(0.72, 2.0);\n"
    "        float d = length(bp);\n"
    "        float glow = exp(-d * d * 3.8);\n"
    "        float core = 1.0 - smoothstep(0.15, 0.55, d);\n"
    "        vec3 pcol = mix(base, vec3(1.0, 0.99, 0.92), core * 0.82);\n"
    "        outC = vec4(pcol, clamp((glow * 0.70 + core * 0.55) * v_color.a, 0.0, 1.0));\n"
    "    } else if (kind == 8) { // FxRing shockwave\n"
    "        float prog = clamp(aux0, 0.0, 1.0);\n"
    "        float rad = mix(0.22, 1.0, prog);\n"
    "        float thick = mix(0.18, 0.04, prog);\n"
    "        float rd = abs(length(p) - rad) - thick;\n"
    "        float a = (1.0 - smoothstep(-aa, aa * 2.0, rd)) * (1.0 - prog * 0.88) * v_color.a;\n"
    "        outC = vec4(mix(base, vec3(1.0), 0.35), a);\n"
    "    } else if (kind == 9) { // Spark\n"
    "        float d = length(p);\n"
    "        float a = exp(-d * d * 5.2) * v_color.a;\n"
    "        vec3 scol = mix(base, vec3(1.0, 0.98, 0.88), exp(-d * d * 12.0));\n"
    "        outC = vec4(scol, a);\n"
    "    } else if (kind == 10) { // TerrainRock cluster\n"
    "        float sh = 1.0 - smoothstep(-aa, aa, min(length(p - vec2(0.14, 0.16)) - 0.72, length(p - vec2(0.46, 0.24)) - 0.45));\n"
    "        outC = blendOver(outC, vec4(0.0, 0.0, 0.0, sh * 0.32));\n"
    "        float r1 = length(p - vec2(-0.10, -0.05)) - 0.70;\n"
    "        float r2 = length(p - vec2(0.42, 0.18)) - 0.46;\n"
    "        float r3 = length(p - vec2(-0.36, 0.30)) - 0.42;\n"
    "        float dr = min(min(r1, r2), r3);\n"
    "        float fill = 1.0 - smoothstep(-aa, aa, dr);\n"
    "        float hi = clamp(0.65 - p.x * 0.55 - p.y * 0.65, 0.0, 1.0);\n"
    "        vec3 rcol = mix(base * 0.52, base * 1.12, hi) * unitLit;\n"
    "        rcol = mix(rcol, vec3(0.07, 0.08, 0.10), (1.0 - smoothstep(0.0, 0.10, abs(dr))) * 0.65);\n"
    "        outC = blendOver(outC, vec4(rcol, fill * v_color.a));\n"
    "    } else if (kind == 11) { // Dashed RangeCircle\n"
    "        float rd = abs(length(p) - 0.96) - 0.014;\n"
    "        float ang = atan(p.y, p.x);\n"
    "        float dash = step(0.0, sin(ang * 28.0 + u_time * 0.6));\n"
    "        float a = (1.0 - smoothstep(-aa, aa, rd)) * dash * v_color.a;\n"
    "        outC = vec4(base, a);\n"
    "    }\n"
    "\n"
    "    if (outC.a < 0.008) discard;\n"
    "    fragColor = outC;\n"
    "}\n";

static const char *VS_HUD_RECT =
    "#version 300 es\n"
    "layout(location=0) in vec2 a_pos;\n"
    "layout(location=1) in vec4 a_color;\n"
    "uniform vec2 u_res;\n"
    "out vec4 v_color;\n"
    "void main() {\n"
    "    vec2 ndc = vec2((a_pos.x / u_res.x) * 2.0 - 1.0, 1.0 - (a_pos.y / u_res.y) * 2.0);\n"
    "    gl_Position = vec4(ndc, 0.0, 1.0);\n"
    "    v_color = a_color;\n"
    "}\n";

static const char *FS_HUD_RECT =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in vec4 v_color;\n"
    "out vec4 fragColor;\n"
    "void main() {\n"
    "    fragColor = v_color;\n"
    "}\n";

static const char *VS_HUD_TEXT =
    "#version 300 es\n"
    "layout(location=0) in vec2 a_pos;\n"
    "layout(location=1) in vec2 a_uv;\n"
    "layout(location=2) in vec4 a_color;\n"
    "uniform vec2 u_res;\n"
    "out vec2 v_uv;\n"
    "out vec4 v_color;\n"
    "void main() {\n"
    "    vec2 ndc = vec2((a_pos.x / u_res.x) * 2.0 - 1.0, 1.0 - (a_pos.y / u_res.y) * 2.0);\n"
    "    gl_Position = vec4(ndc, 0.0, 1.0);\n"
    "    v_uv = a_uv;\n"
    "    v_color = a_color;\n"
    "}\n";

static const char *FS_HUD_TEXT =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in vec2 v_uv;\n"
    "in vec4 v_color;\n"
    "uniform sampler2D u_tex;\n"
    "out vec4 fragColor;\n"
    "void main() {\n"
    "    float m = texture(u_tex, v_uv).r;\n"
    "    if (m < 0.5) discard;\n"
    "    fragColor = vec4(v_color.rgb, v_color.a * m);\n"
    "}\n";

static GLuint create_font_texture(void) {
    enum { COLS = 16, ROWS = 6, GW = 8, GH = 8, TW = COLS * GW, TH = ROWS * GH };
    uint8_t pixels[TW * TH];
    memset(pixels, 0, sizeof(pixels));
    for (int ch = 0; ch < 95; ch++) {
        int gx = (ch % COLS) * GW;
        int gy = (ch / COLS) * GH;
        for (int r = 0; r < GH; r++) {
            uint8_t row = FONT_8X8[ch][r];
            for (int c = 0; c < GW; c++) {
                if ((row >> (7 - c)) & 1) {
                    pixels[(gy + r) * TW + (gx + c)] = 255;
                }
            }
        }
    }
    GLuint tex = 0;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_R8, TW, TH, 0, GL_RED, GL_UNSIGNED_BYTE, pixels);
    return tex;
}

static void init_gl_resources(RtsGpuSlot *s) {
    static const float quad_verts[12] = {
        0.0f, 0.0f,  1.0f, 0.0f,  1.0f, 1.0f,
        0.0f, 0.0f,  1.0f, 1.0f,  0.0f, 1.0f,
    };

    s->prog_terrain = link_program(VS_TERRAIN, FS_TERRAIN, "terrain");
    s->u_ter_res = glGetUniformLocation(s->prog_terrain, "u_res");
    s->u_ter_origin = glGetUniformLocation(s->prog_terrain, "u_origin");
    s->u_ter_scale = glGetUniformLocation(s->prog_terrain, "u_scale");
    s->u_ter_world = glGetUniformLocation(s->prog_terrain, "u_world");
    s->u_ter_sun = glGetUniformLocation(s->prog_terrain, "u_sun");
    s->u_ter_time = glGetUniformLocation(s->prog_terrain, "u_time");

    s->prog_light = link_program(VS_LIGHT, FS_LIGHT, "light");
    s->u_lgt_res = glGetUniformLocation(s->prog_light, "u_res");
    s->u_lgt_origin = glGetUniformLocation(s->prog_light, "u_origin");
    s->u_lgt_scale = glGetUniformLocation(s->prog_light, "u_scale");
    s->u_lgt_sun = glGetUniformLocation(s->prog_light, "u_sun");
    s->u_lgt_time = glGetUniformLocation(s->prog_light, "u_time");

    s->prog_line = link_program(VS_LINE, FS_LINE, "line");
    s->u_lin_res = glGetUniformLocation(s->prog_line, "u_res");
    s->u_lin_origin = glGetUniformLocation(s->prog_line, "u_origin");
    s->u_lin_scale = glGetUniformLocation(s->prog_line, "u_scale");

    s->prog_sprite = link_program(VS_SPRITE, FS_SPRITE, "sprite");
    s->u_spr_res = glGetUniformLocation(s->prog_sprite, "u_res");
    s->u_spr_origin = glGetUniformLocation(s->prog_sprite, "u_origin");
    s->u_spr_scale = glGetUniformLocation(s->prog_sprite, "u_scale");
    s->u_spr_sun = glGetUniformLocation(s->prog_sprite, "u_sun");
    s->u_spr_time = glGetUniformLocation(s->prog_sprite, "u_time");

    s->prog_hud_rect = link_program(VS_HUD_RECT, FS_HUD_RECT, "hud_rect");
    s->u_hrect_res = glGetUniformLocation(s->prog_hud_rect, "u_res");

    s->prog_hud_text = link_program(VS_HUD_TEXT, FS_HUD_TEXT, "hud_text");
    s->u_htxt_res = glGetUniformLocation(s->prog_hud_text, "u_res");
    s->u_htxt_tex = glGetUniformLocation(s->prog_hud_text, "u_tex");

    /* Fullscreen/unit quad VAO */
    glGenVertexArrays(1, &s->vao_quad);
    glGenBuffers(1, &s->vbo_quad);
    glBindVertexArray(s->vao_quad);
    glBindBuffer(GL_ARRAY_BUFFER, s->vbo_quad);
    glBufferData(GL_ARRAY_BUFFER, sizeof(quad_verts), quad_verts, GL_STATIC_DRAW);
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 2 * (GLsizei)sizeof(float), (const void *)0);

    /* Instanced sprites & lights VAO */
    glGenVertexArrays(1, &s->vao_inst);
    glGenBuffers(1, &s->vbo_inst);
    glBindVertexArray(s->vao_inst);
    glBindBuffer(GL_ARRAY_BUFFER, s->vbo_quad);
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 2 * (GLsizei)sizeof(float), (const void *)0);
    glBindBuffer(GL_ARRAY_BUFFER, s->vbo_inst);
    for (GLuint i = 0; i < 4; i++) {
        glEnableVertexAttribArray(1 + i);
        glVertexAttribPointer(1 + i, 4, GL_FLOAT, GL_FALSE, (GLsizei)INST_BYTES,
                              (const void *)(uintptr_t)(i * 16u));
        glVertexAttribDivisor(1 + i, 1);
    }

    /* Instanced lines VAO */
    glGenVertexArrays(1, &s->vao_line);
    glGenBuffers(1, &s->vbo_line);
    glBindVertexArray(s->vao_line);
    glBindBuffer(GL_ARRAY_BUFFER, s->vbo_quad);
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 2 * (GLsizei)sizeof(float), (const void *)0);
    glBindBuffer(GL_ARRAY_BUFFER, s->vbo_line);
    glEnableVertexAttribArray(1);
    glVertexAttribPointer(1, 4, GL_FLOAT, GL_FALSE, (GLsizei)LINE_BYTES, (const void *)0);
    glVertexAttribDivisor(1, 1);
    glEnableVertexAttribArray(2);
    glVertexAttribPointer(2, 4, GL_FLOAT, GL_FALSE, (GLsizei)LINE_BYTES, (const void *)16);
    glVertexAttribDivisor(2, 1);
    glEnableVertexAttribArray(3);
    glVertexAttribPointer(3, 1, GL_FLOAT, GL_FALSE, (GLsizei)LINE_BYTES, (const void *)32);
    glVertexAttribDivisor(3, 1);

    /* HUD rect VAO */
    glGenVertexArrays(1, &s->vao_hud_rect);
    glGenBuffers(1, &s->vbo_hud_rect);
    glBindVertexArray(s->vao_hud_rect);
    glBindBuffer(GL_ARRAY_BUFFER, s->vbo_hud_rect);
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 6 * (GLsizei)sizeof(float), (const void *)0);
    glEnableVertexAttribArray(1);
    glVertexAttribPointer(1, 4, GL_FLOAT, GL_FALSE, 6 * (GLsizei)sizeof(float), (const void *)8);

    /* HUD text VAO */
    glGenVertexArrays(1, &s->vao_hud_text);
    glGenBuffers(1, &s->vbo_hud_text);
    glBindVertexArray(s->vao_hud_text);
    glBindBuffer(GL_ARRAY_BUFFER, s->vbo_hud_text);
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 8 * (GLsizei)sizeof(float), (const void *)0);
    glEnableVertexAttribArray(1);
    glVertexAttribPointer(1, 2, GL_FLOAT, GL_FALSE, 8 * (GLsizei)sizeof(float), (const void *)8);
    glEnableVertexAttribArray(2);
    glVertexAttribPointer(2, 4, GL_FLOAT, GL_FALSE, 8 * (GLsizei)sizeof(float), (const void *)16);

    glBindVertexArray(0);
    s->tex_font = create_font_texture();
}

static void upload_dynamic(GLuint vbo, size_t *cap, const void *data, size_t bytes) {
    glBindBuffer(GL_ARRAY_BUFFER, vbo);
    if (bytes > *cap) {
        size_t new_cap = (*cap == 0) ? 4096u : *cap;
        while (new_cap < bytes) new_cap *= 2u;
        glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)new_cap, NULL, GL_DYNAMIC_DRAW);
        *cap = new_cap;
    }
    glBufferSubData(GL_ARRAY_BUFFER, 0, (GLsizeiptr)bytes, data);
}

static int ensure_cpu_floats(float **buf, size_t *cap, size_t need) {
    if (need <= *cap) return 1;
    size_t new_cap = (*cap == 0) ? 1024u : *cap;
    while (new_cap < need) new_cap *= 2u;
    float *next = (float *)realloc(*buf, new_cap * sizeof(float));
    if (!next) return 0;
    *buf = next;
    *cap = new_cap;
    return 1;
}

static RtsGpuSlot *get_slot(int32_t handle) {
    if (handle < 1 || handle > MAX_SLOTS) return NULL;
    RtsGpuSlot *s = &g_slots[handle - 1];
    return s->used ? s : NULL;
}

/* Forward declaration for error cleanup in blood_rts_gpu_open */
void blood_rts_gpu_close(int32_t handle);

/* ==================== Exported C ABI ==================== */

int32_t blood_rts_gpu_version(void) {
    return 1;
}

double blood_rts_gpu_time_sec(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

int32_t blood_rts_gpu_open(int32_t width, int32_t height,
                           const uint8_t *title_ptr, uint64_t title_len) {
    int slot_idx = -1;
    for (int i = 0; i < MAX_SLOTS; i++) {
        if (!g_slots[i].used) {
            slot_idx = i;
            break;
        }
    }
    if (slot_idx < 0) return -1;

    RtsGpuSlot *s = &g_slots[slot_idx];
    memset(s, 0, sizeof(*s));

    const char *disp_name = getenv("DISPLAY");
    if (!disp_name || disp_name[0] == '\0') {
        disp_name = ":0";
    }
    s->dpy = XOpenDisplay(disp_name);
    if (!s->dpy) {
        fprintf(stderr, "rts-gpu: failed to open X11 display '%s'\n", disp_name);
        return -2;
    }

    int screen = DefaultScreen(s->dpy);
    Window root = RootWindow(s->dpy, screen);
    s->width = (width > 64) ? width : 1280;
    s->height = (height > 64) ? height : 760;

    XSetWindowAttributes swa;
    memset(&swa, 0, sizeof(swa));
    swa.event_mask = ExposureMask | StructureNotifyMask | KeyPressMask | KeyReleaseMask
                   | ButtonPressMask | ButtonReleaseMask | PointerMotionMask;
    swa.background_pixel = BlackPixel(s->dpy, screen);

    s->win = XCreateWindow(
        s->dpy, root, 0, 0, (unsigned int)s->width, (unsigned int)s->height,
        0, CopyFromParent, InputOutput, CopyFromParent,
        CWEventMask | CWBackPixel, &swa);
    if (!s->win) {
        XCloseDisplay(s->dpy);
        memset(s, 0, sizeof(*s));
        return -3;
    }

    char *title_c = (char *)malloc((size_t)title_len + 1u);
    if (title_c) {
        if (title_len > 0 && title_ptr) {
            memcpy(title_c, title_ptr, (size_t)title_len);
        }
        title_c[title_len] = '\0';
        XStoreName(s->dpy, s->win, title_c);
        Atom net_wm_name = XInternAtom(s->dpy, "_NET_WM_NAME", False);
        Atom utf8_str = XInternAtom(s->dpy, "UTF8_STRING", False);
        XChangeProperty(s->dpy, s->win, net_wm_name, utf8_str, 8, PropModeReplace,
                        (const unsigned char *)title_c, (int)title_len);
        free(title_c);
    }

    s->wm_delete = XInternAtom(s->dpy, "WM_DELETE_WINDOW", False);
    XSetWMProtocols(s->dpy, s->win, &s->wm_delete, 1);

    XMapWindow(s->dpy, s->win);
    XFlush(s->dpy);

    s->egl_dpy = eglGetDisplay((EGLNativeDisplayType)s->dpy);
    if (s->egl_dpy == EGL_NO_DISPLAY || !eglInitialize(s->egl_dpy, NULL, NULL)) {
        fprintf(stderr, "rts-gpu: eglInitialize failed\n");
        XDestroyWindow(s->dpy, s->win);
        XCloseDisplay(s->dpy);
        memset(s, 0, sizeof(*s));
        return -4;
    }

    eglBindAPI(EGL_OPENGL_ES_API);
    const EGLint cfg_attribs[] = {
        EGL_SURFACE_TYPE, EGL_WINDOW_BIT,
        EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
        EGL_RED_SIZE, 8,
        EGL_GREEN_SIZE, 8,
        EGL_BLUE_SIZE, 8,
        EGL_ALPHA_SIZE, 8,
        EGL_DEPTH_SIZE, 0,
        EGL_NONE
    };
    EGLConfig cfg = NULL;
    EGLint num_cfg = 0;
    if (!eglChooseConfig(s->egl_dpy, cfg_attribs, &cfg, 1, &num_cfg) || num_cfg < 1) {
        fprintf(stderr, "rts-gpu: eglChooseConfig failed\n");
        eglTerminate(s->egl_dpy);
        XDestroyWindow(s->dpy, s->win);
        XCloseDisplay(s->dpy);
        memset(s, 0, sizeof(*s));
        return -5;
    }

    const EGLint ctx_attribs[] = {
        EGL_CONTEXT_CLIENT_VERSION, 3,
        EGL_NONE
    };
    s->egl_ctx = eglCreateContext(s->egl_dpy, cfg, EGL_NO_CONTEXT, ctx_attribs);
    s->egl_surf = eglCreateWindowSurface(s->egl_dpy, cfg, (EGLNativeWindowType)s->win, NULL);
    if (s->egl_ctx == EGL_NO_CONTEXT || s->egl_surf == EGL_NO_SURFACE) {
        fprintf(stderr, "rts-gpu: failed to create EGL context/surface\n");
        if (s->egl_surf != EGL_NO_SURFACE) eglDestroySurface(s->egl_dpy, s->egl_surf);
        if (s->egl_ctx != EGL_NO_CONTEXT) eglDestroyContext(s->egl_dpy, s->egl_ctx);
        eglTerminate(s->egl_dpy);
        XDestroyWindow(s->dpy, s->win);
        XCloseDisplay(s->dpy);
        memset(s, 0, sizeof(*s));
        return -6;
    }

    if (!eglMakeCurrent(s->egl_dpy, s->egl_surf, s->egl_surf, s->egl_ctx)) {
        fprintf(stderr, "rts-gpu: eglMakeCurrent failed\n");
        eglDestroySurface(s->egl_dpy, s->egl_surf);
        eglDestroyContext(s->egl_dpy, s->egl_ctx);
        eglTerminate(s->egl_dpy);
        XDestroyWindow(s->dpy, s->win);
        XCloseDisplay(s->dpy);
        memset(s, 0, sizeof(*s));
        return -7;
    }

    eglSwapInterval(s->egl_dpy, 1);

    const char *verbose = getenv("RTS_GPU_VERBOSE");
    if (verbose && verbose[0] != '\0') {
        fprintf(stderr, "rts-gpu: GL_RENDERER=%s GL_VERSION=%s\n",
                (const char *)glGetString(GL_RENDERER),
                (const char *)glGetString(GL_VERSION));
    }

    init_gl_resources(s);
    if (!s->prog_terrain || !s->prog_light || !s->prog_line ||
        !s->prog_sprite || !s->prog_hud_rect || !s->prog_hud_text) {
        s->used = 1;
        blood_rts_gpu_close(slot_idx + 1);
        return -8;
    }

    s->used = 1;
    return slot_idx + 1;
}

void blood_rts_gpu_close(int32_t handle) {
    RtsGpuSlot *s = get_slot(handle);
    if (!s) return;

    if (s->egl_dpy != EGL_NO_DISPLAY) {
        eglMakeCurrent(s->egl_dpy, s->egl_surf, s->egl_surf, s->egl_ctx);
        if (s->prog_terrain) glDeleteProgram(s->prog_terrain);
        if (s->prog_light) glDeleteProgram(s->prog_light);
        if (s->prog_line) glDeleteProgram(s->prog_line);
        if (s->prog_sprite) glDeleteProgram(s->prog_sprite);
        if (s->prog_hud_rect) glDeleteProgram(s->prog_hud_rect);
        if (s->prog_hud_text) glDeleteProgram(s->prog_hud_text);
        if (s->vao_quad) glDeleteVertexArrays(1, &s->vao_quad);
        if (s->vbo_quad) glDeleteBuffers(1, &s->vbo_quad);
        if (s->vao_inst) glDeleteVertexArrays(1, &s->vao_inst);
        if (s->vbo_inst) glDeleteBuffers(1, &s->vbo_inst);
        if (s->vao_line) glDeleteVertexArrays(1, &s->vao_line);
        if (s->vbo_line) glDeleteBuffers(1, &s->vbo_line);
        if (s->vao_hud_rect) glDeleteVertexArrays(1, &s->vao_hud_rect);
        if (s->vbo_hud_rect) glDeleteBuffers(1, &s->vbo_hud_rect);
        if (s->vao_hud_text) glDeleteVertexArrays(1, &s->vao_hud_text);
        if (s->vbo_hud_text) glDeleteBuffers(1, &s->vbo_hud_text);
        if (s->tex_font) glDeleteTextures(1, &s->tex_font);

        eglMakeCurrent(s->egl_dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
        if (s->egl_surf != EGL_NO_SURFACE) eglDestroySurface(s->egl_dpy, s->egl_surf);
        if (s->egl_ctx != EGL_NO_CONTEXT) eglDestroyContext(s->egl_dpy, s->egl_ctx);
        eglTerminate(s->egl_dpy);
    }

    free(s->cpu_hud_rect);
    free(s->cpu_hud_text);

    if (s->dpy) {
        if (s->win) XDestroyWindow(s->dpy, s->win);
        XCloseDisplay(s->dpy);
    }

    memset(s, 0, sizeof(*s));
}

int32_t blood_rts_gpu_poll_event(int32_t handle,
                                 int32_t *out_kind, int32_t *out_a,
                                 int32_t *out_b, int32_t *out_c) {
    RtsGpuSlot *s = get_slot(handle);
    if (!s) return 0;

    drain_x11_events(s);
    if (s->ev_tail == s->ev_head) {
        if (out_kind) *out_kind = EV_NONE;
        if (out_a) *out_a = 0;
        if (out_b) *out_b = 0;
        if (out_c) *out_c = 0;
        return 0;
    }

    RtsEvent ev = s->ev_q[s->ev_tail];
    s->ev_tail = (s->ev_tail + 1) % EV_QUEUE_CAP;
    if (out_kind) *out_kind = ev.kind;
    if (out_a) *out_a = ev.a;
    if (out_b) *out_b = ev.b;
    if (out_c) *out_c = ev.c;
    return 1;
}

int32_t blood_rts_gpu_render(int32_t handle,
                             float sun_phase, float time_sec,
                             float world_w, float world_h,
                             const uint8_t *inst_ptr, uint64_t inst_len,
                             const uint8_t *line_ptr, uint64_t line_len,
                             const uint8_t *hud_ptr, uint64_t hud_len) {
    RtsGpuSlot *s = get_slot(handle);
    if (!s) return -1;

    eglMakeCurrent(s->egl_dpy, s->egl_surf, s->egl_surf, s->egl_ctx);

    /* Query live surface dimensions in case WM resized before event drain */
    EGLint surf_w = 0, surf_h = 0;
    eglQuerySurface(s->egl_dpy, s->egl_surf, EGL_WIDTH, &surf_w);
    eglQuerySurface(s->egl_dpy, s->egl_surf, EGL_HEIGHT, &surf_h);
    if (surf_w > 0 && surf_h > 0) {
        s->width = (int)surf_w;
        s->height = (int)surf_h;
    }

    float fw = (float)s->width;
    float fh = (float)s->height;
    float ox = 0.0f, oy = 0.0f, scale = 1.0f;
    compute_viewport(s->width, s->height, world_w, world_h, &ox, &oy, &scale);

    glViewport(0, 0, s->width, s->height);
    glDisable(GL_DEPTH_TEST);
    glDisable(GL_SCISSOR_TEST);
    glDisable(GL_BLEND);

    /* Pass 1: Terrain + Day/Night Backdrop + Slate framing */
    glUseProgram(s->prog_terrain);
    glUniform2f(s->u_ter_res, fw, fh);
    glUniform2f(s->u_ter_origin, ox, oy);
    glUniform1f(s->u_ter_scale, scale);
    glUniform2f(s->u_ter_world, world_w, world_h);
    glUniform1f(s->u_ter_sun, sun_phase);
    glUniform1f(s->u_ter_time, time_sec);
    glBindVertexArray(s->vao_quad);
    glDrawArrays(GL_TRIANGLES, 0, 6);

    /* Clip world-space passes strictly to the rendered arena rectangle */
    int sc_x = (int)floorf(ox);
    int sc_w = (int)ceilf(world_w * scale) + 1;
    int sc_top = (int)floorf(oy);
    int sc_h = (int)ceilf(world_h * scale) + 1;
    int sc_y = s->height - (sc_top + sc_h);
    if (sc_x < 0) { sc_w += sc_x; sc_x = 0; }
    if (sc_y < 0) { sc_h += sc_y; sc_y = 0; }
    if (sc_w < 0) sc_w = 0;
    if (sc_h < 0) sc_h = 0;
    glEnable(GL_SCISSOR_TEST);
    glScissor(sc_x, sc_y, sc_w, sc_h);

    size_t inst_count = (inst_ptr && inst_len >= INST_BYTES) ? (size_t)(inst_len / INST_BYTES) : 0u;
    size_t line_count = (line_ptr && line_len >= LINE_BYTES) ? (size_t)(line_len / LINE_BYTES) : 0u;

    if (inst_count > 0) {
        upload_dynamic(s->vbo_inst, &s->cap_inst, inst_ptr, inst_count * INST_BYTES);

        /* Pass 2: Dynamic Night Lights (additive) */
        glEnable(GL_BLEND);
        glBlendFunc(GL_SRC_ALPHA, GL_ONE);
        glUseProgram(s->prog_light);
        glUniform2f(s->u_lgt_res, fw, fh);
        glUniform2f(s->u_lgt_origin, ox, oy);
        glUniform1f(s->u_lgt_scale, scale);
        glUniform1f(s->u_lgt_sun, sun_phase);
        glUniform1f(s->u_lgt_time, time_sec);
        glBindVertexArray(s->vao_inst);
        glDrawArraysInstanced(GL_TRIANGLES, 0, 6, (GLsizei)inst_count);
    }

    /* Pass 3: World Beams / Lines */
    if (line_count > 0) {
        upload_dynamic(s->vbo_line, &s->cap_line, line_ptr, line_count * LINE_BYTES);
        glEnable(GL_BLEND);
        glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
        glUseProgram(s->prog_line);
        glUniform2f(s->u_lin_res, fw, fh);
        glUniform2f(s->u_lin_origin, ox, oy);
        glUniform1f(s->u_lin_scale, scale);
        glBindVertexArray(s->vao_line);
        glDrawArraysInstanced(GL_TRIANGLES, 0, 6, (GLsizei)line_count);
    }

    /* Pass 4: Instanced SDF Sprites */
    if (inst_count > 0) {
        glEnable(GL_BLEND);
        glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
        glUseProgram(s->prog_sprite);
        glUniform2f(s->u_spr_res, fw, fh);
        glUniform2f(s->u_spr_origin, ox, oy);
        glUniform1f(s->u_spr_scale, scale);
        glUniform1f(s->u_spr_sun, sun_phase);
        glUniform1f(s->u_spr_time, time_sec);
        glBindVertexArray(s->vao_inst);
        glDrawArraysInstanced(GL_TRIANGLES, 0, 6, (GLsizei)inst_count);
    }

    /* Pass 5: Screen-space 2D HUD */
    glDisable(GL_SCISSOR_TEST);
    glEnable(GL_BLEND);
    glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);

    size_t rect_floats = 0u;
    size_t text_floats = 0u;
    if (hud_ptr && hud_len > 0u) {
        uint64_t pos = 0u;
        while (pos < hud_len) {
            uint8_t tag = hud_ptr[pos];
            if (tag == 1u) {
                if (pos + HUD_RECT_BYTES > hud_len) break;
                const uint8_t *p = hud_ptr + pos + 1u;
                float x = read_f32_le(p + 0);
                float y = read_f32_le(p + 4);
                float w = read_f32_le(p + 8);
                float h = read_f32_le(p + 12);
                float r = read_f32_le(p + 16);
                float g = read_f32_le(p + 20);
                float b = read_f32_le(p + 24);
                float a = read_f32_le(p + 28);
                pos += HUD_RECT_BYTES;

                if (ensure_cpu_floats(&s->cpu_hud_rect, &s->cap_hud_rect_floats, rect_floats + 36u)) {
                    float *o = s->cpu_hud_rect + rect_floats;
                    float x1 = x + w;
                    float y1 = y + h;
                    float v[36] = {
                        x,  y,  r, g, b, a,
                        x1, y,  r, g, b, a,
                        x1, y1, r, g, b, a,
                        x,  y,  r, g, b, a,
                        x1, y1, r, g, b, a,
                        x,  y1, r, g, b, a,
                    };
                    memcpy(o, v, sizeof(v));
                    rect_floats += 36u;
                }
            } else if (tag == 2u) {
                if (pos + HUD_TEXT_HDR_BYTES > hud_len) break;
                const uint8_t *p = hud_ptr + pos + 1u;
                float x = read_f32_le(p + 0);
                float y = read_f32_le(p + 4);
                float sc = read_f32_le(p + 8);
                float r = read_f32_le(p + 12);
                float g = read_f32_le(p + 16);
                float b = read_f32_le(p + 20);
                float a = read_f32_le(p + 24);
                uint8_t slen = hud_ptr[pos + 29u];
                if (pos + HUD_TEXT_HDR_BYTES + (uint64_t)slen > hud_len) break;
                const uint8_t *txt = hud_ptr + pos + HUD_TEXT_HDR_BYTES;
                pos += HUD_TEXT_HDR_BYTES + (uint64_t)slen;

                if (sc < 0.25f) sc = 1.0f;
                float adv = 8.0f * sc;
                float gh = 8.0f * sc;
                const float inv_tw = 1.0f / 128.0f;
                const float inv_th = 1.0f / 48.0f;

                if (ensure_cpu_floats(&s->cpu_hud_text, &s->cap_hud_text_floats,
                                      text_floats + (size_t)slen * 48u)) {
                    float cx = x;
                    for (uint8_t i = 0; i < slen; i++) {
                        uint8_t ch = txt[i];
                        if (ch >= 0x20u && ch <= 0x7Eu) {
                            int idx = (int)(ch - 0x20u);
                            int gx = (idx % 16) * 8;
                            int gy = (idx / 16) * 8;
                            float u0 = (float)gx * inv_tw;
                            float v0 = (float)gy * inv_th;
                            float u1 = (float)(gx + 8) * inv_tw;
                            float v1 = (float)(gy + 8) * inv_th;
                            float cx1 = cx + adv;
                            float cy1 = y + gh;
                            float v[48] = {
                                cx,  y,   u0, v0, r, g, b, a,
                                cx1, y,   u1, v0, r, g, b, a,
                                cx1, cy1, u1, v1, r, g, b, a,
                                cx,  y,   u0, v0, r, g, b, a,
                                cx1, cy1, u1, v1, r, g, b, a,
                                cx,  cy1, u0, v1, r, g, b, a,
                            };
                            memcpy(s->cpu_hud_text + text_floats, v, sizeof(v));
                            text_floats += 48u;
                        }
                        cx += adv;
                    }
                }
            } else {
                break;
            }
        }
    }

    if (rect_floats > 0u) {
        upload_dynamic(s->vbo_hud_rect, &s->cap_hud_rect_vbo,
                       s->cpu_hud_rect, rect_floats * sizeof(float));
        glUseProgram(s->prog_hud_rect);
        glUniform2f(s->u_hrect_res, fw, fh);
        glBindVertexArray(s->vao_hud_rect);
        glDrawArrays(GL_TRIANGLES, 0, (GLsizei)(rect_floats / 6u));
    }

    if (text_floats > 0u) {
        upload_dynamic(s->vbo_hud_text, &s->cap_hud_text_vbo,
                       s->cpu_hud_text, text_floats * sizeof(float));
        glUseProgram(s->prog_hud_text);
        glUniform2f(s->u_htxt_res, fw, fh);
        glActiveTexture(GL_TEXTURE0);
        glBindTexture(GL_TEXTURE_2D, s->tex_font);
        glUniform1i(s->u_htxt_tex, 0);
        glBindVertexArray(s->vao_hud_text);
        glDrawArrays(GL_TRIANGLES, 0, (GLsizei)(text_floats / 8u));
    }

    glBindVertexArray(0);
    eglSwapBuffers(s->egl_dpy, s->egl_surf);
    return 0;
}
