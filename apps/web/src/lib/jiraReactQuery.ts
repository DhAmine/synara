// FILE: jiraReactQuery.ts
// Purpose: React Query definitions for the Jira panel, its settings section and the thread
//          header chip. Every call goes through the server (`ensureNativeApi().jira`); the
//          renderer never talks to Jira and never holds the API token.
// Layer: Web data
// Exports: jiraQueryKeys, jira*QueryOptions, jiraErrorCode, JIRA_* error code re-exports

import {
  JIRA_AUTH_ERROR_CODE,
  JIRA_NETWORK_ERROR_CODE,
  JIRA_NOT_CONFIGURED_ERROR_CODE,
  type JiraCommentsPage,
  type JiraSearchInput,
  type ThreadId,
} from "@synara/contracts";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { ensureNativeApi } from "~/nativeApi";

export { JIRA_AUTH_ERROR_CODE, JIRA_NETWORK_ERROR_CODE, JIRA_NOT_CONFIGURED_ERROR_CODE };

export const jiraQueryKeys = {
  all: ["jira"] as const,
  config: ["jira", "config"] as const,
  projects: ["jira", "projects"] as const,
  searches: ["jira", "search"] as const,
  search: (input: JiraSearchInput) =>
    [
      "jira",
      "search",
      input.assignedToMe,
      input.projectKey ?? null,
      input.status?.kind ?? null,
      input.status?.value ?? null,
      input.text ?? null,
      input.currentSprint === true,
    ] as const,
  issue: (issueKey: string) => ["jira", "issue", issueKey] as const,
  transitions: (issueKey: string) => ["jira", "transitions", issueKey] as const,
  threadLink: (threadId: ThreadId) => ["jira", "thread-link", threadId] as const,
  myself: ["jira", "myself"] as const,
  projectStatuses: (projectKey: string) => ["jira", "project-statuses", projectKey] as const,
  assignableUsers: (issueKey: string, query: string) =>
    ["jira", "assignable-users", issueKey, query] as const,
  comments: (issueKey: string) => ["jira", "comments", issueKey] as const,
};

/** Jira issues change on someone else's schedule; poll while the panel is visible. */
const JIRA_LIST_POLL_INTERVAL_MS = 3 * 60_000;

/** The `code` a failed Jira RPC carries (see JIRA_*_ERROR_CODE), if any. */
export function jiraErrorCode(error: unknown): string | null {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : null;
}

/** Credential and setup failures do not fix themselves on retry. */
function retryJira(failureCount: number, error: unknown): boolean {
  const code = jiraErrorCode(error);
  if (code === JIRA_NOT_CONFIGURED_ERROR_CODE || code === JIRA_AUTH_ERROR_CODE) return false;
  return failureCount < 2;
}

export function jiraConfigQueryOptions() {
  return queryOptions({
    queryKey: jiraQueryKeys.config,
    queryFn: () => ensureNativeApi().jira.getConfig(),
    staleTime: 30_000,
  });
}

export function jiraProjectsQueryOptions(enabled: boolean) {
  return queryOptions({
    queryKey: jiraQueryKeys.projects,
    queryFn: () => ensureNativeApi().jira.listProjects(),
    enabled,
    staleTime: 10 * 60_000,
    retry: retryJira,
  });
}

export function jiraSearchQueryOptions(input: JiraSearchInput, enabled: boolean) {
  return queryOptions({
    queryKey: jiraQueryKeys.search(input),
    queryFn: () => ensureNativeApi().jira.search(input),
    enabled,
    staleTime: 60_000,
    gcTime: 15 * 60_000,
    refetchInterval: JIRA_LIST_POLL_INTERVAL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: retryJira,
    placeholderData: (previous) => previous,
  });
}

export function jiraIssueQueryOptions(issueKey: string | null) {
  return queryOptions({
    queryKey: jiraQueryKeys.issue(issueKey ?? ""),
    queryFn: () => ensureNativeApi().jira.getIssue({ issueKey: issueKey ?? "" }),
    enabled: issueKey !== null,
    staleTime: 60_000,
    retry: retryJira,
  });
}

export function jiraTransitionsQueryOptions(issueKey: string, enabled: boolean) {
  return queryOptions({
    queryKey: jiraQueryKeys.transitions(issueKey),
    queryFn: () => ensureNativeApi().jira.listTransitions({ issueKey }),
    enabled,
    staleTime: 30_000,
    retry: retryJira,
  });
}

/** The API token's own account; it only changes with the Jira settings. */
export function jiraMyselfQueryOptions(enabled: boolean) {
  return queryOptions({
    queryKey: jiraQueryKeys.myself,
    queryFn: () => ensureNativeApi().jira.getMyself(),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    retry: retryJira,
  });
}

/** A project's statuses, for the board's columns; workflows rarely change. */
export function jiraProjectStatusesQueryOptions(projectKey: string | null) {
  return queryOptions({
    queryKey: jiraQueryKeys.projectStatuses(projectKey ?? ""),
    queryFn: () => ensureNativeApi().jira.listProjectStatuses({ projectKey: projectKey ?? "" }),
    enabled: projectKey !== null,
    staleTime: 10 * 60_000,
    retry: retryJira,
  });
}

export function jiraAssignableUsersQueryOptions(issueKey: string, query: string, enabled: boolean) {
  return queryOptions({
    queryKey: jiraQueryKeys.assignableUsers(issueKey, query),
    queryFn: () => ensureNativeApi().jira.searchAssignableUsers({ issueKey, query }),
    enabled,
    staleTime: 60_000,
    retry: retryJira,
    placeholderData: (previous) => previous,
  });
}

/** Newest first, a page at a time ("Load more"). */
export function jiraCommentsQueryOptions(issueKey: string) {
  return infiniteQueryOptions({
    queryKey: jiraQueryKeys.comments(issueKey),
    queryFn: ({ pageParam }) =>
      ensureNativeApi().jira.listComments({ issueKey, startAt: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage: JiraCommentsPage) =>
      lastPage.hasMore ? lastPage.startAt + lastPage.comments.length : undefined,
    staleTime: 60_000,
    retry: retryJira,
  });
}

/** A failed Jira call as a toast's description: auth failures point at Settings → Jira. */
export function jiraErrorDescription(error: unknown, fallback: string): string {
  if (jiraErrorCode(error) === JIRA_AUTH_ERROR_CODE) {
    return error instanceof Error && error.message
      ? error.message
      : "Jira rejected the API token. Check it in Settings → Jira.";
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

export function jiraThreadLinkQueryOptions(threadId: ThreadId, enabled: boolean) {
  return queryOptions({
    queryKey: jiraQueryKeys.threadLink(threadId),
    queryFn: () => ensureNativeApi().jira.getThreadLink({ threadId }),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
}
