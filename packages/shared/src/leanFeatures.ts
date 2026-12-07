// FILE: leanFeatures.ts
// Purpose: Build-time switches for the "lean" Synara fork. Each flag hides a feature's UI
//          entry points and routes and removes its agent gateway tools and policy text.
//          Flip a value here and rebuild; nothing else needs editing.
// Layer: Shared feature policy (read by the server, the web app and betaFeatures.ts)
// Exports: LEAN_FEATURES, LEAN_CORE_GATEWAY_TOOLS, isLeanDisabledBetaFeature,
//          resolveThreadBareMode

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
  readonly bareMode: boolean;
  readonly jira: boolean;
} = LEAN_OFF
  ? { hubs: true, design: true, tasks: true, deferGatewayTools: false, bareMode: false, jira: true }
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
      /**
       * Bare mode is available: a per-thread toggle (plus an app-wide default in Settings)
       * runs that thread's agent with none of Synara's gateway tools, MCP servers or harness
       * policy text, like the stock CLI. When false the controls are hidden and every
       * thread resolves to non-bare.
       *
       * A change applies at the thread's next session start: before its next turn the server
       * restarts the provider session (keeping the resume cursor), and while a turn is live
       * the restart waits for that turn to end. Changing the default affects only threads
       * without their own choice; drafts sent from the composer record the value they had.
       */
      bareMode: true,
      /** Jira Cloud panel (/jira, its rail entry, Settings → Jira, the thread header chip). */
      jira: true,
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

/** The thread facts that decide whether it follows the app-wide bare-mode default. */
export interface BareModeThreadFacts {
  /** The thread's own choice; null/undefined follows the app-wide default. */
  readonly bareMode?: boolean | null | undefined;
  readonly creationSource?: string | null | undefined;
  readonly subagentAgentId?: string | null | undefined;
}

/**
 * Whether a thread's agent runs bare (no Synara gateway tools, MCP servers or harness
 * policy). The thread's explicit choice wins. Otherwise ordinary user chats follow the
 * app-wide default, while threads Synara or an agent created for its own work
 * (gateway/MCP-created, provider-native subagents, automation runs) never inherit it:
 * they rely on synara_* tools to report back, so only an explicit per-thread choice
 * strips them.
 */
export function resolveThreadBareMode(
  thread: BareModeThreadFacts,
  defaultBareMode: boolean,
): boolean {
  if (!LEAN_FEATURES.bareMode) return false;
  if (typeof thread.bareMode === "boolean") return thread.bareMode;
  const internal =
    (thread.creationSource !== null && thread.creationSource !== undefined) ||
    (thread.subagentAgentId !== null && thread.subagentAgentId !== undefined);
  return defaultBareMode && !internal;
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
