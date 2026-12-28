"""Run the real candidate verification in a disposable tree with simulated services."""

import gzip
import hashlib
import io
import os
import struct
import subprocess
import tarfile
from pathlib import Path
from tempfile import TemporaryDirectory

source = Path(__file__).with_name("gate").read_text()
clean_env = os.environ.copy()
clean_env.pop("EXECUTOR_CANDIDATE_LABEL", None)
commit = "a" * 40
assets = {"new-chunk-AbCdEf12.js": b"new", "globals-NewCss01.css": b"css", "shared-Shared01.js": b"s"}
executor = b'#!/bin/bash\necho executor v2.0.0-beta.93\n# "/assets/new-chunk-AbCdEf12.js" "/assets/globals-NewCss01.css" /assets/shared-Shared01.js'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def tgz(files):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz", format=tarfile.USTAR_FORMAT) as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o755 if name.endswith("executor") else 0o644
            tar.addfile(info, io.BytesIO(data))
    return out.getvalue()


def submission(files):
    out = io.BytesIO()
    for data in files:
        out.write(struct.pack(">I", len(data)))
        out.write(data)
    return gzip.compress(out.getvalue())


stock = {
    "package/executor": b"#!/bin/bash\necho executor v2.0.0-beta.93\n",
    "package/package.json": b'{"name":"executor","version":"2.0.0-beta.93-linux-x64"}',
    "package/apps/local/web/dist/client/favicon.png": b"stock",
    "package/apps/local/web/dist/client/assets/stock-StockSto.js": b"stock",
}
release = tgz(stock)
render = b"#!/bin/bash\nexit 0\n"


