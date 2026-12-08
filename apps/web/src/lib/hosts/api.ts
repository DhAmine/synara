// FILE: api.ts
// Purpose: The optional remote-host port a shell may expose to open a session to
//          another computer. No shipped shell provides it, so callers fail closed.
// Layer: Web remote-access feature port.
// Exports: HostsApi and the capability probe that produces one.

import type { HostConnection } from "@synara/contracts";

import { ensureNativeApi } from "~/nativeApi";

export interface HostsApi {
  /**
   * Opens (or returns the already-open) outbound session to a host and answers
   * the local upgrade path this renderer connects to.
   */
  connect: (input: { readonly hostId: string }) => Promise<HostConnection>;
}

function readHostsNamespace(api: unknown): HostsApi | null {
  if (typeof api !== "object" || api === null) return null;
  const candidate = (api as { hosts?: unknown }).hosts;
  if (typeof candidate !== "object" || candidate === null) return null;
  if (typeof (candidate as Record<string, unknown>).connect !== "function") return null;
  return candidate as HostsApi;
}

/**
 * The remote-host API, or a rejection naming the reason. Used by mutations,
 * where a silent no-op would look like a successful toggle.
 */
export function ensureHostsApi(): HostsApi {
  const hosts = readHostsNamespace(ensureNativeApi());
  if (!hosts) {
    throw new Error("This Synara server does not support hosts yet.");
  }
  return hosts;
}
