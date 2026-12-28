"""Promotion fixture. Only system boundaries are simulated."""

import os
import sys
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

import automatic as a


class Clock(datetime):
    @classmethod
    def now(cls, tz):
        return cls(2026, 12, 25, 1 if case == "late" else 0, tzinfo=UTC)


def simulate(name):
    global case
    case = name
    root = Path.cwd().parent
    a.STATE = root / "root"
    a.POLICY = a.STATE / "promotion.json"
    a.GUARD = root / "run/executor-upgrade-guard"
    a.LOCK = root / "run/executor-upgrade.lock"
    a.datetime = Clock
    a.pid = lambda: 12
    candidate = a.candidate
    a.candidate = lambda v, suffix=None: root / candidate(v, suffix).relative_to("/")
    a.running = lambda: a.binary(
        "93" if sys.argv[1] == "finish" or sys.argv[-1] == "after" else "92"
    )
    a.manifest = lambda v: "a" * 64

    def registry(*args, **kwargs):
        return a.json.dumps(
            {
                "name": "executor",
                "version": "2.0.0-beta." + ("94" if case == "superseded" else "93"),
                "runtimes": {"linux-x64": "archive"},
            }
        )

    def reply(delay):
        nonce = a.json.loads((a.GUARD / "request").read_text())["nonce"]
        digest = "b" if case == "lost" and sys.argv[-1] == "after" else "a"
        a.save(
            a.GUARD / "reply",
            {
                "nonce": nonce,
                "pid": 12,
                "count": 1,
                "active": int(case in ("busy", "labelled-busy") or (case == "labelled-interim" and sys.argv[-1] == "interim")),
                "digest": digest * 64,
            },
        )

    with (
        patch.object(a.subprocess, "check_output", registry),
        patch.object(a.time, "sleep", reply),
    ):
        a.command(sys.argv[1:])


if __name__ == "__main__":
    from tempfile import TemporaryDirectory

    os.environ.pop(a.LABEL, None)
    with TemporaryDirectory() as tmp, patch.object(a.subprocess, "run") as audit:
        a.POLICY = Path(tmp) / "policy"
        a.running = lambda: a.binary("93", "")

        def confirm(v="93", statement=a.CONFIRM):
            a.command(["confirm", v, statement])

        def blocked(*args):
            try:
                confirm(*args)
            except SystemExit:
                return
            raise AssertionError("Unexpected activation")

        blocked()
        a.save(a.POLICY, {"mode": "awaiting-phone", "version": "93"})
        blocked("92")
        blocked("93", "")
        audit.assert_not_called()
        confirm()
        audit.assert_called_once()
        assert a.policy() == {"mode": "enabled", "version": "93"}
        a.save(a.POLICY, {"mode": "awaiting-phone", "version": "93", "label": "preview"})
        blocked()
        a.running = lambda: a.binary("93", "preview")
        confirm()
        assert a.policy() == {"mode": "enabled", "version": "93", "label": "preview"}
        assert a.binary("94") == "/opt/executor-v2-beta94-guarded/package/executor"
        a.command(["disable"])
        assert a.policy() == {"mode": "paused"}
        blocked()
        print("Supervision, version binding, confirmation and pause passed")
