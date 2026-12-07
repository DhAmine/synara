import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  adfToPlainText,
  buildJiraJql,
  escapeJqlString,
  JIRA_DEFAULT_JQL_BOUND,
  JiraError,
  type JiraFetch,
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
              status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
              priority: { name: "High" },
              issuetype: { name: "Bug" },
              assignee: { displayName: "Sam" },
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
    expect(result.issues).toEqual([
      {
        key: "ABC-1",
        summary: "Fix login",
        statusName: "In Progress",
        statusCategory: "indeterminate",
        priorityName: "High",
        issueTypeName: "Bug",
        assigneeName: "Sam",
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
                to: { name: "In Progress", statusCategory: { key: "indeterminate" } },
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
