import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CommandId, ProjectId, ThreadId, type PullRequestAutoMergeState } from "@synara/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  Clock,
  Duration,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Scope,
  ServiceMap,
  Stream,
} from "effect";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, describe, expect, it } from "vitest";
import { ServerConfig } from "../../config";
import { ServerSettingsService } from "../../serverSettings";
import { GitHubCliError } from "../../git/Errors";
import {
  GitHubCli,
  type GitHubCliShape,
  type GitHubPullRequestMergeReadiness,
} from "../../git/Services/GitHubCli";
import { OrchestrationEngineLive } from "../../orchestration/Layers/OrchestrationEngine";
import { OrchestrationProjectionPipelineLive } from "../../orchestration/Layers/ProjectionPipeline";
import { OrchestrationProjectionSnapshotQueryLive } from "../../orchestration/Layers/ProjectionSnapshotQuery";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine";
import { OrchestrationCommandReceiptRepositoryLive } from "../../persistence/Layers/OrchestrationCommandReceipts";
import { OrchestrationEventStoreLive } from "../../persistence/Layers/OrchestrationEventStore";
import { PullRequestAutoMergeRepositoryLive } from "../../persistence/Layers/PullRequestAutoMergeRepository";
import { PullRequestAutoMergeRepository } from "../../persistence/Services/PullRequestAutoMergeRepository";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite";
import { PullRequestAutoMergeService } from "../Services/PullRequestAutoMergeService";
import { PullRequestAutoMergeServiceLive } from "./PullRequestAutoMergeService";
import { ChangeRequestHost } from "../../changeRequests/Services/ChangeRequestHost";
import {
  makeFakeGitLabCli,
  makeTestChangeRequestHost,
  makeTestMergeRequest,
} from "../../changeRequests/testing/testChangeRequestHost";
import { GITLAB_HEAD_MOVED_DETAIL } from "../../changeRequests/gitlabMapping";
import type { GitLabCliShape, GitLabMergeOutcome } from "../../git/Services/GitLabCli";
import { GitLabCliError } from "../../git/Errors";

