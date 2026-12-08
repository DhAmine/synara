/**
 * Custom ACP support - launches a user-configured Agent Client Protocol agent
 * (for example `gemini --experimental-acp` or `goose acp`) and applies only the
 * configuration the agent itself advertises.
 *
 * @module CustomAcpSupport
 */
import { resolveExecutable } from "@synara/shared/executable";
import {
  type ProviderInteractionMode,
  type ProviderListModelsResult,
  type ProviderModelDescriptor,
  type RuntimeMode,
} from "@synara/contracts";
import { Effect, Layer, Ref, Scope, ServiceMap } from "effect";
import type * as Acp from "@agentclientprotocol/sdk";
import { ChildProcessSpawner } from "effect/unstable/process";

import { buildProviderChildEnvironment } from "../../providerChildEnvironment.ts";
import * as AcpErrors from "./AcpErrors.ts";
import {
  AcpSessionRuntime,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
  type AcpSpawnInput,
} from "./AcpSessionRuntime.ts";
import {
  availableAuthMethodIds,
  findSelectConfig,
  flattenConfigOptions,
} from "./AcpConfigOptions.ts";
import { resolveRequestedAcpSessionModeId } from "./AcpAdapterSessionSupport.ts";

export interface CustomAcpRuntimeSettings {
  readonly binaryPath?: string;
  readonly args?: ReadonlyArray<string>;
  readonly environment?: Readonly<Record<string, string>>;
}

export interface CustomAcpRuntimeInput extends Omit<
  AcpSessionRuntimeOptions,
  "authMethodId" | "resolveAuthMethodId" | "spawn"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly customAcpSettings: CustomAcpRuntimeSettings | null | undefined;
}

export interface CustomAcpConfigErrorContext {
  readonly cause: AcpErrors.AcpError;
  readonly method: "session/set_config_option" | "session/set_mode";
}

/** The model slug used when the agent does not advertise a model selector. */
export const CUSTOM_ACP_DEFAULT_MODEL = "default";
const CUSTOM_ACP_MODEL_CONFIG_ID = "model";

// Same vocabulary the other ACP adapters map Synara's modes onto. A mode is
// only ever chosen from the list the agent advertises.
export const CUSTOM_ACP_SESSION_MODE_ALIASES = {
  plan: ["plan", "architect"],
  implement: ["code", "agent", "default", "chat", "implement"],
  approval: ["ask"],
} as const;

function missingCommandError(): AcpErrors.AcpError {
  return new AcpErrors.AcpRequestError({
    code: -32602,
    errorMessage: "No command is set for this custom ACP agent.",
    data: { detail: "Open Settings and enter the command that starts the agent in ACP mode." },
  });
}

/** Resolves the configured command through the shared executable lookup. */
export function resolveCustomAcpCommand(
  binaryPath: string | null | undefined,
  options: { readonly env?: NodeJS.ProcessEnv; readonly platform?: NodeJS.Platform } = {},
): string | undefined {
  const configured = binaryPath?.trim();
  if (!configured) {
    return undefined;
  }
  return (
    resolveExecutable(configured, {
      platform: options.platform ?? process.platform,
      env: options.env ?? process.env,
    }) ?? configured
  );
}

/** Builds the spawn input. Fails rather than spawning when no command is set. */
export function buildCustomAcpSpawnInput(
  settings: CustomAcpRuntimeSettings | null | undefined,
  cwd: string,
): Effect.Effect<AcpSpawnInput, AcpErrors.AcpError> {
  const childEnvironment = {
    ...process.env,
    ...(settings?.environment ?? {}),
  };
  const command = resolveCustomAcpCommand(settings?.binaryPath, { env: childEnvironment });
  if (command === undefined) {
    return Effect.fail(missingCommandError());
  }
  return Effect.succeed({
    command,
    args: [...(settings?.args ?? [])],
    cwd,
    env: buildProviderChildEnvironment({ provider: "acp", baseEnv: childEnvironment }),
  });
}

/**
 * Synara cannot know how an arbitrary agent signs in, so it never picks an
 * auth method on the user's behalf. The runtime only asks when session setup
 * reports that authentication is required.
 */
export const resolveCustomAcpAuthMethodId = (
  initializeResult: Acp.InitializeResponse,
  command: string | undefined,
): Effect.Effect<string, AcpErrors.AcpError> =>
  Effect.fail(
    new AcpErrors.AcpRequestError({
      code: -32000,
      errorMessage: "The agent needs you to sign in first.",
      data: {
        authMethods: [...availableAuthMethodIds(initializeResult)],
        detail: command
          ? `Run \`${command}\` in a terminal, sign in, then try again.`
          : "Sign in with the agent's own command-line tool, then try again.",
      },
    }),
  );

export const makeCustomAcpRuntime = (
  input: CustomAcpRuntimeInput,
): Effect.Effect<AcpSessionRuntimeShape, AcpErrors.AcpError, Scope.Scope> =>
  Effect.gen(function* () {
    const spawn = yield* buildCustomAcpSpawnInput(input.customAcpSettings, input.cwd);
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...input,
        spawn,
        authPolicy: "on-demand",
        resolveAuthMethodId: (initializeResult) =>
          resolveCustomAcpAuthMethodId(initializeResult, input.customAcpSettings?.binaryPath),
      }).pipe(
        Layer.provide(
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
        ),
      ),
    );
    return ServiceMap.getUnsafe(acpContext, AcpSessionRuntime);
  });

function findModelConfig(options: ReadonlyArray<Acp.SessionConfigOption>) {
  return findSelectConfig(options, { id: CUSTOM_ACP_MODEL_CONFIG_ID, category: "model" });
}

