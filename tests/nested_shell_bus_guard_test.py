"""tools/nested-shell-env.sh can never reach the desktop's session bus or the user's systemd manager.

The incident: a unit test called `nested_shell_start` outside any private session. `gdbus call --session` used the inherited
DBUS_SESSION_BUS_ADDRESS, the desktop's dbus-daemon (started with --systemd-activation) forwarded UpdateActivationEnvironment to
systemd as SetEnvironment, and every user service afterwards ran with HOME and XDG_* pointing at a deleted temp dir (the daily
autoheal then rewrote the user's GNOME extension list). See docs/CI.md, "Why the helper cannot reach the real bus".

Nothing here talks to a real bus or to systemd: the tools that could are recording fakes first on PATH, and "the desktop's
bus" is a bare socket or a throwaway dbus-daemon inside the test's own temp dir.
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

# Every tool that can reach a bus or the user manager records its command line and does nothing else.
RECORDER = r"""#!/bin/sh
printf '%s %s\n' "${0##*/}" "$*" >>"$FAKE_CALLS"
"""
FAKE_DBUS_RUN_SESSION = r"""#!/bin/sh
printf '%s %s\n' "${0##*/}" "$*" >>"$FAKE_CALLS"
while [ "$1" != -- ]; do shift; done; shift  # options, then --
BUS=$NESTED_SHELL_SESSION_DIR/fake-bus  # a path socket inside the session dir, as the real bus config gives
python3 -c 'import socket, sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])' "$BUS"
DBUS_SESSION_BUS_ADDRESS="unix:path=$BUS,guid=00000000000000000000000000000000"
export DBUS_SESSION_BUS_ADDRESS
exec "$@"
"""
FAKE_SHELL = r"""#!/bin/sh
printf '%s %s\n' "${0##*/}" "$*" >>"$FAKE_CALLS"
printf 'gnome-shell-env DBUS_SESSION_BUS_ADDRESS=%s\n' "${DBUS_SESSION_BUS_ADDRESS-unset}" >>"$FAKE_CALLS"
printf 'gnome-shell-env GSETTINGS_BACKEND=%s\n' "${GSETTINGS_BACKEND-unset}" >>"$FAKE_CALLS"
exec sleep 30
"""
FAKE_EXTENSIONS = r"""#!/bin/sh
printf '%s %s\n' "${0##*/}" "$*" >>"$FAKE_CALLS"
[ "$1" = info ] && echo "  State: ACTIVE"
exit 0
"""
# What may talk to a bus or to systemd. The helper must call none of them but gdbus, once, to the private bus.
BUS_TOOLS = ("dbus-send", "busctl", "systemctl", "systemd-run", "dbus-update-activation-environment", "dbus-launch", "gdbus", "gio")
UID = os.getuid()


def write_executable(path: Path, text: str) -> None:
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def address(sock: Path) -> str:
    return f"unix:path={sock},guid=00000000000000000000000000000000"


def clean_environment() -> dict:
    """The test's environment without any bus or helper variable it inherited from the desktop."""
    return {k: v for k, v in os.environ.items() if not k.startswith(("DBUS_", "NESTED_SHELL_"))}


class BusGuardCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="d2da-bus-guard-", dir="/tmp"))  # not TMPDIR: a bus under /run is refused
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.calls = self.tmp / "calls.log"
        self.calls.touch()
        for name in BUS_TOOLS:
            write_executable(self.bin / name, RECORDER)
        write_executable(self.bin / "dbus-run-session", FAKE_DBUS_RUN_SESSION)
        write_executable(self.bin / "gnome-shell", FAKE_SHELL)
        write_executable(self.bin / "gnome-extensions", FAKE_EXTENSIONS)
        self.session = self.tmp / "session"
        self.session.mkdir()
        self.private = self.listening("private-bus", self.session)
        self.desktop = self.listening("desktop-bus")
        self.env = {
            **clean_environment(),
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "FAKE_CALLS": str(self.calls),
            "FAKE_BUS_SOCKET": str(self.private),
        }

    def listening(self, name: str, directory: Path | None = None) -> Path:
        """A bare unix socket file standing in for a bus: `-S` is true and nothing answers on it."""
        path = (directory or self.tmp) / name
        sock = socket.socket(socket.AF_UNIX)
        sock.bind(str(path))
        self.addCleanup(sock.close)
        return path

    def inner_env(self, **override) -> dict:
        """What nested_shell_session gives the inner stage: its own bus, its session dir, and the desktop's address on record."""
        return {
            **self.env,
            "NESTED_SHELL_INNER": "1",
            "NESTED_SHELL_SESSION_DIR": str(self.session),
            "NESTED_SHELL_REAL_BUS_ADDRESS": f"unix:path={self.desktop}",
            "DBUS_SESSION_BUS_ADDRESS": address(self.private),
            **override,
        }

    def sh(self, script: str, env: dict) -> subprocess.CompletedProcess:
        return subprocess.run(["sh", "-c", f". {HELPER}\n{script}"], env=env, capture_output=True, text=True, timeout=60)

    def recorded(self) -> list:
        return self.calls.read_text().splitlines()

    def called(self, tool: str) -> list:
        return [line for line in self.recorded() if line.split(" ")[0] == tool]


