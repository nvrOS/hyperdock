# mutter: SIGSEGV in mtk_anonymous_file_open_fd when a client calls wl_seat.get_keyboard on a headless seat

Text for https://gitlab.gnome.org/GNOME/mutter/-/issues/new (hyperdock issue
https://github.com/alex-mextner/hyperdock/issues/76). Filing needs a GNOME GitLab
account; see "Status" at the end.

## Summary

`gnome-shell --headless` (mutter) dies with SIGSEGV when a Wayland client calls
`wl_seat.get_keyboard` and the seat advertised `capabilities(0)`, i.e. it has no
keyboard device. The faulting frame is `mtk_anonymous_file_open_fd`, reached from
`wl_event_loop_dispatch`. Qt's Wayland plugin does this; GTK does not (it waits for the
keyboard capability first).

A client that asks for a keyboard the seat never advertised violates the protocol only
mildly (the spec says a client should not, but the compositor must not crash on it).

## Versions

- Ubuntu 26.04, `libmutter-18-0` and `libmutter-mtk-18` 50.1-0ubuntu2.4, gnome-shell 50.1
- Update offered, not tested: `libmutter-18-0` 50.1-0ubuntu2.5

## Reproduction

1. Start a nested headless shell (private bus and HOME, no keyboard device):
   `gnome-shell --headless --no-x11 --virtual-monitor 1200x800 --wayland-display=wl-repro`
2. Build and run the client from `wl_seat_keyboard_repro.c` next to this file:
   `cc -o wl_seat_keyboard_repro wl_seat_keyboard_repro.c -lwayland-client`
   `WAYLAND_DISPLAY=wl-repro ./wl_seat_keyboard_repro`

Observed: the client prints `seat capabilities: 0` and then `compositor went away`; the
shell process is gone with SIGSEGV. 10 of 10 runs crash (3 of 3 with temporary XDG
directories and no keyboard device).

Control: create a virtual keyboard and pointer on the seat before the client connects
(`Clutter.VirtualInputDevice`, seat capabilities 3): 0 of 10 runs crash.

## Expected

The compositor ignores or rejects the request (a protocol error on the client), it does
not dereference a keymap that does not exist.

## Stack

Top of the stack as recorded in the hyperdock investigation:

    #0 mtk_anonymous_file_open_fd   (libmutter-mtk-18)
    #1 ... wl_event_loop_dispatch   (libwayland-server)

Before filing, attach a full `coredumpctl gdb` backtrace with the debug symbols
(`libmutter-18-0-dbgsym`) installed; the two frames above are all this report asserts.

## Workaround used by hyperdock's test harness

The nested shells create a virtual keyboard and pointer on the seat before any client
connects, so the seat advertises capabilities 3 (`tools/nested-shell-env.sh`, scenario
fixtures). Removing that fixture is what makes the crash reproducible.

## Status

- Report text and reproduction client: this directory.
- Filing on gitlab.gnome.org needs the owner's GNOME GitLab login (owner step).
- Re-run of the reproduction after installing `libmutter-18-0` 50.1-0ubuntu2.5 needs the
  package installed through the machine reconciliation (`ubuntu-tweak`), then the
  reproduction above in a nested shell; record the result on issue #76.
