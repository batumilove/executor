# Verified Executor beta upgrades

The maintenance branch carries both the [mobile renderer](../executor-pair-render/README.md) and [rolling dashboard sessions](../../apps/local/server/README.md#local-dashboard). The Linux host stages releases. A separate Apple Silicon Mac builds candidates. The first production upgrade requires supervision. Later upgrades can run unattended after an operator confirms Android continuity.

## Daily path

1. The existing Linux check-update timer compares the running binary with npm's beta tag. It downloads the Linux x64 release in bounded HTTPS ranges and checks the reassembled SHA-256 against npm before extraction. Only a complete stage enters the queue.
2. The unprivileged Mac worker polls the queue daily. It clones the exact upstream release tag, checks the package version and Bun runtime pins, then applies the session code and tests from the history between commits `343a3bee0` and `b262ad176`. The worker also applies `maintenance.patch` for MCP admission control and a private dashboard session check. A conflict stops the build. Install with a frozen lockfile and lifecycle scripts disabled precedes a loopback-only build and targeted Vitest run. The compiler uses the release's own executable as its runtime. The renderer is rebuilt and tested against the exact new release and CSS asset.
3. The server rechecks the archive and both submitted binary digests. It runs gateway approval tests and uses a disposable systemd user with private networking, temporary storage and resource limits. A loopback mirror supplies integrity-checked npm framework archives. Only empty test data is used. The current binary pairs a test browser, then the candidate must renew it, issue a second pairing, render the anonymous mobile page, retain both sessions across restart and reject revoked cookies.
4. A fully verified directory records the source revision, archive and binary hashes, parent executable and file manifest. A failed check cannot publish a candidate. Check the source and release notes before promotion. A checksum proves integrity, not independent trust in a publisher.

## Supervised first upgrade and automatic promotion

The server starts in `supervised` mode. Check `./gate report` and `./gate check N`, review the exact release and arrange a supervised maintenance window. The original server has no drain hook. Finish pending work before running `./upgrade N`. A successful manual promotion enters `awaiting-phone`. Confirm that regular Chrome on the existing Android phone still works without pairing again and that the user completed a real approval on that phone. Only after that confirmation run the following command for the running beta.

```sh
python3 -I automatic.py confirm N android-still-paired-and-real-approval-passed
```

The confirmation is logged and bound to that successful manual promotion. A scheduled job must never issue it. Run `python3 -I automatic.py disable` to pause unattended upgrades. A pause or a failed switch requires another supervised promotion and phone confirmation before unattended operation resumes.

Configure T3 on the build Mac for a daily review at **04:05 Asia/Tbilisi**. This schedule is separate from the server and worker installers. The reviewer checks the running version, latest npm beta, upstream source tag, changes, advisories, regression reports and superseding fixes. Missing evidence or a concern means skip and report. The reviewer must see `enabled` and match the queued version and manifest from `./gate report` to `./gate check N`. Only then may it submit `./gate automatic N MANIFEST_SHA256` through the existing transport. This review is a T3 responsibility. The server independently enforces the 00:00–01:00 UTC window, queue, current parent, version increase, npm beta tag and archive digest, manifest, cooldown and promotion checks. Security overrides remain manual.

The transient systemd job survives a disconnected reviewer. Inspect `journalctl -u executor-auto-upgrade.service` and `./gate report` before considering any retry. The scheduled reviewer reports outcomes in T3. A busy MCP server defers the attempt before stopping services. The private maintenance handshake blocks new MCP executions and counts active runs, including pending browser approvals. A fresh nonce and server PID bind each reply. The server checks an aggregate digest of unexpired dashboard session identities before and after both restarts. Cookies never leave the browser. An absent acknowledgement, missing pairing or session mismatch blocks the switch or triggers rollback. This cannot prove that a physical phone still holds its cookie.

Guarded builds use a separate `-guarded` directory. Older `-verified` builds lack the runtime checks and stay in place for recovery. An attempted switch pauses further automation until the server passes post-upgrade checks. A failed promotion leaves it paused. Recheck the inventory, renderer and gateway after recovery.

## Operations

From the Linux gate directory run `./gate report` for status, `./gate status N` for one beta and `./gate check N` for the manifest, parent and approval tests. The Mac job writes `status` and `latest.log` under `~/.local/share/executor-verified`. Check the timer and job exit status if the queue stalls. Review `journalctl -t executor-update` for failures. T3 alert scheduling is configured separately. If the build Mac is offline, the live service continues on its existing version.

Each beta has its own **72-hour hold** starting at its npm publication time. Staging, builds and tests continue immediately. Use `./gate cooldown N` to see the UTC deadline. The production command checks it again before touching services. Exit 75 means the release is still cooling down. An unavailable registry, invalid or future timestamp, or missing version blocks promotion even in an emergency.

For a confirmed critical security fix, an operator can run `./upgrade N --critical-security "advisory identifier and reason for urgency"` once. Give a printable, single-line justification of 12–240 characters without secrets. The operator determines severity. Early requests are logged under `journalctl -t executor-upgrade` with the version, normal deadline and justification. Logging failure blocks the override. All verification, manual maintenance approval, backup and rollback requirements still apply. Never automate this flag.

Before running `./upgrade N`, arrange a maintenance window and finish pending approvals. In-flight approvals may be interrupted by a service restart. The gate tests approval routing across client reconnections. It cannot guarantee preservation of in-memory requests across a server restart.

Promotion rechecks the archive, verifies the tested candidate, checks disk headroom and runs the existing backup, isolated restore and inventory checks. It saves both service configurations and removes the old rolling override only during the switch. It verifies both executable paths, gateway health and the actual renderer socket. A failed switch restores both configurations and the data backup. Keep the previous release, its dependencies and the printed rollback directory until recovery is verified. Do not run stock in-place updates.

If a patch, pin, renderer guard or test fails, inspect the upstream change and update the maintenance branch and installed worker together. Review the exact cause before rebuilding. Never promote a partial directory or manufacture a passing manifest. If a previously verified version needs rebuilding, archive it only after confirming neither service uses it. Keep the pinned parent available. Reclaim disk only from reviewed, inactive builds.

## Installation and verification

- The Linux installer targets the existing systemd gate layout and refuses unknown baseline hashes or conflicting local files. Copy the directory to the host and run `./install-server` as an administrator. Record the printed backup path. To undo installation before any promotion, restore the backed-up gate scripts and operations guide, remove only the newly installed helpers and checker timeout override, then reload systemd.
- From a full checkout on the build Mac, use Bun 1.4.4, Node 25, Go, Python 3, Git and the macOS sandbox. Run `./install-worker /path/to/private-transport` as the build user. Supply a trusted host-local executable accepting one gate command as its argument. It must preserve stdin, stdout and exit status over authenticated SSH. Keep credentials and host-specific configuration outside Git. The worker runs as the installing user via launchd. It needs enough free disk for a temporary build and dependency cache.
- Run `python3 -B test_policy.py` for activation checks and `python3 test-promotion.py` for manual and automatic paths, holds, failed drains, session loss and rollback. The fixture uses temporary data and fake services. Mobile page checks exercise the packaged HTML and renderer; physical phone testing remains separate.
