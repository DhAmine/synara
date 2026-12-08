import type { ProviderKind, RuntimeMode } from "@synara/contracts";

const AUTO_RUNTIME_MODE_PROVIDERS = new Set<ProviderKind>(["codex", "claudeAgent"]);
/**
 * Providers with a native "apply file edits, ask for everything else" mode.
 * Claude Code maps it to the SDK's `acceptEdits` permission mode. Codex has no
 * equivalent: its workspace-write sandbox also runs commands without asking, so
 * it is not listed and falls back to Supervised like every other provider.
 */
const AUTO_ACCEPT_EDITS_RUNTIME_MODE_PROVIDERS = new Set<ProviderKind>(["claudeAgent"]);

export function providerSupportsAutoRuntimeMode(provider: ProviderKind): boolean {
  return AUTO_RUNTIME_MODE_PROVIDERS.has(provider);
}

export function providerSupportsAutoAcceptEditsRuntimeMode(provider: ProviderKind): boolean {
  return AUTO_ACCEPT_EDITS_RUNTIME_MODE_PROVIDERS.has(provider);
}

/** Whether a provider can run a thread in this mode without widening access. */
export function providerSupportsRuntimeMode(provider: ProviderKind, mode: RuntimeMode): boolean {
  switch (mode) {
    case "auto":
      return providerSupportsAutoRuntimeMode(provider);
    case "auto-accept-edits":
      return providerSupportsAutoAcceptEditsRuntimeMode(provider);
    case "approval-required":
    case "full-access":
      return true;
  }
}

/** Whether the Agent Gateway supports this mode for a delegated target. */
export function providerSupportsDelegatedRuntimeMode(
  provider: ProviderKind,
  mode: RuntimeMode,
): boolean {
  if (provider === "antigravity") return mode === "full-access";
  return providerSupportsRuntimeMode(provider, mode);
}

export function unsupportedAutoRuntimeModeMessage(provider: ProviderKind): string {
  return `Provider "${provider}" does not support Auto runtime mode. Auto is available only for Codex and Claude Code.`;
}

export function unsupportedAutoAcceptEditsRuntimeModeMessage(provider: ProviderKind): string {
  return `Provider "${provider}" does not support Auto-accept edits. It is available only for Claude Code.`;
}

/** Validation message for a mode the provider cannot run, or null when supported. */
export function unsupportedRuntimeModeMessage(
  provider: ProviderKind,
  mode: RuntimeMode,
): string | null {
  if (providerSupportsRuntimeMode(provider, mode)) return null;
  return mode === "auto-accept-edits"
    ? unsupportedAutoAcceptEditsRuntimeModeMessage(provider)
    : unsupportedAutoRuntimeModeMessage(provider);
}

/**
 * Human-readable reason an Auto or Auto-accept-edits model selection is
 * invalid, or null when the selection may run in that mode. Shared by orchestration and automations so
 * both enforce the identical policy.
 */
export function autoRuntimeModeSelectionIssue(input: {
  readonly runtimeMode: RuntimeMode;
  readonly modelSelection: {
    readonly provider: ProviderKind;
    readonly model: string;
    readonly supportsAutoMode?: boolean | undefined;
  };
}): string | null {
  if (input.runtimeMode === "auto-accept-edits") {
    return unsupportedRuntimeModeMessage(input.modelSelection.provider, input.runtimeMode);
  }
  if (input.runtimeMode !== "auto") {
    return null;
  }
  if (!providerSupportsAutoRuntimeMode(input.modelSelection.provider)) {
    return unsupportedAutoRuntimeModeMessage(input.modelSelection.provider);
  }
  if (
    input.modelSelection.provider === "claudeAgent" &&
    input.modelSelection.supportsAutoMode !== true
  ) {
    // Fail closed on an unknown capability: the Claude adapter refuses to
    // start Auto sessions without a confirmed flag, so persisting Auto here
    // would only defer the failure to runtime.
    return input.modelSelection.supportsAutoMode === false
      ? `Claude model "${input.modelSelection.model}" does not support Auto mode.`
      : `Claude model "${input.modelSelection.model}" has not been verified to support Auto mode.`;
  }
  return null;
}

/**
 * Modes form a partial order: Supervised < {Auto-accept edits, Auto} < Full
 * access. Auto-accept edits and Auto widen access in different directions
 * (unreviewed edits vs reviewed commands), so moving between them counts as an
 * escalation either way.
 */
export function runtimeModeEscalatesPrivilege(
  callerRuntimeMode: RuntimeMode,
  targetRuntimeMode: RuntimeMode,
): boolean {
  if (targetRuntimeMode === callerRuntimeMode) return false;
  if (callerRuntimeMode === "full-access") return false;
  return targetRuntimeMode !== "approval-required";
}

/** Falls back to Supervised when the provider cannot run the requested mode. */
export function normalizeRuntimeModeForProvider(
  runtimeMode: RuntimeMode,
  provider: ProviderKind,
): RuntimeMode {
  return providerSupportsRuntimeMode(provider, runtimeMode) ? runtimeMode : "approval-required";
}
