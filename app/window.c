// Flat calls over SDL3, for what Blood cannot read itself: its event union and its native handles.
// Blood runs the loop and decides what every event means.
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#define SDL_MAIN_HANDLED
#include <SDL3/SDL.h>
#include <SDL3/SDL_main.h>

static SDL_Window *window;
static SDL_MetalView metal;
static SDL_Gamepad *pad;
static SDL_AudioStream *speaker;
static char typed[256];

// The window stays off the screen until mq_win_show. A hidden one never takes the screen or the
// focus, so the game can be checked while you work.
uint32_t mq_win_open(const uint8_t *title, size_t n, uint32_t w, uint32_t h, uint32_t least_w, uint32_t least_h, uint32_t hidden) {
    char name[128];
    if (n >= sizeof name) n = sizeof name - 1;
    memcpy(name, title, n);
    name[n] = 0;
    SDL_SetMainReady();
    SDL_SetHint(SDL_HINT_APP_NAME, name);
    if (hidden) SDL_SetHint(SDL_HINT_MAC_BACKGROUND_APP, "1");
    if (!SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMEPAD)) return 0;
    // The game is just as playable on a machine with nothing to hear it on.
    if (!hidden && SDL_InitSubSystem(SDL_INIT_AUDIO)) {
        SDL_AudioSpec spec = { SDL_AUDIO_F32, 1, 48000 };
        speaker = SDL_OpenAudioDeviceStream(SDL_AUDIO_DEVICE_DEFAULT_PLAYBACK, &spec, NULL, NULL);
        if (speaker) SDL_ResumeAudioStreamDevice(speaker);
    }
    SDL_WindowFlags flags = SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY | SDL_WINDOW_HIDDEN;
#ifdef __APPLE__
    flags |= SDL_WINDOW_METAL;
#endif
    window = SDL_CreateWindow(name, (int)w, (int)h, flags);
    if (!window) return 0;
    SDL_SetWindowMinimumSize(window, (int)least_w, (int)least_h);
    return 1;
}

// A screen reader has to be attached before the window first shows.
uint64_t mq_win_handle(void) { return (uint64_t)(uintptr_t)window; }
void mq_win_show(void) { SDL_ShowWindow(window); SDL_RaiseWindow(window); }

size_t mq_win_fault(uint8_t *out, size_t cap) {
    const char *m = SDL_GetError();
    size_t n = strlen(m);
    if (n > cap) n = cap;
    if (n) memcpy(out, m, n);
    return n;
}

// The handles a GPU surface is made from: 1 a Metal layer, 2 a Win32 window, 3 Wayland, 4 X11.
uint32_t mq_win_native(uint64_t *out, size_t n) {
    if (n < 2) return 0;
    SDL_PropertiesID p = SDL_GetWindowProperties(window);
#if defined(__APPLE__)
    (void)p;
    if (!metal) metal = SDL_Metal_CreateView(window);
    out[0] = (uint64_t)(uintptr_t)SDL_Metal_GetLayer(metal);
    out[1] = 0;
    return out[0] ? 1 : 0;
#elif defined(_WIN32)
    out[0] = (uint64_t)(uintptr_t)SDL_GetPointerProperty(p, SDL_PROP_WINDOW_WIN32_INSTANCE_POINTER, NULL);
    out[1] = (uint64_t)(uintptr_t)SDL_GetPointerProperty(p, SDL_PROP_WINDOW_WIN32_HWND_POINTER, NULL);
    return out[1] ? 2 : 0;
#else
    out[0] = (uint64_t)(uintptr_t)SDL_GetPointerProperty(p, SDL_PROP_WINDOW_WAYLAND_DISPLAY_POINTER, NULL);
    out[1] = (uint64_t)(uintptr_t)SDL_GetPointerProperty(p, SDL_PROP_WINDOW_WAYLAND_SURFACE_POINTER, NULL);
    if (out[0] && out[1]) return 3;
    out[0] = (uint64_t)(uintptr_t)SDL_GetPointerProperty(p, SDL_PROP_WINDOW_X11_DISPLAY_POINTER, NULL);
    out[1] = (uint64_t)SDL_GetNumberProperty(p, SDL_PROP_WINDOW_X11_WINDOW_NUMBER, 0);
    return out[0] && out[1] ? 4 : 0;
#endif
}

