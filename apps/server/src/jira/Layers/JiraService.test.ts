import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@synara/contracts";
import { Effect, FileSystem, Layer, Path } from "effect";
import { describe, expect, it } from "vitest";

import { ServerSecretStoreLive } from "../../auth/Layers/ServerSecretStore";
import { ServerSecretStore } from "../../auth/Services/ServerSecretStore";
import { ServerConfig } from "../../config";
import type { JiraFetch } from "../jiraClient";
import { parseJiraState } from "../jiraState";
import { JiraService } from "../Services/JiraService";
import { makeJiraService } from "./JiraService";

const TOKEN = "jira-test-token-123";

function makeLayer(fetch: JiraFetch) {
  // A fresh temp state dir per run, removed when the scope closes.
  const base = ServerConfig.layerTest(process.cwd(), {
    prefix: "synara-jira-service-test-",
  }).pipe(Layer.provideMerge(NodeServices.layer));
  const secrets = ServerSecretStoreLive.pipe(Layer.provide(base));
  return Layer.effect(JiraService, makeJiraService({ fetch })).pipe(
    Layer.provideMerge(Layer.mergeAll(secrets, base)),
  );
}

const run = <A>(
  // `unknown` errors: Effect.flip moves each step's success type into the error channel.
  effect: Effect.Effect<
    A,
    unknown,
    JiraService | ServerConfig | ServerSecretStore | FileSystem.FileSystem | Path.Path
  >,
  fetch: JiraFetch = async () => new Response("{}", { status: 200 }),
) => effect.pipe(Effect.provide(makeLayer(fetch)), Effect.scoped, Effect.runPromise);

