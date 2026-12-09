import { assert, it } from "@effect/vitest";
import { ThreadId } from "@synara/contracts";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { PullRequestAutoMergeRepositoryLive } from "../Layers/PullRequestAutoMergeRepository.ts";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import { PullRequestAutoMergeRepository } from "../Services/PullRequestAutoMergeRepository.ts";
import migration from "./150_ChangeRequestHosts.ts";

const row = (threadId: string, url: string, mode: "github" | "synara" | "gitlab") => ({
  threadId: ThreadId.makeUnsafe(threadId),
  pullRequestUrl: url,
  mergeMethod: "squash" as const,
  mode,
  status: "waiting" as const,
  lastError: null,
  updatedAt: "2026-12-09T10:00:00.000Z",
});

const layer = PullRequestAutoMergeRepositoryLive.pipe(
  Layer.provideMerge(NodeSqliteClient.layerMemory()),
);

it.effect("marks the change-request host contract without changing the schema", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 149 });
    const schemaOf = () =>
      sql<{ name: string; sql: string | null }>`
        SELECT name, sql FROM sqlite_master ORDER BY name`;
    const before = yield* schemaOf();

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 150 }), [
      [150, "ChangeRequestHosts"],
    ]);
    assert.deepEqual(yield* schemaOf(), before);

    // Replays cleanly and the gitlab auto-merge mode round-trips.
    yield* migration;
    assert.deepEqual(yield* schemaOf(), before);
    const repository = yield* PullRequestAutoMergeRepository;
    const gitlab = row("a", "https://gitlab.com/o/r/-/merge_requests/1", "gitlab");
    yield* repository.upsert(gitlab);
    assert.deepEqual(yield* repository.listActive(), [gitlab]);
  }).pipe(Effect.provide(layer)),
);

it.effect("skips and survives rows whose stored values no longer decode", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const repository = yield* PullRequestAutoMergeRepository;
    yield* runMigrations();
    const good = row("a", "https://github.com/o/r/pull/1", "github");
    yield* repository.upsert(good);
    // A newer build could have stored a mode this build does not know.
    yield* sql`INSERT INTO pull_request_auto_merge
      (thread_id, pull_request_url, merge_method, mode, status, last_error, updated_at)
      VALUES ('a', 'https://github.com/o/r/pull/2', 'squash', 'bogus', 'waiting', NULL,
        '2026-12-09T10:00:00.000Z')`;
    assert.deepEqual(yield* repository.listActive(), [good]);
    assert.deepEqual(yield* repository.listByThread({ threadId: ThreadId.makeUnsafe("a") }), [
      good,
    ]);
  }).pipe(Effect.provide(layer)),
);
