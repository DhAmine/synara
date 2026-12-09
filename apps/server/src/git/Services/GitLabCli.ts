import type {
  GitHubInboxSort,
  GitHubInboxState,
  GitPullRequestCheck,
  PullRequestActor,
  PullRequestLabel,
  PullRequestMergeMethod,
} from "@synara/contracts";
import type { GitLabProjectRef } from "@synara/shared/gitlabRepository";
import { ServiceMap } from "effect";
import type { Effect } from "effect";

import type { GitLabCliError } from "../Errors.ts";

/** One GitLab issue as `glab` reports it, normalized to the inbox's issue fields. */
export interface GitLabIssueData {
  /** The project-scoped `iid`, which GitLab shows as `#12`. */
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly author: PullRequestActor | null;
  readonly state: "open" | "closed";
  readonly labels: ReadonlyArray<PullRequestLabel>;
  readonly assignees: ReadonlyArray<PullRequestActor>;
  readonly commentCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
  readonly body: string;
}

export interface GitLabIssueList {
  readonly issues: ReadonlyArray<GitLabIssueData>;
  /** The project has more issues in this state than one page returned. */
  readonly truncated: boolean;
}

/** Names one GitLab project on one host for the merge request commands. Both values come from a
 * remote URL, so the layer URL-encodes the path and passes the host to `glab` explicitly. */
export interface GitLabProjectTarget {
  readonly host: string;
  /** Full path with namespace, such as `group/sub/app`. */
  readonly projectPath: string;
  /** Kept for symmetry with the Git services; `glab api` runs in an isolated directory instead. */
  readonly cwd: string;
}

export interface GitLabHeadPipeline {
  /** GitLab's pipeline status, such as `running`, `success`, or `failed`. */
  readonly status: string;
  /** Jobs and bridges; empty when they were not requested, such as in a branch listing. */
  readonly jobs: ReadonlyArray<GitPullRequestCheck>;
}

/** One merge request as the GitLab REST API reports it, normalized for the change-request layer. */
export interface GitLabMergeRequest {
  /** The project-scoped `iid`, which GitLab shows as `!12`. */
  readonly iid: number;
  readonly url: string;
  readonly title: string;
  readonly state: "opened" | "closed" | "merged" | "locked";
  readonly draft: boolean;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  /** Source and target are different projects, which Synara does not support yet. */
  readonly isCrossProject: boolean;
  /** The head commit of the source branch. Null when GitLab has not reported it. */
  readonly sha: string | null;
  /** GitLab's `detailed_merge_status`, such as `mergeable` or `ci_still_running`. */
  readonly detailedMergeStatus: string | null;
  readonly hasConflicts: boolean;
  readonly mergeWhenPipelineSucceeds: boolean;
  readonly headPipeline: GitLabHeadPipeline | null;
  /** ISO time of the last update; absent when GitLab omits it. Orders "any state" lookups. */
  readonly updatedAt?: string | null;
}

export interface GitLabProjectMergeSettings {
  readonly defaultBranch: string;
  readonly mergeMethod: "merge" | "rebase_merge" | "ff";
  readonly squashOption: "never" | "always" | "default_on" | "default_off";
  readonly isFork: boolean;
}

export type GitLabMergeOutcome =
  | "merged"
  | "enabled"
  | "unsupported"
  | "head-changed"
  | "native-unavailable";

/**
 * Read-only GitLab access through `glab`, so Synara stores no GitLab tokens. Every command names
 * its host, so GitLab.com and self-hosted instances use whatever `glab auth login` configured.
 */
export interface GitLabCliShape {
  readonly listIssues: (input: {
    readonly project: GitLabProjectRef;
    readonly state: GitHubInboxState;
    readonly sort: GitHubInboxSort;
  }) => Effect.Effect<GitLabIssueList, GitLabCliError>;
  readonly getIssue: (input: {
    readonly project: GitLabProjectRef;
    readonly number: number;
  }) => Effect.Effect<GitLabIssueData, GitLabCliError>;
  /** True when `glab` is signed in to the host, which marks a self-hosted host without
   * "gitlab" in its name as GitLab. Never fails: a missing `glab` is simply false. */
  readonly isAuthenticatedHost: (input: { readonly host: string }) => Effect.Effect<boolean>;
  readonly listMergeRequestsForBranch: (
    input: GitLabProjectTarget & {
      readonly sourceBranch: string;
      readonly state: "opened" | "all";
    },
  ) => Effect.Effect<ReadonlyArray<GitLabMergeRequest>, GitLabCliError>;
  /** Reads the merge request and, when it has a head pipeline, that pipeline's jobs and bridges
   * (trigger jobs for child and downstream pipelines). */
  readonly getMergeRequest: (
    input: GitLabProjectTarget & { readonly iid: number },
  ) => Effect.Effect<GitLabMergeRequest, GitLabCliError>;
  readonly createMergeRequest: (
    input: GitLabProjectTarget & {
      readonly sourceBranch: string;
      readonly targetBranch: string;
      readonly title: string;
      readonly description: string;
      readonly draft: boolean;
    },
  ) => Effect.Effect<GitLabMergeRequest, GitLabCliError>;
  readonly getProjectMergeSettings: (
    input: GitLabProjectTarget,
  ) => Effect.Effect<GitLabProjectMergeSettings, GitLabCliError>;
  /**
   * `unsupported`: the project's settings cannot honor the requested method (rebase needs
   * `rebase_merge` or `ff`; squash is off when the squash option is `never`). `head-changed`: the
   * source branch moved past `sha` (HTTP 409), so nothing was merged. `native-unavailable`: only
   * with `whenPipelineSucceeds`, GitLab refused to set auto-merge (HTTP 405, 406 or 422), so the
   * caller can merge it itself later.
   */
  readonly mergeMergeRequest: (
    input: GitLabProjectTarget & {
      readonly iid: number;
      readonly method: PullRequestMergeMethod;
      readonly sha?: string | undefined;
      readonly whenPipelineSucceeds?: boolean | undefined;
    },
  ) => Effect.Effect<{ readonly outcome: GitLabMergeOutcome }, GitLabCliError>;
  readonly cancelAutoMerge: (
    input: GitLabProjectTarget & { readonly iid: number },
  ) => Effect.Effect<void, GitLabCliError>;
}

export class GitLabCli extends ServiceMap.Service<GitLabCli, GitLabCliShape>()(
  "synara/git/Services/GitLabCli",
) {}
