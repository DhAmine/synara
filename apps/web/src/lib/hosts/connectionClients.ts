import { rememberVerifiedController } from "./controllerRecovery";
import { WS_METHODS, type ExecutionEnvironmentDescriptor } from "@synara/contracts";

import { WsTransport } from "../../wsTransport";
import { readActiveHost } from "./activeHost";

import { initializeExecutionContext } from "./executionContext";

let clients: { controller: WsTransport; execution: WsTransport } | undefined;
let generationChanged: (() => void) | undefined;
export function setExecutionGenerationHandler(handler: () => void): void {
  generationChanged = handler;
}
export function getConnectionClients(): { controller: WsTransport; execution: WsTransport } {
  if (!clients) {
    const local = new WsTransport(undefined, {
      onGenerationChanged: () => {
        if (clients?.execution === local) generationChanged?.();
      },
    });
    clients = { controller: local, execution: local };
  }
  return clients;
}
/**
 * Starts the local workspace shell stream, and the remembered thread's stream, while the app
 * bundle evaluates and first renders, once the local execution context is verified. Remote
 * execution keeps its own startup path.
 */
export function prefetchLocalStartupStreams(threadId: string | null): void {
  const current = clients;
  if (!current || current.execution !== current.controller || readActiveHost()) return;
  current.execution.prefetchStartupStreams(threadId);
}

export async function bootstrapExecutionContext(): Promise<void> {
  const current = getConnectionClients();
  const local = await current.controller.request<ExecutionEnvironmentDescriptor>(
    WS_METHODS.serverGetEnvironment,
  );
  rememberVerifiedController(local);
  const selected = readActiveHost();
  if (!selected) {
    initializeExecutionContext({ controller: local, execution: local, remote: null });
    return;
  }
  // Connections to other computers went through the removed account service;
  // a workspace frame left over from an older build has nothing to attach to.
  throw new Error("Remote computers are not available in this build.");
}
export async function disposeConnectionClients(): Promise<void> {
  const current = clients;
  clients = undefined;
  generationChanged = undefined;
  if (!current) return;
  await Promise.all(
    [...new Set([current.controller, current.execution])].map((client) => client.dispose()),
  );
}

/** Controller reconnects refetch account state without touching execution stores. */
export function onControllerStateChange(
  listener: Parameters<WsTransport["onStateChange"]>[0],
): () => void {
  return getConnectionClients().controller.onStateChange(listener, { replayCurrent: true });
}
