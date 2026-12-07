import type { JiraIssueSummary, JiraSearchResult, JiraTransition } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  buildJiraBoardColumns,
  jiraBoardColumnDropId,
  jiraColumnDropVerdict,
  parseJiraBoardColumnDropId,
  pickJiraTransitionForColumn,
  withJiraIssueStatus,
} from "./jiraBoard.logic";

function issue(key: string, overrides: Partial<JiraIssueSummary> = {}): JiraIssueSummary {
  return {
    key,
    summary: `Issue ${key}`,
    statusName: "To Do",
    statusId: "1",
    statusCategory: "new",
    priorityName: null,
    issueTypeName: null,
    assigneeName: null,
    assignee: null,
    projectKey: "ABC",
    updatedAt: null,
    url: `https://acme.atlassian.net/browse/${key}`,
    ...overrides,
  };
}

const STATUSES = [
  { id: "1", name: "To Do", category: "new" as const },
  { id: "3", name: "In Progress", category: "indeterminate" as const },
  { id: "4", name: "Review", category: "indeterminate" as const },
  { id: "10", name: "Done", category: "done" as const },
];

const TRANSITIONS: JiraTransition[] = [
  {
    id: "21",
    name: "Start",
    toStatusName: "In Progress",
    toStatusId: "3",
    toStatusCategory: "indeterminate",
  },
  { id: "31", name: "Finish", toStatusName: "Done", toStatusId: "10", toStatusCategory: "done" },
];

describe("buildJiraBoardColumns", () => {
  it("makes one column per project status and keeps unknown statuses visible", () => {
    const columns = buildJiraBoardColumns(
      [
        issue("ABC-1"),
        issue("ABC-2", {
          statusId: "3",
          statusName: "In Progress",
          statusCategory: "indeterminate",
        }),
        issue("ABC-3", { statusId: "99", statusName: "Blocked", statusCategory: "indeterminate" }),
      ],
      STATUSES,
    );
    expect(
      columns.map((column) => [column.title, column.issues.map((entry) => entry.key)]),
    ).toEqual([
      ["To Do", ["ABC-1"]],
      ["In Progress", ["ABC-2"]],
      ["Review", []],
      ["Done", []],
      ["Blocked", ["ABC-3"]],
    ]);
  });

  it("groups by status category without project statuses", () => {
    const columns = buildJiraBoardColumns(
      [
        issue("A-1", { statusCategory: "done" }),
        issue("A-2", { statusCategory: "unknown" }),
        issue("A-3", { statusCategory: "indeterminate" }),
      ],
      null,
    );
    expect(columns.map((column) => [column.id, column.issues.map((entry) => entry.key)])).toEqual([
      ["category:new", ["A-2"]],
      ["category:indeterminate", ["A-3"]],
      ["category:done", ["A-1"]],
    ]);
  });
});

describe("pickJiraTransitionForColumn", () => {
  const [todo, inProgress, review, done] = buildJiraBoardColumns([], STATUSES);

  it("matches a status column on the transition's target status id", () => {
    expect(pickJiraTransitionForColumn(TRANSITIONS, done!)?.id).toBe("31");
    expect(pickJiraTransitionForColumn(TRANSITIONS, inProgress!)?.id).toBe("21");
    expect(pickJiraTransitionForColumn(TRANSITIONS, review!)).toBeNull();
    expect(pickJiraTransitionForColumn(TRANSITIONS, todo!)).toBeNull();
  });

  it("matches a category column on the target status category", () => {
    const [newColumn, progress, doneColumn] = buildJiraBoardColumns([], null);
    expect(pickJiraTransitionForColumn(TRANSITIONS, progress!)?.id).toBe("21");
    expect(pickJiraTransitionForColumn(TRANSITIONS, doneColumn!)?.id).toBe("31");
    expect(pickJiraTransitionForColumn(TRANSITIONS, newColumn!)).toBeNull();
  });
});

describe("jiraColumnDropVerdict", () => {
  const card = issue("ABC-1");
  const [todo, inProgress, review] = buildJiraBoardColumns([card], STATUSES);

  it("tells the card's own, reachable, unreachable and still-loading columns apart", () => {
    expect(jiraColumnDropVerdict(card, todo!, TRANSITIONS)).toBe("same");
    expect(jiraColumnDropVerdict(card, inProgress!, TRANSITIONS)).toBe("allowed");
    expect(jiraColumnDropVerdict(card, review!, TRANSITIONS)).toBe("blocked");
    expect(jiraColumnDropVerdict(card, review!, undefined)).toBe("pending");
    expect(jiraColumnDropVerdict(card, todo!, undefined)).toBe("same");
  });
});

describe("withJiraIssueStatus", () => {
  const result: JiraSearchResult = {
    issues: [issue("ABC-1"), issue("ABC-2")],
    truncated: false,
    sprintUnavailable: false,
  };

  it("moves the issue to the target status without touching the snapshot", () => {
    const before = structuredClone(result);
    const next = withJiraIssueStatus(result, "ABC-1", TRANSITIONS[1]!);
    expect(next.issues[0]).toMatchObject({
      key: "ABC-1",
      statusName: "Done",
      statusId: "10",
      statusCategory: "done",
    });
    expect(next.issues[1]).toBe(result.issues[1]);
    // The rollback restores the snapshot taken before the patch.
    expect(result).toEqual(before);
  });

  it("returns the same result when the issue is not in it", () => {
    expect(withJiraIssueStatus(result, "XYZ-9", TRANSITIONS[0]!)).toBe(result);
  });
});

describe("jiraBoardColumnDropId", () => {
  it("round-trips and ignores other droppables", () => {
    const [column] = buildJiraBoardColumns([], STATUSES);
    expect(parseJiraBoardColumnDropId(jiraBoardColumnDropId(column!))).toBe("status:1");
    expect(parseJiraBoardColumnDropId("ABC-1")).toBeNull();
  });
});