// `Size` in window.blood: points, then pixels.
typedef struct { uint32_t w, h, px_w, px_h; } Size;
void mq_win_size(Size *out) {
    int w = 0, h = 0, pw = 0, ph = 0;
    SDL_GetWindowSize(window, &w, &h);
    SDL_GetWindowSizeInPixels(window, &pw, &ph);
    *out = (Size){ (uint32_t)w, (uint32_t)h, (uint32_t)pw, (uint32_t)ph };
}

// `Event` in window.blood, field for field.
typedef struct { uint32_t kind, key, mods, button; float x, y, dx, dy; } Event;
enum { NONE, QUIT, SIZED, MOVED, PRESSED, RELEASED, WHEELED, KEYED, TYPED, BLURRED, PADDED, FOCUSED, OTHER };

static uint32_t mods_of(SDL_Keymod m) {
    return (m & SDL_KMOD_SHIFT ? 1u : 0) | (m & SDL_KMOD_CTRL ? 2u : 0) | (m & SDL_KMOD_ALT ? 4u : 0) | (m & SDL_KMOD_GUI ? 8u : 0);
}

// Takes the next event, waiting up to `wait_ms` for one. Returns false once there are none.
uint32_t mq_win_next(uint32_t wait_ms, Event *out) {
    SDL_Event e;
    memset(out, 0, sizeof *out);
    if (wait_ms ? !SDL_WaitEventTimeout(&e, (Sint32)wait_ms) : !SDL_PollEvent(&e)) return 0;
    out->kind = OTHER;
    out->mods = mods_of(SDL_GetModState());
    switch (e.type) {
        case SDL_EVENT_QUIT: case SDL_EVENT_WINDOW_CLOSE_REQUESTED: out->kind = QUIT; break;
        case SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED: case SDL_EVENT_WINDOW_RESIZED: case SDL_EVENT_WINDOW_EXPOSED: out->kind = SIZED; break;
        case SDL_EVENT_WINDOW_FOCUS_LOST: out->kind = BLURRED; break;
        case SDL_EVENT_WINDOW_FOCUS_GAINED: out->kind = FOCUSED; break;
        case SDL_EVENT_MOUSE_MOTION: out->kind = MOVED; out->x = e.motion.x; out->y = e.motion.y; out->dx = e.motion.xrel; out->dy = e.motion.yrel; break;
        case SDL_EVENT_MOUSE_BUTTON_DOWN: case SDL_EVENT_MOUSE_BUTTON_UP:
            out->kind = e.type == SDL_EVENT_MOUSE_BUTTON_DOWN ? PRESSED : RELEASED;
            out->button = e.button.button; out->x = e.button.x; out->y = e.button.y; break;
        case SDL_EVENT_MOUSE_WHEEL: out->kind = WHEELED; out->x = e.wheel.mouse_x; out->y = e.wheel.mouse_y; out->dx = e.wheel.x; out->dy = e.wheel.y; break;
        case SDL_EVENT_KEY_DOWN: out->kind = KEYED; out->key = e.key.key; out->button = e.key.repeat; out->mods = mods_of(e.key.mod); break;
        case SDL_EVENT_TEXT_INPUT: out->kind = TYPED; SDL_strlcpy(typed, e.text.text, sizeof typed); break;
        case SDL_EVENT_GAMEPAD_ADDED: if (!pad) pad = SDL_OpenGamepad(e.gdevice.which); break;
        case SDL_EVENT_GAMEPAD_REMOVED:
            if (pad && SDL_GetGamepadID(pad) == e.gdevice.which) { SDL_CloseGamepad(pad); pad = NULL; }
            break;
        case SDL_EVENT_GAMEPAD_BUTTON_DOWN: out->kind = PADDED; out->button = e.gbutton.button; break;
        default: break;
    }
    return 1;
}

