import { Schema } from "effect";

import { boundedTrimmedNonEmptyString, IsoDateTime, ThreadId } from "./baseSchemas";

// Jira Cloud: the server holds the site, email and API token and talks to Jira's REST API;
// the renderer only ever sees whether a token is stored, never the token itself.

/** No site, email or token is saved yet. */
export const JIRA_NOT_CONFIGURED_ERROR_CODE = "jira-not-configured";
/** Jira refused the saved credentials (401/403). */
export const JIRA_AUTH_ERROR_CODE = "jira-auth";
/** Jira could not be reached (DNS, TLS, timeout, offline). */
export const JIRA_NETWORK_ERROR_CODE = "jira-network";
/** Jira answered with another error (bad JQL, missing issue, server error). */
export const JIRA_REQUEST_ERROR_CODE = "jira-request";

/** An issue key such as `ABC-123`. */
export const JiraIssueKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]*-\d+$/u),
  Schema.isMaxLength(64),
);
export type JiraIssueKey = typeof JiraIssueKey.Type;

/** A project key such as `ABC`. */
export const JiraProjectKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]*$/u),
  Schema.isMaxLength(64),
);
export type JiraProjectKey = typeof JiraProjectKey.Type;

/** Jira's fixed status categories; `unknown` covers anything else it may send. */
export const JiraStatusCategory = Schema.Literals(["new", "indeterminate", "done", "unknown"]);
export type JiraStatusCategory = typeof JiraStatusCategory.Type;

export const JiraConfigStatus = Schema.Struct({
  configured: Schema.Boolean,
  /** Origin such as `https://acme.atlassian.net`, or null when nothing is saved. */
  siteUrl: Schema.NullOr(Schema.String),
  /** Shown to the owner only; paired devices get null. */
  email: Schema.NullOr(Schema.String),
  hasToken: Schema.Boolean,
});
export type JiraConfigStatus = typeof JiraConfigStatus.Type;

/**
 * `apiToken` may be omitted to keep the stored token, but only while the site stays the
 * same: a token is never sent to a host it was not entered for.
 */
export const JiraSaveConfigInput = Schema.Struct({
  siteUrl: boundedTrimmedNonEmptyString(2048),
  email: boundedTrimmedNonEmptyString(320),
  apiToken: Schema.optional(boundedTrimmedNonEmptyString(4096)),
});
export type JiraSaveConfigInput = typeof JiraSaveConfigInput.Type;

export const JiraTestConnectionResult = Schema.Struct({
  accountId: Schema.String,
  displayName: Schema.String,
});
export type JiraTestConnectionResult = typeof JiraTestConnectionResult.Type;

export const JiraProject = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  name: Schema.String,
});
export type JiraProject = typeof JiraProject.Type;

export const JiraStatusFilter = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("category"), value: JiraStatusCategory }),
  Schema.Struct({ kind: Schema.Literal("name"), value: boundedTrimmedNonEmptyString(128) }),
]);
export type JiraStatusFilter = typeof JiraStatusFilter.Type;

export const JiraSearchInput = Schema.Struct({
  assignedToMe: Schema.Boolean,
  projectKey: Schema.optional(JiraProjectKey),
  status: Schema.optional(JiraStatusFilter),
  text: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
});
export type JiraSearchInput = typeof JiraSearchInput.Type;

export const JiraIssueSummary = Schema.Struct({
  key: Schema.String,
  summary: Schema.String,
  statusName: Schema.String,
  statusCategory: JiraStatusCategory,
  priorityName: Schema.NullOr(Schema.String),
  issueTypeName: Schema.NullOr(Schema.String),
  assigneeName: Schema.NullOr(Schema.String),
  projectKey: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(IsoDateTime),
  /** `https://<site>/browse/<KEY>`. */
  url: Schema.String,
});
export type JiraIssueSummary = typeof JiraIssueSummary.Type;

export const JiraSearchResult = Schema.Struct({
  issues: Schema.Array(JiraIssueSummary),
  /** More issues match than were returned. */
  truncated: Schema.Boolean,
});
export type JiraSearchResult = typeof JiraSearchResult.Type;

export const JiraIssueInput = Schema.Struct({ issueKey: JiraIssueKey });
export type JiraIssueInput = typeof JiraIssueInput.Type;

export const JiraIssueDetail = Schema.Struct({
  ...JiraIssueSummary.fields,
  reporterName: Schema.NullOr(Schema.String),
  createdAt: Schema.NullOr(IsoDateTime),
  /** The description, converted from Atlassian Document Format to plain text. */
  descriptionText: Schema.String,
});
export type JiraIssueDetail = typeof JiraIssueDetail.Type;

export const JiraTransition = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  toStatusName: Schema.String,
  toStatusCategory: JiraStatusCategory,
});
export type JiraTransition = typeof JiraTransition.Type;

export const JiraTransitionInput = Schema.Struct({
  issueKey: JiraIssueKey,
  transitionId: Schema.String.check(Schema.isPattern(/^\d+$/u), Schema.isMaxLength(32)),
});
export type JiraTransitionInput = typeof JiraTransitionInput.Type;

export const JiraThreadLink = Schema.Struct({
  threadId: ThreadId,
  issueKey: Schema.String,
  siteUrl: Schema.String,
  summary: Schema.String,
  linkedAt: IsoDateTime,
});
export type JiraThreadLink = typeof JiraThreadLink.Type;

export const JiraThreadInput = Schema.Struct({ threadId: ThreadId });
export type JiraThreadInput = typeof JiraThreadInput.Type;

export const JiraLinkThreadInput = Schema.Struct({
  threadId: ThreadId,
  issueKey: JiraIssueKey,
  summary: Schema.String.check(Schema.isMaxLength(1024)),
});
export type JiraLinkThreadInput = typeof JiraLinkThreadInput.Type;

export const JiraUnlinkThreadResult = Schema.Struct({ unlinked: Schema.Boolean });
export type JiraUnlinkThreadResult = typeof JiraUnlinkThreadResult.Type;
