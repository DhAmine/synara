import { describe, expect, it } from "vitest";

import { ThreadId, type PullRequestAutoMergeState } from "@synara/contracts";

import {
  describePullRequestAutoMerge,
  findPullRequestAutoMergeState,
  pullRequestStatusNotice,
  type PullRequestStatusSnapshot,
} from "./environmentPullRequest.logic";

const url = "https://github.com/o/r/pull/9";
const state = (overrides: Partial<PullRequestAutoMergeState> = {}): PullRequestAutoMergeState => ({
  threadId: ThreadId.makeUnsafe("chat"),
  pullRequestUrl: url,
  mergeMethod: "squash",
  mode: "github",
  status: "waiting",
  lastError: null,
  updatedAt: "2026-12-08T10:00:00.000Z",
  ...overrides,
});
const snapshot = (
  overrides: Partial<PullRequestStatusSnapshot> = {},
): PullRequestStatusSnapshot => ({
  url,
  state: "open",
  checksTone: "pending",
  mergeability: "mergeable",
  ...overrides,
});

describe("Auto-merge display", () => {
  it("finds a PR's state by normalized URL", () => {
    expect(findPullRequestAutoMergeState([state()], `${url}/files`)).toEqual(state());
    expect(findPullRequestAutoMergeState([state()], "https://github.com/o/r/pull/10")).toBeNull();
  });

  it("shows the chosen method while on and reads a paused row as off", () => {
    expect(describePullRequestAutoMerge(null)).toMatchObject({ method: null, trailing: null });
    expect(describePullRequestAutoMerge(state())).toMatchObject({
      method: "squash",
      trailing: "On",
    });
    expect(describePullRequestAutoMerge(state({ mode: "synara" })).title).toMatch(/Synara merges/);
    const paused = describePullRequestAutoMerge(
      state({ status: "paused", lastError: "Repository rule violations found" }),
    );
    expect(paused).toMatchObject({ method: null, trailing: "Paused" });
    expect(paused.title).toContain("Repository rule violations found");
  });
});

describe("pullRequestStatusNotice", () => {
  it("never notifies on the first observation or a different pull request", () => {
    expect(pullRequestStatusNotice(null, snapshot({ checksTone: "failure" }), "PR #9")).toBeNull();
    expect(
      pullRequestStatusNotice(
        snapshot({ url: "https://github.com/o/r/pull/1" }),
        snapshot({ checksTone: "failure" }),
        "PR #9",
      ),
    ).toBeNull();
  });

  it("notifies on failing checks, new conflicts, becoming ready, and merging", () => {
    expect(
      pullRequestStatusNotice(snapshot(), snapshot({ checksTone: "failure" }), "PR #9"),
    ).toEqual({ type: "error", title: "Checks failed on PR #9" });
    expect(
      pullRequestStatusNotice(snapshot(), snapshot({ mergeability: "conflicting" }), "PR #9"),
    ).toEqual({ type: "error", title: "PR #9 has merge conflicts" });
    expect(
      pullRequestStatusNotice(snapshot(), snapshot({ checksTone: "success" }), "PR #9"),
    ).toEqual({ type: "success", title: "PR #9 is ready to merge" });
    expect(pullRequestStatusNotice(snapshot(), snapshot({ state: "merged" }), "PR #9")).toEqual({
      type: "success",
      title: "PR #9 was merged",
    });
  });

  it("stays quiet while nothing changes", () => {
    const failing = snapshot({ checksTone: "failure" });
    expect(pullRequestStatusNotice(failing, failing, "PR #9")).toBeNull();
    const ready = snapshot({ checksTone: "success" });
    expect(pullRequestStatusNotice(ready, ready, "PR #9")).toBeNull();
    expect(pullRequestStatusNotice(snapshot(), snapshot({ state: "closed" }), "PR #9")).toBeNull();
  });
});
