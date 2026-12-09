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

import {
  changeRequestLabel,
  invalidChangeRequestUrlMessage,
  normalizeGitLabMergeRequestUrl,
  resolveChangeRequestFromUrl,
} from "../../changeRequests/changeRequestUrl.ts";
import { parseGitLabMergeRequestUrl } from "../../changeRequests/resolveChangeRequestRepository.ts";
import {
  ChangeRequestHost,
  type ChangeRequestRepository,
} from "../../changeRequests/Services/ChangeRequestHost.ts";
import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { PullRequestAutoMergeRepository } from "../../persistence/Services/PullRequestAutoMergeRepository.ts";
import { isPullRequestMergeMethodAllowed } from "../../pullRequests.logic.ts";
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

/** "PR #12" on GitHub (unchanged), "MR !12" on GitLab. */
const pullRequestLabel = changeRequestLabel;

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
  "disabled-on-gitlab": {
    kind: "stopped",
    summary: (label) => `Auto-merge turned off: GitLab no longer has auto-merge on for ${label}`,
  },
};

const rowKey = (state: { threadId: ThreadId; pullRequestUrl: string }) =>
  `${state.threadId}:${state.pullRequestUrl}`;

/** GitHub reads and writes keep today's `gh` call shape: by repository and number, in `cwd`. */
const githubRepository = (nameWithOwner: string, cwd: string): ChangeRequestRepository => ({
  host: "github",
  nameWithOwner,
  cwd,
  remoteName: null,
});

const make = Effect.gen(function* () {
  const repository = yield* PullRequestAutoMergeRepository;
  const snapshotQuery = yield* ProjectionSnapshotQuery;
  const changeRequests = yield* ChangeRequestHost;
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

  /**
   * A GitLab row's repository, from its merge request URL (see `resolveChangeRequestFromUrl`).
   * GitHub rows never come here: they keep today's URL parsing and `gh` calls.
   */
  const gitlabRepository = (url: string, cwd: string) =>
    resolveChangeRequestFromUrl({
      url,
      cwd,
      findGitLabRemote: changeRequests.findGitLabRemote,
    }).pipe(Effect.map((repository) => (repository?.host === "gitlab" ? repository : null)));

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
          yield* changeRequests.setAutoMerge(githubRepository(repo, cwd), number, {
            enabled: false,
            method: row.mergeMethod,
          });
        }
      }
      if (row.mode === "gitlab" && row.status === "waiting") {
        // The row's mode already says GitLab, and its stored canonical URL names the host and
        // project, so cancel there without depending on the checkout (which may be gone). A
        // failed cancel keeps the row and surfaces the error instead of reporting it off.
        const mergeRequest = parseGitLabMergeRequestUrl(row.pullRequestUrl);
        if (!mergeRequest) {
          return yield* fail("Could not read the GitLab merge request to turn Auto-merge off.");
        }
        yield* changeRequests.setAutoMerge(
          {
            host: "gitlab",
            gitlabHost: mergeRequest.host,
            projectPath: mergeRequest.projectPath,
            cwd: homedir(),
            remoteName: null,
          },
          mergeRequest.iid,
          { enabled: false, method: row.mergeMethod },
        );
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
    const isGitLab = normalizeGitLabMergeRequestUrl(requestedUrl) === requestedUrl;
    const readRepository: ChangeRequestRepository | null = isGitLab
      ? yield* gitlabRepository(requestedUrl, cwd)
      : { host: "github", nameWithOwner: null, cwd, remoteName: null };
    if (!readRepository) {
      return yield* fail("This merge request is not on this thread's GitLab project.");
    }
    const pullRequest = yield* changeRequests.getMergeReadiness(readRepository, requestedUrl);
    if (pullRequest.state !== "open") {
      return yield* fail("Only open pull requests can be auto-merged.");
    }
    if (pullRequest.isDraft) {
      return yield* fail("Mark the pull request ready for review before turning on Auto-merge.");
    }
    let canonicalUrl: string;
    let mutationRepository: ChangeRequestRepository;
    if (readRepository.host === "gitlab") {
      const gitlabUrl = normalizeGitLabMergeRequestUrl(pullRequest.url);
      if (!gitlabUrl) return yield* fail("GitLab returned an invalid merge request URL.");
      canonicalUrl = gitlabUrl;
      mutationRepository = readRepository;
    } else {
      const githubUrl = normalizeGitHubPullRequestUrl(pullRequest.url);
      const repo = githubUrl
        ? parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(githubUrl)
        : null;
      if (!githubUrl || !repo) return yield* fail("GitHub returned an invalid pull request URL.");
      canonicalUrl = githubUrl;
      mutationRepository = githubRepository(repo, cwd);
    }
    const owner = (yield* repository.listActive()).find(
      (row) => row.pullRequestUrl === canonicalUrl && row.threadId !== threadId,
    );
    if (owner) {
      return yield* fail(
        "Auto-merge is already on for this pull request in another chat. Turn it off there first.",
      );
    }

    // GitLab silently merges another way when a method is off, so refuse it up front rather
    // than store a row that could only pause later.
    const disallowedMethod = `This project does not allow the ${mergeMethod} merge method.`;
    if (mutationRepository.host === "gitlab") {
      const capabilities = yield* changeRequests.getMergeCapabilities(mutationRepository);
      if (!isPullRequestMergeMethodAllowed(capabilities, mergeMethod)) {
        return yield* fail(disallowedMethod);
      }
    }
    // `unsupported` means the host cannot set native auto-merge here (GitHub: off for the
    // repository; GitLab: refused, such as without a pipeline), so Synara merges it itself.
    const { outcome } = yield* changeRequests.setAutoMerge(mutationRepository, pullRequest.number, {
      enabled: true,
      method: mergeMethod,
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
      // Native auto-merge belongs to the repository's host; otherwise Synara merges it itself.
      mode: outcome === "enabled" ? mutationRepository.host : "synara",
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
      const requestedUrl =
        normalizeGitHubPullRequestUrl(input.pullRequestUrl) ??
        normalizeGitLabMergeRequestUrl(input.pullRequestUrl);
      if (!requestedUrl) return yield* fail(invalidChangeRequestUrlMessage(input.pullRequestUrl));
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
    const changeRequestRepository: ChangeRequestRepository | null = cwd
      ? state.mode === "gitlab" || normalizeGitHubPullRequestUrl(state.pullRequestUrl) === null
        ? yield* gitlabRepository(state.pullRequestUrl, cwd)
        : { host: "github", nameWithOwner: null, cwd, remoteName: null }
      : null;
    // GitHub reads go through the shared read queue and fail fast while rate limited; GitLab
    // reads are queued inside `glab`'s own read gate.
    const pullRequest = changeRequestRepository
      ? yield* changeRequests
          .withRead(
            changeRequestRepository,
            changeRequests.getMergeReadiness(changeRequestRepository, state.pullRequestUrl),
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
            if (!cwd || !changeRequestRepository || !pullRequest) return;
            let mergeRepository: ChangeRequestRepository;
            let number: number;
            if (changeRequestRepository.host === "gitlab") {
              mergeRepository = changeRequestRepository;
              number = pullRequest.number;
            } else {
              const githubNumber = pullRequestNumber(current.pullRequestUrl);
              const repo = parseGitHubRepositoryNameWithOwnerFromPullRequestUrl(
                current.pullRequestUrl,
              );
              if (githubNumber === null || !repo) return;
              mergeRepository = githubRepository(repo, cwd);
              number = githubNumber;
            }
            const merged = yield* changeRequests
              .mergeAtHead(mergeRepository, number, {
                method: current.mergeMethod,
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
