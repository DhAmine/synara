import { describe, expect, it } from "vitest";

import { backgroundWorkReportsEqual, summarizeBackgroundWork } from "./backgroundWorkReport";

describe("summarizeBackgroundWork", () => {
  it("counts running and connecting chats", () => {
    const report = summarizeBackgroundWork({
      sidebarThreadSummaryById: {
        a: { id: "a", title: "A", session: { status: "running" } },
        b: { id: "b", title: "B", session: { status: "connecting" } },
        c: { id: "c", title: "C", session: { status: "idle" } },
      },
    });
    expect(report).toEqual({ runningCount: 2, waitingCount: 0, waitingThreadIds: [] });
  });

  it("counts chats waiting on approval or input", () => {
    const report = summarizeBackgroundWork({
      sidebarThreadSummaryById: {
        b: { id: "b", title: "B", hasPendingUserInput: true },
        a: { id: "a", title: "A", hasPendingApprovals: true },
        c: { id: "c", title: "C", hasPendingApprovals: false },
      },
    });
    expect(report).toEqual({ runningCount: 0, waitingCount: 2, waitingThreadIds: ["a", "b"] });
  });

  it("ignores requests nobody can answer: dead sessions and archived chats", () => {
    const report = summarizeBackgroundWork({
      sidebarThreadSummaryById: {
        a: { id: "a", title: "A", hasPendingApprovals: true, session: { status: "closed" } },
        b: { id: "b", title: "B", hasPendingUserInput: true, archivedAt: "2026-01-01" },
        c: { id: "c", title: "C", hasPendingApprovals: true },
      },
      threadSessionById: { c: { status: "error" } },
    });
    expect(report).toEqual({ runningCount: 0, waitingCount: 0, waitingThreadIds: [] });
  });

  it("empty store reports zero", () => {
    expect(summarizeBackgroundWork({ sidebarThreadSummaryById: {} })).toEqual({
      runningCount: 0,
      waitingCount: 0,
      waitingThreadIds: [],
    });
  });
});

describe("backgroundWorkReportsEqual", () => {
  it("compares counts and waiting ids", () => {
    const base = { runningCount: 1, waitingCount: 1, waitingThreadIds: ["a"] };
    expect(backgroundWorkReportsEqual(base, { ...base, waitingThreadIds: ["a"] })).toBe(true);
    expect(backgroundWorkReportsEqual(base, { ...base, waitingThreadIds: ["b"] })).toBe(false);
    expect(backgroundWorkReportsEqual(base, { ...base, runningCount: 2 })).toBe(false);
    expect(backgroundWorkReportsEqual(null, base)).toBe(false);
  });
});
