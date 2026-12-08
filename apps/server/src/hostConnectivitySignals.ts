// FILE: hostConnectivitySignals.ts
// Purpose: Let account reads in the RPC layer nudge host connectivity, which the
//          server program owns, without threading one through the other's layers
//          (the same seam as accountUsageReporterRegistry).
// Layer: server host connectivity
//
// Nothing here authorizes anything. A signal only lets host connectivity run its
// normal check sooner; that check still needs its own fresh account answer.

let hostAuthorizationNudge: (() => void) | undefined;

/** Running host connectivity registers its authorization check; returns the unregister. */
export function registerHostAuthorizationNudge(nudge: () => void): () => void {
  hostAuthorizationNudge = nudge;
  return () => {
    if (hostAuthorizationNudge === nudge) hostAuthorizationNudge = undefined;
  };
}

/**
 * This app revoked a device: check host authorization now, so the host applies
 * the tombstone and confirms delivery without waiting for an idle poll. Never throws.
 */
export function nudgeHostAuthorization(): void {
  try {
    hostAuthorizationNudge?.();
  } catch {
    // Revocation already succeeded at the account service.
  }
}
