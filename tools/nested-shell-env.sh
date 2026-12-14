# shellcheck shell=sh
# Shared launcher for every nested, headless gnome-shell (visual, smoke, stacks and app-grid scripts, and any
# ad-hoc test an agent writes). Source it; never start `gnome-shell --headless` yourself.
#
#   . "$(dirname "$0")/nested-shell-env.sh"
#   [ -z "$NESTED_SHELL_INNER" ] && nested_shell_session "$OUT/bus.log" "$0" "$@"   # exec-like, never returns
#   WORK=$(mktemp -d "$NESTED_SHELL_SESSION_DIR/work.XXXXXX")   # inside the session dir: a cancelled or killed run removes it
#   nested_shell_isolate "$WORK"                    # temporary XDG dirs, GNOME_SHELL_SLOWDOWN gone
#   nested_shell_install_fixture "$DATA"            # the virtual keyboard + pointer extension
#   nested_shell_start "$LOG" PATH=... D2DA_PROBE=1 ...            # sets SHELL_PID; VAR=VALUE go to the shell only (never HOME, XDG_*, DBUS_*)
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
#   - the desktop's session bus and the user's systemd manager are unreachable: nested_shell_session drops every inherited session
#     D-Bus address and runs the script on a bus of its own (dbus-run-session), and nested_shell_require_private_bus makes
#     nested_shell_isolate, nested_shell_publish_environment, nested_shell_start and nested_shell_wait_ready exit 2 unless
#     DBUS_SESSION_BUS_ADDRESS is that private bus. The helper never runs `systemctl --user set-environment` or
#     `dbus-update-activation-environment`, and publishes the shell's environment with `gdbus --address <private bus>`, never
#     `--session`. Why: the desktop's bus daemon forwards UpdateActivationEnvironment to systemd (SetEnvironment), so a call
#     that reaches it rewrites HOME and XDG_* for every user service until the next login (docs/CI.md, incident #102);
#   - nothing real is writable: HOME, XDG_CONFIG_HOME and XDG_DATA_HOME are always temporary (no mode keeps the user's dconf),
#     and the helper never calls systemd-run or systemctl: what a session started (gvfs's wsdd, dconf-service) is stopped by
#     the tag in its environment (nested_shell_stop_contained);
#
# Assumptions: POSIX sh; dbus-run-session, setsid, gdbus, a standalone kill (procps), gnome-extensions and python3 on PATH; GNU realpath (-m) and grep (-z). Needs no root.

NESTED_SHELL_FIXTURE_UUID=seat-devices@hyperdock.test
NESTED_SHELL_GEOMETRY=${NESTED_SHELL_GEOMETRY:-1200x800}
NESTED_SHELL_REAL_RUNTIME_DIR=${NESTED_SHELL_REAL_RUNTIME_DIR-$XDG_RUNTIME_DIR}
NESTED_SHELL_REAL_DATA_DIRS=${NESTED_SHELL_REAL_DATA_DIRS:-${XDG_DATA_DIRS:-/usr/local/share:/usr/share}}
NESTED_SHELL_REAL_HOME=${NESTED_SHELL_REAL_HOME:-$HOME}
NESTED_SHELL_REAL_DATA_HOME=${NESTED_SHELL_REAL_DATA_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}}
NESTED_SHELL_REAL_BUS_ADDRESS=${NESTED_SHELL_REAL_BUS_ADDRESS-${DBUS_SESSION_BUS_ADDRESS-}}
export NESTED_SHELL_REAL_BUS_ADDRESS NESTED_SHELL_REAL_DATA_DIRS NESTED_SHELL_REAL_RUNTIME_DIR NESTED_SHELL_REAL_HOME NESTED_SHELL_REAL_DATA_HOME
SHELL_PID=
NESTED_SHELL_CHILD=
NESTED_SHELL_GROUP=

