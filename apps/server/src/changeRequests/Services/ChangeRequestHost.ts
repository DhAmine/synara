// FILE: ChangeRequestHost.ts
// Purpose: One service for the pull request / merge request operations the commit flow, the
//          Environment panel, Auto-fix and Auto-merge use, with a GitHub (`gh`) and a GitLab
//          (`glab`) implementation chosen by the resolved repository.
// Layer: Server service contract
// Exports: ChangeRequestRepository, ChangeRequestReference, ChangeRequestMergeReadiness,
//          ChangeRequestHostError, ChangeRequestHostShape, ChangeRequestHost

import type {
  GitPullRequestCheck,
  PullRequestMergeCapabilities,
  PullRequestMergeMethod,
} from "@synara/contracts";
import type { Effect, PlatformError } from "effect";
import { ServiceMap } from "effect";

import type { GitHubCliError, GitLabCliError } from "../../git/Errors.ts";
import type { GitHubPullRequestSummary } from "../../git/Services/GitHubCli.ts";

/**
 * Where a branch's change requests live. The GitHub variant is the fallback for every remote that
 * is not GitLab, including remotes the GitHub parser cannot read (SSH aliases, `insteadOf`, GitHub
 * Enterprise) and no remote at all, so `gh` keeps resolving those from the working directory.
 */
export type ChangeRequestRepository =
  | {
      readonly host: "github";
      /** `owner/repo` when the remote parses as github.com; null leaves the choice to `gh`. */
      readonly nameWithOwner: string | null;
      readonly cwd: string;
      readonly remoteName: string | null;
    }
  | {
      readonly host: "gitlab";
      /** Web host, such as `gitlab.com` or `git.example.com:8443`. */
      readonly gitlabHost: string;
      /** Full path with namespace, such as `group/sub/app`. */
      readonly projectPath: string;
      readonly cwd: string;
      readonly remoteName: string | null;
    };

/** A pull request number / MR iid, or a string `gh` resolves (URL, number, branch). */
export type ChangeRequestReference = number | string;

/** Merge readiness of one pull request or merge request, as the Auto-merge decision reads it. */
export interface ChangeRequestMergeReadiness {
  readonly number: number;
  readonly url: string;
  readonly state: "open" | "closed" | "merged";
  readonly isDraft: boolean;
  readonly mergeability: "mergeable" | "conflicting" | "unknown";
  /** GitHub's `mergeStateStatus` (CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE, ...), upper-cased. */
  readonly mergeStateStatus: string | null;
  /** APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or null when no review is involved. */
  readonly reviewDecision: string | null;
  readonly headSha: string | null;
  readonly checks: ReadonlyArray<GitPullRequestCheck>;
  /** True while the host's native auto-merge is enabled on the change request. */
  readonly autoMergeEnabled: boolean;
}

/** GitHub errors pass through unwrapped so GitHub callers see exactly what they see today. */
export type ChangeRequestHostError = GitHubCliError | GitLabCliError;

export interface ChangeRequestWithChecks {
  readonly summary: GitHubPullRequestSummary;
  readonly checks: ReadonlyArray<GitPullRequestCheck>;
  /** Commit the checks ran against; null when the host did not report it. */
  readonly headSha: string | null;
}

