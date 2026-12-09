// FILE: ChangeRequestHost.ts
// Purpose: The change-request layer. GitHub repositories forward every call to `GitHubCli` with
//          the arguments callers pass today and return its results and errors untouched. GitLab
//          repositories go through `GitLabCli` and are mapped into the same shapes; only
//          same-project merge requests are supported.
// Layer: Server change-request service implementation
// Exports: makeChangeRequestHost, ChangeRequestHostLive

import { randomUUID } from "node:crypto";

import type { PullRequestMergeMethod } from "@synara/contracts";
import { Effect, FileSystem, Layer, Path } from "effect";

import { GitHubCliError, GitLabCliError } from "../../git/Errors.ts";
import { GitCore } from "../../git/Services/GitCore.ts";
import { GitHubCli } from "../../git/Services/GitHubCli.ts";
import { GitLabCli, type GitLabProjectTarget } from "../../git/Services/GitLabCli.ts";
import { makeKeyedSingleFlightCache } from "../../pullRequests/KeyedSingleFlightCache.ts";
import {
  FORK_MERGE_REQUESTS_UNSUPPORTED_DETAIL,
  GITLAB_HEAD_MOVED_DETAIL,
  gitlabMergeCapabilities,
  gitlabMergeRequestChecks,
  gitlabMergeRequestToReadiness,
  gitlabMergeRequestToSummary,
} from "../gitlabMapping.ts";
import {
  makeChangeRequestRepositoryResolver,
  parseGitLabMergeRequestUrl,
} from "../resolveChangeRequestRepository.ts";
import {
  ChangeRequestHost,
  type ChangeRequestHostShape,
  type ChangeRequestReference,
  type ChangeRequestRepository,
} from "../Services/ChangeRequestHost.ts";

const FORK_CACHE_MAX_ENTRIES = 256;
/** Whether a project is a fork practically never changes; avoid one project read per poll. */
const FORK_CACHE_TTL_MS = 5 * 60_000;

type GitHubRepository = Extract<ChangeRequestRepository, { host: "github" }>;
type GitLabRepository = Extract<ChangeRequestRepository, { host: "gitlab" }>;

function gitlabTarget(repo: GitLabRepository): GitLabProjectTarget {
  return { host: repo.gitlabHost, projectPath: repo.projectPath, cwd: repo.cwd };
}

function gitlabError(
  repo: GitLabRepository,
  operation: string,
  detail: string,
  reason: GitLabCliError["reason"] = "other",
) {
  return new GitLabCliError({ operation, host: repo.gitlabHost, detail, reason });
}

/** A GitLab iid from a number, a digit string, or this project's merge request URL. */
function gitlabIid(
  repo: GitLabRepository,
  operation: string,
  reference: ChangeRequestReference,
): Effect.Effect<number, GitLabCliError> {
  if (typeof reference === "number") {
    return Number.isSafeInteger(reference) && reference > 0
      ? Effect.succeed(reference)
      : Effect.fail(gitlabError(repo, operation, "Invalid merge request number.", "not-found"));
  }
  const trimmed = reference.trim();
  if (/^!?\d+$/.test(trimmed)) return Effect.succeed(Number(trimmed.replace(/^!/, "")));
  const parsed = parseGitLabMergeRequestUrl(trimmed);
  if (
    parsed &&
    parsed.host === repo.gitlabHost &&
    parsed.projectPath.toLowerCase() === repo.projectPath.toLowerCase()
  ) {
    return Effect.succeed(parsed.iid);
  }
  return Effect.fail(
    gitlabError(repo, operation, "That is not a merge request of this project.", "not-found"),
  );
}

/**
 * The repository and number `gh` needs for repository-scoped commands. Callers pass both today;
 * a PR URL reference also supplies them.
 */
