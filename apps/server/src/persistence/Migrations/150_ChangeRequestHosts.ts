import { Effect } from "effect";

// Marker only; no schema change. Thread pull-request links (events and
// `projection_threads.pull_requests_json`) and Auto-merge rows can now carry a change-request
// host ("gitlab") and an Auto-merge mode ("gitlab") that older builds drop or cannot decode.
// Bumping the migration level makes an older build refuse this database ("database too new")
// instead of silently reading those values wrongly.
export default Effect.void;