describe("JiraServiceLive", () => {
  it("reports not configured until a site, email and token are saved", async () => {
    await run(
      Effect.gen(function* () {
        const jira = yield* JiraService;
        expect(yield* jira.getConfig({ includeEmail: true })).toEqual({
          configured: false,
          siteUrl: null,
          email: null,
          hasToken: false,
        });
        const error = yield* Effect.flip(jira.search({ assignedToMe: true }));
        expect(error.reason).toBe("not-configured");
      }),
    );
  });

  it("stores the token in the secret store only and hides the email from paired devices", async () => {
    await run(
      Effect.gen(function* () {
        const jira = yield* JiraService;
        const config = yield* ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const saved = yield* jira.saveConfig({
          siteUrl: "acme.atlassian.net/jira",
          email: "dev@example.com",
          apiToken: TOKEN,
        });
        expect(saved).toEqual({
          configured: true,
          siteUrl: "https://acme.atlassian.net",
          email: "dev@example.com",
          hasToken: true,
        });
        expect(JSON.stringify(saved)).not.toContain(TOKEN);

        const stateText = yield* fileSystem.readFileString(path.join(config.stateDir, "jira.json"));
        expect(stateText).not.toContain(TOKEN);
        const secrets = yield* ServerSecretStore;
        expect(new TextDecoder().decode((yield* secrets.get("jira-api-token")) ?? undefined)).toBe(
          TOKEN,
        );

        expect((yield* jira.getConfig({ includeEmail: false })).email).toBeNull();
      }),
    );
  });

  it("keeps the stored token only for the same site", async () => {
    await run(
      Effect.gen(function* () {
        const jira = yield* JiraService;
        yield* jira.saveConfig({
          siteUrl: "https://acme.atlassian.net",
          email: "dev@example.com",
          apiToken: TOKEN,
        });
        const sameSite = yield* jira.saveConfig({
          siteUrl: "https://acme.atlassian.net",
          email: "other@example.com",
        });
        expect(sameSite.email).toBe("other@example.com");
        const moved = yield* Effect.flip(
          jira.saveConfig({ siteUrl: "https://evil.example.com", email: "dev@example.com" }),
        );
        expect(moved.message).toContain("API token");
        expect((yield* jira.getConfig({ includeEmail: true })).siteUrl).toBe(
          "https://acme.atlassian.net",
        );
      }),
    );
  });

  it("links, reads and unlinks threads, and keeps links across a disconnect", async () => {
    await run(
      Effect.gen(function* () {
        const jira = yield* JiraService;
        const threadId = ThreadId.makeUnsafe("thread-1");
        const unconfigured = yield* Effect.flip(
          jira.linkThread({ threadId, issueKey: "ABC-1", summary: "Fix login" }),
        );
        expect(unconfigured.reason).toBe("not-configured");

        yield* jira.saveConfig({
          siteUrl: "https://acme.atlassian.net",
          email: "dev@example.com",
          apiToken: TOKEN,
        });
        yield* Effect.all(
          [
            jira.linkThread({ threadId, issueKey: "abc-1", summary: "Fix login" }),
            jira.linkThread({
              threadId: ThreadId.makeUnsafe("thread-2"),
              issueKey: "ABC-2",
              summary: "Other",
            }),
          ],
          { concurrency: "unbounded" },
        );
        expect(yield* jira.getThreadLink(threadId)).toMatchObject({
          threadId,
          issueKey: "ABC-1",
          siteUrl: "https://acme.atlassian.net",
          summary: "Fix login",
        });
        expect(yield* jira.getThreadLink(ThreadId.makeUnsafe("thread-2"))).not.toBeNull();

        yield* jira.disconnect();
        expect((yield* jira.getConfig({ includeEmail: true })).configured).toBe(false);
        expect(yield* jira.getThreadLink(threadId)).not.toBeNull();

        expect(yield* jira.unlinkThread(threadId)).toBe(true);
        expect(yield* jira.unlinkThread(threadId)).toBe(false);
        expect(yield* jira.getThreadLink(threadId)).toBeNull();
      }),
    );
  });

  it("calls Jira with the saved credentials and applies a transition", async () => {
    const calls: string[] = [];
    const fetch: JiraFetch = async (url, init) => {
      calls.push(`${init.method ?? "GET"} ${url}`);
      if (init.method === "POST") return new Response(null, { status: 204 });
      return new Response(
        JSON.stringify({
          key: "ABC-1",
          fields: { summary: "Fix", status: { name: "Done", statusCategory: { key: "done" } } },
        }),
        { status: 200 },
      );
    };
    await run(
      Effect.gen(function* () {
        const jira = yield* JiraService;
        yield* jira.saveConfig({
          siteUrl: "https://acme.atlassian.net",
          email: "dev@example.com",
          apiToken: TOKEN,
        });
        const issue = yield* jira.transitionIssue({ issueKey: "ABC-1", transitionId: "41" });
        expect(issue.statusCategory).toBe("done");
      }),
      fetch,
    );
    expect(calls[0]).toBe("POST https://acme.atlassian.net/rest/api/3/issue/ABC-1/transitions");
    expect(calls[1]).toMatch(/^GET https:\/\/acme\.atlassian\.net\/rest\/api\/3\/issue\/ABC-1\?/u);
  });
});

