import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Replay Executor's execution envelopes at the CLI boundary. No Google credentials or upstream calls.
it.effect(
  "CLI writes structured bytes without printing execution previews and cancels unattended approvals",
  () =>
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "drive-cli-")))),
        (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
      );
      const bytes = Buffer.from("private-file-content");
      const codes: string[] = [];
      const actions: string[] = [];
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            async fetch(request) {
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
      const proc = Bun.spawn(
        [
          process.execPath,
          "bin/executor.ts",
          "drive-download",
          "--base-url",
          server.url.origin,
          "--tool",
          "google.org.main.drive.files.get",
          "--directory",
          dir,
          "--approved-ids",
          "blocked,sample",
        ],
        {
          env: { HOME: dir, PATH: process.env.PATH, EXECUTOR_API_KEY: "fixture-secret" },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [status, out, err] = yield* Effect.promise(() =>
        Promise.all([
          proc.exited,
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
        ]),
      );
      expect(actions).toEqual(["cancel"]);
      expect(codes).toHaveLength(3);
      expect(codes[2]).toContain("bytes=0-19");
      expect(status).toBe(1);
      expect(out).toContain("File 2: verified");
      expect(out + err).not.toMatch(/fixture-secret|private-file-content|cHJpdmF0ZS1maWxl/);
      expect(readFileSync(join(dir, "sample"), "utf8")).toBe("private-file-content");
    }),
);