# nested_shell_bus_path ADDRESS: the socket path of a single `unix:path=` D-Bus address, optionally followed by one `,guid=HEX`.
# Fails for everything else (abstract sockets, systemd:, tcp:, a `;` list, percent escapes, a second `path=` or any other option:
# GLib keeps the LAST of a repeated key, so only the first being checked would not be enough): none of them is ever accepted.
nested_shell_bus_path() {
	case $1 in
	*";"* | *"%"*) return 1 ;;
	unix:path=/*)
		_ns_busp=${1#unix:path=}
		case $_ns_busp in
		*,*)
			_ns_busopt=${_ns_busp#*,}
			_ns_busp=${_ns_busp%%,*}
			case $_ns_busopt in
			guid= | guid=*[!0-9a-f]*) return 1 ;;
			guid=*) ;;
			*) return 1 ;;
			esac
			;;
		esac
		printf '%s\n' "$_ns_busp"
		;;
	*) return 1 ;;
	esac
}

# nested_shell_bus_verdict SOCKET: prints why SOCKET cannot be the private bus, nothing when it can. Symlinks are resolved
# first. It is refused when it is the desktop's bus (the address the launcher started with, or $XDG_RUNTIME_DIR/bus, or
# /run/user/UID/bus) or lives under /run; it is accepted only under the session's own dir (nested_shell_bus_config makes dbus-run-session listen there).
nested_shell_bus_verdict() {
	_ns_real=$(realpath -- "$1" 2>/dev/null) || {
		echo "$1 cannot be resolved"
		return 0
	}
	for _ns_cand in "$(nested_shell_bus_path "$NESTED_SHELL_REAL_BUS_ADDRESS" 2>/dev/null)" \
		"$NESTED_SHELL_REAL_RUNTIME_DIR/bus" "/run/user/$(id -u)/bus"; do
		[ -n "$_ns_cand" ] || continue
		if [ "$(realpath -m -- "$_ns_cand")" = "$_ns_real" ]; then
			echo "$_ns_real is the desktop's own session bus"
			return 0
		fi
	done
	case $_ns_real in
	/run/* | /var/run/*)
		echo "$_ns_real is under /run, where the desktop's buses live"
		return 0
		;;
	esac
	_ns_root=$(realpath -m -- "$NESTED_SHELL_SESSION_DIR")
	case $_ns_real in "$_ns_root"/*) return 0 ;; esac
	echo "$_ns_real is outside the session dir $_ns_root"
}

# nested_shell_require_private_bus: exit 2 (REFUSED) unless DBUS_SESSION_BUS_ADDRESS is the private bus that
# nested_shell_session started for this run. Structural, not advisory: it needs the inner stage (NESTED_SHELL_INNER and the
# session dir nested_shell_session exports) and a single unix:path= socket this user owns that is not the desktop's bus and
# sits in a temp dir. A call to the desktop's bus is what rewrote the user's systemd environment (docs/CI.md).
nested_shell_require_private_bus() {
	_ns_why=
	_ns_sock=
	# shellcheck disable=SC3067  # dash and bash both implement test -O
	if [ -z "$NESTED_SHELL_INNER" ] || [ ! -d "$NESTED_SHELL_SESSION_DIR" ]; then
		_ns_why="this is not the inner stage of nested_shell_session, so the session bus is the desktop's own"
	elif ! _ns_sock=$(nested_shell_bus_path "${DBUS_SESSION_BUS_ADDRESS-}"); then
		_ns_why="DBUS_SESSION_BUS_ADDRESS is not a single unix:path= address (${DBUS_SESSION_BUS_ADDRESS-unset})"
	elif [ ! -S "$_ns_sock" ] || [ ! -O "$_ns_sock" ]; then
		_ns_why="$_ns_sock is not a socket owned by this user"
	else
		_ns_why=$(nested_shell_bus_verdict "$_ns_sock")
	fi
	if [ -n "$_ns_why" ]; then
		echo "nested-shell: REFUSED: $_ns_why; a nested shell may only talk to the private bus nested_shell_session starts" \
			"(docs/CI.md, 'Why the helper cannot reach the real bus')"
		exit 2
	fi
}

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
	# gvfs (it starts wsdd, WS-Discovery on the real LAN), Tracker/LocalSearch, online accounts, evolution, avahi reach outside
	# the sandbox. The price: with GIO_USE_VFS=local there is no trash:/// backend, so the dock's Trash item reads as empty and
	# a scenario cannot test it (gvfs's trash would also see the .Trash-UID folders of the real mounted drives)
	_ns_dirs=${NESTED_SHELL_REAL_DATA_DIRS:-/usr/local/share:/usr/share}:/usr/local/share:/usr/share
	_ns_files=$(IFS=:; for _ns_d in $_ns_dirs; do [ -d "$_ns_d/dbus-1/services" ] && printf '%s\n' "$_ns_d/dbus-1/services"/*.service; done)
	for _ns_file in $_ns_files; do
		[ -f "$_ns_file" ] || continue
		_ns_name=$(sed -n 's/^Name=//p' "$_ns_file" | head -n 1)
		case $_ns_name in
		org.gtk.vfs.* | org.gtk.Private.* | org.freedesktop.Tracker* | org.freedesktop.LocalSearch* | \
			org.gnome.OnlineAccounts | org.gnome.Identity | org.gnome.evolution.dataserver.* | org.freedesktop.Avahi*)
			printf '[D-BUS Service]\nName=%s\nExec=/bin/false\n' "$_ns_name" >"$1/dbus-1/services/$_ns_name.service"
			;;
		esac
	done
}

# nested_shell_tagged_pids: the pids of every process of this user that carries this session's tag (NESTED_SHELL_SESSION_TAG, set
# only on the inner command, so the launcher and its own helpers never match). The tag is in the environment, which a child
# inherits through fork, setsid and the dbus-daemon that activates services, so it finds a daemon that left the process group
# and the session on purpose (gvfs's wsdd did). /proc/PID/environ of another user's process is unreadable, so only our own match.
nested_shell_tagged_pids() {
	LC_ALL=C grep -l -a -z -x -F "NESTED_SHELL_SESSION_TAG=$NESTED_SHELL_SESSION_DIR" /proc/[0-9]*/environ 2>/dev/null |
		sed -n 's|^/proc/\([0-9][0-9]*\)/environ$|\1|p'
}

