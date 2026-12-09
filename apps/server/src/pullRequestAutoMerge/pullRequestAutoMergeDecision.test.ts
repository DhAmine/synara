import { ThreadId, type PullRequestAutoMergeState } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  GITLAB_HEAD_MOVED_DETAIL,
  gitlabMergeRequestToReadiness,
} from "../changeRequests/gitlabMapping.ts";
import { makeTestMergeRequest } from "../changeRequests/testing/testChangeRequestHost.ts";
import type { GitHubPullRequestMergeReadiness } from "../git/Services/GitHubCli.ts";
import {
  decidePullRequestAutoMerge,
  isHeadMovedMergeError,
  pullRequestAutoMergePollDelayMs,
} from "./pullRequestAutoMergeDecision.ts";

const sha = "b".repeat(40);
const state = (overrides: Partial<PullRequestAutoMergeState> = {}): PullRequestAutoMergeState => ({
  threadId: ThreadId.makeUnsafe("chat"),
  pullRequestUrl: "https://github.com/o/r/pull/3",
  mergeMethod: "squash",
  mode: "synara",
  status: "waiting",
  lastError: null,
  updatedAt: "2026-12-08T10:00:00.000Z",
  ...overrides,
});
const ready = (
  overrides: Partial<GitHubPullRequestMergeReadiness> = {},
): GitHubPullRequestMergeReadiness => ({
  number: 3,
  url: "https://github.com/o/r/pull/3",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  mergeStateStatus: "CLEAN",
  reviewDecision: "APPROVED",
  headSha: sha,
  checks: [{ name: "CI", status: "success", url: null }],
  autoMergeEnabled: false,
  ...overrides,
});
const thread = { archivedAt: null };
const decide = (
  pullRequest: GitHubPullRequestMergeReadiness | null,
  overrides: Partial<PullRequestAutoMergeState> = {},
) => decidePullRequestAutoMerge({ state: state(overrides), thread, pullRequest });

describe("decidePullRequestAutoMerge", () => {
  it("merges a ready pull request at the head it checked", () => {
    expect(decide(ready())).toEqual({ type: "merge", headSha: sha });
    expect(decide(ready({ reviewDecision: null, checks: [] }))).toEqual({
      type: "merge",
      headSha: sha,
    });
  });

  it.each([
    ["draft", { isDraft: true }],
    ["conflicts", { mergeability: "conflicting" as const }],
    ["conflicts", { mergeStateStatus: "DIRTY" }],
    ["changes-requested", { reviewDecision: "CHANGES_REQUESTED" }],
    ["review-required", { reviewDecision: "REVIEW_REQUIRED" }],
    ["checks-failing", { checks: [{ name: "CI", status: "failure" as const, url: null }] }],
    ["checks-failing", { checks: [{ name: "CI", status: "cancelled" as const, url: null }] }],
    ["checks-pending", { checks: [{ name: "CI", status: "pending" as const, url: null }] }],
    ["unknown", { mergeability: "unknown" as const }],
    ["unknown", { headSha: null }],
    ["blocked", { mergeStateStatus: "BLOCKED" }],
    ["blocked", { mergeStateStatus: "BEHIND" }],
  ])("waits on %s", (blocker, overrides) => {
    expect(decide(ready(overrides))).toEqual({ type: "wait", blocker });
  });

  it("never merges a paused row or one GitHub merges natively", () => {
    expect(decide(ready(), { status: "paused" }).type).toBe("wait");
    expect(decide(ready({ autoMergeEnabled: true }), { mode: "github" })).toEqual({
      type: "wait",
      blocker: "github",
    });
  });

  it("stops when the pull request settles, GitHub drops its request, or the chat goes away", () => {
    expect(decide(ready({ state: "merged" }))).toEqual({ type: "stop", reason: "merged" });
    expect(decide(ready({ state: "closed" }))).toEqual({ type: "stop", reason: "closed" });
    expect(decide(ready({ autoMergeEnabled: false }), { mode: "github" })).toEqual({
      type: "stop",
      reason: "disabled-on-github",
    });
    expect(
      decidePullRequestAutoMerge({ state: state(), thread: null, pullRequest: ready() }),
    ).toEqual({ type: "stop", reason: "thread-unavailable" });
    expect(
      decidePullRequestAutoMerge({
        state: state(),
        thread: { archivedAt: "2026-12-08T11:00:00.000Z" },
        pullRequest: ready(),
      }),
    ).toEqual({ type: "stop", reason: "thread-unavailable" });
  });

  it("waits when GitHub could not be read", () => {
    expect(decide(null)).toEqual({ type: "wait", blocker: "unknown" });
  });

  it("backs off only for blockers a person has to clear", () => {
    expect(pullRequestAutoMergePollDelayMs({ type: "wait", blocker: "checks-pending" })).toBe(0);
    expect(pullRequestAutoMergePollDelayMs({ type: "wait", blocker: "checks-failing" })).toBe(0);
    expect(pullRequestAutoMergePollDelayMs({ type: "wait", blocker: "review-required" })).toBe(
      300_000,
    );
    expect(pullRequestAutoMergePollDelayMs({ type: "wait", blocker: "github" })).toBe(300_000);
    expect(pullRequestAutoMergePollDelayMs({ type: "merge", headSha: sha })).toBe(0);
  });

  it("waits on a GitLab merge request whose pipeline is pending or not created yet", () => {
    const gitlabState = { pullRequestUrl: "https://gitlab.com/group/app/-/merge_requests/7" };
    const running = gitlabMergeRequestToReadiness(
      makeTestMergeRequest({
        detailedMergeStatus: "ci_still_running",
        headPipeline: {
          status: "running",
          jobs: [{ name: "test", status: "pending", url: null }],
        },
      }),
    );
    expect(decide(running, gitlabState)).toEqual({ type: "wait", blocker: "checks-pending" });
    const noPipeline = gitlabMergeRequestToReadiness(makeTestMergeRequest({ headPipeline: null }));
    expect(decide(noPipeline, gitlabState).type).toBe("wait");
    const passed = gitlabMergeRequestToReadiness(makeTestMergeRequest({ sha: sha }));
    expect(decide(passed, gitlabState)).toEqual({ type: "merge", headSha: sha });
  });

  it("watches a GitLab-native row like a GitHub-native one", () => {
    expect(decide(ready({ autoMergeEnabled: true }), { mode: "gitlab" })).toEqual({
      type: "wait",
      blocker: "gitlab",
    });
    expect(decide(ready({ autoMergeEnabled: false }), { mode: "gitlab" })).toEqual({
      type: "stop",
      reason: "disabled-on-gitlab",
    });
    expect(pullRequestAutoMergePollDelayMs({ type: "wait", blocker: "gitlab" })).toBe(300_000);
  });

  it("keeps waiting when GitLab refuses a merge because the head moved", () => {
    expect(isHeadMovedMergeError(GITLAB_HEAD_MOVED_DETAIL)).toBe(true);
  });

  it("recognizes a merge refused because the head moved", () => {
    expect(
      isHeadMovedMergeError("GraphQL: Head branch was modified. Review and try the merge again."),
    ).toBe(true);
    expect(isHeadMovedMergeError("Pull request is not mergeable")).toBe(false);
  });
});