export interface ChangeRequestHostShape {
  /** Resolve the host of the branch's push remote (cached per cwd + remote name). */
  readonly resolveRepository: (input: {
    readonly cwd: string;
    readonly branch: string | null;
  }) => Effect.Effect<ChangeRequestRepository>;
  /**
   * The checkout's remote that points at this GitLab project, checking every configured remote,
   * or null. Accepts a GitLab reference that is not the branch's push remote (a GitHub origin
   * with a GitLab push remote, say) without letting a URL name a host the checkout lacks.
   */
  readonly findGitLabRemote: (input: {
    readonly cwd: string;
    readonly gitlabHost: string;
    readonly projectPath: string;
  }) => Effect.Effect<Extract<ChangeRequestRepository, { host: "gitlab" }> | null>;
  /**
   * Run a background read through the host's read queue. GitHub uses its shared queue; GitLab
   * reads are already queued inside `GitLabCli`, so this runs the effect as is.
   */
  readonly withRead: <A, E, R>(
    repo: ChangeRequestRepository,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ChangeRequestHostError, R>;
  /**
   * Open change requests for a branch. On GitHub `branch` is a `gh` head selector and the list is
   * `gh`'s, unchanged. On GitLab: same-project MRs only, and none for a fork.
   */
  readonly findOpenForBranch: (
    repo: ChangeRequestRepository,
    branch: string,
    options?: { readonly limit?: number },
  ) => Effect.Effect<ReadonlyArray<GitHubPullRequestSummary>, ChangeRequestHostError>;
  /** Change requests for a branch in any state; same rules as `findOpenForBranch`. */
  readonly findLatestForBranch: (
    repo: ChangeRequestRepository,
    branch: string,
    options?: { readonly limit?: number },
  ) => Effect.Effect<ReadonlyArray<GitHubPullRequestSummary>, ChangeRequestHostError>;
  readonly get: (
    repo: ChangeRequestRepository,
    reference: ChangeRequestReference,
    options?: { readonly background?: boolean },
  ) => Effect.Effect<GitHubPullRequestSummary, ChangeRequestHostError>;
  /**
   * Fail early when `create` is bound to fail for the repository itself: a GitLab fork, whose
   * merge requests target another project. Always succeeds on GitHub, with no process run.
   */
  readonly assertCanCreate: (
    repo: ChangeRequestRepository,
  ) => Effect.Effect<void, ChangeRequestHostError>;
  /**
   * Create a change request. GitHub returns null (callers look the new PR up, as today) and fails
   * with `gh`'s own error when one already exists; the body is written to a temp file that is
   * always removed. GitLab returns the new MR, and fails for forks.
   */
  readonly create: (
    repo: ChangeRequestRepository,
    input: {
      readonly head: string;
      readonly base: string;
      readonly title: string;
      readonly body: string;
      readonly draft?: boolean | undefined;
    },
  ) => Effect.Effect<
    GitHubPullRequestSummary | null,
    ChangeRequestHostError | PlatformError.PlatformError
  >;
  readonly getDefaultBranch: (
    repo: ChangeRequestRepository,
  ) => Effect.Effect<string | null, ChangeRequestHostError>;
  readonly getWithChecks: (
    repo: ChangeRequestRepository,
    reference: ChangeRequestReference,
  ) => Effect.Effect<ChangeRequestWithChecks, ChangeRequestHostError>;
  readonly getMergeCapabilities: (
    repo: ChangeRequestRepository,
  ) => Effect.Effect<PullRequestMergeCapabilities, ChangeRequestHostError>;
  readonly merge: (
    repo: ChangeRequestRepository,
    reference: ChangeRequestReference,
    method?: PullRequestMergeMethod,
  ) => Effect.Effect<
    { readonly mergeOutcome: "merged" | "enqueued" | null },
    ChangeRequestHostError
  >;
  readonly setAutoMerge: (
    repo: ChangeRequestRepository,
    reference: ChangeRequestReference,
    input: { readonly enabled: boolean; readonly method: PullRequestMergeMethod },
  ) => Effect.Effect<
    { readonly outcome: "enabled" | "disabled" | "merged" | "unsupported" },
    ChangeRequestHostError
  >;
  readonly getMergeReadiness: (
    repo: ChangeRequestRepository,
    reference: ChangeRequestReference,
  ) => Effect.Effect<ChangeRequestMergeReadiness, ChangeRequestHostError>;
  /**
   * Merge only if the head is still `headSha`. A moved head fails with a detail that
   * `isHeadMovedMergeError` recognizes, on both hosts.
   */
  readonly mergeAtHead: (
    repo: ChangeRequestRepository,
    reference: ChangeRequestReference,
    input: { readonly method: PullRequestMergeMethod; readonly headSha: string },
  ) => Effect.Effect<void, ChangeRequestHostError>;
}

export class ChangeRequestHost extends ServiceMap.Service<
  ChangeRequestHost,
  ChangeRequestHostShape
>()("synara/changeRequests/Services/ChangeRequestHost") {}
