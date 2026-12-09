import { ProjectId, ThreadId, type OrchestrationProject } from "@synara/contracts";
import { Deferred, Effect, Fiber } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GitHubCliError } from "../git/Errors";
import type { GitHubCliShape, GitHubPullRequestDetailData } from "../git/Services/GitHubCli";
import { createGitHubCliWithFakeGh } from "../git/testing/fakeGitHubCli";
import type { ProjectPullRequestPinsShape } from "../persistence/Services/ProjectPullRequestPins";
import { makePullRequestOperations } from "./pullRequestOperations";
import type { ChangeRequestHostShape } from "../changeRequests/Services/ChangeRequestHost";
import {
  makeFakeGitLabCli,
  makeTestChangeRequestHostSync,
} from "../changeRequests/testing/testChangeRequestHost";
import type { GitCoreShape } from "../git/Services/GitCore";
import type { GitLabCliShape } from "../git/Services/GitLabCli";

const hostClosers: Array<() => void> = [];
afterEach(() => {
  while (hostClosers.length) hostClosers.pop()!();
});

/** The real change-request layer over the same fake `gh` (and, for GitLab tests, `glab`). */
interface GitLabSetup {
  readonly gitlab: GitLabCliShape;
  readonly originUrl: string;
  /** Extra `key\nvalue\0` config records after the origin URL. */
  readonly extraConfig?: string;
  /** Each `git config` read's cwd. */
  readonly gitCwds?: string[];
  readonly findThreadCwd?: (threadId: ThreadId) => string | null;
}

function changeRequestsFor(github: GitHubCliShape, gitlab?: GitLabSetup): ChangeRequestHostShape {
  const git = gitlab
    ? ({
        // The resolver reads the checkout's remotes with one `git config --get-regexp`.
        execute: ({ cwd }: { cwd: string }) => {
          gitlab.gitCwds?.push(cwd);
          return Effect.succeed({
            code: 0,
            stdout: `remote.origin.url\n${gitlab.originUrl}\0${gitlab.extraConfig ?? ""}`,
            stderr: "",
          });
        },
      } as unknown as GitCoreShape)
    : undefined;
  const { host, close } = makeTestChangeRequestHostSync({
    github,
    ...(gitlab ? { gitlab: gitlab.gitlab } : {}),
    ...(git ? { git } : {}),
  });
  hostClosers.push(close);
  return host;
}

const now = "2026-07-15T00:00:00.000Z";

const project: OrchestrationProject = {
  id: ProjectId.makeUnsafe("project-detail"),
  kind: "project",
  title: "Detail",
  workspaceRoot: "/tmp/detail",
  defaultModelSelection: null,
  scripts: [],
  isPinned: false,
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
};

const detail: GitHubPullRequestDetailData = {
  number: 42,
  title: "Parallel detail",
  body: "",
  url: "https://github.com/acme/widgets/pull/42",
  author: null,
  state: "open",
  isDraft: false,
  mergeable: null,
  mergeability: "unknown",
  mergeStateStatus: null,
  reviewDecision: null,
  additions: 0,
  deletions: 0,
  changedFiles: 0,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: now,
  updatedAt: now,
  mergedAt: null,
  closedAt: null,
  maintainerCanModify: true,
  reviewers: [],
  labels: [],
  checks: [],
  comments: [],
  commits: [],
};

function makeTestOperations(github: GitHubCliShape, gitlab?: GitLabSetup) {
  const pins: ProjectPullRequestPinsShape = {
    listByProjectIds: () => Effect.succeed([]),
    setPinned: () => Effect.void,
  };
  return makePullRequestOperations({
    github,
    changeRequests: changeRequestsFor(github, gitlab),
    pins,
    findProject: () => Effect.succeed(project),
    validateRepository: (repository) => Effect.succeed(repository),
    // Like the real check, only the project's GitHub `owner/repo` passes.
    validateProjectRepository: (_project, repository) =>
      /^[^/.]+\/[^/]+$/.test(repository)
        ? Effect.succeed(repository)
        : Effect.fail(new Error("Not this project's GitHub repository.")),
    loadMergeCapabilities: () =>
      Effect.succeed({
        merge: true,
        squash: true,
        rebase: true,
        deleteBranchOnMerge: false,
      }),
    withGitHubRead: (effect) => effect,
    cacheDetail: (_input, load) => load,
    finalizeMutationCaches: () => Effect.void,
    ...(gitlab?.findThreadCwd
      ? { findThreadCwd: (threadId: ThreadId) => Effect.succeed(gitlab.findThreadCwd!(threadId)) }
      : {}),
  });
}

