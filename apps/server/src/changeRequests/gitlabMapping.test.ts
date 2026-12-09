import type { GitPullRequestCheck } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { GitLabMergeRequest } from "../git/Services/GitLabCli.ts";
import { pullRequestAutoMergeBlocker } from "../pullRequestAutoMerge/pullRequestAutoMergeDecision.ts";
import {
  GITLAB_PIPELINE_CHECK_NAME,
  gitlabMergeCapabilities,
  gitlabMergeRequestChecks,
  gitlabMergeRequestToReadiness,
  gitlabMergeRequestToSummary,
  gitlabMergeStateStatus,
} from "./gitlabMapping.ts";

function makeMergeRequest(overrides: Partial<GitLabMergeRequest> = {}): GitLabMergeRequest {
  return {
    iid: 7,
    url: "https://gitlab.example.com/group/app/-/merge_requests/7",
    title: "Add feature",
    state: "opened",
    draft: false,
    sourceBranch: "feature",
    targetBranch: "main",
    isCrossProject: false,
    sha: "abc123",
    detailedMergeStatus: "mergeable",
    hasConflicts: false,
    mergeWhenPipelineSucceeds: false,
    headPipeline: {
      status: "success",
      jobs: [{ name: "test", status: "success", url: null }],
    },
    ...overrides,
  };
}

describe("gitlabMergeStateStatus", () => {
  it.each([
    ["mergeable", "CLEAN"],
    ["ci_still_running", "BLOCKED"],
    ["ci_must_pass", "BLOCKED"],
    ["need_rebase", "BEHIND"],
    ["conflict", "DIRTY"],
    ["draft_status", "DRAFT"],
    ["not_approved", "UNKNOWN"],
    ["checking", "UNKNOWN"],
    ["something_new", "UNKNOWN"],
    [null, "UNKNOWN"],
  ] as const)("maps %s to %s", (detailed, expected) => {
    expect(gitlabMergeStateStatus(detailed)).toBe(expected);
  });
});

describe("gitlabMergeRequestToSummary", () => {
  it("maps the iid to the number and marks the host", () => {
    expect(gitlabMergeRequestToSummary(makeMergeRequest())).toEqual({
      number: 7,
      title: "Add feature",
      url: "https://gitlab.example.com/group/app/-/merge_requests/7",
      baseRefName: "main",
      headRefName: "feature",
      state: "open",
      isDraft: false,
      mergeability: "mergeable",
      isCrossRepository: false,
      host: "gitlab",
    });
  });

  it.each([
    ["opened", "open"],
    ["locked", "open"],
    ["merged", "merged"],
    ["closed", "closed"],
  ] as const)("maps state %s to %s", (state, expected) => {
    expect(gitlabMergeRequestToSummary(makeMergeRequest({ state })).state).toBe(expected);
  });

  it("reports conflicts from has_conflicts or the conflict status", () => {
    expect(gitlabMergeRequestToSummary(makeMergeRequest({ hasConflicts: true })).mergeability).toBe(
      "conflicting",
    );
    expect(
      gitlabMergeRequestToSummary(makeMergeRequest({ detailedMergeStatus: "conflict" }))
        .mergeability,
    ).toBe("conflicting");
    expect(
      gitlabMergeRequestToSummary(makeMergeRequest({ detailedMergeStatus: "checking" }))
        .mergeability,
    ).toBe("unknown");
  });
});