describe("JiraServiceLive edits", () => {
  const TABLE = { type: "table", attrs: { localId: "t1" }, content: [] };
  const DESCRIPTION = {
    type: "doc",
    version: 1,
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Intro" }] },
      TABLE,
      { type: "paragraph", content: [{ type: "text", text: "Outro" }] },
    ],
  };

  /** A Jira double: one issue with DESCRIPTION, recording every request. */
  function fakeJira() {
    const calls: Array<{ method: string; url: string; body: unknown }> = [];
    const fetch: JiraFetch = async (url, init) => {
      const method = init.method ?? "GET";
      calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/rest/api/3/myself")) {
        return new Response(JSON.stringify({ accountId: "me", displayName: "Me" }));
      }
      if (method === "PUT") return new Response(null, { status: 204 });
      if (url.includes("/comment")) {
        return new Response(
          JSON.stringify({
            startAt: 0,
            total: 1,
            comments: [{ id: "5", author: { accountId: "me", displayName: "Me" }, body: null }],
          }),
        );
      }
      return new Response(
        JSON.stringify({ key: "ABC-1", fields: { summary: "Fix", description: DESCRIPTION } }),
      );
    };
    return { calls, fetch };
  }

  const configured = Effect.gen(function* () {
    const jira = yield* JiraService;
    yield* jira.saveConfig({
      siteUrl: "https://acme.atlassian.net",
      email: "dev@example.com",
      apiToken: TOKEN,
    });
    return jira;
  });

  it("does not send an unchanged description, and refuses a stale one", async () => {
    const { calls, fetch } = fakeJira();
    await run(
      Effect.gen(function* () {
        const jira = yield* configured;
        const issue = yield* jira.getIssue("ABC-1");
        expect(issue.descriptionMarkdown).toBe("Intro\n\n<!-- jira:block:1 -->\n\nOutro");

        yield* jira.editIssue({
          issueKey: "ABC-1",
          description: {
            markdown: `${issue.descriptionMarkdown}\n`,
            baseFingerprint: issue.descriptionFingerprint,
          },
        });
        expect(calls.some((call) => call.method === "PUT")).toBe(false);

        const stale = yield* Effect.flip(
          jira.editIssue({
            issueKey: "ABC-1",
            description: { markdown: "changed", baseFingerprint: "not-the-current-one" },
          }),
        );
        expect(stale.message).toContain("changed in Jira");
        expect(calls.some((call) => call.method === "PUT")).toBe(false);
      }),
      fetch,
    );
  });

  it("saves an edited description with the unsupported block kept verbatim", async () => {
    const { calls, fetch } = fakeJira();
    await run(
      Effect.gen(function* () {
        const jira = yield* configured;
        const issue = yield* jira.getIssue("ABC-1");
        yield* jira.editIssue({
          issueKey: "ABC-1",
          summary: "Fix it",
          description: {
            markdown: issue.descriptionMarkdown.replace("Outro", "Outro **now**"),
            baseFingerprint: issue.descriptionFingerprint,
          },
        });
      }),
      fetch,
    );
    const put = calls.find((call) => call.method === "PUT");
    expect(put?.url).toBe("https://acme.atlassian.net/rest/api/3/issue/ABC-1");
    expect(put?.body).toEqual({
      fields: {
        summary: "Fix it",
        description: {
          type: "doc",
          version: 1,
          content: [
            DESCRIPTION.content[0],
            TABLE,
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Outro " },
                { type: "text", text: "now", marks: [{ type: "strong" }] },
              ],
            },
          ],
        },
      },
    });
  });

  it("marks the token's own comments and asks /myself once", async () => {
    const { calls, fetch } = fakeJira();
    await run(
      Effect.gen(function* () {
        const jira = yield* configured;
        const first = yield* jira.listComments({ issueKey: "ABC-1" });
        yield* jira.listComments({ issueKey: "ABC-1", startAt: 0 });
        expect(first.comments[0]?.mine).toBe(true);
        expect((yield* jira.getMyself()).accountId).toBe("me");
      }),
      fetch,
    );
    expect(calls.filter((call) => call.url.endsWith("/myself"))).toHaveLength(1);
  });
});

describe("parseJiraState", () => {
  it("reads a missing or corrupt file as empty and drops invalid links", () => {
    expect(parseJiraState(null)).toEqual({ siteUrl: null, email: null, links: {} });
    expect(parseJiraState("{not json")).toEqual({ siteUrl: null, email: null, links: {} });
    expect(parseJiraState("[]")).toEqual({ siteUrl: null, email: null, links: {} });
    const state = parseJiraState(
      JSON.stringify({
        siteUrl: "https://acme.atlassian.net",
        email: "dev@example.com",
        links: {
          "thread-1": {
            issueKey: "ABC-1",
            siteUrl: "https://acme.atlassian.net",
            summary: "ok",
            linkedAt: "2026-12-01T00:00:00.000Z",
          },
          "thread-2": { issueKey: "not a key", siteUrl: "https://acme.atlassian.net" },
          "thread-3": "garbage",
        },
      }),
    );
    expect(Object.keys(state.links)).toEqual(["thread-1"]);
    expect(state.siteUrl).toBe("https://acme.atlassian.net");
  });
});
