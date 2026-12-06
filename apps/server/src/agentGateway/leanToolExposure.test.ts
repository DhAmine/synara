// Lean fork checks (packages/shared/src/leanFeatures.ts). Skipped under SYNARA_LEAN=off,
// which restores upstream behaviour for the unchanged upstream suites.
import { assert, describe, it } from "@effect/vitest";
import { LEAN_FEATURES } from "@synara/shared/leanFeatures";

import { CODEX_DEFAULT_MODE_DEVELOPER_INSTRUCTIONS } from "../codexAppServerManager.ts";
import { buildEmbeddedClaudeSystemPromptAppend } from "../provider/Layers/ClaudeAdapter.ts";
import { isSynaraGatewayToolName } from "./computerToolPermission.ts";
import {
  renderSynaraHarnessPolicy,
  takeSynaraHarnessPolicyForProviderSession,
} from "./harnessPolicy.ts";
import {
  advertisesToolFallback,
  CALL_TOOL_TOOL_NAME,
  defersGatewayCatalog,
  FIND_TOOLS_TOOL_NAME,
  gatewayToolDiscoveryFor,
  isCoreGatewayTool,
  matchToolsForQuery,
} from "./toolFallback.ts";

describe.skipIf(!LEAN_FEATURES.deferGatewayTools)("lean tool exposure", () => {
  it("defers the catalog for Codex and Claude only; Pi defers inside its SDK", () => {
    assert.isTrue(defersGatewayCatalog("codex"));
    assert.isTrue(defersGatewayCatalog("claudeAgent"));
    assert.isFalse(defersGatewayCatalog("pi"));
    assert.isFalse(defersGatewayCatalog("antigravity"));
    assert.isTrue(advertisesToolFallback("codex"));
    assert.isTrue(advertisesToolFallback("claudeAgent"));
    assert.isTrue(advertisesToolFallback("antigravity"));
    assert.equal(gatewayToolDiscoveryFor("pi"), "tool_search");
    assert.equal(gatewayToolDiscoveryFor("codex"), "find-call");
    assert.equal(gatewayToolDiscoveryFor("claudeAgent"), "find-call");
    assert.isUndefined(gatewayToolDiscoveryFor("cursor"));
  });

  it("keeps the automation-turn, PR-link and Computer tools in the core set", () => {
    for (const name of [
      "synara_context",
      "synara_set_thread_pull_request",
      "synara_report_automation_result",
      "synara_update_automation_memory",
      "synara_update_plan",
      "computer_click",
    ]) {
      assert.isTrue(isCoreGatewayTool(name), name);
    }
    for (const name of ["synara_create_threads", "browser_run", "synara_show_visual"]) {
      assert.isFalse(isCoreGatewayTool(name), name);
    }
  });

  it("auto-approves the find-and-call pair like the rest of the gateway", () => {
    for (const name of [FIND_TOOLS_TOOL_NAME, CALL_TOOL_TOOL_NAME]) {
      assert.isTrue(isSynaraGatewayToolName(name), name);
      assert.isTrue(isSynaraGatewayToolName(`mcp__synara__${name}`), name);
    }
  });

  it("tells each provider how to reach deferred tools", () => {
    const codexState = {};
    const codex = takeSynaraHarnessPolicyForProviderSession(codexState, {
      provider: "codex",
      scopedGatewayConnectionAvailable: true,
    });
    assert.include(codex ?? "", FIND_TOOLS_TOOL_NAME);
    assert.include(codex ?? "", CALL_TOOL_TOOL_NAME);
    const pi = takeSynaraHarnessPolicyForProviderSession(
      {},
      { provider: "pi", scopedGatewayConnectionAvailable: true },
    );
    assert.include(pi ?? "", "tool_search");
    assert.notInclude(pi ?? "", FIND_TOOLS_TOOL_NAME);
    for (const enableComputerControl of [false, true]) {
      const claude = buildEmbeddedClaudeSystemPromptAppend(true, enableComputerControl);
      assert.include(claude, FIND_TOOLS_TOOL_NAME);
      assert.include(claude, CALL_TOOL_TOOL_NAME);
    }
    assert.include(CODEX_DEFAULT_MODE_DEVELOPER_INSTRUCTIONS, FIND_TOOLS_TOOL_NAME);
    const plain = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    assert.notInclude(plain, "tool_search");
    assert.notInclude(plain, FIND_TOOLS_TOOL_NAME);
  });

  it("finds a tool from a loose query when no tool holds every word", () => {
    const definitions = [
      { name: "synara_create_threads", description: "Create an exact batch.", inputSchema: {} },
      { name: "browser_screenshot", description: "Capture the page.", inputSchema: {} },
    ];
    assert.deepEqual(
      matchToolsForQuery(definitions, "take a browser screenshot please").map((d) => d.name),
      ["browser_screenshot"],
    );
  });
});

describe.skipIf(LEAN_FEATURES.hubs)("lean: Hubs switched off", () => {
  it("drops the hub policy lines", () => {
    const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    assert.notInclude(policy, "Hub roles");
    assert.notInclude(policy, "Hub retries");
  });
});