describe("gitlabMergeRequestToReadiness", () => {
  it("is ready when mergeable with a passed pipeline", () => {
    const readiness = gitlabMergeRequestToReadiness(makeMergeRequest());
    expect(readiness).toEqual({
      number: 7,
      url: "https://gitlab.example.com/group/app/-/merge_requests/7",
      state: "open",
      isDraft: false,
      mergeability: "mergeable",
      mergeStateStatus: "CLEAN",
      reviewDecision: null,
      headSha: "abc123",
      checks: [{ name: "test", status: "success", url: null }],
      autoMergeEnabled: false,
    });
    expect(pullRequestAutoMergeBlocker(readiness)).toBeNull();
  });

  it("is not ready without a head pipeline, even when GitLab says mergeable", () => {
    const readiness = gitlabMergeRequestToReadiness(makeMergeRequest({ headPipeline: null }));
    expect(readiness.checks).toEqual([]);
    expect(readiness.mergeStateStatus).not.toBe("CLEAN");
    expect(pullRequestAutoMergeBlocker(readiness)).not.toBeNull();
  });

  it("asks for review when approvals are missing", () => {
    const readiness = gitlabMergeRequestToReadiness(
      makeMergeRequest({ detailedMergeStatus: "not_approved" }),
    );
    expect(readiness.reviewDecision).toBe("REVIEW_REQUIRED");
    expect(pullRequestAutoMergeBlocker(readiness)).toBe("review-required");
  });

  it("waits on a running pipeline", () => {
    const readiness = gitlabMergeRequestToReadiness(
      makeMergeRequest({
        detailedMergeStatus: "ci_still_running",
        headPipeline: { status: "running", jobs: [{ name: "test", status: "pending", url: null }] },
      }),
    );
    expect(readiness.mergeStateStatus).toBe("BLOCKED");
    expect(pullRequestAutoMergeBlocker(readiness)).toBe("checks-pending");
  });

  it("never merges a failed pipeline whose readable jobs all passed", () => {
    // A child pipeline failed: its bridge was not listed, but the pipeline says failed.
    const readiness = gitlabMergeRequestToReadiness(
      makeMergeRequest({
        headPipeline: { status: "failed", jobs: [{ name: "test", status: "success", url: null }] },
      }),
    );
    expect(readiness.checks).toEqual([
      { name: "test", status: "success", url: null },
      { name: GITLAB_PIPELINE_CHECK_NAME, status: "failure", url: null },
    ]);
    expect(pullRequestAutoMergeBlocker(readiness)).toBe("checks-failing");
  });

  it("carries GitLab's native auto-merge flag", () => {
    expect(
      gitlabMergeRequestToReadiness(makeMergeRequest({ mergeWhenPipelineSucceeds: true }))
        .autoMergeEnabled,
    ).toBe(true);
  });
});

describe("gitlabMergeCapabilities", () => {
  it.each([
    ["merge", "default_off", { merge: true, squash: true, rebase: false }],
    ["merge", "never", { merge: true, squash: false, rebase: false }],
    ["rebase_merge", "always", { merge: false, squash: true, rebase: true }],
    ["merge", "always", { merge: false, squash: true, rebase: false }],
    ["ff", "default_on", { merge: false, squash: true, rebase: true }],
  ] as const)("merge_method %s, squash_option %s", (mergeMethod, squashOption, expected) => {
    expect(
      gitlabMergeCapabilities({
        defaultBranch: "main",
        mergeMethod,
        squashOption,
        isFork: false,
      }),
    ).toEqual({ ...expected, deleteBranchOnMerge: false });
  });
});

describe("gitlabMergeRequestChecks", () => {
  const checks = (status: string, jobs: ReadonlyArray<GitPullRequestCheck>) =>
    gitlabMergeRequestChecks(makeMergeRequest({ headPipeline: { status, jobs } }));
  const passed = { name: "test", status: "success", url: null } as const;
  const failed = { name: "test", status: "failure", url: null } as const;
  const running = { name: "test", status: "pending", url: null } as const;

  it("adds no Pipeline check when the pipeline agrees with its jobs", () => {
    expect(checks("success", [passed])).toEqual([passed]);
    expect(checks("failed", [failed])).toEqual([failed]);
    expect(checks("running", [running])).toEqual([running]);
    expect(checks("canceled", [passed])).toEqual([passed]);
  });

  it.each([
    ["failed", "failure"],
    ["running", "pending"],
    ["created", "pending"],
    ["pending", "pending"],
  ] as const)("adds a %s pipeline's status when its jobs look green", (status, expected) => {
    expect(checks(status, [passed])).toEqual([
      passed,
      { name: GITLAB_PIPELINE_CHECK_NAME, status: expected, url: null },
    ]);
    expect(checks(status, []).at(-1)).toEqual({
      name: GITLAB_PIPELINE_CHECK_NAME,
      status: expected,
      url: null,
    });
  });

  it("returns no checks without a head pipeline", () => {
    expect(gitlabMergeRequestChecks(makeMergeRequest({ headPipeline: null }))).toEqual([]);
  });
});
