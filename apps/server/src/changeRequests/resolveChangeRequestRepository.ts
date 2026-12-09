// FILE: resolveChangeRequestRepository.ts
// Purpose: Decide whether a branch's change requests live on GitHub or GitLab, from the remote the
//          branch pushes to. Only a remote that parses as GitLab (and not as github.com) becomes
//          GitLab; everything else stays on the GitHub path, where `gh` resolves the repository
//          from the working directory exactly as before. Remote URLs are untrusted input.
// Layer: Server change-request logic
// Exports: makeChangeRequestRepositoryResolver, changeRequestRepositoryFromUrl,
//          parseGitLabMergeRequestUrl

import {
  parseGitHubRepositoryNameWithOwnerFromPullRequestUrl,
  parseGitHubRepositoryNameWithOwnerFromRemoteUrl,
} from "@synara/shared/githubRepository";
import { isLikelyGitLabHost, parseGitLabRemoteUrl } from "@synara/shared/gitlabRepository";
import { Effect } from "effect";

import { resolveGitLabProject } from "../githubInbox/gitlabInboxIssues.ts";
import type { GitCoreShape } from "../git/Services/GitCore.ts";
import { makeKeyedSingleFlightCache } from "../pullRequests/KeyedSingleFlightCache.ts";
import type {
  ChangeRequestReference,
  ChangeRequestRepository,
} from "./Services/ChangeRequestHost.ts";

const HOST_CACHE_MAX_ENTRIES = 256;
/** Remote URLs rarely change; the cache mainly saves a `glab auth status` per status poll. */
const HOST_CACHE_TTL_MS = 5 * 60_000;
const CONFIG_MAX_OUTPUT_BYTES = 256 * 1024;

type RemoteHost =
  | { readonly host: "github"; readonly nameWithOwner: string | null }
  | { readonly host: "gitlab"; readonly gitlabHost: string; readonly projectPath: string };

interface PushRemote {
  readonly remoteName: string;
  readonly url: string;
}

