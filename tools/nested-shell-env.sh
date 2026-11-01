# shellcheck shell=sh
# Shared launcher for every nested, headless gnome-shell (visual, smoke, stacks and app-grid scripts, and any
# ad-hoc test an agent writes). Source it; never start `gnome-shell --headless` yourself.
#
#   . "$(dirname "$0")/nested-shell-env.sh"
#   [ -z "$NESTED_SHELL_INNER" ] && nested_shell_session "$OUT/bus.log" "$0" "$@"   # exec-like, never returns
#   nested_shell_isolate "$WORK"                    # temporary XDG dirs, GNOME_SHELL_SLOWDOWN gone
#   nested_shell_install_fixture "$DATA"            # the virtual keyboard + pointer extension
#   nested_shell_start "$LOG" XDG_DATA_HOME=... D2DA_PROBE=1 ...    # sets SHELL_PID; VAR=VALUE go to the shell only
#   nested_shell_wait_ready || exit 2               # D-Bus API up, seat devices enabled; diagnoses a crash
#   ... on any "shell died" path:  nested_shell_check_crash
#
# Why each part exists (each comes from the apport crash dialog the nested shells raised on the real desktop):
#   - core dumps are off (`ulimit -c 0`, RLIMIT_CORE = 0), so the kernel never hands a crash to apport;
#   - config, cache, data, state and runtime dirs are temporary: the real ~/.config/monitors.xml is never read (mutter
#     loads $XDG_CONFIG_HOME/monitors.xml) and apport's report cannot attach it;
#   - a virtual keyboard and pointer are attached to the nested seat before any client can connect: mutter 50.1
#     segfaults in mtk_anonymous_file_open_fd when a client (Qt does it) calls wl_seat.get_keyboard on a seat that
#     advertises capabilities(0), which is what a headless shell has until a device exists;
#   - the real desktop is unreachable: WAYLAND_DISPLAY, DISPLAY and XAUTHORITY are unset, HOME is a temporary dir, and
#     org.gnome.Nautilus is a recording fake on the session bus and org.freedesktop.FileManager1 cannot start, so code that
#     calls them (file drops) can neither open windows on the real screen nor touch real files; FIXTURE_ROOT and
#     nested_shell_require_inside keep scenarios inside their own temp tree;
#   - a crash is named (NESTED SHELL CRASHED ...) with the log tail, and the whole session is retried once.
#
# Assumptions: POSIX sh; dbus-run-session, gnome-extensions and python3 on PATH. Needs no root.

NESTED_SHELL_FIXTURE_UUID=seat-devices@hyperdock.test
NESTED_SHELL_GEOMETRY=${NESTED_SHELL_GEOMETRY:-1200x800}
NESTED_SHELL_REAL_HOME=${NESTED_SHELL_REAL_HOME:-$HOME}
NESTED_SHELL_REAL_CONFIG_HOME=${NESTED_SHELL_REAL_CONFIG_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}}
NESTED_SHELL_REAL_DATA_HOME=${NESTED_SHELL_REAL_DATA_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}}
export NESTED_SHELL_REAL_HOME NESTED_SHELL_REAL_CONFIG_HOME NESTED_SHELL_REAL_DATA_HOME
SHELL_PID=

# nested_shell_block_activation DIR: session-bus service files (DIR/dbus-1/services, DIR being the bus's XDG_DATA_HOME)
# so nothing real answers the file manager: org.gnome.Nautilus is a recording fake (never touches a file; each call is
# one line `Method <json args>` in $NESTED_SHELL_NAUTILUS_LOG) and org.freedesktop.FileManager1 cannot start. Everything
# else (gnome-shell's own services) activates as usual.
nested_shell_block_activation() {
	mkdir -p "$1/dbus-1/services"
	NESTED_SHELL_NAUTILUS_LOG=$1/nautilus-calls.log
	export NESTED_SHELL_NAUTILUS_LOG
	: >"$NESTED_SHELL_NAUTILUS_LOG"
	cat >"$1/fake-nautilus.py" <<'PYEOF'
import json
import os
from gi.repository import Gio, GLib

XML = """<node><interface name="org.gnome.Nautilus.FileOperations2">
<method name="CopyURIs"><arg type="as" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="MoveURIs"><arg type="as" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="TrashURIs"><arg type="as" direction="in"/><arg type="a{sv}" direction="in"/></method>
</interface></node>"""
LOG = os.environ["NESTED_SHELL_NAUTILUS_LOG"]


def on_call(connection, sender, path, interface, method, params, invocation):
    with open(LOG, "a") as out:
        out.write(method + " " + json.dumps(params.unpack(), default=str) + "\n")
    invocation.return_value(None)


def on_bus(connection, name):
    connection.register_object(
        "/org/gnome/Nautilus/FileOperations2", Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0], on_call, None, None
    )


