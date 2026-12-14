#!/bin/sh
# Headless smoke test for hyperdock (used by the AUDITOR agent).
#
# Boots a nested, headless gnome-shell on a private D-Bus session with a
# virtual monitor, checks that the extension reaches ACTIVE, toggles it
# TOGGLES times (lifecycle stress), stops the shell (SIGTERM, SIGKILL after
# 10 s), then compares error signatures in the shell log against a baseline
# of known, pre-existing errors.
#
# Usage: tools/smoke-shell.sh [TOGGLES]
#   TOGGLES  disable/enable cycles (default 5)
# Env:
#   D2DA_SMOKE_LOG       shell log path        (default /tmp/d2da-smoke.log)
#   D2DA_SMOKE_BASELINE  known-error signatures (default agents/smoke-baseline.txt)
#   D2DA_SMOKE_UPDATE=1  overwrite the baseline with this run's signatures
#   D2DA_SMOKE_REAL_DCONF  removed: setting it (other than 0) exits 2. A nested shell could write the user's dconf database.
#   D2DA_PROBE           passed to the shell (default 1): probe.js logs
#                        `d2da-probe {json}` after each enable/disable; the
#                        table and first->last deltas are printed. 0 = off.
#                        live* fields count Dock/Dash/Animator instances
#                        created minus destroyed (off-stage leaks).
#   D2DA_SMOKE_SETTLE    seconds to wait after every enable before the next
#                        disable / the final checks (default 2)
#   D2DA_SMOKE_SETTINGS  'key=value key=value' (GVariant text, strings quoted)
#                        applied by probe.js on every enable (needs D2DA_PROBE=1).
#   D2DA_SMOKE_STRICT_LEAKS=1  also fail if any after-disable probe delta != 0
#                        (stage delta excluded due to run-to-run noise outside the extension),
#                        if probe line counts != TOGGLES+1/TOGGLES, or if
#                        shutdown criticals > 0
#   D2DA_PROBE_SCENARIO  'layout', 'width', 'widgets', 'stacks' (comma separated):
#                        scripted checks run inside the
#                        shell by probeScenarios.js (needs
#                        D2DA_PROBE=1); every "ok":false fails the run. The
#                        run waits for them (D2DA_SMOKE_SCENARIO_TIMEOUT, 300 s):
#                        use 0 toggles, they run after the first enable.
#                        layout/width (layoutScenarios.js) drive the real dock:
#                        pointer sweep over the separators, right-clicks with a
#                        virtual pointer, adding/removing a favourite; pair them
#                        with D2DA_SMOKE_SETTINGS='trash-icon=true
#                        downloads-icon=true separator-thickness=3
#                        background-menu=true' (dock-location=0..3 per position)
#   D2DA_PROBE_SHOTS     directory for PNG screenshots the scenarios take
#
# Shutdown criticals: CRITICAL lines the shell logs after the stop marker
# (e.g. Gjs "sweeping phase of GC" from leaked actors). Their count is
# printed as `shutdown criticals: N`. They are kept out of the signature
# comparison (only JS errors from the shutdown part are compared), so today's
# known shutdown criticals don't fail the NEW-signature gate; strict mode
# fails on N > 0.
#
# The nested shell always uses an in-memory GSettings backend,
# so only this extension is loaded, with schema-default settings, and the
# user's dconf is never written.
#
# Exit codes: 0 pass, 1 not ACTIVE / shell died / NEW error signatures,
#             (strict) probe leak deltas / line counts / shutdown criticals,
#             2 shell failed to start.
# Run `make install` first - this tests the *installed* copy.

UUID=hyperdock@alex-mextner.github.com
TOGGLES=${1:-5}
LOG=${D2DA_SMOKE_LOG:-/tmp/d2da-smoke.log}
REPO=$(cd "$(dirname "$0")/.." && pwd)
BASELINE=${D2DA_SMOKE_BASELINE:-$REPO/agents/smoke-baseline.txt}

. "$(dirname "$0")/nested-shell-env.sh"
# The old real-dconf mode ran the nested shell on the user's own dconf database and extension list. No such mode exists any
# more (hyperdock#103): a nested shell's dconf-service wrote real settings. A caller that still sets it hears so.
case ${D2DA_SMOKE_REAL_DCONF-} in
"" | 0) ;;
*)
	echo "smoke-shell: REFUSED: D2DA_SMOKE_REAL_DCONF=$D2DA_SMOKE_REAL_DCONF would run the nested shell on ~/.config/dconf/user and the" \
		"user's extension list; that mode was removed (a nested shell may write both). The smoke run is always isolated."
	exit 2
	;;
