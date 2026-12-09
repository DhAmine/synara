import { existsSync, readFileSync } from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { GitHubCliError, GitLabCliError } from "../../git/Errors.ts";
import { GitCore, type GitCoreShape } from "../../git/Services/GitCore.ts";
import { GitHubCli, type GitHubCliShape } from "../../git/Services/GitHubCli.ts";
import {
  GitLabCli,
  type GitLabCliShape,
  type GitLabMergeRequest,
  type GitLabMergeOutcome,
  type GitLabProjectMergeSettings,
} from "../../git/Services/GitLabCli.ts";
import { isHeadMovedMergeError } from "../../pullRequestAutoMerge/pullRequestAutoMergeDecision.ts";
import {
  ChangeRequestHost,
  type ChangeRequestHostShape,
  type ChangeRequestRepository,
} from "../Services/ChangeRequestHost.ts";
import { ChangeRequestHostLive } from "./ChangeRequestHost.ts";

const githubRepo: ChangeRequestRepository = {
  host: "github",
  nameWithOwner: "acme/app",
  cwd: "/repo",
  remoteName: "origin",
};
const gitlabRepo: ChangeRequestRepository = {
  host: "gitlab",
  gitlabHost: "gitlab.example.com",
  projectPath: "group/app",
  cwd: "/repo",
  remoteName: "origin",
};
const gitlabTarget = { host: "gitlab.example.com", projectPath: "group/app", cwd: "/repo" };

type Call = readonly [string, unknown];

/** Records every GitHubCli call and answers each method with its own sentinel object. */
function makeRecordingGitHub(overrides: Partial<GitHubCliShape> = {}) {
  const calls: Call[] = [];
  const results = new Map<string, unknown>();
  const resultFor = (name: string) => {
    if (!results.has(name)) results.set(name, { sentinel: name });
    return results.get(name);
  };
  const service = new Proxy({} as GitHubCliShape, {
    get: (_target, name: string) => {
      const override = overrides[name as keyof GitHubCliShape];
      if (override) {
        return (input: unknown) => {
          calls.push([name, input]);
          return (override as (input: unknown) => unknown)(input);
        };
      }
      if (name === "withRead") {
        return (effect: Effect.Effect<unknown>) => {
          calls.push(["withRead", undefined]);
          return effect;
        };
      }
      return (input: unknown) =>
        Effect.sync(() => {
          calls.push([name, input]);
          return resultFor(name);
        });
    },
  });
  return { service, calls, resultFor };
}

function makeMergeRequest(overrides: Partial<GitLabMergeRequest> = {}): GitLabMergeRequest {
  return {
    iid: 7,
    url: "https://gitlab.example.com/group/app/-/merge_requests/7",
    title: "Add feature",
    state: "opened",
    draft: false,
    sourceBranch: "feature",
    targetBranch: "main",
    isCrossProject: false,
    sha: "abc123",
    detailedMergeStatus: "mergeable",
    hasConflicts: false,
    mergeWhenPipelineSucceeds: false,
    headPipeline: { status: "success", jobs: [{ name: "test", status: "success", url: null }] },
    ...overrides,
  };
}

function makeGitLab(
  input: {
    settings?: Partial<GitLabProjectMergeSettings>;
    mergeRequest?: GitLabMergeRequest;
    mergeOutcome?: GitLabMergeOutcome;
  } = {},
) {
  const calls: Call[] = [];
  const record =
    <A>(name: string, answer: () => A) =>
    (args: unknown) =>
      Effect.sync(() => {
        calls.push([name, args]);
        return answer();
      });
  const mergeRequest = input.mergeRequest ?? makeMergeRequest();
  const service: GitLabCliShape = {
    listIssues: () => Effect.die("unused"),
    getIssue: () => Effect.die("unused"),
    isAuthenticatedHost: () => Effect.succeed(false),
    listMergeRequestsForBranch: record("listMergeRequestsForBranch", () => [mergeRequest]),
    getMergeRequest: record("getMergeRequest", () => mergeRequest),
    createMergeRequest: record("createMergeRequest", () => mergeRequest),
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

function withHost<A, E>(
  services: { github?: GitHubCliShape; gitlab?: GitLabCliShape },
  run: (host: ChangeRequestHostShape) => Effect.Effect<A, E>,
): Promise<A> {
  const layer = ChangeRequestHostLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(GitHubCli, services.github ?? makeRecordingGitHub().service),
        Layer.succeed(GitLabCli, services.gitlab ?? makeGitLab().service),
        Layer.succeed(GitCore, {} as GitCoreShape),
        NodeServices.layer,
      ),
    ),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      return yield* run(yield* ChangeRequestHost);
    }).pipe(Effect.provide(layer)),
  );
}

