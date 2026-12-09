import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  PullRequestAutoMergeListResult,
  PullRequestAutoMergeResult,
  PullRequestAutoMergeSetInput,
} from "./pullRequestAutoMerge";

const state = {
  threadId: "thread-1",
  pullRequestUrl: "https://github.com/o/r/pull/1",
  mergeMethod: "squash",
  mode: "github",
  status: "waiting",
  lastError: null,
  updatedAt: "2026-12-08T10:00:00.000Z",
};

describe("pullRequestAutoMerge contracts", () => {
  it("decodes states, list results, and results with or without `merged`", () => {
    expect(Schema.decodeUnknownSync(PullRequestAutoMergeListResult)({ states: [state] })).toEqual({
      states: [state],
    });
    expect(Schema.decodeUnknownSync(PullRequestAutoMergeResult)({ state: null })).toEqual({
      state: null,
    });
    expect(
      Schema.decodeUnknownSync(PullRequestAutoMergeResult)({ state: null, merged: true }),
    ).toEqual({ state: null, merged: true });
  });

  it("decodes the gitlab mode", () => {
    expect(
      Schema.decodeUnknownSync(PullRequestAutoMergeListResult)({
        states: [{ ...state, mode: "gitlab" }],
      }).states[0]?.mode,
    ).toBe("gitlab");
  });

  it("decodes a turn-off input without a merge method and rejects unknown values", () => {
    expect(
      Schema.decodeUnknownSync(PullRequestAutoMergeSetInput)({
        threadId: "thread-1",
        pullRequestUrl: "https://github.com/o/r/pull/1",
        enabled: false,
      }),
    ).toMatchObject({ enabled: false });
    expect(() =>
      Schema.decodeUnknownSync(PullRequestAutoMergeSetInput)({
        threadId: "thread-1",
        pullRequestUrl: "https://github.com/o/r/pull/1",
        enabled: true,
        mergeMethod: "fast-forward",
      }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(PullRequestAutoMergeListResult)({
        states: [{ ...state, mode: "queue" }],
      }),
    ).toThrow();
  });
});
