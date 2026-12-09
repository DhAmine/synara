// FILE: changeRequestHost.ts
// Purpose: Tell a GitLab merge request from a GitHub pull request on the web, from its stored
//          `host` or, for links saved without one, its URL.
// Layer: Web utility (pure)
// Exports: changeRequestHostOf, changeRequestSigil

import type { ChangeRequestHostKind } from "@synara/contracts";
import { parseGitLabMergeRequestUrl } from "@synara/shared/gitlabRepository";

/**
 * Where a change request lives: its `host`, else a GitLab merge request URL (as the server
 * derives it for links), else GitHub. A GitHub URL never parses as a merge request.
 */
export function changeRequestHostOf(
  pr:
    | { readonly host?: ChangeRequestHostKind | undefined; readonly url?: string | undefined }
    | null
    | undefined,
): ChangeRequestHostKind {
  if (pr?.host) return pr.host;
  return parseGitLabMergeRequestUrl(pr?.url) ? "gitlab" : "github";
}

/** "#" for a GitHub pull request, "!" for a GitLab merge request. */
export function changeRequestSigil(pr: Parameters<typeof changeRequestHostOf>[0]): "#" | "!" {
  return changeRequestHostOf(pr) === "gitlab" ? "!" : "#";
}
