// FILE: navigation.test.ts
// Purpose: Every settings search entry points at a real section.
// Layer: Web settings navigation tests.

import { describe, expect, it } from "vitest";

import { SETTINGS_SECTION_IDS } from "~/settingsNavigation";
import { SETTINGS_SEARCH_ENTRIES } from "~/settingsSearchIndex";

describe("settings search index", () => {
  it("keeps every search entry on a real section", () => {
    for (const entry of SETTINGS_SEARCH_ENTRIES) {
      expect(SETTINGS_SECTION_IDS).toContain(entry.section);
    }
  });
});
