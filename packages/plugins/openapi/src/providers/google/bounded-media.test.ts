import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http";
import {
  AuthTemplateSlug,
  ConnectionName,
  createExecutor,
  IntegrationSlug,
  ToolAddress,
} from "@executor-js/sdk";
import { makeTestConfig, memoryCredentialsPlugin } from "@executor-js/sdk/testing";
import type { AuthenticationInput } from "@executor-js/plugin-openapi";

import { openApiPlugin } from "../../sdk/plugin";
import { googleDiscoveryAdapter } from "./spec-format-adapter";

const apiKeyTemplate: AuthenticationInput = {
  slug: AuthTemplateSlug.make("apiKey"),
  type: "apiKey",
  headers: { "x-api-key": [{ type: "variable" as const, name: "token" }] },
};

const mediaSpec = () =>
  JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Google Drive", version: "v3" },
    servers: [{ url: "https://www.googleapis.com" }],
    paths: {
      "/drive/v3/files/{fileId}": {
        get: {
          operationId: "files.get",
          "x-executor-toolPath": "files.get",
          "x-executor-pathTemplate": "/drive/v3/files/{fileId}",
          parameters: [
            { name: "fileId", in: "path", required: true, schema: { type: "string" } },
            { name: "supportsAllDrives", in: "query", schema: { type: "boolean" } },
            { name: "alt", in: "query", schema: { type: "string" } },
            { name: "Range", in: "header", schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "OK",
              content: {
                "application/json": {
                  schema: {
                    anyOf: [
                      {
                        type: "object",
                        properties: { id: { type: "string" } },
                      },
                      {
                        type: "object",
                        required: ["base64", "contentRange"],
                        properties: {
                          base64: { type: "string" },
                          contentRange: { anyOf: [{ type: "string" }, { type: "null" }] },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      },
    },
  });

const mediaHttpClientLayer = (mediaRequests: HttpClientRequest.HttpClientRequest[]) =>
  Layer.succeed(HttpClient.HttpClient)(
    HttpClient.make((request: HttpClientRequest.HttpClientRequest) => {
      const url = new URL(request.url);
      if (url.pathname === "/drive/v3/files/empty-status") {
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })),
        );
      }
      if (url.pathname === "/drive/v3/files/oversize") {
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response(new Uint8Array(256 * 1024 + 1))),
        );
      }
      if (url.pathname === "/drive/v3/files/small") {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(new Uint8Array([0, 254]), {
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      }
      if (url.pathname === "/drive/v3/files/mismatch") {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(new Uint8Array([255, 0, 128]), {
              status: 206,
              headers: { "content-type": "text/plain", "content-range": "bytes 0-2/7" },
            }),
          ),
        );
      }
      if (url.pathname === "/drive/v3/files/example") {
        mediaRequests.push(request);
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(new Uint8Array([255, 0, 128]), {
              status: 206,
              headers: { "content-type": "text/plain", "content-range": "bytes 1-3/7" },
            }),
          ),
        );
      }
      if (url.pathname === "/drive/v3/files/metadata") {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ id: "metadata" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response("not found", { status: 404 })),
      );
    }),
  );

const makeExecutor = (mediaRequests: HttpClientRequest.HttpClientRequest[]) =>
  Effect.gen(function* () {
    const executor = yield* createExecutor(
      makeTestConfig({
        plugins: [
          openApiPlugin({
            httpClientLayer: mediaHttpClientLayer(mediaRequests),
            specFormats: [googleDiscoveryAdapter],
          }),
          memoryCredentialsPlugin(),
        ],
      }),
    );
    yield* executor.openapi.addSpec({
      spec: { kind: "blob", value: mediaSpec() },
      slug: "drive",
      family: "google",
      authenticationTemplate: [apiKeyTemplate],
    });
    yield* executor.connections.create({
      owner: "org",
      name: ConnectionName.make("main"),
      integration: IntegrationSlug.make("drive"),
      template: AuthTemplateSlug.make("apiKey"),
      value: "token",
    });
    return {
      executor,
      address: ToolAddress.make("tools.drive.org.main.files.get"),
    };
  });

it.effect("returns Drive media bytes as base64 with the requested range", () =>
  Effect.gen(function* () {
    const mediaRequests: HttpClientRequest.HttpClientRequest[] = [];
    const { executor, address } = yield* makeExecutor(mediaRequests);

    const media = yield* executor.execute(address, {
      fileId: "example",
      alt: "media",
      supportsAllDrives: true,
      Range: "bytes=1-3",
    });

    expect(mediaRequests).toHaveLength(1);
    expect(mediaRequests[0]?.urlParams.params).toContainEqual(["supportsAllDrives", "true"]);
    expect(mediaRequests[0]?.urlParams.params).toContainEqual(["alt", "media"]);
    expect(mediaRequests[0]?.headers.range).toBe("bytes=1-3");
    expect(mediaRequests[0]?.headers["accept-encoding"]).toBe("identity");
    expect(media).toMatchObject({
      ok: true,
      data: { base64: "/wCA", contentRange: "bytes 1-3/7" },
    });

    const small = yield* executor.execute(address, { fileId: "small", alt: "media" });
    expect(small).toMatchObject({ ok: true, data: { base64: "AP4=", contentRange: null } });

    const metadata = yield* executor.execute(address, { fileId: "metadata" });
    expect(metadata).toMatchObject({ ok: true, data: { id: "metadata" } });
  }),
);

it.effect("rejects invalid, mismatched, and oversized Drive media responses", () =>
  Effect.gen(function* () {
    const mediaRequests: HttpClientRequest.HttpClientRequest[] = [];
    const { executor, address } = yield* makeExecutor(mediaRequests);

    const ignoredRange = yield* executor
      .execute(address, { fileId: "small", alt: "media", Range: "bytes=0-1" })
      .pipe(Effect.flip);
    expect(ignoredRange).toMatchObject({
      message: expect.stringContaining("Invalid or oversized media"),
    });

    const oversizedRange = yield* executor
      .execute(address, { fileId: "small", alt: "media", Range: "bytes=0-262144" })
      .pipe(Effect.flip);
    expect(oversizedRange).toMatchObject({
      message: expect.stringContaining("Invalid or oversized media"),
    });
    expect(mediaRequests).toHaveLength(0);

    const mismatchedRange = yield* executor
      .execute(address, { fileId: "mismatch", alt: "media", Range: "bytes=1-3" })
      .pipe(Effect.flip);
    expect(mismatchedRange).toMatchObject({
      message: expect.stringContaining("Invalid or oversized media"),
    });

    for (const fileId of ["oversize", "empty-status"]) {
      const rejected = yield* executor.execute(address, { fileId, alt: "media" }).pipe(Effect.flip);
      expect(rejected).toMatchObject({
        message: expect.stringContaining("Invalid or oversized media"),
      });
    }
  }),
);
