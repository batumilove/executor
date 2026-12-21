import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Replay Executor's execution envelopes at the CLI boundary. No Google credentials or upstream calls.
it.effect(
  "CLI surfaces missing profiles, cancels before proactive OAuth renewal, writes structured bytes without printing execution previews and cancels unattended approvals",
  () =>
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "drive-cli-")))),
        (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
      );
      const bytes = Buffer.from("private-file-content");
      const rotations: string[] = [];
      const headers: (string | null)[] = [];
      const codes: string[] = [];
      const actions: string[] = [];
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            async fetch(request) {
              if (new URL(request.url).pathname === "/token") {
                rotations.push(
                  new URLSearchParams(await request.text()).get("refresh_token") ?? "",
                );
                if (rotations.length === 4) {
                  // An expired token at cancellation must not block cleanup.
                  return new Promise<Response>((resolve) => {
                    request.signal.addEventListener("abort", () =>
                      resolve(new Response(null, { status: 408 })),
                    );
                  });
                }
                if (rotations.length === 2) {
                  // Simulate logout while the refresh request is in flight.
                  rmSync(join(dir, "server-connections.json"));
                }
                return Response.json({
                  access_token: "fixture-secret-" + rotations.length,
                  refresh_token: "rotate-" + rotations.length,
                  expires_in: rotations.length === 3 ? 0 : rotations.length === 1 ? 30 : 3600,
                });
              }
              headers.push(request.headers.get("authorization"));
              const input = await request.json();
              if (input.action) actions.push(input.action);
              else codes.push(input.code);
              if (input.code?.includes('"blocked"'))
                return Response.json({
                  status: "paused",
                  text: "private",
                  structured: {
                    executionId: "fixture",
                    interaction: {
                      kind: "form",
                      address: "tools.google.org.main.drive.files.get",
                      args: {
                        fileId: "blocked",
                        supportsAllDrives: true,
                        fields: "size,mimeType,sha256Checksum,md5Checksum",
                      },
                      message: "confirm",
                      requestedSchema: { type: "object", properties: {} },
                    },
                  },
                });
              const data = input.code?.includes('"media"')
                ? { base64: bytes.toString("base64"), contentRange: "bytes 0-19/20" }
                : {
                    size: String(bytes.length),
                    mimeType: "text/plain",
                    sha256Checksum: createHash("sha256").update(bytes).digest("hex"),
                  };
              return Response.json({
                status: "completed",
                text: "private-file-content",
                isError: false,
                structured: { result: { ok: true, data } },
              });
            },
          }),
        ),
        (server) => Effect.sync(() => server.stop(true)),
      );
      const saveProfile = () =>
        writeFileSync(
          join(dir, "server-connections.json"),
          JSON.stringify({
            version: 1,
            profiles: [
              {
                name: "fixture",
                connection: {
                  key: "profile:fixture",
                  origin: server.url.origin,
                  auth: {
                    kind: "oauth",
                    accessToken: "expired",
                    expiresAt: 1,
                    refreshToken: "rotate-0",
                    clientId: "test",
                    tokenEndpoint: server.url.origin + "/token",
                  },
                },
              },
            ],
          }),
          { mode: 0o600 },
        );
      saveProfile();
      const run = (profile: string, ids = "blocked,sample") =>
        Bun.spawn(
          [
            process.execPath,
            "bin/executor.ts",
            "drive-download",
            "--server",
            profile,
            "--tool",
            "google.org.main.drive.files.get",
            "--directory",
            dir,
            "--approved-ids",
            ids,
          ],
          {
            env: { HOME: dir, PATH: process.env.PATH, EXECUTOR_DATA_DIR: dir },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          },
        );
      const missing = run("missing");
      expect(yield* Effect.promise(() => missing.exited)).toBe(1);
      expect(yield* Effect.promise(() => new Response(missing.stderr).text())).toContain("missing");
      expect(yield* Effect.promise(() => new Response(missing.stdout).text())).not.toContain(
        "File 1:",
      );
      const proc = run("fixture");
      const [status, out, err] = yield* Effect.promise(() =>
        Promise.all([
          proc.exited,
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
        ]),
      );
      expect(rotations).toEqual(["rotate-0", "rotate-1"]);
      expect(headers).toEqual([
        "Bearer fixture-secret-1",
        "Bearer fixture-secret-1",
        "Bearer fixture-secret-2",
        "Bearer fixture-secret-2",
      ]);
      expect(existsSync(join(dir, "server-connections.json"))).toBe(false);
      expect(actions).toEqual(["cancel"]);
      expect(codes).toHaveLength(3);
      expect(codes[2]).toContain("bytes=0-19");
      expect(status).toBe(1);
      expect(out).toContain("File 2: verified");
      expect(out + err).not.toMatch(/fixture-secret|private-file-content|cHJpdmF0ZS1maWxl/);
      expect(readFileSync(join(dir, "sample"), "utf8")).toBe("private-file-content");
      saveProfile();
      const stalled = run("fixture", "blocked");
      try {
        expect(yield* Effect.promise(() => stalled.exited).pipe(Effect.timeout("5 seconds"))).toBe(
          1,
        );
      } finally {
        if (stalled.exitCode === null) stalled.kill();
      }
      expect(readFileSync(join(dir, "server-connections.json"), "utf8")).toContain("rotate-3");
      expect(rotations.slice(2)).toEqual(["rotate-0", "rotate-3"]);
      expect(actions).toEqual(["cancel", "cancel"]);
      expect(headers.at(-1)).toBe("Bearer fixture-secret-3");
    }),
  10000,
);
