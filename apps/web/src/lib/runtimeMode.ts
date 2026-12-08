import { t } from "~/i18n";
import type {
  ProviderKind,
  ProviderModelDescriptor,
  RuntimeMode,
  ServerProviderStatus,
} from "@synara/contracts";
import {
  normalizeRuntimeModeForProvider,
  providerSupportsAutoAcceptEditsRuntimeMode,
  providerSupportsAutoRuntimeMode,
} from "@synara/shared/runtimeMode";

export {
  normalizeRuntimeModeForProvider,
  providerSupportsAutoAcceptEditsRuntimeMode,
  providerSupportsAutoRuntimeMode,
};

/** Narrows a menu radio value to a runtime mode the picker can offer. */
export function isRuntimeModeMenuValue(value: unknown): value is RuntimeMode {
  return (
    value === "approval-required" ||
    value === "auto-accept-edits" ||
    value === "auto" ||
    value === "full-access"
  );
}

export function providerModelSupportsAutoRuntimeMode(
  provider: ProviderKind,
  runtimeModel?: ProviderModelDescriptor,
  providerStatus?: ServerProviderStatus | null,
): boolean {
  if (!providerSupportsAutoRuntimeMode(provider)) {
    return false;
  }
  return (
    providerStatus?.supportsAutoRuntimeMode === true &&
    (provider !== "claudeAgent" || runtimeModel?.supportsAutoMode === true)
  );
}

const RUNTIME_MODE_PRESENTATION_KEYS = {
  "approval-required": {
    label: "settings:runtimeAskLabel",
    description: "settings:runtimeAsk",
  },
  "auto-accept-edits": {
    label: "settings:runtimeAcceptEditsLabel",
    description: "settings:runtimeAcceptEdits",
  },
  auto: {
    label: "settings:runtimeAutoLabel",
    description: "settings:runtimeAuto",
  },
  "full-access": {
    label: "settings:runtimeFullLabel",
    description: "settings:runtimeFull",
  },
} as const satisfies Record<RuntimeMode, { label: string; description: string }>;

/**
 * Where a mode maps onto a provider's own mechanism, say what that provider does. Claude and
 * Codex implement the three modes differently (Claude Code's permission modes vs Codex's
 * sandbox + approval policy); every other provider keeps the generic wording.
 */
const PROVIDER_RUNTIME_MODE_DESCRIPTION_KEYS: Partial<
  Record<ProviderKind, Record<RuntimeMode, string>>
> = {
  claudeAgent: {
    "approval-required": "settings:runtimeClaudeAsk",
    "auto-accept-edits": "settings:runtimeClaudeAcceptEdits",
    auto: "settings:runtimeClaudeAuto",
    "full-access": "settings:runtimeClaudeFull",
  },
  codex: {
    "approval-required": "settings:runtimeCodexAsk",
    "auto-accept-edits": "settings:runtimeAcceptEdits",
    auto: "settings:runtimeCodexAuto",
    "full-access": "settings:runtimeCodexFull",
  },
};

export function runtimeModePresentation(
  mode: RuntimeMode,
  provider: ProviderKind | undefined,
  translate: typeof t = t,
): { readonly label: string; readonly description: string } {
  const presentation = RUNTIME_MODE_PRESENTATION_KEYS[mode];
  const descriptionKey = provider
    ? PROVIDER_RUNTIME_MODE_DESCRIPTION_KEYS[provider]?.[mode]
    : undefined;
  return {
    label: translate(presentation.label),
    description: translate(descriptionKey ?? presentation.description),
  };
}
