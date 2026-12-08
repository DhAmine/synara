// FILE: JiraIssueTable.tsx
// Purpose: The wide Jira list, laid out like Orca's issue table in Synara's type and tokens:
//          a header row naming the columns (Key, Issue, Status, Priority, Assignee, Updated),
//          then one row per issue on the same grid. The table sizes off its own width (a
//          container query), not the window's: when the selected issue's detail opens beside it,
//          Priority and Assignee fold away first, then Updated, so Key, Issue and Status stay.
//          Rows open the issue on click and share the page's right-click menu.
// Layer: Jira presentation
// Exports: JiraIssueTable

import type { JiraIssueSummary } from "@synara/contracts";

import {
  PR_FINE_TEXT_CLASS_NAME,
  PR_META_TEXT_CLASS_NAME,
  PR_QUIET_INK_CLASS_NAME,
} from "~/components/pullRequest/pullRequestText";
import { useTranslation } from "~/i18n";
import { formatRelativeTime } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { SIDEBAR_ROW_HOVER_CLASS_NAME } from "~/sidebarRowStyles";
import {
  JiraIssueTypeIcon,
  JiraPriorityLabel,
  JiraStatusPill,
  JiraUserAvatar,
} from "./JiraIssueBits";

/**
 * Column tracks per width: the narrow table keeps Key, Issue, Status; medium adds Updated;
 * wide adds Priority and Assignee. Cells hidden at a width are `display: none`, so they take
 * no track.
 */
const GRID_CLASS_NAME = cn(
  "grid items-center gap-x-4 px-6",
  "grid-cols-[7rem_minmax(0,1fr)_minmax(6rem,9rem)]",
  "@xl:grid-cols-[7rem_minmax(0,1fr)_minmax(6rem,9rem)_5.5rem]",
  "@4xl:grid-cols-[7rem_minmax(0,1fr)_minmax(6rem,9rem)_7rem_minmax(8rem,11rem)_5.5rem]",
);
const MEDIUM_ONLY = "hidden @xl:block";
const WIDE_ONLY = "hidden @4xl:flex";

function HeaderCell({ children, className }: { children: string; className?: string }) {
  return (
    <span role="columnheader" className={cn("min-w-0 truncate", className)}>
      {children}
    </span>
  );
}

function JiraIssueTableRow({
  issue,
  selected,
  onSelect,
  onContextMenu,
}: {
  issue: JiraIssueSummary;
  selected: boolean;
  onSelect: (issue: JiraIssueSummary) => void;
  onContextMenu?: ((issue: JiraIssueSummary, event: React.MouseEvent) => void) | undefined;
}) {
  const { formatLocale } = useTranslation();
  return (
    <button
      type="button"
      role="row"
      data-jira-issue-row
      data-issue-key={issue.key}
      aria-current={selected ? "true" : undefined}
      title={`${issue.key} ${issue.summary}`}
      onClick={() => onSelect(issue)}
      onContextMenu={onContextMenu ? (event) => onContextMenu(issue, event) : undefined}
      className={cn(
        GRID_CLASS_NAME,
        "min-h-11 w-full py-2 text-left transition-colors",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
        selected
          ? "bg-[color-mix(in_srgb,var(--color-text-foreground)_7%,transparent)]"
          : SIDEBAR_ROW_HOVER_CLASS_NAME,
      )}
    >
      <span
        role="cell"
        className={cn(
          PR_FINE_TEXT_CLASS_NAME,
          PR_QUIET_INK_CLASS_NAME,
          "flex min-w-0 items-center gap-1.5 tabular-nums",
        )}
      >
        <JiraIssueTypeIcon name={issue.issueTypeName} iconUrl={issue.issueTypeIconUrl} />
        <span className="truncate">{issue.key}</span>
      </span>
      <span
        role="cell"
        className={cn(PR_META_TEXT_CLASS_NAME, "min-w-0 truncate font-medium text-foreground")}
      >
        {issue.summary || issue.key}
      </span>
      <span role="cell" className="flex min-w-0">
        <JiraStatusPill name={issue.statusName} category={issue.statusCategory} />
      </span>
      <span
        role="cell"
        className={cn(WIDE_ONLY, PR_FINE_TEXT_CLASS_NAME, "min-w-0 items-center text-foreground")}
      >
        {issue.priorityName ? (
          <JiraPriorityLabel
            name={issue.priorityName}
            iconUrl={issue.priorityIconUrl}
            className="min-w-0"
          />
        ) : (
          <span className={PR_QUIET_INK_CLASS_NAME}>None</span>
        )}
      </span>
      <span
        role="cell"
        className={cn(WIDE_ONLY, PR_FINE_TEXT_CLASS_NAME, "min-w-0 items-center gap-1.5")}
      >
        <JiraUserAvatar user={issue.assignee} size="sm" />
        <span
          className={cn(
            "min-w-0 truncate",
            issue.assignee ? "text-foreground" : PR_QUIET_INK_CLASS_NAME,
          )}
        >
          {issue.assignee?.displayName ?? issue.assigneeName ?? "Unassigned"}
        </span>
      </span>
      <span
        role="cell"
        className={cn(
          MEDIUM_ONLY,
          PR_FINE_TEXT_CLASS_NAME,
          PR_QUIET_INK_CLASS_NAME,
          "truncate tabular-nums",
        )}
      >
        {issue.updatedAt ? (
          <time dateTime={issue.updatedAt} title="Updated">
            {formatRelativeTime(issue.updatedAt, undefined, formatLocale)}
          </time>
        ) : null}
      </span>
    </button>
  );
}

export function JiraIssueTable({
  issues,
  selectedKey,
  onSelect,
  onContextMenu,
}: {
  issues: ReadonlyArray<JiraIssueSummary>;
  selectedKey: string | null;
  onSelect: (issue: JiraIssueSummary) => void;
  onContextMenu?: ((issue: JiraIssueSummary, event: React.MouseEvent) => void) | undefined;
}) {
  return (
    <div role="table" aria-label="Jira issues" className="@container min-w-0">
      <div
        role="row"
        className={cn(
          GRID_CLASS_NAME,
          PR_FINE_TEXT_CLASS_NAME,
          PR_QUIET_INK_CLASS_NAME,
          // Its own tinted, opaque fill: the content surface goes clear on glass windows, and
          // rows scrolling under a sticky header must not show through.
          "sticky top-0 z-10 h-8 border-b border-[var(--app-surface-divider)] bg-[color-mix(in_srgb,var(--color-text-foreground)_3%,var(--color-background-surface))] font-medium",
        )}
      >
        <HeaderCell>Key</HeaderCell>
        <HeaderCell>Issue</HeaderCell>
        <HeaderCell>Status</HeaderCell>
        <HeaderCell className={WIDE_ONLY}>Priority</HeaderCell>
        <HeaderCell className={WIDE_ONLY}>Assignee</HeaderCell>
        <HeaderCell className={MEDIUM_ONLY}>Updated</HeaderCell>
      </div>
      <div role="rowgroup">
        {issues.map((issue) => (
          <JiraIssueTableRow
            key={issue.key}
            issue={issue}
            selected={issue.key === selectedKey}
            onSelect={onSelect}
            onContextMenu={onContextMenu}
          />
        ))}
      </div>
    </div>
  );
}