describe("makePullRequestOperations", () => {
  it("starts detail, merge-capability, and review-comment reads together", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const detailStarted = yield* Deferred.make<void>();
          const capabilitiesStarted = yield* Deferred.make<void>();
          const commentsStarted = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const waitForRelease = <A>(started: Deferred.Deferred<void>, value: A) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return value;
            });
          const base = createGitHubCliWithFakeGh().service;
          const pins: ProjectPullRequestPinsShape = {
            listByProjectIds: () => Effect.succeed([]),
            setPinned: () => Effect.void,
          };
          const github: GitHubCliShape = {
            ...base,
            getPullRequestDetail: () => waitForRelease(detailStarted, detail),
            getPullRequestReviewComments: () =>
              waitForRelease(commentsStarted, { comments: [], truncated: false }),
          };
          const operations = makePullRequestOperations({
            github,
            changeRequests: changeRequestsFor(github),
            pins,
            findProject: () => Effect.succeed(project),
            validateRepository: (repository) => Effect.succeed(repository),
            validateProjectRepository: (_project, repository) => Effect.succeed(repository),
            loadMergeCapabilities: () =>
              waitForRelease(capabilitiesStarted, {
                merge: true,
                squash: true,
                rebase: true,
                deleteBranchOnMerge: false,
              }),
            withGitHubRead: (effect) => effect,
            cacheDetail: (_input, load) => load,
            finalizeMutationCaches: () => Effect.void,
          });

          const fiber = yield* operations
            .detail({ projectId: project.id, repository: "acme/widgets", number: 42 })
            .pipe(Effect.forkChild);
          yield* Effect.all([Deferred.await(detailStarted), Deferred.await(capabilitiesStarted)], {
            concurrency: 2,
          });
          yield* Effect.yieldNow;

          expect(yield* Deferred.isDone(commentsStarted)).toBe(true);
          yield* Deferred.succeed(release, undefined);
          expect((yield* Fiber.join(fiber)).number).toBe(42);
        }),
      ),
    );
  });

  it("keeps pull request detail available when stack metadata cannot be loaded", async () => {
    const base = createGitHubCliWithFakeGh().service;
    const operations = makeTestOperations({
      ...base,
      getPullRequestDetail: () => Effect.succeed(detail),
      getPullRequestStack: () =>
        Effect.fail(
          new GitHubCliError({
            operation: "getPullRequestStack",
            detail: "Stack GraphQL is unavailable.",
          }),
        ),
    });

    const result = await Effect.runPromise(
      operations.detail({ projectId: project.id, repository: "acme/widgets", number: 42 }),
    );

    expect(result.stack).toBeNull();
    expect(result.stackMetadataIncomplete).toBe(true);
    expect(result.number).toBe(42);
  });

  it("does not merge when stack metadata cannot be verified", async () => {
    const base = createGitHubCliWithFakeGh().service;
    const runPullRequestAction = vi.fn(base.runPullRequestAction);
    const operations = makeTestOperations({
      ...base,
      getPullRequestStack: () =>
        Effect.fail(
          new GitHubCliError({
            operation: "getPullRequestStack",
            detail: "Stack GraphQL is unavailable.",
          }),
        ),
      runPullRequestAction,
    });

    const exit = await Effect.runPromiseExit(
      operations.action({
        projectId: project.id,
        repository: "acme/widgets",
        number: 42,
        action: "merge",
        mergeMethod: "squash",
      }),
    );

    expect(exit._tag).toBe("Failure");
    expect(runPullRequestAction).not.toHaveBeenCalled();
  });

  it("merges through the change-request layer with today's gh arguments", async () => {
    const base = createGitHubCliWithFakeGh().service;
    const getRepositoryMergeCapabilities = vi.fn(base.getRepositoryMergeCapabilities);
    const runPullRequestAction = vi.fn(base.runPullRequestAction);
    const operations = makeTestOperations({
      ...base,
      getRepositoryMergeCapabilities,
      runPullRequestAction,
    });

    await Effect.runPromise(
      operations.action({
        projectId: project.id,
        repository: "acme/widgets",
        number: 42,
        action: "merge",
        mergeMethod: "squash",
      }),
    );

    expect(getRepositoryMergeCapabilities).toHaveBeenCalledWith({
      cwd: project.workspaceRoot,
      repository: "acme/widgets",
    });
    expect(runPullRequestAction).toHaveBeenCalledWith({
      cwd: project.workspaceRoot,
      repository: "acme/widgets",
      number: 42,
      action: "merge",
      mergeMethod: "squash",
    });
  });
});

