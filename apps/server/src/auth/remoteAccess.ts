import { Effect } from "effect";

import type { RemoteSessionRegistry } from "../remoteSessions/sessionRegistry";
import type { ServerConfigShape } from "../config";
import { isLoopbackHost } from "../startupAccess";
import type { AuthenticatedSession } from "./Services/ServerAuth";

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

/** Refreshes authorization before admitting a remote session; local sessions pass through. */
export function requireRemoteSessionAdmission<A extends Pick<AuthenticatedSession, "accessOrigin">>(
  registry: RemoteSessionRegistry,
  session: A,
): Effect.Effect<A> {
  if (session.accessOrigin === "local") return Effect.succeed(session);
  return Effect.promise(() => registry.prepareRemoteAdmission()).pipe(Effect.as(session));
}

/** Tracks a remote stream so revocation polling stays current while it is open. */
export function runWithRemoteAdmission<A, E, R>(
  registry: RemoteSessionRegistry,
  session: Pick<AuthenticatedSession, "accessOrigin">,
  connection: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  if (session.accessOrigin === "local") return connection;
  return Effect.scoped(
    Effect.gen(function* () {
      yield* Effect.promise(() => registry.prepareRemoteAdmission());
      const release = registry.registerLegacyConnection(() => {});
      yield* Effect.addFinalizer(() => Effect.sync(release));
      return yield* connection;
    }),
  );
}