describe("ChangeRequestHost GitHub parity", () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly run: (host: ChangeRequestHostShape) => Effect.Effect<unknown, unknown>;
    readonly method: keyof GitHubCliShape;
    readonly args: unknown;
  }> = [
    {
      name: "findOpenForBranch",
      run: (host) => host.findOpenForBranch(githubRepo, "owner:feature", { limit: 10 }),
      method: "listOpenPullRequests",
      args: { cwd: "/repo", headSelector: "owner:feature", limit: 10 },
    },
    {
      name: "findOpenForBranch without a limit",
      run: (host) => host.findOpenForBranch(githubRepo, "feature"),
      method: "listOpenPullRequests",
      args: { cwd: "/repo", headSelector: "feature" },
    },
    {
      name: "findLatestForBranch",
      run: (host) => host.findLatestForBranch(githubRepo, "feature", { limit: 20 }),
      method: "listPullRequests",
      args: { cwd: "/repo", headSelector: "feature", limit: 20 },
    },
    {
      name: "get",
      run: (host) =>
        host.get(githubRepo, "https://github.com/acme/app/pull/3", { background: true }),
      method: "getPullRequest",
      args: { cwd: "/repo", reference: "https://github.com/acme/app/pull/3", background: true },
    },
    {
      name: "get by number",
      run: (host) => host.get(githubRepo, 3),
      method: "getPullRequest",
      args: { cwd: "/repo", reference: "3" },
    },
    {
      name: "getDefaultBranch",
      run: (host) => host.getDefaultBranch(githubRepo),
      method: "getDefaultBranch",
      args: { cwd: "/repo" },
    },
    {
      name: "getWithChecks",
      run: (host) => host.getWithChecks(githubRepo, "feature"),
      method: "getPullRequestWithChecks",
      args: { cwd: "/repo", reference: "feature" },
    },
    {
      name: "getMergeCapabilities",
      run: (host) => host.getMergeCapabilities(githubRepo),
      method: "getRepositoryMergeCapabilities",
      args: { cwd: "/repo", repository: "acme/app" },
    },
    {
      name: "merge with a method",
      run: (host) => host.merge(githubRepo, 3, "squash"),
      method: "runPullRequestAction",
      args: {
        cwd: "/repo",
        repository: "acme/app",
        number: 3,
        action: "merge",
        mergeMethod: "squash",
      },
    },
    {
      name: "merge without a method",
      run: (host) => host.merge(githubRepo, 3),
      method: "runPullRequestAction",
      args: { cwd: "/repo", repository: "acme/app", number: 3, action: "merge" },
    },
    {
      name: "setAutoMerge",
      run: (host) => host.setAutoMerge(githubRepo, 3, { enabled: false, method: "rebase" }),
      method: "setPullRequestAutoMerge",
      args: {
        cwd: "/repo",
        repository: "acme/app",
        number: 3,
        enabled: false,
        mergeMethod: "rebase",
      },
    },
    {
      name: "getMergeReadiness",
      run: (host) => host.getMergeReadiness(githubRepo, "https://github.com/acme/app/pull/3"),
      method: "getPullRequestMergeReadiness",
      args: { cwd: "/repo", reference: "https://github.com/acme/app/pull/3" },
    },
    {
      name: "mergeAtHead",
      run: (host) => host.mergeAtHead(githubRepo, 3, { method: "merge", headSha: "abc" }),
      method: "mergePullRequestAtHead",
      args: {
        cwd: "/repo",
        repository: "acme/app",
        number: 3,
        mergeMethod: "merge",
        headSha: "abc",
      },
    },
  ];

  it.each(cases)("$name forwards unchanged", async ({ run, method, args }) => {
    const github = makeRecordingGitHub();
    const result = await withHost({ github: github.service }, run);
    expect(github.calls).toEqual([[method, args]]);
    expect(result).toBe(github.resultFor(method));
  });

  it("passes GitHub errors through unwrapped", async () => {
    const error = new GitHubCliError({ operation: "listOpenPullRequests", detail: "boom" });
    const github = makeRecordingGitHub({ listOpenPullRequests: () => Effect.fail(error) });
    const result = await withHost({ github: github.service }, (host) =>
      host.findOpenForBranch(githubRepo, "feature").pipe(Effect.flip),
    );
    expect(result).toBe(error);
  });

  it("uses the GitHub read queue for GitHub repositories", async () => {
    const github = makeRecordingGitHub();
    await withHost({ github: github.service }, (host) =>
      host.withRead(githubRepo, Effect.succeed(1)),
    );
    expect(github.calls).toEqual([["withRead", undefined]]);
  });

  it("creates through a body file that is removed afterwards", async () => {
    let bodyFile = "";
    let bodyAtCall = "";
    const github = makeRecordingGitHub({
      createPullRequest: (input) =>
        Effect.sync(() => {
          bodyFile = input.bodyFile;
          bodyAtCall = readFileSync(input.bodyFile, "utf8");
        }),
    });
    const result = await withHost({ github: github.service }, (host) =>
      host.create(githubRepo, { head: "owner:feature", base: "main", title: "T", body: "B" }),
    );
    expect(result).toBeNull();
    expect(bodyAtCall).toBe("B");
    expect(existsSync(bodyFile)).toBe(false);
    expect(github.calls).toEqual([
      [
        "createPullRequest",
        { cwd: "/repo", baseBranch: "main", headSelector: "owner:feature", title: "T", bodyFile },
      ],
    ]);
  });

  it("passes draft through and keeps the already-exists error untouched", async () => {
    let bodyFile = "";
    const error = new GitHubCliError({
      operation: "createPullRequest",
      detail: "a pull request for branch already exists",
    });
    const github = makeRecordingGitHub({
      createPullRequest: (input) => {
        bodyFile = input.bodyFile;
        return Effect.fail(error);
      },
    });
    const result = await withHost({ github: github.service }, (host) =>
      host
        .create(githubRepo, { head: "feature", base: "main", title: "T", body: "B", draft: true })
        .pipe(Effect.flip),
    );
    expect(result).toBe(error);
    expect(existsSync(bodyFile)).toBe(false);
    expect(github.calls[0]?.[1]).toMatchObject({ draft: true });
  });
});

