import { TASKS_UNAVAILABLE_ERROR_CODE } from "@synara/contracts";
import { afterAll, describe, expect, it, vi } from "vitest";

import { isTasksRefusal, isTasksSurfaceEnabled, noteTasksRefusal } from "./tasksSurface";

// Upstream suite for features the lean fork turns off (packages/shared/src/leanFeatures.ts).
// SYNARA_LEAN=off brings them back for this file only.
const previousLean = vi.hoisted(() => {
  const previous = process.env.SYNARA_LEAN;
  process.env.SYNARA_LEAN = "off";
  return previous;
});
afterAll(() => {
  if (previousLean === undefined) delete process.env.SYNARA_LEAN;
  else process.env.SYNARA_LEAN = previousLean;
});

describe("tasksSurface", () => {
  it("turns Tasks off for the session once the server refuses it", () => {
    // Tests have no desktop protocol, so the build offers Tasks in Stable and Beta.
    expect(isTasksSurfaceEnabled()).toBe(true);

    expect(noteTasksRefusal(new Error("Socket closed"))).toBe(false);
    expect(isTasksSurfaceEnabled()).toBe(true);

    const refusal = {
      code: TASKS_UNAVAILABLE_ERROR_CODE,
      message: "Tasks is unavailable on this server.",
    };
    expect(isTasksRefusal(refusal)).toBe(true);
    expect(noteTasksRefusal(refusal)).toBe(true);
    expect(isTasksSurfaceEnabled()).toBe(false);
  });
});
