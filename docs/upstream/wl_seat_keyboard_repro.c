/* Reproduction for docs/upstream/mutter-headless-seat-keyboard.md.
 *
 * Binds wl_seat and calls wl_seat.get_keyboard although the seat did not advertise
 * the keyboard capability, which is what Qt's Wayland platform plugin does.
 *
 * Build:  cc -o wl_seat_keyboard_repro wl_seat_keyboard_repro.c -lwayland-client
 * Run:    WAYLAND_DISPLAY=<the nested shell's socket> ./wl_seat_keyboard_repro
 * Exit:   0 the compositor survived, 1 the compositor went away (connection lost),
 *         2 no display or no wl_seat.
 */
#include <stdio.h>
#include <string.h>
#include <wayland-client.h>

static struct wl_seat *seat;
static unsigned capabilities = ~0u;

static void on_caps(void *data, struct wl_seat *s, unsigned caps) { capabilities = caps; }
static void on_name(void *data, struct wl_seat *s, const char *name) {}
static const struct wl_seat_listener seat_listener = { on_caps, on_name };

static void on_global(void *data, struct wl_registry *reg, unsigned name, const char *iface, unsigned version) {
  if (!strcmp(iface, "wl_seat")) {
    seat = wl_registry_bind(reg, name, &wl_seat_interface, version < 5 ? version : 5);
    wl_seat_add_listener(seat, &seat_listener, NULL);
  }
}
static void on_remove(void *data, struct wl_registry *reg, unsigned name) {}
static const struct wl_registry_listener reg_listener = { on_global, on_remove };

int main(void) {
  struct wl_display *d = wl_display_connect(NULL);
  if (!d) { fprintf(stderr, "no wayland display\n"); return 2; }
  struct wl_registry *reg = wl_display_get_registry(d);
  wl_registry_add_listener(reg, &reg_listener, NULL);
  wl_display_roundtrip(d);
  wl_display_roundtrip(d);
  if (!seat) { fprintf(stderr, "no wl_seat\n"); return 2; }
  printf("seat capabilities: %u\n", capabilities);
  wl_seat_get_keyboard(seat);
  if (wl_display_roundtrip(d) < 0) { printf("compositor went away\n"); return 1; }
  printf("compositor survived\n");
  return 0;
}
