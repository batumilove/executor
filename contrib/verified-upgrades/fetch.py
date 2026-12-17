"""Bound each transfer so slow release downloads can resume at chunk boundaries."""

import concurrent.futures
import pathlib
import re
import subprocess
import sys

url = sys.argv[1]
curl = [
    "curl",
    "-qfsSL",
    "--proto",
    "=https",
    "--proto-redir",
    "=https",
    "--retry",
    "2",
    "--max-time",
    "240",
]
headers = subprocess.check_output(curl + ["-I", url]).decode()
size = int(re.findall(r"(?im)^content-length: *(\d+)", headers)[-1])
if not 0 < size <= 536870912:
    raise ValueError("unexpected archive size")
chunk = 4000000


def fetch(start):
    end = min(start + chunk, size)
    path = pathlib.Path(f"chunk-{start}")
    subprocess.run(
        curl
        + [
            "--range",
            f"{start}-{end - 1}",
            "--max-filesize",
            str(chunk),
            "-o",
            str(path),
            url,
        ],
        check=True,
    )
    if path.stat().st_size != end - start:
        raise ValueError("incomplete range")
    return path


with (
    concurrent.futures.ThreadPoolExecutor(6) as pool,
    open("runtime.tgz", "xb") as archive,
):
    for path in pool.map(fetch, range(0, size, chunk)):
        archive.write(path.read_bytes())
        path.unlink()
