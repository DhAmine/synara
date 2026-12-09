import type { GitRunStackedActionResult } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { pullRequestFromGitActionResult } from "./gitActionPullRequest.ts";

const result = (url: string): GitRunStackedActionResult => ({
  action: "create_pr",
  branch: { status: "skipped_not_requested" },
  commit: { status: "skipped_not_requested" },
  push: { status: "skipped_not_requested" },
  pr: {
    status: "created",
    url,
    number: 7,
    baseBranch: "main",
    headBranch: "feature",
    title: "Add feature",
  },
});

describe("pullRequestFromGitActionResult", () => {
  it("links a GitHub pull request exactly as before, with no host key", () => {
    const link = pullRequestFromGitActionResult(result("https://github.com/acme/app/pull/7"));
    expect(link).toStrictEqual({
      number: 7,
      title: "Add feature",
      url: "https://github.com/acme/app/pull/7",
      baseBranch: "main",
      headBranch: "feature",
      state: "open",
    });
    expect(link && "host" in link).toBe(false);
  });

  it("marks a GitLab merge request link, on gitlab.com and self-hosted hosts", () => {
    for (const url of [
      "https://gitlab.com/group/app/-/merge_requests/7",
      "https://code.example.com/group/sub/app/-/merge_requests/7",
    ]) {
      expect(pullRequestFromGitActionResult(result(url))).toStrictEqual({
        number: 7,
        title: "Add feature",
        url,
        baseBranch: "main",
        headBranch: "feature",
        state: "open",
        host: "gitlab",
      });
    }
  });
});
