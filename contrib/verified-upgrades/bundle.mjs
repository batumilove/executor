import { bundleStandalone } from "./ci/src/implementation/recipes/runtime.ts";
import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
await Effect.runPromise(
  bundleStandalone(process.cwd(), process.argv[2] + "/standalone-bundle.mjs").pipe(
    Effect.provide(NodeServices.layer),
  ),
);
