/**
 * Durable "Auto-merge" state, one row per pull request a chat turned it on for. A row exists
 * only while auto-merge is on (or paused after a failed merge); turning it off deletes the row.
 */
import { PullRequestAutoMergeState, ThreadId, TrimmedNonEmptyString } from "@synara/contracts";
import { Schema, ServiceMap } from "effect";
import type { Effect } from "effect";

import type { PersistenceDecodeError, PersistenceSqlError } from "../Errors.ts";

export type PullRequestAutoMergeRepositoryError = PersistenceSqlError | PersistenceDecodeError;

export const PullRequestAutoMergeThreadInput = Schema.Struct({ threadId: ThreadId });
export type PullRequestAutoMergeThreadInput = typeof PullRequestAutoMergeThreadInput.Type;

export const PullRequestAutoMergeKey = Schema.Struct({
  threadId: ThreadId,
  pullRequestUrl: TrimmedNonEmptyString,
});
export type PullRequestAutoMergeKey = typeof PullRequestAutoMergeKey.Type;

export interface PullRequestAutoMergeRepositoryShape {
  readonly listByThread: (
    input: PullRequestAutoMergeThreadInput,
  ) => Effect.Effect<ReadonlyArray<PullRequestAutoMergeState>, PullRequestAutoMergeRepositoryError>;

  /** Rows the watcher should poll: everything not paused. */
  readonly listActive: () => Effect.Effect<
    ReadonlyArray<PullRequestAutoMergeState>,
    PullRequestAutoMergeRepositoryError
  >;

  readonly upsert: (
    state: PullRequestAutoMergeState,
  ) => Effect.Effect<void, PullRequestAutoMergeRepositoryError>;

  readonly delete: (
    key: PullRequestAutoMergeKey,
  ) => Effect.Effect<void, PullRequestAutoMergeRepositoryError>;
}

export class PullRequestAutoMergeRepository extends ServiceMap.Service<
  PullRequestAutoMergeRepository,
  PullRequestAutoMergeRepositoryShape
>()("synara/persistence/Services/PullRequestAutoMergeRepository/PullRequestAutoMergeRepository") {}
