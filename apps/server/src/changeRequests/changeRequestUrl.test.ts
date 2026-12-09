import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  changeRequestLabel,
  invalidChangeRequestUrlMessage,
  normalizeGitLabMergeRequestUrl,
  resolveChangeRequestFromUrl,
} from "./changeRequestUrl.ts";
import type { ChangeRequestRepository } from "./Services/ChangeRequestHost.ts";

const cwd = "/work/app";
const selfHosted: ChangeRequestRepository = {
  host: "gitlab",
  gitlabHost: "code.example.com",
  projectPath: "group/app",
  cwd,
  remoteName: "origin",
};

describe("changeRequestLabel", () => {
  it("keeps GitHub labels and the fallback exactly as before", () => {
    expect(changeRequestLabel("https://github.com/acme/app/pull/12")).toBe("PR #12");
    expect(changeRequestLabel("not a url")).toBe("the pull request");
  });

  it("labels GitLab merge requests with their iid", () => {
    expect(changeRequestLabel("https://gitlab.com/group/sub/app/-/merge_requests/9")).toBe("MR !9");
  });
});

describe("invalidChangeRequestUrlMessage", () => {
  it("keeps the GitHub message byte-identical and words merge request links for GitLab", () => {
    expect(invalidChangeRequestUrlMessage("https://github.com/acme/app/pull/x")).toBe(
      "A valid GitHub pull request URL is required.",
    );
    expect(invalidChangeRequestUrlMessage("not a url")).toBe(
      "A valid GitHub pull request URL is required.",
    );
    expect(invalidChangeRequestUrlMessage("https://code.example.com/app/-/merge_requests/x")).toBe(
      "A valid GitLab merge request URL is required.",
    );
  });
});

describe("normalizeGitLabMergeRequestUrl", () => {
  it("canonicalises a merge request URL and rejects anything else", () => {
    expect(
      normalizeGitLabMergeRequestUrl("https://GitLab.com/group/app/-/merge_requests/7/diffs"),
    ).toBe("https://gitlab.com/group/app/-/merge_requests/7");
    expect(normalizeGitLabMergeRequestUrl("https://github.com/acme/app/pull/7")).toBeNull();
    expect(normalizeGitLabMergeRequestUrl("")).toBeNull();
  });
});

describe("resolveChangeRequestFromUrl", () => {
  const run = (url: string, found: ChangeRequestRepository | null = selfHosted) => {
    const findGitLabRemote = vi.fn(() =>
      Effect.succeed(found as Extract<ChangeRequestRepository, { host: "gitlab" }> | null),
    );
    const result = Effect.runSync(resolveChangeRequestFromUrl({ url, cwd, findGitLabRemote }));
    return { result, findGitLabRemote };
  };

  it("maps a GitHub URL without reading the checkout", () => {
    const { result, findGitLabRemote } = run("https://github.com/acme/app/pull/3");
    expect(result).toEqual({ host: "github", nameWithOwner: "acme/app", cwd, remoteName: null });
    expect(findGitLabRemote).not.toHaveBeenCalled();
  });

  it("maps a URL on a GitLab-named host without reading the checkout", () => {
    const { result, findGitLabRemote } = run("https://gitlab.com/group/app/-/merge_requests/3");
    expect(result).toEqual({
      host: "gitlab",
      gitlabHost: "gitlab.com",
      projectPath: "group/app",
      cwd,
      remoteName: null,
    });
    expect(findGitLabRemote).not.toHaveBeenCalled();
  });

  it("accepts another host only when a checkout remote points at that GitLab project", () => {
    const found = run("https://code.example.com:8443/group/app/-/merge_requests/3");
    expect(found.result).toBe(selfHosted);
    expect(found.findGitLabRemote).toHaveBeenCalledWith({
      cwd,
      gitlabHost: "code.example.com:8443",
      projectPath: "group/app",
    });
    expect(run("https://code.example.com/other/app/-/merge_requests/3", null).result).toBeNull();
  });

  it("returns null for a URL that is neither", () => {
    expect(run("https://example.com/x").result).toBeNull();
  });
});
