import { describe, expect, it } from "vitest";

import {
  isRuntimeModeMenuValue,
  normalizeRuntimeModeForProvider,
  providerModelSupportsAutoRuntimeMode,
  providerSupportsAutoAcceptEditsRuntimeMode,
  providerSupportsAutoRuntimeMode,
  runtimeModePresentation,
} from "./runtimeMode";

describe("runtime mode provider support", () => {
  it("offers AI-reviewed auto mode to Codex and Claude Code", () => {
    expect(providerSupportsAutoRuntimeMode("codex")).toBe(true);
    expect(providerSupportsAutoRuntimeMode("claudeAgent")).toBe(true);
  });

  it("falls back to supervised mode for providers without auto review", () => {
    expect(normalizeRuntimeModeForProvider("auto", "opencode")).toBe("approval-required");
    expect(normalizeRuntimeModeForProvider("full-access", "opencode")).toBe("full-access");
  });

  it("uses Claude's explicit model and CLI capability signals", () => {
    expect(
      providerModelSupportsAutoRuntimeMode(
        "claudeAgent",
        { slug: "claude-test", name: "Claude Test", supportsAutoMode: false },
        null,
      ),
    ).toBe(false);
    expect(
      providerModelSupportsAutoRuntimeMode(
        "claudeAgent",
        { slug: "claude-test", name: "Claude Test", supportsAutoMode: true },
        {
          provider: "claudeAgent",
          driver: "claudeAgent",
          instanceId: "claudeAgent",
          status: "ready",
          available: true,
          authStatus: "authenticated",
          supportsAutoRuntimeMode: false,
          checkedAt: new Date(0).toISOString(),
        },
      ),
    ).toBe(false);
  });

  it("hides Auto when the installed Codex CLI lacks native review support", () => {
    expect(
      providerModelSupportsAutoRuntimeMode("codex", undefined, {
        provider: "codex",
        driver: "codex",
        instanceId: "codex",
        status: "ready",
        available: true,
        authStatus: "authenticated",
        supportsAutoRuntimeMode: false,
        checkedAt: new Date(0).toISOString(),
      }),
    ).toBe(false);
  });

  it("hides Auto until exact CLI and Claude model capability are known", () => {
    expect(providerModelSupportsAutoRuntimeMode("codex", undefined, null)).toBe(false);
    expect(
      providerModelSupportsAutoRuntimeMode(
        "claudeAgent",
        { slug: "claude-test", name: "Claude Test" },
        {
          provider: "claudeAgent",
          driver: "claudeAgent",
          instanceId: "claudeAgent",
          status: "ready",
          available: true,
          authStatus: "authenticated",
          supportsAutoRuntimeMode: true,
          checkedAt: new Date(0).toISOString(),
        },
      ),
    ).toBe(false);
  });

  it("offers Auto-accept edits in the picker only for Claude Code", () => {
    expect(providerSupportsAutoAcceptEditsRuntimeMode("claudeAgent")).toBe(true);
    expect(providerSupportsAutoAcceptEditsRuntimeMode("codex")).toBe(false);
    expect(providerSupportsAutoAcceptEditsRuntimeMode("opencode")).toBe(false);
    expect(normalizeRuntimeModeForProvider("auto-accept-edits", "codex")).toBe("approval-required");
  });

  it("accepts every runtime mode as a picker value and nothing else", () => {
    for (const mode of ["approval-required", "auto-accept-edits", "auto", "full-access"]) {
      expect(isRuntimeModeMenuValue(mode)).toBe(true);
    }
    expect(isRuntimeModeMenuValue("bypassPermissions")).toBe(false);
    expect(isRuntimeModeMenuValue(null)).toBe(false);
  });

  it("labels Supervised and Auto-accept edits", () => {
    const translate = ((key: string) => key) as Parameters<typeof runtimeModePresentation>[2];
    expect(runtimeModePresentation("approval-required", "codex", translate).label).toBe(
      "settings:runtimeAskLabel",
    );
    expect(runtimeModePresentation("auto-accept-edits", "claudeAgent", translate)).toEqual({
      label: "settings:runtimeAcceptEditsLabel",
      description: "settings:runtimeClaudeAcceptEdits",
    });
    expect(runtimeModePresentation("auto-accept-edits", "opencode", translate).description).toBe(
      "settings:runtimeAcceptEdits",
    );
  });
});
