#!/bin/sh
# Visual regression of the dock: boots a headless nested gnome-shell with the extension
# and a test helper extension (tests/visual/helper) that pins five fixture favorites and
# saves a screenshot, then compares the dock region with tests/visual/golden/dock-default.png
# (tools/visual_compare.py). A changed dock render fails the run and leaves a diff image.
#
# Usage: tools/visual-shell.sh [--update | --shot]
#   --update  store this run's dock region as the new golden instead of comparing
#   --shot    only save the whole stage as frame.png (scenarios below), compare nothing
# Env:
#   D2DA_VISUAL_OUT       where frame.png, the diff and the shell log go (default ./visual-out)
#   D2DA_VISUAL_CROP      X,Y,W,H of the compared region (default below)
#   D2DA_VISUAL_MONITOR   WxH of the virtual monitor (default 1200x800)
#   D2DA_VISUAL_SCALE     logical scale of that monitor, e.g. 1.5 (needs a size the scale divides: 1200x900)
#   D2DA_VISUAL_COLOR_SCHEME  prefer-light | prefer-dark: the shell's color-scheme (light or dark platter)
#   D2DA_VISUAL_BOUNCE    1: bounce the first icon, the shot is taken mid-bounce
#   D2DA_VISUAL_FAVORITES comma list of pinned .desktop ids (default: the five fixture apps)
#   D2DA_VISUAL_RUNNING   comma list of fixture app ids (d2da-visual-terminal, ...) given a window,
#                         so the dock draws their running indicators; closes the overview first
#   D2DA_SMOKE_SETTINGS   'key=value ...' applied by probe.js, as for tools/smoke-shell.sh
#                         (default app-grid-pile=false; the way to provoke a regression
#                         on purpose)
#
# The golden was rendered by llvmpipe in the ubuntu:26.04 smoke container
# (tools/smoke-docker.sh), the same place CI runs this. Regenerate it there:
#   tools/smoke-docker.sh visual --update
# Isolation as in smoke-shell.sh: private D-Bus session, in-memory GSettings, a scratch
# XDG_DATA_HOME, so neither the user's dconf nor ~/.local/share is touched.
#
# Exit codes: 0 match/updated, 1 regression or no screenshot, 2 shell failed to start.

REPO=$(cd "$(dirname "$0")/.." && pwd)
OUT=${D2DA_VISUAL_OUT:-$REPO/visual-out}
CROP=${D2DA_VISUAL_CROP:-380,720,440,80}
GOLDEN=$REPO/tests/visual/golden/dock-default.png
HELPER_UUID=d2da-visual-helper@test.local
FAVORITES=${D2DA_VISUAL_FAVORITES:-d2da-visual-terminal.desktop,d2da-visual-files.desktop,d2da-visual-calc.desktop,d2da-visual-editor.desktop,d2da-visual-settings.desktop}

export NESTED_SHELL_GEOMETRY=${D2DA_VISUAL_MONITOR:-1200x800}
. "$(dirname "$0")/nested-shell-env.sh"
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session "$OUT/bus.log" "$0" "$@"

UUID=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['uuid'])" "$REPO/metadata.json")
WORK=$(mktemp -d "$NESTED_SHELL_SESSION_DIR/work.XXXXXX") # inside the session dir: a cancelled run's launcher removes it
DATA=$WORK/data
SHOTS=$WORK/shots
LOG=$OUT/shell.log
nested_shell_isolate "$WORK"
nested_shell_install_fixture "$DATA"
nested_shell_fixture_apps_only "$WORK"  # the pile and Recents would otherwise show this machine's apps
mkdir -p "$OUT" "$DATA/gnome-shell/extensions" "$DATA/applications" "$DATA/icons-fixture" "$SHOTS"
: >"$LOG"

WINDOW_PIDS=
cleanup() {
	[ -n "$WINDOW_PIDS" ] && kill $WINDOW_PIDS 2>/dev/null
	[ -n "$SHELL_PID" ] && kill "$SHELL_PID" 2>/dev/null
	[ -n "$SHELL_PID" ] && wait "$SHELL_PID" 2>/dev/null
	rm -rf "$WORK"
}
SHELL_PID=
trap cleanup EXIT INT TERM