def snapshot(folder):
    return {p.relative_to(folder): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


def run(case, web, digest=None, legacy=False, label=None, same_beta=False):
    with TemporaryDirectory() as d:
        root = Path(d)
        for folder in (
            "run",
            "opt/executor-v2-beta92-guarded/package",
            "usr/local/lib/executor-gate",
        ):
            (root / folder).mkdir(parents=True)
        (root / "opt/executor-v2-beta93").mkdir()
        (root / "opt/executor-v2-beta93/runtime.tgz").write_bytes(release)
        parent = root / "opt/executor-v2-beta92-guarded/package/executor"
        parent.write_text("running")
        original = root / "opt/executor-v2-beta93-guarded"
        if same_beta:
            assert label
            (original / "package").mkdir(parents=True)
            (original / "parent").write_text(str(parent) + "\n")
            (original / "version").write_text("2.0.0-beta.93\n")
            parent = original / "package/executor"
            parent.write_bytes(stock["package/executor"])
            (original / "SHA256SUMS").write_text(f"{sha(parent.read_bytes())}  package/executor\n")
            before = snapshot(original)
        body = source
        for prefix in ("/opt/executor-", "/var/lib/executor-health", "/usr/local/lib/executor-gate", "/run/"):
            body = body.replace(prefix, d + prefix)
        body = body.replace(d + d, d)
        mocks = r"""
systemctl() { echo 4242; }
readlink() { echo "$RUNNING"; }
flock() { true; }
df() { echo 100000000; }
logger() { true; }
node() { return 0; }
systemd-run() { return 0; }
python3() { if [[ $1 == cache-apps.py ]]; then return 0; fi; command python3 "$@"; }
mv() { local t=0 args=(); for a in "$@"; do [[ $a == -T ]] && t=1 || args+=("$a"); done; command mv "${args[@]}"; }
sha256sum() { local args=(); for a in "$@"; do [[ $a == --quiet ]] || args+=("$a"); done; if command -v sha256sum >/dev/null; then command sha256sum "${args[@]}"; else shasum -a 256 "${args[@]}"; fi; }
RUNNING=<parent>
"""
        body = body.replace("set -euo pipefail", "set -euo pipefail\n" + mocks.replace("<parent>", str(parent)))
        gate = root / "usr/local/lib/executor-gate/gate"
        gate.write_text(body)
        gate.chmod(0o700)
        dest = root / ("opt/executor-v2-beta93-guarded" + ("-" + label if label else ""))
        args = [str(gate), "verify", "93", commit, sha(release), sha(executor), sha(render)]
        args += [digest or sha(web)] if not legacy else []
        args += [label] if label else []
        env = dict(clean_env, EXECUTOR_CANDIDATE_LABEL=label) if label else clean_env
        result = subprocess.run(
            args,
            input=submission([executor, render, web] if not legacy else [executor, render]),
            capture_output=True,
            env=env,
        )
        result.stderr = result.stderr.decode()
        if same_beta:
            assert snapshot(original) == before, case
        accepted = case in ("accepted", "labelled", "labelled-rebuild")
        assert (dest.exists()) == accepted, (case, result.returncode, result.stderr)
        assert not list((root / "opt").glob("executor-verify.*")), case
        if not accepted:
            assert result.returncode != 0, case
            return
        assert result.returncode == 0, result.stderr
        client = dest / "package/apps/local/web/dist/client"
        assert (client / "favicon.png").read_bytes() == b"new"
        for name, data in assets.items():
            assert (client / "assets" / name).read_bytes() == data
        assert not (client / "assets/stock-StockSto.js").exists()
        assert not (dest / "web.tgz").exists() and not (dest / "referenced").exists()
        assert (dest / "provenance").read_text().splitlines() == [
            commit,
            sha(release),
            sha(executor),
            sha(render),
            sha(web),
        ]
        manifest = (dest / "SHA256SUMS").read_text()
        for name in assets:
            line = f"{sha(assets[name])}  package/apps/local/web/dist/client/assets/{name}"
            assert line in manifest, line
        assert "package/apps/local/web/dist/client/assets/stock-" not in manifest
        assert (dest / "parent").read_text() == str(parent) + "\n"
        assert (dest / "version").read_text() == "2.0.0-beta.93\n"
        status = root / "var/lib/executor-health/upgrade-status"
        assert status.read_text() == "beta.93 verified for review\n"
        checked = subprocess.run([str(gate), "check", "93"], capture_output=True, text=True, env=env)
        assert checked.returncode == 0 and "Source " + commit in checked.stdout, checked.stderr
        assert subprocess.run([str(gate), "status", "93"], capture_output=True, text=True, env=env).stdout.endswith("verified\n")
        def unlabelled(*args):
            return subprocess.run(
                [str(gate), *args], capture_output=True, text=True, check=True, env=clean_env
            ).stdout

        expected = "staged\n" if label and not same_beta else "verified\n"
        assert unlabelled("status", "93").endswith(expected), case
        if label:
            (status.parent / "upgrade-queue").write_text("93\n")
            assert unlabelled("pending") == ("" if same_beta else "93\n"), case
            gate.write_text(body.replace(f"RUNNING={parent}", f"RUNNING={dest}/package/executor"))
            assert unlabelled("status", "93").endswith("verified\n"), case
            assert "Source " + commit in unlabelled("check", "93"), case
            assert unlabelled("pending") == "", case
            assert subprocess.run([str(gate), "promote-check", "93"], env=env, capture_output=True).returncode != 0
            if same_beta:
                assert snapshot(original) == before, case
        print(case, "passed")


full = {"client/favicon.png": b"new", **{"client/assets/" + k: v for k, v in assets.items()}}
run("accepted", tgz(full))
run("missing-asset", tgz({k: v for k, v in full.items() if "new-chunk" not in k}))
run("no-assets-directory", tgz({"client/favicon.png": b"new", "client/index.html": b"x"}))
run("apple-double", tgz({**full, "client/._favicon.png": b"x"}))
run("invalid-path", tgz({**full, "client/../other": b"x"}))
run("wrong-web-digest", tgz(full), digest="b" * 64)
run("two-file-submission", tgz(full), legacy=True)
run("labelled", tgz(full), label="preview")
run("labelled-rebuild", tgz(full), label="preview", same_beta=True)
run("rejected-label", tgz(full), label="Preview")
run("rejected-digest-label", tgz(full), label="preview", digest="b" * 64, same_beta=True)
print("Candidate verification: digests, browser assets, referenced assets, manifest and rejection passed")
