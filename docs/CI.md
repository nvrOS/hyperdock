# Checks, hooks, CI and releases

`make ci` runs everything CI runs. `make ci-fast` is the same without the network-bound
gates and the nested-shell smoke. Both are thin wrappers over `tools/ci.sh`, which
`.github/workflows/ci.yml` also calls, so a local green is a CI green.

## Stages

| Stage | What | Where it runs in CI |
| --- | --- | --- |
| `syntax` | `node --check` of every shipped `.js` (`make check`) | `ci.yml` job `check` |
| `lint` | ESLint (correctness) + oxlint (`.oxlintrc.json`, `correctness` category) (`make lint`) | `check` |
| `settings` | schema ↔ `preferences/keys.js` ↔ `ui/*.ui` ↔ runtime refs (`make check-settings`) | `check` |
| `schema` | `glib-compile-schemas --strict --dry-run` | `check` |
| `tests` | every `tests/*_check.js` under `gjs -m`, then `tests/*_test.py` under unittest (`make test`) | `check` (gjs 1.80) and `smoke` (gjs 1.88) |
| `json` | `package.json`, `metadata.json` parse | `check` |
| `ui` | `xmllint` of `ui/*.ui` and the schema XML | `check` |
| `shell` | shellcheck (warnings and up) of every tracked shell script, including `.githooks/*` | `check` |
| `actionlint` | `.github/workflows/*.yml` | `check` |
| `package` | build the extension zip with `tools/publish.sh` and verify it (`tools/check-package.py`): required files, no dev-only files, every relative import resolves inside the zip, metadata matches | `check` |
| `gates` | gitleaks secret scan + semgrep SAST from the rig-managed `ci/` scripts | `secret-scan.yml`, `sast.yml` |
| `smoke` | `tools/smoke-docker.sh`: in an `ubuntu:26.04` container (GNOME Shell 50, gjs 1.88) the unit checks, then `make smoke` (headless nested shell, extension enabled/disabled 5×, no new error signatures vs `agents/smoke-baseline.txt`), then the visual regression | `ci.yml` job `smoke` |

`tools/ci.sh <stage>...` runs single stages. Stages are independent: one failure does not
stop the rest, the exit code is 1 if any failed. A missing tool fails its stage instead of
skipping it; shellcheck, actionlint and semgrep are fetched through `uv tool run` when they
are not on `PATH`.

## Unit checks

`tools/run-tests.sh` runs each `tests/*_check.js` with `gjs -m` and fails on a non-zero exit
or a check that never reports success. A check prints `ok  ...` / `FAIL ...` lines and calls
`createChecker().finish()` (`tests/harness.js`).

The shipped modules import Shell-only namespaces (`gi://Shell`, `resource:///org/gnome/shell/...`)
that plain gjs cannot load. `importWithStubs(path, { stubs, real })` loads one module with
every import except GLib/Gio/GObject replaced by an inert stub (or the ES module source you
pass), so a check exercises the real function without a running Shell:

```js
const { module } = await importWithStubs('launcherEntry.js', {
  stubs: { 'gi://Shell': 'export default { AppSystem: { get_default: () => ({ lookup_app: () => ({}) }) } };' },
});
```

| Check | Covers |
| --- | --- |
| `launcher_entry_check.js` | Unity LauncherEntry parsing: id normalisation, count/progress clamping, partial updates, unknown apps, sender cleanup |
| `recents_check.js` | folder-stack/recents file list: sort orders, hidden files, counts, missing folder, fan size |
| `stack_model_check.js`, `stack_sources_check.js`, `stack_geometry_check.js`, `stack_panel_check.js` | stacks: date/kind batches, pile layout, the dock group's order, which stacks the settings ask for, recent-app items, popover placement, press handling, persisting a stack option |
| `stack_pile_check.js` | the pile renderer (`apps/stack-pile.js`): PNG output, nothing clipped, missing files fall back to cards |
| `app_grid_pile_selection_check.js`, `app_grid_pile_layout_check.js`, `app_first_seen_check.js` | the apps icon's pile: which apps (counts, pinned/running/helper exclusions, ordering), where the icons lie (deterministic, inside the plate), when an app was first seen installed (upgrades never make it new) |
| `desktop_escape_check.js` | `.desktop` value/Exec escaping, round-tripped through the real keyfile and shell parsers for hostile paths |
| `geometry_check.js` | `isInRect` / `isOverlapRect` / distance helpers behind hit-testing and intellihide |
| `timer_check.js`, `window_tracker_check.js`, `compat_baseline_check.js` | timer hardening, window tracking lifecycle, Shell compatibility layer |

