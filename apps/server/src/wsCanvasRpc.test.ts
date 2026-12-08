// FILE: wsCanvasRpc.test.ts
// Purpose: Every `canvas.*` RPC and the canvas event stream refuse while the build turns the
//          canvas off (the stable unavailable error, nothing written) and serve when it is on.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  type CanvasStreamEvent,
  DESIGN_CANVAS_UNAVAILABLE_CODE,
  DESIGN_CANVAS_UNAVAILABLE_MESSAGE,
  WS_METHODS,
  WsRpcError,
} from "@synara/contracts";
import { LEAN_FEATURES } from "@synara/shared/leanFeatures";
import { Cause, Effect, Exit, Schema, Stream } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { makeCanvasRpcHandlers } from "./wsCanvasRpc";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function setup() {
  const stateDir = await mkdtemp(path.join(tmpdir(), "synara-canvas-rpc-"));
  directories.push(stateDir);
  const handlers = makeCanvasRpcHandlers({
    stateDir,
    projectExists: () => Effect.succeed(true),
    guardEventStream: (_clientId, stream) => stream,
    toRpcError: (cause, fallbackMessage) =>
      Schema.is(WsRpcError)(cause) ? cause : new WsRpcError({ message: fallbackMessage }),
  });
  return { stateDir, handlers };
}

type AnyHandler = (input: unknown, options: { clientId: number }) => unknown;

/** Inputs that would succeed or fail on their own merits; the gate must answer first. */
const inputs: Record<string, unknown> = {
  [WS_METHODS.canvasCreate]: { id: "work", title: "Work" },
  [WS_METHODS.canvasCreateFolder]: { id: "folder", title: "Folder" },
  [WS_METHODS.canvasUpdate]: { id: "work", title: "Renamed" },
  [WS_METHODS.canvasDuplicate]: { workId: "work", id: "copy", title: "Copy" },
  [WS_METHODS.canvasList]: {},
  [WS_METHODS.canvasGet]: { workId: "work" },
};

describe("canvas RPCs", () => {
  it("cover exactly the canvas.* methods", async () => {
    const { handlers } = await setup();
    const canvasMethods = Object.values(WS_METHODS).filter((method) =>
      method.startsWith("canvas."),
    );
    expect(Object.keys(handlers).toSorted()).toEqual(canvasMethods.toSorted());
  });

  it.runIf(!LEAN_FEATURES.design)(
    "refuse every method and the event stream while the canvas is off, writing nothing",
    async () => {
      const { stateDir, handlers } = await setup();
      for (const [method, handler] of Object.entries(handlers) as Array<[string, AnyHandler]>) {
        const result = handler(inputs[method] ?? {}, { clientId: 1 });
        const exit = Stream.isStream(result)
          ? await Effect.runPromiseExit(
              Stream.runCollect(result as Stream.Stream<unknown, unknown>),
            )
          : await Effect.runPromiseExit(result as Effect.Effect<unknown, unknown>);
        expect(Exit.isFailure(exit), method).toBe(true);
        if (Exit.isFailure(exit))
          expect(Cause.squash(exit.cause), method).toMatchObject({
            code: DESIGN_CANVAS_UNAVAILABLE_CODE,
            message: DESIGN_CANVAS_UNAVAILABLE_MESSAGE,
          });
      }
      expect(await readdir(stateDir)).toEqual([]);
    },
  );

  it.runIf(LEAN_FEATURES.design)("serve when the build enables the canvas", async () => {
    const { handlers } = await setup();
    await Effect.runPromise(handlers[WS_METHODS.canvasCreate]({ id: "work", title: "Work" }));
    const listed = await Effect.runPromise(handlers[WS_METHODS.canvasList]({}));
    expect(listed.works.map((work) => work.id)).toEqual(["work"]);
  });
});
