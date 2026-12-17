"""Prepare the two releases' npm framework archives for offline smoke tests."""

import base64
import hashlib
import json
import pathlib
import re
import sys
import urllib.request

old, new, directory = map(pathlib.Path, sys.argv[1:])
for binary in (old, new):
    manifest = binary.parent / "runtime/node_modules/apps/package.json"
    version = json.loads(manifest.read_bytes())["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-beta\.[0-9]+)?", version):
        raise ValueError("unknown framework version")
    target = directory / f"apps-{version}.tgz"
    if target.exists():
        continue
    base = "https://registry.npmjs.org/apps/"
    with urllib.request.urlopen(base + version, timeout=30) as response:
        integrity = json.load(response)["dist"]["integrity"]
    with urllib.request.urlopen(base + "-/" + target.name, timeout=60) as response:
        data = response.read(32000000)
    if (
        "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()
        != integrity
    ):
        raise ValueError("framework integrity mismatch")
    target.write_bytes(data)
    target.chmod(0o644)
