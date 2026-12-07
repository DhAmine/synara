import { describe, expect, it } from "vitest";

import {
  DESIGN_CANVAS_BETA_FEATURE,
  GROUPS_BETA_FEATURE,
  INLINE_VISUALS_BETA_FEATURE,
  isBetaFeatureEnabled,
} from "./betaFeatures";
import { isLeanDisabledBetaFeature, LEAN_FEATURES, resolveThreadBareMode } from "./leanFeatures";

const FLAVORS = ["production", "beta", "development", "unknown"] as const;

describe("lean feature switches", () => {
  it("turns each switched-off feature off on every flavor", () => {
    const cases = [
      [LEAN_FEATURES.hubs, GROUPS_BETA_FEATURE],
      [LEAN_FEATURES.tasks, "tasks"],
      [LEAN_FEATURES.design, DESIGN_CANVAS_BETA_FEATURE],
    ] as const;
    for (const [on, feature] of cases) {
      expect(isLeanDisabledBetaFeature(feature)).toBe(!on);
      for (const flavor of FLAVORS) {
        if (!on) expect(isBetaFeatureEnabled(feature, flavor)).toBe(false);
      }
    }
  });

  it("offers bare mode in the lean build only", () => {
    expect(LEAN_FEATURES.bareMode).toBe(process.env.SYNARA_LEAN !== "off");
  });

  it.runIf(LEAN_FEATURES.bareMode)("resolves a thread's bare mode", () => {
    // The thread's own choice wins over the default either way.
    expect(resolveThreadBareMode({ bareMode: true }, false)).toBe(true);
    expect(resolveThreadBareMode({ bareMode: false }, true)).toBe(false);
    // No choice: user chats follow the default.
    expect(resolveThreadBareMode({ bareMode: null }, true)).toBe(true);
    expect(resolveThreadBareMode({}, false)).toBe(false);
    // Threads Synara or an agent created never inherit it.
    expect(resolveThreadBareMode({ creationSource: "synara_mcp" }, true)).toBe(false);
    expect(resolveThreadBareMode({ creationSource: "automation_run" }, true)).toBe(false);
    expect(resolveThreadBareMode({ subagentAgentId: "agent-1" }, true)).toBe(false);
    expect(resolveThreadBareMode({ creationSource: "synara_mcp", bareMode: true }, false)).toBe(
      true,
    );
  });

  it.runIf(!LEAN_FEATURES.bareMode)("never resolves bare when the feature is off", () => {
    expect(resolveThreadBareMode({ bareMode: true }, true)).toBe(false);
  });

  it("leaves features it does not own alone", () => {
    expect(isLeanDisabledBetaFeature(INLINE_VISUALS_BETA_FEATURE)).toBe(false);
    expect(isBetaFeatureEnabled(INLINE_VISUALS_BETA_FEATURE, "production")).toBe(true);
  });
});
