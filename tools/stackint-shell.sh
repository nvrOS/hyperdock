#!/bin/sh
# Nested-shell check of the stack dropdown's interaction controller (selection,
# keyboard, hover, click, type-to-select): runs tools/stacks-shell.sh with the
# stackint-* scenarios of stackInteractionScenarios.js, inside a private
# XDG_RUNTIME_DIR so that nothing in the nested session can reach the real
# systemd user manager or session, and compares the real dconf and the real
# systemd user environment before and after.
#
# Usage: tools/stackint-shell.sh
# Env:
#   D2DA_STACKS_SCENARIO  default stackint-select,stackint-keys-nav,stackint-click,stackint-type;
#                         stackint-super needs the dropdown's POPUP grab (PR #99)
#   every variable of tools/stacks-shell.sh (D2DA_STACKS_OUT, _TIMEOUT, _MONITOR, ...)
# Exit codes: those of stacks-shell.sh, 3 when the real dconf or systemd environment changed.

REPO=$(cd "$(dirname "$0")/.." && pwd)
OUT=${D2DA_STACKS_OUT:-$REPO/stackint-out}
mkdir -p "$OUT"
REAL_RUNTIME=$XDG_RUNTIME_DIR
snapshot() {
	dconf dump / >"$OUT/real-dconf.$1" 2>/dev/null
	XDG_RUNTIME_DIR=$REAL_RUNTIME systemctl --user show-environment >"$OUT/real-systemd-env.$1" 2>/dev/null
}
snapshot before

RUNTIME=$(mktemp -d /tmp/stackint-runtime.XXXXXX)
chmod 700 "$RUNTIME"
trap 'rm -rf "$RUNTIME"' EXIT INT TERM
unset DBUS_SESSION_BUS_ADDRESS XDG_SESSION_ID XDG_SESSION_TYPE XDG_SESSION_PATH
export XDG_RUNTIME_DIR=$RUNTIME

D2DA_STACKS_SCENARIO=${D2DA_STACKS_SCENARIO:-stackint-select,stackint-keys-nav,stackint-click,stackint-type} \
	D2DA_STACKS_OUT=$OUT \
	"$REPO/tools/stacks-shell.sh" "$@"
STATUS=$?

snapshot after
if ! cmp -s "$OUT/real-dconf.before" "$OUT/real-dconf.after" || ! cmp -s "$OUT/real-systemd-env.before" "$OUT/real-systemd-env.after"; then
	echo "ISOLATION: FAIL (the real dconf or systemd user environment changed; diff in $OUT/real-*.{before,after}; the real session also changes by itself while other work runs)"
	diff "$OUT/real-dconf.before" "$OUT/real-dconf.after" | cut -c1-100 | head -8
	diff "$OUT/real-systemd-env.before" "$OUT/real-systemd-env.after" | cut -d= -f1 | head -8
	exit 3
fi
echo "ISOLATION: ok (real dconf and systemd user environment unchanged)"
exit $STATUS
