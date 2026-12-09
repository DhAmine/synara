// FILE: gitlabMapping.ts
// Purpose: Map GitLab merge requests and project settings into the GitHub-shaped results the
//          change-request layer returns, so callers read one shape for both hosts.
// Layer: Server change-request logic (no I/O)
// Exports: gitlabMergeStateStatus, gitlabMergeRequestToSummary, gitlabMergeRequestChecks,
//          GITLAB_PIPELINE_CHECK_NAME,
//          gitlabMergeRequestToReadiness, gitlabMergeCapabilities, GitLab error details

import type { GitPullRequestCheck, PullRequestMergeCapabilities } from "@synara/contracts";

import type { GitHubPullRequestSummary } from "../git/Services/GitHubCli.ts";
import type { GitLabMergeRequest, GitLabProjectMergeSettings } from "../git/Services/GitLabCli.ts";
import type { ChangeRequestMergeReadiness } from "./Services/ChangeRequestHost.ts";

export const FORK_MERGE_REQUESTS_UNSUPPORTED_DETAIL = "Fork merge requests aren't supported yet.";
/** Worded so `isHeadMovedMergeError` recognizes it, like `gh`'s `--match-head-commit` refusal. */
export const GITLAB_HEAD_MOVED_DETAIL =
  "GitLab did not merge: the head commit changed since it was checked.";

/** GitLab's `detailed_merge_status` as GitHub's `mergeStateStatus` vocabulary. */
export function gitlabMergeStateStatus(detailedMergeStatus: string | null): string {
  switch (detailedMergeStatus) {
    case "mergeable":
      return "CLEAN";
    case "ci_still_running":
    case "ci_must_pass":
      return "BLOCKED";
    case "need_rebase":
      return "BEHIND";
    case "conflict":
      return "DIRTY";
    case "draft_status":
      return "DRAFT";
    default:
      return "UNKNOWN";
  }
}

function gitlabState(state: GitLabMergeRequest["state"]): "open" | "closed" | "merged" {
  switch (state) {
    case "merged":
      return "merged";
    case "closed":
      return "closed";
    // `locked` is GitLab finishing a merge; staying open keeps watchers polling until it lands.
    case "opened":
    case "locked":
      return "open";
  }
}

function gitlabMergeability(
  mergeRequest: GitLabMergeRequest,
): "mergeable" | "conflicting" | "unknown" {
  if (mergeRequest.hasConflicts || mergeRequest.detailedMergeStatus === "conflict") {
    return "conflicting";
  }
  return mergeRequest.detailedMergeStatus === "mergeable" ? "mergeable" : "unknown";
}

export function gitlabMergeRequestToSummary(
  mergeRequest: GitLabMergeRequest,
): GitHubPullRequestSummary {
  return {
    number: mergeRequest.iid,
    title: mergeRequest.title,
    url: mergeRequest.url,
    baseRefName: mergeRequest.targetBranch,
    headRefName: mergeRequest.sourceBranch,
    state: gitlabState(mergeRequest.state),
    isDraft: mergeRequest.draft,
    mergeability: gitlabMergeability(mergeRequest),
    isCrossRepository: mergeRequest.isCrossProject,
    ...(mergeRequest.updatedAt ? { updatedAt: mergeRequest.updatedAt } : {}),
    host: "gitlab",
  };
}

/** Name of the check added when the pipeline's own status disagrees with its jobs. */
export const GITLAB_PIPELINE_CHECK_NAME = "Pipeline";

/** A pipeline status that says more than its jobs can: failed, or not finished yet. */
function pipelineCheckStatus(status: string): "failure" | "pending" | null {
  switch (status) {
    case "failed":
      return "failure";
    case "created":
    case "pending":
    case "running":
      return "pending";
    default:
      return null;
  }
}

function jobsRollUp(jobs: ReadonlyArray<GitPullRequestCheck>): "failure" | "pending" | "success" {
  if (jobs.some((job) => job.status === "failure")) return "failure";
  if (jobs.some((job) => job.status === "pending")) return "pending";
  return "success";
}

/**
 * The head pipeline's jobs and bridges; none while GitLab has not created a pipeline yet. When
 * the pipeline's own status disagrees with them (a job Synara could not read failed, say), a
 * "Pipeline" check carries that status so the checks never read greener than the pipeline.
 */
export function gitlabMergeRequestChecks(
  mergeRequest: GitLabMergeRequest,
): ReadonlyArray<GitPullRequestCheck> {
  const pipeline = mergeRequest.headPipeline;
  if (!pipeline) return [];
  const status = pipelineCheckStatus(pipeline.status);
  if (status === null || status === jobsRollUp(pipeline.jobs)) return pipeline.jobs;
  return [...pipeline.jobs, { name: GITLAB_PIPELINE_CHECK_NAME, status, url: null }];
}

export function gitlabMergeRequestToReadiness(
  mergeRequest: GitLabMergeRequest,
): ChangeRequestMergeReadiness {
  const status = gitlabMergeStateStatus(mergeRequest.detailedMergeStatus);
  return {
    number: mergeRequest.iid,
    url: mergeRequest.url,
    state: gitlabState(mergeRequest.state),
    isDraft: mergeRequest.draft,
    mergeability: gitlabMergeability(mergeRequest),
    // No head pipeline can mean one is still being created, and empty checks read as "all
    // passed", so a merge request without one is never clean.
    mergeStateStatus: status === "CLEAN" && mergeRequest.headPipeline === null ? "BLOCKED" : status,
    reviewDecision: mergeRequest.detailedMergeStatus === "not_approved" ? "REVIEW_REQUIRED" : null,
    headSha: mergeRequest.sha,
    checks: gitlabMergeRequestChecks(mergeRequest),
    autoMergeEnabled: mergeRequest.mergeWhenPipelineSucceeds,
  };
}

/**
 * Merge methods the project allows. A merge commit needs `merge_method` other than fast-forward
 * and a squash option other than "always"; squash is off only when the project never squashes; "rebase" stands for GitLab's
 * rebase-then-merge and fast-forward methods. Branch deletion is not read, so it reports false.
 */
export function gitlabMergeCapabilities(
  settings: GitLabProjectMergeSettings,
): PullRequestMergeCapabilities {
  return {
    // "Always squash" squashes every merge, so a plain merge commit is not on offer.
    merge: settings.mergeMethod !== "ff" && settings.squashOption !== "always",
    squash: settings.squashOption !== "never",
    rebase: settings.mergeMethod === "rebase_merge" || settings.mergeMethod === "ff",
    deleteBranchOnMerge: false,
  };
}