function escapeRegex(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

function normalizeRemoteName(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 && trimmed !== "." ? trimmed : null;
}

/**
 * The remote `git push` would use for the branch: `branch.<name>.pushRemote`,
 * `remote.pushDefault`, `branch.<name>.remote`, then `origin`, then the only remote if there is
 * exactly one. Null when none of them is a configured remote with a URL.
 */
function readPushRemote(git: GitCoreShape, cwd: string, branch: string | null) {
  const branchKeys = branch ? `branch\\.${escapeRegex(branch)}\\.(pushremote|remote)|` : "";
  return git
    .execute({
      operation: "ChangeRequestHost.resolveRepository.config",
      cwd,
      // Git matches the canonical key, whose section and variable names are lowercase.
      args: [
        "config",
        "--null",
        "--get-regexp",
        `^(${branchKeys}remote\\.pushdefault|remote\\..*\\.url)$`,
      ],
      allowNonZeroExit: true,
      maxOutputBytes: CONFIG_MAX_OUTPUT_BYTES,
    })
    .pipe(
      Effect.map((result): PushRemote | null => {
        if (result.code !== 0) return null;
        const values = new Map<string, string>();
        const urls = new Map<string, string>();
        for (const record of result.stdout.split("\0")) {
          const separator = record.indexOf("\n");
          if (separator < 0) continue;
          const key = record.slice(0, separator).replace(/\r$/, "");
          const value = record.slice(separator + 1).trim();
          const remoteUrl = /^remote\.(.+)\.url$/i.exec(key);
          if (remoteUrl?.[1]) {
            if (!urls.has(remoteUrl[1]) && value.length > 0) urls.set(remoteUrl[1], value);
            continue;
          }
          const lowerKey = key.toLowerCase();
          if (!values.has(lowerKey)) values.set(lowerKey, value);
        }
        const branchKey = branch ? `branch.${branch}`.toLowerCase() : null;
        const candidates = [
          branchKey ? values.get(`${branchKey}.pushremote`) : undefined,
          values.get("remote.pushdefault"),
          branchKey ? values.get(`${branchKey}.remote`) : undefined,
          "origin",
          urls.size === 1 ? [...urls.keys()][0] : undefined,
        ];
        for (const candidate of candidates) {
          const remoteName = normalizeRemoteName(candidate);
          const url = remoteName ? urls.get(remoteName) : undefined;
          if (remoteName && url) return { remoteName, url };
        }
        return null;
      }),
      // An unreadable config is not a reason to hide a GitHub repository.
      Effect.catch(() => Effect.succeed(null)),
    );
}

/**
 * Build the resolver. The answer for each cwd + remote name is cached, GitHub and "unknown host"
 * answers included, so a self-hosted host check runs `glab` at most once per TTL.
 */
export const makeChangeRequestRepositoryResolver = (dependencies: {
  readonly git: GitCoreShape;
  readonly isAuthenticatedHost: (host: string) => Effect.Effect<boolean>;
}) =>
  Effect.gen(function* () {
    const hostCache = yield* makeKeyedSingleFlightCache<RemoteHost, never>({
      maxEntries: HOST_CACHE_MAX_ENTRIES,
      ttlMs: HOST_CACHE_TTL_MS,
    });

    const classify = (url: string) =>
      Effect.gen(function* () {
        const nameWithOwner = parseGitHubRepositoryNameWithOwnerFromRemoteUrl(url);
        if (nameWithOwner) return { host: "github", nameWithOwner } satisfies RemoteHost;
        const project = yield* resolveGitLabProject({
          remoteUrls: [url],
          isAuthenticatedHost: dependencies.isAuthenticatedHost,
        });
        return project
          ? ({ host: "gitlab", gitlabHost: project.host, projectPath: project.path } as const)
          : ({ host: "github", nameWithOwner: null } as const);
      });

    return (input: {
      readonly cwd: string;
      readonly branch: string | null;
    }): Effect.Effect<ChangeRequestRepository> =>
      Effect.gen(function* () {
        const pushRemote = yield* readPushRemote(dependencies.git, input.cwd, input.branch);
        if (!pushRemote) {
          return { host: "github", nameWithOwner: null, cwd: input.cwd, remoteName: null };
        }
        const resolved = yield* hostCache.get(
          `${input.cwd}\0${pushRemote.remoteName}`,
          classify(pushRemote.url),
        );
        return { ...resolved, cwd: input.cwd, remoteName: pushRemote.remoteName };
      });
  });

/** A GitLab merge request web URL: `https://<host>/<group/…/project>/-/merge_requests/<iid>`. */
export function parseGitLabMergeRequestUrl(
  url: string | null | undefined,
): { readonly host: string; readonly projectPath: string; readonly iid: number } | null {
  const match = /^(https?:\/\/[^/\s?#]+\/.+?)\/-\/merge_requests\/(\d+)(?:[/?#].*)?$/i.exec(
    url?.trim() ?? "",
  );
  if (!match?.[1] || !match[2]) return null;
  const project = parseGitLabRemoteUrl(match[1]);
  const iid = Number(match[2]);
  if (!project || !Number.isSafeInteger(iid) || iid <= 0) return null;
  return { host: project.host, projectPath: project.path, iid };
}

/**
 * For callers that only have a stored change request URL (Auto-merge rows). A GitLab merge
 * request URL on a GitLab host becomes the GitLab repository and its iid; anything else stays a
 * GitHub reference passed to `gh` as is, which is today's path.
 */
export function changeRequestRepositoryFromUrl(
  url: string,
  cwd: string,
): { readonly repository: ChangeRequestRepository; readonly reference: ChangeRequestReference } {
  const gitlab = parseGitLabMergeRequestUrl(url);
  if (gitlab && isLikelyGitLabHost(gitlab.host)) {
    return {
      repository: {
        host: "gitlab",
        gitlabHost: gitlab.host,
        projectPath: gitlab.projectPath,
        cwd,
        remoteName: null,
      },
      reference: gitlab.iid,
    };
  }
  return {
    repository: {
      host: "github",
      nameWithOwner: parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(url),
      cwd,
      remoteName: null,
    },
    reference: url,
  };
}
