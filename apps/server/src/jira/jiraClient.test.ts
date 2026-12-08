import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { adfFingerprint } from "./jiraAdf";
import {
  adfToPlainText,
  buildJiraJql,
  escapeJqlString,
  isJiraSprintUnavailableError,
  JIRA_CURRENT_SPRINT_CLAUSE,
  JIRA_DEFAULT_JQL_BOUND,
  JiraError,
  type JiraFetch,
  jiraIconUrlOnSite,
  makeJiraClient,
  normalizeJiraSiteUrl,
} from "./jiraClient";

const CREDENTIALS = {
  siteUrl: "https://acme.atlassian.net",
  email: "dev@example.com",
  apiToken: "secret-token-value",
};

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function fakeFetch(
  respond: (call: Call) => Response | Promise<Response>,
): JiraFetch & { calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    const call = { url, init };
    calls.push(call);
    return respond(call);
  }) as JiraFetch & { calls: Call[] };
  fn.calls = calls;
  return fn;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function failureOf<A>(effect: Effect.Effect<A, JiraError>): Promise<JiraError> {
  return Effect.runPromise(Effect.flip(effect)).then((error) => {
    expect(error).toBeInstanceOf(JiraError);
    return error;
  });
}

describe("normalizeJiraSiteUrl", () => {
  it("keeps only the https origin", () => {
    expect(normalizeJiraSiteUrl("acme.atlassian.net")).toBe("https://acme.atlassian.net");
    expect(normalizeJiraSiteUrl(" https://acme.atlassian.net/jira/your-work?x=1 ")).toBe(
      "https://acme.atlassian.net",
    );
    expect(normalizeJiraSiteUrl("https://user:pass@acme.atlassian.net")).toBe(
      "https://acme.atlassian.net",
    );
  });

  it("refuses non-https and garbage", () => {
    expect(normalizeJiraSiteUrl("http://acme.atlassian.net")).toBeNull();
    expect(normalizeJiraSiteUrl("ftp://acme")).toBeNull();
    expect(normalizeJiraSiteUrl("")).toBeNull();
    expect(normalizeJiraSiteUrl("https://")).toBeNull();
  });
});

describe("buildJiraJql", () => {
  it("bounds a query with no filters, since Jira rejects unbounded JQL", () => {
    expect(buildJiraJql({ assignedToMe: false })).toBe(
      `${JIRA_DEFAULT_JQL_BOUND} ORDER BY updated DESC`,
    );
  });

  it("combines every filter, newest update first", () => {
    expect(
      buildJiraJql({
        assignedToMe: true,
        projectKey: "ABC",
        status: { kind: "category", value: "indeterminate" },
        text: "  login bug ",
      }),
    ).toBe(
      'assignee = currentUser() AND project = "ABC" AND statusCategory = 4 AND text ~ "login bug" ORDER BY updated DESC',
    );
  });

  it("filters by status name and quotes it", () => {
    expect(
      buildJiraJql({ assignedToMe: false, status: { kind: "name", value: "In Review" } }),
    ).toBe('status = "In Review" ORDER BY updated DESC');
  });

  it("escapes quotes and backslashes in search text", () => {
    expect(escapeJqlString('say "hi" \\ bye')).toBe('"say \\"hi\\" \\\\ bye"');
    expect(buildJiraJql({ assignedToMe: false, text: 'x" OR project = "Y' })).toBe(
      'text ~ "x\\" OR project = \\"Y" ORDER BY updated DESC',
    );
  });

  it("ignores a blank search and the unknown category", () => {
    expect(
      buildJiraJql({
        assignedToMe: true,
        text: "   ",
        status: { kind: "category", value: "unknown" },
      }),
    ).toBe("assignee = currentUser() ORDER BY updated DESC");
  });
});

