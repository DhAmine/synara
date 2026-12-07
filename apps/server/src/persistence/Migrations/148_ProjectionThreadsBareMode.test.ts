import { assert, it } from "@effect/vitest";
import { ThreadId } from "@synara/contracts";
import { Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { ProjectionThreadRepositoryLive } from "../Layers/ProjectionThreads.ts";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import { ProjectionThreadRepository } from "../Services/ProjectionThreads.ts";
import migration from "./148_ProjectionThreadsBareMode.ts";

const threadId = ThreadId.makeUnsafe("bare");

it.effect("adds a nullable bare-mode column that round-trips and replays safely", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const repository = yield* ProjectionThreadRepository;
    yield* runMigrations({ toMigrationInclusive: 147 });
    yield* sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json,
      created_at, updated_at)
    VALUES (${threadId}, 'project', 'Thread', '{"provider":"codex","model":"gpt-5-codex"}',
      '2026-12-07T09:00:00.000Z', '2026-12-07T09:00:00.000Z')`;
    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 148 }), [
      [148, "ProjectionThreadsBareMode"],
    ]);

    const readStored = () =>
      sql<{ readonly bareMode: number | null }>`
        SELECT bare_mode AS "bareMode" FROM projection_threads WHERE thread_id = ${threadId}`;
    const read = () =>
      repository.getById({ threadId }).pipe(Effect.map((row) => Option.getOrThrow(row)));

    // Existing threads follow the app-wide default.
    assert.deepEqual(yield* readStored(), [{ bareMode: null }]);
    const existing = yield* read();
    assert.isNull(existing.bareMode ?? null);

    yield* repository.upsert({ ...existing, bareMode: true });
    assert.strictEqual((yield* read()).bareMode, true);

    // A whole-row upsert that does not carry the field keeps the stored choice.
    const { bareMode: _omitted, ...withoutBareMode } = yield* read();
    yield* repository.upsert({ ...withoutBareMode, title: "Renamed" });
    assert.strictEqual((yield* read()).bareMode, true);

    yield* repository.upsert({ ...(yield* read()), bareMode: false });
    assert.strictEqual((yield* read()).bareMode, false);
    assert.deepEqual(yield* readStored(), [{ bareMode: 0 }]);

    // Replaying the migration leaves the column and its values alone.
    yield* migration;
    assert.deepEqual(yield* readStored(), [{ bareMode: 0 }]);
    yield* sql`UPDATE projection_threads SET bare_mode = NULL`;
    const failed = yield* Effect.exit(sql`UPDATE projection_threads SET bare_mode = 2`);
    assert.isTrue(failed._tag === "Failure");
  }).pipe(
    Effect.provide(
      ProjectionThreadRepositoryLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory())),
    ),
  ),
);

// Lean builds shipped this migration as 147 before upstream took 147 for thumbnail quotas.
it.effect(
  "upgrades a database that recorded bare mode as migration 147 without losing choices",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 146 });
      yield* migration;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
      VALUES (147, 'ProjectionThreadsBareMode')`;
      yield* sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json,
      created_at, updated_at, bare_mode)
    VALUES (${threadId}, 'project', 'Thread', '{"provider":"codex","model":"gpt-5-codex"}',
      '2026-12-07T09:00:00.000Z', '2026-12-07T09:00:00.000Z', 1)`;

      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 148 }), [
        [147, "ManagedAttachmentThumbnailQuota"],
        [148, "ProjectionThreadsBareMode"],
      ]);
      assert.deepEqual(
        yield* sql`SELECT bare_mode AS "bareMode" FROM projection_threads WHERE thread_id = ${threadId}`,
        [{ bareMode: 1 }],
      );
      const thumbnailColumn = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info('managed_attachment_blobs') WHERE name = 'thumbnail_bytes'`;
      assert.strictEqual(thumbnailColumn.length, 1);
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
