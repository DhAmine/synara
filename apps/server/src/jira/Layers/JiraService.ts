// FILE: JiraService.ts (layer)
// Purpose: The live Jira service. The API token is kept in the server secret store under
//          `jira-api-token` and is never returned or logged; the site, email and thread links
//          live in `<stateDir>/jira.json`, rewritten atomically behind one permit so
//          concurrent link changes never lose each other.
// Layer: Server integration layer
// Exports: JiraServiceLive, makeJiraService

import type { JiraConfigStatus, JiraTestConnectionResult, JiraThreadLink } from "@synara/contracts";
import { Effect, FileSystem, Layer, Path } from "effect";
import * as Semaphore from "effect/Semaphore";

import { writeFileStringAtomically } from "../../atomicWrite";
import { ServerSecretStore } from "../../auth/Services/ServerSecretStore";
import { ServerConfig } from "../../config";
import {
  type AdfDoc,
  adfFingerprint,
  isAdfMarkdownUnchanged,
  markdownToAdf,
  mergeMarkdownIntoAdf,
} from "../jiraAdf";
import {
  JiraError,
  type JiraClient,
  type JiraFetch,
  makeJiraClient,
  normalizeJiraSiteUrl,
} from "../jiraClient";
import {
  type JiraState,
  parseJiraState,
  serializeJiraState,
  withJiraThreadLink,
  withoutJiraThreadLink,
} from "../jiraState";
import { JiraService, type JiraServiceShape } from "../Services/JiraService";

const TOKEN_SECRET_NAME = "jira-api-token";
const STATE_FILE_NAME = "jira.json";

const NOT_CONFIGURED = new JiraError({
  reason: "not-configured",
  message: "Jira is not connected. Add your site, email and API token in Settings → Jira.",
});

const storageError = (message: string) => new JiraError({ reason: "request", message });

