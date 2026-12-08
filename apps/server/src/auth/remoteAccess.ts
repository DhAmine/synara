import type { ServerConfigShape } from "../config";
import { isLoopbackHost } from "../startupAccess";

/** The current private startup secret is positive local proof; a missing token is not. */
export function isTrustedLocalServerToken(
  config: Pick<ServerConfigShape, "authToken" | "host" | "publicUrl">,
  token: string | null | undefined,
): boolean {
  return (
    Boolean(config.authToken?.trim()) &&
    token === config.authToken &&
    isLoopbackHost(config.host) &&
    config.publicUrl === undefined
  );
}
