import { createHash } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { Effect, Schema } from "effect";

const metadata = Schema.is(
  Schema.Struct({
    size: Schema.String,
    mimeType: Schema.String,
    sha256Checksum: Schema.optional(Schema.String),
    md5Checksum: Schema.optional(Schema.String),
  }),
);
const chunk = Schema.is(Schema.Struct({ base64: Schema.String, contentRange: Schema.String }));
const success = Schema.is(Schema.Struct({ ok: Schema.Literal(true), data: Schema.Unknown }));
const failure = Schema.is(
  Schema.Struct({ ok: Schema.Literal(false), error: Schema.Struct({ status: Schema.Number }) }),
);
const invalid = new Error("Drive download failed");
const local = <A>(operation: () => A) => Effect.try({ try: operation, catch: () => invalid });
const block = 256 * 1024;

export const downloadDrive = <R, E>(
  directory: string,
  ids: readonly string[],
  invoke: (args: Record<string, unknown>) => Effect.Effect<unknown, E, R>,
  report: (index: number, ok: boolean) => void,
) =>
  Effect.gen(function* () {
    if (
      !ids.length ||
      ids.length > 100 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !/^[A-Za-z0-9_-]{1,200}$/.test(id))
    )
      return yield* Effect.fail(invalid);
    const root = yield* local(() => realpathSync(directory));
    const info = yield* local(() => lstatSync(root));
    if (
      root !== resolve(directory) ||
      !info.isDirectory() ||
      (info.mode & 0o022) !== 0 ||
      info.uid !== process.getuid?.()
    )
      return yield* Effect.fail(invalid);
    const request = (args: Record<string, unknown>) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 3; attempt++) {
          const result = yield* invoke(args);
          if (success(result)) return result.data;
          if (
            !failure(result) ||
            ![408, 429, 500, 502, 503, 504].includes(result.error.status) ||
            attempt === 2
          )
            break;
          yield* Effect.sleep(500 * 2 ** attempt);
        }
        return yield* Effect.fail(invalid);
      });
    const download = (fileId: string) =>
      Effect.gen(function* () {
        const args = { fileId, supportsAllDrives: true };
        const meta = yield* request({
          ...args,
          fields: "size,mimeType,sha256Checksum,md5Checksum",
        });
        if (
          !metadata(meta) ||
          meta.mimeType.startsWith("application/vnd.google-apps.") ||
          !/^\d+$/.test(meta.size)
        )
          return yield* Effect.fail(invalid);
        const size = Number(meta.size);
        const checksum = meta.sha256Checksum ?? meta.md5Checksum;
        if (
          !Number.isSafeInteger(size) ||
          !checksum ||
          !(meta.sha256Checksum ? /^[a-f0-9]{64}$/ : /^[a-f0-9]{32}$/).test(checksum)
        )
          return yield* Effect.fail(invalid);
        const hash = createHash(meta.sha256Checksum ? "sha256" : "md5");
        const target = join(root, fileId);
        const partial = join(
          root,
          "." +
            fileId.slice(0, 120) +
            "-" +
            createHash("sha256")
              .update(fileId + ":" + checksum)
              .digest("hex") +
            ".part",
        );
        const complete = yield* local(() => lstatSync(target, { throwIfNoEntry: false }));
        if (complete && !complete.isFile()) return yield* Effect.fail(invalid);
        const fd = yield* Effect.acquireRelease(
          local(() =>
            openSync(
              complete ? target : partial,
              constants.O_NOFOLLOW |
                constants.O_NONBLOCK |
                (complete ? constants.O_RDONLY : constants.O_CREAT | constants.O_RDWR),
              0o600,
            ),
          ),
          (fd) => Effect.sync(() => closeSync(fd)),
        );
        const stat = yield* local(() => fstatSync(fd));
        // An interruption after linkSync can leave both names for the verified inode.
        const leftover =
          complete && stat.nlink === 2
            ? yield* local(() => lstatSync(partial, { throwIfNoEntry: false }))
            : undefined;
        const recovering = leftover?.dev === stat.dev && leftover.ino === stat.ino;
        if (
          !stat.isFile() ||
          (stat.nlink !== 1 && !recovering) ||
          stat.uid !== process.getuid?.() ||
          stat.size > size ||
          (stat.mode & 0o077) !== 0
        )
          return yield* Effect.fail(invalid);
        const buffer = Buffer.alloc(block);
        let offset = 0;
        while (offset < stat.size) {
          const count = yield* local(() =>
            readSync(fd, buffer, 0, Math.min(block, stat.size - offset), offset),
          );
          if (!count) return yield* Effect.fail(invalid);
          hash.update(buffer.subarray(0, count));
          offset += count;
        }
        if (complete && offset !== size) return yield* Effect.fail(invalid);
        while (offset < size) {
          const end = Math.min(size, offset + block) - 1;
          const data = yield* request({
            ...args,
            alt: "media",
            Range: "bytes=" + offset + "-" + end,
          });
          if (
            !chunk(data) ||
            data.contentRange !== "bytes " + offset + "-" + end + "/" + size ||
            data.base64.length > Math.ceil(block / 3) * 4
          )
            return yield* Effect.fail(invalid);
          const bytes = Buffer.from(data.base64, "base64");
          if (bytes.length !== end - offset + 1 || bytes.toString("base64") !== data.base64)
            return yield* Effect.fail(invalid);
          const written = yield* local(() => writeSync(fd, bytes, 0, bytes.length, offset));
          if (written !== bytes.length) return yield* Effect.fail(invalid);
          hash.update(bytes);
          offset += written;
        }
        if (hash.digest("hex") !== checksum) {
          if (!complete) yield* local(() => unlinkSync(partial));
          return yield* Effect.fail(invalid);
        }
        if (recovering) yield* local(() => unlinkSync(partial));
        if (!complete)
          yield* local(() => {
            fsyncSync(fd);
            linkSync(partial, target);
            unlinkSync(partial);
          });
      }).pipe(Effect.scoped);
    let failed = 0;
    for (const [index, id] of ids.entries()) {
      const ok = yield* download(id).pipe(
        Effect.match({ onFailure: () => false, onSuccess: () => true }),
      );
      report(index, ok);
      if (!ok) failed++;
    }
    return failed;
  });
