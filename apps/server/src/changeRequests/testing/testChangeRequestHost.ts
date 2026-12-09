// FILE: testChangeRequestHost.ts
// Purpose: Test helpers that build the real change-request layer over fake `gh` / `glab`
//          services, so feature tests exercise the production GitHub forwarding (parity) and
//          GitLab mapping instead of a hand-written stand-in.
// Layer: Server test utility (imported by *.test.ts only; never by production code)

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Exit, Layer, Scope } from "effect";

import type { GitLabCliError } from "../../git/Errors.ts";
import { GitCore, type GitCoreShape } from "../../git/Services/GitCore.ts";
import { GitHubCli, type GitHubCliShape } from "../../git/Services/GitHubCli.ts";
import {
  GitLabCli,
  type GitLabCliShape,
  type GitLabMergeRequest,
  type GitLabMergeOutcome,
  type GitLabProjectMergeSettings,
} from "../../git/Services/GitLabCli.ts";
import { makeChangeRequestHost } from "../Layers/ChangeRequestHost.ts";
import type { ChangeRequestHostShape } from "../Services/ChangeRequestHost.ts";

export function makeTestMergeRequest(
  overrides: Partial<GitLabMergeRequest> = {},
): GitLabMergeRequest {
  return {
    iid: 7,
    url: "https://gitlab.com/group/app/-/merge_requests/7",
    title: "Add feature",
    state: "opened",
    draft: false,
    sourceBranch: "feature",
    targetBranch: "main",
    isCrossProject: false,
    sha: "a".repeat(40),
    detailedMergeStatus: "mergeable",
    hasConflicts: false,
    mergeWhenPipelineSucceeds: false,
    headPipeline: { status: "success", jobs: [{ name: "test", status: "success", url: null }] },
    ...overrides,
  };
}

/**
 * A scripted `glab`. Every merge request method records its call; `failWith` makes each of them
 * fail (as a missing or signed-out `glab` does). `isAuthenticatedHost` answers `authenticated`.
 */
export function makeFakeGitLabCli(
  input: {
    readonly mergeRequests?: ReadonlyArray<GitLabMergeRequest>;
    readonly mergeRequest?: GitLabMergeRequest;
    readonly createdMergeRequest?: GitLabMergeRequest;
    readonly settings?: Partial<GitLabProjectMergeSettings>;
    readonly mergeOutcome?: GitLabMergeOutcome;
    readonly failWith?: GitLabCliError;
    readonly authenticated?: boolean;
  } = {},
) {
  const calls: Array<readonly [string, unknown]> = [];
  const record =
    <A>(name: string, answer: () => A) =>
    (args: unknown) =>
      Effect.suspend(() => {
        calls.push([name, args]);
        return input.failWith ? Effect.fail(input.failWith) : Effect.succeed(answer());
      });
  const mergeRequest = input.mergeRequest ?? makeTestMergeRequest();
  const service: GitLabCliShape = {
    listIssues: () => Effect.die("listIssues is not used by the change-request layer"),
    getIssue: () => Effect.die("getIssue is not used by the change-request layer"),
    isAuthenticatedHost: (args) =>
      Effect.sync(() => {
        calls.push(["isAuthenticatedHost", args]);
        return input.authenticated ?? false;
      }),
    listMergeRequestsForBranch: record(
      "listMergeRequestsForBranch",
      () => input.mergeRequests ?? [mergeRequest],
    ),
    getMergeRequest: record("getMergeRequest", () => mergeRequest),
    createMergeRequest: record(
      "createMergeRequest",
      () => input.createdMergeRequest ?? mergeRequest,
    ),
    getProjectMergeSettings: record("getProjectMergeSettings", () => ({
      defaultBranch: "main",
      mergeMethod: "merge" as const,
      squashOption: "default_off" as const,
      isFork: false,
      ...input.settings,
    })),
    mergeMergeRequest: record("mergeMergeRequest", () => ({
      outcome: input.mergeOutcome ?? "merged",
    })),
    cancelAutoMerge: record("cancelAutoMerge", () => undefined),
  };
  return { service, calls };
}

/** A `glab` that must never run: GitHub-only tests use it to prove GitLab stays untouched. */
export const unusedGitLabCli: GitLabCliShape = {
  ...makeFakeGitLabCli().service,
  listMergeRequestsForBranch: () => Effect.die("glab must not be called"),
  getMergeRequest: () => Effect.die("glab must not be called"),
  createMergeRequest: () => Effect.die("glab must not be called"),
  getProjectMergeSettings: () => Effect.die("glab must not be called"),
  mergeMergeRequest: () => Effect.die("glab must not be called"),
  cancelAutoMerge: () => Effect.die("glab must not be called"),
  isAuthenticatedHost: () => Effect.die("glab must not be called"),
};

const unusedGitCore = new Proxy({} as GitCoreShape, {
  get: (_target, name) => () => Effect.die(`GitCore.${String(name)} is not wired in this test`),
});

/** The production layer over the given fakes; needs a Scope for its caches. */
export const makeTestChangeRequestHost = (input: {
  readonly github: GitHubCliShape;
  readonly gitlab?: GitLabCliShape;
  readonly git?: GitCoreShape;
}): Effect.Effect<ChangeRequestHostShape, never, Scope.Scope> =>
  makeChangeRequestHost.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(GitHubCli, input.github),
        Layer.succeed(GitLabCli, input.gitlab ?? unusedGitLabCli),
        Layer.succeed(GitCore, input.git ?? unusedGitCore),
        NodeServices.layer,
      ),
    ),
  );

/**
 * Synchronous variant for plain (non-Effect) test helpers. The scope only owns idle caches, and
 * `close` releases it; GitHub paths never touch those caches.
 */
export function makeTestChangeRequestHostSync(input: {
  readonly github: GitHubCliShape;
  readonly gitlab?: GitLabCliShape;
  readonly git?: GitCoreShape;
}): { readonly host: ChangeRequestHostShape; readonly close: () => void } {
  const scope = Effect.runSync(Scope.make());
  const host = Effect.runSync(makeTestChangeRequestHost(input).pipe(Scope.provide(scope)));
  return { host, close: () => Effect.runSync(Scope.close(scope, Exit.void)) };
}