const threadId = ThreadId.makeUnsafe("auto-merge-chat");
const url = "https://github.com/o/r/pull/7";
const sha = "c".repeat(40);
const at = "2026-12-08T10:00:00.000Z";
const row = (overrides: Partial<PullRequestAutoMergeState> = {}): PullRequestAutoMergeState => ({
  threadId,
  pullRequestUrl: url,
  mergeMethod: "squash",
  mode: "synara",
  status: "waiting",
  lastError: null,
  updatedAt: at,
  ...overrides,
});
const readiness = (
  overrides: Partial<GitHubPullRequestMergeReadiness> = {},
): GitHubPullRequestMergeReadiness => ({
  number: 7,
  url,
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  mergeStateStatus: "CLEAN",
  reviewDecision: "APPROVED",
  headSha: sha,
  checks: [{ name: "CI", status: "success", url: null }],
  autoMergeEnabled: false,
  ...overrides,
});

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function harness(options: {
  state?: PullRequestAutoMergeState;
  pullRequest?: () => GitHubPullRequestMergeReadiness;
  nativeOutcome?: "enabled" | "merged" | "unsupported";
  mergeError?: string;
  archived?: boolean;
  gitlab?: GitLabCliShape;
}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "synara-auto-merge-test-"));
  const calls: string[] = [];
  const gitHub = {
    withRead: (effect: Effect.Effect<unknown, unknown>) => effect,
    getPullRequestMergeReadiness: () => {
      calls.push("read");
      return Effect.succeed(options.pullRequest ? options.pullRequest() : readiness());
    },
    setPullRequestAutoMerge: (input: { enabled: boolean; mergeMethod: string }) => {
      calls.push(input.enabled ? `auto --${input.mergeMethod}` : "disable-auto");
      return Effect.succeed({
        outcome: input.enabled ? (options.nativeOutcome ?? "enabled") : "disabled",
      });
    },
    mergePullRequestAtHead: (input: { mergeMethod: string; headSha: string }) => {
      calls.push(`merge --${input.mergeMethod} ${input.headSha}`);
      return options.mergeError
        ? Effect.fail(
            new GitHubCliError({ operation: "mergePullRequestAtHead", detail: options.mergeError }),
          )
        : Effect.void;
    },
  } as unknown as GitHubCliShape;
  const engineLayer = OrchestrationEngineLive.pipe(
    Layer.provide(OrchestrationProjectionPipelineLive),
    Layer.provide(OrchestrationProjectionSnapshotQueryLive),
    Layer.provide(OrchestrationEventStoreLive),
    Layer.provide(OrchestrationCommandReceiptRepositoryLive),
  );
  const base = Layer.mergeAll(
    engineLayer,
    OrchestrationProjectionSnapshotQueryLive,
    PullRequestAutoMergeRepositoryLive,
    Layer.succeed(GitHubCli, gitHub),
    // The real change-request layer over the fake `gh` (and an optional fake `glab`).
    Layer.effect(
      ChangeRequestHost,
      makeTestChangeRequestHost({
        github: gitHub,
        ...(options.gitlab ? { gitlab: options.gitlab } : {}),
      }),
    ),
  ).pipe(
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(ServerConfig.layerTest(home, home)),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(TestClock.layer()),
  );
  const runtime = ManagedRuntime.make(base);
  let scope: Scope.Closeable | undefined;
  const closeScope = async () => {
    if (scope) await Effect.runPromise(Scope.close(scope, Exit.void));
    scope = undefined;
  };
  cleanup.push(async () => {
    await closeScope();
    await runtime.dispose();
    fs.rmSync(home, { recursive: true, force: true });
  });
  await runtime.runPromise(TestClock.setTime(Date.now()).pipe(Effect.scoped));
  const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
  const repository = await runtime.runPromise(Effect.service(PullRequestAutoMergeRepository));
  const projectId = ProjectId.makeUnsafe("auto-merge-project");
  await runtime.runPromise(
    engine.dispatch({
      type: "project.create",
      commandId: CommandId.makeUnsafe("project"),
      projectId,
      title: "Project",
      workspaceRoot: home,
      defaultModelSelection: { provider: "codex", model: "gpt-5-codex" },
      createdAt: at,
    }),
  );
  await runtime.runPromise(
    engine.dispatch({
      type: "thread.create",
      commandId: CommandId.makeUnsafe("thread"),
      threadId,
      projectId,
      title: "Chat",
      modelSelection: { provider: "codex", model: "gpt-5-codex" },
      interactionMode: "default",
      runtimeMode: "approval-required",
      branch: "feature/a",
      worktreePath: null,
      createdAt: at,
    }),
  );
  if (options.archived)
    await runtime.runPromise(
      engine.dispatch({
        type: "thread.archive",
        commandId: CommandId.makeUnsafe("archive"),
        threadId,
      }),
    );
  if (options.state) await runtime.runPromise(repository.upsert(options.state));

  const services = await runtime.services();
  let completedPolls = 0;
  const clock = ServiceMap.get(services, Clock.Clock);
  const observedClock = {
    ...clock,
    sleep: (duration: Duration.Duration) => {
      if (Duration.toMillis(duration) === 60_000) completedPolls++;
      return clock.sleep(duration);
    },
  };
  const watcherServices = ServiceMap.add(services, Clock.Clock, observedClock);
  const start = async () => {
    await closeScope();
    scope = await Effect.runPromise(Scope.make("sequential"));
    const map = await Effect.runPromise(
      Layer.buildWithScope(
        PullRequestAutoMergeServiceLive.pipe(Layer.provide(Layer.succeedServices(watcherServices))),
        scope,
      ),
    );
    return ServiceMap.get(map, PullRequestAutoMergeService);
  };
  const settled = (count = 1) => expect.poll(() => completedPolls).toBeGreaterThanOrEqual(count);
  const tick = async (duration: Duration.Input = "60 seconds") => {
    await settled();
    const next = completedPolls + 1;
    await runtime.runPromise(TestClock.adjust(duration).pipe(Effect.scoped));
    await settled(next);
  };
  const states = () => runtime.runPromise(repository.listByThread({ threadId }));
  const activities = async () =>
    (await runtime.runPromise(Stream.runCollect(engine.readEvents(0))))
      .filter((event) => event.type === "thread.activity-appended")
      .map((event) => (event.payload as { activity: { kind: string } }).activity.kind);
  const activitySummaries = async () =>
    (await runtime.runPromise(Stream.runCollect(engine.readEvents(0))))
      .filter((event) => event.type === "thread.activity-appended")
      .map((event) => (event.payload as { activity: { summary: string } }).activity.summary);
  return {
    start,
    tick,
    settled,
    states,
    activities,
    activitySummaries,
    calls,
    closeScope,
    runtime,
  };
}

