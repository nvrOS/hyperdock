"""tools/nested-shell-env.sh: core dumps off, private XDG dirs, crash banner plus one retry, no direct launches.

The shell is replaced by a fake `gnome-shell` on PATH, so nothing here needs GNOME and nothing can reach apport.
"""

import os
import re
import shutil
import signal
import socket
import stat
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
HELPER = REPO / "tools" / "nested-shell-env.sh"
LAUNCH = re.compile(r"\bgnome-shell\b[^\n;|&]*--(headless|virtual-monitor)")


def launches_headless_shell(text):
    """True when a non-comment command starts gnome-shell with --headless/--virtual-monitor, however it is split."""
    joined = re.sub(r"\\\n\s*", " ", text)
    return any(LAUNCH.search(line) for line in joined.splitlines() if not line.lstrip().startswith("#"))

HAS_SYSTEM_GI = (
    Path("/usr/bin/python3").exists()
    and subprocess.run(["/usr/bin/python3", "-c", "import gi"], capture_output=True).returncode == 0
)

# Records what the shell would have seen, then lives until it is stopped.
FAKE_SHELL = """#!/bin/sh
{
	grep 'Max core file size' /proc/self/limits
	echo "XDG_CONFIG_HOME=$XDG_CONFIG_HOME"
	echo "XDG_CACHE_HOME=$XDG_CACHE_HOME"
	echo "XDG_DATA_HOME=$XDG_DATA_HOME"
	echo "XDG_STATE_HOME=$XDG_STATE_HOME"
	echo "XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR"
	echo "SLOWDOWN=${GNOME_SHELL_SLOWDOWN-unset}"
	echo "EXTRA=$FIXTURE_EXTRA"
} >"$FAKE_DUMP"
exec sleep 30
"""
CRASHING_SHELL = """#!/bin/sh
echo run >>"$FAKE_ATTEMPTS"
kill -SEGV $$
"""
FAKE_EXTENSIONS = """#!/bin/sh
[ "$1" = list ] && [ -n "$FAKE_API_UP" ] && exit 0
[ "$1" = enable ] && echo "$2" >>"$FAKE_ENABLED" && exit 0
[ "$1" = info ] && [ -n "$FAKE_API_UP" ] && {
	n=$(cat "$FAKE_ENABLED.polls" 2>/dev/null || echo 0)
	echo $((n + 1)) >"$FAKE_ENABLED.polls"
	label="State"
	[ "$LC_ALL" = C ] || label="Состояние"  # Russian desktop: only the C locale is parseable
	[ "$n" -ge "${FAKE_ACTIVE_AFTER:-0}" ] && echo "  $label: ${FAKE_STATE:-ACTIVE}" || echo "  $label: ACTIVATING"
	exit 0
}
exit 1
"""
FAKE_DBUS = """#!/bin/sh
while [ "$1" != -- ]; do shift; done; shift  # options, then --
BUS=$NESTED_SHELL_SESSION_DIR/fake-bus  # a path socket inside the session dir, as the real bus config gives
python3 -c 'import socket, sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])' "$BUS"
DBUS_SESSION_BUS_ADDRESS="unix:path=$BUS,guid=00000000000000000000000000000000"
export DBUS_SESSION_BUS_ADDRESS
exec "$@"
"""


def has_in_cmdline(pid, text):
    try:
        return text.encode() in Path(f"/proc/{pid}/cmdline").read_bytes()
    except OSError:  # it exited while we looked
        return False


def write_executable(path: Path, text: str) -> None:
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


class NestedShellEnvTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="d2da-nested-env-", dir="/tmp"))  # not TMPDIR: a bus under /run is refused
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        write_executable(self.bin / "gnome-extensions", FAKE_EXTENSIONS)
        write_executable(self.bin / "dbus-run-session", FAKE_DBUS)
        write_executable(self.bin / "gdbus", "#!/bin/sh\nexit 0\n")
        # The private bus nested_shell_session would have started: a bare socket, nothing answers on it. The tests that call
        # nested_shell_start directly run as the inner stage on it; nothing here may ever see the desktop's bus.
        (self.tmp / "session").mkdir()
        self.bus_socket = self.tmp / "session" / "private-bus"
        bus = socket.socket(socket.AF_UNIX)
        bus.bind(str(self.bus_socket))
        self.addCleanup(bus.close)
        self.session_env = {
            "NESTED_SHELL_INNER": "1",
            "NESTED_SHELL_SESSION_DIR": str(self.tmp / "session"),
            "DBUS_SESSION_BUS_ADDRESS": f"unix:path={self.bus_socket},guid=00000000000000000000000000000000",
            "NESTED_SHELL_REAL_BUS_ADDRESS": f"unix:path={self.tmp}/desktop-bus",
        }
        self.env = {
            **{k: v for k, v in os.environ.items() if not k.startswith(("DBUS_", "NESTED_SHELL_"))},
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "FAKE_DUMP": str(self.tmp / "dump.txt"),
            "FAKE_ATTEMPTS": str(self.tmp / "attempts.txt"),
            "FAKE_ENABLED": str(self.tmp / "enabled.txt"),
            "FAKE_API_UP": "1",
            "FAKE_BUS_SOCKET": str(self.bus_socket),
            "GNOME_SHELL_SLOWDOWN": "5",  # the parent had it set: the helper must drop it
            "XDG_CONFIG_HOME": "/real/config",
        }

    def sh(self, script: str, **extra) -> subprocess.CompletedProcess:
        return subprocess.run(
            ["sh", "-c", f". {HELPER}\n{script}"],
            env={**self.env, **self.session_env, **extra},
            capture_output=True,
            text=True,
            timeout=60,
        )

    def test_the_shell_gets_no_core_dumps_private_xdg_dirs_and_no_slowdown(self):
        write_executable(self.bin / "gnome-shell", FAKE_SHELL)
        work = self.tmp / "work"
        result = self.sh(
            f"""nested_shell_isolate {work}
nested_shell_install_fixture {work}/data
nested_shell_start {self.tmp}/shell.log "FIXTURE_EXTRA=passed through"
nested_shell_wait_ready || exit 2
sleep 1
[ -n "$SHELL_PID" ] && ps -p "$SHELL_PID" >/dev/null && kill "$SHELL_PID"
"""
        )

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        seen = (self.tmp / "dump.txt").read_text()
        self.assertRegex(seen, r"Max core file size\s+0\s+0")
        for name, sub in [
            ("CONFIG_HOME", "config"),
            ("CACHE_HOME", "cache"),
            ("DATA_HOME", "data"),
            ("STATE_HOME", "state"),
            ("RUNTIME_DIR", "run"),
        ]:
            self.assertIn(f"XDG_{name}={work}/{sub}\n", seen)
        self.assertNotIn("/real/config", seen)  # mutter loads $XDG_CONFIG_HOME/monitors.xml: never the real one
        self.assertIn("SLOWDOWN=unset", seen)
        self.assertIn("EXTRA=passed through", seen)  # a value with a space stays one argument
        self.assertEqual((work / "run").stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.tmp / "enabled.txt").read_text().strip(), "seat-devices@hyperdock.test")

    def test_home_and_display_variables_never_reach_the_shell(self):
        dump_more = FAKE_SHELL.replace(
            'echo "EXTRA',
            'echo "HOME=$HOME"\necho "DISPLAYS=${WAYLAND_DISPLAY-u}${DISPLAY-u}${XAUTHORITY-u}${SSH_AUTH_SOCK-u}"\necho "EXTRA',
        )
        write_executable(self.bin / "gnome-shell", dump_more)
        work = self.tmp / "work"
        result = self.sh(
            f"""nested_shell_isolate {work}
nested_shell_start {self.tmp}/shell.log
sleep 1
[ -n "$SHELL_PID" ] && ps -p "$SHELL_PID" >/dev/null && kill "$SHELL_PID"
""",
            WAYLAND_DISPLAY="wayland-0",
            DISPLAY=":0",
            XAUTHORITY="/real/xauth",
            SSH_AUTH_SOCK="/real/agent",
        )

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        seen = (self.tmp / "dump.txt").read_text()
        self.assertIn(f"HOME={work}/home\n", seen)
        self.assertIn("DISPLAYS=uuuu\n", seen)

    def test_fixture_root_guard_refuses_paths_outside_the_temp_tree(self):
        work = self.tmp / "work"
        work.mkdir()
        link = work / "link"
        link.symlink_to("/etc")
        setup = f"nested_shell_isolate {work}\n"
        inside = self.sh(setup + f'nested_shell_require_inside {work}/Downloads/a.txt "{work}/x/../y"\necho fine')
        outside = self.sh(setup + f"nested_shell_require_inside {work}/ok /home/someone/file.txt\necho not-reached")
        escaping = self.sh(setup + f"nested_shell_require_inside {work}/../elsewhere\necho not-reached")
        through_link = self.sh(setup + f"nested_shell_require_inside {link}/passwd\necho not-reached")

        self.assertEqual((inside.returncode, inside.stdout.strip()), (0, "fine"), inside.stderr)
        for refused in (outside, escaping, through_link):
            self.assertEqual(refused.returncode, 2)
            self.assertIn("REFUSED", refused.stdout)
            self.assertNotIn("not-reached", refused.stdout)

    @unittest.skipUnless(
        all(shutil.which(tool) for tool in ("dbus-run-session", "gdbus")) and HAS_SYSTEM_GI,
        "needs a real dbus-run-session, gdbus and /usr/bin/python3 with PyGObject",
    )
    def test_the_session_bus_has_a_recording_fake_nautilus_and_no_real_file_manager(self):
        script = self.tmp / "bus.sh"
        write_executable(
            script,
            f"""#!/bin/sh
. {HELPER}
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session {self.tmp}/bus.log "$0" "$@"
nested_shell_isolate {self.tmp}/work
echo "display=${{WAYLAND_DISPLAY-unset}}${{DISPLAY-unset}}"
gdbus call --session --dest org.gnome.Nautilus --object-path /org/gnome/Nautilus/FileOperations2 \\
	--method org.gnome.Nautilus.FileOperations2.MoveURIs "['file:///fixture/a']" file:///fixture/dir "{{}}" >/dev/null
gdbus call --session --dest org.gnome.Nautilus --object-path /org/gnome/Nautilus/FileOperations2 \\
	--method org.gnome.Nautilus.FileOperations2.TrashURIs "['file:///fixture/b']" "{{}}" >/dev/null
gdbus call --session --dest org.freedesktop.FileManager1 --object-path /org/freedesktop/FileManager1 \\
	--method org.freedesktop.FileManager1.ShowFolders "['file:///tmp']" "" >/dev/null 2>&1 && echo filemanager-started
echo "--- calls"
cat "$NESTED_SHELL_NAUTILUS_LOG"
""",
        )
        # a user-installed Nautilus service in the real data dir must not win over the fake
        real_home = self.tmp / "real-home"
        services = real_home / ".local/share/dbus-1/services"
        services.mkdir(parents=True)
        marker = self.tmp / "real-nautilus-started"
        (services / "org.gnome.Nautilus.service").write_text(
            f"[D-BUS Service]\nName=org.gnome.Nautilus\nExec=/bin/sh -c 'echo started >{marker}; sleep 5'\n"
        )
        real_env = {
            **{k: v for k, v in os.environ.items() if not k.startswith(("DBUS_", "NESTED_SHELL_"))},
            "HOME": str(real_home),
            "XDG_DATA_HOME": str(real_home / ".local/share"),
            "WAYLAND_DISPLAY": "wayland-0",
            "DISPLAY": ":0",
        }
        result = subprocess.run([str(script)], env=real_env, capture_output=True, text=True, timeout=120)
        self.assertFalse(marker.exists(), "the user's own Nautilus service file was used")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("display=unsetunset", result.stdout)
        self.assertNotIn("filemanager-started", result.stdout)
        calls = result.stdout.split("--- calls\n")[1].splitlines()
        self.assertEqual(
            calls, ['MoveURIs [["file:///fixture/a"], "file:///fixture/dir", {}]', 'TrashURIs [["file:///fixture/b"], {}]']
        )

    def readiness(self, **extra):
        write_executable(self.bin / "gnome-shell", FAKE_SHELL)
        return self.sh(
            f"""nested_shell_isolate {self.tmp}/work
nested_shell_start {self.tmp}/shell.log
nested_shell_wait_ready
echo "rc=$?"
[ -n "$SHELL_PID" ] && ps -p "$SHELL_PID" >/dev/null && kill "$SHELL_PID"
""",
            **extra,
        )

    def test_readiness_waits_until_the_seat_fixture_is_active_whatever_the_desktop_language(self):
        delayed = self.readiness(FAKE_ACTIVE_AFTER="3", LANG="ru_RU.UTF-8", LC_ALL="ru_RU.UTF-8")

        self.assertIn("rc=0", delayed.stdout)
        self.assertGreaterEqual(int((self.tmp / "enabled.txt.polls").read_text()), 4)

    def test_readiness_fails_when_the_seat_fixture_errors_or_is_missing(self):
        errored = self.readiness(FAKE_STATE="ERROR")
        write_executable(self.bin / "gnome-extensions", "#!/bin/sh\n[ \"$1\" = list ] && exit 0\nexit 1\n")
        missing = self.readiness()

        for failed in (errored, missing):
            self.assertIn("rc=1", failed.stdout)
            self.assertIn("did not become ACTIVE", failed.stdout)

    def test_activation_environment_is_published_before_the_shell_starts_and_escapes_odd_paths(self):
        order = self.tmp / "order.txt"
        write_executable(self.bin / "gdbus", f'#!/bin/sh\necho "gdbus $*" >>"{order}"\n')
        write_executable(
            self.bin / "gnome-shell", f'#!/bin/sh\necho "gnome-shell" >>"{order}"\nexec sleep 30\n'
        )
        odd = self.tmp / "team's config\\back"
        script = f"""nested_shell_isolate "{odd}"
nested_shell_start {self.tmp}/shell.log
sleep 1
[ -n "$SHELL_PID" ] && ps -p "$SHELL_PID" >/dev/null && kill "$SHELL_PID"
printf '%s' "$NESTED_SHELL_PUBLISHED" >{self.tmp}/published.txt
"""
        result = self.sh(script)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        lines = order.read_text().splitlines()
        self.assertTrue(lines[0].startswith("gdbus call"), lines)  # published first
        self.assertIn("gnome-shell", lines)
        published = (self.tmp / "published.txt").read_text()
        self.assertIn(r"'XDG_CONFIG_HOME': '" + f"{self.tmp}/team\\'s config\\\\back/config'", published)
        self.assertIn("'WAYLAND_DISPLAY': 'd2da-nested-", published)

    def test_isolate_takes_the_work_dir_only_so_no_mode_can_keep_the_real_config(self):
        for extra in ("real-user-config", "anything"):
            with self.subTest(extra=extra):
                result = self.sh(f"nested_shell_isolate {self.tmp}/work {extra}\necho survived")

                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("REFUSED", result.stdout)
                self.assertNotIn("survived", result.stdout)
                self.assertFalse((self.tmp / "work").exists(), "refused, but it created the work dir")

    def test_smoke_shell_refuses_the_removed_real_dconf_mode_and_the_live_database_is_untouched(self):
        """#103: D2DA_SMOKE_REAL_DCONF=1 used to run the nested shell on ~/.config/dconf/user. It now exits 2 before anything starts."""
        home = self.tmp / "real-home"
        database = home / ".config/dconf/user"
        database.parent.mkdir(parents=True)
        database.write_bytes(b"live dconf database " * 100)
        os.utime(database, (1_600_000_000, 1_600_000_000))
        before = (database.read_bytes(), database.stat().st_mtime_ns)
        write_executable(self.bin / "gnome-shell", f'#!/bin/sh\necho started >"{self.tmp}/shell-started"\n')
        for value in ("1", "yes", "true"):
            with self.subTest(value=value):
                result = subprocess.run(
                    ["sh", str(REPO / "tools/smoke-shell.sh")],
                    env={**self.env, "HOME": str(home), "XDG_CONFIG_HOME": str(home / ".config"), "D2DA_SMOKE_REAL_DCONF": value},
                    capture_output=True,
                    text=True,
                    timeout=60,
                )

                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("REFUSED", result.stdout)
                self.assertIn("~/.config/dconf/user", result.stdout)
                self.assertFalse((self.tmp / "shell-started").exists(), "a shell was started")
                self.assertEqual((database.read_bytes(), database.stat().st_mtime_ns), before)

    @staticmethod
    def survivors_with_tag(tag: bytes):
        """Pids whose environment carries `tag` (a process of one nested session, whatever its name)."""
        found = []
        for pid in os.listdir("/proc"):
            try:
                if pid.isdigit() and tag in Path(f"/proc/{pid}/environ").read_bytes().split(b"\0"):
                    found.append(pid)
            except OSError:  # gone, or not ours
                continue
        return found

    def contained_script(self, name, daemon, tail):
        script = self.tmp / name
        write_executable(
            script,
            f"""#!/bin/sh
. {HELPER}
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session {self.tmp}/{name}.bus "$0" "$@"
nested_shell_isolate {self.tmp}/work
echo "gio=$GIO_USE_VFS fuse=$GVFS_DISABLE_FUSE"
{daemon}
sleep 1
for _p in /proc/[0-9]*/cmdline; do tr '\\0' ' ' <"$_p" 2>/dev/null | grep -q '[s]leep {self.stray}' && echo stray-running; done
gdbus call --session --dest org.gtk.vfs.Daemon --object-path /org/gtk/vfs/Daemon \\
	--method org.freedesktop.DBus.Peer.Ping >/dev/null 2>&1 && echo gvfs-started
{tail}
true
""",
        )
        return script

    @property
    def stray(self):
        return f"6000.{os.getpid()}"

    def survivors(self):
        return [pid for pid in os.listdir("/proc") if pid.isdigit() and has_in_cmdline(pid, self.stray)]

    def wait_gone(self):
        for _ in range(150):
            if not self.survivors():
                return True
            time.sleep(0.1)
        return False

    def run_contained(self, script, **extra):
        env = {k: v for k, v in os.environ.items() if not k.startswith("DBUS_")}  # never the desktop's bus
        return subprocess.run([str(script)], env={**env, **extra}, capture_output=True, text=True, timeout=120)

    @unittest.skipUnless(shutil.which("dbus-run-session") and shutil.which("setsid"), "needs dbus-run-session and setsid")
    def test_nothing_started_by_the_session_outlives_it_and_gvfs_cannot_start(self):
        # a daemon that leaves the process group and the session on purpose (what gvfs's wsdd did)
        script = self.contained_script("scope.sh", f"setsid sleep {self.stray} >/dev/null 2>&1 &", "")
        result = self.run_contained(script)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("gio=local fuse=1", result.stdout)
        self.assertIn("stray-running", result.stdout)  # it really existed while the session ran
        self.assertNotIn("gvfs-started", result.stdout)
        self.assertTrue(self.wait_gone(), "a process of the session outlived it")

    @unittest.skipUnless(shutil.which("dbus-run-session") and shutil.which("setsid"), "needs dbus-run-session and setsid")
    def test_no_process_of_the_session_is_left_not_even_its_bus(self):
        script = self.contained_script("tagged.sh", f"setsid sleep {self.stray} >/dev/null 2>&1 &", 'echo "session=$NESTED_SHELL_SESSION_DIR"')
        result = self.run_contained(script)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        session = re.search(r"^session=(\S+)$", result.stdout, re.M).group(1)
        tag = f"NESTED_SHELL_SESSION_TAG={session}".encode()
        self.assertEqual(self.survivors_with_tag(tag), [], "dbus-run-session, dbus-daemon or a service of the session is still running")

    @unittest.skipUnless(shutil.which("dbus-run-session") and shutil.which("setsid"), "needs dbus-run-session and setsid")
    def test_the_process_group_and_the_tag_both_stop_a_plain_background_daemon(self):
        script = self.contained_script("group.sh", f"sleep {self.stray} >/dev/null 2>&1 &", "")
        result = self.run_contained(script)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("stray-running", result.stdout)
        self.assertTrue(self.wait_gone(), "a process of the session was left running")

    @unittest.skipUnless(shutil.which("dbus-run-session") and shutil.which("setsid"), "needs dbus-run-session and setsid")
    def test_cancelling_the_launcher_stops_the_session(self):
        # TERM and INT as `kill` and ^C send them; HUP when the terminal or the ssh connection goes away; QUIT as ^\ sends it.
        # SIGKILL cannot be trapped: the watchdog in the session notices the launcher is gone (within a second or two).
        for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP, signal.SIGQUIT, signal.SIGKILL):
            with self.subTest(signal=number.name):
                started = self.tmp / f"started-{number.name}"
                script = self.contained_script(
                    f"cancel-{number.name}.sh",
                    f"setsid sleep {self.stray} >/dev/null 2>&1 &",
                    f"echo \"$NESTED_SHELL_SESSION_DIR\" >{started}.dir\ntouch {started}\nsleep 60",
                )
                launcher = subprocess.Popen(
                    [str(script)],
                    env={k: v for k, v in os.environ.items() if not k.startswith("DBUS_")},
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    # a runner started with nohup or from a background job ignores these, and sh cannot trap an ignored signal
                    preexec_fn=lambda: [signal.signal(s, signal.SIG_DFL) for s in (signal.SIGHUP, signal.SIGINT, signal.SIGQUIT)],
                )
                try:
                    for _ in range(400):  # up to 40 s: the machine may be heavily loaded
                        if started.exists():
                            break
                        time.sleep(0.1)
                    self.assertTrue(started.exists(), "the session never got going")
                    launcher.send_signal(number)
                    launcher.wait(timeout=30)
                finally:
                    if launcher.poll() is None:
                        launcher.kill()
                self.assertTrue(self.wait_gone(), f"{number.name} to the launcher left the session running")
                session_dir = Path((self.tmp / f"started-{number.name}.dir").read_text().strip())
                for _ in range(100):
                    if not session_dir.exists():
                        break
                    time.sleep(0.1)
                self.assertFalse(session_dir.exists(), f"{number.name}: the session dir (and the crash mark in it) was left behind")

    @unittest.skipUnless(shutil.which("dbus-run-session") and shutil.which("setsid"), "needs dbus-run-session and setsid")
    def test_a_child_that_ignores_term_is_killed(self):
        script = self.contained_script("stubborn.sh", f"sh -c 'trap \"\" TERM; sleep {self.stray}' >/dev/null 2>&1 &\nsleep 0.2", "")
        result = self.run_contained(script)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(self.wait_gone(), "a TERM-resistant process of the session survived")

    @unittest.skipUnless(shutil.which("dbus-run-session"), "needs dbus-run-session")
    def test_service_files_in_any_searched_directory_are_blocked(self):
        extra = self.tmp / "extra-share"
        (extra / "dbus-1/services").mkdir(parents=True)
        marker = self.tmp / "gvfs-ran"
        # a name no host ships, so the stub written for the real gvfs service cannot be what blocks it
        (extra / "dbus-1/services/org.gtk.vfs.D2daTestOnly.service").write_text(
            f"[D-BUS Service]\nName=org.gtk.vfs.D2daTestOnly\nExec=/bin/sh -c 'touch {marker}; sleep 5'\n"
        )
        script = self.contained_script(
            "extra.sh",
            "",
            "gdbus call --session --dest org.gtk.vfs.D2daTestOnly --object-path /x --method org.freedesktop.DBus.Peer.Ping >/dev/null 2>&1 || true",
        )
        result = self.run_contained(script, XDG_DATA_DIRS=f"{extra}:/usr/local/share:/usr/share")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(marker.exists(), "a service from an additional data dir was activated")

    def test_the_fixture_extension_creates_a_virtual_keyboard_and_pointer(self):
        data = self.tmp / "data"
        self.sh(f"nested_shell_install_fixture {data}")
        folder = data / "gnome-shell/extensions/seat-devices@hyperdock.test"

        code = (folder / "extension.js").read_text()
        self.assertIn("KEYBOARD_DEVICE", code)
        self.assertIn("POINTER_DEVICE", code)
        self.assertIn("create_virtual_device", code)
        self.assertIn('"uuid": "seat-devices@hyperdock.test"', (folder / "metadata.json").read_text())

    def test_a_crash_is_named_and_the_session_is_retried_exactly_once(self):
        write_executable(self.bin / "gnome-shell", CRASHING_SHELL)
        script = self.tmp / "inner.sh"
        write_executable(
            script,
            f"""#!/bin/sh
. {HELPER}
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session {self.tmp}/bus.log "$0" "$@"
nested_shell_isolate {self.tmp}/work
nested_shell_start {self.tmp}/shell.log
nested_shell_wait_ready || exit 2
exit 0
""",
        )
        result = subprocess.run([str(script)], env={**self.env, "FAKE_API_UP": ""}, capture_output=True, text=True, timeout=120)

        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertEqual(result.stdout.count("NESTED SHELL CRASHED"), 2)  # first run and the retry
        self.assertIn("signal 11", result.stdout)
        self.assertIn("mtk_anonymous_file_open_fd", result.stdout)
        self.assertEqual(result.stdout.count("retrying once"), 1)
        self.assertEqual((self.tmp / "attempts.txt").read_text().split(), ["run", "run"])

    def test_a_shell_that_exits_by_itself_is_not_called_a_crash_and_not_retried(self):
        write_executable(self.bin / "gnome-shell", "#!/bin/sh\necho run >>\"$FAKE_ATTEMPTS\"\nexit 1\n")
        script = self.tmp / "inner.sh"
        write_executable(
            script,
            f"""#!/bin/sh
. {HELPER}
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session {self.tmp}/bus.log "$0" "$@"
nested_shell_isolate {self.tmp}/work
nested_shell_start {self.tmp}/shell.log
nested_shell_wait_ready || exit 2
""",
        )
        result = subprocess.run([str(script)], env={**self.env, "FAKE_API_UP": ""}, capture_output=True, text=True, timeout=120)

        self.assertEqual(result.returncode, 2)
        self.assertNotIn("NESTED SHELL CRASHED", result.stdout)
        self.assertEqual((self.tmp / "attempts.txt").read_text().split(), ["run"])

    def test_launch_detection_sees_split_lines_and_any_argument_order(self):
        for text in (
            "gnome-shell --headless --no-x11",
            "gnome-shell --no-x11 --headless",
            "gnome-shell \\\n\t--no-x11 \\\n\t--headless",
            "env A=1 gnome-shell --virtual-monitor 1x1",
        ):
            self.assertTrue(launches_headless_shell(text), text)
        for text in ("# gnome-shell --headless", "gnome-extensions list", "gnome-shell --version"):
            self.assertFalse(launches_headless_shell(text), text)

    def test_no_script_starts_a_headless_shell_except_the_helper(self):
        offenders = []
        files = [*REPO.glob("tools/*.sh"), *REPO.glob("tests/**/*.sh"), *REPO.glob("*.sh"), *REPO.glob("tools/*.py")]
        for path in files:
            if path != HELPER and launches_headless_shell(path.read_text()):
                offenders.append(str(path.relative_to(REPO)))
        self.assertEqual(offenders, [], "start the shell with nested_shell_start from tools/nested-shell-env.sh")

    def test_every_nested_shell_launcher_reaches_the_helper_even_through_a_wrapper(self):
        """#96: tools/*-shell.sh is either a script that sources the helper or a wrapper that execs one that does."""
        scripts = {p.name: p.read_text() for p in REPO.glob("tools/*-shell.sh")}

        def reaches_helper(name, seen=()):
            text = scripts[name]
            if "nested-shell-env.sh" in text:
                return True
            return any(
                other != name and other not in seen and re.search(rf"exec\s+\"?\$REPO/tools/{re.escape(other)}", text) and reaches_helper(other, (*seen, name))
                for other in scripts
            )

        self.assertEqual([name for name in scripts if not reaches_helper(name)], [])
        wrapper = {"w-shell.sh": 'exec "$REPO/tools/real-shell.sh" "$@"', "real-shell.sh": ". nested-shell-env.sh", "lone-shell.sh": "gnome-shell"}
        scripts.clear()
        scripts.update(wrapper)
        self.assertTrue(reaches_helper("w-shell.sh"))
        self.assertFalse(reaches_helper("lone-shell.sh"))

    def test_every_nested_shell_script_uses_the_helper(self):
        users = [p for p in REPO.glob("tools/*.sh") if p != HELPER and "nested_shell_start" in p.read_text()]
        self.assertEqual(sorted(p.name for p in users), ["app-grid-pile-shell.sh", "smoke-shell.sh", "stacks-shell.sh", "visual-shell.sh"])
        for path in users:
            text = path.read_text()
            self.assertIn("nested-shell-env.sh", text, path.name)
            self.assertIn("nested_shell_isolate", text, path.name)
            self.assertNotIn("exec dbus-run-session", text, path.name)


if __name__ == "__main__":
    unittest.main()