function githubNumbered(
  repo: GitHubRepository,
  operation: string,
  reference: ChangeRequestReference,
): Effect.Effect<{ readonly repository: string; readonly number: number }, GitHubCliError> {
  const number =
    typeof reference === "number"
      ? reference
      : Number(/^#?(\d+)$/.exec(reference.trim())?.[1] ?? /\/pull\/(\d+)/.exec(reference)?.[1]);
  const repository =
    repo.nameWithOwner ??
    (typeof reference === "string"
      ? (/^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+/i.exec(reference.trim())?.[1] ??
        null)
      : null);
  if (!repository || !Number.isSafeInteger(number) || number <= 0) {
    return Effect.fail(
      new GitHubCliError({
        operation,
        detail: "Could not determine the GitHub repository and pull request number.",
      }),
    );
  }
  return Effect.succeed({ repository, number });
}

export const makeChangeRequestHost = Effect.gen(function* () {
  const github = yield* GitHubCli;
  const gitlab = yield* GitLabCli;
  const git = yield* GitCore;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const tempDir = process.env.TMPDIR ?? process.env.TEMP ?? process.env.TMP ?? "/tmp";

  const { resolveRepository, findGitLabRemote } = yield* makeChangeRequestRepositoryResolver({
    git,
    isAuthenticatedHost: (host) => gitlab.isAuthenticatedHost({ host }),
  });

  const forkCache = yield* makeKeyedSingleFlightCache<boolean, GitLabCliError>({
    maxEntries: FORK_CACHE_MAX_ENTRIES,
    ttlMs: FORK_CACHE_TTL_MS,
  });
  const isFork = (repo: GitLabRepository) =>
    forkCache.get(
      `${repo.gitlabHost}\0${repo.projectPath.toLowerCase()}`,
      gitlab.getProjectMergeSettings(gitlabTarget(repo)).pipe(Effect.map((s) => s.isFork)),
    );

  const gitlabFind = (repo: GitLabRepository, branch: string, state: "opened" | "all") =>
    Effect.gen(function* () {
      // A fork's merge requests target another project; status shows none rather than a wrong one.
      if (yield* isFork(repo)) return [];
      const mergeRequests = yield* gitlab.listMergeRequestsForBranch({
        ...gitlabTarget(repo),
        sourceBranch: branch,
        state,
      });
      return mergeRequests
        .filter((mergeRequest) => !mergeRequest.isCrossProject)
        .map(gitlabMergeRequestToSummary);
    });

  const gitlabGet = (
    repo: GitLabRepository,
    operation: string,
    reference: ChangeRequestReference,
  ) =>
    gitlabIid(repo, operation, reference).pipe(
      Effect.flatMap((iid) => gitlab.getMergeRequest({ ...gitlabTarget(repo), iid })),
    );

  const unsupportedMethod = (
    repo: GitLabRepository,
    operation: string,
    method: PullRequestMergeMethod,
  ) => gitlabError(repo, operation, `This project does not allow the ${method} merge method.`);

  const writeBodyFile = (body: string) =>
    Effect.gen(function* () {
      const bodyFile = path.join(tempDir, `synara-pr-body-${process.pid}-${randomUUID()}.md`);
      yield* fileSystem.writeFileString(bodyFile, body);
      return bodyFile;
    });

  const service: ChangeRequestHostShape = {
    resolveRepository,
    findGitLabRemote,

    withRead: (repo, effect) => (repo.host === "github" ? github.withRead(effect) : effect),

    findOpenForBranch: (repo, branch, options) =>
      repo.host === "github"
        ? github.listOpenPullRequests({
            cwd: repo.cwd,
            headSelector: branch,
            ...(options?.limit !== undefined ? { limit: options.limit } : {}),
          })
        : gitlabFind(repo, branch, "opened"),

    findLatestForBranch: (repo, branch, options) =>
      repo.host === "github"
        ? github.listPullRequests({
            cwd: repo.cwd,
            headSelector: branch,
            ...(options?.limit !== undefined ? { limit: options.limit } : {}),
          })
        : gitlabFind(repo, branch, "all"),

    get: (repo, reference, options) =>
      repo.host === "github"
        ? github.getPullRequest({
            cwd: repo.cwd,
            reference: String(reference),
            ...(options?.background !== undefined ? { background: options.background } : {}),
          })
        : gitlabGet(repo, "get", reference).pipe(Effect.map(gitlabMergeRequestToSummary)),

    assertCanCreate: (repo) =>
      repo.host === "github"
        ? Effect.void
        : isFork(repo).pipe(
            Effect.flatMap((fork) =>
              fork
                ? Effect.fail(gitlabError(repo, "create", FORK_MERGE_REQUESTS_UNSUPPORTED_DETAIL))
                : Effect.void,
            ),
          ),

    create: (repo, input) => {
      if (repo.host === "github") {
        return Effect.acquireUseRelease(
          writeBodyFile(input.body),
          (bodyFile) =>
            github
              .createPullRequest({
                cwd: repo.cwd,
                baseBranch: input.base,
                headSelector: input.head,
                title: input.title,
                bodyFile,
                ...(input.draft !== undefined ? { draft: input.draft } : {}),
              })
              .pipe(Effect.as(null)),
          (bodyFile) => fileSystem.remove(bodyFile).pipe(Effect.catch(() => Effect.void)),
        );
      }
      return Effect.gen(function* () {
        if (yield* isFork(repo)) {
          return yield* gitlabError(repo, "create", FORK_MERGE_REQUESTS_UNSUPPORTED_DETAIL);
        }
        const created = yield* gitlab.createMergeRequest({
          ...gitlabTarget(repo),
          sourceBranch: input.head,
          targetBranch: input.base,
          title: input.title,
          description: input.body,
          draft: input.draft ?? false,
        });
        if (created.isCrossProject) {
          return yield* gitlabError(repo, "create", FORK_MERGE_REQUESTS_UNSUPPORTED_DETAIL);
        }
        return gitlabMergeRequestToSummary(created);
      });
    },

    getDefaultBranch: (repo) =>
      repo.host === "github"
        ? github.getDefaultBranch({ cwd: repo.cwd })
        : gitlab
            .getProjectMergeSettings(gitlabTarget(repo))
            .pipe(Effect.map((settings) => settings.defaultBranch.trim() || null)),

    getWithChecks: (repo, reference) =>
      repo.host === "github"
        ? github.getPullRequestWithChecks({ cwd: repo.cwd, reference: String(reference) })
        : gitlabGet(repo, "getWithChecks", reference).pipe(
            Effect.map((mergeRequest) => ({
              summary: gitlabMergeRequestToSummary(mergeRequest),
              checks: gitlabMergeRequestChecks(mergeRequest),
              headSha: mergeRequest.sha,
            })),
          ),

    getMergeCapabilities: (repo) => {
      if (repo.host === "gitlab") {
        return gitlab
          .getProjectMergeSettings(gitlabTarget(repo))
          .pipe(Effect.map(gitlabMergeCapabilities));
      }
      if (!repo.nameWithOwner) {
        return Effect.fail(
          new GitHubCliError({
            operation: "getRepositoryMergeCapabilities",
            detail: "Could not determine the GitHub repository.",
          }),
        );
      }
      return github.getRepositoryMergeCapabilities({
        cwd: repo.cwd,
        repository: repo.nameWithOwner,
      });
    },

    merge: (repo, reference, method) => {
      if (repo.host === "github") {
        return githubNumbered(repo, "runPullRequestAction", reference).pipe(
          Effect.flatMap(({ repository, number }) =>
            github.runPullRequestAction({
              cwd: repo.cwd,
              repository,
              number,
              action: "merge",
              ...(method ? { mergeMethod: method } : {}),
            }),
          ),
        );
      }
      return Effect.gen(function* () {
        const iid = yield* gitlabIid(repo, "merge", reference);
        const mergeMethod = method ?? "merge";
        const { outcome } = yield* gitlab.mergeMergeRequest({
          ...gitlabTarget(repo),
          iid,
          method: mergeMethod,
        });
        switch (outcome) {
          case "merged":
            return { mergeOutcome: "merged" as const };
          case "enabled":
            return { mergeOutcome: null };
          case "unsupported":
            return yield* unsupportedMethod(repo, "merge", mergeMethod);
          case "head-changed":
            return yield* gitlabError(repo, "merge", GITLAB_HEAD_MOVED_DETAIL);
          case "native-unavailable":
            // Only a pipeline-gated merge reports this; a direct merge never asks for one.
            return yield* gitlabError(repo, "merge", "GitLab did not merge the merge request.");
        }
      });
    },

    setAutoMerge: (repo, reference, input) => {
      if (repo.host === "github") {
        return githubNumbered(repo, "setPullRequestAutoMerge", reference).pipe(
          Effect.flatMap(({ repository, number }) =>
            github.setPullRequestAutoMerge({
              cwd: repo.cwd,
              repository,
              number,
              enabled: input.enabled,
              mergeMethod: input.method,
            }),
          ),
        );
      }
      return Effect.gen(function* () {
        const iid = yield* gitlabIid(repo, "setAutoMerge", reference);
        if (!input.enabled) {
          yield* gitlab.cancelAutoMerge({ ...gitlabTarget(repo), iid });
          return { outcome: "disabled" as const };
        }
        const { outcome } = yield* gitlab.mergeMergeRequest({
          ...gitlabTarget(repo),
          iid,
          method: input.method,
          whenPipelineSucceeds: true,
        });
        switch (outcome) {
          case "head-changed":
            return yield* gitlabError(repo, "setAutoMerge", GITLAB_HEAD_MOVED_DETAIL);
          case "unsupported":
            // The project does not allow this merge method at all, so Synara cannot merge it either.
            return yield* unsupportedMethod(repo, "setAutoMerge", input.method);
          case "native-unavailable":
            // GitLab cannot set auto-merge here; like GitHub, the caller merges it itself.
            return { outcome: "unsupported" as const };
          case "merged":
          case "enabled":
            return { outcome };
        }
      });
    },

    getMergeReadiness: (repo, reference) =>
      repo.host === "github"
        ? github.getPullRequestMergeReadiness({ cwd: repo.cwd, reference: String(reference) })
        : gitlabGet(repo, "getMergeReadiness", reference).pipe(
            Effect.map(gitlabMergeRequestToReadiness),
          ),

    mergeAtHead: (repo, reference, input) => {
      if (repo.host === "github") {
        return githubNumbered(repo, "mergePullRequestAtHead", reference).pipe(
          Effect.flatMap(({ repository, number }) =>
            github.mergePullRequestAtHead({
              cwd: repo.cwd,
              repository,
              number,
              mergeMethod: input.method,
              headSha: input.headSha,
            }),
          ),
        );
      }
      return Effect.gen(function* () {
        const iid = yield* gitlabIid(repo, "mergeAtHead", reference);
        const { outcome } = yield* gitlab.mergeMergeRequest({
          ...gitlabTarget(repo),
          iid,
          method: input.method,
          sha: input.headSha,
        });
        switch (outcome) {
          case "merged":
            return;
          case "head-changed":
            return yield* gitlabError(repo, "mergeAtHead", GITLAB_HEAD_MOVED_DETAIL);
          case "unsupported":
            return yield* unsupportedMethod(repo, "mergeAtHead", input.method);
          case "enabled":
          case "native-unavailable":
            // Only a pipeline-gated merge reports this; a pinned merge that did not land failed.
            return yield* gitlabError(
              repo,
              "mergeAtHead",
              "GitLab did not merge the merge request.",
            );
        }
      });
    },
  };

  return service;
});

export const ChangeRequestHostLive = Layer.effect(ChangeRequestHost, makeChangeRequestHost);
