import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertGoogleDiscoveryBundleToOpenApi } from "@executor-js/plugin-openapi/providers/google";
import { createEmulator } from "emulate-drive";
import { makeCliSurface } from "../src/surfaces/cli";

const tool = "drivecheck.org.main.drive.files.get";
const entry = join(process.cwd(), "../apps/cli/bin/executor.ts");
const digest = (bytes: Buffer, algorithm = "sha256") =>
  createHash(algorithm).update(bytes).digest("hex");

it.live("Drive resumes the denied range and verifies the rest of the batch", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "drive-e2e-")))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    );
    const out = join(dir, "out");
    mkdirSync(out, { mode: 0o700 });
    const env = { HOME: dir, PATH: process.env.PATH ?? "", EXECUTOR_DATA_DIR: join(dir, "data") };
    const log: Buffer[] = [];
    const daemon = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const child = spawn(
          "bun",
          [entry, "daemon", "run", "--foreground", "--hostname", "127.0.0.1", "--port", "0"],
          { env },
        );
        child.stdout.on("data", (b) => log.push(b));
        child.stderr.on("data", (b) => log.push(b));
        return child;
      }),
      (child) =>
        Effect.promise(async () => {
          if (child.exitCode !== null || child.signalCode !== null) return;
          const done = once(child, "exit");
          child.kill();
          const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
          try {
            await done;
          } finally {
            clearTimeout(timer);
          }
        }),
    );
    const origin = yield* Effect.promise(async () => {
      for (let n = 0; n < 200 && daemon.exitCode === null; n++) {
        const ready = /Daemon ready on (http:\/\/localhost:\d+)\s/.exec(
          Buffer.concat(log).toString(),
        );
        if (ready) return ready[1];
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error("Isolated Executor daemon did not start");
    });
    const { token } = JSON.parse(
      readFileSync(join(env.EXECUTOR_DATA_DIR, "server-control/auth.json"), "utf8"),
    );
    const options = { service: "google", port: 0, hostname: "127.0.0.1" } as const;
    const google = yield* Effect.acquireRelease(
      Effect.promise(() => createEmulator(options)),
      (g) => Effect.promise(() => g.close()),
    );
    const credential = yield* Effect.promise(() =>
      google.credentials.mint({ type: "bearer-token" }),
    );
    const bearer = credential.token;
    if (!bearer) throw new Error("No emulator token");
    const discovery = yield* convertGoogleDiscoveryBundleToOpenApi({
      documents: [
        {
          discoveryUrl: "https://www.googleapis.com/discovery/v1/apis/drive/v3/rest",
          documentText: readFileSync(join(import.meta.dirname, "discovery.json"), "utf8"),
        },
      ],
    });
    const api = async (path: string, payload: object) => {
      const response = await fetch(origin + "/api/" + path, {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(response.status, path).toBe(200);
    };
    const [big, small, empty] = yield* Effect.promise(async () => {
      const files = [];
      for (const size of [1048581, 23, 0]) {
        const bytes = Buffer.alloc(size);
        for (let i = 0; i < size; i++) bytes[i] = (i * 31 + (i >> 13)) % 256;
        const response = await fetch(
          google.url +
            "/upload/drive/v3/files?uploadType=media&fields=id,sha256Checksum,md5Checksum",
          {
            method: "POST",
            headers: {
              authorization: "Bearer " + bearer,
              "content-type": "application/octet-stream",
            },
            body: bytes,
          },
        );
        const file = await response.json();
        expect(file.id).toMatch(/^[a-zA-Z0-9_-]+$/);
        expect(file.sha256Checksum).toBe(digest(bytes));
        expect(file.md5Checksum).toBe(digest(bytes, "md5"));
        files.push({ id: String(file.id), bytes });
      }
      await api("openapi/specs", {
        // Reduced Drive v3 discovery snapshot. All HTTP file requests still hit the emulator.
        spec: { kind: "blob", value: discovery.specText },
        slug: "drivecheck",
        baseUrl: google.url + "/drive/v3",
        family: "google",
        authenticationTemplate: discovery.authenticationTemplate,
      });
      await api("connections", {
        owner: "org",
        integration: "drivecheck",
        name: "main",
        template: "googleOAuth2",
        value: bearer,
      });
      await api("policies", { owner: "org", pattern: tool, action: "require_approval" });
      await google.ledger.clear();
      return files;
    });
    const recordings = join(process.cwd(), "runs", "drive-originals");
    mkdirSync(recordings, { recursive: true });
    const run = (ids: string[], prompts: [string, string, string][], exit: number) =>
      makeCliSurface().session(
        [
          "env",
          "-i",
          ...Object.entries(env).map(([k, v]) => k + "=" + v),
          "bun",
          entry,
          "drive-download",
          "--base-url",
          origin,
          "--tool",
          tool,
          "--directory",
          out,
          "--approved-ids",
          ids.join(","),
        ],
        async (session) => {
          for (const [id, range, answer] of prompts) {
            await session.screen.waitForText(
              `Approve once on ${origin}: ${tool} ${id} ${range}? Type yes to approve:`,
              { timeoutMs: 10000 },
            );
            await session.keyboard.type(answer);
            await session.keyboard.press("Enter");
          }
          expect(await session.waitForExit({ timeoutMs: 10000 })).toMatchObject({
            reason: "exited",
            exit: { code: exit },
          });
          log.push(Buffer.from(await session.transcript.ansi()));
        },
        {
          viewport: { cols: 170, rows: 24 },
          record: join(recordings, exit === 1 ? "interruption.cast" : "resume.cast"),
        },
      );
    yield* run(
      [big.id, small.id],
      [
        [big.id, "metadata", "yes"],
        [big.id, "bytes=0-262143", "yes"],
        [big.id, "bytes=262144-524287", "no"],
        [small.id, "metadata", "yes"],
        [small.id, "bytes=0-22", "yes"],
      ],
      1,
    );
    const partial = readdirSync(out).filter((name) => name.endsWith(".part"));
    expect(partial).toHaveLength(1);
    expect(readFileSync(join(out, partial[0])).equals(big.bytes.subarray(0, 262144))).toBe(true);
    expect(readdirSync(out)).not.toContain(big.id);
    expect(readFileSync(join(out, small.id)).equals(small.bytes)).toBe(true);
    expect(yield* Effect.promise(() => google.ledger.list())).toHaveLength(4);
    yield* run(
      [big.id, small.id, empty.id],
      [
        [big.id, "metadata", "yes"],
        [big.id, "bytes=262144-524287", "yes"],
        [big.id, "bytes=524288-786431", "yes"],
        [big.id, "bytes=786432-1048575", "yes"],
        [big.id, "bytes=1048576-1048580", "yes"],
        [small.id, "metadata", "yes"],
        [empty.id, "metadata", "yes"],
      ],
      0,
    );
    expect(readdirSync(out).sort()).toEqual([big.id, small.id, empty.id].sort());
    for (const { id, bytes } of [big, small, empty]) {
      const path = join(out, id);
      expect(readFileSync(path).equals(bytes)).toBe(true);
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    const requests = (yield* Effect.promise(() => google.ledger.list())).reverse();
    expect(requests).toHaveLength(11);
    expect(
      requests.every((r) => new URLSearchParams(r.query).get("supportsAllDrives") === "true"),
    ).toBe(true);
    const media = requests.filter((r) => r.query.includes("alt=media"));
    expect(media.map((r) => r.response.status)).toEqual([206, 206, 206, 206, 206, 206]);
    expect(media.map((r) => r.response.headers["content-range"])).toEqual([
      "bytes 0-262143/1048581",
      "bytes 0-22/23",
      "bytes 262144-524287/1048581",
      "bytes 524288-786431/1048581",
      "bytes 786432-1048575/1048581",
      "bytes 1048576-1048580/1048581",
    ]);
    const output = Buffer.concat(log);
    for (const marker of [token, bearer, small.bytes, small.bytes.toString("base64").slice(0, 28)])
      expect(output.includes(marker)).toBe(false);
  }).pipe(Effect.scoped),
);