# nested_shell_stop_contained: stop what the current session started: the launched command, its process group, then every
# process still carrying the session tag (TERM first, KILL after two seconds). `env kill`: dash's kill builtin has no `--`.
nested_shell_stop_contained() {
	if [ -n "$NESTED_SHELL_CHILD" ]; then # the launcher itself: a TERM that came before the group existed
		env kill -s TERM "$NESTED_SHELL_CHILD" >/dev/null 2>&1
		wait "$NESTED_SHELL_CHILD" >/dev/null 2>&1
		NESTED_SHELL_CHILD=
	fi
	_ns_group=$NESTED_SHELL_GROUP
	NESTED_SHELL_GROUP=
	[ -n "$_ns_group" ] && env kill -s TERM -- "-$_ns_group" >/dev/null 2>&1
	[ -n "$NESTED_SHELL_SESSION_DIR" ] || return 0
	_ns_n=0
	while _ns_n=$((_ns_n + 1)) && [ $_ns_n -le 40 ]; do
		_ns_pids=$(nested_shell_tagged_pids)
		[ -z "$_ns_pids" ] && { [ -z "$_ns_group" ] || ! env kill -0 -- "-$_ns_group" 2>/dev/null; } && break
		[ $_ns_n -eq 1 ] && [ -n "$_ns_pids" ] && env kill -s TERM $_ns_pids >/dev/null 2>&1
		if [ $_ns_n -eq 21 ]; then
			[ -n "$_ns_group" ] && env kill -s KILL -- "-$_ns_group" >/dev/null 2>&1
			[ -n "$_ns_pids" ] && env kill -s KILL $_ns_pids >/dev/null 2>&1
		fi
		sleep 0.1
	done
}

