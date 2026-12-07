import type { JiraIssueDetail } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  buildJiraThreadPrompt,
  countActiveJiraFilters,
  jiraPriorityRank,
  jiraSearchInputFrom,
  mergeJiraPanelSearch,
  parseJiraPanelSearch,
  resolveJiraProjectKey,
} from "./jira.logic";

const ISSUE: JiraIssueDetail = {
  key: "ABC-12",
  summary: "Login fails on Safari",
  statusName: "In Progress",
  statusId: "3",
  statusCategory: "indeterminate",
  priorityName: "High",
  issueTypeName: "Bug",
  assigneeName: "Sam",
  assignee: { accountId: "acc-sam", displayName: "Sam", avatarUrl: null },
  projectKey: "ABC",
  updatedAt: "2026-12-01T10:00:00.000Z",
  url: "https://acme.atlassian.net/browse/ABC-12",
  reporterName: "Kim",
  createdAt: "2026-11-30T10:00:00.000Z",
  descriptionText: "Steps:\n- open Safari\n- sign in",
  descriptionMarkdown: "Steps:\n\n- open Safari\n- sign in",
  descriptionDisplayMarkdown: "Steps:\n\n- open Safari\n- sign in",
  descriptionFingerprint: "abc",
  descriptionHasRichContent: false,
};

describe("parseJiraPanelSearch", () => {
  it("keeps valid parameters and drops the rest", () => {
    expect(
      parseJiraPanelSearch({
        mine: "false",
        status: "category:done",
        q: "crash",
        issue: "abc-12",
      }),
    ).toEqual({
      mine: false,
      status: "category:done",
      q: "crash",
      issue: "ABC-12",
    });
    expect(
      parseJiraPanelSearch({
        mine: "yes",
        project: "ABC",
        status: "category:nope",
        q: "",
        issue: "not a key",
      }),
    ).toEqual({});
  });

  it("accepts a status name filter", () => {
    expect(parseJiraPanelSearch({ status: "name:In Review" })).toEqual({
      status: "name:In Review",
    });
    expect(parseJiraPanelSearch({ status: "name:   " })).toEqual({});
  });
});

describe("mergeJiraPanelSearch", () => {
  it("drops undefined, empty and default values", () => {
    expect(
      mergeJiraPanelSearch({ status: "category:new", q: "x", mine: false }, { q: "", mine: true }),
    ).toEqual({ status: "category:new" });
    expect(mergeJiraPanelSearch({}, { issue: "ABC-1" })).toEqual({ issue: "ABC-1" });
    expect(mergeJiraPanelSearch({ issue: "ABC-1" }, { issue: undefined })).toEqual({});
  });
});

describe("jiraSearchInputFrom", () => {
  it("defaults to assigned to me", () => {
    expect(jiraSearchInputFrom({})).toEqual({ assignedToMe: true });
  });

  it("maps every filter", () => {
    expect(
      jiraSearchInputFrom({ mine: false, status: "name:Done", q: "  bug " }, { projectKey: "ABC" }),
    ).toEqual({
      assignedToMe: false,
      projectKey: "ABC",
      status: { kind: "name", value: "Done" },
      text: "bug",
    });
    expect(jiraSearchInputFrom({ status: "category:new" }).status).toEqual({
      kind: "category",
      value: "new",
    });
  });

  it("adds the current-sprint filter only when the chip is on", () => {
    expect(jiraSearchInputFrom({}, { currentSprint: true, projectKey: "ABC" })).toEqual({
      assignedToMe: true,
      projectKey: "ABC",
      currentSprint: true,
    });
    expect(jiraSearchInputFrom({}, { currentSprint: false })).toEqual({ assignedToMe: true });
  });

  it("counts filters beyond the default view", () => {
    expect(countActiveJiraFilters({})).toBe(0);
    expect(countActiveJiraFilters({ mine: false, status: "category:new" })).toBe(2);
  });

  it("drops a stored project key that is not a key", () => {
    expect(jiraSearchInputFrom({}, { projectKey: "A B" })).toEqual({ assignedToMe: true });
  });
});

describe("resolveJiraProjectKey", () => {
  const projects = [{ key: "ABC" }, { key: "OPS" }];
  it("keeps a project the site still has", () => {
    expect(resolveJiraProjectKey("OPS", projects)).toBe("OPS");
  });
  it("falls back to all projects once the loaded list lacks it", () => {
    expect(resolveJiraProjectKey("GONE", projects)).toBeNull();
  });
  it("keeps the pick while the list is loading, failed or empty", () => {
    expect(resolveJiraProjectKey("ABC", undefined)).toBe("ABC");
    expect(resolveJiraProjectKey("ABC", [])).toBe("ABC");
  });
  it("reads no stored project as all projects", () => {
    expect(resolveJiraProjectKey(null, projects)).toBeNull();
  });
});

describe("jiraPriorityRank", () => {
  it("ranks the default names and ignores custom ones", () => {
    expect(jiraPriorityRank("Highest")).toBe(5);
    expect(jiraPriorityRank("medium")).toBe(3);
    expect(jiraPriorityRank("Lowest")).toBe(1);
    expect(jiraPriorityRank("P0 - Fire")).toBeNull();
    expect(jiraPriorityRank(null)).toBeNull();
  });
});

describe("buildJiraThreadPrompt", () => {
  it("puts the key, summary, link, status line and description in the draft", () => {
    expect(buildJiraThreadPrompt(ISSUE)).toBe(
      [
        "Jira ABC-12: Login fails on Safari",
        "https://acme.atlassian.net/browse/ABC-12",
        "Status: In Progress · Priority: High · Type: Bug",
        "",
        "Description:",
        "Steps:",
        "- open Safari",
        "- sign in",
      ].join("\n"),
    );
  });

  it("says when there is no description and clips a huge one", () => {
    expect(buildJiraThreadPrompt({ ...ISSUE, descriptionText: " " })).toContain(
      "No description in Jira.",
    );
    const long = buildJiraThreadPrompt({ ...ISSUE, descriptionText: "x".repeat(20_000) });
    expect(long.length).toBeLessThan(8_400);
    expect(long).toContain("Description truncated");
  });
});
