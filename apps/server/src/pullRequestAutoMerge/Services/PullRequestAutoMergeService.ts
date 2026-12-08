import type {
  PullRequestAutoMergeGetInput,
  PullRequestAutoMergeListResult,
  PullRequestAutoMergeResult,
  PullRequestAutoMergeSetInput,
} from "@synara/contracts";
import { Schema, ServiceMap } from "effect";
import type { Effect } from "effect";

export class PullRequestAutoMergeError extends Schema.TaggedErrorClass<PullRequestAutoMergeError>()(
  "PullRequestAutoMergeError",
  { message: Schema.String },
) {}

/**
 * Opt-in Auto-merge: the per-PR switch behind the Environment panel's pull request menu. The
 * live layer also runs the watcher that follows each PR and merges it when the repository has
 * no native auto-merge.
 */
export interface PullRequestAutoMergeServiceShape {
  readonly get: (
    input: PullRequestAutoMergeGetInput,
  ) => Effect.Effect<PullRequestAutoMergeListResult, PullRequestAutoMergeError>;
  readonly set: (
    input: PullRequestAutoMergeSetInput,
  ) => Effect.Effect<PullRequestAutoMergeResult, PullRequestAutoMergeError>;
}

export class PullRequestAutoMergeService extends ServiceMap.Service<
  PullRequestAutoMergeService,
  PullRequestAutoMergeServiceShape
>()(
  "synara/pullRequestAutoMerge/Services/PullRequestAutoMergeService/PullRequestAutoMergeService",
) {}
