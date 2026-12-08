// FILE: JiraIssueRow.tsx
// Purpose: One row of the Jira list, shaped like a code review row: the summary (up to two
//          lines), then the status pill, the priority, the assignee when the list is not
//          already "mine", the relative update time, and the key muted at the end.
// Layer: Jira presentation
// Exports: JiraIssueRow

import type { JiraIssueSummary } from "@synara/contracts";

import {
  PR_BODY_TEXT_CLASS_NAME,
  PR_FINE_TEXT_CLASS_NAME,
  PR_QUIET_INK_CLASS_NAME,
} from "~/components/pullRequest/pullRequestText";
import { useTranslation } from "~/i18n";
import { formatRelativeTime } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { SIDEBAR_ROW_HOVER_CLASS_NAME } from "~/sidebarRowStyles";
import { JiraIssueTypeIcon, JiraPriorityLabel, JiraStatusPill } from "./JiraIssueBits";

export function JiraIssueRow({
  issue,
  selected,
  showAssignee,
  onSelect,
  onContextMenu,
}: {
  issue: JiraIssueSummary;
  selected: boolean;
  showAssignee: boolean;
  onSelect: (issue: JiraIssueSummary) => void;
  onContextMenu?: (issue: JiraIssueSummary, event: React.MouseEvent) => void;
}) {
  const { formatLocale } = useTranslation();

  return (
    <button
      type="button"
      data-jira-issue-row
      data-issue-key={issue.key}
      aria-current={selected ? "true" : undefined}
      title={`${issue.key} ${issue.summary}`}
      onClick={() => onSelect(issue)}
      onContextMenu={onContextMenu ? (event) => onContextMenu(issue, event) : undefined}
      className={cn(
        "flex w-full min-w-0 flex-col gap-1 rounded-lg py-2 pr-2 pl-3 text-left transition-colors",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        selected
          ? "bg-[color-mix(in_srgb,var(--color-text-foreground)_7%,transparent)]"
          : SIDEBAR_ROW_HOVER_CLASS_NAME,
      )}
    >
      <span
        className={cn(
          PR_BODY_TEXT_CLASS_NAME,
          "line-clamp-2 min-w-0 break-words font-medium leading-snug text-foreground",
        )}
      >
        {issue.summary || issue.key}
      </span>
      <span
        className={cn(
          PR_FINE_TEXT_CLASS_NAME,
          PR_QUIET_INK_CLASS_NAME,
          "flex min-w-0 items-center gap-1.5",
        )}
      >
        <JiraStatusPill
          name={issue.statusName}
          category={issue.statusCategory}
          className="max-w-[9rem]"
        />
        <JiraPriorityLabel
          name={issue.priorityName}
          iconUrl={issue.priorityIconUrl}
          showName={false}
          className="shrink-0"
        />
        {showAssignee ? (
          <span className="min-w-0 truncate">{issue.assigneeName ?? "Unassigned"}</span>
        ) : null}
        {issue.updatedAt ? (
          <>
            <span aria-hidden className="shrink-0">
              ·
            </span>
            <time dateTime={issue.updatedAt} title="Updated" className="shrink-0 tabular-nums">
              {formatRelativeTime(issue.updatedAt, undefined, formatLocale)}
            </time>
          </>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-1">
          <JiraIssueTypeIcon name={issue.issueTypeName} iconUrl={issue.issueTypeIconUrl} />
          <span className="tabular-nums opacity-80">{issue.key}</span>
        </span>
      </span>
    </button>
  );
}