// The text of the last TYPED event.
size_t mq_win_typed(uint8_t *out, size_t cap) {
    size_t n = strlen(typed);
    if (n > cap) n = cap;
    if (n) memcpy(out, typed, n);
    return n;
}

// What is on the clipboard as text, or nothing when it is longer than `cap`.
size_t mq_win_paste(uint8_t *out, size_t cap) {
    char *t = SDL_GetClipboardText();
    size_t n = t ? strlen(t) : 0;
    if (n > cap) n = 0;
    if (n) memcpy(out, t, n);
    SDL_free(t);
    return n;
}

// Tells the player something when the game can no longer draw it.
void mq_win_alert(const uint8_t *text, size_t n) {
    char m[512];
    if (n >= sizeof m) n = sizeof m - 1;
    memcpy(m, text, n);
    m[n] = 0;
    SDL_ShowSimpleMessageBox(SDL_MESSAGEBOX_ERROR, "Marque", m, window);
}

// Turns typing on with the caret's place, so an input method can put its list beside it.
void mq_win_typing(uint32_t on, int32_t x, int32_t y, int32_t w, int32_t h) {
    SDL_Rect r = { x, y, w, h };
    if (on) { SDL_SetTextInputArea(window, &r, 0); SDL_StartTextInput(window); }
    else if (SDL_TextInputActive(window)) SDL_StopTextInput(window);
}

void mq_win_fullscreen(uint32_t on) { SDL_SetWindowFullscreen(window, on != 0); }
uint32_t mq_win_is_fullscreen(void) { return (SDL_GetWindowFlags(window) & SDL_WINDOW_FULLSCREEN) != 0; }

// 0 an arrow, 1 a pointing hand, 2 a text bar, 3 a grab.
void mq_win_cursor(uint32_t kind) {
    static SDL_Cursor *made[4];
    static const SDL_SystemCursor from[4] = { SDL_SYSTEM_CURSOR_DEFAULT, SDL_SYSTEM_CURSOR_POINTER, SDL_SYSTEM_CURSOR_TEXT, SDL_SYSTEM_CURSOR_MOVE };
    if (kind > 3) return;
    if (!made[kind]) made[kind] = SDL_CreateSystemCursor(from[kind]);
    SDL_SetCursor(made[kind]);
}

// Where this player's saves and settings go, made if it is missing. Ends with a separator.
size_t mq_win_folder(uint8_t *out, size_t cap) {
    char *p = SDL_GetPrefPath("", "Marque");
    size_t n = p ? strlen(p) : 0;
    if (n > cap) n = 0;
    if (n) memcpy(out, p, n);
    SDL_free(p);
    return n;
}

// Plays samples at 48,000 a second in place of any still playing.
void mq_win_sound(const float *samples, size_t n) {
    if (!speaker) return;
    SDL_ClearAudioStream(speaker);
    SDL_PutAudioStreamData(speaker, samples, (int)(n * sizeof *samples));
}

// A game to its bytes and back, for saving. Blood checks that they are the right ones.
void mq_win_bytes(const void *game, uint8_t *out, size_t n) { memcpy(out, game, n); }
void mq_win_restore(void *game, const uint8_t *from, size_t n) { memcpy(game, from, n); }

void mq_win_close(void) {
    if (speaker) { SDL_DestroyAudioStream(speaker); speaker = NULL; }
    if (metal) { SDL_Metal_DestroyView(metal); metal = NULL; }
    if (window) { SDL_DestroyWindow(window); window = NULL; }
    SDL_Quit();
}