Gio.bus_own_name(Gio.BusType.SESSION, "org.gnome.Nautilus", Gio.BusNameOwnerFlags.NONE, on_bus, None, None)
GLib.MainLoop().run()
PYEOF
	printf '[D-BUS Service]\nName=org.gnome.Nautilus\nExec=/usr/bin/python3 %s/fake-nautilus.py\n' "$1" \
		>"$1/dbus-1/services/org.gnome.Nautilus.service"
	printf '[D-BUS Service]\nName=org.freedesktop.FileManager1\nExec=/bin/false\n' \
		>"$1/dbus-1/services/org.freedesktop.FileManager1.service"
}

# nested_shell_session BUS_LOG COMMAND [ARG...]
# Outer stage: run COMMAND again under a private D-Bus session with NESTED_SHELL_INNER=1 and core dumps off. When the
# inner run reports a shell crash (NESTED_SHELL_CRASH_MARK is non-empty) it is run once more. Exits with the last status.
nested_shell_session() {
	_ns_bus=$1
	shift
	mkdir -p "$(dirname "$_ns_bus")"
	NESTED_SHELL_CRASH_MARK=$(mktemp)
	export NESTED_SHELL_CRASH_MARK
	unset WAYLAND_DISPLAY DISPLAY XAUTHORITY SSH_AUTH_SOCK
	# The bus daemon reads its service files from the user data dir and the runtime dir BEFORE the system ones, so it
	# gets its own: a service file the user installed can never win over the fake file manager below.
	_ns_block=$(mktemp -d)
	mkdir -p "$_ns_block/config" "$_ns_block/cache" "$_ns_block/state" "$_ns_block/home" "$_ns_block/run"
	chmod 700 "$_ns_block/run"
	nested_shell_block_activation "$_ns_block/data"
	HOME=$_ns_block/home XDG_CONFIG_HOME=$_ns_block/config XDG_CACHE_HOME=$_ns_block/cache XDG_STATE_HOME=$_ns_block/state
	XDG_DATA_HOME=$_ns_block/data XDG_RUNTIME_DIR=$_ns_block/run
	export HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME XDG_DATA_HOME XDG_RUNTIME_DIR
	# shellcheck disable=SC3045  # dash and bash both implement ulimit -c
	ulimit -c 0
	_ns_attempt=1
	while :; do
		NESTED_SHELL_INNER=1 dbus-run-session -- "$@" 2>>"$_ns_bus"
		_ns_status=$?
		if [ -s "$NESTED_SHELL_CRASH_MARK" ] && [ "$_ns_attempt" -lt 2 ]; then
			echo "nested-shell: retrying once after the crash"
			: >"$NESTED_SHELL_CRASH_MARK"
			_ns_attempt=2
			continue
		fi
		rm -rf "$NESTED_SHELL_CRASH_MARK" "$_ns_block"
		exit "$_ns_status"
	done
}

# nested_shell_isolate WORK [real-user-config]: private XDG dirs and HOME under WORK, no slow-motion factor, no real display variables. Call before
# nested_shell_start. `real-user-config` keeps XDG_CONFIG_HOME and XDG_DATA_HOME real (and monitors.xml visible)
# for the one mode that must run on the user's dconf and extensions (smoke-shell.sh with D2DA_SMOKE_REAL_DCONF=1).
nested_shell_isolate() {
	mkdir -p "$1/config" "$1/cache" "$1/state" "$1/data" "$1/run"
	chmod 700 "$1/run"
	XDG_CACHE_HOME=$1/cache XDG_STATE_HOME=$1/state XDG_RUNTIME_DIR=$1/run
	export XDG_CACHE_HOME XDG_STATE_HOME XDG_RUNTIME_DIR
	if [ "$2" = "real-user-config" ]; then
		echo "nested-shell: WARNING: running on the real HOME, XDG_CONFIG_HOME and XDG_DATA_HOME"
		HOME=$NESTED_SHELL_REAL_HOME XDG_CONFIG_HOME=$NESTED_SHELL_REAL_CONFIG_HOME XDG_DATA_HOME=$NESTED_SHELL_REAL_DATA_HOME
		export HOME XDG_CONFIG_HOME XDG_DATA_HOME
	else
		mkdir -p "$1/home/Desktop" "$1/home/Documents" "$1/home/Downloads" "$1/home/Pictures" # what xdg-user-dirs makes
		XDG_CONFIG_HOME=$1/config XDG_DATA_HOME=$1/data HOME=$1/home
		export XDG_CONFIG_HOME XDG_DATA_HOME HOME
	fi
	unset GNOME_SHELL_SLOWDOWN WAYLAND_DISPLAY DISPLAY XAUTHORITY SSH_AUTH_SOCK
	FIXTURE_ROOT=$1
	export FIXTURE_ROOT
}

