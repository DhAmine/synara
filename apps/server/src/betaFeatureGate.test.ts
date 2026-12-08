// FILE: betaFeatureGate.test.ts
// Purpose: Verify the server host's shared feature policy: saved Inbox recaps ship on every
//          flavor, and Canvas follows the lean build switch, adding no turn context while it is off.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ThreadId } from "@synara/contracts";
import {
  SYNARA_BETA_BUNDLE_ID,
  SYNARA_DESKTOP_BUNDLE_ID_ENV,
  SYNARA_PRODUCTION_BUNDLE_ID,
} from "@synara/shared/desktopIdentity";
import {
  ACCOUNT_INBOX_BETA_FEATURE,
  DESIGN_CANVAS_BETA_FEATURE,
} from "@synara/shared/betaFeatures";
import { LEAN_FEATURES } from "@synara/shared/leanFeatures";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

it.each([
  [SYNARA_PRODUCTION_BUNDLE_ID, true],
  [SYNARA_BETA_BUNDLE_ID, true],
] as const)("allows saved Inbox recaps on the host bundle (%s)", async (bundleId, enabled) => {
  vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, bundleId);
  vi.resetModules();
  const { isServerBetaFeatureEnabled } = await import("./betaFeatureGate");
  expect(isServerBetaFeatureEnabled(ACCOUNT_INBOX_BETA_FEATURE)).toBe(enabled);
});

it.each([SYNARA_PRODUCTION_BUNDLE_ID, SYNARA_BETA_BUNDLE_ID])(
  "ships Canvas on every flavor and adds canvas context to a linked chat when the build enables it (%s)",
  async (bundleId) => {
    vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, bundleId);
    vi.resetModules();
    const { isServerBetaFeatureEnabled } = await import("./betaFeatureGate");
    expect(isServerBetaFeatureEnabled(DESIGN_CANVAS_BETA_FEATURE)).toBe(LEAN_FEATURES.design);
    const directory = await mkdtemp(path.join(tmpdir(), "synara-canvas-gate-"));
    directories.push(directory);
    const threadId = ThreadId.makeUnsafe("linked-chat");
    const { canvasTurnContext } = await import("./canvasTurnContext");
    if (!LEAN_FEATURES.design) {
      expect(await canvasTurnContext(directory, threadId)).toBe("");
      return;
    }
    // A chat linked to a work, as an agent's synara_create_canvas leaves it.
    const { makeCanvasLibraryStore } = await import("./canvasLibraryStore");
    await makeCanvasLibraryStore(directory).create(
      { id: "work", title: "Work" },
      undefined,
      threadId,
    );
    expect(await canvasTurnContext(directory, threadId)).toContain('workId="work"');
  },
);
