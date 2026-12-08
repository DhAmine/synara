import type {
  JiraAddCommentInput,
  JiraAssignableUsersInput,
  JiraAssignIssueInput,
  JiraComment,
  JiraCommentsInput,
  JiraCommentsPage,
  JiraConfigStatus,
  JiraDeleteCommentInput,
  JiraCreateIssueInput,
  JiraEditIssueInput,
  JiraIssueType,
  JiraIcon,
  JiraIconInput,
  JiraProjectInput,
  JiraIssueDetail,
  JiraProjectStatus,
  JiraUpdateCommentInput,
  JiraUser,
  JiraUserSearchInput,
  JiraLinkThreadInput,
  JiraProject,
  JiraSaveConfigInput,
  JiraSearchInput,
  JiraSearchResult,
  JiraTestConnectionResult,
  JiraThreadLink,
  JiraTransition,
  JiraTransitionInput,
  ThreadId,
} from "@synara/contracts";
import type { Effect } from "effect";
import { ServiceMap } from "effect";

import type { JiraError } from "../jiraClient";

/**
 * Jira Cloud for the panel: the saved site/email (state file) and API token (secret store),
 * the REST calls made with them, and the thread ↔ issue links.
 */
export interface JiraServiceShape {
  /** `includeEmail` is false for paired devices, which never see the account's email. */
  readonly getConfig: (options: {
    readonly includeEmail: boolean;
  }) => Effect.Effect<JiraConfigStatus, JiraError>;
  readonly saveConfig: (input: JiraSaveConfigInput) => Effect.Effect<JiraConfigStatus, JiraError>;
  readonly disconnect: () => Effect.Effect<JiraConfigStatus, JiraError>;
  readonly testConnection: () => Effect.Effect<JiraTestConnectionResult, JiraError>;
  readonly listProjects: () => Effect.Effect<ReadonlyArray<JiraProject>, JiraError>;
  readonly search: (input: JiraSearchInput) => Effect.Effect<JiraSearchResult, JiraError>;
  readonly getIssue: (issueKey: string) => Effect.Effect<JiraIssueDetail, JiraError>;
  readonly listTransitions: (
    issueKey: string,
  ) => Effect.Effect<ReadonlyArray<JiraTransition>, JiraError>;
  /** Applies the transition, then returns the issue as Jira now has it. */
  readonly transitionIssue: (
    input: JiraTransitionInput,
  ) => Effect.Effect<JiraIssueDetail, JiraError>;
  /** The token's own account; cached per site and email until the settings change. */
  readonly getMyself: () => Effect.Effect<JiraTestConnectionResult, JiraError>;
  readonly listProjectStatuses: (
    projectKey: string,
  ) => Effect.Effect<ReadonlyArray<JiraProjectStatus>, JiraError>;
  readonly searchAssignableUsers: (
    input: JiraAssignableUsersInput,
  ) => Effect.Effect<ReadonlyArray<JiraUser>, JiraError>;
  /** Sets or clears the assignee, then returns the issue as Jira now has it. */
  readonly assignIssue: (input: JiraAssignIssueInput) => Effect.Effect<JiraIssueDetail, JiraError>;
  /**
   * Saves the summary and/or description, then returns the issue. The description is merged
   * block by block into the ADF Jira holds (see jiraAdf.ts), refused when that ADF changed
   * since the editor loaded it, and not sent at all when the markdown is unchanged.
   */
  readonly editIssue: (input: JiraEditIssueInput) => Effect.Effect<JiraIssueDetail, JiraError>;
  readonly listIssueTypes: (
    input: JiraProjectInput,
  ) => Effect.Effect<ReadonlyArray<JiraIssueType>, JiraError>;
  /** A type or priority icon on the Jira site, loaded with the login, as a `data:` URL. */
  readonly getIcon: (input: JiraIconInput) => Effect.Effect<JiraIcon, JiraError>;
  /**
   * Creates the issue (the markdown description converted to ADF, the assignee and reporter
   * as given), then returns it as Jira now has it.
   */
  readonly createIssue: (input: JiraCreateIssueInput) => Effect.Effect<JiraIssueDetail, JiraError>;
  readonly searchUsers: (
    input: JiraUserSearchInput,
  ) => Effect.Effect<ReadonlyArray<JiraUser>, JiraError>;
  readonly listComments: (input: JiraCommentsInput) => Effect.Effect<JiraCommentsPage, JiraError>;
  readonly addComment: (input: JiraAddCommentInput) => Effect.Effect<JiraComment, JiraError>;
  /** Merged like the description; Jira itself decides whether this account may edit it. */
  readonly updateComment: (input: JiraUpdateCommentInput) => Effect.Effect<JiraComment, JiraError>;
  readonly deleteComment: (input: JiraDeleteCommentInput) => Effect.Effect<void, JiraError>;
  readonly getThreadLink: (threadId: ThreadId) => Effect.Effect<JiraThreadLink | null, JiraError>;
  readonly linkThread: (input: JiraLinkThreadInput) => Effect.Effect<JiraThreadLink, JiraError>;
  readonly unlinkThread: (threadId: ThreadId) => Effect.Effect<boolean, JiraError>;
}

export class JiraService extends ServiceMap.Service<JiraService, JiraServiceShape>()(
  "synara/jira/Services/JiraService",
) {}
