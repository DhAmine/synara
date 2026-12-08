// Fixed reliability issue codes the server logs locally.
import * as Schema from "effect/Schema";

// Remote host failure signals.
const BETA_HOST_RELIABILITY_CODES = [
  "remote.admission_refused",
  "remote.pairing_invitation_failed",
  "remote.pairing_proof_rejected",
  "remote.pairing_clock_skew",
  "remote.pairing_approval_failed",
  "remote.pairing_handshake_timeout",
  "remote.authorization_failed",
  "remote.authorization_denied",
  "remote.authorization_subscription_required",
  "remote.tunnel_provision_failed",
  "remote.connector_exited",
] as const;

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
  "account.refresh_rate_limited",
  "account.refresh_rejected",
  "account.refresh_uncertain",
  "remote.device_revoked",
  "remote.ingress_socket_error",
  "remote.tunnel_socket_error",
  ...BETA_HOST_RELIABILITY_CODES,
  "billing.redirect_failed",
  "migration.startup_blocked",
  "migration.recovery_failed",
  "provider.event_retry",
  "provider.event_quarantined",
  "provider.turn_start_failed",
] as const;

export const ReliabilityCode = Schema.Literals(RELIABILITY_CODES);
export type ReliabilityCode = typeof ReliabilityCode.Type;
export const isReliabilityCode = Schema.is(ReliabilityCode);