class PrivateBusTest(BusGuardCase):
    def test_the_inner_stage_publishes_to_its_own_address_and_calls_nothing_else(self):
        result = self.sh(
            f"""nested_shell_isolate {self.tmp}/work
nested_shell_start {self.tmp}/shell.log
nested_shell_wait_ready || exit 2
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
	grep -q gnome-shell-env {self.calls} && break
	sleep 0.2
done
kill "$SHELL_PID"
""",
            self.inner_env(),
        )

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        published = self.called("gdbus")
        self.assertEqual(len(published), 1, published)
        self.assertTrue(
            published[0].startswith(f"gdbus call --address {address(self.private)} --dest org.freedesktop.DBus "), published[0]
        )
        self.assertIn("org.freedesktop.DBus.UpdateActivationEnvironment", published[0])
        self.assertNotIn("--session", published[0])
        self.assertIn(f"gnome-shell-env DBUS_SESSION_BUS_ADDRESS={address(self.private)}", self.recorded())
        for tool in ("dbus-send", "busctl", "systemctl", "systemd-run", "dbus-update-activation-environment", "dbus-launch", "gio"):
            self.assertEqual(self.called(tool), [], tool)

    def refusals(self) -> dict:
        """Every way the helper could be pointed at something that is not the private bus of nested_shell_session."""
        bare = self.tmp / "bare-file"
        bare.write_text("not a socket")
        link = self.tmp / "link-to-desktop"
        link.symlink_to(self.desktop)
        (self.tmp / "sub").mkdir(exist_ok=True)
        respelled = f"{self.tmp}/sub/../desktop-bus"
        cases = {
            "the incident: a direct call on the inherited desktop bus": {
                **self.env,
                "DBUS_SESSION_BUS_ADDRESS": f"unix:path={self.desktop}",
            },
            "NESTED_SHELL_INNER set by hand, no session dir": self.inner_env(NESTED_SHELL_SESSION_DIR=str(self.tmp / "none")),
            "the session dir without the inner flag": {**self.inner_env(), "NESTED_SHELL_INNER": ""},
            "the desktop's address": self.inner_env(DBUS_SESSION_BUS_ADDRESS=f"unix:path={self.desktop}"),
            "the desktop's address spelled another way": self.inner_env(DBUS_SESSION_BUS_ADDRESS=f"unix:path={respelled}"),
            "a symlink to the desktop's socket": self.inner_env(DBUS_SESSION_BUS_ADDRESS=f"unix:path={link}"),
            "no address": {k: v for k, v in self.inner_env().items() if k != "DBUS_SESSION_BUS_ADDRESS"},
            "an empty address": self.inner_env(DBUS_SESSION_BUS_ADDRESS=""),
            "an abstract socket": self.inner_env(DBUS_SESSION_BUS_ADDRESS="unix:abstract=/tmp/dbus-abstract"),
            "systemd:": self.inner_env(DBUS_SESSION_BUS_ADDRESS="systemd:"),
            "tcp": self.inner_env(DBUS_SESSION_BUS_ADDRESS="tcp:host=127.0.0.1,port=1"),
            "a fallback list": self.inner_env(
                DBUS_SESSION_BUS_ADDRESS=f"unix:path={self.private};unix:path={self.desktop}"
            ),
            "percent escapes": self.inner_env(DBUS_SESSION_BUS_ADDRESS=f"unix:path={self.private}%2e"),
            "a path that is not a socket": self.inner_env(DBUS_SESSION_BUS_ADDRESS=f"unix:path={bare}"),
            "a relative path": self.inner_env(DBUS_SESSION_BUS_ADDRESS="unix:path=private-bus"),
        }
        run_user = Path(f"/run/user/{UID}/bus")
        if run_user.exists():
            cases["the real /run/user bus (only stat'ed, never connected)"] = self.inner_env(
                DBUS_SESSION_BUS_ADDRESS=f"unix:path={run_user}", NESTED_SHELL_REAL_BUS_ADDRESS=""
            )
        shm = Path("/dev/shm")
        if shm.is_dir() and os.access(shm, os.W_OK):
            outside = Path(tempfile.mkdtemp(prefix="d2da-bus-guard-", dir=shm))
            self.addCleanup(shutil.rmtree, outside, ignore_errors=True)
            sock = socket.socket(socket.AF_UNIX)
            sock.bind(str(outside / "bus"))
            self.addCleanup(sock.close)
            cases["a socket outside every temp dir"] = self.inner_env(DBUS_SESSION_BUS_ADDRESS=f"unix:path={outside}/bus")
        return cases

    def test_every_entry_point_refuses_anything_but_the_private_bus(self):
        entry_points = {
            "nested_shell_isolate": f"nested_shell_isolate {self.tmp}/work",
            "nested_shell_publish_environment": "nested_shell_publish_environment",
            "nested_shell_start": f"nested_shell_start {self.tmp}/shell.log",
            "nested_shell_wait_ready": "nested_shell_wait_ready",
        }
        for case, env in self.refusals().items():
            for name, command in entry_points.items():
                with self.subTest(case=case, entry_point=name):
                    self.calls.write_text("")
                    result = self.sh(f"{command}\necho survived", env)

                    self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                    self.assertIn("REFUSED", result.stdout)
                    self.assertNotIn("survived", result.stdout)
                    self.assertEqual(self.recorded(), [], "a tool ran after the refusal")

    def test_the_desktops_bus_is_refused_even_when_it_lies_inside_the_session_dir(self):
        """The layers below the session-dir rule must hold on their own: a desktop bus under the dir (a wrong session dir such as /tmp)."""
        inside = self.listening("desktop-inside", self.session)
        run_dir = self.session / "run"
        run_dir.mkdir(exist_ok=True)
        runtime_bus = self.listening("bus", run_dir)
        (self.session / "sub").mkdir(exist_ok=True)
        (self.session / "link-inside").symlink_to(inside)
        cases = {
            "the recorded desktop address": {"NESTED_SHELL_REAL_BUS_ADDRESS": f"unix:path={inside}", "DBUS_SESSION_BUS_ADDRESS": f"unix:path={inside}"},
            "a symlink to it": {"NESTED_SHELL_REAL_BUS_ADDRESS": f"unix:path={inside}", "DBUS_SESSION_BUS_ADDRESS": f"unix:path={self.session}/link-inside"},
            "spelled with ..": {
                "NESTED_SHELL_REAL_BUS_ADDRESS": f"unix:path={inside}",
                "DBUS_SESSION_BUS_ADDRESS": f"unix:path={self.session}/sub/../desktop-inside",
            },
            "the real runtime dir's bus": {"NESTED_SHELL_REAL_RUNTIME_DIR": str(run_dir), "DBUS_SESSION_BUS_ADDRESS": f"unix:path={runtime_bus}"},
        }
        for name, override in cases.items():
            with self.subTest(case=name):
                result = self.sh(f"nested_shell_isolate {self.tmp}/work", self.inner_env(**override))

                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("desktop's own session bus", result.stdout)

    def test_an_address_with_a_second_path_or_an_unknown_option_is_refused(self):
        private = address(self.private)
        bare = f"unix:path={self.private}"
        for candidate in (
            f"{private},path={self.desktop}",
            f"{bare},path={self.desktop}",
            f"{bare},guid=abc123,path={self.desktop}",
            f"{bare},runtime=yes",
            f"{bare},guid=",
            f"{bare},guid=XYZ",
        ):
            with self.subTest(address=candidate):
                result = self.sh(f"nested_shell_isolate {self.tmp}/work", self.inner_env(DBUS_SESSION_BUS_ADDRESS=candidate))

                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("REFUSED", result.stdout)

    def test_arguments_that_could_change_how_the_shell_finds_a_bus_are_refused(self):
        for argument in (
            "XDG_RUNTIME_DIR=/run/user/1000",
            "XDG_DATA_HOME=/real/data",
            "XDG_CONFIG_HOME=/real/config",
            "HOME=/real/home",
            "DCONF_PROFILE=user",
            "GSETTINGS_BACKEND=dconf",
            "GSETTINGS_BACKEND=keyfile",
            "--unset=DBUS_SESSION_BUS_ADDRESS",
            "-i",
            "NOT-A-NAME=x",
            "bare",
        ):
            with self.subTest(argument=argument):
                self.calls.write_text("")
                result = self.sh(
                    f"nested_shell_isolate {self.tmp}/work\nnested_shell_start {self.tmp}/shell.log '{argument}'", self.inner_env()
                )

                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("REFUSED", result.stdout)
                self.assertEqual(self.called("gdbus"), [])
                self.assertEqual(self.called("gnome-shell"), [])

    def test_the_shell_is_refused_when_home_or_an_xdg_dir_is_not_the_isolated_one(self):
        cases = {
            "real HOME exported after isolate": "export HOME=/real/home",
            "real XDG_CONFIG_HOME exported after isolate": "export XDG_CONFIG_HOME=/real/config",
            "real XDG_DATA_HOME exported after isolate": "export XDG_DATA_HOME=/real/data",
            "real XDG_RUNTIME_DIR exported after isolate": "export XDG_RUNTIME_DIR=/run/user/1000",
        }
        for name, change in cases.items():
            with self.subTest(case=name):
                self.calls.write_text("")
                result = self.sh(
                    f"nested_shell_isolate {self.tmp}/work\n{change}\nnested_shell_start {self.tmp}/shell.log", self.inner_env()
                )

                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("REFUSED", result.stdout)
                self.assertEqual(self.called("gdbus"), [])
                self.assertEqual(self.called("gnome-shell"), [])
        with self.subTest(case="isolate never ran"):
            result = self.sh(f"nested_shell_start {self.tmp}/shell.log", self.inner_env())

            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            self.assertIn("REFUSED", result.stdout)

    def test_the_memory_backend_argument_the_launchers_pass_is_accepted(self):
        result = self.sh(
            f"nested_shell_isolate {self.tmp}/work\nnested_shell_start {self.tmp}/shell.log GSETTINGS_BACKEND=memory D2DA_PROBE=1\nkill \"$SHELL_PID\"",
            self.inner_env(),
        )

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_a_work_dir_with_a_trailing_slash_or_behind_a_symlink_is_not_refused(self):
        real = self.tmp / "real-work"
        real.mkdir()
        (self.tmp / "link-work").symlink_to(real)
        for name, work in (("trailing slash", f"{self.tmp}/work/"), ("symlink", f"{self.tmp}/link-work")):
            with self.subTest(case=name):
                result = self.sh(
                    f"nested_shell_isolate {work}\nnested_shell_start {self.tmp}/shell.log\nkill \"$SHELL_PID\"", self.inner_env()
                )

                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_the_backend_is_the_memory_one_whatever_the_caller_passes(self):
        self.sh(
            f"""nested_shell_isolate {self.tmp}/work
nested_shell_start {self.tmp}/shell.log
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
	grep -q 'gnome-shell-env GSETTINGS_BACKEND' {self.calls} && break
	sleep 0.2
done
kill "$SHELL_PID"
""",
            self.inner_env(GSETTINGS_BACKEND="dconf"),
        )

        self.assertIn("gnome-shell-env GSETTINGS_BACKEND=memory", self.recorded())

    def test_a_variable_on_the_shell_command_line_cannot_replace_the_bus(self):
        for var in ("DBUS_SESSION_BUS_ADDRESS", "DBUS_SYSTEM_BUS_ADDRESS", "DBUS_STARTER_ADDRESS"):
            with self.subTest(var=var):
                self.calls.write_text("")
                result = self.sh(
                    f"nested_shell_isolate {self.tmp}/work\nnested_shell_start {self.tmp}/shell.log {var}=unix:path={self.desktop}",
                    self.inner_env(),
                )

                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertIn("REFUSED", result.stdout)
                self.assertEqual(self.called("gdbus"), [])
                self.assertEqual(self.called("gnome-shell"), [])