describe("Auto-merge service", () => {
  it("turns GitHub's native auto-merge on and off", async () => {
    const h = await harness({});
    const service = await h.start();
    const result = await Effect.runPromise(
      service.set({ threadId, pullRequestUrl: url, enabled: true, mergeMethod: "squash" }),
    );
    expect(result.state).toMatchObject({
      mode: "github",
      status: "waiting",
      mergeMethod: "squash",
    });
    expect(h.calls).toContain("auto --squash");
    await Effect.runPromise(service.set({ threadId, pullRequestUrl: url, enabled: false }));
    expect(h.calls).toContain("disable-auto");
    expect(await h.states()).toEqual([]);
  });

  it("requires a merge method and an open, ready pull request", async () => {
    const h = await harness({ pullRequest: () => readiness({ isDraft: true }) });
    const service = await h.start();
    const exit = (input: Parameters<typeof service.set>[0]) =>
      Effect.runPromiseExit(service.set(input));
    expect(Exit.isFailure(await exit({ threadId, pullRequestUrl: url, enabled: true }))).toBe(true);
    expect(
      Exit.isFailure(
        await exit({ threadId, pullRequestUrl: url, enabled: true, mergeMethod: "merge" }),
      ),
    ).toBe(true);
    expect(h.calls.filter((call) => call.startsWith("auto"))).toEqual([]);
    expect(await h.states()).toEqual([]);
  });

  it("falls back to merging itself when the repository has no native auto-merge", async () => {
    let pullRequest = readiness({ checks: [{ name: "CI", status: "pending", url: null }] });
    const h = await harness({ nativeOutcome: "unsupported", pullRequest: () => pullRequest });
    const service = await h.start();
    const result = await Effect.runPromise(
      service.set({ threadId, pullRequestUrl: url, enabled: true, mergeMethod: "rebase" }),
    );
    expect(result.state?.mode).toBe("synara");
    await h.tick();
    expect(h.calls.some((call) => call.startsWith("merge"))).toBe(false);
    pullRequest = readiness();
    await h.tick();
    expect(h.calls).toContain(`merge --rebase ${sha}`);
    expect(await h.states()).toEqual([]);
    expect(await h.activities()).toContain("pull-request.auto-merge.merged");
  });

  it.each([
    ["failing checks", { checks: [{ name: "CI", status: "failure" as const, url: null }] }],
    ["conflicts", { mergeability: "conflicting" as const }],
    ["requested changes", { reviewDecision: "CHANGES_REQUESTED" }],
  ])("never merges with %s", async (_label, overrides) => {
    const h = await harness({ state: row(), pullRequest: () => readiness(overrides) });
    await h.start();
    await h.tick();
    expect(h.calls.some((call) => call.startsWith("merge"))).toBe(false);
    expect((await h.states())[0]?.status).toBe("waiting");
  });

  it("never reads or merges a pull request it was not turned on for", async () => {
    const h = await harness({});
    await h.start();
    await h.tick();
    expect(h.calls).toEqual([]);
  });

  it("stops watching once the pull request is merged or closed", async () => {
    const merged = await harness({
      state: row({ mode: "github" }),
      pullRequest: () => readiness({ state: "merged" }),
    });
    await merged.start();
    await merged.settled();
    await expect.poll(() => merged.states()).toEqual([]);
    expect(await merged.activities()).toContain("pull-request.auto-merge.merged");

    const closed = await harness({
      state: row(),
      pullRequest: () => readiness({ state: "closed" }),
    });
    await closed.start();
    await closed.settled();
    await expect.poll(() => closed.states()).toEqual([]);
    expect(await closed.activities()).toContain("pull-request.auto-merge.stopped");
  });

  it("forgets a native request GitHub dropped", async () => {
    const h = await harness({
      state: row({ mode: "github" }),
      pullRequest: () => readiness({ autoMergeEnabled: false }),
    });
    await h.start();
    await h.settled();
    await expect.poll(() => h.states()).toEqual([]);
  });

  it("drops rows of an archived chat without reading GitHub", async () => {
    const h = await harness({ state: row(), archived: true });
    await h.start();
    await h.settled();
    await expect.poll(() => h.states()).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("pauses after a failed merge instead of retrying every minute", async () => {
    const h = await harness({ state: row(), mergeError: "Repository rule violations found" });
    await h.start();
    await h.settled();
    await expect.poll(async () => (await h.states())[0]?.status).toBe("paused");
    expect((await h.states())[0]?.lastError).toBe("Repository rule violations found");
    const merges = h.calls.filter((call) => call.startsWith("merge")).length;
    await h.tick();
    expect(h.calls.filter((call) => call.startsWith("merge")).length).toBe(merges);
    expect(await h.activities()).toContain("pull-request.auto-merge.paused");
  });

  it("keeps waiting when the head moved between the read and the merge", async () => {
    const h = await harness({
      state: row(),
      mergeError: "GraphQL: Head branch was modified. Review and try the merge again.",
    });
    await h.start();
    await h.settled();
    await expect.poll(() => h.calls.filter((call) => call.startsWith("merge")).length).toBe(1);
    expect((await h.states())[0]?.status).toBe("waiting");
  });

  it("stops polling when the layer's scope closes", async () => {
    const h = await harness({
      state: row(),
      pullRequest: () => readiness({ checks: [{ name: "CI", status: "pending", url: null }] }),
    });
    await h.start();
    await h.settled();
    await h.closeScope();
    const reads = h.calls.length;
    await h.runtime.runPromise(TestClock.adjust("5 minutes").pipe(Effect.scoped));
    expect(h.calls.length).toBe(reads);
  });

  it("words GitHub's dropped-request notice exactly as before", async () => {
    const h = await harness({
      state: row({ mode: "github" }),
      pullRequest: () => readiness({ autoMergeEnabled: false }),
    });
    await h.start();
    await h.settled();
    await expect.poll(() => h.states()).toEqual([]);
    expect(await h.activitySummaries()).toContain(
      "Auto-merge turned off: GitHub no longer has auto-merge on for PR #7",
    );
  });
});

describe("Auto-merge service on GitLab", () => {
  const mrUrl = "https://gitlab.com/group/app/-/merge_requests/7";
  const mergeRequest = (overrides: Parameters<typeof makeTestMergeRequest>[0] = {}) =>
    makeTestMergeRequest({ iid: 7, url: mrUrl, sha, ...overrides });

  it("turns GitLab's native auto-merge on (mode gitlab) and off", async () => {
    const gitlab = makeFakeGitLabCli({ mergeRequest: mergeRequest(), mergeOutcome: "enabled" });
    const h = await harness({ gitlab: gitlab.service });
    const service = await h.start();
    const result = await Effect.runPromise(
      service.set({ threadId, pullRequestUrl: mrUrl, enabled: true, mergeMethod: "squash" }),
    );
    expect(result.state).toMatchObject({
      mode: "gitlab",
      status: "waiting",
      pullRequestUrl: mrUrl,
    });
    expect(gitlab.calls.find(([name]) => name === "mergeMergeRequest")?.[1]).toMatchObject({
      host: "gitlab.com",
      projectPath: "group/app",
      iid: 7,
      method: "squash",
      whenPipelineSucceeds: true,
    });
    await Effect.runPromise(service.set({ threadId, pullRequestUrl: mrUrl, enabled: false }));
    expect(gitlab.calls.some(([name]) => name === "cancelAutoMerge")).toBe(true);
    expect(await h.states()).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("falls back to merging itself when GitLab refuses native auto-merge", async () => {
    let current = mergeRequest({
      headPipeline: { status: "running", jobs: [{ name: "test", status: "pending", url: null }] },
      detailedMergeStatus: "ci_still_running",
    });
    let outcome: GitLabMergeOutcome = "native-unavailable";
    const gitlab = makeFakeGitLabCli();
    const service: GitLabCliShape = {
      ...gitlab.service,
      getMergeRequest: () => Effect.succeed(current),
      mergeMergeRequest: (input) =>
        Effect.sync(() => {
          gitlab.calls.push(["mergeMergeRequest", input]);
          return { outcome };
        }),
    };
    const h = await harness({ gitlab: service });
    const auto = await h.start();
    const result = await Effect.runPromise(
      auto.set({ threadId, pullRequestUrl: mrUrl, enabled: true, mergeMethod: "merge" }),
    );
    expect(result.state).toMatchObject({
      mode: "synara",
      status: "waiting",
      pullRequestUrl: mrUrl,
    });
    expect(gitlab.calls.filter(([name]) => name === "mergeMergeRequest")).toHaveLength(1);
    // The watcher merges it itself once the pipeline passes, pinned to the head it checked.
    outcome = "merged";
    current = mergeRequest();
    await h.tick();
    const merges = gitlab.calls.filter(([name]) => name === "mergeMergeRequest");
    expect(merges.at(-1)?.[1]).toMatchObject({ iid: 7, method: "merge", sha });
    expect(merges.at(-1)?.[1]).not.toHaveProperty("whenPipelineSucceeds");
    await expect.poll(() => h.states()).toEqual([]);
  });

  it("turns a Synara-mode GitLab row off without cancelling anything on GitLab", async () => {
    const gitlab = makeFakeGitLabCli({
      mergeRequest: mergeRequest(),
      mergeOutcome: "native-unavailable",
    });
    const h = await harness({ gitlab: gitlab.service });
    const auto = await h.start();
    const result = await Effect.runPromise(
      auto.set({ threadId, pullRequestUrl: mrUrl, enabled: true, mergeMethod: "merge" }),
    );
    expect(result.state).toMatchObject({ mode: "synara", status: "waiting" });
    await Effect.runPromise(auto.set({ threadId, pullRequestUrl: mrUrl, enabled: false }));
    expect(gitlab.calls.some(([name]) => name === "cancelAutoMerge")).toBe(false);
    expect(await h.states()).toEqual([]);
  });

  it("refuses to turn on when GitLab's auto-merge request fails, storing nothing", async () => {
    const gitlab = makeFakeGitLabCli({ mergeRequest: mergeRequest() });
    const service: GitLabCliShape = {
      ...gitlab.service,
      mergeMergeRequest: (input) =>
        Effect.suspend(() => {
          gitlab.calls.push(["mergeMergeRequest", input]);
          return Effect.fail(
            new GitLabCliError({
              operation: "mergeMergeRequest",
              host: "gitlab.com",
              detail: "GitLab CLI failed: 500 Internal Server Error",
              reason: "other",
            }),
          );
        }),
    };
    const h = await harness({ gitlab: service });
    const auto = await h.start();
    const exit = await Effect.runPromiseExit(
      auto.set({ threadId, pullRequestUrl: mrUrl, enabled: true, mergeMethod: "merge" }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(await h.states()).toEqual([]);
  });

  it("words the invalid-URL error for GitLab and GitHub inputs", async () => {
    const h = await harness({});
    const auto = await h.start();
    const message = async (pullRequestUrl: string) =>
      JSON.stringify(
        await Effect.runPromiseExit(
          auto.set({ threadId, pullRequestUrl, enabled: true, mergeMethod: "merge" }),
        ),
      );
    expect(await message("https://gitlab.com/group/-/merge_requests/x")).toContain(
      "A valid GitLab merge request URL is required.",
    );
    expect(await message("https://github.com/acme/app/pull/x")).toContain(
      "A valid GitHub pull request URL is required.",
    );
  });

  it("refuses a merge method the GitLab project does not allow", async () => {
    const gitlab = makeFakeGitLabCli({
      mergeRequest: mergeRequest(),
      settings: { squashOption: "never" },
      mergeOutcome: "enabled",
    });
    const h = await harness({ gitlab: gitlab.service });
    const auto = await h.start();
    const exit = await Effect.runPromiseExit(
      auto.set({ threadId, pullRequestUrl: mrUrl, enabled: true, mergeMethod: "squash" }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(JSON.stringify(exit)).toContain("does not allow the squash merge method");
    expect(gitlab.calls.some(([name]) => name === "mergeMergeRequest")).toBe(false);
    expect(await h.states()).toEqual([]);
  });

  it("merges a Synara-watched merge request itself, pinned to the head", async () => {
    let current = mergeRequest({
      headPipeline: { status: "running", jobs: [{ name: "test", status: "pending", url: null }] },
      detailedMergeStatus: "ci_still_running",
    });
    const gitlab = makeFakeGitLabCli();
    const service: GitLabCliShape = {
      ...gitlab.service,
      getMergeRequest: () => Effect.succeed(current),
    };
    const h = await harness({
      gitlab: service,
      state: row({ pullRequestUrl: mrUrl, mergeMethod: "merge" }),
    });
    await h.start();
    await h.settled();
    expect(gitlab.calls.some(([name]) => name === "mergeMergeRequest")).toBe(false);
    current = mergeRequest();
    await h.tick();
    const pinned = gitlab.calls.find(([name]) => name === "mergeMergeRequest");
    expect(pinned?.[1]).toMatchObject({ iid: 7, method: "merge", sha });
    await expect.poll(() => h.states()).toEqual([]);
    expect(await h.activitySummaries()).toContain("Auto-merge: MR !7 was merged");
  });

  it("cancels GitLab's native auto-merge from the stored URL when the checkout is gone", async () => {
    const selfHostedUrl = "https://code.example.com/group/app/-/merge_requests/7";
    const gitlab = makeFakeGitLabCli({
      mergeRequest: mergeRequest({ mergeWhenPipelineSucceeds: true }),
    });
    const h = await harness({
      gitlab: gitlab.service,
      state: row({ pullRequestUrl: selfHostedUrl, mode: "gitlab" }),
    });
    const auto = await h.start();
    await Effect.runPromise(auto.set({ threadId, pullRequestUrl: selfHostedUrl, enabled: false }));
    expect(gitlab.calls.find(([name]) => name === "cancelAutoMerge")?.[1]).toMatchObject({
      host: "code.example.com",
      projectPath: "group/app",
      iid: 7,
    });
    expect(await h.states()).toEqual([]);
  });

  it("keeps the row and reports the error when GitLab's cancel fails", async () => {
    // Native auto-merge is still armed, so the watcher keeps the row too.
    const gitlab = makeFakeGitLabCli({
      mergeRequest: mergeRequest({ mergeWhenPipelineSucceeds: true }),
    });
    const service: GitLabCliShape = {
      ...gitlab.service,
      cancelAutoMerge: () =>
        Effect.fail(
          new GitLabCliError({
            operation: "cancelAutoMerge",
            host: "gitlab.com",
            detail: "GitLab is unavailable.",
            reason: "other",
          }),
        ),
    };
    const h = await harness({
      gitlab: service,
      state: row({ pullRequestUrl: mrUrl, mode: "gitlab" }),
    });
    const auto = await h.start();
    const exit = await Effect.runPromiseExit(
      auto.set({ threadId, pullRequestUrl: mrUrl, enabled: false }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(JSON.stringify(exit)).toContain("GitLab is unavailable.");
    expect((await h.states())[0]).toMatchObject({ pullRequestUrl: mrUrl, mode: "gitlab" });
  });

  it("keeps waiting when GitLab reports the head moved before the merge", async () => {
    const gitlab = makeFakeGitLabCli({
      mergeRequest: mergeRequest(),
      mergeOutcome: "head-changed",
    });
    const h = await harness({
      gitlab: gitlab.service,
      state: row({ pullRequestUrl: mrUrl }),
    });
    await h.start();
    await h.settled();
    await expect
      .poll(() => gitlab.calls.filter(([name]) => name === "mergeMergeRequest").length)
      .toBeGreaterThanOrEqual(1);
    expect((await h.states())[0]).toMatchObject({ status: "waiting", lastError: null });
    expect(await h.activities()).not.toContain("pull-request.auto-merge.paused");
    expect(GITLAB_HEAD_MOVED_DETAIL).toContain("head commit");
  });

  it("forgets a native request GitLab dropped, with a GitLab notice", async () => {
    const gitlab = makeFakeGitLabCli({
      mergeRequest: mergeRequest({ mergeWhenPipelineSucceeds: false }),
    });
    const h = await harness({
      gitlab: gitlab.service,
      state: row({ pullRequestUrl: mrUrl, mode: "gitlab" }),
    });
    await h.start();
    await h.settled();
    await expect.poll(() => h.states()).toEqual([]);
    expect(await h.activitySummaries()).toContain(
      "Auto-merge turned off: GitLab no longer has auto-merge on for MR !7",
    );
  });
});
