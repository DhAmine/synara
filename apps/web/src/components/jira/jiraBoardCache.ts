// FILE: jiraBoardCache.ts
// Purpose: The board move's optimistic cache work, kept apart from the mutation hook so it can be
//          tested against a real QueryClient: patch every cached search to show the card in its
//          new status (returning the snapshot taken first), and put that snapshot back when Jira
//          refuses the move.
// Layer: Jira presentation logic
// Exports: JiraSearchSnapshot, applyJiraOptimisticMove, restoreJiraSearchSnapshot

import type { JiraSearchResult, JiraTransition } from "@synara/contracts";
import type { QueryClient, QueryKey } from "@tanstack/react-query";

import { jiraQueryKeys } from "~/lib/jiraReactQuery";
import { withJiraIssueStatus } from "./jiraBoard.logic";

export type JiraSearchSnapshot = ReadonlyArray<readonly [QueryKey, JiraSearchResult | undefined]>;

/**
 * Shows `issueKey` in the transition's target status in every cached search. In-flight searches
 * are cancelled first (a poll landing mid-move would restore the old status), and the issue's
 * cached transitions are dropped: they describe the old status, so a quick second drag must
 * wait for fresh ones instead of trusting them.
 */
export async function applyJiraOptimisticMove(
  queryClient: QueryClient,
  issueKey: string,
  transition: JiraTransition,
): Promise<JiraSearchSnapshot> {
  await queryClient.cancelQueries({ queryKey: jiraQueryKeys.searches });
  queryClient.removeQueries({ queryKey: jiraQueryKeys.transitions(issueKey), exact: true });
  const snapshot = queryClient.getQueriesData<JiraSearchResult>({
    queryKey: jiraQueryKeys.searches,
  });
  queryClient.setQueriesData<JiraSearchResult>({ queryKey: jiraQueryKeys.searches }, (old) =>
    old ? withJiraIssueStatus(old, issueKey, transition) : old,
  );
  return snapshot;
}

/** Puts every cached search back as the snapshot recorded it. */
export function restoreJiraSearchSnapshot(
  queryClient: QueryClient,
  snapshot: JiraSearchSnapshot,
): void {
  for (const [queryKey, data] of snapshot) queryClient.setQueryData(queryKey, data);
}
