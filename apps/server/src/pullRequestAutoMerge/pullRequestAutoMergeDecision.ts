// FILE: pullRequestAutoMergeDecision.ts
// Purpose: Pure decisions for opt-in Auto-merge: given a watched pull request's stored state,
//          its chat, and what GitHub reports now, decide whether to wait, stop watching, or
//          merge. The server merges only rows in `synara` mode (GitHub merges `github` rows
//          itself), and only when nothing blocks the merge.
// Layer: Server background service logic (no I/O)

import type { PullRequestAutoMergeState } from "@synara/contracts";

import type { ChangeRequestMergeReadiness } from "../changeRequests/Services/ChangeRequestHost.ts";

/** Why an enabled Auto-merge is still waiting. */
export type PullRequestAutoMergeBlocker =
  | "draft"
  | "conflicts"
  | "changes-requested"
  | "review-required"
  | "checks-failing"
  | "checks-pending"
  | "blocked"
  | "unknown"
  | "github"
  | "gitlab";

export type PullRequestAutoMergeStopReason =
  | "merged"
  | "closed"
  | "thread-unavailable"
  | "disabled-on-github"
  | "disabled-on-gitlab";

export type PullRequestAutoMergeDecision =
  | { readonly type: "wait"; readonly blocker: PullRequestAutoMergeBlocker }
  | { readonly type: "stop"; readonly reason: PullRequestAutoMergeStopReason }
  | { readonly type: "merge"; readonly headSha: string };

/** GitHub's `mergeStateStatus` values that mean branch rules still block the merge. */
const BLOCKED_MERGE_STATES = new Set(["BLOCKED", "BEHIND", "UNKNOWN"]);

export function decidePullRequestAutoMerge(input: {
  readonly state: PullRequestAutoMergeState;
  readonly thread: { readonly archivedAt?: string | null | undefined } | null;
  /** Null when the host could not be read this time. */
  readonly pullRequest: ChangeRequestMergeReadiness | null;
}): PullRequestAutoMergeDecision {
  const { state, thread, pullRequest } = input;
  if (thread === null || thread.archivedAt != null) {
    return { type: "stop", reason: "thread-unavailable" };
  }
  if (pullRequest === null) return { type: "wait", blocker: "unknown" };
  if (pullRequest.state === "merged") return { type: "stop", reason: "merged" };
  if (pullRequest.state === "closed") return { type: "stop", reason: "closed" };
  if (state.status === "paused") return { type: "wait", blocker: "unknown" };

  if (state.mode === "github") {
    // GitHub merges it; the watcher only notices the merge or GitHub dropping the request
    // (for example after a push from someone without write access).
    return pullRequest.autoMergeEnabled
      ? { type: "wait", blocker: "github" }
      : { type: "stop", reason: "disabled-on-github" };
  }
  if (state.mode === "gitlab") {
    // GitLab merges it when the pipeline succeeds; same watch as a `github` row.
    return pullRequest.autoMergeEnabled
      ? { type: "wait", blocker: "gitlab" }
      : { type: "stop", reason: "disabled-on-gitlab" };
  }

  const blocker = pullRequestAutoMergeBlocker(pullRequest);
  if (blocker !== null) return { type: "wait", blocker };
  // Checked by the blocker above; kept for the type narrowing.
  if (pullRequest.headSha === null) return { type: "wait", blocker: "unknown" };
  return { type: "merge", headSha: pullRequest.headSha };
}

/** First reason the server must not merge the pull request yet, or null when it may. */
export function pullRequestAutoMergeBlocker(
  pullRequest: ChangeRequestMergeReadiness,
): PullRequestAutoMergeBlocker | null {
  if (pullRequest.isDraft) return "draft";
  if (pullRequest.mergeability === "conflicting" || pullRequest.mergeStateStatus === "DIRTY") {
    return "conflicts";
  }
  if (pullRequest.reviewDecision === "CHANGES_REQUESTED") return "changes-requested";
  if (pullRequest.reviewDecision === "REVIEW_REQUIRED") return "review-required";
  if (
    pullRequest.checks.some((check) => check.status === "failure" || check.status === "cancelled")
  ) {
    return "checks-failing";
  }
  if (pullRequest.checks.some((check) => check.status === "pending")) return "checks-pending";
  if (pullRequest.mergeability !== "mergeable" || pullRequest.headSha === null) return "unknown";
  if (
    pullRequest.mergeStateStatus !== null &&
    BLOCKED_MERGE_STATES.has(pullRequest.mergeStateStatus)
  ) {
    return "blocked";
  }
  return null;
}

/**
 * Blockers that only a person can clear (a review, marking ready, resolving conflicts) are
 * polled less often than running checks; a `github` row only waits for GitHub to merge.
 */
export function pullRequestAutoMergePollDelayMs(decision: PullRequestAutoMergeDecision): number {
  if (decision.type !== "wait") return 0;
  switch (decision.blocker) {
    case "checks-pending":
    case "checks-failing":
    case "unknown":
    case "blocked":
      return 0;
    case "draft":
    case "conflicts":
    case "changes-requested":
    case "review-required":
    case "github":
    case "gitlab":
      return 5 * 60_000;
  }
}

/** A merge the host refused only because the head moved since the readiness read. */
export function isHeadMovedMergeError(detail: string): boolean {
  return /head branch was modified|head commit|match-head-commit|is not the head/i.test(detail);
}