export const makeJiraService = (options: { readonly fetch?: JiraFetch } = {}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig;
    const secrets = yield* ServerSecretStore;
    const statePath = path.join(config.stateDir, STATE_FILE_NAME);
    const permit = yield* Semaphore.make(1);

    const readState: Effect.Effect<JiraState> = fileSystem.readFileString(statePath).pipe(
      Effect.map((text) => parseJiraState(text)),
      // Missing or unreadable: start empty rather than failing every Jira call.
      Effect.orElseSucceed(() => parseJiraState(null)),
    );

    const writeState = (state: JiraState) =>
      writeFileStringAtomically({ filePath: statePath, contents: serializeJiraState(state) }).pipe(
        Effect.mapError(() => storageError("Could not save the Jira settings.")),
      );

    /** Read-modify-write under the permit. */
    const updateState = <A>(change: (state: JiraState) => { state: JiraState; result: A }) =>
      permit.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* readState;
          const { state, result } = change(current);
          if (state !== current) yield* writeState(state);
          return result;
        }),
      );

    const readToken = secrets.get(TOKEN_SECRET_NAME).pipe(
      Effect.map((bytes) => (bytes ? new TextDecoder().decode(bytes) : null)),
      Effect.mapError(() => storageError("Could not read the saved Jira API token.")),
    );

    const status = (state: JiraState, hasToken: boolean, includeEmail: boolean) =>
      ({
        configured: state.siteUrl !== null && state.email !== null && hasToken,
        siteUrl: state.siteUrl,
        email: includeEmail ? state.email : null,
        hasToken,
      }) satisfies JiraConfigStatus;

    const client: Effect.Effect<
      { client: JiraClient; siteUrl: string; accountKey: string },
      JiraError
    > = Effect.gen(function* () {
      const state = yield* readState;
      const apiToken = yield* readToken;
      if (!state.siteUrl || !state.email || !apiToken) return yield* NOT_CONFIGURED;
      return {
        siteUrl: state.siteUrl,
        accountKey: `${state.siteUrl}\n${state.email}`,
        client: makeJiraClient(
          { siteUrl: state.siteUrl, email: state.email, apiToken },
          options.fetch ? { fetch: options.fetch } : {},
        ),
      };
    });

    // The token's own account, for "mine" on comments and "Assign to me". Keyed by site and
    // email, and dropped whenever the settings are saved or removed.
    let cachedMyself: { key: string; value: JiraTestConnectionResult } | null = null;
    const forgetMyself = Effect.sync(() => {
      cachedMyself = null;
    });
    const getMyself: JiraServiceShape["getMyself"] = () =>
      client.pipe(
        Effect.flatMap(({ client: jira, accountKey }) => {
          const cached = cachedMyself;
          if (cached && cached.key === accountKey) return Effect.succeed(cached.value);
          return jira.myself().pipe(
            Effect.tap((value) =>
              Effect.sync(() => {
                if (value.accountId) cachedMyself = { key: accountKey, value };
              }),
            ),
          );
        }),
      );
    /** null when /myself fails: comments still load, none marked as mine. */
    const myAccountId = getMyself().pipe(
      Effect.map((me) => me.accountId || null),
      Effect.orElseSucceed(() => null),
    );

    const descriptionChanged = new JiraError({
      reason: "request",
      message:
        "The description changed in Jira since you opened it. Reload the issue and edit again.",
    });
    const commentChanged = new JiraError({
      reason: "request",
      message:
        "The comment changed in Jira since you opened it. Reload the comments and edit again.",
    });

    const getConfig: JiraServiceShape["getConfig"] = ({ includeEmail }) =>
      Effect.gen(function* () {
        const state = yield* readState;
        const token = yield* readToken;
        return status(state, token !== null, includeEmail);
      });

    const saveConfig: JiraServiceShape["saveConfig"] = (input) =>
      permit.withPermits(1)(
        Effect.gen(function* () {
          const siteUrl = normalizeJiraSiteUrl(input.siteUrl);
          if (!siteUrl) {
            return yield* new JiraError({
              reason: "request",
              message: "Enter your Jira site as an https address, like https://acme.atlassian.net.",
            });
          }
          const current = yield* readState;
          const storedToken = yield* readToken;
          // A kept token stays with the site it was entered for.
          if (
            input.apiToken === undefined &&
            (storedToken === null || current.siteUrl !== siteUrl)
          ) {
            return yield* new JiraError({
              reason: "request",
              message: "Enter the API token for this Jira site.",
            });
          }
          if (input.apiToken !== undefined) {
            yield* secrets
              .set(TOKEN_SECRET_NAME, new TextEncoder().encode(input.apiToken))
              .pipe(Effect.mapError(() => storageError("Could not save the Jira API token.")));
          }
          const next: JiraState = { ...current, siteUrl, email: input.email };
          yield* writeState(next);
          yield* forgetMyself;
          return status(next, true, true);
        }),
      );

    const disconnect: JiraServiceShape["disconnect"] = () =>
      permit.withPermits(1)(
        Effect.gen(function* () {
          yield* secrets
            .remove(TOKEN_SECRET_NAME)
            .pipe(Effect.mapError(() => storageError("Could not remove the Jira API token.")));
          const current = yield* readState;
          // Thread links stay: they name their own site and keep working after a reconnect.
          const next: JiraState = { ...current, siteUrl: null, email: null };
          yield* writeState(next);
          yield* forgetMyself;
          return status(next, false, true);
        }),
      );

    const withClient = <A>(use: (client: JiraClient) => Effect.Effect<A, JiraError>) =>
      client.pipe(Effect.flatMap(({ client }) => use(client)));

    const editIssue: JiraServiceShape["editIssue"] = (input) =>
      withClient((jira) =>
        Effect.gen(function* () {
          let description: AdfDoc | null | undefined;
          if (input.description) {
            const current = yield* jira.getIssueDescription(input.issueKey);
            if (adfFingerprint(current) !== input.description.baseFingerprint) {
              return yield* descriptionChanged;
            }
            if (!isAdfMarkdownUnchanged(current, input.description.markdown)) {
              description = mergeMarkdownIntoAdf(current, input.description.markdown);
            }
          }
          yield* jira.editIssue(input.issueKey, {
            ...(input.summary !== undefined ? { summary: input.summary } : {}),
            ...(description !== undefined ? { description } : {}),
          });
          return yield* jira.getIssue(input.issueKey);
        }),
      );

    const createIssue: JiraServiceShape["createIssue"] = (input) =>
      withClient((jira) =>
        Effect.gen(function* () {
          const description = input.description?.trim();
          const key = yield* jira.createIssue({
            projectKey: input.projectKey.toUpperCase(),
            issueTypeId: input.issueTypeId,
            summary: input.summary,
            ...(description ? { description: markdownToAdf(description) } : {}),
            ...(input.assigneeAccountId ? { assigneeAccountId: input.assigneeAccountId } : {}),
            ...(input.reporterAccountId ? { reporterAccountId: input.reporterAccountId } : {}),
          });
          return yield* jira.getIssue(key);
        }),
      );

    const updateComment: JiraServiceShape["updateComment"] = (input) =>
      withClient((jira) =>
        Effect.gen(function* () {
          const current = yield* jira.getCommentBody(input.issueKey, input.commentId);
          if (adfFingerprint(current) !== input.body.baseFingerprint) return yield* commentChanged;
          const body = mergeMarkdownIntoAdf(current, input.body.markdown);
          if (!body) {
            return yield* new JiraError({
              reason: "request",
              message: "A comment cannot be empty. Delete it instead.",
            });
          }
          const me = yield* myAccountId;
          return yield* jira.updateComment(input.issueKey, input.commentId, body, me);
        }),
      );

    const linkThread: JiraServiceShape["linkThread"] = (input) =>
      Effect.gen(function* () {
        const state = yield* readState;
        if (!state.siteUrl) return yield* NOT_CONFIGURED;
        const link: JiraThreadLink = {
          threadId: input.threadId,
          issueKey: input.issueKey.toUpperCase(),
          siteUrl: state.siteUrl,
          summary: input.summary,
          linkedAt: new Date().toISOString(),
        };
        yield* updateState((current) => ({
          state: withJiraThreadLink(current, link),
          result: link,
        }));
        return link;
      });

    return {
      getConfig,
      saveConfig,
      disconnect,
      testConnection: () => withClient((jira) => jira.myself()),
      listProjects: () => withClient((jira) => jira.listProjects()),
      search: (input) => withClient((jira) => jira.search(input)),
      getIssue: (issueKey) => withClient((jira) => jira.getIssue(issueKey)),
      listTransitions: (issueKey) => withClient((jira) => jira.listTransitions(issueKey)),
      transitionIssue: (input) =>
        withClient((jira) =>
          jira
            .transition(input.issueKey, input.transitionId)
            .pipe(Effect.andThen(jira.getIssue(input.issueKey))),
        ),
      getMyself,
      listProjectStatuses: (projectKey) =>
        withClient((jira) => jira.listProjectStatuses(projectKey)),
      searchAssignableUsers: (input) =>
        withClient((jira) => jira.searchAssignableUsers(input.issueKey, input.query)),
      assignIssue: (input) =>
        withClient((jira) =>
          jira
            .assign(input.issueKey, input.accountId)
            .pipe(Effect.andThen(jira.getIssue(input.issueKey))),
        ),
      editIssue,
      listIssueTypes: (input) => withClient((jira) => jira.listIssueTypes(input.projectKey)),
      getIcon: (input) =>
        withClient((jira) =>
          jira.fetchIcon(input.url).pipe(Effect.map((dataUrl) => ({ dataUrl }))),
        ),
      createIssue,
      searchUsers: (input) =>
        withClient((jira) => jira.searchProjectUsers(input.projectKey, input.query, input.scope)),
      listComments: (input) =>
        withClient((jira) =>
          myAccountId.pipe(
            Effect.flatMap((me) => jira.listComments(input.issueKey, input.startAt ?? 0, me)),
          ),
        ),
      addComment: (input) =>
        withClient((jira) =>
          myAccountId.pipe(
            Effect.flatMap((me) =>
              jira.addComment(input.issueKey, markdownToAdf(input.markdown), me),
            ),
          ),
        ),
      updateComment,
      deleteComment: (input) =>
        withClient((jira) => jira.deleteComment(input.issueKey, input.commentId)),
      getThreadLink: (threadId) =>
        readState.pipe(
          Effect.map((state) => {
            const link = state.links[threadId];
            return link ? { threadId, ...link } : null;
          }),
        ),
      linkThread,
      unlinkThread: (threadId) =>
        updateState((current) => {
          const state = withoutJiraThreadLink(current, threadId);
          return { state, result: state !== current };
        }),
    } satisfies JiraServiceShape;
  });

export const JiraServiceLive = Layer.effect(JiraService, makeJiraService());
