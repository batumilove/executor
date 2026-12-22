import { Effect, Layer } from "effect";

import { McpErrorReporter, type Principal } from "@executor-js/host-mcp";
import {
  McpEngineBuildError,
  type McpBuildServer,
  type McpBuildServerOptions,
} from "@executor-js/host-mcp/in-memory-session-store";
import { createExecutorMcpServer } from "@executor-js/host-mcp/tool-server";

import { ErrorCapture } from "../observability";
import { CodeExecutorProvider, EngineDecorator, makeExecutionStack } from "./execution-stack";
import { DbProvider } from "./executor-fuma-db";
import { HostConfig, PluginsProvider, RequestOrgSlug } from "./scoped-executor";

// ---------------------------------------------------------------------------
// Shared in-process MCP host helpers.
//
// In-process hosts supply their execution stack and error capture layers.
// Cloud builds its engine inside the session's Durable Object.
// ---------------------------------------------------------------------------

/** The five execution-stack seams a host fully provides (no residual). */
export type McpExecutionStackLayer = Layer.Layer<
  DbProvider | PluginsProvider | HostConfig | CodeExecutorProvider | EngineDecorator
>;

/**
 * Build the per-session MCP server factory over a host's execution stack:
 * `makeExecutionStack` → engine → `createExecutorMcpServer`.
 */
export const makeMcpBuildServer =
  (executionStack: McpExecutionStackLayer): McpBuildServer =>
  (principal: Principal, options?: McpBuildServerOptions) =>
    makeExecutionStack(
      principal.accountId,
      principal.organizationId,
      principal.organizationName,
    ).pipe(
      Effect.map(({ engine }) => engine),
      // Pin browser-handoff URLs to the principal's org slug when present;
      // absent slug leaves the service unprovided and the URL stays bare.
      principal.organizationSlug !== undefined
        ? Effect.provideService(RequestOrgSlug, { slug: principal.organizationSlug })
        : (effect) => effect,
      Effect.provide(executionStack),
      Effect.mapError((cause) => new McpEngineBuildError({ cause })),
      Effect.flatMap((engine) =>
        createExecutorMcpServer({ engine, ...(options ?? {}) }).pipe(
          Effect.map((mcpServer) => ({ mcpServer, engine })),
        ),
      ),
    );

/**
 * The standard console `McpErrorReporter` seam: route an orchestration defect
 * the MCP envelope would otherwise swallow into a 500 through the host's
 * `ErrorCapture`, so operators still see it. Cloud uses Sentry separately.
 */
export const makeConsoleMcpErrorReporter = (
  errorCapture: Layer.Layer<ErrorCapture>,
): Layer.Layer<McpErrorReporter> =>
  Layer.effect(
    McpErrorReporter,
    Effect.gen(function* () {
      const capture = yield* ErrorCapture;
      return { report: (cause) => Effect.asVoid(capture.captureException(cause)) };
    }),
  ).pipe(Layer.provide(errorCapture));