# nested_shell_require_inside PATH...: exit 2 with a message when a scenario would touch a path outside FIXTURE_ROOT
# (the WORK dir given to nested_shell_isolate): drops, moves and trashing may only ever use fixtures created there.
nested_shell_require_inside() {
	for _ns_path in "$@"; do
		_ns_real=$(realpath -m -- "$_ns_path")
		case $_ns_real in
		"$FIXTURE_ROOT"/*) ;;
		*)
			echo "nested-shell: REFUSED: $_ns_path is outside FIXTURE_ROOT ($FIXTURE_ROOT); a scenario may only touch its own fixtures"
			exit 2
			;;
		esac
	done
}

# nested_shell_install_fixture DATA: write the seat-devices extension where the shell finds it. A headless shell has
# no input device, so its Wayland seat advertises capabilities(0); the extension creates a virtual keyboard and pointer
# so clients can use the seat. Written from here, not copied, so a script anywhere can source this file.
nested_shell_install_fixture() {
	_ns_dir=$1/gnome-shell/extensions/$NESTED_SHELL_FIXTURE_UUID
	mkdir -p "$_ns_dir"
	cat >"$_ns_dir/metadata.json" <<EOF
{
  "uuid": "$NESTED_SHELL_FIXTURE_UUID",
  "name": "Nested shell seat devices",
  "description": "Test fixture, never shipped: a virtual keyboard and pointer for the headless seat.",
  "shell-version": ["50"]
}
EOF
	cat >"$_ns_dir/extension.js" <<'EOF'
import Clutter from 'gi://Clutter';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

export default class SeatDevices extends Extension {
  enable() {
    const seat = global.stage.context.get_backend().get_default_seat();
    this._devices = [Clutter.InputDeviceType.KEYBOARD_DEVICE, Clutter.InputDeviceType.POINTER_DEVICE].map((type) =>
      seat.create_virtual_device(type),
    );
  }

  disable() {
    this._devices = null;
  }
}
EOF
}

# nested_shell_copy_installed UUID DATA: copy an extension the user installed (its compiled schemas live inside it)
# into DATA, for a test of the installed copy.
nested_shell_copy_installed() {
	mkdir -p "$2/gnome-shell/extensions"
	cp -R "$NESTED_SHELL_REAL_DATA_HOME/gnome-shell/extensions/$1" "$2/gnome-shell/extensions/"
}

# nested_shell_gvariant_string TEXT: TEXT as a GVariant text string literal (apostrophes and backslashes escaped).
nested_shell_gvariant_string() {
	printf "'%s'" "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g")"
}

# nested_shell_publish_environment: tell the bus where the shell will run (UpdateActivationEnvironment, as gnome-session
# does): a service the bus starts later (the Extensions service behind `gnome-extensions`, dconf-service) finds the nested
# display and the shell's own config dirs (the real ones in the real-user-config mode), not the bus's private ones. Must
# happen before the shell starts: dconf-service is activated by the shell's first settings write and keeps the dirs it got.
nested_shell_publish_environment() {
	_ns_env="{"
	for _ns_pair in "WAYLAND_DISPLAY=$NESTED_SHELL_DISPLAY" "XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR" "HOME=$HOME" \
		"XDG_CONFIG_HOME=$XDG_CONFIG_HOME" "XDG_DATA_HOME=$XDG_DATA_HOME" "XDG_CACHE_HOME=$XDG_CACHE_HOME" \
		"XDG_STATE_HOME=$XDG_STATE_HOME"; do
		_ns_env="$_ns_env$(nested_shell_gvariant_string "${_ns_pair%%=*}"): $(nested_shell_gvariant_string "${_ns_pair#*=}"), "
	done
	_ns_env=${_ns_env%, }
	NESTED_SHELL_PUBLISHED="$_ns_env}"
	gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
		--method org.freedesktop.DBus.UpdateActivationEnvironment "$NESTED_SHELL_PUBLISHED" >/dev/null 2>&1
}

# nested_shell_start LOG [VAR=VALUE...]: start the shell with core dumps off; VAR=VALUE go to the shell only. Sets SHELL_PID.
# The shell gets its own Wayland socket name; see nested_shell_publish_environment.
nested_shell_start() {
	_ns_log=$1
	shift
	NESTED_SHELL_DISPLAY=d2da-nested-$$
	nested_shell_publish_environment
	(
		# shellcheck disable=SC3045  # dash and bash both implement ulimit -c
		ulimit -c 0
		exec env -u GNOME_SHELL_SLOWDOWN "$@" \
			gnome-shell --headless --no-x11 --wayland-display="$NESTED_SHELL_DISPLAY" \
			--virtual-monitor "$NESTED_SHELL_GEOMETRY"
	) >>"$_ns_log" 2>&1 &
	SHELL_PID=$!
	NESTED_SHELL_LOG=$_ns_log
}

# nested_shell_alive PID: running and not a zombie (an exited, unreaped child still answers kill -0).
nested_shell_alive() {
	[ -r "/proc/$1/status" ] && ! grep -q '^State:[[:space:]]*Z' "/proc/$1/status"
}

# nested_shell_check_crash: call when the shell is gone. Prints the crash banner and returns 0 when it died from a
# crash signal (marks the session for the one retry); returns 1 when it exited by itself.
nested_shell_check_crash() {
	[ -n "$SHELL_PID" ] || return 1
	nested_shell_alive "$SHELL_PID" && return 1
	wait "$SHELL_PID" 2>/dev/null
	_ns_code=$?
	case $_ns_code in
	132 | 134 | 135 | 136 | 139) ;; # SIGILL SIGABRT SIGBUS SIGFPE SIGSEGV: a crash, not our own SIGTERM/SIGKILL
	*) return 1 ;;
	esac
	echo "NESTED SHELL CRASHED: signal $((_ns_code - 128)) (exit $_ns_code). Known cause: mutter 50.1 mtk_anonymous_file_open_fd" \
		"when a client asks for a keyboard on a seat without one; see tools/nested-shell-env.sh."
	echo "--- last lines of ${NESTED_SHELL_LOG:-the shell log} ---"
	tail -n 15 "${NESTED_SHELL_LOG:-/dev/null}" 2>/dev/null
	echo "--- journal (user, last 2 minutes) ---"
	journalctl --user --no-pager --since "-2min" 2>/dev/null | grep -E 'gnome-shell|mutter|segfault' | tail -n 10
	[ -n "$NESTED_SHELL_CRASH_MARK" ] && echo crashed >>"$NESTED_SHELL_CRASH_MARK"
	return 0
}

# nested_shell_wait_ready: wait up to 30 s for the shell's extension D-Bus API, then enable the seat-devices fixture.
# Returns 1 (after naming a crash, if it was one) when the shell did not come up or the fixture cannot be enabled;
# NESTED_SHELL_NO_FIXTURE=1 skips the fixture. Readiness means the fixture reports State: ACTIVE.
nested_shell_wait_ready() {
	_ns_i=0
	until gnome-extensions list >/dev/null 2>&1; do
		_ns_i=$((_ns_i + 1))
		if [ $_ns_i -gt 60 ] || ! nested_shell_alive "$SHELL_PID"; then
			nested_shell_check_crash
			echo "FAIL: gnome-shell did not start (see $NESTED_SHELL_LOG)"
			return 1
		fi
		sleep 0.5
	done
	[ -n "$NESTED_SHELL_NO_FIXTURE" ] && return 0 # the one caller that runs on the real extension dir (see smoke-shell.sh)
	gnome-extensions enable "$NESTED_SHELL_FIXTURE_UUID" >/dev/null 2>&1
	_ns_i=0
	until LC_ALL=C gnome-extensions info "$NESTED_SHELL_FIXTURE_UUID" 2>/dev/null | grep -q 'State:[[:space:]]*ACTIVE'; do
		_ns_i=$((_ns_i + 1))
		if [ $_ns_i -gt 40 ] || ! nested_shell_alive "$SHELL_PID"; then
			nested_shell_check_crash
			echo "nested-shell: FAIL: the seat-devices fixture did not become ACTIVE (nested_shell_install_fixture missing?);" \
				"a client asking for a keyboard would crash mutter"
			return 1
		fi
		sleep 0.25
	done
}