esac
# dbus-daemon chatter goes to a side log, not the terminal.
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session "$LOG.bus" "$0" "$TOGGLES"

WORK=$(mktemp -d "$NESTED_SHELL_SESSION_DIR/work.XXXXXX") # inside the session dir: a cancelled run's launcher removes it
nested_shell_isolate "$WORK"
nested_shell_install_fixture "$WORK/data"
nested_shell_copy_installed "$UUID" "$WORK/data"
FLAG="$XDG_RUNTIME_DIR/gnome-shell-disable-extensions"

: >"$LOG"
echo "mode: isolated (memory GSettings, only $UUID)"
PROBE=${D2DA_PROBE:-1}
SETTLE=${D2DA_SMOKE_SETTLE:-2}
SETTINGS=
if [ -n "$D2DA_SMOKE_SETTINGS" ]; then
	if [ "$PROBE" != "1" ]; then
		echo "note: D2DA_SMOKE_SETTINGS ignored without D2DA_PROBE=1"
	else
		SETTINGS=$D2DA_SMOKE_SETTINGS
		echo "smoke settings: $SETTINGS"
	fi
fi
nested_shell_start "$LOG" LC_ALL=C.UTF-8 D2DA_PROBE="$PROBE" D2DA_SMOKE_SETTINGS="$SETTINGS" GSETTINGS_BACKEND=memory \
	MUTTER_DEBUG_DUMMY_MODE_SPECS=1200x800