class HumanOnlyTargetsTest(unittest.TestCase):
    """make test-shell, test-shell2 and test-prefs work on the real HOME and dconf: they must refuse, whatever make's flags."""

    @unittest.skipUnless(shutil.which("make"), "needs make")
    def test_they_refuse_without_the_opt_in_install_nothing_and_start_nothing(self):
        with tempfile.TemporaryDirectory(prefix="d2da-make-guard-", dir="/tmp") as tmp:
            bin_dir = Path(tmp) / "bin"
            bin_dir.mkdir()
            started = Path(tmp) / "started"
            for name in ("gnome-shell", "dbus-run-session", "gnome-extensions"):  # a regression must not reach the real ones
                write_executable(bin_dir / name, f"#!/bin/sh\necho {name} >>{started}\n")
            env = {
                k: v
                for k, v in os.environ.items()
                if k not in ("D2DA_TEST_SHELL_REAL_DCONF", "MAKEFLAGS", "MFLAGS", "MAKELEVEL") and not k.startswith("DBUS_")
            }
            env.update(PATH=f"{bin_dir}:{os.environ['PATH']}", HOME=f"{tmp}/home", XDG_RUNTIME_DIR=f"{tmp}/run")
            for target in ("test-shell", "test-shell2", "test-prefs"):
                for flags in ((), ("-i",), ("-k",), ("-ik",)):
                    with self.subTest(target=target, flags=flags):
                        ext = Path(tmp) / f"ext-{target}{''.join(flags)}"
                        result = subprocess.run(
                            ["make", "-C", str(REPO), *flags, target, f"EXT_DIR={ext}", "MUTTER_DEVKIT=/nonexistent"],
                            env=env,
                            stdin=subprocess.DEVNULL,
                            capture_output=True,
                            text=True,
                            timeout=120,
                        )

                        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                        self.assertIn("REFUSED", result.stdout + result.stderr)
                        self.assertFalse(ext.exists(), "the extension was installed before the refusal")
                        self.assertFalse(started.exists(), "a shell or prefs window was started")


