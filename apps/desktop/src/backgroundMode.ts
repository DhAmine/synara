// FILE: backgroundMode.ts
// Purpose: Keeps agents running with the app hidden after "Finish in background",
//          and quits once nothing is working or waiting on the user.
// Layer: Desktop quit policy (pure; Electron effects are injected)
// Depends on: Renderer background-work reports.

import type { DesktopBackgroundWorkReport } from "@synara/contracts";

/** Quiet time with nothing working before the app quits; covers gaps between queued turns. */
export const BACKGROUND_IDLE_GRACE_MS = 10_000;

export interface BackgroundModeHost {
  hideApp(): void;
  showApp(): void;
  setTray(counts: { readonly runningCount: number; readonly waitingCount: number } | null): void;
  notifyFinished(): void;
  notifyNeedsInput(threadId: string): void;
  quit(): void;
  /** Schedules `fn` after `ms`; returns a cancel function. */
  setTimer(ms: number, fn: () => void): () => void;
}

export interface BackgroundModeController {
  /** Hide the app and keep it alive until the latest report says nothing is left. */
  enter(): void;
  /** Leave background mode and show the app again. No-op when inactive. */
  exit(): void;
  isActive(): boolean;
  /** Called for every renderer report, active or not. */
  onReport(report: DesktopBackgroundWorkReport): void;
  /** The hidden renderer died: its counts can no longer be trusted, so show the app. */
  onRendererGone(): void;
}

const EMPTY_REPORT: DesktopBackgroundWorkReport = {
  runningCount: 0,
  waitingCount: 0,
  waitingThreadIds: [],
};

function isIdle(report: DesktopBackgroundWorkReport): boolean {
  return report.runningCount === 0 && report.waitingCount === 0;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function makeBackgroundModeController(
  host: BackgroundModeHost,
  options: { readonly idleGraceMs?: number } = {},
): BackgroundModeController {
  const idleGraceMs = options.idleGraceMs ?? BACKGROUND_IDLE_GRACE_MS;
  let active = false;
  let latest: DesktopBackgroundWorkReport = EMPTY_REPORT;
  let cancelIdleQuit: (() => void) | null = null;
  const announcedWaiting = new Set<string>();

  const stopIdleQuit = () => {
    cancelIdleQuit?.();
    cancelIdleQuit = null;
  };

  const apply = () => {
    host.setTray({ runningCount: latest.runningCount, waitingCount: latest.waitingCount });
    for (const threadId of latest.waitingThreadIds) {
      if (announcedWaiting.has(threadId)) continue;
      announcedWaiting.add(threadId);
      host.notifyNeedsInput(threadId);
    }
    if (!isIdle(latest)) {
      stopIdleQuit();
      return;
    }
    if (cancelIdleQuit) return;
    cancelIdleQuit = host.setTimer(idleGraceMs, () => {
      cancelIdleQuit = null;
      if (!active || !isIdle(latest)) return;
      active = false;
      host.setTray(null);
      host.notifyFinished();
      host.quit();
    });
  };

  const exit = () => {
    if (!active) return;
    active = false;
    stopIdleQuit();
    host.setTray(null);
    host.showApp();
  };

  return {
    enter: () => {
      if (active) return;
      active = true;
      announcedWaiting.clear();
      host.hideApp();
      apply();
    },
    exit,
    isActive: () => active,
    onReport: (report) => {
      latest = report;
      if (active) apply();
    },
    onRendererGone: exit,
  };
}

export function parseBackgroundWorkReport(payload: unknown): DesktopBackgroundWorkReport | null {
  if (payload == null || typeof payload !== "object") return null;
  const record = payload as {
    readonly runningCount?: unknown;
    readonly waitingCount?: unknown;
    readonly waitingThreadIds?: unknown;
  };
  if (!isCount(record.runningCount) || !isCount(record.waitingCount)) return null;
  if (
    !Array.isArray(record.waitingThreadIds) ||
    !record.waitingThreadIds.every((id) => typeof id === "string" && id.length > 0)
  ) {
    return null;
  }
  return {
    runningCount: record.runningCount,
    waitingCount: record.waitingCount,
    waitingThreadIds: record.waitingThreadIds as string[],
  };
}
