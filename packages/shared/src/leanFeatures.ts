// FILE: leanFeatures.ts
// Purpose: Build-time switches for the "lean" Synara fork. Each flag hides a feature's UI
//          entry points and routes and removes its agent gateway tools and policy text.
//          Flip a value here and rebuild; nothing else needs editing.
// Layer: Shared feature policy (read by the server, the web app and betaFeatures.ts)
// Exports: LEAN_FEATURES, LEAN_CORE_GATEWAY_TOOLS, isLeanDisabledBetaFeature

/**
 * `SYNARA_LEAN=off` in a Node process (the server, test runs) restores upstream
 * behaviour: every feature on and no tool deferral. It exists so the upstream test
 * suites can be run unchanged; the web bundle never sees it and always uses the
 * values below.
 */
function leanDisabledByEnvironment(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  return env?.SYNARA_LEAN === "off";
}

const LEAN_OFF = leanDisabledByEnvironment();

export const LEAN_FEATURES: {
  readonly hubs: boolean;
  readonly design: boolean;
  readonly tasks: boolean;
  readonly deferGatewayTools: boolean;
} = LEAN_OFF
  ? { hubs: true, design: true, tasks: true, deferGatewayTools: false }
  : {
      /** Hubs (project agents, coordinator/worker hubs, synara_project_* tools). */
      hubs: false,
      /** Synara Design (the design canvas: /canvas routes, canvas panes, synara_*canvas* tools). */
      design: false,
      /** Tasks (the to-do list surface, todo.* RPCs, synara_*todo* tools). Kanban stays. */
      tasks: false,
      /**
       * Lean tool exposure: providers list only LEAN_CORE_GATEWAY_TOOLS up front and find the
       * rest on demand (Pi: SDK "deferred" exposure + tool_search; Claude/Codex:
       * synara_find_tools / synara_call_tool).
       */
      deferGatewayTools: true,
    };

/** Beta-feature keys each lean flag turns off (see betaFeatures.isBetaFeatureEnabled). */
const LEAN_DISABLED_BETA_FEATURES: ReadonlySet<string> = new Set([
  ...(LEAN_FEATURES.hubs ? [] : ["groups"]),
  ...(LEAN_FEATURES.tasks ? [] : ["tasks"]),
  ...(LEAN_FEATURES.design ? [] : ["design-canvas"]),
]);

export function isLeanDisabledBetaFeature(feature: string): boolean {
  return LEAN_DISABLED_BETA_FEATURES.has(feature);
}

/**
 * Gateway tools every provider still sees up front when tools are deferred: the ones the
 * harness policy tells agents to call without searching first.
 */
export const LEAN_CORE_GATEWAY_TOOLS: ReadonlySet<string> = new Set([
  "synara_context",
  "synara_read_thread",
  "synara_set_thread_pull_request",
  "synara_report_automation_result",
  "synara_update_automation_memory",
  "synara_update_plan",
]);
