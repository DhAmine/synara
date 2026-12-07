import type { JiraIssueSummary, JiraSearchResult, JiraTransition } from "@synara/contracts";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { jiraQueryKeys } from "~/lib/jiraReactQuery";
import { applyJiraOptimisticMove, restoreJiraSearchSnapshot } from "./jiraBoardCache";

function issue(key: string): JiraIssueSummary {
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
  };
}

const DONE: JiraTransition = {
  id: "31",
  name: "Finish",
  toStatusName: "Done",
  toStatusId: "10",
  toStatusCategory: "done",
};

const MINE_KEY = jiraQueryKeys.search({ assignedToMe: true });
const EVERYONE_KEY = jiraQueryKeys.search({ assignedToMe: false, projectKey: "ABC" });

describe("board move cache", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const mine: JiraSearchResult = {
      issues: [issue("ABC-1")],
      truncated: false,
      sprintUnavailable: false,
    };
    const everyone: JiraSearchResult = {
      issues: [issue("ABC-1"), issue("ABC-2")],
      truncated: false,
      sprintUnavailable: false,
    };
    queryClient.setQueryData(MINE_KEY, mine);
    queryClient.setQueryData(EVERYONE_KEY, everyone);
    queryClient.setQueryData(jiraQueryKeys.transitions("ABC-1"), [DONE]);
  });

  afterEach(() => {
    queryClient.clear();
  });

  it("moves the card in every cached search and forgets its old transitions", async () => {
    await applyJiraOptimisticMove(queryClient, "ABC-1", DONE);
    for (const key of [MINE_KEY, EVERYONE_KEY]) {
      const result = queryClient.getQueryData<JiraSearchResult>(key);
      expect(result?.issues.find((entry) => entry.key === "ABC-1")).toMatchObject({
        statusName: "Done",
        statusId: "10",
        statusCategory: "done",
      });
    }
    expect(queryClient.getQueryData<JiraSearchResult>(EVERYONE_KEY)?.issues[1]?.statusName).toBe(
      "To Do",
    );
    expect(queryClient.getQueryData(jiraQueryKeys.transitions("ABC-1"))).toBeUndefined();
  });

  it("restores every search when Jira refuses the move", async () => {
    const before = [MINE_KEY, EVERYONE_KEY].map((key) =>
      structuredClone(queryClient.getQueryData<JiraSearchResult>(key)),
    );
    const snapshot = await applyJiraOptimisticMove(queryClient, "ABC-1", DONE);
    restoreJiraSearchSnapshot(queryClient, snapshot);
    expect(
      [MINE_KEY, EVERYONE_KEY].map((key) => queryClient.getQueryData<JiraSearchResult>(key)),
    ).toEqual(before);
  });
});
