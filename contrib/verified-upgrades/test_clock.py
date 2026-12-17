"""Deterministic clock, registry and journal for the promotion fixture."""

from datetime import datetime
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

import cooldown


class Frozen(datetime):
    @classmethod
    def now(cls, tz):
        return cls(2026, 12, 20, 10, tzinfo=tz)


def simulate(case):
    version = "2.0.0-beta.93"
    stamp = "2026-12-17T10:00:00.000Z"
    if case in ("critical", "cooling", "critical-blocked", "audit-failed"):
        stamp = "2026-12-17T10:00:00.001Z"
    if case == "future":
        stamp = "2026-12-21T10:00:00.000Z"
    if case == "malformed":
        stamp = "not a date"
    metadata = {
        "name": "executor",
        "versions": {version: {"version": version}},
        "time": {} if case == "unknown" else {version: stamp},
    }

    def audit(args, check):
        assert (
            check
            and args[0] == "logger"
            and version in args[-1]
            and sys.argv[3] in args[-1]
        )
        if case == "audit-failed":
            raise OSError("audit unavailable")
        Path("audit").touch()

    with (
        patch.object(cooldown, "datetime", Frozen),
        patch.object(subprocess, "check_output", return_value=json.dumps(metadata)),
        patch.object(subprocess, "run", audit),
    ):
        sys.exit(cooldown.main(sys.argv[1:]))
