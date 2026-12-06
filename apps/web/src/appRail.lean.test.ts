// Lean fork (packages/shared/src/leanFeatures.ts): switched-off features leave the rail.
import { LEAN_FEATURES } from "@synara/shared/leanFeatures";
import { describe, expect, it } from "vitest";

import { isRailItemAvailable } from "./appRail.logic";

const everywhere = { studioAvailable: true, inboxAvailable: true };

describe("lean rail", () => {
  it.skipIf(LEAN_FEATURES.design)("drops Synara Design (canvas)", () => {
    expect(isRailItemAvailable("canvas", everywhere)).toBe(false);
  });
  it.skipIf(LEAN_FEATURES.tasks)("drops Tasks but keeps Kanban", () => {
    expect(isRailItemAvailable("tasks", everywhere)).toBe(false);
    expect(isRailItemAvailable("kanban", everywhere)).toBe(true);
  });
  it("keeps Spaces", () => {
    expect(isRailItemAvailable("spaces", everywhere)).toBe(true);
  });
});
