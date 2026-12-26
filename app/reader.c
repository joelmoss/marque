// Flat calls over AccessKit, which speaks to VoiceOver, Narrator, NVDA and Orca. Blood says what is
// on the screen and what to do when a screen reader asks for something.
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#define SDL_MAIN_HANDLED
#include <SDL3/SDL.h>
#if __has_include(<accesskit.h>)
#include <accesskit.h>

// `Node` in reader.blood, field for field.
typedef struct {
    uint64_t id;
    double now, low, high, step;
    float x0, y0, x1, y1;
    uint32_t label_at, label_len, value_at, value_len;
    uint32_t role, flags;
} Node;
enum { OFF = 1, PICKED = 2 };
enum { BUTTON, RADIO, CHECK, SLIDER, LIST, OPTION, FIELD, TAB, HEADING, TEXT, STATUS };

// `Asked` in reader.blood.
typedef struct { uint64_t id; double value; uint32_t action, spare; } Asked;
enum { PRESS = 1, FOCUS, MORE, LESS, SET };

#if defined(__APPLE__)
typedef struct accesskit_macos_subclassing_adapter Adapter;
#elif defined(_WIN32)
typedef struct accesskit_windows_subclassing_adapter Adapter;
#else
typedef struct accesskit_unix_adapter Adapter;
#endif

static const accesskit_node_id ROOT = 1;
static Adapter *adapter;
static SDL_Window *window;
static atomic_bool wanted;
// Requests can come from another thread, so they wait here for the game's loop.
static SDL_Mutex *lock;
static Asked asked[32];
static int asked_from, asked_count;

// Only notes that someone is listening. The next frame tells them everything.
static accesskit_tree_update *on_start(void *u) { (void)u; atomic_store(&wanted, true); return NULL; }
#if !defined(__APPLE__) && !defined(_WIN32)
static void on_stop(void *u) { (void)u; atomic_store(&wanted, false); }
#endif

static void on_ask(accesskit_action_request *r, void *u) {
    (void)u;
    Asked a = { .id = r->target_node };
    switch (r->action) {
        case ACCESSKIT_ACTION_CLICK: a.action = PRESS; break;
        case ACCESSKIT_ACTION_FOCUS: a.action = FOCUS; break;
        case ACCESSKIT_ACTION_INCREMENT: a.action = MORE; break;
        case ACCESSKIT_ACTION_DECREMENT: a.action = LESS; break;
        case ACCESSKIT_ACTION_SET_VALUE:
            if (r->data.has_value && r->data.value.tag == ACCESSKIT_ACTION_DATA_NUMERIC_VALUE) { a.action = SET; a.value = r->data.value.numeric_value; }
            break;
        default: break;
    }
    accesskit_action_request_free(r);
    if (!a.action) return;
    SDL_LockMutex(lock);
    if (asked_count < 32) asked[(asked_from + asked_count++) % 32] = a;
    SDL_UnlockMutex(lock);
}

// Call before the window is first shown.
void mq_read_open(uint64_t sdl_window) {
    window = (SDL_Window *)(uintptr_t)sdl_window;
    lock = SDL_CreateMutex();
    SDL_PropertiesID p = SDL_GetWindowProperties(window);
#if defined(__APPLE__)
    accesskit_macos_add_focus_forwarder_to_window_class("SDL3Window");
    adapter = accesskit_macos_subclassing_adapter_for_window(SDL_GetPointerProperty(p, SDL_PROP_WINDOW_COCOA_WINDOW_POINTER, NULL), on_start, NULL, on_ask, NULL);
#elif defined(_WIN32)
    adapter = accesskit_windows_subclassing_adapter_new((HWND)SDL_GetPointerProperty(p, SDL_PROP_WINDOW_WIN32_HWND_POINTER, NULL), on_start, NULL, on_ask, NULL);
#else
    (void)p;
    adapter = accesskit_unix_adapter_new(on_start, NULL, on_ask, NULL, on_stop, NULL);
#endif
}

uint32_t mq_read_wanted(void) { return adapter && atomic_load(&wanted); }

typedef struct { const Node *nodes; size_t count; const char *text; uint64_t focus; } Told;

static accesskit_role role_of(uint32_t r) {
    switch (r) {
        case BUTTON: return ACCESSKIT_ROLE_BUTTON;
        case RADIO: return ACCESSKIT_ROLE_RADIO_BUTTON;
        case CHECK: return ACCESSKIT_ROLE_CHECK_BOX;
        case SLIDER: return ACCESSKIT_ROLE_SLIDER;
        case LIST: return ACCESSKIT_ROLE_COMBO_BOX;
        case OPTION: return ACCESSKIT_ROLE_LIST_BOX_OPTION;
        case FIELD: return ACCESSKIT_ROLE_TEXT_INPUT;
        case TAB: return ACCESSKIT_ROLE_TAB;
        case HEADING: return ACCESSKIT_ROLE_HEADING;
        case STATUS: return ACCESSKIT_ROLE_STATUS;
        default: return ACCESSKIT_ROLE_LABEL;
    }
}

