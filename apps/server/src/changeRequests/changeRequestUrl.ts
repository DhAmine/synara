// FILE: changeRequestUrl.ts
// Purpose: Stored change request URLs (Auto-fix and Auto-merge rows, thread links) for both hosts.
//          A GitHub pull request URL keeps today's exact path; a GitLab merge request URL
//          (`…/-/merge_requests/<iid>`) maps to its GitLab project. URLs are untrusted input.
// Layer: Server change-request logic
// Exports: normalizeGitLabMergeRequestUrl, invalidChangeRequestUrlMessage, changeRequestLabel,
//          resolveChangeRequestFromUrl

import {
  normalizeGitHubPullRequestUrl,
  parseGitHubRepositoryNameWithOwnerFromPullRequestUrl,
} from "@synara/shared/githubRepository";
import { isLikelyGitLabHost } from "@synara/shared/gitlabRepository";
import { Effect } from "effect";

import { parseGitLabMergeRequestUrl } from "./resolveChangeRequestRepository.ts";
import type {
  ChangeRequestHostShape,
  ChangeRequestRepository,
} from "./Services/ChangeRequestHost.ts";

/** Canonical identity of a GitLab merge request URL, or null when it is not one. */
export function normalizeGitLabMergeRequestUrl(input: string | null | undefined): string | null {
  const parsed = parseGitLabMergeRequestUrl(input);
  return parsed
    ? `https://${parsed.host}/${parsed.projectPath}/-/merge_requests/${parsed.iid}`
    : null;
}

/**
 * The error for a URL that is neither a GitHub pull request nor a GitLab merge request. Anything
 * shaped like a merge request link gets GitLab wording; everything else keeps today's GitHub text.
 */
export function invalidChangeRequestUrlMessage(input: string): string {
  return /\/-\/merge_requests(?:\/|$)/i.test(input)
    ? "A valid GitLab merge request URL is required."
    : "A valid GitHub pull request URL is required.";
}

/** "PR #12" for GitHub, "MR !12" for GitLab, else "the pull request" (today's fallback). */
export function changeRequestLabel(url: string): string {
  const number = /\/pull\/(\d+)/.exec(url)?.[1];
  if (number) return `PR #${number}`;
  const iid = parseGitLabMergeRequestUrl(url)?.iid;
  return iid ? `MR !${iid}` : "the pull request";
}

/**
 * The repository behind a stored change request URL. GitHub URLs resolve purely, exactly as the
 * callers did before (`nameWithOwner` from the URL, `gh` run in `cwd`). A GitLab URL on a host
 * named after GitLab maps directly; any other host is accepted only when one of the checkout's
 * configured remotes resolves to that same GitLab project, so a URL alone never sends `glab` to
 * a new host.
 */
export function resolveChangeRequestFromUrl(input: {
  readonly url: string;
  readonly cwd: string;
  readonly findGitLabRemote: ChangeRequestHostShape["findGitLabRemote"];
}): Effect.Effect<ChangeRequestRepository | null> {
  if (normalizeGitHubPullRequestUrl(input.url)) {
    return Effect.succeed({
      host: "github",
      nameWithOwner: parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(input.url),
      cwd: input.cwd,
      remoteName: null,
    });
  }
  const gitlab = parseGitLabMergeRequestUrl(input.url);
  if (!gitlab) return Effect.succeed(null);
  if (isLikelyGitLabHost(gitlab.host)) {
    return Effect.succeed({
      host: "gitlab",
      gitlabHost: gitlab.host,
      projectPath: gitlab.projectPath,
      cwd: input.cwd,
      remoteName: null,
    });
  }
  return input.findGitLabRemote({
    cwd: input.cwd,
    gitlabHost: gitlab.host,
    projectPath: gitlab.projectPath,
  });
}