class OuterStageTest(BusGuardCase):
    def test_the_outer_stage_drops_every_inherited_bus_and_never_calls_systemd(self):
        script = self.tmp / "scenario.sh"
        write_executable(
            script,
            f"""#!/bin/sh
. {HELPER}
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session {self.tmp}/bus.log "$0" "$@"
echo "inner bus=${{DBUS_SESSION_BUS_ADDRESS-unset}} system=${{DBUS_SYSTEM_BUS_ADDRESS-unset}} starter=${{DBUS_STARTER_ADDRESS-unset}}${{DBUS_STARTER_BUS_TYPE-unset}}"
nested_shell_isolate {self.tmp}/work
nested_shell_start {self.tmp}/shell.log
kill "$SHELL_PID"
""",
        )
        desktop_env = {
            **self.env,
            "DBUS_SESSION_BUS_ADDRESS": f"unix:path={self.desktop}",
            "DBUS_SYSTEM_BUS_ADDRESS": "unix:path=/run/dbus/not-this",
            "DBUS_STARTER_ADDRESS": f"unix:path={self.desktop}",
            "DBUS_STARTER_BUS_TYPE": "session",
            "XDG_RUNTIME_DIR": str(self.tmp / "desktop-run"),
        }
        result = subprocess.run([str(script)], env=desktop_env, capture_output=True, text=True, timeout=60)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        match = re.search(r"inner bus=(unix:path=\S+/fake-bus,guid=0+) system=unix:path=/run/dbus/not-this starter=unsetunset", result.stdout)
        self.assertIsNotNone(match, result.stdout)
        private_address = match.group(1)
        self.assertNotIn(str(self.desktop), "\n".join(self.called("gdbus") + self.called("gnome-shell")))
        published = self.called("gdbus")
        self.assertEqual(len(published), 1, published)
        self.assertIn(f"--address {private_address} ", published[0])
        # no systemd call of any kind: the launcher only runs dbus-run-session and the fake gnome-shell
        for tool in ("systemd-run", "systemctl", "dbus-send", "busctl", "dbus-update-activation-environment", "dbus-launch", "gio"):
            self.assertEqual(self.called(tool), [], tool)


