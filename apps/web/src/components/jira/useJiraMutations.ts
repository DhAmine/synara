// FILE: useJiraMutations.ts
// Purpose: The Jira panel's write actions as React Query mutations: moving a board card
//          (optimistic, rolled back on failure), creating an issue, assigning, editing the title
//          or description, and adding, editing or deleting comments. Every call goes through the server; failures
//          surface as a toast carrying Jira's own message (a 400 names the bad field, an auth
//          failure points at Settings → Jira).
// Layer: Jira presentation
// Exports: useJiraBoardMoveMutation, useJiraCreateIssueMutation, useJiraAssignMutation,
//          useJiraEditIssueMutation,
//          useJiraAddCommentMutation, useJiraUpdateCommentMutation, useJiraDeleteCommentMutation

import type {
  JiraCreateIssueInput,
  JiraEditIssueInput,
  JiraIssueDetail,
  JiraRichTextEdit,
  JiraTransition,
} from "@synara/contracts";
import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";

import { toastManager } from "~/components/ui/toast";
import { jiraErrorDescription, jiraQueryKeys } from "~/lib/jiraReactQuery";
import { ensureNativeApi } from "~/nativeApi";
import { applyJiraOptimisticMove, restoreJiraSearchSnapshot } from "./jiraBoardCache";

function toastJiraFailure(title: string, error: unknown, fallback: string) {
  toastManager.add({ type: "error", title, description: jiraErrorDescription(error, fallback) });
}

/** The issue changed in Jira: store the fresh detail and refetch everything listing it. */
function storeUpdatedIssue(queryClient: QueryClient, issue: JiraIssueDetail) {
  queryClient.setQueryData(jiraQueryKeys.issue(issue.key), issue);
  void queryClient.invalidateQueries({ queryKey: jiraQueryKeys.searches });
}

/**
 * A board drop: shows the card in its new column at once, runs the transition, and puts every
 * cached list back as it was when Jira refuses.
 */
export function useJiraBoardMoveMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { issueKey: string; transition: JiraTransition }) =>
      ensureNativeApi().jira.transitionIssue({
        issueKey: input.issueKey,
        transitionId: input.transition.id,
      }),
    onMutate: async ({ issueKey, transition }) => ({
      snapshot: await applyJiraOptimisticMove(queryClient, issueKey, transition),
    }),
    onError: (error, { issueKey }, context) => {
      if (context) restoreJiraSearchSnapshot(queryClient, context.snapshot);
      toastJiraFailure(`Could not move ${issueKey}`, error, "Jira refused the transition.");
    },
    onSuccess: (issue) => {
      queryClient.setQueryData(jiraQueryKeys.issue(issue.key), issue);
    },
    onSettled: (_issue, _error, { issueKey }) => {
      void queryClient.invalidateQueries({ queryKey: jiraQueryKeys.transitions(issueKey) });
      void queryClient.invalidateQueries({ queryKey: jiraQueryKeys.searches });
    },
  });
}

export function useJiraAssignMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { issueKey: string; accountId: string | null }) =>
      ensureNativeApi().jira.assignIssue(input),
    onSuccess: (issue) => storeUpdatedIssue(queryClient, issue),
    onError: (error, { issueKey }) =>
      toastJiraFailure(`Could not assign ${issueKey}`, error, "Jira refused the assignment."),
  });
}

/** The New issue dialog shows failures inline and keeps the form. */
export function useJiraCreateIssueMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: JiraCreateIssueInput) => ensureNativeApi().jira.createIssue(input),
    onSuccess: (issue) => storeUpdatedIssue(queryClient, issue),
  });
}

/** Title or description edits; the caller shows failures inline, next to the field. */
export function useJiraEditIssueMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: JiraEditIssueInput) => ensureNativeApi().jira.editIssue(input),
    onSuccess: (issue) => storeUpdatedIssue(queryClient, issue),
  });
}

function useInvalidateComments() {
  const queryClient = useQueryClient();
  return (issueKey: string) =>
    void queryClient.invalidateQueries({ queryKey: jiraQueryKeys.comments(issueKey) });
}

/** The composer toasts its own failures and keeps the draft. */
export function useJiraAddCommentMutation() {
  const invalidate = useInvalidateComments();
  return useMutation({
    mutationFn: (input: { issueKey: string; markdown: string }) =>
      ensureNativeApi().jira.addComment(input),
    onSuccess: (_comment, { issueKey }) => invalidate(issueKey),
  });
}

/** The comment editor shows failures inline and keeps the draft. */
export function useJiraUpdateCommentMutation() {
  const invalidate = useInvalidateComments();
  return useMutation({
    mutationFn: (input: { issueKey: string; commentId: string; body: JiraRichTextEdit }) =>
      ensureNativeApi().jira.updateComment(input),
    onSuccess: (_comment, { issueKey }) => invalidate(issueKey),
  });
}

export function useJiraDeleteCommentMutation() {
  const invalidate = useInvalidateComments();
  return useMutation({
    mutationFn: (input: { issueKey: string; commentId: string }) =>
      ensureNativeApi().jira.deleteComment(input),
    onSuccess: (_result, { issueKey }) => invalidate(issueKey),
    onError: (error) =>
      toastJiraFailure("Could not delete the comment", error, "Jira refused the deletion."),
  });
}
