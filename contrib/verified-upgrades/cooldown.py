"""Determine promotion eligibility from the exact npm release's UTC timestamp."""

import json
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone

HOLD = 75


def deadline(metadata, version, now):
    stamp = metadata["time"][version]
    if (
        metadata["name"] != "executor"
        or metadata["versions"][version]["version"] != version
    ):
        raise ValueError("release mismatch")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z", stamp):
        raise ValueError("invalid publication timestamp")
    published = datetime.fromisoformat(stamp[:-1] + "+00:00")
    if published > now:
        raise ValueError("future publication timestamp")
    return published + timedelta(hours=72)


def main(args):
    if len(args) not in (1, 3) or not re.fullmatch(r"[1-9][0-9]{0,5}", args[0]):
        return 2
    override = len(args) == 3
    if override and (
        args[1] != "--critical-security"
        or not args[2].isprintable()
        or not 12 <= len(args[2].strip()) <= 240
        or len(args[2]) > 240
    ):
        print(
            "Use --critical-security with a 12–240 character single-line justification.",
            file=sys.stderr,
        )
        return 2
    version = "2.0.0-beta." + args[0]
    try:
        data = subprocess.check_output(
            [
                "curl",
                "-qfsS",
                "--max-time",
                "25",
                "--proto",
                "=https",
                "https://registry.npmjs.org/executor",
            ]
        )
        now = datetime.now(timezone.utc)
        until = deadline(json.loads(data), version, now)
    except (
        OSError,
        subprocess.SubprocessError,
        ValueError,
        OverflowError,
        TypeError,
        KeyError,
    ):
        print(
            f"Blocked {version}. Cannot verify npm publication time.", file=sys.stderr
        )
        return 1
    when = until.isoformat().replace("+00:00", "Z")
    if now >= until:
        print(f"{version} cleared the 72-hour hold at {when}.")
        return 0
    if not override:
        print(f"{version} on hold until {when}.")
        return HOLD
    message = f"Critical security cooldown override requested for {version}, normal eligibility {when}, reason={args[2].strip()}"
    subprocess.run(
        [
            "logger",
            "--socket-errors=on",
            "-p",
            "authpriv.warning",
            "-t",
            "executor-upgrade",
            "--",
            message,
        ],
        check=True,
    )
    print(f"{version} critical security override logged. All other checks still apply.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
