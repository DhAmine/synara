// Fixed reliability issue codes the server logs locally.
import * as Schema from "effect/Schema";

export const RELIABILITY_CODES = [
  "backend.exit_before_ready",
  "backend.exit_after_ready",
  "backend.spawn_failed",
  "backend.event_loop_stall",
  "app.renderer_crashed",
  "app.main_unhandled",
  "recovery.crash_resume_accepted",
  "recovery.crash_resume_skipped",
  "recovery.crash_resume_failed",
  "recovery.shutdown_event_timeout",
  "recovery.restart_reconciliation_failed",
  "chat.settlement_unavailable",
  "migration.startup_blocked",
  "migration.recovery_failed",
  "provider.event_retry",
  "provider.event_quarantined",
  "provider.turn_start_failed",
] as const;

export const ReliabilityCode = Schema.Literals(RELIABILITY_CODES);
export type ReliabilityCode = typeof ReliabilityCode.Type;
export const isReliabilityCode = Schema.is(ReliabilityCode);