describe("makePullRequestOperations on GitLab", () => {
  const repository = "gitlab.com/group/app";
  const originUrl = "https://gitlab.com/group/app.git";

  it("merges a merge request of the project's own GitLab project", async () => {
    const gitlab = makeFakeGitLabCli({ settings: { squashOption: "default_on" } });
    const base = createGitHubCliWithFakeGh().service;
    const runPullRequestAction = vi.fn(base.runPullRequestAction);
    const operations = makeTestOperations(
      { ...base, runPullRequestAction },
      { gitlab: gitlab.service, originUrl },
    );

    const result = await Effect.runPromise(
      operations.action({
        projectId: project.id,
        repository,
        number: 7,
        action: "merge",
        mergeMethod: "squash",
      }),
    );

    expect(result).toEqual({
      projectId: project.id,
      repository,
      number: 7,
      workspaceRoot: project.workspaceRoot,
      mergeOutcome: "merged",
    });
    expect(gitlab.calls.find(([name]) => name === "mergeMergeRequest")?.[1]).toMatchObject({
      host: "gitlab.com",
      projectPath: "group/app",
      iid: 7,
      method: "squash",
    });
    expect(runPullRequestAction).not.toHaveBeenCalled();
  });

  it("serves the GitLab project's merge capabilities", async () => {
    const gitlab = makeFakeGitLabCli({ settings: { mergeMethod: "ff", squashOption: "never" } });
    const operations = makeTestOperations(createGitHubCliWithFakeGh().service, {
      gitlab: gitlab.service,
      originUrl,
    });

    const capabilities = await Effect.runPromise(
      operations.mergeCapabilities({ projectId: project.id, repository }),
    );

    expect(capabilities).toEqual({
      merge: false,
      squash: false,
      rebase: true,
      deleteBranchOnMerge: false,
    });
  });

  it("refuses a merge method the GitLab project does not allow", async () => {
    const gitlab = makeFakeGitLabCli({ settings: { squashOption: "never" } });
    const operations = makeTestOperations(createGitHubCliWithFakeGh().service, {
      gitlab: gitlab.service,
      originUrl,
    });

    const exit = await Effect.runPromiseExit(
      operations.action({
        projectId: project.id,
        repository,
        number: 7,
        action: "merge",
        mergeMethod: "squash",
      }),
    );

    expect(exit._tag).toBe("Failure");
    expect(gitlab.calls.some(([name]) => name === "mergeMergeRequest")).toBe(false);
  });

  it("refuses a GitLab project the workspace does not push to", async () => {
    const gitlab = makeFakeGitLabCli();
    const operations = makeTestOperations(createGitHubCliWithFakeGh().service, {
      gitlab: gitlab.service,
      originUrl: "https://gitlab.com/other/app.git",
    });

    const merge = operations.action({
      projectId: project.id,
      repository,
      number: 7,
      action: "merge",
    });
    const capabilities = operations.mergeCapabilities({ projectId: project.id, repository });
    expect((await Effect.runPromiseExit(merge))._tag).toBe("Failure");
    expect((await Effect.runPromiseExit(capabilities))._tag).toBe("Failure");
    expect(gitlab.calls.filter(([name]) => name !== "isAuthenticatedHost")).toEqual([]);
  });

  it("accepts a GitLab push remote when origin is GitHub, reading the thread's checkout", async () => {
    const gitlab = makeFakeGitLabCli({ authenticated: true });
    const gitCwds: string[] = [];
    const threadId = ThreadId.makeUnsafe("thread-gitlab");
    const operations = makeTestOperations(createGitHubCliWithFakeGh().service, {
      gitlab: gitlab.service,
      originUrl: "git@github.com:acme/app.git",
      extraConfig: "remote.gitlab.url\ngit@code.example.com:group/app.git\0",
      gitCwds,
      findThreadCwd: (id) => (id === threadId ? "/tmp/detail-worktree" : null),
    });
    const selfHosted = "code.example.com/group/app";

    const result = await Effect.runPromise(
      operations.action({
        projectId: project.id,
        repository: selfHosted,
        number: 7,
        action: "merge",
        threadId,
      }),
    );
    expect(result.mergeOutcome).toBe("merged");
    expect(result.workspaceRoot).toBe(project.workspaceRoot);
    expect(gitCwds).toEqual(["/tmp/detail-worktree"]);
    expect(gitlab.calls.find(([name]) => name === "mergeMergeRequest")?.[1]).toMatchObject({
      host: "code.example.com",
      projectPath: "group/app",
      iid: 7,
    });

    // Without a thread the project's checkout is read; a URL for another project still fails.
    await Effect.runPromise(
      operations.mergeCapabilities({ projectId: project.id, repository: selfHosted }),
    );
    expect(gitCwds.at(-1)).toBe(project.workspaceRoot);
    const other = await Effect.runPromiseExit(
      operations.mergeCapabilities({
        projectId: project.id,
        repository: "code.example.com/group/other",
      }),
    );
    expect(other._tag).toBe("Failure");
  });

  it("keeps every other action GitHub-only", async () => {
    const gitlab = makeFakeGitLabCli();
    const operations = makeTestOperations(createGitHubCliWithFakeGh().service, {
      gitlab: gitlab.service,
      originUrl,
    });

    const exit = await Effect.runPromiseExit(
      operations.action({ projectId: project.id, repository, number: 7, action: "close" }),
    );

    expect(exit._tag).toBe("Failure");
    expect(gitlab.calls).toEqual([]);
  });
});
