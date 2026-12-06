import { describe, expect, it } from "vitest";

import {
  DESIGN_CANVAS_BETA_FEATURE,
  GROUPS_BETA_FEATURE,
  INLINE_VISUALS_BETA_FEATURE,
  isBetaFeatureEnabled,
} from "./betaFeatures";
import { isLeanDisabledBetaFeature, LEAN_FEATURES } from "./leanFeatures";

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

  it("leaves features it does not own alone", () => {
    expect(isLeanDisabledBetaFeature(INLINE_VISUALS_BETA_FEATURE)).toBe(false);
    expect(isBetaFeatureEnabled(INLINE_VISUALS_BETA_FEATURE, "production")).toBe(true);
  });
});
