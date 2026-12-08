import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Additive: opt-in Auto-merge. One row per pull request a chat turned it on for; turning it
// off deletes the row. At most one chat owns an active (non-paused) row per pull request.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pull_request_auto_merge (
      thread_id TEXT NOT NULL,
      pull_request_url TEXT NOT NULL,
      merge_method TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      last_error TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, pull_request_url)
    )
  `;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS pull_request_auto_merge_active_owner
    ON pull_request_auto_merge (pull_request_url) WHERE status <> 'paused'`;
});
