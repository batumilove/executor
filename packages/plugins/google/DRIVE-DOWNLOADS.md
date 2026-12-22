# Download original Drive blobs

This command uses the v1 server and CLI in this repository. Check the connected server and the Drive tool schema first. On a managed Executor v2 installation, check the installed Google Drive app for `originals.get` and follow that app's instructions. It uses a different request and response format. Building this fork's Docker image does not update an installed v2 app.

Use a trusted Executor server and CLI built with this change. Keep the current Google connection and permissions. Refresh the Google discovery spec and regenerate stored operation bindings if the Drive files.get tool does not advertise Range and alt. Existing persisted bindings are authoritative. Confirm the tool path with Executor's tool browser. Omit the leading tools. prefix.

Create a private directory and use its canonical absolute path. For example, with a bundled Google connection named main and two example IDs, run

```sh
mkdir -m 700 "$HOME/drive-originals"
executor drive-download --tool google.org.main.drive.files.get \
  --directory "$HOME/drive-originals" --approved-ids exampleA,exampleB
```

Use --server to select a configured profile. Review the exact server, connection, directory and IDs before invoking. The command accepts 1 to 100 distinct comma-separated IDs. No folder expansion, file names from Drive, wildcard grants, policy edits or new OAuth scopes are involved. IDs may be visible in shell history, process arguments and existing Executor audit records. Use only a trusted machine and workspace.

Each metadata and range call passes through the usual policy and Google permission checks. If policy allows the call, the ID list authorizes this local run. If policy requires confirmation, type yes for each individual terminal prompt. An unattended prompt or unsupported form is canceled. A denial fails that file and the next ID is processed. Native Workspace documents still use files.export with the desired format. This command skips them as failures, along with folders, shortcuts and blobs missing size or checksum.

## Recovery and integrity

The command downloads sequentially using supportsAllDrives=true and 256 KiB ranges. It verifies exact range boundaries and total size. It retries HTTP 408, 429, 500, 502, 503 and 504 twice with 0.5 and 1 second delays. On interruption or a transport error, rerun the same command. A private hidden partial file is tied to the ID and checksum. Existing bytes are hashed again before continuing. A checksum mismatch removes the corrupt partial. A changed checksum starts a distinct partial, so obsolete partials can be removed manually when no transfer is running.

Use an owner-controlled POSIX directory with hard links and no concurrent writers. The CLI rejects symlink paths and group or world writable directories. It publishes a file named by ID without replacement after verifying SHA-256, falling back to Drive MD5 for older blobs. MD5 detects accidental corruption and provides no authenticity guarantee. Existing matching outputs are verified again. The CLI refuses files with group or world permissions. If interrupted during publication, it verifies the two names refer to the same file and rechecks its contents before removing the partial name. A conflicting file is preserved. Output reports file ordinals and outcomes, with a nonzero exit if any failed.

## Other clients

For small blobs call files.get with fileId, supportsAllDrives=true and alt=media. For larger blobs also supply Range such as bytes=0-262143, ending the final range at size minus one. The success data has base64 and contentRange (null for an un-ranged response). The connector bounds the body even if a server ignores Range. Metadata and export calls retain their existing paths.

Executor's execution API serializes JSON, including a text preview truncated at 30,000 characters. The CLI consumes structured.result directly. It never submits chunks to a model. A 1 GiB file requires 4,096 media executions plus metadata. A 256 KiB range encodes as up to 349,528 base64 characters plus the preview and envelope. This is bounded streaming across requests, with one buffered range at a time. It requires a client that can read the complete structured result and write locally. A text-only or model-mediated MCP client needs a downstream local sink or binary transport. Do not paste chunks into chat or enable response-body logging. Server-side retention and tracing settings remain the operator's responsibility.

## Reproduce the interrupted transfer

On macOS or Linux, use Node 24 and Bun 1.3.11. From a fresh Executor checkout run the following commands.

```sh
bun run bootstrap
bun run --cwd e2e test:drive
```

Bun installs the published `@executor-js/emulate@0.17.9` as `emulate-drive` for this scenario only. The lockfile pins the package and Bun applies [the Drive patch](../../../patches/emulate-drive.patch) adapted from [the reviewed emulator change](https://github.com/batumilove/emulate/commit/011f49f97a5e92ba93e09996c9b65e460886ee27). Remove the patch when the published package supports both checksums and byte ranges. After installation the scenario needs no GitHub checkout, emulator build or live Google access. The test uses a reduced snapshot of the [Drive v3 discovery document](https://www.googleapis.com/discovery/v1/apis/drive/v3/rest), revision 20261214. All file operations use synthetic data on loopback. No Google account or existing Executor profile is needed.

The first CLI session declines the second range and verifies a smaller file. The next session resumes at byte 262144, checks the existing output and downloads an empty blob. The test checks the wire ledger, final bytes, checksums, permissions and log redaction. Play the two terminal recordings with `asciinema play e2e/runs/drive-originals/interruption.cast` and `asciinema play e2e/runs/drive-originals/resume.cast`, or download the drive-originals artifact from CI. Shared drive membership and Google's live permission decisions remain outside this test.
