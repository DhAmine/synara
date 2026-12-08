import type { ReliabilityCode } from "@synara/contracts";

const lastReport = new Map<ReliabilityCode, number>();
const PEER_REPORT_INTERVAL_MS = 30_000;
const HOST_STATE_REPORT_INTERVAL_MS = 10 * 60_000;
/**
 * Codes a retry loop or unauthenticated peer can repeat. Each is limited to one
 * log line per window so churn cannot flood the server log.
 */
const REPORT_INTERVAL_MS: ReadonlyMap<ReliabilityCode, number> = new Map([
  ["remote.ingress_socket_error", PEER_REPORT_INTERVAL_MS],
  ["remote.tunnel_socket_error", PEER_REPORT_INTERVAL_MS],
  ["remote.admission_refused", PEER_REPORT_INTERVAL_MS],
  ["remote.pairing_invitation_failed", PEER_REPORT_INTERVAL_MS],
  ["remote.pairing_proof_rejected", PEER_REPORT_INTERVAL_MS],
  ["remote.pairing_clock_skew", PEER_REPORT_INTERVAL_MS],
  ["remote.pairing_approval_failed", PEER_REPORT_INTERVAL_MS],
  ["remote.pairing_handshake_timeout", PEER_REPORT_INTERVAL_MS],
  ["remote.authorization_failed", HOST_STATE_REPORT_INTERVAL_MS],
  ["remote.authorization_denied", HOST_STATE_REPORT_INTERVAL_MS],
  ["remote.authorization_subscription_required", HOST_STATE_REPORT_INTERVAL_MS],
  ["remote.tunnel_provision_failed", HOST_STATE_REPORT_INTERVAL_MS],
  ["remote.connector_exited", HOST_STATE_REPORT_INTERVAL_MS],
]);

/** Logs a fixed reliability code to the local server log. Nothing leaves the machine. */
export function reportReliabilityIssue(code: ReliabilityCode): void {
  try {
    const interval = REPORT_INTERVAL_MS.get(code);
    if (interval !== undefined) {
      const now = performance.now();
      const previous = lastReport.get(code);
      if (previous !== undefined && now - previous < interval) return;
      lastReport.set(code, now);
    }
    console.warn(`[synara] Reliability issue: ${code}`);
  } catch {
    // Logging must never fail the caller.
  }
}
