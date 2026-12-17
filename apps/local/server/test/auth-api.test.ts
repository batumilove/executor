import { expect } from "@effect/vitest";
import { localHost, settled, tests } from "@executor-js/lab";
import {
  AuthForbidden,
  LocalAuthApi,
  PairingRejected,
  PairingUnauthorized,
} from "@executor-js/local-server/auth";
import { Effect, FileSystem, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { makeLocalAuth } from "../src/implementation/auth.ts";
import declarations from "./auth-api.verifies.ts";

const foreignOrigin = "https://elsewhere.example";

const tokenOf = (link: { readonly url: Redacted.Redacted<string> }) =>
  Redacted.make(new URL(Redacted.value(link.url)).hash.replace("#pair=", ""));

const pairedBrowser = Effect.gen(function* () {
  const host = yield* localHost;
  const administrator = yield* host.api(LocalAuthApi);
  const browser = yield* host.api(LocalAuthApi, { credential: "none" });
  return { host, administrator, browser };
});

tests(declarations, {
  "pair-issues-link": () =>
    Effect.gen(function* () {
      const { host, administrator } = yield* pairedBrowser;
      const link = yield* administrator.auth.pair();
      expect(host.normaliser.value({ ...link, url: Redacted.value(link.url) }))
        .toMatchInlineSnapshot(`
        {
          "expiresAt": "<t:+5m>",
          "url": "http://<loopback>/#pair=<id:1>",
        }
      `);
    }),
  "pair-needs-key": () =>
    Effect.gen(function* () {
      const { browser } = yield* pairedBrowser;
      expect(Schema.is(PairingUnauthorized)(yield* settled(browser.auth.pair()))).toBe(true);
    }),
  "pair-unpaired-browser-forbidden": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const sameOriginBrowser = yield* host.api(LocalAuthApi, {
        credential: "none",
        origin: host.baseUrl,
      });
      expect(Schema.is(AuthForbidden)(yield* settled(sameOriginBrowser.auth.pair()))).toBe(true);
    }),
  "pair-foreign-origin-forbidden": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const foreign = yield* host.api(LocalAuthApi, { origin: foreignOrigin });
      expect(Schema.is(AuthForbidden)(yield* settled(foreign.auth.pair()))).toBe(true);
    }),
  "exchange-once": () =>
    Effect.gen(function* () {
      const { administrator, browser } = yield* pairedBrowser;
      const token = tokenOf(yield* administrator.auth.pair());
      expect(yield* browser.auth.session()).toEqual({ authenticated: false });
      expect(yield* settled(browser.auth.exchange({ payload: { token } }))).toEqual({
        authenticated: true,
      });
      expect(yield* browser.auth.session()).toEqual({ authenticated: true });
      const reused = yield* settled(browser.auth.exchange({ payload: { token } }));
      expect(Schema.is(PairingRejected)(reused)).toBe(true);
    }),
  "rolling-dashboard-session": () =>
    Effect.gen(function* () {
      // Advance only the auth clock. A full host runs unrelated jobs every five seconds.
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const auth = yield* makeLocalAuth(crypto, directory);
      const pair = Effect.gen(function* () {
        const link = yield* auth.issue();
        return Redacted.value(yield* auth.exchange(link.token));
      });
      const active = yield* pair;
      const idle = yield* pair;
      yield* TestClock.adjust("89 days");
      expect(yield* auth.renewDashboard(active)).toBe(true);
      yield* TestClock.adjust("1 day");
      expect(yield* auth.renewDashboard(idle)).toBe(false);
      expect(yield* auth.valid(active)).toBe(true);
      yield* TestClock.adjust("88 days");
      expect(yield* auth.renewDashboard(active)).toBe(true);
      yield* TestClock.adjust("90 days");
      expect(yield* auth.renewDashboard(active)).toBe(false);
      expect(yield* auth.valid(active)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  "exchange-unknown-token-rejected": () =>
    Effect.gen(function* () {
      const { browser } = yield* pairedBrowser;
      const answer = yield* settled(
        browser.auth.exchange({ payload: { token: Redacted.make("a".repeat(64)) } }),
      );
      expect(Schema.is(PairingRejected)(answer)).toBe(true);
    }),
  "exchange-foreign-origin-forbidden": () =>
    Effect.gen(function* () {
      const { host, administrator, browser } = yield* pairedBrowser;
      const token = tokenOf(yield* administrator.auth.pair());
      const foreign = yield* host.api(LocalAuthApi, { credential: "none", origin: foreignOrigin });
      const answer = yield* settled(foreign.auth.exchange({ payload: { token } }));
      expect(Schema.is(AuthForbidden)(answer)).toBe(true);
      expect(yield* settled(browser.auth.exchange({ payload: { token } }))).toEqual({
        authenticated: true,
      });
    }),
  "session-foreign-origin-forbidden": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const foreign = yield* host.api(LocalAuthApi, { credential: "none", origin: foreignOrigin });
      expect(Schema.is(AuthForbidden)(yield* settled(foreign.auth.session()))).toBe(true);
    }),
  "logout-ends-session": () =>
    Effect.gen(function* () {
      const { administrator, browser } = yield* pairedBrowser;
      const token = tokenOf(yield* administrator.auth.pair());
      yield* browser.auth.exchange({ payload: { token } });
      expect(yield* browser.auth.logout()).toEqual({ authenticated: false });
      expect(yield* browser.auth.session()).toEqual({ authenticated: false });
    }),
  "logout-foreign-origin-forbidden": () =>
    Effect.gen(function* () {
      const { host, administrator, browser } = yield* pairedBrowser;
      yield* browser.auth.exchange({
        payload: { token: tokenOf(yield* administrator.auth.pair()) },
      });
      const foreign = yield* host.api(LocalAuthApi, { credential: "none", origin: foreignOrigin });
      expect(Schema.is(AuthForbidden)(yield* settled(foreign.auth.logout()))).toBe(true);
      expect(yield* browser.auth.session()).toEqual({ authenticated: true });
    }),
});
