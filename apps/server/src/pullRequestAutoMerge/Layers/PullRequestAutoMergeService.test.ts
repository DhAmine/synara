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
  return { start, tick, settled, states, activities, calls, closeScope, runtime };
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
});
