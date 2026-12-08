import * as NodeServices from "@effect/platform-node/NodeServices";
import type * as Acp from "@agentclientprotocol/sdk";
import { ThreadId, type ProviderRuntimeEvent } from "@synara/contracts";
import { Effect, Fiber, FileSystem, Layer, Scope, Stream } from "effect";
import { describe, expect, it } from "vitest";

import { ServerConfig } from "../../config";
import type { CustomAcpRuntimeInput } from "../acp/CustomAcpSupport";
import { makeFakeAcpSessionRuntime } from "../acp/testing/fakeAcpSessionRuntime";
import { CustomAcpAdapter } from "../Services/CustomAcpAdapter";
import { makeCustomAcpAdapterLive } from "./CustomAcpAdapter";

const runWithAdapter = <A>(
  makeRuntime: NonNullable<Parameters<typeof makeCustomAcpAdapterLive>[1]>["makeRuntime"],
  body: (
    adapter: CustomAcpAdapter["Service"],
  ) => Effect.Effect<A, unknown, FileSystem.FileSystem | Scope.Scope>,
) => {
  const layer = makeCustomAcpAdapterLive(
    { binaryPath: "fake-acp-agent", args: ["acp"] },
    makeRuntime ? { makeRuntime } : {},
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "custom-acp-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* CustomAcpAdapter;
      return yield* body(adapter);
    }).pipe(Effect.provide(layer), Effect.scoped) as Effect.Effect<A>,
  );
};

describe("CustomAcpAdapter", () => {
  it("starts a session, sends a prompt, and completes the turn", async () => {
    const runtimeInputs: CustomAcpRuntimeInput[] = [];
    const prompts: Acp.PromptRequest["prompt"][] = [];
    const fake = makeFakeAcpSessionRuntime({
      sessionId: "custom-acp-session",
      prompt: (payload) => {
        prompts.push(payload.prompt);
        return Effect.succeed({ stopReason: "end_turn" } as Acp.PromptResponse);
      },
    });

    const events = await runWithAdapter(
      (input) => {
        runtimeInputs.push(input);
        return Effect.succeed(fake);
      },
      (adapter) =>
        Effect.gen(function* () {
          expect(adapter.provider).toBe("customAcp");
          const threadId = ThreadId.makeUnsafe("thread-custom-acp");
          const collected = yield* adapter.streamEvents.pipe(
            Stream.takeUntil((event) => event.type === "turn.completed"),
            Stream.runCollect,
            Effect.forkChild,
          );
          const session = yield* adapter.startSession({
            provider: "customAcp",
            threadId,
            runtimeMode: "approval-required",
            cwd: process.cwd(),
            providerOptions: { customAcp: { binaryPath: "gemini", args: ["--experimental-acp"] } },
          });
          expect(session.provider).toBe("customAcp");
          yield* adapter.sendTurn({ threadId, input: "Hello agent", attachments: [] });
          const result = Array.from(yield* Fiber.join(collected)) as ProviderRuntimeEvent[];
          yield* adapter.stopAll();
          return result;
        }),
    );

    // The per-session command and arguments override the provider defaults.
    expect(runtimeInputs[0]?.customAcpSettings).toMatchObject({
      binaryPath: "gemini",
      args: ["--experimental-acp"],
    });
    expect(JSON.stringify(prompts)).toContain("Hello agent");
    const completed = events.find((event) => event.type === "turn.completed");
    expect(completed).toMatchObject({
      provider: "customAcp",
      payload: { state: "completed", stopReason: "end_turn" },
    });
  });
});