/**
 * Selects the requested model when the agent advertises it. The "default"
 * placeholder, and any model the agent does not list, leaves the agent's own
 * choice in place.
 */
export function applyCustomAcpModelSelection<E>(input: {
  readonly runtime: Pick<AcpSessionRuntimeShape, "getConfigOptions" | "setConfigOption">;
  readonly model: string;
  readonly mapError: (context: CustomAcpConfigErrorContext) => E;
}): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    const model = input.model.trim();
    if (!model || model === CUSTOM_ACP_DEFAULT_MODEL) {
      return;
    }
    const mapError = (cause: AcpErrors.AcpError) =>
      input.mapError({ cause, method: "session/set_config_option" });
    const modelConfig = findModelConfig(
      yield* input.runtime.getConfigOptions.pipe(Effect.mapError(mapError)),
    );
    if (!modelConfig) {
      return;
    }
    const known = flattenConfigOptions(modelConfig.options).some(
      (option) => option.value === model,
    );
    if (!known) {
      return;
    }
    yield* input.runtime.setConfigOption(modelConfig.id, model).pipe(Effect.mapError(mapError));
  });
}

/** Switches to an advertised mode matching Synara's plan/approval mode, if any. */
export function applyCustomAcpInteractionMode<E>(input: {
  readonly runtime: Pick<AcpSessionRuntimeShape, "getModeState" | "setMode">;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly mapError: (context: CustomAcpConfigErrorContext) => E;
}): Effect.Effect<void, E> {
  return Effect.gen(function* () {
    const mapError = (cause: AcpErrors.AcpError) =>
      input.mapError({ cause, method: "session/set_mode" });
    const modeState = yield* input.runtime.getModeState.pipe(Effect.mapError(mapError));
    const requestedModeId = resolveRequestedAcpSessionModeId({
      interactionMode: input.interactionMode,
      runtimeMode: input.runtimeMode,
      modeState,
      aliases: CUSTOM_ACP_SESSION_MODE_ALIASES,
    });
    if (!requestedModeId || requestedModeId === modeState?.currentModeId) {
      return;
    }
    yield* input.runtime.setMode(requestedModeId).pipe(Effect.mapError(mapError));
  });
}

function defaultModelDescriptor(): ProviderModelDescriptor {
  return {
    slug: CUSTOM_ACP_DEFAULT_MODEL,
    name: "Agent default",
    supportedReasoningEfforts: [],
    supportsFastMode: false,
    supportsThinkingToggle: false,
  };
}

/** Lists the agent's advertised models, or a single "Agent default" entry. */
export function discoverCustomAcpModels(
  runtime: Pick<AcpSessionRuntimeShape, "getConfigOptions">,
): Effect.Effect<ProviderListModelsResult, AcpErrors.AcpError> {
  return Effect.gen(function* () {
    const modelConfig = findModelConfig(yield* runtime.getConfigOptions);
    const advertised = modelConfig ? flattenConfigOptions(modelConfig.options) : [];
    const models: ReadonlyArray<ProviderModelDescriptor> =
      advertised.length > 0
        ? advertised.map((model) => ({
            slug: model.value,
            name: model.name,
            ...(model.description ? { description: model.description } : {}),
            supportedReasoningEfforts: [],
            supportsFastMode: false,
            supportsThinkingToggle: false,
          }))
        : [defaultModelDescriptor()];
    return { models, source: "custom-acp", cached: false } satisfies ProviderListModelsResult;
  });
}

export interface CustomAcpHandshakeResult {
  readonly agentName?: string;
  readonly agentVersion?: string;
}

/**
 * Starts the agent, completes the ACP `initialize` handshake, and stops before
 * any session is created. Used by the health check.
 */
export const probeCustomAcpHandshake = (input: {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly settings: CustomAcpRuntimeSettings;
  readonly cwd: string;
}): Effect.Effect<CustomAcpHandshakeResult, AcpErrors.AcpError> =>
  Effect.gen(function* () {
    const captured = yield* Ref.make<CustomAcpHandshakeResult | undefined>(undefined);
    const spawn = yield* buildCustomAcpSpawnInput(input.settings, input.cwd);
    const attempt = Effect.scoped(
      Effect.gen(function* () {
        const runtimeContext = yield* Layer.build(
          AcpSessionRuntime.layer({
            spawn,
            cwd: input.cwd,
            clientInfo: { name: "synara-health", version: "0.0.0" },
            authPolicy: "on-demand",
            validateInitializeResult: (initializeResult) =>
              Ref.set(captured, {
                ...(initializeResult.agentInfo?.name
                  ? { agentName: initializeResult.agentInfo.name }
                  : {}),
                ...(initializeResult.agentInfo?.version
                  ? { agentVersion: initializeResult.agentInfo.version }
                  : {}),
              }).pipe(
                // Stop here on purpose: the health check must not open a session.
                Effect.andThen(
                  Effect.fail(
                    new AcpErrors.AcpRequestError({
                      code: -32603,
                      errorMessage: "Health check stopped after initialize.",
                    }),
                  ),
                ),
              ),
          }).pipe(
            Layer.provide(
              Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
            ),
          ),
        );
        const runtime = ServiceMap.getUnsafe(runtimeContext, AcpSessionRuntime);
        yield* runtime.start();
      }),
    );
    const exit = yield* Effect.exit(attempt);
    const result = yield* Ref.get(captured);
    if (result !== undefined) {
      return result;
    }
    if (exit._tag === "Failure") {
      return yield* Effect.failCause(exit.cause);
    }
    return {};
  });
