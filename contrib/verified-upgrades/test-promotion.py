"""Run the real promotion shell in a disposable tree with simulated services."""

from pathlib import Path
from tempfile import TemporaryDirectory
import socket
import subprocess

source = Path(__file__).with_name("upgrade").read_text()
for case in (
    "blocked",
    "rollback",
    "success",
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
            "opt/executor-v2-beta93-verified/package",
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

        def script(path, body):
            p = root / path
            p.write_text("#!/bin/bash\n" + body + "\n")
            p.chmod(0o700)

        helper = root / "usr/local/lib/executor-gate/cooldown.py"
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
        candidate = "opt/executor-v2-beta93-verified/"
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
systemctl() { echo "$*" >>calls; if [[ $1 == show ]]; then echo "${!#}"; fi; }
flock() { true; }
df() { echo 100000000; }
sha256sum() { shasum -a 256 "$@"; }
readlink() { if [[ $1 == *executor-pair-render* ]]; then echo "$renderer"; else echo "$bin"; fi; }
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
        if case == "invalid":
            flags = ["--critical-security", " "]
        result = subprocess.run(
            ["/bin/bash", d + "/test", "93", *flags],
            cwd=d,
            capture_output=True,
            text=True,
        )
        ok = case in ("success", "critical")
        assert result.returncode == (
            {"cooling": 75, "invalid": 2}.get(case, 0 if ok else 1)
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
            if case != "rollback":
                assert not (root / "root/calls").exists()
            else:
                assert "Rolled back" in result.stderr, result
        print(case, "passed")
