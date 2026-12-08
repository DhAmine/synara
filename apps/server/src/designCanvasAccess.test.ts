// FILE: designCanvasAccess.test.ts
// Purpose: The canvas gate follows the lean build switch alone: access, the stable refusal,
//          and the library store refusing writes while the canvas is off.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  DESIGN_CANVAS_UNAVAILABLE_CODE,
  DESIGN_CANVAS_UNAVAILABLE_MESSAGE,
  WsRpcError,
} from "@synara/contracts";
import { LEAN_FEATURES } from "@synara/shared/leanFeatures";
import { afterEach, describe, expect, it } from "vitest";

import { makeCanvasLibraryStore } from "./canvasLibraryStore";
import {
  designCanvasAccess,
  isDesignCanvasEnabled,
  requireDesignCanvas,
} from "./designCanvasAccess";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("design canvas access", () => {
  it("follows the lean design switch without any account", () => {
    expect(isDesignCanvasEnabled()).toBe(LEAN_FEATURES.design);
    expect(designCanvasAccess()).toEqual({
      access: LEAN_FEATURES.design ? "granted" : "locked",
    });
  });

  it.runIf(!LEAN_FEATURES.design)("refuses with the stable unavailable error", () => {
    let refusal: unknown;
    try {
      requireDesignCanvas();
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(WsRpcError);
    expect(refusal).toMatchObject({
      code: DESIGN_CANVAS_UNAVAILABLE_CODE,
      message: DESIGN_CANVAS_UNAVAILABLE_MESSAGE,
      retryable: false,
    });
  });

  it.runIf(LEAN_FEATURES.design)("admits canvas calls when the build enables it", () => {
    expect(() => requireDesignCanvas()).not.toThrow();
  });
});

describe.runIf(!LEAN_FEATURES.design)("canvas library store with the canvas off", () => {
  it("refuses every write and creates no library files", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "synara-canvas-locked-"));
    directories.push(directory);
    const store = makeCanvasLibraryStore(directory);
    for (const write of [
      () => store.create({ id: "second", title: "Second" }),
      () => store.update({ id: "work", title: "Renamed" }),
      () => store.createFolder({ id: "folder", title: "Folder" }),
      () => store.duplicate({ workId: "work", id: "copy", title: "Copy" }),
    ])
      await expect(write()).rejects.toMatchObject({ code: DESIGN_CANVAS_UNAVAILABLE_CODE });
    await expect(readdir(path.join(directory, "design-canvases", "library"))).rejects.toThrow();
  });
});
