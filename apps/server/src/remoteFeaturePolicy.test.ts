import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SYNARA_BETA_BUNDLE_ID,
  SYNARA_PRODUCTION_BUNDLE_ID,
  SYNARA_REMOTE_BUNDLE_ID,
} from "@synara/shared/desktopIdentity";
import {
  accountProfileSyncUnavailableReason,
  REMOTE_CONNECTIONS_UNAVAILABLE_REASON,
  remoteConnectionsUnavailableReason,
  requireAccountProfileSync,
  requireRemoteConnections,
} from "./remoteFeaturePolicy";

afterEach(() => vi.unstubAllEnvs());

describe("remote connections", () => {
  it.each([SYNARA_PRODUCTION_BUNDLE_ID, SYNARA_BETA_BUNDLE_ID, SYNARA_REMOTE_BUNDLE_ID])(
    "are unavailable in every flavor (%s)",
    (bundleId) => {
      vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", bundleId);
      vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
      expect(remoteConnectionsUnavailableReason()).toBe(REMOTE_CONNECTIONS_UNAVAILABLE_REASON);
      expect(() => requireRemoteConnections()).toThrow(REMOTE_CONNECTIONS_UNAVAILABLE_REASON);
    },
  );
});

describe("account profile activation", () => {
  it.each([SYNARA_PRODUCTION_BUNDLE_ID, SYNARA_REMOTE_BUNDLE_ID])(
    "enables account profiles without operator setup in %s but honors an explicit opt-out",
    (bundleId) => {
      vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", bundleId);
      vi.stubEnv("SYNARA_ACCOUNT_PROFILE_SYNC", undefined);
      expect(requireAccountProfileSync).not.toThrow();
      vi.stubEnv("SYNARA_ACCOUNT_PROFILE_SYNC", "0");
      expect(requireAccountProfileSync).toThrow("profile sync is unavailable");
    },
  );
  it("requires an explicit opt-in, including on Beta", () => {
    vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", SYNARA_BETA_BUNDLE_ID);
    vi.stubEnv("SYNARA_ACCOUNT_PROFILE_SYNC", undefined);
    expect(accountProfileSyncUnavailableReason()).toContain("SYNARA_ACCOUNT_PROFILE_SYNC=1");
    expect(requireAccountProfileSync).toThrow("profile sync is unavailable");
    vi.stubEnv("SYNARA_ACCOUNT_PROFILE_SYNC", "1");
    expect(accountProfileSyncUnavailableReason()).toBeUndefined();
    expect(requireAccountProfileSync).not.toThrow();
  });
});