Layout sizing and the separator invariant (#2) ship their checks with the change that
introduces them, as `tests/<name>_check.js`: the runner picks them up with no wiring.

## Visual regression

`tools/visual-shell.sh` boots the same headless nested shell with the extension plus a test-only
helper extension (`tests/visual/helper`, never shipped) that pins five fixture favorites
(`tests/visual/apps`, self-contained SVG icons), waits for the dock to settle and saves the
stage. `tools/visual_compare.py` crops the dock region and compares it with
`tests/visual/golden/dock-default.png`: a pixel differs beyond 12 per RGB channel, the run fails
beyond 0.2% differing pixels and writes `visual-out/diff.png` with the differences in red.

The golden is rendered by llvmpipe inside the `ubuntu:26.04` container, so regenerate it there,
review the image, and commit it with the change that moved the dock:

```sh
tools/smoke-docker.sh visual --update
```

The Show Apps pile is drawn by a separate process that can still be at work when the frame is
taken, so the run sets `app-grid-pile=false` (the pile has `tools/app-grid-pile-shell.sh`).

`tools/visual-shell.sh --shot` saves the whole stage without comparing, for looking at a
scenario with your own eyes: `D2DA_VISUAL_RUNNING=d2da-visual-terminal,d2da-visual-calc` gives
fixture apps a window (running dots), `D2DA_VISUAL_MONITOR=1200x900 D2DA_VISUAL_SCALE=1.5` a
fractional scale, `D2DA_VISUAL_COLOR_SCHEME=prefer-light`, `D2DA_VISUAL_BOUNCE=1` a shot
mid-bounce, `D2DA_VISUAL_FAVORITES` the pinned apps, and `D2DA_SMOKE_SETTINGS` any dock
setting (`autohide-dash=true`, `glass-material=true`, `trash-icon=true downloads-icon=true`).
`tests/visual/sizes` holds a full-bleed and a padded icon for comparing drawn icon sizes.

To provoke a failure on purpose: `D2DA_SMOKE_SETTINGS='icon-size=0.6' tools/smoke-docker.sh visual`.

## Nested shell isolation

Every script that boots a headless nested shell (`visual-shell.sh`, `smoke-shell.sh`, `stacks-shell.sh`,
`app-grid-pile-shell.sh`, and any ad-hoc test) sources `tools/nested-shell-env.sh` and starts the shell through
`nested_shell_start`. Never run `gnome-shell --headless` by hand: `tests/nested_shell_env_test.py` fails when a script does.
The helper exists because a nested shell once crashed and raised an Ubuntu crash dialog (apport) on the real desktop,
with the real `monitors.xml` attached to the report. It guarantees:

- **No core dump, so no apport.** The shell runs with `RLIMIT_CORE = 0`; apport sees the zero limit and writes no report.
  Checked on this machine (`core_pattern` pipes to apport): 16 deliberate shell SIGSEGVs with `ulimit -c 0` left `/var/crash` unchanged.
- **Private XDG dirs.** Config, cache, data, state and runtime dirs are temporary. mutter loads `$XDG_CONFIG_HOME/monitors.xml`,
  so the real one is never read. `GNOME_SHELL_SLOWDOWN` is unset. `smoke-shell.sh` copies the installed extension (with its
  compiled schemas) into the temporary data dir; `D2DA_SMOKE_REAL_DCONF=1` is the one mode that keeps the real config and data
  dirs, and says so.
- **The real desktop is out of reach.** `WAYLAND_DISPLAY`, `DISPLAY`, `XAUTHORITY` and `SSH_AUTH_SOCK` are unset and `HOME` is a
  temporary dir (the app-grid script reads the real usage scores through `$NESTED_SHELL_REAL_HOME`). `nested_shell_session` puts
  session-bus service files in front of the system ones: `org.gnome.Nautilus` is a recording fake (each `MoveURIs`, `CopyURIs`,
  `TrashURIs` call is a line in `$NESTED_SHELL_NAUTILUS_LOG`, no file is touched) and `org.freedesktop.FileManager1` cannot start,
  so file drops can neither open windows on the real screen nor move real files. `FIXTURE_ROOT` is the temporary tree;
  `nested_shell_require_inside PATH...` exits 2 for a path outside it. Drop scenarios may only use fixtures created there.
- **A seat with devices.** A headless shell has no input device, so its seat advertises `capabilities(0)`, and mutter 50.1
  (`libmutter-18 50.1-0ubuntu2.4`) segfaults in `mtk_anonymous_file_open_fd` when a client (Qt does) calls `wl_seat.get_keyboard`.
  `nested_shell_install_fixture` writes a small test-only extension (`seat-devices@hyperdock.test`) that creates a virtual
  keyboard and pointer; `nested_shell_wait_ready` enables it before any client can connect. GTK clients do not trigger the crash.
- **A named crash and one retry.** When the shell dies from SIGSEGV/SIGABRT/SIGBUS/SIGILL/SIGFPE the script prints
  `NESTED SHELL CRASHED ...` with the log tail and the journal lines, and `nested_shell_session` runs the whole script once more.

```sh
. "$(dirname "$0")/nested-shell-env.sh"
[ -z "$NESTED_SHELL_INNER" ] && nested_shell_session "$OUT/bus.log" "$0" "$@"   # re-runs under dbus-run-session
nested_shell_isolate "$WORK"            # WORK=$(mktemp -d)
nested_shell_install_fixture "$WORK/data"
nested_shell_start "$LOG" GSETTINGS_BACKEND=memory D2DA_PROBE=1    # VAR=VALUE go to the shell only; sets SHELL_PID
nested_shell_wait_ready || exit 2       # D-Bus API up, fixture enabled; names a crash
# ... on a "shell died" path: nested_shell_check_crash
```

Measured on this machine (a client that binds `wl_seat` and calls `get_keyboard`, 10 runs each, core dumps off): the old setup
crashed 10/10; isolated XDG dirs without the fixture crashed 3/3; the helper with the fixture crashed 0/10 (seat
capabilities 0 before, 3 after).

## Git hooks

```sh
make hooks            # tools/install-hooks.sh: sets core.hooksPath=.githooks, idempotent
tools/install-hooks.sh --uninstall
```

| Hook | Does |
| --- | --- |
| `pre-commit` | eslint + oxlint on staged `.js`, the unit checks, shellcheck on staged shell, actionlint on staged workflows. A failure blocks the commit. |
| `commit-msg` | Conventional Commits subject (`feat\|fix\|docs\|style\|refactor\|perf\|test\|build\|ci\|chore\|revert`, optional scope) |
| `pre-push` | `make ci-fast` |

A repo-level `core.hooksPath` shadows rig's machine-wide hooks (the secret-scan dispatcher,
the review gate), so each tracked hook ends by handing over to them (`.githooks/chain-global`);
on a machine without them that step is a no-op. `core.hooksPath` is stored in the clone's
shared config, so it applies to every worktree: run `make hooks` from a checkout whose branch
already contains `.githooks`.