def source_lines(path: Path):
    """The non-comment lines of a script, backslash continuations joined."""
    joined = re.sub(r"\\\n\s*", " ", path.read_text())
    return [line.strip() for line in joined.splitlines() if line.strip() and not line.lstrip().startswith("#")]


# Anything that can change the user's systemd manager or reach the desktop's bus daemon, in code (comments are skipped). No
# script of the repo may contain one: a nested shell never needs a service manager, and the incident was exactly this class.
REACHES_THE_DESKTOP = re.compile(
    r"\bsystemd-run\b|\bsystemctl\b|\bbusctl\b|\bdbus-send\b|\bdbus-launch\b|dbus-update-activation-environment"
    r"|set-environment|import-environment|unset-environment|--systemd\b|org\.freedesktop\.systemd1|UpdateActivationEnvironment"
)
# Only the helper names a bus, and only by explicit address.
NAMES_A_BUS = re.compile(r"--session\b|--system\b|gdbus +call +--(?!address)")


def violations(path: Path, *, may_publish: bool = False) -> list:
    """The lines of `path` that could reach the desktop; the helper may publish to its private bus with one gdbus call."""
    found = []
    for line in source_lines(path):
        hits = [m.group() for m in REACHES_THE_DESKTOP.finditer(line)]
        if may_publish and '--address "$DBUS_SESSION_BUS_ADDRESS"' in line:
            # the one publishing line may name UpdateActivationEnvironment, once; any other forbidden word on it still counts
            if "UpdateActivationEnvironment" in hits:
                hits.remove("UpdateActivationEnvironment")
        if hits or (may_publish and NAMES_A_BUS.search(line)):
            found.append(line)
    return found


GUARDED_GLOBS = ("tools/**/*", "tests/**/*.sh", "tests/**/*.py", ".githooks/*", ".github/**/*.y*ml", "Makefile")
# the two tests that name the forbidden calls on purpose (as strings they inject or look for)
THESE_TESTS = (Path(__file__).resolve(), Path(__file__).resolve().with_name("nested_shell_env_test.py"))


def scripts_under_guard():
    return [
        p for pattern in GUARDED_GLOBS for p in REPO.glob(pattern) if p.is_file() and p != HELPER and p.resolve() not in THESE_TESTS
    ]


