// FILE: JiraService.ts (layer)
// Purpose: The live Jira service. The API token is kept in the server secret store under
//          `jira-api-token` and is never returned or logged; the site, email and thread links
//          live in `<stateDir>/jira.json`, rewritten atomically behind one permit so
//          concurrent link changes never lose each other.
// Layer: Server integration layer
// Exports: JiraServiceLive, makeJiraService

import type { JiraConfigStatus, JiraThreadLink } from "@synara/contracts";
import { Effect, FileSystem, Layer, Path } from "effect";
import * as Semaphore from "effect/Semaphore";

import { writeFileStringAtomically } from "../../atomicWrite";
import { ServerSecretStore } from "../../auth/Services/ServerSecretStore";
import { ServerConfig } from "../../config";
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

    const client: Effect.Effect<{ client: JiraClient; siteUrl: string }, JiraError> = Effect.gen(
      function* () {
        const state = yield* readState;
        const apiToken = yield* readToken;
        if (!state.siteUrl || !state.email || !apiToken) return yield* NOT_CONFIGURED;
        return {
          siteUrl: state.siteUrl,
          client: makeJiraClient(
            { siteUrl: state.siteUrl, email: state.email, apiToken },
            options.fetch ? { fetch: options.fetch } : {},
          ),
        };
      },
    );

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
          return status(next, false, true);
        }),
      );

    const withClient = <A>(use: (client: JiraClient) => Effect.Effect<A, JiraError>) =>
      client.pipe(Effect.flatMap(({ client }) => use(client)));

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