# nested_shell_bus_config FILE: sets _ns_busconf to a copy of the distribution's session.conf whose listen address is
# unix:dir=$NESTED_SHELL_SESSION_DIR (exit 2 when there is no session.conf with a listen element). Why: before dbus
# 1.15.2 a `unix:tmpdir` address makes an ABSTRACT socket, which the bus guard (a unix:path socket it can check and own) refuses
# in every real session; `unix:dir` is a path socket on every version and puts it inside the session dir.
nested_shell_bus_config() {
	_ns_busconf=
	for _ns_conf in /usr/share/dbus-1/session.conf /etc/dbus-1/session.conf; do
		[ -f "$_ns_conf" ] || continue
		grep -q '<listen>[^<]*</listen>' "$_ns_conf" || continue
		# the listen address is ours; a relative <includedir> would otherwise resolve next to the copy; the local override files
		# are dropped (one of them could add a second listen address, which the guard refuses)
		sed -e "s|<listen>[^<]*</listen>|<listen>unix:dir=$NESTED_SHELL_SESSION_DIR</listen>|" \
			-e "s|<includedir>\([^/<][^<]*\)</includedir>|<includedir>${_ns_conf%/*}/\1</includedir>|" \
			-e '/<include ignore_missing="yes">\/etc\/dbus-1\/session\(-local\)\{0,1\}\.conf<\/include>/d' "$_ns_conf" >"$1" || continue
		_ns_busconf=$1
		return 0
	done
	echo "nested-shell: no dbus session.conf with a <listen> element in /usr/share/dbus-1 or /etc/dbus-1: cannot give the session a socket inside its own dir"
	rm -rf "$NESTED_SHELL_SESSION_DIR"
	exit 2
}

# nested_shell_write_watchdog FILE: the script that outlives a launcher killed with SIGKILL. Arguments: launcher pid, process group
# of the session, session tag. It exits as soon as the session's group is gone (the launcher's own sweep did the work) and, when
# the launcher is gone first, sends TERM to the group and to every process carrying the tag, KILL two seconds later, then removes
# the session dir the launcher would have removed.
nested_shell_write_watchdog() {
	cat >"$1" <<'WATCHDOG'
alive() { [ -r "/proc/$1/status" ] && ! grep -q '^State:[[:space:]]*Z' "/proc/$1/status"; } # an exited, unreaped launcher is gone
tagged() {
	LC_ALL=C grep -l -a -z -x -F "NESTED_SHELL_SESSION_TAG=$3" /proc/[0-9]*/environ 2>/dev/null |
		sed -n 's|^/proc/\([0-9][0-9]*\)/environ$|\1|p'
}
while alive "$1" && { env kill -0 -- "-$2" 2>/dev/null || [ -n "$(tagged "$@")" ]; }; do sleep 1; done
alive "$1" && exit 0 # the session ended first: the launcher stops what is left and removes the dir itself
env kill -s TERM -- "-$2" 2>/dev/null
n=0
while [ $n -lt 40 ]; do
	pids=$(tagged "$@")
	[ -z "$pids" ] && ! env kill -0 -- "-$2" 2>/dev/null && break
	[ $n -eq 0 ] && [ -n "$pids" ] && env kill -s TERM $pids 2>/dev/null
	if [ $n -eq 20 ]; then
		env kill -s KILL -- "-$2" 2>/dev/null
		[ -n "$pids" ] && env kill -s KILL $pids 2>/dev/null
	fi
	n=$((n + 1))
	sleep 0.1
done
rm -rf -- "$3"
WATCHDOG
}

