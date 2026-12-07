// FILE: wsJiraRpc.ts
// Purpose: The Jira RPC handlers and who may call each one.
// Layer: server RPC handlers
//
// Saving and removing the Jira credentials is the owner's call; any session may read
// issues through them, as with the GitHub inbox. Paired devices see whether Jira is
// connected but not the account's email. Every failure leaves as a WsRpcError whose
// `code` tells the panel which state to show (not connected, rejected token, offline).

import {
  JIRA_AUTH_ERROR_CODE,
  JIRA_NETWORK_ERROR_CODE,
  JIRA_NOT_CONFIGURED_ERROR_CODE,
  JIRA_REQUEST_ERROR_CODE,
  type JiraIssueInput,
  type JiraLinkThreadInput,
  type JiraSaveConfigInput,
  type JiraSearchInput,
  type JiraThreadInput,
  type JiraTransitionInput,
  WS_METHODS,
  WsRpcError,
} from "@synara/contracts";
import { LEAN_FEATURES } from "@synara/shared/leanFeatures";
import { Effect } from "effect";

import { JiraError } from "./jira/jiraClient";
import type { JiraServiceShape } from "./jira/Services/JiraService";
import { CurrentWsSessionRole } from "./wsConnectionSessions";
import { requireWsOwnerSession } from "./wsOwnerAuthorization";
import { isOwnerRole } from "./wsOwnerOnly";

const CODE_BY_REASON: Record<JiraError["reason"], string> = {
  "not-configured": JIRA_NOT_CONFIGURED_ERROR_CODE,
  auth: JIRA_AUTH_ERROR_CODE,
  network: JIRA_NETWORK_ERROR_CODE,
  "not-found": JIRA_REQUEST_ERROR_CODE,
  request: JIRA_REQUEST_ERROR_CODE,
};

/** A JiraError carries no credentials, so its message goes to the client as is. */
export function jiraErrorToRpcError(error: JiraError): WsRpcError {
  return new WsRpcError({
    message: error.message,
    code: CODE_BY_REASON[error.reason],
    retryable: error.reason === "network",
  });
}

export function makeJiraRpcHandlers({
  jira,
  toRpcError,
}: {
  readonly jira: JiraServiceShape;
  readonly toRpcError: (cause: unknown, fallbackMessage: string) => WsRpcError;
}) {
  const requireEnabled = LEAN_FEATURES.jira
    ? Effect.void
    : Effect.fail(
        new WsRpcError({ message: "Jira is turned off in this build.", retryable: false }),
      );

  const run = <A>(
    gate: Effect.Effect<void, WsRpcError>,
    make: () => Effect.Effect<A, JiraError | WsRpcError>,
    fallbackMessage: string,
  ) =>
    requireEnabled.pipe(
      Effect.andThen(gate),
      Effect.andThen(Effect.suspend(make)),
      Effect.mapError((cause) =>
        cause instanceof JiraError
          ? jiraErrorToRpcError(cause)
          : toRpcError(cause, fallbackMessage),
      ),
    );

  return {
    [WS_METHODS.jiraGetConfig]: () =>
      run(
        Effect.void,
        () =>
          Effect.gen(function* () {
            const role = yield* CurrentWsSessionRole;
            return yield* jira.getConfig({ includeEmail: isOwnerRole(role) });
          }),
        "Failed to read the Jira settings",
      ),
    [WS_METHODS.jiraSaveConfig]: (input: JiraSaveConfigInput) =>
      run(requireWsOwnerSession, () => jira.saveConfig(input), "Failed to save the Jira settings"),
    [WS_METHODS.jiraTestConnection]: () =>
      run(requireWsOwnerSession, () => jira.testConnection(), "Failed to test the Jira connection"),
    [WS_METHODS.jiraDisconnect]: () =>
      run(requireWsOwnerSession, () => jira.disconnect(), "Failed to disconnect Jira"),
    [WS_METHODS.jiraListProjects]: () =>
      run(Effect.void, () => jira.listProjects(), "Failed to load Jira projects"),
    [WS_METHODS.jiraSearch]: (input: JiraSearchInput) =>
      run(Effect.void, () => jira.search(input), "Failed to load Jira issues"),
    [WS_METHODS.jiraGetIssue]: (input: JiraIssueInput) =>
      run(Effect.void, () => jira.getIssue(input.issueKey), "Failed to load the Jira issue"),
    [WS_METHODS.jiraListTransitions]: (input: JiraIssueInput) =>
      run(
        Effect.void,
        () => jira.listTransitions(input.issueKey),
        "Failed to load the issue's transitions",
      ),
    [WS_METHODS.jiraTransitionIssue]: (input: JiraTransitionInput) =>
      run(Effect.void, () => jira.transitionIssue(input), "Failed to change the issue's status"),
    [WS_METHODS.jiraGetThreadLink]: (input: JiraThreadInput) =>
      run(Effect.void, () => jira.getThreadLink(input.threadId), "Failed to read the Jira link"),
    [WS_METHODS.jiraLinkThread]: (input: JiraLinkThreadInput) =>
      run(Effect.void, () => jira.linkThread(input), "Failed to link the Jira issue"),
    [WS_METHODS.jiraUnlinkThread]: (input: JiraThreadInput) =>
      run(
        Effect.void,
        () => jira.unlinkThread(input.threadId).pipe(Effect.map((unlinked) => ({ unlinked }))),
        "Failed to unlink the Jira issue",
      ),
  };
}
