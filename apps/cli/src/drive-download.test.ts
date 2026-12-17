import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { createHash } from "node:crypto";
import {
  linkSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadDrive } from "./drive-download";

const directory = Effect.acquireRelease(
  Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "drive-test-")))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);
const blob = Buffer.alloc(1024 * 1024 + 5);
for (let i = 0; i < blob.length; i++) blob[i] = i % 256;
const meta = {
  mimeType: "application/octet-stream",
  size: String(blob.length),
  sha256Checksum: createHash("sha256").update(blob).digest("hex"),
};
const ok = (data: unknown) => Effect.succeed({ ok: true, data });
const noop = () => {};
describe("Drive originals", () => {
  it.effect(
    "resumes a partial transfer, isolates denied files and reports only ordinal and outcome",
    () =>
      Effect.gen(function* () {
        const dir = yield* directory;
        const events: unknown[] = [];
        const ranges: string[] = [];
        let denied = 0;
        let stop = true;
        const run = downloadDrive(
          dir,
          ["private", "allowed"],
          (args) => {
            expect(args.supportsAllDrives).toBe(true);
            if (args.fileId === "private") {
              denied++;
              return Effect.succeed({ ok: false, error: { status: 403, message: "secret-token" } });
            }
            if (!args.alt) return ok(meta);
            const range = String(args.Range);
            ranges.push(range);
            const [start, end] = range.slice(6).split("-").map(Number);
            if (stop && start > 0) return Effect.fail(new Error("private-content"));
            return ok({
              base64: blob.subarray(start, end + 1).toString("base64"),
              contentRange: "bytes " + start + "-" + end + "/" + blob.length,
            });
          },
          (...event) => events.push(event),
        );
        expect(yield* run).toBe(2);
        expect(readdirSync(dir)).toHaveLength(1);
        stop = false;
        expect(yield* run).toBe(1);
        expect(ranges[2]).toBe("bytes=262144-524287");
        expect(readFileSync(join(dir, "allowed")).equals(blob)).toBe(true);
        expect(yield* run).toBe(1);
        expect(denied).toBe(3);
        expect(ranges).toHaveLength(6);
        expect(events).toEqual([
          [0, false],
          [1, false],
          [0, false],
          [1, true],
          [0, false],
          [1, true],
        ]);
      }),
  );
  it.effect(
    "refuses traversal, symlinks, overwrite, corrupt bytes, invalid ranges and native documents",
    () =>
      Effect.gen(function* () {
        const dir = yield* directory;
        writeFileSync(join(dir, "existing"), "keep");
        symlinkSync(join(dir, "existing"), join(dir, "link"));
        const invalid = downloadDrive(dir, ["../outside"], () => ok(meta), noop);
        expect(yield* Effect.flip(invalid)).toBeInstanceOf(Error);
        const failures = yield* downloadDrive(
          dir,
          ["link", "existing", "corrupt", "wrong", "native"],
          (args) =>
            args.alt
              ? ok({
                  base64: "WA==",
                  contentRange: args.fileId === "wrong" ? "bytes 1-1/2" : "bytes 0-0/1",
                })
              : ok({
                  ...meta,
                  size: "1",
                  mimeType:
                    args.fileId === "native"
                      ? "application/vnd.google-apps.document"
                      : meta.mimeType,
                }),
          noop,
        );
        expect(failures).toBe(5);
        expect(readFileSync(join(dir, "existing"), "utf8")).toBe("keep");
        expect(readdirSync(dir).some((name) => name.startsWith(".corrupt-"))).toBe(false);
        expect(
          readdirSync(dir)
            .filter((name) => !name.startsWith("."))
            .sort(),
        ).toEqual(["existing", "link"]);
      }),
  );
  it.effect("recovers only the matching published partial after MD5 verification", () =>
    Effect.gen(function* () {
      const dir = yield* directory;
      const md5Checksum = createHash("md5").update(blob).digest("hex");
      const target = join(dir, "example");
      const partial = join(
        dir,
        ".example-" +
          createHash("sha256")
            .update("example:" + md5Checksum)
            .digest("hex") +
          ".part",
      );
      const run = downloadDrive(
        dir,
        ["example"],
        () => ok({ size: meta.size, mimeType: meta.mimeType, md5Checksum }),
        noop,
      );
      writeFileSync(target, blob, { mode: 0o600 });
      linkSync(target, partial);
      expect(yield* run).toBe(0);
      expect(readdirSync(dir)).toEqual(["example"]);
      linkSync(target, join(dir, "other"));
      expect(yield* run).toBe(1);
      expect(readdirSync(dir).sort()).toEqual(["example", "other"]);
    }),
  );
  it.effect("bounds transient retries", () =>
    Effect.gen(function* () {
      const dir = yield* directory;
      let calls = 0;
      const run = downloadDrive(
        dir,
        ["example"],
        () => {
          calls++;
          return Effect.succeed({ ok: false, error: { status: 503 } });
        },
        noop,
      );
      const [failed] = yield* Effect.all([run, TestClock.adjust("3 seconds")], {
        concurrency: "unbounded",
      });
      expect(failed).toBe(1);
      expect(calls).toBe(3);
    }),
  );
});