# nested_shell_run_contained BUS_LOG COMMAND [ARG...]: run COMMAND under a private D-Bus session in its own session (setsid:
# a terminal's ^C or hangup reaches the launcher only, which then stops everything; a SIGKILL of the launcher is caught by the
# watchdog), and stop everything the session started
# afterwards (also when this script is cancelled, see nested_shell_session), so nothing it started (gvfs helpers, wsdd,
# dconf-service, a daemonized service) outlives it. No systemd call is ever made: the user's service manager is out of reach by
# construction (docs/CI.md). The command runs in the background and is waited for, so a SIGTERM reaches the trap at once.
nested_shell_run_contained() {
	_ns_logfile=$1
	shift
	nested_shell_bus_config "$NESTED_SHELL_SESSION_DIR/bus.conf"
	nested_shell_write_watchdog "$NESTED_SHELL_SESSION_DIR/watchdog.sh"
	# The watchdog (its own session, no tag) stops the session when the launcher disappears without running its trap: a SIGKILL of
	# the launcher's process group by a harness timeout would otherwise leave an orphaned shell writing into the next run's log.
	NESTED_SHELL_INNER=1 NESTED_SHELL_SESSION_TAG=$NESTED_SHELL_SESSION_DIR setsid -w sh -c '
		NESTED_SHELL_SESSION_TAG= setsid sh "$1" "$2" "$$" "$3" >/dev/null &
		shift 3
		exec dbus-run-session "$@"' sh "$NESTED_SHELL_SESSION_DIR/watchdog.sh" "$$" "$NESTED_SHELL_SESSION_DIR" \
		${_ns_busconf:+"--config-file=$_ns_busconf"} -- "$@" 2>>"$_ns_logfile" &
	NESTED_SHELL_CHILD=$!
	NESTED_SHELL_GROUP=$!
	wait "$NESTED_SHELL_CHILD"
	_ns_rc=$?
	NESTED_SHELL_CHILD=
	nested_shell_stop_contained
	return $_ns_rc
}

# nested_shell_cancelled STATUS: the trap of nested_shell_session: stop the session, remove what it made, exit 128+signal.
nested_shell_cancelled() {
	nested_shell_stop_contained
	rm -rf "$NESTED_SHELL_CRASH_MARK" "$NESTED_SHELL_SESSION_DIR"
	exit "$1"
}

