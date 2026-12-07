import type {
  JiraConfigStatus,
  JiraIssueDetail,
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
  readonly getThreadLink: (threadId: ThreadId) => Effect.Effect<JiraThreadLink | null, JiraError>;
  readonly linkThread: (input: JiraLinkThreadInput) => Effect.Effect<JiraThreadLink, JiraError>;
  readonly unlinkThread: (threadId: ThreadId) => Effect.Effect<boolean, JiraError>;
}

export class JiraService extends ServiceMap.Service<JiraService, JiraServiceShape>()(
  "synara/jira/Services/JiraService",
) {}
