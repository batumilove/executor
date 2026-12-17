# Executor Local sign-in renderer

This small Go service applies a nonblocking stylesheet to the anonymous sign-in page in [Executor 2.0.0-beta.90](https://github.com/UsefulSoftwareCo/executor/tree/07ab1f2d626df7b50364bfeb7e40d2f4fd456ed2). It adds minimal inline styling while the full stylesheet loads. This addresses a blank screen caused by a delayed stylesheet. A delay before the HTML arrives can still leave a blank screen.

## Scope

Caddy sends only anonymous GET requests to the root with an empty query or a numeric mobile parameter to the renderer. It skips requests bearing cookies, Authorization or Upgrade headers. The renderer requests a fresh anonymous page from the local backend without forwarding any browser headers or query parameters. It changes exactly one pinned stylesheet tag. Different releases, unfamiliar markup and backend failures fall back to the original route. Browser pairing, sessions and approvals remain with Executor.

## Verification

Run `go test ./...` and `go vet ./...` with Go 1.19 or newer. The ten cases include release drift, malformed pages, large responses and request isolation.

For the browser fixture, run `./lab/run.sh` on Apple Silicon macOS with npm, Python 3 and curl. It downloads the pinned release into an isolated, ignored directory. Open http://127.0.0.1:49318/test in a single browser tab. The six cases use the release's actual page and scripts, the replacement tag from main.go, a synthetic fragment and a fixed 401 response. The fixture never forwards pairing data. Ctrl+C stops it. Do not paste live links into the fixture.

For a separate positive control while the lab is running, use `./lab/local.sh service pair` and open its one-use URL privately in a disposable browser. This targets the clean local Executor on port 49317. The control tests the real pairing protocol independently from the rendering fixture. Check that the dashboard survives reload, then sign out. Keep the runtime directory private.

See [test results](lab/results.json) for the measured runs. The browser used a Pixel 7 viewport in Chromium. These tests cannot establish the network behavior of a physical phone.

## Deployment

The sample units assume Linux with systemd, a root Caddy service, and Executor on loopback port 4312. Build with `CGO_ENABLED=0 go build -trimpath -o render .` on the target architecture. Install the binary at the path in the service unit. Install both units from deploy into /etc/systemd/system, run `systemctl daemon-reload`, then enable and start the socket and service.

Import deploy/landing.caddy inside the relevant site alongside its existing catch-all route. Keep the original proxy to Executor in place. Validate the candidate configuration in the service environment, then reload Caddy. Check that anonymous requests show the pair-fallback style and a request with a harmless test cookie uses the original page. Confirm the original page remains available with the renderer offline.

To roll back, remove the import and reload Caddy before disabling the socket and service. Review the version and stylesheet guards and rerun the browser fixture on each upgrade.

## Managed beta upgrades

On hosts using [verified upgrades](../verified-upgrades/README.md), keep the Caddy route and socket in place during a release switch. The build worker copies the renderer source into a disposable directory. The [renderer build script](../verified-upgrades/renderer) requires exactly one nonempty `globals-*.css` asset, pins its name and the candidate version, runs Go tests and vet, then cross-compiles for Linux amd64. A changed asset layout needs review before promotion. Keep the exact match and the original proxy fallback.

The [isolated browser check](../verified-upgrades/verify-browser.py) pairs a test browser on the previous release, verifies renewal on the candidate, checks the fallback markup and referenced assets, then tests a second pairing, restart and logout. It uses disposable data. During promotion the gate switches the renderer and server together and checks the executable paths and live renderer socket. A failed switch attempts to restore the previous configuration and data.

For the first supervised upgrade, reopen the existing Android Chrome profile without pairing again and verify a real user-approved request before enabling unattended upgrades. A successful anonymous page load alone cannot establish session continuity.
