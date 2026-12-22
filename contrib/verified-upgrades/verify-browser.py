import contextlib
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from automatic import snapshot

archives = {
    p.name: p.read_bytes() for p in (Path(sys.argv[2]) / "mirror").glob("apps-*.tgz")
}


class Framework(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/apps":
            versions = {}
            for name in archives:
                version = name[5:-4]
                versions[version] = {
                    "name": "apps",
                    "version": version,
                    "dist": {"tarball": registry + "/" + name},
                }
            data = json.dumps({"name": "apps", "versions": versions}).encode()
        elif self.path[1:] in archives:
            data = archives[self.path[1:]]
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


mirror = ThreadingHTTPServer(("127.0.0.1", 0), Framework)
registry = f"http://127.0.0.1:{mirror.server_port}"
threading.Thread(target=mirror.serve_forever, daemon=True).start()


if not __debug__:
    raise SystemExit("assertions required")
old, root, v = sys.argv[1:]
new = root + "/package/executor"
origin = "https://example.invalid"
with tempfile.TemporaryDirectory(prefix="rolling-smoke-") as d:
    port = 4312
    env = {
        "EXECUTOR_NPM_REGISTRY": registry,
        "EXECUTOR_CATALOG_URL": "off",
        "EXECUTOR_DISABLE_ANALYTICS": "1",
        "PATH": "/usr/bin:/bin",
        "HOME": d,
        "EXECUTOR_UPGRADE_GUARD": d,
        "EXECUTOR_PORT": str(port),
        "EXECUTOR_DATA_DIR": d + "/data",
        "EXECUTOR_KEY_STORAGE": "file",
        "EXECUTOR_NO_UPDATE_CHECK": "1",
        "EXECUTOR_BROWSER_ORIGIN": origin,
    }
    base = "http://127.0.0.1:" + str(port)

    def call(path, method="GET", cookie="", body=None):
        h = {"Origin": origin, "content-type": "application/json", "Cookie": cookie}
        with urllib.request.urlopen(
            urllib.request.Request(
                base + path,
                headers=h,
                data=json.dumps(body).encode() if body else None,
                method=method,
            ),
            timeout=30,
        ) as r:
            return json.load(r)["authenticated"], r.headers.get("Set-Cookie", "")

    @contextlib.contextmanager
    def serve(binary):
        print("Starting", binary, flush=True)
        p = subprocess.Popen(
            [binary, "serve"],
            cwd=d,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            for i in range(150):
                assert p.poll() is None, "service stopped"
                try:
                    with urllib.request.urlopen(base + "/", timeout=45) as r:
                        html = r.read()
                        assert b"Open Executor locally" in html
                        if binary == new:
                            assert r.headers["Executor-Build"] == "2.0.0-beta." + v
                            assets = root + "/package/apps/local/web/dist/client/assets/"
                            for path in set(
                                re.findall(rb'"/assets/([a-zA-Z0-9_.-]+[.](?:css|js))"', html)
                            ):
                                assert os.path.isfile(assets + path.decode()), path
                                with urllib.request.urlopen(
                                    base + "/assets/" + path.decode(), timeout=30
                                ) as asset:
                                    assert asset.status == 200 and asset.read()
                    break
                except (urllib.error.URLError, TimeoutError):
                    time.sleep(0.2)
            assert call("/auth/session") == (False, "")
            yield p.pid
        finally:
            p.terminate()
            p.wait(timeout=18)

    def pair(binary, days):
        result = subprocess.run(
            [binary, "service", "pair"],
            cwd=d,
            env=env,
            capture_output=True,
            timeout=10,
            check=True,
        )
        token = re.search(rb"#pair=([a-f0-9]{64})", result.stdout + result.stderr)[
            1
        ].decode()
        ok, header = call("/auth/exchange", "POST", body={"token": token})
        assert ok and "max-age=" + str(days * 86400) in header.lower()
        return header.split(";")[0]

    with serve(old):
        c = pair(old, 90)
        print("Running release paired in an empty lab", flush=True)
    with serve(new) as pid:
        guard = Path(d)
        first = snapshot(guard, os.getpid(), pid)
        (guard / "request").unlink()
        ok, header = call("/auth/session", cookie=c)
        assert ok and header.split(";")[0] == c
        assert all(
            k in header.lower()
            for k in [
                "max-age=7776000",
                "secure",
                "httponly",
                "samesite=strict",
                "path=/",
            ]
        )
        print("Existing pairing renewed with 90-day secure cookie", flush=True)
        # Systemd passes the renderer a listening descriptor at fd 3.
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            renderer = subprocess.Popen(
                [
                    sys.executable,
                    "-c",
                    "import os,sys;os.dup2(int(sys.argv[1]),3);os.execl(sys.argv[2],sys.argv[2])",
                    str(listener.fileno()),
                    root + "/render",
                ],
                env={"LISTEN_FDS": "1"},
                pass_fds=(listener.fileno(),),
            )
            try:
                with urllib.request.urlopen(
                    f"http://127.0.0.1:{listener.getsockname()[1]}/?mobile=2132",
                    timeout=12,
                ) as r:
                    html = r.read()
                    assert b"pair-fallback" in html and b'media="print"' in html
                    for path in set(
                        re.findall(rb'"/assets/([a-zA-Z0-9_.-]+[.](?:css|js))"', html)
                    ):
                        assert os.path.isfile(
                            root
                            + "/package/apps/local/web/dist/client/assets/"
                            + path.decode()
                        )
            finally:
                renderer.terminate()
                renderer.wait(timeout=5)
        c2 = pair(new, 90)
        print("New pairing issued for 90 days", flush=True)
        both = snapshot(guard, os.getpid(), pid)
        assert first != both
        (guard / "request").unlink()
    with serve(new) as pid:
        assert snapshot(guard, os.getpid(), pid) == both
        (guard / "request").unlink()
        print(
            "Maintenance acknowledgement and dashboard inventory survived restart",
            flush=True,
        )
        for cookie in [c, c2]:
            assert call("/auth/session", cookie=cookie)[0]
            assert not call("/auth/session", "DELETE", cookie)[0]
            assert call("/auth/session", cookie=cookie) == (False, "")
        print("Restart, logout and revoked cookie checks passed")