static accesskit_tree_update *tree_of(void *u) {
    const Told *t = u;
    accesskit_tree_update *out = accesskit_tree_update_with_capacity_and_focus(t->count + 1, t->focus ? t->focus : ROOT);
    accesskit_node *root = accesskit_node_new(ACCESSKIT_ROLE_WINDOW);
    accesskit_node_set_label(root, "Marque");
    for (size_t i = 0; i < t->count; i++) {
        const Node *n = &t->nodes[i];
        accesskit_node *k = accesskit_node_new(role_of(n->role));
        bool picked = n->flags & PICKED, control = n->role < HEADING;
        // A label's words are its value. Everything else is named by them.
        if (n->role == TEXT || n->role == STATUS) accesskit_node_set_value_with_length(k, t->text + n->label_at, n->label_len);
        if (n->role != TEXT) accesskit_node_set_label_with_length(k, t->text + n->label_at, n->label_len);
        if (n->value_len) accesskit_node_set_value_with_length(k, t->text + n->value_at, n->value_len);
        accesskit_node_set_bounds(k, (accesskit_rect){ n->x0, n->y0, n->x1, n->y1 });
        if (n->flags & OFF) accesskit_node_set_disabled(k);
        else if (control) {
            accesskit_node_add_action(k, ACCESSKIT_ACTION_CLICK);
            accesskit_node_add_action(k, ACCESSKIT_ACTION_FOCUS);
        }
        if (n->role == RADIO || n->role == CHECK) accesskit_node_set_toggled(k, picked ? ACCESSKIT_TOGGLED_TRUE : ACCESSKIT_TOGGLED_FALSE);
        if (n->role == TAB || n->role == OPTION) accesskit_node_set_selected(k, picked);
        if (n->role == STATUS) accesskit_node_set_live(k, ACCESSKIT_LIVE_POLITE);
        if (n->role == HEADING) accesskit_node_set_level(k, (size_t)n->now);
        if (n->role == SLIDER) {
            accesskit_node_set_numeric_value(k, n->now);
            accesskit_node_set_min_numeric_value(k, n->low);
            accesskit_node_set_max_numeric_value(k, n->high);
            accesskit_node_set_numeric_value_step(k, n->step);
            if (!(n->flags & OFF)) {
                accesskit_node_add_action(k, ACCESSKIT_ACTION_INCREMENT);
                accesskit_node_add_action(k, ACCESSKIT_ACTION_DECREMENT);
                accesskit_node_add_action(k, ACCESSKIT_ACTION_SET_VALUE);
            }
        }
        accesskit_node_push_child(root, n->id);
        accesskit_tree_update_push_node(out, n->id, k);
    }
    accesskit_tree_update_push_node(out, ROOT, root);
    accesskit_tree_update_set_tree_info(out, accesskit_tree_info_new(ROOT));
    return out;
}

void mq_read_tell(const Node *nodes, size_t count, const uint8_t *text, size_t text_len, uint64_t focus) {
    (void)text_len;
    Told t = { nodes, count, (const char *)text, focus };
#if defined(__APPLE__)
    accesskit_macos_queued_events *e = accesskit_macos_subclassing_adapter_update_if_active(adapter, tree_of, &t);
    if (e) accesskit_macos_queued_events_raise(e);
#elif defined(_WIN32)
    accesskit_windows_queued_events *e = accesskit_windows_subclassing_adapter_update_if_active(adapter, tree_of, &t);
    if (e) accesskit_windows_queued_events_raise(e);
#else
    int x = 0, y = 0, w = 0, h = 0, top = 0, left = 0, bottom = 0, right = 0;
    SDL_GetWindowPosition(window, &x, &y);
    SDL_GetWindowSize(window, &w, &h);
    SDL_GetWindowBordersSize(window, &top, &left, &bottom, &right);
    accesskit_unix_adapter_set_root_window_bounds(adapter, (accesskit_rect){ x - left, y - top, x + w + right, y + h + bottom }, (accesskit_rect){ x, y, x + w, y + h });
    accesskit_unix_adapter_update_if_active(adapter, tree_of, &t);
#endif
}

// Whether the window has the keyboard.
void mq_read_focus(uint32_t on) {
    if (!adapter) return;
#if defined(__APPLE__)
    accesskit_macos_queued_events *e = accesskit_macos_subclassing_adapter_update_view_focus_state(adapter, on != 0);
    if (e) accesskit_macos_queued_events_raise(e);
#elif !defined(_WIN32)
    accesskit_unix_adapter_update_window_focus_state(adapter, on != 0);
#else
    (void)on; // The Windows adapter sees it for itself.
#endif
}

uint32_t mq_read_next(Asked *out) {
    if (!adapter) return 0;
    SDL_LockMutex(lock);
    bool any = asked_count > 0;
    if (any) {
        *out = asked[asked_from];
        asked_from = (asked_from + 1) % 32;
        asked_count--;
    }
    SDL_UnlockMutex(lock);
    return any;
}

// Call before the window closes.
void mq_read_close(void) {
    if (!adapter) return;
#if defined(__APPLE__)
    accesskit_macos_subclassing_adapter_free(adapter);
#elif defined(_WIN32)
    accesskit_windows_subclassing_adapter_free(adapter);
#else
    accesskit_unix_adapter_free(adapter);
#endif
    adapter = NULL;
}

#else // A platform AccessKit does not cover: nobody is ever listening.
void mq_read_open(uint64_t window) { (void)window; }
uint32_t mq_read_wanted(void) { return 0; }
void mq_read_tell(const void *nodes, size_t count, const uint8_t *text, size_t text_len, uint64_t focus) { (void)nodes; (void)count; (void)text; (void)text_len; (void)focus; }
void mq_read_focus(uint32_t on) { (void)on; }
uint32_t mq_read_next(void *out) { (void)out; return 0; }
void mq_read_close(void) {}
#endif
