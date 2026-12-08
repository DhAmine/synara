// FILE: PullRequestAutoMergeService.ts (layer)
// Purpose: Opt-in Auto-merge. Turning it on for a pull request first asks GitHub for native
//          auto-merge (`gh pr merge --auto`); when the repository does not allow it, the row is
//          kept in `synara` mode and the watcher merges the PR itself once its checks pass, it
//          has no conflicts and no review blocks it, pinned to the head commit it checked. Every
//          minute the watcher also follows `github` rows, so a merge, a close, or GitHub
//          dropping the request turns the switch off and leaves a note in the chat. Decisions
//          live in `pullRequestAutoMergeDecision.ts`.
// Layer: Server background service (one scoped polling fiber, stopped with the layer)

import {
  CommandId,
  EventId,
  type OrchestrationThreadShell,
  type PullRequestAutoMergeState,
  type ThreadId,
} from "@synara/contracts";
import {
  normalizeGitHubPullRequestUrl,
  parseGitHubRepositoryNameWithOwnerFromPullRequestUrl,
} from "@synara/shared/githubRepository";
import { Cause, Clock, Duration, Effect, Layer, Option, Schedule } from "effect";
import * as Semaphore from "effect/Semaphore";
import { homedir } from "node:os";

import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import { GitHubCli } from "../../git/Services/GitHubCli.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { PullRequestAutoMergeRepository } from "../../persistence/Services/PullRequestAutoMergeRepository.ts";
import {
  decidePullRequestAutoMerge,
  isHeadMovedMergeError,
  pullRequestAutoMergePollDelayMs,
  type PullRequestAutoMergeStopReason,
} from "../pullRequestAutoMergeDecision.ts";
import {
  PullRequestAutoMergeError,
  PullRequestAutoMergeService,
  type PullRequestAutoMergeServiceShape,
} from "../Services/PullRequestAutoMergeService.ts";

/** Same cadence as the Environment panel's PR poll and Auto-fix CI. */
export const PULL_REQUEST_AUTO_MERGE_POLL_INTERVAL = Duration.seconds(60);
const PULL_REQUEST_AUTO_MERGE_CONCURRENCY = 4;

const activityId = (threadId: ThreadId, label: string) =>
  `pull-request-auto-merge:${threadId}:${label}:${crypto.randomUUID()}`;

const pullRequestLabel = (url: string) => {
  const number = /\/pull\/(\d+)/.exec(url)?.[1];
  return number ? `PR #${number}` : "the pull request";
};

const pullRequestNumber = (url: string) => {
  const number = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
  return Number.isInteger(number) && number > 0 ? number : null;
};

const STOP_SUMMARIES: Record<
  Exclude<PullRequestAutoMergeStopReason, "thread-unavailable">,
  {
    kind: string;
    summary: (label: string) => string;
  }
> = {
  merged: { kind: "merged", summary: (label) => `Auto-merge: ${label} was merged` },
  closed: {
    kind: "stopped",
    summary: (label) => `Auto-merge turned off: ${label} was closed`,
  },
  "disabled-on-github": {
    kind: "stopped",
    summary: (label) => `Auto-merge turned off: GitHub no longer has auto-merge on for ${label}`,
  },
};

const rowKey = (state: { threadId: ThreadId; pullRequestUrl: string }) =>
  `${state.threadId}:${state.pullRequestUrl}`;

