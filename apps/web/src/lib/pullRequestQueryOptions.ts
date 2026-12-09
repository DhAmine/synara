import type {
  PullRequestDetailInput,
  PullRequestMergeCapabilitiesInput,
  ThreadId,
} from "@synara/contracts";
import { queryOptions } from "@tanstack/react-query";

import { ensureNativeApi } from "~/nativeApi";
import {
  GITHUB_ITEM_DETAIL_POLL_INTERVAL_MS,
  GITHUB_ITEM_DETAIL_STALE_TIME_MS,
} from "./githubInboxQueryOptions";

// Pull request lists live in the GitHub inbox query (`githubInboxQueryOptions.ts`); these keys
// cover pull request detail and diff only.
export const pullRequestQueryKeys = {
  all: ["pull-requests"] as const,
  detail: (input: PullRequestDetailInput | null) =>
    [
      "pull-requests",
      "detail",
      input?.projectId ?? null,
      input?.repository ?? null,
      input?.number ?? null,
    ] as const,
  diff: (input: PullRequestDetailInput | null) =>
    [
      "pull-requests",
      "diff",
      input?.projectId ?? null,
      input?.repository ?? null,
      input?.number ?? null,
    ] as const,
  autoFix: (threadId: ThreadId | null) => ["pull-requests", "auto-fix", threadId] as const,
  autoMerge: (threadId: ThreadId | null) => ["pull-requests", "auto-merge", threadId] as const,
  mergeCapabilities: (input: PullRequestMergeCapabilitiesInput | null) =>
    [
      "pull-requests",
      "merge-capabilities",
      input?.projectId ?? null,
      input?.repository ?? null,
      input?.threadId ?? null,
    ] as const,
};

/** Distinguish a cold-load failure from a background failure with usable cached data. */
export function pullRequestQueryErrorState<TData, TError>(
  query: { data: TData | undefined; error: TError | null; isError: boolean },
  enabled = true,
): { initialError: TError | null; backgroundError: TError | null } {
  if (!enabled || !query.isError) return { initialError: null, backgroundError: null };
  return query.data === undefined
    ? { initialError: query.error, backgroundError: null }
    : { initialError: null, backgroundError: query.error };
}

export function pullRequestDetailQueryOptions(
  input: PullRequestDetailInput | null,
  behavior: { pollingEnabled?: boolean } = {},
) {
  const pollingEnabled = behavior.pollingEnabled ?? true;
  return queryOptions({
    queryKey: pullRequestQueryKeys.detail(input),
    queryFn: () => {
      if (!input) throw new Error("Pull request detail is unavailable.");
      return ensureNativeApi().pullRequests.detail(input);
    },
    enabled: input !== null,
    staleTime: GITHUB_ITEM_DETAIL_STALE_TIME_MS,
    refetchInterval: pollingEnabled ? GITHUB_ITEM_DETAIL_POLL_INTERVAL_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: pollingEnabled,
    refetchOnReconnect: pollingEnabled,
  });
}

export function pullRequestDiffQueryOptions(input: PullRequestDetailInput | null) {
  return queryOptions({
    queryKey: pullRequestQueryKeys.diff(input),
    queryFn: () => {
      if (!input) throw new Error("Pull request diff is unavailable.");
      return ensureNativeApi().pullRequests.diff(input);
    },
    enabled: input !== null,
    staleTime: 30_000,
    gcTime: 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
  });
}

/** Auto-fix CI state for a thread. The server watcher changes it every minute at most. */
export function pullRequestAutoFixQueryOptions(threadId: ThreadId | null, enabled: boolean) {
  return queryOptions({
    queryKey: pullRequestQueryKeys.autoFix(threadId),
    queryFn: () => {
      if (!threadId) throw new Error("Auto-fix CI is unavailable.");
      return ensureNativeApi().pullRequests.getAutoFix({ threadId });
    },
    enabled: enabled && threadId !== null,
    staleTime: 15_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
}

/** Auto-merge state for a thread. The server watcher changes it every minute at most. */
export function pullRequestAutoMergeQueryOptions(threadId: ThreadId | null, enabled: boolean) {
  return queryOptions({
    queryKey: pullRequestQueryKeys.autoMerge(threadId),
    queryFn: () => {
      if (!threadId) throw new Error("Auto-merge is unavailable.");
      return ensureNativeApi().pullRequests.getAutoMerge({ threadId });
    },
    enabled: enabled && threadId !== null,
    staleTime: 15_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
}

/**
 * Allowed merge methods on their own, for GitLab merge requests: GitHub reads them from the
 * detail query, which stays GitHub-only.
 */
export function pullRequestMergeCapabilitiesQueryOptions(
  input: PullRequestMergeCapabilitiesInput | null,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: pullRequestQueryKeys.mergeCapabilities(input),
    queryFn: () => {
      if (!input) throw new Error("Merge methods are unavailable.");
      return ensureNativeApi().pullRequests.mergeCapabilities(input);
    },
    enabled: enabled && input !== null,
    staleTime: GITHUB_ITEM_DETAIL_STALE_TIME_MS,
  });
}
