import { Schema } from "effect";

import { boundedTrimmedNonEmptyString, IsoDateTime, NonNegativeInt, ThreadId } from "./baseSchemas";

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

/** A Jira account as the panel shows it; `avatarUrl` is Jira's 48px avatar when it sends one. */
export const JiraUser = Schema.Struct({
  accountId: Schema.String,
  displayName: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
});
export type JiraUser = typeof JiraUser.Type;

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
  /** Only issues in an open sprint (`sprint in openSprints()`). */
  currentSprint: Schema.optional(Schema.Boolean),
});
export type JiraSearchInput = typeof JiraSearchInput.Type;

export const JiraIssueSummary = Schema.Struct({
  key: Schema.String,
  summary: Schema.String,
  statusName: Schema.String,
  /** Jira's status id; board columns and transitions match on it. */
  statusId: Schema.NullOr(Schema.String),
  statusCategory: JiraStatusCategory,
  priorityName: Schema.NullOr(Schema.String),
  issueTypeName: Schema.NullOr(Schema.String),
  /** Jira's own icon for the type and the priority, on the Jira site (needs sign-in to load). */
  issueTypeIconUrl: Schema.optional(Schema.NullOr(Schema.String)),
  priorityIconUrl: Schema.optional(Schema.NullOr(Schema.String)),
  assigneeName: Schema.NullOr(Schema.String),
  assignee: Schema.NullOr(JiraUser),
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
  /**
   * The current-sprint filter was asked for but the site or project has no sprints (no Jira
   * Software, or a kanban-only project), so the search ran without it.
   */
  sprintUnavailable: Schema.Boolean,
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
  /** The description for the editor; unsupported blocks are `<!-- jira:block:N -->` lines. */
  descriptionMarkdown: Schema.String,
  /** The description for reading: tables as tables, other rich blocks as their text. */
  descriptionDisplayMarkdown: Schema.String,
  /** Hash of the description's ADF the markdown came from; a save sends it back. */
  descriptionFingerprint: Schema.String,
  /** The description holds content the editor only shows as text or placeholder lines. */
  descriptionHasRichContent: Schema.Boolean,
});
export type JiraIssueDetail = typeof JiraIssueDetail.Type;

export const JiraTransition = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  toStatusName: Schema.String,
  toStatusId: Schema.NullOr(Schema.String),
  toStatusCategory: JiraStatusCategory,
});
export type JiraTransition = typeof JiraTransition.Type;

export const JiraTransitionInput = Schema.Struct({
  issueKey: JiraIssueKey,
  transitionId: Schema.String.check(Schema.isPattern(/^\d+$/u), Schema.isMaxLength(32)),
});
export type JiraTransitionInput = typeof JiraTransitionInput.Type;

const JiraCommentId = Schema.String.check(Schema.isPattern(/^\d+$/u), Schema.isMaxLength(32));
const JiraMarkdown = Schema.String.check(Schema.isMaxLength(32_768));
const JiraFingerprint = Schema.String.check(Schema.isMaxLength(64));

/** A status a project's workflows use, for the board's columns. */
export const JiraProjectStatus = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  category: JiraStatusCategory,
});
export type JiraProjectStatus = typeof JiraProjectStatus.Type;

export const JiraProjectInput = Schema.Struct({ projectKey: JiraProjectKey });
export type JiraProjectInput = typeof JiraProjectInput.Type;

/** An icon URL Jira returned (issue type, priority); the server loads it with the login. */
export const JiraIconInput = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(2048)),
});
export type JiraIconInput = typeof JiraIconInput.Type;

/** The icon as a `data:` URL, so the page can show it without Jira credentials. */
export const JiraIcon = Schema.Struct({ dataUrl: Schema.String });
export type JiraIcon = typeof JiraIcon.Type;

export const JiraAssignableUsersInput = Schema.Struct({
  issueKey: JiraIssueKey,
  query: Schema.String.check(Schema.isMaxLength(256)),
});
export type JiraAssignableUsersInput = typeof JiraAssignableUsersInput.Type;

/**
 * People in a project, for a new issue: `assignable` asks Jira who may take the project's
 * issues (the assignee), `any` searches every user (the reporter).
 */