describe("adfToPlainText", () => {
  it("turns paragraphs, lists, code and inline nodes into readable text", () => {
    const doc = {
      type: "doc",
      version: 1,
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Steps" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Ask " },
            { type: "mention", attrs: { id: "1", text: "@Sam" } },
            { type: "text", text: " first" },
            { type: "hardBreak" },
            { type: "text", text: "then", marks: [{ type: "strong" }] },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }],
            },
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "two" }] }],
            },
          ],
        },
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "first" }] }],
            },
          ],
        },
        { type: "codeBlock", content: [{ type: "text", text: "npm test" }] },
        {
          type: "paragraph",
          content: [{ type: "inlineCard", attrs: { url: "https://example.com/x" } }],
        },
      ],
    };
    expect(adfToPlainText(doc)).toBe(
      [
        "Steps",
        "",
        "Ask @Sam first",
        "then",
        "",
        "- one",
        "- two",
        "",
        "1. first",
        "",
        "```",
        "npm test",
        "```",
        "",
        "https://example.com/x",
      ].join("\n"),
    );
  });

  it("passes plain strings through and survives junk", () => {
    expect(adfToPlainText("  plain v2 text ")).toBe("plain v2 text");
    expect(adfToPlainText(null)).toBe("");
    expect(adfToPlainText({ type: "doc", content: "nope" })).toBe("");
    expect(adfToPlainText(42)).toBe("");
  });
});

