// FILE: backgroundWorkReport.ts
// Purpose: Summarizes what is still working so a backgrounded desktop app knows when to quit.
// Layer: UI logic helper
// Depends on: The same running-chat signals the quit confirmation uses.

import type { DesktopBackgroundWorkReport } from "@synara/contracts";

import { canSessionAnswerPendingRequests } from "~/session-logic";

import {
  listRunningChatsFromDesktopStore,
  type RunningChatQuitCandidate,
  type RunningChatsQuitStoreSlice,
} from "./runningChatsQuitConfirmation";

interface BackgroundWorkCandidate extends RunningChatQuitCandidate {
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
  readonly archivedAt?: string | null | undefined;
}

export interface BackgroundWorkStoreSlice extends RunningChatsQuitStoreSlice {
  readonly sidebarThreadSummaryById: Readonly<Record<string, BackgroundWorkCandidate>>;
}

function sessionFor(
  state: BackgroundWorkStoreSlice,
  thread: BackgroundWorkCandidate,
): Parameters<typeof canSessionAnswerPendingRequests>[0] {
  const session = thread.session ?? state.threadSessionById?.[thread.id];
  return session?.status
    ? (session as Parameters<typeof canSessionAnswerPendingRequests>[0])
    : null;
}

export function summarizeBackgroundWork(
  state: BackgroundWorkStoreSlice,
): DesktopBackgroundWorkReport {
  const waitingThreadIds = Object.values(state.sidebarThreadSummaryById)
    .filter(
      (thread) =>
        (thread.hasPendingApprovals === true || thread.hasPendingUserInput === true) &&
        !thread.archivedAt &&
        // Same rule as the sidebar: a dead session can no longer take an answer.
        canSessionAnswerPendingRequests(sessionFor(state, thread)),
    )
    .map((thread) => thread.id)
    .toSorted();
  return {
    runningCount: listRunningChatsFromDesktopStore(state).length,
    waitingCount: waitingThreadIds.length,
    waitingThreadIds,
  };
}

export function backgroundWorkReportsEqual(
  left: DesktopBackgroundWorkReport | null,
  right: DesktopBackgroundWorkReport,
): boolean {
  return (
    left !== null &&
    left.runningCount === right.runningCount &&
    left.waitingCount === right.waitingCount &&
    left.waitingThreadIds.length === right.waitingThreadIds.length &&
    left.waitingThreadIds.every((id, index) => id === right.waitingThreadIds[index])
  );
}
