import { PullRequestAutoMergeState } from "@synara/contracts";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";

import { toPersistenceSqlOrDecodeError } from "../Errors.ts";
import {
  PullRequestAutoMergeKey,
  PullRequestAutoMergeRepository,
  type PullRequestAutoMergeRepositoryShape,
  PullRequestAutoMergeThreadInput,
} from "../Services/PullRequestAutoMergeRepository.ts";

const makePullRequestAutoMergeRepository = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Decode row by row: a value this build does not know (for example a mode written by a
  // newer build) must not hide the other rows or fail the whole poll.
  const decodeState = Schema.decodeUnknownEffect(PullRequestAutoMergeState);
  const decodeRows = (operation: string, rows: ReadonlyArray<unknown>) =>
    Effect.forEach(rows, (row) =>
      decodeState(row).pipe(
        Effect.map((state): PullRequestAutoMergeState | null => state),
        Effect.catch((cause) =>
          Effect.logWarning("Skipping undecodable pull_request_auto_merge row", {
            operation,
            cause,
          }).pipe(Effect.as(null)),
        ),
      ),
    ).pipe(
      Effect.map((states) =>
        states.filter((state): state is PullRequestAutoMergeState => state !== null),
      ),
    );

  const listThreadRows = SqlSchema.findAll({
    Request: PullRequestAutoMergeThreadInput,
    Result: Schema.Unknown,
    execute: ({ threadId }) => sql`
      SELECT
        thread_id AS "threadId",
        pull_request_url AS "pullRequestUrl",
        merge_method AS "mergeMethod",
        mode AS "mode",
        status AS "status",
        last_error AS "lastError",
        updated_at AS "updatedAt"
      FROM pull_request_auto_merge
      WHERE thread_id = ${threadId}
      ORDER BY pull_request_url ASC
    `,
  });

  const listActiveRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Unknown,
    execute: () => sql`
      SELECT
        thread_id AS "threadId",
        pull_request_url AS "pullRequestUrl",
        merge_method AS "mergeMethod",
        mode AS "mode",
        status AS "status",
        last_error AS "lastError",
        updated_at AS "updatedAt"
      FROM pull_request_auto_merge
      WHERE status <> 'paused'
      ORDER BY thread_id ASC, pull_request_url ASC
    `,
  });

  const upsertRow = SqlSchema.void({
    Request: PullRequestAutoMergeState,
    execute: (state) => sql`
      INSERT INTO pull_request_auto_merge (
        thread_id,
        pull_request_url,
        merge_method,
        mode,
        status,
        last_error,
        updated_at
      )
      VALUES (
        ${state.threadId},
        ${state.pullRequestUrl},
        ${state.mergeMethod},
        ${state.mode},
        ${state.status},
        ${state.lastError},
        ${state.updatedAt}
      )
      ON CONFLICT (thread_id, pull_request_url) DO UPDATE SET
        merge_method = excluded.merge_method,
        mode = excluded.mode,
        status = excluded.status,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at
    `,
  });

  const deleteRow = SqlSchema.void({
    Request: PullRequestAutoMergeKey,
    execute: ({ threadId, pullRequestUrl }) => sql`
      DELETE FROM pull_request_auto_merge
      WHERE thread_id = ${threadId}
        AND pull_request_url = ${pullRequestUrl}
    `,
  });

  const listByThread: PullRequestAutoMergeRepositoryShape["listByThread"] = (input) =>
    listThreadRows(input).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "PullRequestAutoMergeRepository.listByThread:query",
          "PullRequestAutoMergeRepository.listByThread:decodeRows",
        ),
      ),
      Effect.flatMap((rows) => decodeRows("listByThread", rows)),
    );

  const listActive: PullRequestAutoMergeRepositoryShape["listActive"] = () =>
    listActiveRows(undefined).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "PullRequestAutoMergeRepository.listActive:query",
          "PullRequestAutoMergeRepository.listActive:decodeRows",
        ),
      ),
      Effect.flatMap((rows) => decodeRows("listActive", rows)),
    );

  const upsert: PullRequestAutoMergeRepositoryShape["upsert"] = (state) =>
    upsertRow(state).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "PullRequestAutoMergeRepository.upsert:query",
          "PullRequestAutoMergeRepository.upsert:encodeRequest",
        ),
      ),
    );

  const deleteState: PullRequestAutoMergeRepositoryShape["delete"] = (input) =>
    deleteRow(input).pipe(
      Effect.mapError(
        toPersistenceSqlOrDecodeError(
          "PullRequestAutoMergeRepository.delete:query",
          "PullRequestAutoMergeRepository.delete:encodeRequest",
        ),
      ),
    );

  return {
    listByThread,
    listActive,
    upsert,
    delete: deleteState,
  } satisfies PullRequestAutoMergeRepositoryShape;
});

export const PullRequestAutoMergeRepositoryLive = Layer.effect(
  PullRequestAutoMergeRepository,
  makePullRequestAutoMergeRepository,
);
