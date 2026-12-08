import { assert, it } from "@effect/vitest";
import { ThreadId } from "@synara/contracts";
import { Effect, Layer } from "effect";

import { PullRequestAutoMergeRepositoryLive } from "../Layers/PullRequestAutoMergeRepository.ts";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import { PullRequestAutoMergeRepository } from "../Services/PullRequestAutoMergeRepository.ts";
import migration from "./149_PullRequestAutoMerge.ts";

const url = "https://github.com/o/r/pull/1";
const row = (threadId: string, status: "waiting" | "paused" = "waiting") => ({
  threadId: ThreadId.makeUnsafe(threadId),
  pullRequestUrl: url,
  mergeMethod: "squash" as const,
  mode: "synara" as const,
  status,
  lastError: status === "paused" ? "Merge failed" : null,
  updatedAt: "2026-12-08T10:00:00.000Z",
});

it.effect("adds the Auto-merge table, one active owner per PR, and replays safely", () =>
  Effect.gen(function* () {
    const repository = yield* PullRequestAutoMergeRepository;
    yield* runMigrations({ toMigrationInclusive: 148 });
    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 149 }), [
      [149, "PullRequestAutoMerge"],
    ]);

    yield* repository.upsert(row("a"));
    assert.deepEqual(yield* repository.listActive(), [row("a")]);
    // A second chat cannot own the same PR while the first is active.
    assert.isTrue((yield* Effect.exit(repository.upsert(row("b"))))._tag === "Failure");
    // A paused row frees the PR for another chat and is not polled.
    yield* repository.upsert(row("a", "paused"));
    yield* repository.upsert(row("b"));
    assert.deepEqual(yield* repository.listActive(), [row("b")]);
    assert.deepEqual(yield* repository.listByThread({ threadId: ThreadId.makeUnsafe("a") }), [
      row("a", "paused"),
    ]);

    yield* migration;
    assert.deepEqual(yield* repository.listActive(), [row("b")]);
    yield* repository.delete({ threadId: ThreadId.makeUnsafe("b"), pullRequestUrl: url });
    assert.deepEqual(yield* repository.listActive(), []);
  }).pipe(
    Effect.provide(
      PullRequestAutoMergeRepositoryLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory())),
    ),
  ),
);
