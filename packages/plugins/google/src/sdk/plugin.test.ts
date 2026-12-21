// ---------------------------------------------------------------------------
// Google bundle add flow, "customize your Google connection".
//
// The product picker emits a URL list. The server fetches each Discovery
// document, merges them into ONE `google`
// integration spec, and stores the unioned `googleOAuth2` auth template. These
// tests exercise that path end-to-end against a stubbed Discovery host:
//   - a 3-API bundle (calendar + gmail + drive) produces a single `google`
//     integration whose merged tools carry NO name collisions (each method id
//     is service-prefixed) even when two APIs share a generic method name;
//   - the stored oauth template carries the UNION of every API's scopes.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http";

import {
  ToolAddress,
  ConnectionName,
  IntegrationSlug,
  createExecutor,
  AuthTemplateSlug,
} from "@executor-js/sdk";
import { makeTestConfig, memoryCredentialsPlugin } from "@executor-js/sdk/testing";

import { googlePlugin } from "./plugin";

// --- Canned Discovery documents -------------------------------------------
// Each carries one method. Calendar and Gmail BOTH expose a generic `list`
// method id segment, so a naive merge that keyed tools on the trailing method
// name would collide. The bundle converter keys on the full method id
// (`calendar.events.list`, `gmail.users.messages.list`, …), so they don't.

const CALENDAR_URL = "https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest";
const GMAIL_URL = "https://www.googleapis.com/discovery/v1/apis/gmail/v1/rest";
const DRIVE_URL = "https://www.googleapis.com/discovery/v1/apis/drive/v3/rest";

const calendarDoc = {
  name: "calendar",
  version: "v3",
  title: "Calendar API",
  rootUrl: "https://www.googleapis.com/",
  servicePath: "calendar/v3/",
  auth: {
    oauth2: {
      scopes: {
        "https://www.googleapis.com/auth/calendar": { description: "Manage calendars" },
        "https://www.googleapis.com/auth/calendar.readonly": { description: "Read calendars" },
      },
    },
  },
  resources: {
    events: {
      methods: {
        list: {
          id: "calendar.events.list",
          httpMethod: "GET",
          path: "calendars/{calendarId}/events",
          scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
          parameters: {
            calendarId: { location: "path", required: true, type: "string" },
          },
        },
      },
    },
  },
  schemas: {
    Event: { id: "Event", type: "object", properties: { id: { type: "string" } } },
  },
};

const gmailDoc = {
  name: "gmail",
  version: "v1",
  title: "Gmail API",
  rootUrl: "https://gmail.googleapis.com/",
  servicePath: "",
  auth: {
    oauth2: {
      scopes: {
        "https://mail.google.com/": { description: "Full Gmail access" },
        "https://www.googleapis.com/auth/gmail.readonly": { description: "Read Gmail" },
      },
    },
  },
  resources: {
    users: {
      resources: {
        messages: {
          methods: {
            // Same trailing `list` as calendar.events.list - would collide on a
            // naive merge; service-prefixed method id keeps them distinct.
            list: {
              id: "gmail.users.messages.list",
              httpMethod: "GET",
              path: "gmail/v1/users/{userId}/messages",
              scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
              parameters: {
                userId: { location: "path", required: true, type: "string" },
              },
            },
          },
        },
      },
    },
  },
  schemas: {
    Message: { id: "Message", type: "object", properties: { id: { type: "string" } } },
  },
};

const driveDoc = {
  name: "drive",
  version: "v3",
  title: "Drive API",
  rootUrl: "https://www.googleapis.com/",
  servicePath: "drive/v3/",
  auth: {
    oauth2: {
      scopes: {
        "https://www.googleapis.com/auth/drive": { description: "Manage Drive" },
      },
    },
  },
  resources: {
    files: {
      methods: {
        get: {
          id: "drive.files.get",
          httpMethod: "GET",
          path: "files/{fileId}",
          parameters: {
            fileId: { location: "path", type: "string", required: true },
            supportsAllDrives: { location: "query", type: "boolean" },
          },
          response: { $ref: "File" },
        },
        // A third `list` - three generic method names across three APIs.
        list: {
          id: "drive.files.list",
          httpMethod: "GET",
          path: "files",
          scopes: ["https://www.googleapis.com/auth/drive"],
          parameters: {},
        },
      },
    },
  },
  schemas: {
    File: { id: "File", type: "object", properties: { id: { type: "string" } } },
  },
};

const toJson = (value: unknown): string => JSON.stringify(value);

const DISCOVERY_BODIES: Readonly<Record<string, string>> = {
  [CALENDAR_URL]: toJson(calendarDoc),
  [GMAIL_URL]: toJson(gmailDoc),
  [DRIVE_URL]: toJson(driveDoc),
};

