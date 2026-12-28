"""Run the real promotion shell in a disposable tree with simulated services."""

import json
import os
import socket
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

source = Path(__file__).with_name("upgrade").read_text()
clean_env = os.environ.copy()
clean_env.pop("EXECUTOR_CANDIDATE_LABEL", None)
for case in (
    "auto",
    "busy",
    "late",
    "supervised",
    "unconfirmed",
    "superseded",
    "lost",
    "stale",
    "emergency-auto",
    "blocked",
    "rollback",
    "success",
    "labelled",
    "labelled-running",
    "labelled-busy",
    "labelled-interim",
    "cooling",
    "critical",
    "critical-blocked",
    "unknown",
    "future",
    "malformed",
    "invalid",
    "audit-failed",
):
    with TemporaryDirectory() as d, socket.socket(socket.AF_UNIX) as sock:
        root = Path(d)
        for folder in (
            "run/executor-gate",
            "root/.executor-v2",
            "etc/systemd/system/executor-v2.service.d",
            "opt/executor-v2-beta93-guarded" + ("-preview" if case.startswith("labelled") else "") + "/package",
            "usr/local/lib/executor-gate",
        ):
            (root / folder).mkdir(parents=True)
        sock.bind(d + "/run/executor-gate/mcp.sock")
        conf = root / "etc/systemd/system/executor-v2.service.d"
        legacy = conf / "zz-rolling.conf"
        legacy.write_text("rolling")
        runtime = conf / "runtime.conf"
        runtime.write_text("original")
        renderer = conf.parent / "executor-pair-render.service.d/verified.conf"
        data = root / "root/.executor-v2/test"
        data.write_text("paired")

        def script(path, body, root=root):
            p = root / path
            p.write_text("#!/bin/bash\n" + body + "\n")
            p.chmod(0o700)

        helper = root / "usr/local/lib/executor-gate/cooldown.py"
        automatic = case in (
            "auto",
            "busy",
            "late",
            "supervised",
            "unconfirmed",
            "superseded",
            "lost",
            "stale",
            "emergency-auto",
        )
        policy = root / "root/promotion.json"
        if automatic and case != "supervised":
            policy.write_text(
                json.dumps(
                    {
                        "mode": "awaiting-phone"
                        if case == "unconfirmed"
                        else "enabled",
                        "version": "92",
                    }
                )
            )
        candidate = "opt/executor-v2-beta93-guarded" + ("-preview" if case.startswith("labelled") else "") + "/"
        (root / "root/upgrade-queue").write_text("93")
        (root / candidate / "parent").write_text(
            str(root.resolve() / "opt/executor-v2-beta92-guarded/package/executor")
        )
        (root / candidate / "provenance").write_text("source\narchive\n")
        helper.with_name("automatic.py").write_text(
            "import sys\nsys.dont_write_bytecode = True\n"
            + f"sys.path.insert(0, {str(Path(__file__).resolve().parent)!r})\n"
            + f"from test_policy import simulate\nsimulate({case!r})\n"
        )
        helper.write_text(
            "import sys\nsys.dont_write_bytecode = True\n"
            + f"sys.path.insert(0, {str(Path(__file__).resolve().parent)!r})\n"
            + f"from test_clock import simulate\nsimulate({case!r})\n"
        )
        for name in ("stage-beta", "gate", "monitor", "runtime-check", "restore-test"):
            script(
                "usr/local/lib/executor-gate/" + name,
                "exit 1"
                if name == "gate" and case in ("blocked", "critical-blocked")
                else "exit 0",
            )
        script(candidate + "package/executor", "echo executor v2.0.0-beta.93")
        script(candidate + "render", "exit 0")
        body = source
        for prefix in (
            "/etc/systemd/",
            "/opt/executor-",
            "/usr/local/lib/",
            "/root",
            "/run/",
        ):
            body = body.replace(prefix, d + prefix)
        # Prefixes containing /root or /run can occur in already rewritten paths.
        body = body.replace(d + d, d)
        mocks = r"""
systemctl() { if [[ $1 != show ]]; then echo "$*" >>calls; fi; if [[ $1 == show ]]; then echo "${!#}"; fi; }
flock() { true; }
df() { echo 100000000; }
sha256sum() { shasum -a 256 "$@"; }
readlink() {
    if [[ $1 == *executor-pair-render* ]]; then echo "$renderer"
    elif [[ $CASE == labelled-running ]] || { [[ -f calls ]] && grep -q 'start executor-v2' calls; }; then echo "$bin"
    else echo old
    fi
}
curl() { if [[ $CASE == rollback ]]; then echo changed >.executor-v2/test; return 1; fi; echo pair-fallback; }
"""
        body = body.replace(
            "set -euo pipefail", "set -euo pipefail\nCASE=" + case + "\n" + mocks
        )
        script("test", body)
        flags = []
        if case in (
            "critical",
            "critical-blocked",
            "audit-failed",
            "unknown",
            "future",
            "malformed",
        ):
            flags = [
                "--critical-security",
                "Critical advisory requires immediate update",
            ]
        if automatic:
            flags = ["--automatic", ("b" if case == "stale" else "a") * 64]
            if case == "emergency-auto":
                flags.extend(["--critical-security", "Must never work"])
        if case == "invalid":
            flags = ["--critical-security", " "]
        result = subprocess.run(
            ["/bin/bash", d + "/test", "93", *flags],
            check=False,
            cwd=d,
            capture_output=True,
            text=True,
            env=dict(clean_env, EXECUTOR_CANDIDATE_LABEL="preview") if case.startswith("labelled") else clean_env,
        )
        ok = case in ("success", "critical", "auto", "labelled")
        assert result.returncode == (
            {"cooling": 75, "invalid": 2, "emergency-auto": 2}.get(case, 0 if ok else 1)
        ), result
        assert (root / "root/audit").exists() == (
            case in ("critical", "critical-blocked")
        )
        assert data.read_text() == "paired"
        if ok:
            assert (
                not legacy.exists()
                and candidate in runtime.read_text()
                and candidate in renderer.read_text()
            )
        else:
            assert (
                legacy.read_text() == "rolling"
                and runtime.read_text() == "original"
                and not renderer.exists()
            )
            if case == "labelled-interim":
                assert (root / "root/calls").read_text().count("stop executor-v2") == 1
            elif case not in ("rollback", "lost"):
                assert not (root / "root/calls").exists()
                if case == "labelled-running":
                    assert not list((root / "root").glob("executor-release-*"))
                    assert not policy.exists()
            else:
                assert "Rolled back" in result.stderr, result
        if ok:
            assert json.loads(policy.read_text()) == {
                "mode": "enabled" if automatic else "awaiting-phone",
                "version": "93",
                **({"label": "preview"} if case.startswith("labelled") else {}),
            }
        if case in ("rollback", "lost"):
            assert json.loads(policy.read_text())["mode"] == "paused"
        assert not (root / "run/executor-upgrade-guard/request").exists()
        print(case, "passed")
