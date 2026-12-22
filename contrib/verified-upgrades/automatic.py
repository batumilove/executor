"""State and drain checks for a single locked promotion. No cookie material."""

import fcntl
import hashlib
import json
import os
import re
import secrets
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

STATE = Path("/var/lib/executor-health")
LABEL = "EXECUTOR_CANDIDATE_LABEL"
POLICY = STATE / "promotion.json"
GUARD = Path("/run/executor-upgrade-guard")
LOCK = Path("/run/executor-upgrade.lock")
CONFIRM = "android-still-paired-and-real-approval-passed"


def require(condition, reason):
    if not condition:
        raise SystemExit("Blocked. " + reason)


def save(path, data):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data) + "\n")
    temp.replace(path)


def policy():
    return json.loads(POLICY.read_text()) if POLICY.exists() else {"mode": "supervised"}


def pid():
    return int(
        subprocess.check_output(
            ["systemctl", "show", "-p", "MainPID", "--value", "executor-v2"]
        )
    )


def running():
    return os.readlink(f"/proc/{pid()}/exe")


def label():
    value = os.environ.get(LABEL, "")
    require(re.fullmatch("[a-z0-9]{0,24}", value), "Invalid candidate label.")
    return value


def labelled():
    found = label()
    return {"label": found} if found else {}


def candidate(v, suffix=None):
    require(re.fullmatch("[1-9][0-9]{0,5}", v), "Invalid beta.")
    if suffix is None:
        suffix = label()
    require(re.fullmatch("[a-z0-9]{0,24}", suffix), "Invalid candidate label.")
    return Path("/opt/executor-v2-beta" + v + "-guarded" + ("-" + suffix if suffix else ""))


def binary(v, suffix=None):
    return str(candidate(v, suffix) / "package/executor")


def manifest(v):
    return hashlib.sha256((candidate(v) / "SHA256SUMS").read_bytes()).hexdigest()


def latest(v):
    meta = json.loads(
        subprocess.check_output(
            [
                "curl",
                "-qfsS",
                "--max-time",
                "20",
                "--proto",
                "=https",
                "https://registry.npmjs.org/executor/beta",
            ]
        )
    )
    require(
        meta["name"] == "executor"
        and meta["version"] == "2.0.0-beta." + v
        and not meta.get("deprecated"),
        "Beta was superseded or withdrawn.",
    )
    require(
        meta["runtimes"]["linux-x64"]
        == (candidate(v) / "provenance").read_text().splitlines()[1],
        "Published archive changed.",
    )


def eligible(v, digest, now, interim=False):
    current = policy()
    if interim:
        require(
            current == {"mode": "paused", "attempt": v, **labelled()},
            "Promotion state changed.",
        )
        require(
            running() == (candidate(v) / "parent").read_text().strip(),
            "Parent changed.",
        )
    else:
        require(
            current["mode"] == "enabled",
            "Supervised upgrade and Android confirmation required, or automation paused.",
        )
    require(now.astimezone(UTC).hour == 0, "Outside 04:00–05:00 Tbilisi.")
    if not interim:
        require(
            running() == binary(current["version"], current.get("label", ""))
            and int(v) > int(current["version"]),
            "Unexpected parent or downgrade.",
        )
    require(
        (STATE / "upgrade-queue").read_text().strip() == v and digest == manifest(v),
        "Queue or reviewed manifest changed.",
    )
    latest(v)


def snapshot(folder, owner, server, timeout=12):
    nonce = secrets.token_hex(16)
    save(folder / "request", {"owner": owner, "nonce": nonce})
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if (folder / "reply").exists():
            reply = json.loads((folder / "reply").read_text())
            if reply["nonce"] == nonce and reply["pid"] == server:
                require(
                    type(reply["active"]) is int and reply["active"] == 0,
                    "Active MCP execution or pending approval.",
                )
                require(
                    reply["count"] > 0
                    and re.fullmatch("[a-f0-9]{64}", reply["digest"]),
                    "No paired dashboards.",
                )
                return reply["digest"]
        time.sleep(0.1)
    raise SystemExit("Blocked. No fresh maintenance acknowledgement.")


def command(args):
    action, *rest = args
    if action == "status" and not rest:
        print("Promotion policy", json.dumps(policy()))
        executable = running()
        active = Path(executable).parent.parent
        print("Running", executable)
        if (active / "SHA256SUMS").is_file():
            print("Running manifest", hashlib.sha256((active / "SHA256SUMS").read_bytes()).hexdigest())
        if (STATE / "upgrade-queue").exists():
            v = (STATE / "upgrade-queue").read_text().strip()
            queued = candidate(v)
            if active != queued and (label() or policy().get("version") != v) and (queued / "SHA256SUMS").is_file():
                print("Queued beta", v, "manifest", manifest(v))
        return
    if action == "disable" and not rest:
        save(POLICY, {"mode": "paused"})
        return
    if action == "confirm":
        v, statement = rest
        current = policy()
        suffix = current.get("label", "")
        saved = {"label": suffix} if suffix else {}
        require(
            statement == CONFIRM
            and current == {"mode": "awaiting-phone", "version": v, **saved}
            and running() == binary(v, suffix),
            "Confirm the running supervised release after the phone test.",
        )
        subprocess.run(
            [
                "logger",
                "--socket-errors=on",
                "-t",
                "executor-upgrade",
                "--",
                "Android pairing and approval confirmed for beta." + v,
            ],
            check=True,
        )
        save(POLICY, {"mode": "enabled", "version": v, **saved})
        return
    # The following transitions belong only to the shell holding fd 9.
    require(os.path.samestat(os.fstat(9), LOCK.stat()), "Upgrade lock missing.")
    fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
    v, kind, *extra = rest
    require(kind in ("manual", "auto"), "Unknown mode.")
    candidate(v)
    if action in ("check", "recheck") and kind == "auto":
        (digest,) = extra
        eligible(v, digest, datetime.now(UTC), action == "recheck")
    elif action == "drain":
        GUARD.mkdir(mode=0o700, exist_ok=True)
        server = pid()
        digest = snapshot(GUARD, os.getppid(), server, 90 if extra else 12)
        require(server == pid(), "Server changed during drain.")
        if extra:
            require(
                (extra == ["interim"] or running() == binary(v))
                and ((kind == "manual" and not label()) or digest == (GUARD / "before").read_text()),
                "Dashboard sessions changed.",
            )
        elif kind == "auto" or label():
            (GUARD / "before").write_text(digest)
    elif action == "begin":
        if kind == "auto":
            (digest,) = extra
            eligible(v, digest, datetime.now(UTC))
        save(POLICY, {"mode": "paused", "attempt": v, **labelled()})
    elif action == "finish":
        require(
            policy() == {"mode": "paused", "attempt": v, **labelled()}
            and running() == binary(v),
            "Promotion state changed.",
        )
        save(
            POLICY,
            {
                "mode": "enabled" if kind == "auto" else "awaiting-phone",
                "version": v,
                **labelled(),
            },
        )
    else:
        raise SystemExit(2)


if __name__ == "__main__":
    os.umask(0o077)
    args = sys.argv[1:]
    if args and args[0] in ("confirm", "disable"):
        lock = LOCK.open("a")
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    command(args)
