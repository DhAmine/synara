// Stores a thread's explicit bare-mode choice (lean build). Additive and nullable: NULL means
// "follow the app-wide default", which is what every existing thread and every build that
// does not know the column (Stable, upstream) keeps doing.
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Effect from "effect/Effect";
import { columnExists } from "./schemaHelpers.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* columnExists(sql, "projection_threads", "bare_mode"))) {
    yield* sql`
      ALTER TABLE projection_threads
      ADD COLUMN bare_mode INTEGER
      CHECK (bare_mode IN (0, 1))
    `;
  }
});
