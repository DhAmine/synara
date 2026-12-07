import { Schema } from "effect";
import * as Rpc from "effect/unstable/rpc/Rpc";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";

import {
  JiraConfigStatus,
  JiraIssueDetail,
  JiraIssueInput,
  JiraLinkThreadInput,
  JiraProject,
  JiraSaveConfigInput,
  JiraSearchInput,
  JiraSearchResult,
  JiraTestConnectionResult,
  JiraThreadInput,
  JiraThreadLink,
  JiraTransition,
  JiraTransitionInput,
  JiraUnlinkThreadResult,
} from "./jira";
import { WsRpcError } from "./rpc";
import { WS_METHODS } from "./ws";

// Jira RPCs live in a satellite group, like the project-agent ones: folding them into
// WsFeatureRpcGroup pushes its inferred type past the declaration emit limit.

export const WsJiraGetConfigRpc = Rpc.make(WS_METHODS.jiraGetConfig, {
  payload: Schema.Struct({}),
  success: JiraConfigStatus,
  error: WsRpcError,
});

export const WsJiraSaveConfigRpc = Rpc.make(WS_METHODS.jiraSaveConfig, {
  payload: JiraSaveConfigInput,
  success: JiraConfigStatus,
  error: WsRpcError,
});

export const WsJiraTestConnectionRpc = Rpc.make(WS_METHODS.jiraTestConnection, {
  payload: Schema.Struct({}),
  success: JiraTestConnectionResult,
  error: WsRpcError,
});

export const WsJiraDisconnectRpc = Rpc.make(WS_METHODS.jiraDisconnect, {
  payload: Schema.Struct({}),
  success: JiraConfigStatus,
  error: WsRpcError,
});

export const WsJiraListProjectsRpc = Rpc.make(WS_METHODS.jiraListProjects, {
  payload: Schema.Struct({}),
  success: Schema.Array(JiraProject),
  error: WsRpcError,
});

export const WsJiraSearchRpc = Rpc.make(WS_METHODS.jiraSearch, {
  payload: JiraSearchInput,
  success: JiraSearchResult,
  error: WsRpcError,
});

export const WsJiraGetIssueRpc = Rpc.make(WS_METHODS.jiraGetIssue, {
  payload: JiraIssueInput,
  success: JiraIssueDetail,
  error: WsRpcError,
});

export const WsJiraListTransitionsRpc = Rpc.make(WS_METHODS.jiraListTransitions, {
  payload: JiraIssueInput,
  success: Schema.Array(JiraTransition),
  error: WsRpcError,
});

export const WsJiraTransitionIssueRpc = Rpc.make(WS_METHODS.jiraTransitionIssue, {
  payload: JiraTransitionInput,
  success: JiraIssueDetail,
  error: WsRpcError,
});

export const WsJiraGetThreadLinkRpc = Rpc.make(WS_METHODS.jiraGetThreadLink, {
  payload: JiraThreadInput,
  success: Schema.NullOr(JiraThreadLink),
  error: WsRpcError,
});

export const WsJiraLinkThreadRpc = Rpc.make(WS_METHODS.jiraLinkThread, {
  payload: JiraLinkThreadInput,
  success: JiraThreadLink,
  error: WsRpcError,
});

export const WsJiraUnlinkThreadRpc = Rpc.make(WS_METHODS.jiraUnlinkThread, {
  payload: JiraThreadInput,
  success: JiraUnlinkThreadResult,
  error: WsRpcError,
});

export const WsJiraRpcGroup = RpcGroup.make(
  WsJiraGetConfigRpc,
  WsJiraSaveConfigRpc,
  WsJiraTestConnectionRpc,
  WsJiraDisconnectRpc,
  WsJiraListProjectsRpc,
  WsJiraSearchRpc,
  WsJiraGetIssueRpc,
  WsJiraListTransitionsRpc,
  WsJiraTransitionIssueRpc,
  WsJiraGetThreadLinkRpc,
  WsJiraLinkThreadRpc,
  WsJiraUnlinkThreadRpc,
);
