/**
 * Health check for user-configured ACP agents: start the command, complete the
 * ACP `initialize` handshake, and stop before any session exists.
 *
 * @module CustomAcpHealth
 */
import type { ServerProviderStatus } from "@synara/contracts";
import { Effect, Option } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";

import { access } from "node:fs/promises";
import { isAbsolute } from "node:path";

import {
  probeCustomAcpHandshake,
  resolveCustomAcpCommand,
  type CustomAcpRuntimeSettings,
} from "./CustomAcpSupport.ts";

const PROVIDER = "customAcp" as const;
export const CUSTOM_ACP_HEALTH_TIMEOUT_MS = 20_000;

function errorDetail(cause: unknown): string {
  if (cause && typeof cause === "object") {
    const record = cause as Record<string, unknown>;
    for (const key of ["detail", "errorMessage", "message"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return String(cause);
}

function isMissingCommand(detail: string): boolean {
  return /ENOENT|not found|no such file/iu.test(detail);
}

// The shared lookup returns the command unchanged when PATH has no match, so an
// unresolved bare name or an absolute path that does not exist is not installed.
function isCommandMissing(settings: CustomAcpRuntimeSettings): Effect.Effect<boolean> {
  const env = { ...process.env, ...settings.environment };
  const resolved = resolveCustomAcpCommand(settings.binaryPath, { env });
  if (resolved === undefined || !isAbsolute(resolved)) return Effect.succeed(true);
  return Effect.promise(() =>
    access(resolved).then(
      () => false,
      () => true,
    ),
  );
}

export const checkCustomAcpProviderStatus = (input: {
  readonly settings: CustomAcpRuntimeSettings;
  readonly cwd: string;
  readonly timeoutMs?: number;
}): Effect.Effect<ServerProviderStatus, never, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const checkedAt = new Date().toISOString();
    const base = {
      provider: PROVIDER,
      instanceId: PROVIDER,
      driver: PROVIDER,
      checkedAt,
      authStatus: "unknown" as const,
    };
    const command = input.settings.binaryPath?.trim();
    if (!command) {
      return {
        ...base,
        status: "error",
        available: false,
        installed: false,
        message: "No command is set. Enter the command that starts the agent in ACP mode.",
      } satisfies ServerProviderStatus;
    }

    if (yield* isCommandMissing(input.settings)) {
      return {
        ...base,
        status: "error",
        available: false,
        installed: false,
        message: `\`${command}\` was not found. Check the command, or install the agent and make sure it is on PATH.`,
      } satisfies ServerProviderStatus;
    }

    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const outcome = yield* probeCustomAcpHandshake({
      childProcessSpawner,
      settings: input.settings,
      cwd: input.cwd,
    }).pipe(Effect.timeoutOption(input.timeoutMs ?? CUSTOM_ACP_HEALTH_TIMEOUT_MS), Effect.result);

    if (outcome._tag === "Failure") {
      const detail = errorDetail(outcome.failure);
      return {
        ...base,
        status: "error",
        available: false,
        ...(isMissingCommand(detail) ? { installed: false } : {}),
        message: isMissingCommand(detail)
          ? `\`${command}\` was not found. Check the command, or install the agent and make sure it is on PATH.`
          : `\`${command}\` did not complete the ACP handshake: ${detail}`,
      } satisfies ServerProviderStatus;
    }
    if (Option.isNone(outcome.success)) {
      return {
        ...base,
        status: "error",
        available: false,
        message: `\`${command}\` started but did not answer the ACP handshake. Check that the arguments start it in ACP mode.`,
      } satisfies ServerProviderStatus;
    }
    const agent = outcome.success.value;
    return {
      ...base,
      status: "ready",
      available: true,
      ...(agent.agentVersion ? { version: agent.agentVersion } : {}),
      message: agent.agentName
        ? `${agent.agentName} answered the ACP handshake.`
        : "The agent answered the ACP handshake.",
    } satisfies ServerProviderStatus;
  });