# nested_shell_session BUS_LOG COMMAND [ARG...]
# Outer stage: run COMMAND again under a private D-Bus session with NESTED_SHELL_INNER=1 and core dumps off. When the
# inner run reports a shell crash (NESTED_SHELL_CRASH_MARK is non-empty) it is run once more. Exits with the last status.
nested_shell_session() {
	_ns_bus=$1
	shift
	mkdir -p "$(dirname "$_ns_bus")"
	env kill -0 $$ 2>/dev/null || {
		echo "nested-shell: REFUSED: no standalone kill program on PATH (package procps), the session could not be stopped"
		exit 2
	}
	unset WAYLAND_DISPLAY DISPLAY XAUTHORITY SSH_AUTH_SOCK
	# The launcher needs no bus of its own and makes no systemd call.
	# Dropping every inherited address means the only SESSION bus the inner stage can see is the private one dbus-run-session sets
	# (the system bus is not touched: the shell still uses the host's logind session and system services; a test that wants a
	# private system bus can export DBUS_SYSTEM_BUS_ADDRESS itself).
	unset DBUS_SESSION_BUS_ADDRESS DBUS_STARTER_ADDRESS DBUS_STARTER_BUS_TYPE
	GIO_USE_VFS=local GVFS_DISABLE_FUSE=1
	export GIO_USE_VFS GVFS_DISABLE_FUSE
	# The bus daemon reads its service files from the user data dir and the runtime dir BEFORE the system ones, so it
	# gets its own: a service file the user installed can never win over the fake file manager below.
	# /tmp, never $TMPDIR: the bus socket lives here, and a TMPDIR under /run (the desktop's runtime dir) or with a character a
	# D-Bus address or the bus config cannot carry would break every run
	_ns_block=$(mktemp -d /tmp/d2da-nested.XXXXXXXXXX) || {
		echo "nested-shell: cannot create the session dir under /tmp"
		exit 2
	}
	NESTED_SHELL_SESSION_DIR=$_ns_block
	export NESTED_SHELL_SESSION_DIR
	# from here a cancel removes the dir (nested_shell_cancelled copes with no child and no group yet)
	trap 'nested_shell_cancelled 129' HUP
	trap 'nested_shell_cancelled 130' INT
	trap 'nested_shell_cancelled 131' QUIT
	trap 'nested_shell_cancelled 143' TERM
	NESTED_SHELL_CRASH_MARK=$_ns_block/crash-mark # inside the session dir: one rm -rf removes everything
	export NESTED_SHELL_CRASH_MARK
	: >"$NESTED_SHELL_CRASH_MARK"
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
		nested_shell_run_contained "$_ns_bus" "$@"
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

# nested_shell_isolate WORK: private XDG dirs and HOME under WORK, no slow-motion factor, no real display variables. Call before
# nested_shell_start. There is no mode that keeps the user's real config or data: a nested shell's dconf-service would write the
# real database (#103), so a second argument is refused.
nested_shell_isolate() {
	nested_shell_require_private_bus
	if [ $# -ne 1 ]; then
		echo "nested-shell: REFUSED: nested_shell_isolate takes the work dir only; running on the user's real HOME, XDG_CONFIG_HOME" \
			"or XDG_DATA_HOME (dconf and extension settings) is not supported, a nested shell could change them"
		exit 2
	fi
	mkdir -p "$1/config" "$1/cache" "$1/state" "$1/data" "$1/run" "$1/home/Desktop" "$1/home/Documents" "$1/home/Downloads" "$1/home/Pictures"
	chmod 700 "$1/run"
	XDG_CACHE_HOME=$1/cache XDG_STATE_HOME=$1/state XDG_RUNTIME_DIR=$1/run XDG_CONFIG_HOME=$1/config XDG_DATA_HOME=$1/data HOME=$1/home
	export XDG_CACHE_HOME XDG_STATE_HOME XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_DATA_HOME HOME
	# GNOME_SHELL_SESSION_MODE: Ubuntu's `ubuntu` mode force-enables ubuntu-dock, desktop icons and indicators in every shell
	XDG_CURRENT_DESKTOP=GNOME # not the host's `ubuntu:GNOME`: GSettings defaults are chosen per desktop name
	export XDG_CURRENT_DESKTOP
	unset XDG_SESSION_DESKTOP DESKTOP_SESSION
	unset GNOME_SHELL_SLOWDOWN GNOME_SHELL_SESSION_MODE WAYLAND_DISPLAY DISPLAY XAUTHORITY SSH_AUTH_SOCK GSETTINGS_BACKEND DCONF_PROFILE
	GIO_USE_VFS=local GVFS_DISABLE_FUSE=1
	export GIO_USE_VFS GVFS_DISABLE_FUSE
	FIXTURE_ROOT=$(realpath -m -- "$1") # resolved once: require_inside compares resolved paths (symlinked TMPDIR, trailing slash)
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

# nested_shell_fixture_apps_only WORK: make the fixture launchers in $XDG_DATA_HOME/applications the ONLY apps the shell
# knows. XDG_DATA_DIRS becomes two farms under WORK/share, symlinks to every entry of /usr/local/share and /usr/share except
# `applications`, so schemas, icons, themes and mime data stay available while the host's installed apps vanish. Without
# this the apps icon's pile and the Recents stack show whatever the machine has installed (gnome-clocks on a desktop,
# only Files and Settings in the CI container), so a screenshot differs from host to host.
nested_shell_fixture_apps_only() {
	_ns_dirs=
	for _ns_d in /usr/local/share /usr/share; do
		_ns_farm=$1/share$_ns_d
		mkdir -p "$_ns_farm"
		for _ns_e in "$_ns_d"/*; do
			_ns_n=${_ns_e##*/}
			[ -e "$_ns_e" ] || continue
			[ "$_ns_n" = applications ] || ln -sfn "$_ns_e" "$_ns_farm/$_ns_n"
		done
		_ns_dirs=$_ns_dirs${_ns_dirs:+:}$_ns_farm
	done
	XDG_DATA_DIRS=$_ns_dirs
	export XDG_DATA_DIRS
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
	# a sentinel keeps trailing newlines, which command substitution would strip
	_ns_esc=$(printf '%sx' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g")
	printf "'%s'" "${_ns_esc%x}"
}

# nested_shell_publish_environment: tell the bus where the shell will run (UpdateActivationEnvironment, as gnome-session
# does): a service the bus starts later (the Extensions service behind `gnome-extensions`, dconf-service) finds the nested
# display and the shell's own (temporary) config dirs, not the bus's private ones. Must
# happen before the shell starts: dconf-service is activated by the shell's first settings write and keeps the dirs it got.
# Only ever sent to the private bus, by explicit address: the desktop's bus daemon forwards UpdateActivationEnvironment to
# the user's systemd manager, which would keep these (temporary) values for every user service.
nested_shell_publish_environment() {
	nested_shell_require_private_bus
	_ns_env="{"
	for _ns_pair in "WAYLAND_DISPLAY=$NESTED_SHELL_DISPLAY" "XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR" "HOME=$HOME" \
		"XDG_CONFIG_HOME=$XDG_CONFIG_HOME" "XDG_DATA_HOME=$XDG_DATA_HOME" "XDG_CACHE_HOME=$XDG_CACHE_HOME" \
		"XDG_STATE_HOME=$XDG_STATE_HOME"; do
		_ns_env="$_ns_env$(nested_shell_gvariant_string "${_ns_pair%%=*}"): $(nested_shell_gvariant_string "${_ns_pair#*=}"), "
	done
	_ns_env=${_ns_env%, }
	NESTED_SHELL_PUBLISHED="$_ns_env}"
	gdbus call --address "$DBUS_SESSION_BUS_ADDRESS" --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
		--method org.freedesktop.DBus.UpdateActivationEnvironment "$NESTED_SHELL_PUBLISHED" >/dev/null 2>&1 || {
		echo "nested-shell: FAIL: could not publish the shell's environment to the session bus (no session? use nested_shell_session)"
		return 1
	}
}

# nested_shell_start LOG [VAR=VALUE...]: start the shell with core dumps off; VAR=VALUE go to the shell only. Sets SHELL_PID.
# The shell gets its own Wayland socket name; see nested_shell_publish_environment.
nested_shell_start() {
	_ns_log=$1
	shift
	nested_shell_require_private_bus
	# What the shell would run with, not only what it is told: HOME and every XDG dir must be the temporary ones nested_shell_isolate
	# made (a script could export the real ones afterwards, and the shell's dconf-service would then write the real database).
	if [ -z "${FIXTURE_ROOT-}" ]; then
		echo "nested-shell: REFUSED: nested_shell_isolate has not run, so HOME and the XDG dirs are not known to be temporary"
		exit 2
	fi
	nested_shell_require_inside "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_RUNTIME_DIR"
	for _ns_arg in "$@"; do
		case $_ns_arg in
		*=*) ;;
		*)
			echo "nested-shell: REFUSED: $_ns_arg is not a plain VAR=VALUE"
			exit 2
			;;
		esac
		case $_ns_arg in
		GSETTINGS_BACKEND=memory) continue ;; # the one scratch backend: nothing is stored
		esac
		case ${_ns_arg%%=*} in
		DBUS_* | XDG_* | HOME | DCONF_PROFILE | GSETTINGS_BACKEND | "" | [0-9]* | *[!A-Za-z0-9_]*)
			echo "nested-shell: REFUSED: $_ns_arg would move the shell off the private bus or the temporary HOME and XDG dirs (or is not a plain VAR=VALUE); pass only variables the shell may see"
			exit 2
			;;
		esac
	done
	NESTED_SHELL_DISPLAY=d2da-nested-$$
	nested_shell_publish_environment || exit 2 # a refusal like every other here: the caller never reaches wait_ready with an empty log path
	(
		# shellcheck disable=SC3045  # dash and bash both implement ulimit -c
		ulimit -c 0
		# GSETTINGS_BACKEND last: whatever the caller passed, nothing a nested shell sets is stored anywhere (hyperdock#103)
		exec env -u GNOME_SHELL_SLOWDOWN -u DCONF_PROFILE "$@" GSETTINGS_BACKEND=memory \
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
# Returns 1 (after naming a crash, if it was one) when the shell did not come up or the fixture cannot be enabled.
# Readiness means the fixture reports State: ACTIVE.
nested_shell_wait_ready() {
	nested_shell_require_private_bus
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