export const JiraUserSearchInput = Schema.Struct({
  projectKey: JiraProjectKey,
  query: Schema.String.check(Schema.isMaxLength(256)),
  scope: Schema.Literals(["assignable", "any"]),
});
export type JiraUserSearchInput = typeof JiraUserSearchInput.Type;

/** `accountId: null` unassigns. */
export const JiraAssignIssueInput = Schema.Struct({
  issueKey: JiraIssueKey,
  accountId: Schema.NullOr(boundedTrimmedNonEmptyString(128)),
});
export type JiraAssignIssueInput = typeof JiraAssignIssueInput.Type;

/** An issue type a project can create (Bug, Task, Story…); sub-tasks are left out. */
export const JiraIssueType = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
});
export type JiraIssueType = typeof JiraIssueType.Type;

/** A new issue; the description is markdown, converted to Jira's format on the server. */
export const JiraCreateIssueInput = Schema.Struct({
  projectKey: JiraProjectKey,
  issueTypeId: Schema.String.check(Schema.isPattern(/^\d+$/u), Schema.isMaxLength(32)),
  summary: boundedTrimmedNonEmptyString(255),
  description: Schema.optional(JiraMarkdown),
  /** Left out: unassigned. */
  assigneeAccountId: Schema.optional(boundedTrimmedNonEmptyString(128)),
  /** Left out: Jira makes the token's account the reporter. */
  reporterAccountId: Schema.optional(boundedTrimmedNonEmptyString(128)),
});
export type JiraCreateIssueInput = typeof JiraCreateIssueInput.Type;

/** Markdown edited from the server's `*Markdown` and the fingerprint it came with. */
export const JiraRichTextEdit = Schema.Struct({
  markdown: JiraMarkdown,
  baseFingerprint: JiraFingerprint,
});
export type JiraRichTextEdit = typeof JiraRichTextEdit.Type;

/** Only the fields present are changed; an unchanged description is not sent to Jira. */
export const JiraEditIssueInput = Schema.Struct({
  issueKey: JiraIssueKey,
  summary: Schema.optional(boundedTrimmedNonEmptyString(255)),
  description: Schema.optional(JiraRichTextEdit),
});
export type JiraEditIssueInput = typeof JiraEditIssueInput.Type;

export const JiraComment = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(JiraUser),
  bodyMarkdown: Schema.String,
  bodyDisplayMarkdown: Schema.String,
  bodyFingerprint: Schema.String,
  bodyHasRichContent: Schema.Boolean,
  createdAt: Schema.NullOr(IsoDateTime),
  updatedAt: Schema.NullOr(IsoDateTime),
  /** Written by the account the API token belongs to, so it may be edited or deleted. */
  mine: Schema.Boolean,
});
export type JiraComment = typeof JiraComment.Type;

export const JiraCommentsInput = Schema.Struct({
  issueKey: JiraIssueKey,
  startAt: Schema.optional(NonNegativeInt),
});
export type JiraCommentsInput = typeof JiraCommentsInput.Type;

/** Newest first. */
export const JiraCommentsPage = Schema.Struct({
  comments: Schema.Array(JiraComment),
  startAt: NonNegativeInt,
  total: NonNegativeInt,
  hasMore: Schema.Boolean,
});
export type JiraCommentsPage = typeof JiraCommentsPage.Type;

export const JiraAddCommentInput = Schema.Struct({
  issueKey: JiraIssueKey,
  markdown: boundedTrimmedNonEmptyString(32_768),
});
export type JiraAddCommentInput = typeof JiraAddCommentInput.Type;

export const JiraUpdateCommentInput = Schema.Struct({
  issueKey: JiraIssueKey,
  commentId: JiraCommentId,
  body: JiraRichTextEdit,
});
export type JiraUpdateCommentInput = typeof JiraUpdateCommentInput.Type;

export const JiraDeleteCommentInput = Schema.Struct({
  issueKey: JiraIssueKey,
  commentId: JiraCommentId,
});
export type JiraDeleteCommentInput = typeof JiraDeleteCommentInput.Type;

export const JiraDeleteCommentResult = Schema.Struct({ deleted: Schema.Boolean });
export type JiraDeleteCommentResult = typeof JiraDeleteCommentResult.Type;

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