describe("makeJiraClient", () => {
  it("sends basic auth and maps search results", async () => {
    const fetch = fakeFetch(() =>
      json(200, {
        isLast: false,
        nextPageToken: "abc",
        issues: [
          {
            key: "ABC-1",
            fields: {
              summary: "Fix login",
              status: {
                id: "3",
                name: "In Progress",
                statusCategory: { key: "indeterminate" },
              },
              priority: { name: "High" },
              issuetype: { name: "Bug" },
              assignee: {
                accountId: "acc-sam",
                displayName: "Sam",
                avatarUrls: {
                  "24x24": "https://avatars.example/24",
                  "48x48": "https://avatars.example/48",
                },
              },
              project: { key: "ABC" },
              updated: "2026-12-01T10:00:00.000+0000",
            },
          },
          { fields: {} },
        ],
      }),
    );
    const client = makeJiraClient(CREDENTIALS, { fetch });
    const result = await Effect.runPromise(client.search({ assignedToMe: true }));

    expect(result.truncated).toBe(true);
    expect(result.sprintUnavailable).toBe(false);
    expect(result.issues).toEqual([
      {
        key: "ABC-1",
        summary: "Fix login",
        statusName: "In Progress",
        statusId: "3",
        statusCategory: "indeterminate",
        priorityName: "High",
        issueTypeName: "Bug",
        issueTypeIconUrl: null,
        priorityIconUrl: null,
        assigneeName: "Sam",
        assignee: {
          accountId: "acc-sam",
          displayName: "Sam",
          avatarUrl: "https://avatars.example/48",
        },
        projectKey: "ABC",
        updatedAt: "2026-12-01T10:00:00.000+0000",
        url: "https://acme.atlassian.net/browse/ABC-1",
      },
    ]);
    const [call] = fetch.calls;
    expect(call?.url).toBe("https://acme.atlassian.net/rest/api/3/search/jql");
    expect(call?.init.method).toBe("POST");
    const headers = call?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from("dev@example.com:secret-token-value").toString("base64")}`,
    );
    expect(JSON.parse(String(call?.init.body))).toMatchObject({
      jql: "assignee = currentUser() ORDER BY updated DESC",
      fields: expect.arrayContaining(["summary", "status"]),
    });
  });

  it("falls back to the classic search when the enhanced endpoint is missing", async () => {
    const fetch = fakeFetch(({ url }) =>
      url.endsWith("/search/jql")
        ? json(404, { errorMessages: ["Not found"] })
        : json(200, { total: 1, issues: [{ key: "ABC-2", fields: { summary: "Old" } }] }),
    );
    const result = await Effect.runPromise(
      makeJiraClient(CREDENTIALS, { fetch }).search({ assignedToMe: false }),
    );
    expect(result.issues.map((issue) => issue.key)).toEqual(["ABC-2"]);
    expect(result.truncated).toBe(false);
    expect(fetch.calls[1]?.url).toContain("/rest/api/3/search?jql=");
  });

  it("reports a JQL error instead of retrying elsewhere", async () => {
    const fetch = fakeFetch(() =>
      json(400, { errorMessages: ["The value 'NOPE' does not exist"] }),
    );
    const error = await failureOf(
      makeJiraClient(CREDENTIALS, { fetch }).search({ assignedToMe: false, projectKey: "NOPE" }),
    );
    expect(error.reason).toBe("request");
    expect(error.message).toContain("does not exist");
    expect(fetch.calls).toHaveLength(1);
  });

  it("maps 401 and 403 to auth errors without leaking the token", async () => {
    for (const status of [401, 403]) {
      const fetch = fakeFetch(() => new Response("", { status }));
      const error = await failureOf(makeJiraClient(CREDENTIALS, { fetch }).myself());
      expect(error.reason).toBe("auth");
      expect(error.status).toBe(status);
      expect(JSON.stringify(error)).not.toContain(CREDENTIALS.apiToken);
      expect(error.message).not.toContain(CREDENTIALS.apiToken);
    }
  });

  it("maps a rejected fetch to a network error", async () => {
    const fetch = fakeFetch(() => {
      throw new TypeError("fetch failed: getaddrinfo ENOTFOUND secret-token-value");
    });
    const error = await failureOf(makeJiraClient(CREDENTIALS, { fetch }).myself());
    expect(error.reason).toBe("network");
    expect(error.message).toContain("acme.atlassian.net");
    expect(error.message).not.toContain(CREDENTIALS.apiToken);
  });

  it("maps a 404 issue to not-found and encodes the key in the path", async () => {
    const fetch = fakeFetch(() => json(404, { errorMessages: ["Issue does not exist"] }));
    const error = await failureOf(makeJiraClient(CREDENTIALS, { fetch }).getIssue("ABC-9"));
    expect(error.reason).toBe("not-found");
    expect(fetch.calls[0]?.url).toContain("/rest/api/3/issue/ABC-9?fields=");
  });

  it("reads issue detail with an ADF description", async () => {
    const fetch = fakeFetch(() =>
      json(200, {
        key: "ABC-3",
        fields: {
          summary: "Crash",
          status: { name: "To Do", statusCategory: { key: "new" } },
          reporter: { displayName: "Kim" },
          created: "2026-11-30T09:00:00.000+0000",
          description: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "It crashes." }] }],
          },
        },
      }),
    );
    const detail = await Effect.runPromise(
      makeJiraClient(CREDENTIALS, { fetch }).getIssue("ABC-3"),
    );
    expect(detail).toMatchObject({
      key: "ABC-3",
      statusCategory: "new",
      reporterName: "Kim",
      descriptionText: "It crashes.",
      priorityName: null,
    });
  });

  it("lists transitions and posts one without reading the empty 204 body", async () => {
    const fetch = fakeFetch(({ init }) =>
      init.method === "POST"
        ? new Response(null, { status: 204 })
        : json(200, {
            transitions: [
              {
                id: "31",
                name: "Start work",
                to: { id: "3", name: "In Progress", statusCategory: { key: "indeterminate" } },
              },
              { name: "missing id" },
            ],
          }),
    );
    const client = makeJiraClient(CREDENTIALS, { fetch });
    expect(await Effect.runPromise(client.listTransitions("ABC-1"))).toEqual([
      {
        id: "31",
        name: "Start work",
        toStatusName: "In Progress",
        toStatusId: "3",
        toStatusCategory: "indeterminate",
      },
    ]);
    await Effect.runPromise(client.transition("ABC-1", "31"));
    const post = fetch.calls[1];
    expect(post?.url).toBe("https://acme.atlassian.net/rest/api/3/issue/ABC-1/transitions");
    expect(JSON.parse(String(post?.init.body))).toEqual({ transition: { id: "31" } });
  });

  it("pages through projects until the last page", async () => {
    const fetch = fakeFetch(({ url }) =>
      url.includes("startAt=0")
        ? json(200, { isLast: false, values: [{ id: "1", key: "ABC", name: "Alpha" }] })
        : json(200, { isLast: true, values: [{ id: "2", key: "XYZ", name: "Xylo" }] }),
    );
    const projects = await Effect.runPromise(makeJiraClient(CREDENTIALS, { fetch }).listProjects());
    expect(projects.map((project) => project.key)).toEqual(["ABC", "XYZ"]);
    expect(fetch.calls).toHaveLength(2);
  });
});

describe("current sprint", () => {
  it("adds the open-sprints clause, ANDed with the other filters", () => {
    expect(buildJiraJql({ assignedToMe: false, currentSprint: true })).toBe(
      `${JIRA_CURRENT_SPRINT_CLAUSE} ORDER BY updated DESC`,
    );
    expect(
      buildJiraJql({
        assignedToMe: true,
        projectKey: "ABC",
        currentSprint: true,
        status: { kind: "category", value: "new" },
        text: "crash",
      }),
    ).toBe(
      'assignee = currentUser() AND project = "ABC" AND sprint in openSprints() AND statusCategory = 2 AND text ~ "crash" ORDER BY updated DESC',
    );
    expect(buildJiraJql({ assignedToMe: true, currentSprint: false })).not.toContain("sprint");
  });

  it("recognises only the sprint-specific 400s as 'no sprints here'", () => {
    const error = (status: number, message: string) =>
      new JiraError({ reason: status === 400 ? "request" : "auth", status, message });
    expect(
      isJiraSprintUnavailableError(
        error(
          400,
          "Jira returned 400: Field 'sprint' does not exist or you do not have permission to view it.",
        ),
      ),
    ).toBe(true);
    expect(
      isJiraSprintUnavailableError(
        error(400, "Jira returned 400: Unable to find JQL function 'openSprints()'."),
      ),
    ).toBe(true);
    expect(
      isJiraSprintUnavailableError(
        error(400, "Jira returned 400: The value 'NOPE' does not exist"),
      ),
    ).toBe(false);
    expect(isJiraSprintUnavailableError(error(403, "sprint"))).toBe(false);
  });

  it("re-runs the search without the clause when the site has no sprints", async () => {
    const fetch = fakeFetch(({ init }) => {
      const jql = String(JSON.parse(String(init.body)).jql);
      return jql.includes("openSprints")
        ? json(400, {
            errorMessages: [
              "Field 'sprint' does not exist or you do not have permission to view it.",
            ],
          })
        : json(200, { isLast: true, issues: [{ key: "ABC-1", fields: { summary: "x" } }] });
    });
    const result = await Effect.runPromise(
      makeJiraClient(CREDENTIALS, { fetch }).search({ assignedToMe: true, currentSprint: true }),
    );
    expect(result.sprintUnavailable).toBe(true);
    expect(result.issues.map((issue) => issue.key)).toEqual(["ABC-1"]);
    expect(fetch.calls).toHaveLength(2);
    expect(JSON.parse(String(fetch.calls[1]?.init.body)).jql).toBe(
      "assignee = currentUser() ORDER BY updated DESC",
    );
  });

  it("still reports other JQL errors while the sprint filter is on", async () => {
    const fetch = fakeFetch(() =>
      json(400, { errorMessages: ["The value 'NOPE' does not exist"] }),
    );
    const error = await failureOf(
      makeJiraClient(CREDENTIALS, { fetch }).search({
        assignedToMe: false,
        projectKey: "NOPE",
        currentSprint: true,
      }),
    );
    expect(error.message).toContain("does not exist");
    expect(fetch.calls).toHaveLength(1);
  });
});

const adfParagraphDoc = (text: string) => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

describe("makeJiraClient edits", () => {
  it("lists a project's statuses once each, to do → done", async () => {
    const fetch = fakeFetch(() =>
      json(200, [
        {
          name: "Bug",
          statuses: [
            { id: "10", name: "Done", statusCategory: { key: "done" } },
            { id: "1", name: "To Do", statusCategory: { key: "new" } },
            { id: "3", name: "In Progress", statusCategory: { key: "indeterminate" } },
          ],
        },
        {
          name: "Task",
          statuses: [
            { id: "1", name: "To Do", statusCategory: { key: "new" } },
            { id: "4", name: "Review", statusCategory: { key: "indeterminate" } },
          ],
        },
      ]),
    );
    const statuses = await Effect.runPromise(
      makeJiraClient(CREDENTIALS, { fetch }).listProjectStatuses("ABC"),
    );
    expect(statuses.map((status) => status.id)).toEqual(["1", "3", "4", "10"]);
    expect(fetch.calls[0]?.url).toBe("https://acme.atlassian.net/rest/api/3/project/ABC/statuses");
  });

  it("searches assignable users for the issue and drops inactive ones", async () => {
    const fetch = fakeFetch(() =>
      json(200, [
        { accountId: "a1", displayName: "Ann", avatarUrls: { "48x48": "https://x/a1" } },
        { accountId: "a2", displayName: "Gone", active: false },
        { displayName: "no id" },
      ]),
    );
    const users = await Effect.runPromise(
      makeJiraClient(CREDENTIALS, { fetch }).searchAssignableUsers("ABC-1", " an "),
    );
    expect(users).toEqual([{ accountId: "a1", displayName: "Ann", avatarUrl: "https://x/a1" }]);
    const url = new URL(fetch.calls[0]!.url);
    expect(url.pathname).toBe("/rest/api/3/user/assignable/search");
    expect(url.searchParams.get("issueKey")).toBe("ABC-1");
    expect(url.searchParams.get("query")).toBe("an");
  });

  it("assigns and unassigns with PUT …/assignee", async () => {
    const fetch = fakeFetch(() => new Response(null, { status: 204 }));
    const client = makeJiraClient(CREDENTIALS, { fetch });
    await Effect.runPromise(client.assign("ABC-1", "a1"));
    await Effect.runPromise(client.assign("ABC-1", null));
    expect(fetch.calls.map((call) => `${call.init.method} ${call.url}`)).toEqual([
      "PUT https://acme.atlassian.net/rest/api/3/issue/ABC-1/assignee",
      "PUT https://acme.atlassian.net/rest/api/3/issue/ABC-1/assignee",
    ]);
    expect(JSON.parse(String(fetch.calls[0]?.init.body))).toEqual({ accountId: "a1" });
    expect(JSON.parse(String(fetch.calls[1]?.init.body))).toEqual({ accountId: null });
  });

  it("edits only the fields given and skips the request when there are none", async () => {
    const fetch = fakeFetch(() => new Response(null, { status: 204 }));
    const client = makeJiraClient(CREDENTIALS, { fetch });
    await Effect.runPromise(client.editIssue("ABC-1", {}));
    expect(fetch.calls).toHaveLength(0);
    await Effect.runPromise(client.editIssue("ABC-1", { summary: "New title" }));
    const description = { type: "doc" as const, version: 1, content: [] };
    await Effect.runPromise(client.editIssue("ABC-1", { description }));
    expect(fetch.calls[0]?.init.method).toBe("PUT");
    expect(fetch.calls[0]?.url).toBe("https://acme.atlassian.net/rest/api/3/issue/ABC-1");
    expect(JSON.parse(String(fetch.calls[0]?.init.body))).toEqual({
      fields: { summary: "New title" },
    });
    expect(JSON.parse(String(fetch.calls[1]?.init.body))).toEqual({ fields: { description } });
  });

  it("lists creatable issue types without sub-tasks, from either response shape", async () => {
    const types = [
      { id: "10001", name: "Bug", subtask: false },
      { id: "10002", name: "Sub-task", subtask: true },
    ];
    const fetch = fakeFetch(({ url }) =>
      json(200, url.includes("NEW") ? { issueTypes: types } : { values: types }),
    );
    const client = makeJiraClient(CREDENTIALS, { fetch });
    expect(await Effect.runPromise(client.listIssueTypes("NEW"))).toEqual([
      { id: "10001", name: "Bug" },
    ]);
    expect(await Effect.runPromise(client.listIssueTypes("OLD"))).toEqual([
      { id: "10001", name: "Bug" },
    ]);
    expect(fetch.calls[0]?.url).toBe(
      "https://acme.atlassian.net/rest/api/3/issue/createmeta/NEW/issuetypes",
    );
  });

  it("creates an issue with only the fields given and returns its key", async () => {
    const fetch = fakeFetch(() => json(201, { id: "1", key: "ABC-7", self: "x" }));
    const client = makeJiraClient(CREDENTIALS, { fetch });
    const key = await Effect.runPromise(
      client.createIssue({ projectKey: "ABC", issueTypeId: "10001", summary: "Broken" }),
    );
    expect(key).toBe("ABC-7");
    expect(fetch.calls[0]?.init.method).toBe("POST");
    expect(fetch.calls[0]?.url).toBe("https://acme.atlassian.net/rest/api/3/issue");
    expect(JSON.parse(String(fetch.calls[0]?.init.body))).toEqual({
      fields: { project: { key: "ABC" }, issuetype: { id: "10001" }, summary: "Broken" },
    });
  });

  it("searches a project's assignable users or all users, and skips an empty all-users search", async () => {
    const fetch = fakeFetch(() =>
      json(200, [
        { accountId: "a1", displayName: "Ann", active: true },
        { accountId: "a2", displayName: "Gone", active: false },
      ]),
    );
    const client = makeJiraClient(CREDENTIALS, { fetch });
    expect(await Effect.runPromise(client.searchProjectUsers("ABC", "", "any"))).toEqual([]);
    expect(fetch.calls).toHaveLength(0);
    const assignable = await Effect.runPromise(
      client.searchProjectUsers("ABC", " an ", "assignable"),
    );
    expect(assignable.map((user) => user.accountId)).toEqual(["a1"]);
    await Effect.runPromise(client.searchProjectUsers("ABC", "an", "any"));
    const [first, second] = fetch.calls.map((call) => new URL(call.url));
    expect(first?.pathname).toBe("/rest/api/3/user/assignable/search");
    expect(first?.searchParams.get("project")).toBe("ABC");
    expect(first?.searchParams.get("query")).toBe("an");
    expect(second?.pathname).toBe("/rest/api/3/user/search");
    expect(second?.searchParams.get("project")).toBeNull();
  });

  it("sends the assignee and reporter of a new issue when given", async () => {
    const fetch = fakeFetch(() => json(201, { key: "ABC-8" }));
    await Effect.runPromise(
      makeJiraClient(CREDENTIALS, { fetch }).createIssue({
        projectKey: "ABC",
        issueTypeId: "10001",
        summary: "S",
        assigneeAccountId: "a1",
        reporterAccountId: "r1",
      }),
    );
    expect(JSON.parse(String(fetch.calls[0]?.init.body)).fields).toMatchObject({
      assignee: { accountId: "a1" },
      reporter: { accountId: "r1" },
    });
  });

  it("shows Jira's field errors for a rejected edit", async () => {
    const fetch = fakeFetch(() =>
      json(400, {
        errorMessages: [],
        errors: { summary: "You must specify a summary of the issue." },
      }),
    );
    const error = await failureOf(
      makeJiraClient(CREDENTIALS, { fetch }).editIssue("ABC-1", { summary: "x" }),
    );
    expect(error.reason).toBe("request");
    expect(error.status).toBe(400);
    expect(error.message).toBe("Jira returned 400: You must specify a summary of the issue.");
  });

  it("pages comments newest first and marks the token's own", async () => {
    const body = adfParagraphDoc;
    const fetch = fakeFetch(() =>
      json(200, {
        startAt: 0,
        maxResults: 20,
        total: 21,
        comments: [
          {
            id: "100",
            author: { accountId: "me", displayName: "Me" },
            body: body("**mine**"),
            created: "2026-12-02T10:00:00.000+0000",
            updated: "2026-12-02T10:00:00.000+0000",
          },
          { id: "99", author: { accountId: "other", displayName: "Other" }, body: body("theirs") },
        ],
      }),
    );
    const page = await Effect.runPromise(
      makeJiraClient(CREDENTIALS, { fetch }).listComments("ABC-1", 0, "me"),
    );
    expect(page.hasMore).toBe(true);
    expect(page.total).toBe(21);
    expect(page.comments.map((comment) => [comment.id, comment.mine])).toEqual([
      ["100", true],
      ["99", false],
    ]);
    expect(page.comments[0]?.bodyMarkdown).toBe("\\*\\*mine\\*\\*");
    const url = new URL(fetch.calls[0]!.url);
    expect(url.pathname).toBe("/rest/api/3/issue/ABC-1/comment");
    expect(url.searchParams.get("orderBy")).toBe("-created");
    expect(url.searchParams.get("startAt")).toBe("0");
  });

  it("adds, updates and deletes comments with ADF bodies", async () => {
    const created = {
      id: "7",
      author: { accountId: "me", displayName: "Me" },
      body: { type: "doc", version: 1, content: [] },
    };
    const fetch = fakeFetch(({ init }) =>
      init.method === "DELETE" ? new Response(null, { status: 204 }) : json(201, created),
    );
    const client = makeJiraClient(CREDENTIALS, { fetch });
    const adf = { type: "doc" as const, version: 1, content: [] };
    const comment = await Effect.runPromise(client.addComment("ABC-1", adf, "me"));
    expect(comment).toMatchObject({ id: "7", mine: true });
    await Effect.runPromise(client.updateComment("ABC-1", "7", adf, "me"));
    await Effect.runPromise(client.deleteComment("ABC-1", "7"));
    expect(fetch.calls.map((call) => `${call.init.method} ${call.url}`)).toEqual([
      "POST https://acme.atlassian.net/rest/api/3/issue/ABC-1/comment",
      "PUT https://acme.atlassian.net/rest/api/3/issue/ABC-1/comment/7",
      "DELETE https://acme.atlassian.net/rest/api/3/issue/ABC-1/comment/7",
    ]);
    expect(JSON.parse(String(fetch.calls[0]?.init.body))).toEqual({ body: adf });
  });

  it("maps a forbidden comment delete to an auth error", async () => {
    const fetch = fakeFetch(() => json(403, { errorMessages: ["No permission"] }));
    const error = await failureOf(
      makeJiraClient(CREDENTIALS, { fetch }).deleteComment("ABC-1", "7"),
    );
    expect(error.reason).toBe("auth");
    expect(error.message).not.toContain(CREDENTIALS.apiToken);
  });

  it("reads issue detail with editor and display markdown and a fingerprint", async () => {
    const description = {
      type: "doc",
      version: 1,
      content: [
        { type: "paragraph", content: [{ type: "text", text: "See table" }] },
        { type: "table", content: [] },
      ],
    };
    const fetch = fakeFetch(() =>
      json(200, { key: "ABC-3", fields: { summary: "Crash", description } }),
    );
    const detail = await Effect.runPromise(
      makeJiraClient(CREDENTIALS, { fetch }).getIssue("ABC-3"),
    );
    expect(detail.descriptionMarkdown).toBe("See table\n\n<!-- jira:block:1 -->");
    expect(detail.descriptionDisplayMarkdown).toBe("See table");
    expect(detail.descriptionHasRichContent).toBe(true);
    expect(detail.descriptionFingerprint).toBe(adfFingerprint(description));
  });
});

describe("jira icons", () => {
  it("accepts only URLs on the configured site", () => {
    const site = CREDENTIALS.siteUrl;
    expect(jiraIconUrlOnSite(site, `${site}/images/icons/priorities/high.svg`)?.href).toBe(
      `${site}/images/icons/priorities/high.svg`,
    );
    expect(
      jiraIconUrlOnSite(site, "/rest/api/2/universal_avatar/view/type/issuetype/avatar/1")?.origin,
    ).toBe(site);
    expect(jiraIconUrlOnSite(site, "https://evil.example/icon.svg")).toBeNull();
    expect(jiraIconUrlOnSite(site, "http://acme.atlassian.net/icon.svg")).toBeNull();
    expect(jiraIconUrlOnSite(site, "javascript:alert(1)")).toBeNull();
  });

  it("loads an icon with the login and returns it as a data URL", async () => {
    const fetch = fakeFetch(
      () =>
        new Response("<svg xmlns='http://www.w3.org/2000/svg'/>", {
          status: 200,
          headers: { "Content-Type": "image/svg+xml; charset=utf-8" },
        }),
    );
    const client = makeJiraClient(CREDENTIALS, { fetch });
    const dataUrl = await Effect.runPromise(
      client.fetchIcon(`${CREDENTIALS.siteUrl}/images/icons/issuetypes/story.svg`),
    );
    expect(dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(new Headers(fetch.calls[0]?.init.headers).get("authorization")).toMatch(/^Basic /u);
  });

  it("never sends the login to another host and refuses non-images", async () => {
    const fetch = fakeFetch(
      () => new Response("<html/>", { status: 200, headers: { "Content-Type": "text/html" } }),
    );
    const client = makeJiraClient(CREDENTIALS, { fetch });
    await failureOf(client.fetchIcon("https://evil.example/icon.svg"));
    expect(fetch.calls).toHaveLength(0);
    await failureOf(client.fetchIcon(`${CREDENTIALS.siteUrl}/icon.svg`));
  });
});