class NoWayToTheDesktopTest(unittest.TestCase):
    def test_the_helper_never_runs_systemd_or_names_the_session_bus(self):
        self.assertEqual(violations(HELPER, may_publish=True), [])
        publishers = [line for line in source_lines(HELPER) if "UpdateActivationEnvironment" in line]
        self.assertEqual(len(publishers), 1, publishers)
        self.assertIn('--address "$DBUS_SESSION_BUS_ADDRESS"', " ".join(source_lines(HELPER)))

    def test_no_other_script_publishes_an_environment_or_touches_the_systemd_manager(self):
        offenders = []
        for path in scripts_under_guard():
            try:
                offenders += [f"{path.relative_to(REPO)}: {line}" for line in violations(path)]
            except UnicodeDecodeError:
                continue
        self.assertEqual(offenders, [])

    def test_no_script_calls_gsettings_or_dconf_by_a_PATH_resolved_name(self):
        """#201: a Homebrew `gsettings` first on PATH writes a GKeyfile store the desktop never reads. Scripts name /usr/bin/ or none."""
        # the bare name followed by a subcommand, in a shell line or in an argv list: gsettings set, ["dconf", "dump"], gsettings --schemadir D set
        bare = re.compile(
            r"""(?<![\w./-])["']?(gsettings|dconf)["']?(\s+(--?[\w-]+(=\S+)?\s+(\S+\s+)?)*|\s*,\s*["']?)(set|get|reset|write|read|dump|load|list|watch|compile|monitor|resolve)\b"""
        )
        offenders = []
        for path in [*scripts_under_guard(), HELPER]:
            try:
                offenders += [f"{path.relative_to(REPO)}: {line}" for line in source_lines(path) if bare.search(line)]
            except UnicodeDecodeError:
                continue
        self.assertEqual(offenders, [])
        self.assertTrue(bare.search("dconf write /a/b 1") and bare.search("x | gsettings set a b c"))
        self.assertFalse(bare.search("/usr/bin/dconf write /a/b 1"))

    def test_the_guard_itself_fails_when_a_forbidden_call_is_injected(self):
        """A guard that never fires proves nothing: put each forbidden call into a copy of the helper and into a tools script."""
        injected = [
            "systemd-run --user --scope -- true",
            "systemctl --user stop something.scope",
            "systemctl --user set-environment HOME=/tmp/x",
            "systemctl --user import-environment",
            "dbus-update-activation-environment --systemd HOME",
            "busctl --user call org.freedesktop.systemd1 / x y",
            "dbus-send --session --dest=org.freedesktop.DBus / org.freedesktop.DBus.UpdateActivationEnvironment",
            'gdbus call --address "$X" --dest org.freedesktop.DBus --method org.freedesktop.DBus.UpdateActivationEnvironment "{}"',
        ]
        with tempfile.TemporaryDirectory(prefix="d2da-guard-mutation-") as tmp:
            for call in injected:
                with self.subTest(call=call):
                    script = Path(tmp) / "script.sh"
                    script.write_text(f"#!/bin/sh\nfoo() {{\n\t{call}\n}}\n")
                    self.assertNotEqual(violations(script), [], "a script calling this passed the guard")
        with tempfile.TemporaryDirectory(prefix="d2da-guard-mutation-") as tmp:
            for call in (
                "systemd-run --user --scope -- true",
                "systemctl --user import-environment",
                "gdbus call --session --dest a --object-path / --method b.c",
                'gdbus call --address "$DBUS_SESSION_BUS_ADDRESS" --dest org.freedesktop.DBus --method org.freedesktop.DBus.UpdateActivationEnvironment "{}" && systemctl --user import-environment',
                "gdbus call --system --dest a --object-path / --method b.c",
            ):
                with self.subTest(helper_call=call):
                    mutated = Path(tmp) / "nested-shell-env.sh"
                    mutated.write_text(HELPER.read_text().replace("nested_shell_isolate() {\n", f"nested_shell_isolate() {{\n\t{call}\n", 1))
                    self.assertNotEqual(violations(mutated, may_publish=True), [], "the mutated helper passed the guard")
        # and the commented-out forms and the real helper stay clean
        commented = Path(tempfile.mkdtemp(prefix="d2da-guard-mutation-")) / "c.sh"
        self.addCleanup(shutil.rmtree, commented.parent, ignore_errors=True)
        commented.write_text("# systemctl --user set-environment X=1\n:\n")
        self.assertEqual(violations(commented), [])


DBUS_TOOLS = ("dbus-daemon", "dbus-monitor", "dbus-run-session", "gdbus", "setsid")
DECOY_CONFIG = """<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <keep_umask/>
  <listen>unix:path={sock}</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
"""


