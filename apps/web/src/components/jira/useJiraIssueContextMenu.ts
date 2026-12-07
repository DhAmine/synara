// FILE: useJiraIssueContextMenu.ts
// Purpose: The right-click menu on a Jira list row or board card, through the app's native
//          context menu: the assignee actions in one "Assignee" submenu (assign to me,
//          unassign, change… which opens the detail's picker), then copy link and open in Jira.
// Layer: Jira presentation
// Exports: useJiraIssueContextMenu

import type { ContextMenuItem, JiraIssueSummary } from "@synara/contracts";
import { useQueryClient } from "@tanstack/react-query";
import type { MouseEvent } from "react";

import { copyPullRequestLink } from "~/components/pullRequest/PullRequestConfirmActionDialog";
import { contextMenuGroup, type ContextMenuGroupChild } from "~/lib/contextMenuGroup";
import { jiraErrorDescription, jiraMyselfQueryOptions } from "~/lib/jiraReactQuery";
import { openExternalLink } from "~/lib/linkChips";
import { readNativeApi } from "~/nativeApi";
import { toastManager } from "~/components/ui/toast";
import { useJiraAssignMutation } from "./useJiraMutations";

type JiraIssueMenuAction =
  | "assignee"
  | "assign-me"
  | "unassign"
  | "change-assignee"
  | "copy-link"
  | "open";

export function useJiraIssueContextMenu({
  onChangeAssignee,
}: {
  /** Opens the issue's detail with the assignee picker open. */
  onChangeAssignee: (issue: JiraIssueSummary) => void;
}) {
  const queryClient = useQueryClient();
  const assignMutation = useJiraAssignMutation();

  const assignToMe = (issue: JiraIssueSummary) => {
    void queryClient
      .fetchQuery(jiraMyselfQueryOptions(true))
      .then((myself) => assignMutation.mutate({ issueKey: issue.key, accountId: myself.accountId }))
      .catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: `Could not assign ${issue.key}`,
          description: jiraErrorDescription(error, "Could not read your Jira account."),
        }),
      );
  };

  return (issue: JiraIssueSummary, event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const api = readNativeApi();
    if (!api) return;
    const assigneeChildren: ContextMenuGroupChild<JiraIssueMenuAction>[] = [
      { id: "assign-me", label: "Assign to me" },
      ...(issue.assignee ? [{ id: "unassign" as const, label: "Unassign" }] : []),
      { id: "change-assignee", label: "Change…", standaloneLabel: "Change assignee…" },
    ];
    const items: ContextMenuItem<JiraIssueMenuAction>[] = [
      ...contextMenuGroup<JiraIssueMenuAction>(
        { id: "assignee", label: "Assignee" },
        assigneeChildren,
      ),
      { id: "copy-link", label: "Copy link", separatorBefore: true },
      { id: "open", label: "Open in Jira" },
    ];
    void api.contextMenu.show(items, { x: event.clientX, y: event.clientY }).then((clicked) => {
      switch (clicked) {
        case "assign-me":
          assignToMe(issue);
          return;
        case "unassign":
          assignMutation.mutate({ issueKey: issue.key, accountId: null });
          return;
        case "change-assignee":
          onChangeAssignee(issue);
          return;
        case "copy-link":
          copyPullRequestLink(issue.url);
          return;
        case "open":
          openExternalLink(issue.url);
          return;
        default:
          return;
      }
    });
  };
}