cleanup() {
	kill "$SHELL_PID" 2>/dev/null
	wait "$SHELL_PID" 2>/dev/null
	rm -f "$FLAG"
	rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

state() {
	gnome-extensions info "$UUID" 2>/dev/null | sed -n 's/^ *State: *//p'
}

wait_toggle() {
	cmd="$1"
	target="$2"
	tnum="$3"

	gnome-extensions "$cmd" "$UUID"
	attempt=0
	while [ $attempt -lt 2 ]; do
		step=0
		while [ $step -lt 20 ]; do
			s=$(state)
			if [ "$target" = "ACTIVE" ]; then
				[ "$s" = "ACTIVE" ] && return 0
			else
				[ -n "$s" ] && [ "$s" != "ACTIVE" ] && return 0
			fi
			sleep 0.25
			step=$((step + 1))
		done
		attempt=$((attempt + 1))
		if [ $attempt -lt 2 ]; then
			gnome-extensions "$cmd" "$UUID"
		fi
	done

	echo "FAIL: $cmd not applied (toggle $tnum)"
	RESULT=1
	return 1
}

# Wait for the shell's extension D-Bus API (up to 30 s).
nested_shell_wait_ready || exit 2

RESULT=0
# Nothing is enabled yet; enable via the shell's D-Bus API (writes only to the shell's in-memory settings).
gnome-extensions enable "$UUID"
# Docks are built ~250 ms after enable and startUp() queues one more lo-timer
# run; the same settle wait follows every enable so probe counts compare.
sleep "$SETTLE"
S=$(state)
echo "initial state: $S"
[ "$S" = "ACTIVE" ] || { echo "FAIL: extension not ACTIVE after startup"; RESULT=1; }

# probeScenarios.js runs after the first enable; wait until each one has
# logged its "done" (D2DA_SMOKE_SCENARIO_TIMEOUT seconds at most)
if [ -n "$D2DA_PROBE_SCENARIO" ] && [ "$PROBE" = "1" ]; then
	WANT=$(echo "$D2DA_PROBE_SCENARIO" | tr ',' '\n' | grep -c .)
	i=0
	while [ "$(grep -c 'd2da-probe-scenario .*"done":true' "$LOG")" -lt "$WANT" ]; do
		if [ $i -ge "${D2DA_SMOKE_SCENARIO_TIMEOUT:-300}" ]; then
			echo "FAIL: probe scenarios did not finish in time"
			RESULT=1
			break
		fi
		sleep 1
		i=$((i + 1))
	done
fi

n=1
while [ $n -le "$TOGGLES" ]; do
	wait_toggle disable NOT_ACTIVE "$n"
	wait_toggle enable ACTIVE "$n"
	sleep "$SETTLE"
	n=$((n + 1))
done
# Let the dock's animation loop go idle before the stop below: a frame still
# running at shell shutdown hits the already-disposed Dash (logged as a
# finding; the stop is meant to measure leaks, not that race).
sleep 2
S=$(state)
echo "state after $TOGGLES toggles: $S"
[ "$S" = "ACTIVE" ] || { echo "FAIL: extension not ACTIVE after toggling"; RESULT=1; }
nested_shell_alive "$SHELL_PID" || { nested_shell_check_crash; echo "FAIL: gnome-shell died"; RESULT=1; }

# Stop the shell before reading the log so shutdown output is included.
MARK='d2da-smoke: stopping shell'
echo "$MARK" >>"$LOG"
kill -TERM "$SHELL_PID" 2>/dev/null
i=0
while nested_shell_alive "$SHELL_PID" && [ $i -lt 20 ]; do
	sleep 0.5
	i=$((i + 1))
done
if nested_shell_alive "$SHELL_PID"; then
	echo "note: gnome-shell ignored SIGTERM for 10 s; killing"
	kill -KILL "$SHELL_PID" 2>/dev/null
fi
wait "$SHELL_PID" 2>/dev/null
runlog() { sed "/^$MARK\$/,\$d" "$LOG"; }
downlog() { sed -n "/^$MARK\$/,\$p" "$LOG"; }
SHUTDOWN_CRIT=$(downlog | grep -c -E 'CRITICAL|sweeping phase of GC')
SWEEP=$(downlog | grep -c 'sweeping phase of GC')
echo "shutdown criticals: $SHUTDOWN_CRIT (sweeping phase of GC: $SWEEP)"
if [ "$D2DA_SMOKE_STRICT_LEAKS" = "1" ] && [ "$SHUTDOWN_CRIT" -gt 0 ]; then
	echo "FAIL: shutdown criticals > 0 (D2DA_SMOKE_STRICT_LEAKS=1)"
	RESULT=1
fi

ENABLED=$(grep -c 'hyperdock enabled' "$LOG")
DISABLED=$(grep -c 'hyperdock disabled' "$LOG")
echo "enable/disable messages: $ENABLED/$DISABLED (expect $((TOGGLES + 1))/$TOGGLES)"

# Prints the probe lines of phase $1 as a table plus the first->last delta of
# every numeric field. Returns 1 if any delta != 0.
probe_table() {
	sed -n 's/.*d2da-probe //p' "$LOG" | grep -F "\"phase\":\"$1\"" | awk '
	{
		line = $0
		gsub(/[{}"]/, "", line)
		n = split(line, kv, ",")
		row = ""
		c = 0
		for (i = 1; i <= n; i++) {
			split(kv[i], p, ":")
			if (p[1] == "phase") continue
			c++
			if (NR == 1) {
				keys[++nk] = p[1]; first[p[1]] = p[2]
				fmt[nk] = "%" (length(p[1]) < 9 ? 9 : length(p[1]) + 1) "s"
			}
			last[p[1]] = p[2]
			row = row sprintf(fmt[c], p[2])
		}
		if (NR == 1) {
			hdr = ""
			for (k = 1; k <= nk; k++) hdr = hdr sprintf(fmt[k], keys[k])
			print "    #  " hdr
		}
		printf "    %-3d%s\n", NR, row
	}
	END {
		if (NR == 0) { print "    (no probe lines)"; exit 0 }
		row = ""
		bad = 0
		for (k = 1; k <= nk; k++) {
			d = last[keys[k]] - first[keys[k]]
			# stage is excluded from strict delta failure due to run-to-run noise outside the extension
			if (keys[k] != "stage" && d != 0) bad = 1
			row = row sprintf(fmt[k], (d > 0 ? "+" : "") d)
		}
		print "  delta" row
		exit bad
	}'
}

if [ "$PROBE" = "1" ]; then
	PE=$(grep -c 'd2da-probe .*"phase":"after-enable"' "$LOG")
	PD=$(grep -c 'd2da-probe .*"phase":"after-disable"' "$LOG")
	echo "probe lines after-enable/after-disable: $PE/$PD (expect $((TOGGLES + 1))/$TOGGLES)"
	if [ "$D2DA_SMOKE_STRICT_LEAKS" = "1" ] && { [ "$PE" -ne $((TOGGLES + 1)) ] || [ "$PD" -ne "$TOGGLES" ]; }; then
		echo "FAIL: probe line counts != expected (D2DA_SMOKE_STRICT_LEAKS=1)"
		RESULT=1
	fi
	echo "probe after-enable:"
	probe_table after-enable
	echo "probe after-disable (leak deltas first->last):"
	if ! probe_table after-disable; then
		if [ "$D2DA_SMOKE_STRICT_LEAKS" = "1" ]; then
			echo "FAIL: probe after-disable deltas != 0 (D2DA_SMOKE_STRICT_LEAKS=1)"
			RESULT=1
		else
			echo "note: probe deltas != 0 (leaks expected until Phase 2; not failing)"
		fi
	fi
fi

# probeScenarios.js checks (D2DA_PROBE_SCENARIO): print them, fail on any miss
SCENARIO_LINES=$(sed -n 's/.*d2da-probe-scenario //p' "$LOG")
if [ -n "$SCENARIO_LINES" ]; then
	echo "probe scenarios:"
	echo "$SCENARIO_LINES" | sed 's/^/    /'
	if echo "$SCENARIO_LINES" | grep -q '"ok":false'; then
		echo "FAIL: a probe scenario check failed"
		RESULT=1
	fi
fi

# Error signatures: only classes an extension can cause (JS + GObject/Clutter/
# St/Gjs criticals). Headless/session noise (cogl viewport, systemd scopes,
# portals) is ignored. Pids, timestamps and numbers are stripped.
# Shutdown part: JS errors only (criticals and their stack traces are counted
# above instead).
# sort -u and comm below must agree with the baseline's order on every machine
LC_ALL=C
export LC_ALL
SIG="$LOG.sig"
{
	# Every 15 s with trash-icon=true the dock logs one error plus its stack for a Shell that has no trash:/// backend, which
	# is what every nested shell is (nested-shell-env.sh: GIO_USE_VFS=local); the block is no regression, so it is dropped. The
	# shell runs with LC_ALL=C.UTF-8 (LC_ALL beats LC_MESSAGES), so the text is English whatever the desktop's language is.
	runlog | awk '/d2da: services checkTrash Gio\.IOErrorEnum: Operation not supported/ { skip = 1; next } skip && /@file:\/\// { next } { skip = 0; print }' |
		grep -E 'JS ERROR|JS WARNING|had error|unable to layout|(GLib-GObject|Gjs|Clutter|St|GLib)-(CRITICAL|WARNING)|TypeError|ReferenceError|extensions/'
	downlog | grep -E 'JS ERROR|JS WARNING|TypeError|ReferenceError' | grep -v 'CRITICAL'
} |
	grep -v -E 'cogl_|GnomeDesktop|portal|transient scope' |
	sed -E 's/\((gnome-shell|process):[0-9]+\)//; s/[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]+//; s#0x[0-9a-f]+#PTR#g; s#file://[^ ]*/extensions/[^/ ]*/#EXT/#g; s/[0-9]+/N/g; s/^[: ]+//' |
	sort -u >"$SIG"

if [ "$D2DA_SMOKE_UPDATE" = "1" ]; then
	cp "$SIG" "$BASELINE"
	echo "baseline updated: $BASELINE ($(wc -l <"$SIG") signatures)"
elif [ -f "$BASELINE" ]; then
	NEW=$(comm -23 "$SIG" "$BASELINE")
	GONE=$(comm -13 "$SIG" "$BASELINE")
	if [ -n "$NEW" ]; then
		echo "NEW error signatures (regression):"
		echo "$NEW" | sed 's/^/  + /'
		RESULT=1
	fi
	[ -n "$GONE" ] && { echo "baseline signatures no longer seen (fixed? update baseline):"; echo "$GONE" | sed 's/^/  - /'; }
	[ -z "$NEW" ] && echo "no new error signatures ($(wc -l <"$SIG") known)"
else
	echo "no baseline at $BASELINE; signatures this run:"
	sed 's/^/  ? /' "$SIG"
fi

[ $RESULT -eq 0 ] && echo "SMOKE: PASS" || echo "SMOKE: FAIL (log: $LOG)"
exit $RESULT