@unittest.skipUnless(all(shutil.which(tool) for tool in DBUS_TOOLS), "needs dbus-daemon, dbus-monitor, dbus-run-session and gdbus")
class RealBusTest(unittest.TestCase):
    """With a real gdbus and real daemons: the incident, replayed against a decoy 'desktop' bus, publishes nothing to it."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="d2da-bus-guard-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        write_executable(bin_dir / "gnome-shell", "#!/bin/sh\nexec sleep 30\n")
        write_executable(bin_dir / "gnome-extensions", "#!/bin/sh\nexit 0\n")
        sock = self.tmp / "decoy-bus"
        conf = self.tmp / "decoy.conf"
        conf.write_text(DECOY_CONFIG.format(sock=sock))
        daemon = self.spawn(["dbus-daemon", f"--config-file={conf}", "--nofork", "--print-address=1"], stdout=subprocess.PIPE)
        self.addCleanup(daemon.stdout.close)
        self.decoy = daemon.stdout.readline().strip()
        self.assertTrue(self.decoy.startswith(f"unix:path={sock}"), self.decoy)
        self.decoy_log = self.tmp / "decoy-monitor.log"
        monitor_out = open(self.decoy_log, "w")
        self.addCleanup(monitor_out.close)
        self.spawn(["dbus-monitor", "--address", self.decoy, "member=UpdateActivationEnvironment"], stdout=monitor_out)
        time.sleep(0.5)
        self.env = {
            **clean_environment(),
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
            "DBUS_SESSION_BUS_ADDRESS": self.decoy,  # what the desktop's shell hands every child
        }

    def spawn(self, argv, **kwargs) -> subprocess.Popen:
        proc = subprocess.Popen(argv, env=clean_environment(), stderr=subprocess.DEVNULL, text=True, **kwargs)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.send_signal, signal.SIGTERM)
        return proc

    def published_to_decoy(self) -> str:
        time.sleep(0.5)
        return self.decoy_log.read_text()

    def test_the_incident_replayed_on_the_desktop_bus_is_refused_and_publishes_nothing(self):
        # positive control: the decoy monitor does see an UpdateActivationEnvironment sent to it
        control = subprocess.run(
            [
                "gdbus", "call", "--address", self.decoy, "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus",
                "--method", "org.freedesktop.DBus.UpdateActivationEnvironment", "{'CONTROL_VARIABLE': 'x'}",
            ],
            env=clean_environment(),
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(control.returncode, 0, control.stderr)
        self.assertIn("CONTROL_VARIABLE", self.published_to_decoy())

        result = subprocess.run(
            ["sh", "-c", f". {HELPER}\nnested_shell_isolate {self.tmp}/work\nnested_shell_start {self.tmp}/shell.log"],
            env=self.env,
            capture_output=True,
            text=True,
            timeout=60,
        )

        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("REFUSED", result.stdout)
        seen = self.published_to_decoy()
        self.assertNotIn("WAYLAND_DISPLAY", seen)
        self.assertNotIn(str(self.tmp), seen)

    def test_a_real_session_publishes_to_its_private_bus_and_not_to_the_one_it_was_started_from(self):
        private_log = self.tmp / "private-monitor.log"
        script = self.tmp / "session.sh"
        write_executable(
            script,
            f"""#!/bin/sh
. {HELPER}
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session {self.tmp}/bus.log "$0" "$@"
dbus-monitor --session member=UpdateActivationEnvironment >{private_log} 2>/dev/null &
monitor=$!
sleep 0.5
nested_shell_isolate {self.tmp}/work
nested_shell_start {self.tmp}/shell.log
sleep 0.5
kill "$SHELL_PID" "$monitor"
""",
        )
        result = subprocess.run([str(script)], env=self.env, capture_output=True, text=True, timeout=120)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("member=UpdateActivationEnvironment", private_log.read_text())
        self.assertIn("d2da-nested-", private_log.read_text())
        self.assertNotIn("UpdateActivationEnvironment", self.published_to_decoy())

    def test_the_private_bus_is_a_path_socket_inside_the_session_dir_on_every_dbus_version(self):
        """Before dbus 1.15.2 `unix:tmpdir=/tmp` (session.conf) is an abstract socket, which the guard must never see."""
        script = self.tmp / "address.sh"
        write_executable(
            script,
            f"""#!/bin/sh
. {HELPER}
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session {self.tmp}/bus.log "$0" "$@"
echo "address=$DBUS_SESSION_BUS_ADDRESS"
echo "session=$NESTED_SHELL_SESSION_DIR"
""",
        )
        result = subprocess.run([str(script)], env=self.env, capture_output=True, text=True, timeout=120)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        values = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
        self.assertRegex(values["address"], r"^unix:path=/")
        self.assertTrue(values["address"].startswith(f"unix:path={values['session']}/"), values)


if __name__ == "__main__":
    unittest.main()
