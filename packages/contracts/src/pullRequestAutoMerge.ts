// FILE: pullRequestAutoMerge.ts
// Purpose: Opt-in "Auto-merge" state per chat and pull request. Turning it on asks GitHub to
//          merge the PR natively once its requirements are met; when the repository does not
//          allow native auto-merge, the server watches the PR and merges it itself once its
//          checks pass, it has no conflicts, and no review blocks it. Nothing merges unless the
//          user turned it on for that PR.
// Layer: Shared contracts (server watcher, WS RPCs, Environment panel PR section)

import { Schema } from "effect";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas";
import { PullRequestMergeMethod } from "./pullRequests";

/**
 * - `github`: GitHub's own auto-merge is enabled on the PR; the server only follows it.
 * - `synara`: the repository has no native auto-merge, so the server merges when ready.
 * - `gitlab`: GitLab's own "merge when pipeline succeeds" is set on the MR; the server only follows it.
 */
export const PullRequestAutoMergeMode = Schema.Literals(["github", "synara", "gitlab"]);
export type PullRequestAutoMergeMode = typeof PullRequestAutoMergeMode.Type;

/**
 * - `waiting`: watching the PR until it merges (or the server can merge it).
 * - `paused`: a merge attempt failed; stays off until the user turns it on again.
 */
export const PullRequestAutoMergeStatus = Schema.Literals(["waiting", "paused"]);
export type PullRequestAutoMergeStatus = typeof PullRequestAutoMergeStatus.Type;

/** One pull request a chat turned Auto-merge on for. */
export const PullRequestAutoMergeState = Schema.Struct({
  threadId: ThreadId,
  pullRequestUrl: TrimmedNonEmptyString,
  mergeMethod: PullRequestMergeMethod,
  mode: PullRequestAutoMergeMode,
  status: PullRequestAutoMergeStatus,
  /** Why the last merge attempt failed; null unless paused. */
  lastError: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
});
export type PullRequestAutoMergeState = typeof PullRequestAutoMergeState.Type;

export const PullRequestAutoMergeGetInput = Schema.Struct({
  threadId: ThreadId,
});
export type PullRequestAutoMergeGetInput = typeof PullRequestAutoMergeGetInput.Type;

/** Every pull request of the chat with Auto-merge on; a PR missing from the list has it off. */
export const PullRequestAutoMergeListResult = Schema.Struct({
  states: Schema.Array(PullRequestAutoMergeState),
});
export type PullRequestAutoMergeListResult = typeof PullRequestAutoMergeListResult.Type;

export const PullRequestAutoMergeSetInput = Schema.Struct({
  threadId: ThreadId,
  pullRequestUrl: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  /** Required to turn it on; ignored when turning it off. */
  mergeMethod: Schema.optional(PullRequestMergeMethod),
});
export type PullRequestAutoMergeSetInput = typeof PullRequestAutoMergeSetInput.Type;

/**
 * `state` is null once Auto-merge is off for that pull request. `merged` is true when the
 * pull request was already mergeable and merged right away.
 */
export const PullRequestAutoMergeResult = Schema.Struct({
  state: Schema.NullOr(PullRequestAutoMergeState),
  merged: Schema.optional(Schema.Boolean),
});
export type PullRequestAutoMergeResult = typeof PullRequestAutoMergeResult.Type;
