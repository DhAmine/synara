import { desktopFlavorFromBundleId } from "@synara/shared/betaFeatures";

export const REMOTE_IMPORT_SUSPENSION_FILE = "remote-suspended-after-import.json";

/**
 * Managed remote connections (the account directory, Cloudflare tunnels and the
 * hosts linked through them) were removed from this build. The host protocol code
 * stays dormant behind this one switch so a self-hosted transport can reuse it.
 */
export const REMOTE_CONNECTIONS_UNAVAILABLE_REASON =
  "Remote connections are not available in this build.";

export function remoteConnectionsUnavailableReason(_stateDir?: string): string | undefined {
  return REMOTE_CONNECTIONS_UNAVAILABLE_REASON;
}

export function requireRemoteConnections(stateDir?: string): void {
  const reason = remoteConnectionsUnavailableReason(stateDir);
  if (reason) throw new Error(reason);
}

export function accountProfileSyncUnavailableReason(): string | undefined {
  const flavor = desktopFlavorFromBundleId(process.env.SYNARA_DESKTOP_BUNDLE_ID);
  // Stable and Remote offer account profiles on sign-in. Other hosts retain
  // operator opt-in, and an explicit opt-out is honored in every flavor.
  const enabled =
    process.env.SYNARA_ACCOUNT_PROFILE_SYNC === "1" ||
    ((flavor === "production" || flavor === "remote") &&
      process.env.SYNARA_ACCOUNT_PROFILE_SYNC === undefined);
  if (!enabled)
    return "Account profile sync is unavailable until SYNARA_ACCOUNT_PROFILE_SYNC=1 is set.";
  return undefined;
}

export function requireAccountProfileSync(): void {
  const reason = accountProfileSyncUnavailableReason();
  if (reason) throw new Error(reason);
}

export function requireHostSecretsSync(): void {
  throw new Error("Host secrets sync is unavailable in this build.");
}
