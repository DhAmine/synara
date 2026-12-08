import { describe, expect, it } from "vitest";

import type { ProviderKind } from "@synara/contracts";

import {
  autoRuntimeModeSelectionIssue,
  normalizeRuntimeModeForProvider,
  providerSupportsDelegatedRuntimeMode,
  providerSupportsRuntimeMode,
  providerSupportsAutoRuntimeMode,
  runtimeModeEscalatesPrivilege,
} from "./runtimeMode";

const ALL_PROVIDERS: ReadonlyArray<ProviderKind> = [
  "codex",
  "claudeAgent",
  "cursor",
  "devin",
  "antigravity",
  "grok",
  "droid",
  "opencode",
  "omp",
  "pi",
  "customAcp",
];

describe("runtime mode compatibility", () => {
  it("limits Auto to providers with a native reviewer", () => {
    expect(providerSupportsAutoRuntimeMode("codex")).toBe(true);
    expect(providerSupportsAutoRuntimeMode("claudeAgent")).toBe(true);
    expect(providerSupportsAutoRuntimeMode("opencode")).toBe(false);
    expect(providerSupportsAutoRuntimeMode("cursor")).toBe(false);
  });

  it("keeps a custom ACP agent to Supervised and Full access", () => {
    expect(providerSupportsRuntimeMode("customAcp", "auto")).toBe(false);
    expect(providerSupportsRuntimeMode("customAcp", "auto-accept-edits")).toBe(false);
    expect(normalizeRuntimeModeForProvider("auto-accept-edits", "customAcp")).toBe(
      "approval-required",
    );
    expect(normalizeRuntimeModeForProvider("auto", "customAcp")).toBe("approval-required");
  });

  it("normalizes only unsupported Auto selections", () => {
    expect(normalizeRuntimeModeForProvider("auto", "opencode")).toBe("approval-required");
    expect(normalizeRuntimeModeForProvider("approval-required", "opencode")).toBe(
      "approval-required",
    );
    expect(normalizeRuntimeModeForProvider("full-access", "opencode")).toBe("full-access");
  });

  it("treats Auto as more privileged than Supervised but less privileged than Full access", () => {
    expect(runtimeModeEscalatesPrivilege("approval-required", "auto")).toBe(true);
    expect(runtimeModeEscalatesPrivilege("auto", "full-access")).toBe(true);
    expect(runtimeModeEscalatesPrivilege("auto", "approval-required")).toBe(false);
  });

  it("offers Auto-accept edits only to Claude Code and falls back to Supervised elsewhere", () => {
    for (const provider of ALL_PROVIDERS) {
      const supported = provider === "claudeAgent";
      expect(providerSupportsRuntimeMode(provider, "auto-accept-edits")).toBe(supported);
      expect(normalizeRuntimeModeForProvider("auto-accept-edits", provider)).toBe(
        supported ? "auto-accept-edits" : "approval-required",
      );
      // Supervised and Full access stay available everywhere.
      expect(providerSupportsRuntimeMode(provider, "approval-required")).toBe(true);
      expect(providerSupportsRuntimeMode(provider, "full-access")).toBe(true);
    }
    expect(providerSupportsDelegatedRuntimeMode("claudeAgent", "auto-accept-edits")).toBe(true);
    expect(providerSupportsDelegatedRuntimeMode("codex", "auto-accept-edits")).toBe(false);
    expect(providerSupportsDelegatedRuntimeMode("antigravity", "auto-accept-edits")).toBe(false);
  });

  it("rejects Auto-accept edits selections for providers without it", () => {
    expect(
      autoRuntimeModeSelectionIssue({
        runtimeMode: "auto-accept-edits",
        modelSelection: { provider: "claudeAgent", model: "claude-sonnet" },
      }),
    ).toBeNull();
    expect(
      autoRuntimeModeSelectionIssue({
        runtimeMode: "auto-accept-edits",
        modelSelection: { provider: "codex", model: "gpt" },
      }),
    ).toMatch(/Auto-accept edits/);
  });

  it("orders Auto-accept edits between Supervised and Full access, apart from Auto", () => {
    expect(runtimeModeEscalatesPrivilege("approval-required", "auto-accept-edits")).toBe(true);
    expect(runtimeModeEscalatesPrivilege("auto-accept-edits", "approval-required")).toBe(false);
    expect(runtimeModeEscalatesPrivilege("auto-accept-edits", "auto-accept-edits")).toBe(false);
    expect(runtimeModeEscalatesPrivilege("auto-accept-edits", "full-access")).toBe(true);
    expect(runtimeModeEscalatesPrivilege("full-access", "auto-accept-edits")).toBe(false);
    // Neither widening direction covers the other.
    expect(runtimeModeEscalatesPrivilege("auto", "auto-accept-edits")).toBe(true);
    expect(runtimeModeEscalatesPrivilege("auto-accept-edits", "auto")).toBe(true);
  });
});