// A stub HTTP client that serves the canned Discovery document for whichever
// URL the bundle converter fetches (query params are ignored when matching).
const discoveryHttpClientLayer = (mediaRequests: HttpClientRequest.HttpClientRequest[]) =>
  Layer.succeed(HttpClient.HttpClient)(
    HttpClient.make((request: HttpClientRequest.HttpClientRequest) => {
      const url = new URL(request.url);
      const key = `${url.origin}${url.pathname}`;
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
      const body = DISCOVERY_BODIES[key];
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          body === undefined
            ? new Response("not found", { status: 404 })
            : new Response(body, {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
        ),
      );
    }),
  );

const bundlePlugins = (mediaRequests: HttpClientRequest.HttpClientRequest[]) =>
  [
    googlePlugin({ httpClientLayer: discoveryHttpClientLayer(mediaRequests) }),
    memoryCredentialsPlugin(),
  ] as const;

describe("Google bundle add flow", () => {
  it.effect(
    "addBundle merges calendar+gmail+drive into one google integration with no tool-name collisions",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const mediaRequests: HttpClientRequest.HttpClientRequest[] = [];
          const executor = yield* createExecutor(
            makeTestConfig({ plugins: bundlePlugins(mediaRequests) }),
          );

          const result = yield* executor.google.addBundle({
            urls: [CALENDAR_URL, GMAIL_URL, DRIVE_URL],
            slug: "google",
            description: "Google",
          });
          expect(String(result.slug)).toBe("google");

          // ONE integration, not three.
          const integration = yield* executor.google.getIntegration("google");
          expect(integration?.slug).toBe(IntegrationSlug.make("google"));

          // The stored oauth template carries the COMPACTED union of every API's
          // scopes - the same set the picker previews and `oauth.start` requests.
          // `calendar.readonly` collapses under `calendar`, and `gmail.readonly`
          // collapses under `https://mail.google.com/`, so the requested consent
          // is clean rather than the raw per-method union.
          const config = yield* executor.google.getConfig("google");
          const oauth = config?.authenticationTemplate?.find((entry) => entry.kind === "oauth2");
          expect(oauth?.kind === "oauth2" ? [...oauth.scopes].sort() : undefined).toEqual(
            [
              "https://mail.google.com/",
              "https://www.googleapis.com/auth/calendar",
              "https://www.googleapis.com/auth/drive",
            ].sort(),
          );

          // A connection stamps the merged tools; assert all three `list`s are
          // present under distinct service-prefixed names (no collision).
          yield* executor.connections.create({
            owner: "org",
            name: ConnectionName.make("main"),
            integration: IntegrationSlug.make("google"),
            template: AuthTemplateSlug.make("googleOAuth2"),
            value: "token-xyz",
          });

          const toolNames = (yield* executor.tools.list()).map((tool) => String(tool.name));
          expect(toolNames).toContain("calendar.events.list");
          expect(toolNames).toContain("gmail.users.messages.list");
          expect(toolNames).toContain("drive.files.list");

          const media = yield* executor.execute(
            ToolAddress.make("tools.google.org.main.drive.files.get"),
            {
              fileId: "example",
              alt: "media",
              supportsAllDrives: true,
              Range: "bytes=1-3",
            },
          );
          expect(mediaRequests).toHaveLength(1);
          expect(mediaRequests[0].urlParams.params).toContainEqual(["supportsAllDrives", "true"]);
          expect(mediaRequests[0].urlParams.params).toContainEqual(["alt", "media"]);
          expect(mediaRequests[0].headers.range).toBe("bytes=1-3");
          expect(media).toMatchObject({
            ok: true,
            data: { base64: "/wCA", contentRange: "bytes 1-3/7" },
          });
          const address = ToolAddress.make("tools.google.org.main.drive.files.get");
          const small = yield* executor.execute(address, { fileId: "small", alt: "media" });
          expect(small).toMatchObject({ ok: true, data: { base64: "AP4=", contentRange: null } });
          const ignored = yield* executor
            .execute(address, { fileId: "small", alt: "media", Range: "bytes=0-1" })
            .pipe(Effect.flip);
          expect(ignored).toMatchObject({
            message: expect.stringContaining("Invalid or oversized media"),
          });
          for (const fileId of ["oversize", "empty-status"]) {
            const rejected = yield* executor
              .execute(address, { fileId, alt: "media" })
              .pipe(Effect.flip);
            expect(rejected).toMatchObject({
              message: expect.stringContaining("Invalid or oversized media"),
            });
          }
          // No duplicate tool names across the merged surface.
          const googleTools = toolNames.filter((name) => name.endsWith(".list"));
          expect(new Set(googleTools).size).toBe(googleTools.length);
          expect(googleTools.length).toBe(3);
        }),
      ),
  );
});
