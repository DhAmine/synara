// FILE: ProviderCommandReactor.bareMode.test.ts
// Purpose: ProviderCommandReactor cases for bare mode: the app-wide default, the per-thread
//          toggle restarting the session at the next turn, and deferral during a live turn.
// Layer: Orchestration integration tests
// Depends on: providerCommandReactorHarness (ProviderCommandReactorLive with in-memory provider
//             and persistence services).

import { CommandId, DEFAULT_PROVIDER_INTERACTION_MODE, ThreadId } from "@synara/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  asMessageId,
  asTurnId,
  useProviderCommandReactorHarness,
  waitFor,
} from "../testing/providerCommandReactorHarness.ts";

describe("ProviderCommandReactor bare mode", () => {
  const { createHarness, dispatchHarnessUserTurn, setHarnessSession, settleLiveTurn } =
    useProviderCommandReactorHarness();
  const threadId = ThreadId.makeUnsafe("thread-1");

  const setBareMode = (
    harness: Awaited<ReturnType<typeof createHarness>>,
    bareMode: boolean,
    tag: string,
  ) =>
    Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.meta.update",
        commandId: CommandId.makeUnsafe(`bare-mode-${tag}`),
        threadId,
        bareMode,
      }),
    );

  it("starts a thread without its own choice bare when the app default is on", async () => {
    const harness = await createHarness({ serverSettings: { defaultBareMode: true } });
    await dispatchHarnessUserTurn(harness, {
      messageId: "bare-default-message",
      text: "hello",
      createdAt: new Date().toISOString(),
    });
    await waitFor(() => harness.sendTurn.mock.calls.length === 1);
    expect(harness.startSession.mock.calls[0]?.[1]).toMatchObject({
      bareMode: true,
      enableComputerControl: false,
    });
  });

  it("lets the thread's own choice override the app default", async () => {
    const harness = await createHarness({ serverSettings: { defaultBareMode: true } });
    await setBareMode(harness, false, "override");
    await dispatchHarnessUserTurn(harness, {
      messageId: "bare-override-message",
      text: "hello",
      createdAt: new Date().toISOString(),
    });
    await waitFor(() => harness.sendTurn.mock.calls.length === 1);
    expect(harness.startSession.mock.calls[0]?.[1].bareMode).toBeUndefined();
  });

  it("restarts an idle session with its resume cursor when the toggle changes", async () => {
    const harness = await createHarness();
    const createdAt = new Date().toISOString();
    await dispatchHarnessUserTurn(harness, {
      messageId: "bare-toggle-first",
      text: "first",
      createdAt,
    });
    await waitFor(() => harness.sendTurn.mock.calls.length === 1);
    expect(harness.startSession.mock.calls[0]?.[1].bareMode).toBeUndefined();

    harness.setRuntimeSessionTurnState({ threadId, status: "ready" });
    await setHarnessSession(harness, {
      commandId: "bare-toggle-ready",
      status: "ready",
      at: createdAt,
    });
    await setBareMode(harness, true, "toggle-on");
    await dispatchHarnessUserTurn(harness, {
      messageId: "bare-toggle-second",
      text: "second",
      createdAt,
    });
    await waitFor(() => harness.sendTurn.mock.calls.length === 2);
    expect(harness.startSession).toHaveBeenCalledTimes(2);
    const restart = harness.startSession.mock.calls[1]?.[1];
    expect(restart).toMatchObject({ bareMode: true, enableComputerControl: false });
    expect(restart?.resumeCursor).toEqual({ opaque: "resume-1" });

    // An unchanged toggle reuses the bare session.
    harness.setRuntimeSessionTurnState({ threadId, status: "ready" });
    await setHarnessSession(harness, {
      commandId: "bare-toggle-ready-2",
      status: "ready",
      at: createdAt,
    });
    await dispatchHarnessUserTurn(harness, {
      messageId: "bare-toggle-third",
      text: "third",
      createdAt,
    });
    await waitFor(() => harness.sendTurn.mock.calls.length === 3);
    expect(harness.startSession).toHaveBeenCalledTimes(2);
  });

  it("waits for a live turn to end before applying the toggle", async () => {
    const harness = await createHarness();
    const createdAt = new Date().toISOString();
    await dispatchHarnessUserTurn(harness, {
      messageId: "bare-live-first",
      text: "first",
      createdAt,
    });
    await waitFor(() => harness.sendTurn.mock.calls.length === 1);

    const liveTurnId = asTurnId("bare-live-turn");
    harness.setRuntimeSessionTurnState({
      threadId,
      status: "running",
      runtimeMode: "approval-required",
      activeTurnId: liveTurnId,
    });
    await setHarnessSession(harness, {
      commandId: "bare-live-running",
      status: "running",
      activeTurnId: liveTurnId,
      at: createdAt,
    });
    await setBareMode(harness, true, "live");
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.makeUnsafe("bare-live-steer"),
        threadId,
        message: {
          messageId: asMessageId("bare-live-steer-message"),
          role: "user",
          text: "keep going",
          attachments: [],
        },
        dispatchMode: "steer",
        runtimeMode: "approval-required",
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        createdAt,
      }),
    );
    await waitFor(() => harness.steerTurn.mock.calls.length === 1);
    expect(harness.startSession).toHaveBeenCalledTimes(1);
    expect(harness.interruptTurn).not.toHaveBeenCalled();

    await settleLiveTurn(harness, { turnId: liveTurnId, eventId: "bare-live-completed" });
    await setHarnessSession(harness, {
      commandId: "bare-live-ready",
      status: "ready",
      at: createdAt,
    });
    await dispatchHarnessUserTurn(harness, {
      messageId: "bare-live-after",
      text: "after",
      createdAt,
    });
    await waitFor(() => harness.startSession.mock.calls.length === 2);
    expect(harness.startSession.mock.calls[1]?.[1].bareMode).toBe(true);
  });
});
