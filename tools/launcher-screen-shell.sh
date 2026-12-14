#!/bin/sh
# Headless nested-shell check of the launcher screen (launcherScreen.js): opened by
# a click on the dock's apps icon and by a Super tap, grouped in columns, searched,
# driven by the keyboard, right-clicked, dragged onto the dock, in a dark and a
# light colour scheme, with its settings (launcherScreenScenarios.js, scenario
# `launcher`). Saves screenshots and the measured open latency.
#
# Usage: tools/launcher-screen-shell.sh
# Env:
#   D2DA_LAUNCHER_OUT       where the log and PNGs go (default ./launcher-screen-out)
#   D2DA_LAUNCHER_GEOMETRY  virtual monitor, WxH (default 1600x1000)
#   D2DA_LAUNCHER_USAGE     comma list of .desktop ids that get usage scores, first = most
#                           used (default: the most used apps of ~/.local/share/gnome-shell/
#                           application_state, read only)
# The apps are this machine's: the system and snap launchers the nested shell finds
# through XDG_DATA_DIRS, plus a read-only copy of ~/.local/share/applications. Isolation
# is tools/nested-shell-env.sh: private D-Bus session with a fake file manager, temporary
# HOME and XDG dirs, no display variables, in-memory GSettings, no core dumps, a virtual
# keyboard and pointer on the seat; the user's dconf and ~/.local/share are never written.
#
# Exit codes: 0 all checks ok, 1 a check failed or the scenario did not finish, 2 the
# shell failed to start.

REPO=$(cd "$(dirname "$0")/.." && pwd)
OUT=${D2DA_LAUNCHER_OUT:-$REPO/launcher-screen-out}

. "$(dirname "$0")/nested-shell-env.sh"
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session "$OUT/bus.log" "$0" "$@"

UUID=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['uuid'])" "$REPO/metadata.json")
REAL_DATA=$NESTED_SHELL_REAL_DATA_HOME
WORK=$(mktemp -d)
DATA=$WORK/data
LOG=$OUT/shell.log
NESTED_SHELL_GEOMETRY=${D2DA_LAUNCHER_GEOMETRY:-1600x1000}
nested_shell_isolate "$WORK"
nested_shell_install_fixture "$DATA"
mkdir -p "$DATA/gnome-shell/extensions" "$DATA/applications" "$DATA/icons-fixture" "$OUT/shots"
: >"$LOG"
rm -f "$OUT"/shots/*.png

cleanup() {
	[ -n "$SHELL_PID" ] && kill "$SHELL_PID" 2>/dev/null
	[ -n "$SHELL_PID" ] && wait "$SHELL_PID" 2>/dev/null
	rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

make -s -C "$REPO" install EXT_DIR="$DATA/gnome-shell/extensions/$UUID" >/dev/null || {
	echo "FAIL: make install into the scratch data dir failed"
	exit 2
}
cp "$REPO"/tests/visual/apps/icons/*.svg "$DATA/icons-fixture/"
# the user's own launchers, copied read-only (their icons are looked up through a link)
if [ -d "$REAL_DATA/applications" ]; then
	cp "$REAL_DATA"/applications/*.desktop "$DATA/applications/" 2>/dev/null
fi
[ -d "$REAL_DATA/icons" ] && ln -s "$REAL_DATA/icons" "$DATA/icons"

# the app a launch is proven with: it appends to a file when started
LAUNCHED=$WORK/launched.txt
cat >"$DATA/applications/d2da-launcher-probe.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Launcher Probe
Exec=sh -c 'echo launched >>"$LAUNCHED"'
Icon=$DATA/icons-fixture/calc.svg
Categories=Utility;
Terminal=false
DESKTOP

# usage scores: the given ids, first = most used, scored so the Shell ranks them in that order
python3 - "$DATA/gnome-shell/application_state" "${D2DA_LAUNCHER_USAGE:-}" <<'PY'
import os, re, sys, time
target, given = sys.argv[1], [i for i in sys.argv[2].split(',') if i]
if not given:
    state = os.path.join(os.environ['NESTED_SHELL_REAL_DATA_HOME'], 'gnome-shell', 'application_state')
    try:
        apps = re.findall(r'<application id="([^"]+)" score="([^"]+)"', open(state).read())
        given = [i for i, _ in sorted(apps, key=lambda a: -float(a[1]))][:14]
    except OSError:
        given = []
if not given:
    # a machine with no usage history still gets a ranking to check Most Used against
    given = ['org.gnome.Nautilus.desktop', 'org.gnome.Settings.desktop', 'd2da-launcher-probe.desktop']
now = int(time.time())
rows = ''.join(
    '    <application id="%s" score="%d" last-seen="%d"/>\n' % (app, 1000 * (len(given) - n), now)
    for n, app in enumerate(given)
)
open(target, 'w').write('<?xml version="1.0"?>\n<application-state>\n  <context id="">\n%s  </context>\n</application-state>\n' % rows)
PY

nested_shell_start "$LOG" \
	D2DA_LAUNCHER_LOG="$LAUNCHED" \
	D2DA_PROBE=1 D2DA_PROBE_SCENARIO=launcher D2DA_PROBE_SHOTS="$OUT/shots" \
	GSETTINGS_BACKEND=memory
nested_shell_wait_ready || exit 2
gnome-extensions enable "$UUID"

i=0
while ! grep -q 'd2da-probe-scenario .*"done":true' "$LOG"; do
	i=$((i + 1))
	if [ $i -gt 400 ] || ! nested_shell_alive "$SHELL_PID"; then
		nested_shell_check_crash
		echo "FAIL: scenario did not finish (see $LOG)"
		exit 1
	fi
	sleep 1
done

# the extension turns off and on again with nothing left behind or thrown (only what the
# cycle itself logs counts: the shell's own start-up noise is not ours)
before=$(wc -l <"$LOG")
gnome-extensions disable "$UUID"
sleep 3
gnome-extensions enable "$UUID"
sleep 8
ours='launcher[A-Za-z]*\.js|appLibrary[A-Za-z]*\.js|d2da: launcher'
if tail -n +"$((before + 1))" "$LOG" | grep -E "$ours" | grep -q .; then
	echo "FAIL: errors from the launcher screen while the extension was turned off and on (see $LOG):"
	tail -n +"$((before + 1))" "$LOG" | grep -E "$ours" | head -10
	exit 1
fi

grep 'd2da-probe-scenario' "$LOG" | sed 's/^.*d2da-probe-scenario //' >"$OUT/results.jsonl"
cat "$OUT/results.jsonl"
if grep -q '"ok":false' "$OUT/results.jsonl"; then
	echo "LAUNCHER: FAIL (log: $LOG)"
	exit 1
fi
echo "LAUNCHER: PASS (shots: $OUT/shots)"