make -s -C "$REPO" install EXT_DIR="$DATA/gnome-shell/extensions/$UUID" >/dev/null || {
	echo "FAIL: make install into the scratch data dir failed"
	exit 2
}
cp -R "$REPO/tests/visual/helper" "$DATA/gnome-shell/extensions/$HELPER_UUID"
cp "$REPO"/tests/visual/apps/icons/*.svg "$REPO"/tests/visual/sizes/*.svg "$DATA/icons-fixture/"
for desktop in "$REPO"/tests/visual/apps/*.desktop "$REPO"/tests/visual/sizes/*.desktop; do
	sed "s#@ICONDIR@#$DATA/icons-fixture#" "$desktop" >"$DATA/applications/$(basename "$desktop")"
done

# The apps icon's pile is drawn by a separate process that can still be at work when
# the frame is taken (a half drawn pile failed one CI run of an unchanged commit): the
# golden is of a plain apps icon, the pile has its own scenario (app-grid-pile-shell.sh).
nested_shell_start "$LOG" D2DA_PROBE=1 GSETTINGS_BACKEND=memory \
	D2DA_SMOKE_SETTINGS="${D2DA_SMOKE_SETTINGS:-app-grid-pile=false}" \
	D2DA_SHOT_DIR="$SHOTS" D2DA_SHOT_FAVORITES="$FAVORITES" D2DA_SHOT_DELAY_MS="${D2DA_SHOT_DELAY_MS:-9000}" \
	D2DA_SHOT_SCALE="${D2DA_VISUAL_SCALE:-}" D2DA_SHOT_BOUNCE="${D2DA_VISUAL_BOUNCE:-}" D2DA_SHOT_NO_OVERVIEW="${D2DA_VISUAL_RUNNING:+1}" \
	D2DA_SHOT_COLOR_SCHEME="${D2DA_VISUAL_COLOR_SCHEME:-}"
nested_shell_wait_ready || exit 2

# the dock first, then the helper whose timer takes the picture
gnome-extensions enable "$UUID"
sleep 1
gnome-extensions enable "$HELPER_UUID"

# windows for the fixture apps: clients of this shell's own Wayland socket
if [ -n "$D2DA_VISUAL_RUNNING" ]; then
	# a monitor reconfiguration (the scale) takes the first clients with it: start them after it
	# (the shell's log is block buffered, so there is nothing to wait for in it: sleep)
	[ -n "$D2DA_VISUAL_SCALE" ] && sleep 4
	DISPLAY_NAME=$(sed -n "s/.*Using Wayland display name '\\([^']*\\)'.*/\\1/p" "$LOG" | head -1)
	for app in $(echo "$D2DA_VISUAL_RUNNING" | tr ',' ' '); do
		WAYLAND_DISPLAY=$DISPLAY_NAME GDK_BACKEND=wayland gjs -m "$REPO/tests/visual/window.js" "$app" >>"$LOG" 2>&1 &
		WINDOW_PIDS="$WINDOW_PIDS $!"
	done
fi

i=0
until grep -q 'd2da-shot: saved' "$LOG"; do
	i=$((i + 1))
	if [ $i -gt 120 ] || ! kill -0 "$SHELL_PID" 2>/dev/null; then
		nested_shell_check_crash
		echo "FAIL: no screenshot (see $LOG)"
		grep -E 'd2da-shot|JS ERROR' "$LOG" | head -5
		exit 1
	fi
	sleep 0.5
done
kill "$SHELL_PID" 2>/dev/null
wait "$SHELL_PID" 2>/dev/null
SHELL_PID=

cp "$SHOTS/frame.png" "$OUT/frame.png"
if [ "$1" = "--shot" ]; then
	echo "VISUAL: shot saved ($OUT/frame.png)"
	exit 0
elif [ "$1" = "--update" ]; then
	python3 "$REPO/tools/visual_compare.py" "$OUT/frame.png" "$GOLDEN" --crop "$CROP" --update
else
	python3 "$REPO/tools/visual_compare.py" "$OUT/frame.png" "$GOLDEN" --crop "$CROP" --diff-out "$OUT/diff.png"
fi
status=$?
[ $status -eq 0 ] && echo "VISUAL: PASS" || echo "VISUAL: FAIL (frame: $OUT/frame.png, diff: $OUT/diff.png)"
exit $status