const make = Effect.gen(function* () {
  const repository = yield* PullRequestAutoMergeRepository;
  const snapshotQuery = yield* ProjectionSnapshotQuery;
  const gitHubCli = yield* GitHubCli;
  const orchestrationEngine = yield* OrchestrationEngineService;
  // Serializes switch changes with the watcher's decisions, so turning Auto-merge off can never
  // race a merge the watcher already decided on.
  const mutations = yield* Semaphore.make(1);
  /** Earliest next poll per row, for blockers only a person can clear. */
  const nextPollAt = new Map<string, number>();
  let lastRevision = 0;

  const nextUpdatedAt = () =>
    new Date((lastRevision = Math.max(Date.now(), lastRevision + 1))).toISOString();

  const fail = (message: string) => new PullRequestAutoMergeError({ message });
  const toError = (fallback: string) => (cause: unknown) =>
    cause instanceof PullRequestAutoMergeError
      ? cause
      : fail(cause instanceof Error && cause.message.trim().length > 0 ? cause.message : fallback);

  const resolveThreadCwd = Effect.fnUntraced(function* (thread: OrchestrationThreadShell) {
    const project = Option.getOrUndefined(
      yield* snapshotQuery.getProjectShellById(thread.projectId),
    );
    return project ? (resolveThreadWorkspaceCwd({ thread, projects: [project] }) ?? null) : null;
  });

  const appendActivity = (threadId: ThreadId, kind: string, summary: string) => {
    const createdAt = new Date().toISOString();
    return orchestrationEngine
      .dispatch({
        type: "thread.activity.append",
        commandId: CommandId.makeUnsafe(activityId(threadId, kind)),
        threadId,
        requireUnarchived: true,
        activity: {
          id: EventId.makeUnsafe(activityId(threadId, kind)),
          kind: `pull-request.auto-merge.${kind}`,
          tone: "info",
          summary,
          payload: {},
          turnId: null,
          createdAt,
        },
        createdAt,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("auto-merge notice failed", { threadId, cause: Cause.pretty(cause) }),
        ),
      );
  };

  const get: PullRequestAutoMergeServiceShape["get"] = (input) =>
    repository.listByThread({ threadId: input.threadId }).pipe(
      Effect.map((states) => ({ states })),
      Effect.mapError(toError("Failed to read Auto-merge.")),
    );

  const disable = Effect.fnUntraced(function* (threadId: ThreadId, requestedUrl: string) {
    const rows = (yield* repository.listByThread({ threadId })).filter(
      (row) => row.pullRequestUrl === requestedUrl,
    );
    for (const row of rows) {
      // A paused row no longer has a GitHub request worth cancelling; a waiting `github` row does.
      if (row.mode === "github" && row.status === "waiting") {
        const number = pullRequestNumber(row.pullRequestUrl);
        const repo = parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(row.pullRequestUrl);
        if (number !== null && repo) {
          const thread = Option.getOrNull(yield* snapshotQuery.getThreadShellById(threadId));
          // `--repo` makes the command independent of the checkout; any existing folder works.
          const cwd = (thread ? yield* resolveThreadCwd(thread) : null) ?? homedir();
          yield* gitHubCli.setPullRequestAutoMerge({
            cwd,
            repository: repo,
            number,
            enabled: false,
            mergeMethod: row.mergeMethod,
          });
        }
      }
      yield* repository.delete({ threadId, pullRequestUrl: row.pullRequestUrl });
      nextPollAt.delete(rowKey(row));
    }
    return { state: null };
  });

  const enable = Effect.fnUntraced(function* (
    threadId: ThreadId,
    requestedUrl: string,
    mergeMethod: PullRequestAutoMergeState["mergeMethod"],
  ) {
    const thread = Option.getOrUndefined(yield* snapshotQuery.getThreadShellById(threadId));
    if (!thread || thread.archivedAt != null) {
      return yield* fail("This thread is no longer available.");
    }
    const cwd = yield* resolveThreadCwd(thread);
    if (!cwd) return yield* fail("This thread has no workspace to read the pull request from.");
    const pullRequest = yield* gitHubCli.getPullRequestMergeReadiness({
      cwd,
      reference: requestedUrl,
    });
    if (pullRequest.state !== "open") {
      return yield* fail("Only open pull requests can be auto-merged.");
    }
    if (pullRequest.isDraft) {
      return yield* fail("Mark the pull request ready for review before turning on Auto-merge.");
    }
    const canonicalUrl = normalizeGitHubPullRequestUrl(pullRequest.url);
    const repo = canonicalUrl
      ? parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(canonicalUrl)
      : null;
    if (!canonicalUrl || !repo) return yield* fail("GitHub returned an invalid pull request URL.");
    const owner = (yield* repository.listActive()).find(
      (row) => row.pullRequestUrl === canonicalUrl && row.threadId !== threadId,
    );
    if (owner) {
      return yield* fail(
        "Auto-merge is already on for this pull request in another chat. Turn it off there first.",
      );
    }

    const { outcome } = yield* gitHubCli.setPullRequestAutoMerge({
      cwd,
      repository: repo,
      number: pullRequest.number,
      enabled: true,
      mergeMethod,
    });
    if (outcome === "merged") {
      yield* repository.delete({ threadId, pullRequestUrl: canonicalUrl });
      yield* appendActivity(
        threadId,
        "merged",
        STOP_SUMMARIES.merged.summary(pullRequestLabel(canonicalUrl)),
      );
      return { state: null, merged: true };
    }
    const state: PullRequestAutoMergeState = {
      threadId,
      pullRequestUrl: canonicalUrl,
      mergeMethod,
      mode: outcome === "enabled" ? "github" : "synara",
      status: "waiting",
      lastError: null,
      updatedAt: nextUpdatedAt(),
    };
    yield* repository.upsert(state);
    nextPollAt.delete(rowKey(state));
    return { state };
  });

  const set: PullRequestAutoMergeServiceShape["set"] = (input) =>
    Effect.gen(function* () {
      const requestedUrl = normalizeGitHubPullRequestUrl(input.pullRequestUrl);
      if (!requestedUrl) return yield* fail("A valid GitHub pull request URL is required.");
      if (!input.enabled) {
        return yield* mutations.withPermits(1)(disable(input.threadId, requestedUrl));
      }
      const mergeMethod = input.mergeMethod;
      if (!mergeMethod) return yield* fail("Choose a merge method for Auto-merge.");
      return yield* mutations.withPermits(1)(enable(input.threadId, requestedUrl, mergeMethod));
    }).pipe(Effect.mapError(toError("Failed to update Auto-merge.")));

  const stop = Effect.fnUntraced(function* (
    state: PullRequestAutoMergeState,
    reason: PullRequestAutoMergeStopReason,
  ) {
    yield* repository.delete({ threadId: state.threadId, pullRequestUrl: state.pullRequestUrl });
    nextPollAt.delete(rowKey(state));
    if (reason === "thread-unavailable") return;
    const notice = STOP_SUMMARIES[reason];
    yield* appendActivity(
      state.threadId,
      notice.kind,
      notice.summary(pullRequestLabel(state.pullRequestUrl)),
    );
  });

  const pollOne = Effect.fnUntraced(function* (state: PullRequestAutoMergeState) {
    const key = rowKey(state);
    const now = yield* Clock.currentTimeMillis;
    if ((nextPollAt.get(key) ?? 0) > now) return;

    const thread = Option.getOrNull(yield* snapshotQuery.getThreadShellById(state.threadId));
    const cwd = thread && thread.archivedAt == null ? yield* resolveThreadCwd(thread) : null;
    // GitHub reads go through the shared read queue and fail fast while rate limited.
    const pullRequest = cwd
      ? yield* gitHubCli
          .withRead(
            gitHubCli.getPullRequestMergeReadiness({ cwd, reference: state.pullRequestUrl }),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("auto-merge poll failed", {
                threadId: state.threadId,
                pullRequestUrl: state.pullRequestUrl,
                cause: Cause.pretty(cause),
              }).pipe(Effect.as(null)),
            ),
          )
      : null;
    if (thread && thread.archivedAt == null && cwd && pullRequest === null) return;

    yield* mutations.withPermits(1)(
      Effect.gen(function* () {
        const current = (yield* repository.listByThread({ threadId: state.threadId })).find(
          (row) => row.pullRequestUrl === state.pullRequestUrl,
        );
        // Turned off, paused, or changed while GitHub was being read: decide on the next poll.
        if (!current || current.updatedAt !== state.updatedAt || current.status !== "waiting") {
          return;
        }
        const freshThread = Option.getOrNull(
          yield* snapshotQuery.getThreadShellById(state.threadId),
        );
        const decision = decidePullRequestAutoMerge({
          state: current,
          thread: freshThread,
          pullRequest,
        });
        switch (decision.type) {
          case "wait": {
            const delay = pullRequestAutoMergePollDelayMs(decision);
            if (delay > 0) nextPollAt.set(key, now + delay);
            else nextPollAt.delete(key);
            return;
          }
          case "stop":
            return yield* stop(current, decision.reason);
          case "merge": {
            const number = pullRequestNumber(current.pullRequestUrl);
            const repo = parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(
              current.pullRequestUrl,
            );
            if (number === null || !repo || !cwd) return;
            const merged = yield* gitHubCli
              .mergePullRequestAtHead({
                cwd,
                repository: repo,
                number,
                mergeMethod: current.mergeMethod,
                headSha: decision.headSha,
              })
              .pipe(
                Effect.as({ ok: true as const }),
                Effect.catch((error) =>
                  Effect.succeed({ ok: false as const, detail: error.detail }),
                ),
              );
            if (merged.ok) return yield* stop(current, "merged");
            // A push landed between the read and the merge: check the new head next time.
            if (isHeadMovedMergeError(merged.detail)) return;
            yield* repository.upsert({
              ...current,
              status: "paused",
              lastError: merged.detail,
              updatedAt: nextUpdatedAt(),
            });
            nextPollAt.delete(key);
            yield* appendActivity(
              current.threadId,
              "paused",
              `Auto-merge paused on ${pullRequestLabel(current.pullRequestUrl)}: ${merged.detail}`,
            );
            return;
          }
        }
      }),
    );
  });

  const pollAll = repository.listActive().pipe(
    Effect.flatMap((states) =>
      Effect.forEach(
        states,
        (state) =>
          pollOne(state).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("auto-merge poll failed", {
                threadId: state.threadId,
                pullRequestUrl: state.pullRequestUrl,
                cause: Cause.pretty(cause),
              }),
            ),
          ),
        { concurrency: PULL_REQUEST_AUTO_MERGE_CONCURRENCY, discard: true },
      ),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("auto-merge poll failed", { cause: Cause.pretty(cause) }),
    ),
  );

  for (const state of yield* repository.listActive().pipe(Effect.orElseSucceed(() => []))) {
    lastRevision = Math.max(lastRevision, Date.parse(state.updatedAt));
  }
  // Scoped to the layer: the fiber is interrupted when the server shuts down.
  yield* pollAll.pipe(
    Effect.repeat(Schedule.spaced(PULL_REQUEST_AUTO_MERGE_POLL_INTERVAL)),
    Effect.forkScoped,
  );

  return { get, set } satisfies PullRequestAutoMergeServiceShape;
});

export const PullRequestAutoMergeServiceLive = Layer.effect(PullRequestAutoMergeService, make);