describe("ChangeRequestHost GitLab", () => {
  it("lists same-project merge requests as summaries", async () => {
    const gitlab = makeGitLab();
    const result = await withHost({ gitlab: gitlab.service }, (host) =>
      host.findOpenForBranch(gitlabRepo, "feature"),
    );
    expect(result).toEqual([expect.objectContaining({ number: 7, host: "gitlab" })]);
    expect(gitlab.calls).toContainEqual([
      "listMergeRequestsForBranch",
      { ...gitlabTarget, sourceBranch: "feature", state: "opened" },
    ]);
  });

  it("finds nothing and refuses to create for a fork", async () => {
    const gitlab = makeGitLab({ settings: { isFork: true } });
    const found = await withHost({ gitlab: gitlab.service }, (host) =>
      Effect.all([
        host.findOpenForBranch(gitlabRepo, "feature"),
        host.findLatestForBranch(gitlabRepo, "feature"),
      ]),
    );
    expect(found).toEqual([[], []]);
    const error = await withHost({ gitlab: gitlab.service }, (host) =>
      host
        .create(gitlabRepo, { head: "feature", base: "main", title: "T", body: "B" })
        .pipe(Effect.flip),
    );
    expect(error).toBeInstanceOf(GitLabCliError);
    expect((error as GitLabCliError).message).toBe("Fork merge requests aren't supported yet.");
    expect(gitlab.calls.map(([name]) => name)).not.toContain("createMergeRequest");
    expect(gitlab.calls.map(([name]) => name)).not.toContain("listMergeRequestsForBranch");
  });

  it("creates a merge request and returns it with the host", async () => {
    const gitlab = makeGitLab();
    const created = await withHost({ gitlab: gitlab.service }, (host) =>
      host.create(gitlabRepo, { head: "feature", base: "main", title: "T", body: "B" }),
    );
    expect(created).toMatchObject({ number: 7, host: "gitlab" });
    expect(gitlab.calls).toContainEqual([
      "createMergeRequest",
      {
        ...gitlabTarget,
        sourceBranch: "feature",
        targetBranch: "main",
        title: "T",
        description: "B",
        draft: false,
      },
    ]);
  });

  it("returns no checks without a head pipeline", async () => {
    const gitlab = makeGitLab({ mergeRequest: makeMergeRequest({ headPipeline: null }) });
    const result = await withHost({ gitlab: gitlab.service }, (host) =>
      host.getWithChecks(gitlabRepo, "https://gitlab.example.com/group/app/-/merge_requests/7"),
    );
    expect(result.checks).toEqual([]);
    expect(result.headSha).toBe("abc123");
    expect(gitlab.calls).toEqual([["getMergeRequest", { ...gitlabTarget, iid: 7 }]]);
  });

  it("pins mergeAtHead to the sha and reports a moved head as a head-moved error", async () => {
    const gitlab = makeGitLab({ mergeOutcome: "head-changed" });
    const error = await withHost({ gitlab: gitlab.service }, (host) =>
      host.mergeAtHead(gitlabRepo, 7, { method: "squash", headSha: "abc123" }).pipe(Effect.flip),
    );
    expect(isHeadMovedMergeError((error as GitLabCliError).detail)).toBe(true);
    expect(gitlab.calls).toEqual([
      ["mergeMergeRequest", { ...gitlabTarget, iid: 7, method: "squash", sha: "abc123" }],
    ]);
  });

  it("fails mergeAtHead when the project does not allow the method", async () => {
    const gitlab = makeGitLab({ mergeOutcome: "unsupported" });
    const error = await withHost({ gitlab: gitlab.service }, (host) =>
      host.mergeAtHead(gitlabRepo, 7, { method: "rebase", headSha: "abc123" }).pipe(Effect.flip),
    );
    expect(error).toBeInstanceOf(GitLabCliError);
    expect(isHeadMovedMergeError((error as GitLabCliError).detail)).toBe(false);
  });

  it("turns native auto-merge on and off", async () => {
    const enabled = makeGitLab({ mergeOutcome: "enabled" });
    await expect(
      withHost({ gitlab: enabled.service }, (host) =>
        host.setAutoMerge(gitlabRepo, 7, { enabled: true, method: "merge" }),
      ),
    ).resolves.toEqual({ outcome: "enabled" });
    expect(enabled.calls).toEqual([
      [
        "mergeMergeRequest",
        { ...gitlabTarget, iid: 7, method: "merge", whenPipelineSucceeds: true },
      ],
    ]);

    const disabled = makeGitLab();
    await expect(
      withHost({ gitlab: disabled.service }, (host) =>
        host.setAutoMerge(gitlabRepo, 7, { enabled: false, method: "merge" }),
      ),
    ).resolves.toEqual({ outcome: "disabled" });
    expect(disabled.calls).toEqual([["cancelAutoMerge", { ...gitlabTarget, iid: 7 }]]);
  });

  it("reports unsupported when GitLab refuses native auto-merge, and fails a disallowed method", async () => {
    const refused = makeGitLab({ mergeOutcome: "native-unavailable" });
    await expect(
      withHost({ gitlab: refused.service }, (host) =>
        host.setAutoMerge(gitlabRepo, 7, { enabled: true, method: "merge" }),
      ),
    ).resolves.toEqual({ outcome: "unsupported" });

    const disallowed = makeGitLab({ mergeOutcome: "unsupported" });
    const error = await withHost({ gitlab: disallowed.service }, (host) =>
      host.setAutoMerge(gitlabRepo, 7, { enabled: true, method: "rebase" }).pipe(Effect.flip),
    );
    expect(error).toBeInstanceOf(GitLabCliError);
    expect((error as GitLabCliError).detail).toBe(
      "This project does not allow the rebase merge method.",
    );
  });

  it("merges and maps capabilities and the default branch", async () => {
    const gitlab = makeGitLab({ settings: { mergeMethod: "ff", squashOption: "never" } });
    const result = await withHost({ gitlab: gitlab.service }, (host) =>
      Effect.all([
        host.merge(gitlabRepo, 7, "rebase"),
        host.getMergeCapabilities(gitlabRepo),
        host.getDefaultBranch(gitlabRepo),
      ]),
    );
    expect(result).toEqual([
      { mergeOutcome: "merged" },
      { merge: false, squash: false, rebase: true, deleteBranchOnMerge: false },
      "main",
    ]);
  });

  it("maps readiness through the GitLab mapping", async () => {
    const gitlab = makeGitLab({
      mergeRequest: makeMergeRequest({ detailedMergeStatus: "need_rebase" }),
    });
    const readiness = await withHost({ gitlab: gitlab.service }, (host) =>
      host.getMergeReadiness(gitlabRepo, 7),
    );
    expect(readiness).toMatchObject({ number: 7, mergeStateStatus: "BEHIND", headSha: "abc123" });
  });

  it("rejects a reference that is not an iid or a merge request URL", async () => {
    const gitlab = makeGitLab();
    const error = await withHost({ gitlab: gitlab.service }, (host) =>
      host.get(gitlabRepo, "feature").pipe(Effect.flip),
    );
    expect(error).toBeInstanceOf(GitLabCliError);
    expect(gitlab.calls).toEqual([]);
  });
});
