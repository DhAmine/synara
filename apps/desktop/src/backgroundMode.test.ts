import type { DesktopBackgroundWorkReport } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  BACKGROUND_IDLE_GRACE_MS,
  type BackgroundModeHost,
  makeBackgroundModeController,
  parseBackgroundWorkReport,
} from "./backgroundMode";

function report(
  runningCount: number,
  waitingThreadIds: ReadonlyArray<string> = [],
): DesktopBackgroundWorkReport {
  return { runningCount, waitingCount: waitingThreadIds.length, waitingThreadIds };
}

function makeHost() {
  const calls: string[] = [];
  const timers: Array<{ ms: number; fn: () => void; cancelled: boolean }> = [];
  const host: BackgroundModeHost = {
    hideApp: () => calls.push("hide"),
    showApp: () => calls.push("show"),
    setTray: (counts) =>
      calls.push(counts ? `tray:${counts.runningCount}/${counts.waitingCount}` : "tray:off"),
    notifyFinished: () => calls.push("notify:finished"),
    notifyNeedsInput: (threadId) => calls.push(`notify:input:${threadId}`),
    quit: () => calls.push("quit"),
    setTimer: (ms, fn) => {
      const timer = { ms, fn, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
  const fireTimers = () => {
    for (const timer of timers.splice(0)) {
      if (!timer.cancelled) timer.fn();
    }
  };
  const liveTimers = () => timers.filter((timer) => !timer.cancelled);
  return { host, calls, fireTimers, liveTimers };
}

describe("background mode controller", () => {
  it("enter hides the app and shows the tray with current counts", () => {
    const { host, calls } = makeHost();
    const controller = makeBackgroundModeController(host);
    controller.onReport(report(2));
    controller.enter();
    expect(controller.isActive()).toBe(true);
    expect(calls).toEqual(["hide", "tray:2/0"]);
  });

  it("quits after the idle grace once work reaches zero", () => {
    const { host, calls, fireTimers, liveTimers } = makeHost();
    const controller = makeBackgroundModeController(host);
    controller.onReport(report(1));
    controller.enter();
    controller.onReport(report(0));
    expect(liveTimers().map((timer) => timer.ms)).toEqual([BACKGROUND_IDLE_GRACE_MS]);
    expect(calls).not.toContain("quit");
    fireTimers();
    expect(calls.slice(-2)).toEqual(["notify:finished", "quit"]);
    expect(calls.filter((call) => call === "quit")).toHaveLength(1);
  });

  it("does not quit when work resumes inside the grace", () => {
    const { host, calls, fireTimers } = makeHost();
    const controller = makeBackgroundModeController(host);
    controller.onReport(report(1));
    controller.enter();
    controller.onReport(report(0));
    controller.onReport(report(1));
    fireTimers();
    expect(calls).not.toContain("quit");
    expect(controller.isActive()).toBe(true);
  });

  it("never quits while a chat waits for input, and notifies once per thread", () => {
    const { host, calls, fireTimers, liveTimers } = makeHost();
    const controller = makeBackgroundModeController(host);
    controller.onReport(report(1));
    controller.enter();
    controller.onReport(report(0, ["a"]));
    controller.onReport(report(0, ["a"]));
    controller.onReport(report(0, ["a", "b"]));
    expect(liveTimers()).toHaveLength(0);
    fireTimers();
    expect(calls).not.toContain("quit");
    expect(calls.filter((call) => call.startsWith("notify:input"))).toEqual([
      "notify:input:a",
      "notify:input:b",
    ]);
  });

  it("enters straight into the idle countdown when nothing is running", () => {
    const { host, liveTimers } = makeHost();
    const controller = makeBackgroundModeController(host);
    controller.onReport(report(0));
    controller.enter();
    expect(liveTimers()).toHaveLength(1);
  });

  it("exit cancels a pending idle quit, removes the tray and shows the app", () => {
    const { host, calls, fireTimers } = makeHost();
    const controller = makeBackgroundModeController(host);
    controller.onReport(report(1));
    controller.enter();
    controller.onReport(report(0));
    controller.exit();
    fireTimers();
    expect(controller.isActive()).toBe(false);
    expect(calls).not.toContain("quit");
    expect(calls.slice(-2)).toEqual(["tray:off", "show"]);
  });

  it("re-entering notifies again for a thread that was already announced", () => {
    const { host, calls } = makeHost();
    const controller = makeBackgroundModeController(host);
    controller.onReport(report(0, ["a"]));
    controller.enter();
    controller.exit();
    controller.enter();
    expect(calls.filter((call) => call === "notify:input:a")).toHaveLength(2);
  });

  it("renderer gone while active shows the app and does not quit", () => {
    const { host, calls, fireTimers } = makeHost();
    const controller = makeBackgroundModeController(host);
    controller.onReport(report(0));
    controller.enter();
    controller.onRendererGone();
    fireTimers();
    expect(controller.isActive()).toBe(false);
    expect(calls).toContain("show");
    expect(calls).not.toContain("quit");
  });

  it("reports while inactive change nothing", () => {
    const { host, calls, liveTimers } = makeHost();
    const controller = makeBackgroundModeController(host);
    controller.onReport(report(0, ["a"]));
    controller.onReport(report(0));
    controller.exit();
    controller.onRendererGone();
    expect(calls).toEqual([]);
    expect(liveTimers()).toHaveLength(0);
  });
});

describe("parseBackgroundWorkReport", () => {
  it("accepts a well-formed report", () => {
    expect(
      parseBackgroundWorkReport({ runningCount: 1, waitingCount: 1, waitingThreadIds: ["a"] }),
    ).toEqual({ runningCount: 1, waitingCount: 1, waitingThreadIds: ["a"] });
  });

  it("rejects malformed payloads", () => {
    expect(parseBackgroundWorkReport(null)).toBeNull();
    expect(parseBackgroundWorkReport("x")).toBeNull();
    expect(
      parseBackgroundWorkReport({ runningCount: -1, waitingCount: 0, waitingThreadIds: [] }),
    ).toBeNull();
    expect(
      parseBackgroundWorkReport({ runningCount: Infinity, waitingCount: 0, waitingThreadIds: [] }),
    ).toBeNull();
    expect(
      parseBackgroundWorkReport({ runningCount: 0, waitingCount: 1, waitingThreadIds: [1] }),
    ).toBeNull();
  });
});
