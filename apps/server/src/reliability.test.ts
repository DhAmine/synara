import { afterEach, describe, expect, it, vi } from "vitest";

import { reportReliabilityIssue } from "./reliability";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("server reliability logging", () => {
  it("logs each fixed code locally", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    reportReliabilityIssue("recovery.crash_resume_failed");
    reportReliabilityIssue("provider.event_retry");
    expect(warn.mock.calls).toEqual([
      ["[synara] Reliability issue: recovery.crash_resume_failed"],
      ["[synara] Reliability issue: provider.event_retry"],
    ]);
  });
});