## Rig

`rig.yaml` declares the gates: `secret-scan`, `sast`, `dependency-review`, `pr-title-lint`
(vendored by rig into `.github/workflows/` and `ci/`) and the oxlint config. Reconcile with
`rig apply commit --only ci,linters`; check drift with `rig status`. Do not run a bare
`rig apply commit` from a worktree: it also reconciles machine-wide state. The `github` area is
disabled in `rig.yaml` because `origin` of a clone is the upstream project, not the fork.

`make ci` runs semgrep directly (`semgrep scan --config auto --error`) instead of `ci/sast/sast.sh`,
which exits 0 on findings. Findings are fixed or justified inline with `# nosemgrep: <rule> (reason)`.

Not adopted, with the reason:

- **anti-slop** (oxlint plugin): its rules police TypeScript type assertions and `unknown`
  types; there is nothing for them to match in a plain-JS GJS extension. oxlint itself runs
  with its `correctness` rules instead.
- **license-policy**: the repo is GPLv3 and its only dependencies are dev tools that never ship.
- **leftover-grep**: it fails on any added `console.log`, which is the GJS logging idiom here
  (128 uses); `no-debugger` and conflict-marker detection come from oxlint/git.
- **codeql**, **trivy**: semgrep + gitleaks + npm audit cover the surface; add them when the
  dependency tree or the code grows.

## Workflows

| File | Trigger | Does |
| --- | --- | --- |
| `ci.yml` | PR, push to `mac-tahoe`/`main`, called by `release.yml` | `check` (`make ci-fast`) and `smoke` |
| `secret-scan.yml`, `sast.yml` | PR | gitleaks, semgrep (rig-managed) |
| `dependency-review.yml`, `pr-title-lint.yml` | `pull_request_target` | npm audit of the lockfile, PR title lint (rig-managed; run from the base branch) |
| `release.yml` | tag `vMAJOR.MINOR.PATCH` | CI, then the GitHub Release |

Every third-party action is pinned to a commit SHA. The smoke job needs `docker`, which
`ubuntu-latest` has; `tools/smoke-docker.sh` does the same locally (logs in `./smoke-out`).

## Releases and the update channel

See `RELEASES.md` ("Hyperdock releases"): tag, asset and `release.json` naming, and how an
updater (ubuntu-tweaks) follows `releases/latest`.
