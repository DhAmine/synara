import { Schema } from "effect";
import * as Rpc from "effect/unstable/rpc/Rpc";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";

import {
  JiraAddCommentInput,
  JiraAssignableUsersInput,
  JiraAssignIssueInput,
  JiraComment,
  JiraCommentsInput,
  JiraCommentsPage,
  JiraConfigStatus,
  JiraDeleteCommentInput,
  JiraDeleteCommentResult,
  JiraCreateIssueInput,
  JiraEditIssueInput,
  JiraIcon,
  JiraIconInput,
  JiraIssueDetail,
  JiraIssueInput,
  JiraIssueType,
  JiraLinkThreadInput,
  JiraProject,
  JiraProjectInput,
  JiraProjectStatus,
  JiraUpdateCommentInput,
  JiraUser,
  JiraUserSearchInput,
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

export const WsJiraGetMyselfRpc = Rpc.make(WS_METHODS.jiraGetMyself, {
  payload: Schema.Struct({}),
  success: JiraTestConnectionResult,
  error: WsRpcError,
});

export const WsJiraListProjectStatusesRpc = Rpc.make(WS_METHODS.jiraListProjectStatuses, {
  payload: JiraProjectInput,
  success: Schema.Array(JiraProjectStatus),
  error: WsRpcError,
});

export const WsJiraSearchAssignableUsersRpc = Rpc.make(WS_METHODS.jiraSearchAssignableUsers, {
  payload: JiraAssignableUsersInput,
  success: Schema.Array(JiraUser),
  error: WsRpcError,
});

export const WsJiraAssignIssueRpc = Rpc.make(WS_METHODS.jiraAssignIssue, {
  payload: JiraAssignIssueInput,
  success: JiraIssueDetail,
  error: WsRpcError,
});

export const WsJiraEditIssueRpc = Rpc.make(WS_METHODS.jiraEditIssue, {
  payload: JiraEditIssueInput,
  success: JiraIssueDetail,
  error: WsRpcError,
});

export const WsJiraListIssueTypesRpc = Rpc.make(WS_METHODS.jiraListIssueTypes, {
  payload: JiraProjectInput,
  success: Schema.Array(JiraIssueType),
  error: WsRpcError,
});

export const WsJiraGetIconRpc = Rpc.make(WS_METHODS.jiraGetIcon, {
  payload: JiraIconInput,
  success: JiraIcon,
  error: WsRpcError,
});

export const WsJiraCreateIssueRpc = Rpc.make(WS_METHODS.jiraCreateIssue, {
  payload: JiraCreateIssueInput,
  success: JiraIssueDetail,
  error: WsRpcError,
});

export const WsJiraSearchUsersRpc = Rpc.make(WS_METHODS.jiraSearchUsers, {
  payload: JiraUserSearchInput,
  success: Schema.Array(JiraUser),
  error: WsRpcError,
});

export const WsJiraListCommentsRpc = Rpc.make(WS_METHODS.jiraListComments, {
  payload: JiraCommentsInput,
  success: JiraCommentsPage,
  error: WsRpcError,
});

export const WsJiraAddCommentRpc = Rpc.make(WS_METHODS.jiraAddComment, {
  payload: JiraAddCommentInput,
  success: JiraComment,
  error: WsRpcError,
});

export const WsJiraUpdateCommentRpc = Rpc.make(WS_METHODS.jiraUpdateComment, {
  payload: JiraUpdateCommentInput,
  success: JiraComment,
  error: WsRpcError,
});

export const WsJiraDeleteCommentRpc = Rpc.make(WS_METHODS.jiraDeleteComment, {
  payload: JiraDeleteCommentInput,
  success: JiraDeleteCommentResult,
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
  WsJiraGetMyselfRpc,
  WsJiraListProjectStatusesRpc,
  WsJiraSearchAssignableUsersRpc,
  WsJiraAssignIssueRpc,
  WsJiraEditIssueRpc,
  WsJiraListIssueTypesRpc,
  WsJiraGetIconRpc,
  WsJiraCreateIssueRpc,
  WsJiraSearchUsersRpc,
  WsJiraListCommentsRpc,
  WsJiraAddCommentRpc,
  WsJiraUpdateCommentRpc,
  WsJiraDeleteCommentRpc,
);
