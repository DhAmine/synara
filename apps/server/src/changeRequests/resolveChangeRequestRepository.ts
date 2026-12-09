// FILE: resolveChangeRequestRepository.ts
// Purpose: Decide whether a branch's change requests live on GitHub or GitLab, from the remote the
//          branch pushes to. Only a remote that parses as GitLab (and not as github.com) becomes
//          GitLab; everything else stays on the GitHub path, where `gh` resolves the repository
//          from the working directory exactly as before. Remote URLs are untrusted input.
// Layer: Server change-request logic
// Exports: makeChangeRequestRepositoryResolver, changeRequestRepositoryFromUrl,
//          parseGitLabMergeRequestUrl, readBranchRemoteConfig, pushRemoteCandidates,
//          normalizeRemoteName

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

type GitLabRepository = Extract<ChangeRequestRepository, { host: "gitlab" }>;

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

/** A configured remote name, or null for an empty value or `.` (the local repository). */
export function normalizeRemoteName(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 && trimmed !== "." ? trimmed : null;
}

/** The branch's remote settings, each the last value git has for it (git's own rule). */
export interface BranchRemoteConfig {
  readonly remote: string | null;
  readonly pushRemote: string | null;
  readonly pushDefault: string | null;
  /** `remote.<name>.url` per remote; only filled when the read asked for URLs. */
  readonly urls: ReadonlyMap<string, string>;
}

const EMPTY_BRANCH_REMOTE_CONFIG: BranchRemoteConfig = {
  remote: null,
  pushRemote: null,
  pushDefault: null,
  urls: new Map(),
};

/**
 * One `git config --null --get-regexp` run for the branch's `remote`/`pushRemote`, the
 * repository's `remote.pushDefault` and, with `includeUrls`, every `remote.<name>.url`. Repeated
 * keys (a global value with a local override, say) are last-wins, as `git config --get` and
 * `git push` read them. An unreadable config reads as empty.
 */
export function readBranchRemoteConfig(
  git: GitCoreShape,
  input: {
    readonly operation: string;
    readonly cwd: string;
    readonly branch: string | null;
    readonly includeUrls: boolean;
  },
): Effect.Effect<BranchRemoteConfig> {
  const branchKeys = input.branch
    ? `branch\\.${escapeRegex(input.branch)}\\.(pushremote|remote)|`
    : "";
  const urlKeys = input.includeUrls ? "|remote\\..*\\.url" : "";
  return git
    .execute({
      operation: input.operation,
      cwd: input.cwd,
      // Git matches the canonical key, whose section and variable names are lowercase.
      args: ["config", "--null", "--get-regexp", `^(${branchKeys}remote\\.pushdefault${urlKeys})$`],
      allowNonZeroExit: true,
      maxOutputBytes: CONFIG_MAX_OUTPUT_BYTES,
    })
    .pipe(
      Effect.map((result): BranchRemoteConfig => {
        if (result.code !== 0) return EMPTY_BRANCH_REMOTE_CONFIG;
        const values = new Map<string, string>();
        const urls = new Map<string, string>();
        for (const record of result.stdout.split("\0")) {
          const separator = record.indexOf("\n");
          if (separator < 0) continue;
          const key = record.slice(0, separator).replace(/\r$/, "");
          const value = record.slice(separator + 1).trim();
          const remoteUrl = /^remote\.(.+)\.url$/i.exec(key);
          if (remoteUrl?.[1]) {
            // Last-wins; an empty value clears the URL.
            if (value.length > 0) urls.set(remoteUrl[1], value);
            else urls.delete(remoteUrl[1]);
            continue;
          }
          values.set(key.toLowerCase(), value);
        }
        const branchKey = input.branch ? `branch.${input.branch}`.toLowerCase() : null;
        const value = (key: string | null) => {
          const found = key ? values.get(key) : undefined;
          return found !== undefined && found.length > 0 ? found : null;
        };
        return {
          remote: value(branchKey && `${branchKey}.remote`),
          pushRemote: value(branchKey && `${branchKey}.pushremote`),
          pushDefault: value("remote.pushdefault"),
          urls,
        };
      }),
      // An unreadable config is not a reason to hide a GitHub repository.
      Effect.catch(() => Effect.succeed(EMPTY_BRANCH_REMOTE_CONFIG)),
    );
}

/**
 * The remotes `git push` would consider, in order: `branch.<name>.pushRemote`,
 * `remote.pushDefault`, `branch.<name>.remote`, then `origin`. Never empty.
 */
export function pushRemoteCandidates(config: BranchRemoteConfig): ReadonlyArray<string> {
  const candidates: string[] = [];
  for (const value of [config.pushRemote, config.pushDefault, config.remote, "origin"]) {
    const name = normalizeRemoteName(value);
    if (name && !candidates.includes(name)) candidates.push(name);
  }
  return candidates;
}

/**
 * The remote `git push` would use for the branch: the first push candidate that is a configured
 * remote with a URL, else the only remote if there is exactly one. Null when there is none.
 */
function readPushRemote(git: GitCoreShape, cwd: string, branch: string | null) {
  return readBranchRemoteConfig(git, {
    operation: "ChangeRequestHost.resolveRepository.config",
    cwd,
    branch,
    includeUrls: true,
  }).pipe(
    Effect.map((config): PushRemote | null => {
      const candidates = [
        ...pushRemoteCandidates(config),
        ...(config.urls.size === 1 ? [...config.urls.keys()] : []),
      ];
      for (const remoteName of candidates) {
        const url = config.urls.get(remoteName);
        if (url) return { remoteName, url };
      }
      return null;
    }),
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

    const resolveRepository = (input: {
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

    /**
     * The checkout's remote that points at this GitLab project, from every configured remote
     * (push candidates first, then the rest by name), or null. A checkout whose origin is GitHub
     * and whose push remote is GitLab still matches. Only remotes whose URL names this host and
     * path are classified, so other hosts never cost a `glab auth status` check.
     */
    const findGitLabRemote = (input: {
      readonly cwd: string;
      readonly gitlabHost: string;
      readonly projectPath: string;
    }): Effect.Effect<GitLabRepository | null> =>
      Effect.gen(function* () {
        const config = yield* readBranchRemoteConfig(dependencies.git, {
          operation: "ChangeRequestHost.findGitLabRemote.config",
          cwd: input.cwd,
          branch: null,
          includeUrls: true,
        });
        const candidates = pushRemoteCandidates(config).filter((name) => config.urls.has(name));
        const others = [...config.urls.keys()].filter((name) => !candidates.includes(name)).sort();
        const host = input.gitlabHost.toLowerCase();
        const projectPath = input.projectPath.toLowerCase();
        for (const remoteName of [...candidates, ...others]) {
          const url = config.urls.get(remoteName);
          const parsed = parseGitLabRemoteUrl(url);
          if (!url || parsed?.host !== host || parsed.path.toLowerCase() !== projectPath) continue;
          const resolved = yield* hostCache.get(`${input.cwd}\0${remoteName}`, classify(url));
          if (
            resolved.host === "gitlab" &&
            resolved.gitlabHost.toLowerCase() === host &&
            resolved.projectPath.toLowerCase() === projectPath
          ) {
            return { ...resolved, cwd: input.cwd, remoteName };
          }
        }
        return null;
      });

    return { resolveRepository, findGitLabRemote };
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
