// FILE: jiraBoard.logic.ts
// Purpose: Pure rules for the Jira board: its columns (one per project status when one project
//          is filtered, else one per status category), which transition a drop onto a column
//          runs, whether a column accepts the dragged card, and the optimistic status patch
//          applied to cached search results while Jira confirms the move.
// Layer: Jira presentation logic
// Exports: JiraBoardColumn, buildJiraBoardColumns, isJiraIssueInColumn,
//          pickJiraTransitionForColumn, jiraColumnDropVerdict, withJiraIssueStatus,
//          jiraBoardColumnDropId, parseJiraBoardColumnDropId

import type {
  JiraIssueSummary,
  JiraProjectStatus,
  JiraSearchResult,
  JiraStatusCategory,
  JiraTransition,
} from "@synara/contracts";

import { JIRA_STATUS_CATEGORY_OPTIONS } from "./jira.logic";

export interface JiraBoardColumn {
  /** Stable key: `status:<id>` or `category:<category>`. */
  readonly id: string;
  readonly kind: "status" | "category";
  /** The Jira status id for status columns; null for category columns. */
  readonly statusId: string | null;
  readonly category: Exclude<JiraStatusCategory, "unknown">;
  readonly title: string;
  readonly issues: ReadonlyArray<JiraIssueSummary>;
}

type KnownCategory = Exclude<JiraStatusCategory, "unknown">;

/** Unknown categories sit with "To do", where Jira itself puts unmapped statuses. */
function knownCategory(category: JiraStatusCategory): KnownCategory {
  return category === "unknown" ? "new" : category;
}

/**
 * Board columns for the issues in view. With the project's statuses, one column per status in
 * workflow order (plus one for any issue whose status the project list missed); without them,
 * the three status categories. Issues keep the list's order (newest update first).
 */
export function buildJiraBoardColumns(
  issues: ReadonlyArray<JiraIssueSummary>,
  projectStatuses: ReadonlyArray<JiraProjectStatus> | null,
): JiraBoardColumn[] {
  if (projectStatuses && projectStatuses.length > 0) {
    const columns: Array<JiraBoardColumn & { issues: JiraIssueSummary[] }> = projectStatuses.map(
      (status) => ({
        id: `status:${status.id}`,
        kind: "status",
        statusId: status.id,
        category: knownCategory(status.category),
        title: status.name,
        issues: [],
      }),
    );
    for (const issue of issues) {
      let column = columns.find((entry) => isJiraIssueInColumn(issue, entry));
      if (!column) {
        column = {
          id: `status:${issue.statusId ?? issue.statusName}`,
          kind: "status",
          statusId: issue.statusId,
          category: knownCategory(issue.statusCategory),
          title: issue.statusName,
          issues: [],
        };
        columns.push(column);
      }
      column.issues.push(issue);
    }
    return columns;
  }
  return JIRA_STATUS_CATEGORY_OPTIONS.map((option) => ({
    id: `category:${option.value}`,
    kind: "category" as const,
    statusId: null,
    category: option.value,
    title: option.label,
    issues: issues.filter((issue) => knownCategory(issue.statusCategory) === option.value),
  }));
}

export function isJiraIssueInColumn(issue: JiraIssueSummary, column: JiraBoardColumn): boolean {
  if (column.kind === "category") return knownCategory(issue.statusCategory) === column.category;
  if (issue.statusId !== null && column.statusId !== null)
    return issue.statusId === column.statusId;
  return issue.statusName === column.title;
}

/**
 * The transition a drop onto `column` runs: the one leading to the column's status, or for a
 * category column the first one leading into that category. Null when the workflow offers none.
 */
export function pickJiraTransitionForColumn(
  transitions: ReadonlyArray<JiraTransition>,
  column: JiraBoardColumn,
): JiraTransition | null {
  if (column.kind === "status") {
    return (
      transitions.find((transition) =>
        column.statusId !== null && transition.toStatusId !== null
          ? transition.toStatusId === column.statusId
          : transition.toStatusName === column.title,
      ) ?? null
    );
  }
  return (
    transitions.find(
      (transition) => knownCategory(transition.toStatusCategory) === column.category,
    ) ?? null
  );
}

/**
 * How a column treats the card being dragged: its own column (`same`, a no-op drop), a column a
 * transition leads to (`allowed`), one none does (`blocked`, marked and refusing the drop), or
 * `pending` while the card's transitions are still loading (the drop waits for them).
 */
export type JiraDropVerdict = "same" | "allowed" | "blocked" | "pending";

export function jiraColumnDropVerdict(
  issue: JiraIssueSummary,
  column: JiraBoardColumn,
  transitions: ReadonlyArray<JiraTransition> | undefined,
): JiraDropVerdict {
  if (isJiraIssueInColumn(issue, column)) return "same";
  if (transitions === undefined) return "pending";
  return pickJiraTransitionForColumn(transitions, column) ? "allowed" : "blocked";
}

/**
 * The optimistic move: `result` with the issue showing the transition's target status. Returns
 * a new object and leaves `result` untouched, so the snapshot taken before stays a valid
 * rollback; returns `result` itself when the issue is not in it.
 */
export function withJiraIssueStatus(
  result: JiraSearchResult,
  issueKey: string,
  transition: JiraTransition,
): JiraSearchResult {
  if (!result.issues.some((issue) => issue.key === issueKey)) return result;
  return {
    ...result,
    issues: result.issues.map((issue) =>
      issue.key === issueKey
        ? {
            ...issue,
            statusName: transition.toStatusName,
            statusId: transition.toStatusId,
            statusCategory: transition.toStatusCategory,
          }
        : issue,
    ),
  };
}

const COLUMN_DROP_ID_PREFIX = "jira-column|";

export function jiraBoardColumnDropId(column: JiraBoardColumn): string {
  return `${COLUMN_DROP_ID_PREFIX}${column.id}`;
}

export function parseJiraBoardColumnDropId(dropId: string): string | null {
  return dropId.startsWith(COLUMN_DROP_ID_PREFIX)
    ? dropId.slice(COLUMN_DROP_ID_PREFIX.length)
    : null;
}
