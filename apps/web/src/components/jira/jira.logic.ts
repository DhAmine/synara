// FILE: jira.logic.ts
// Purpose: Pure rules for the Jira panel: the route's search parameters (filters and the open
//          issue live in the URL so a view stays linkable; the project picked in the header is
//          a persisted setting, so the page reopens on it), the RPC input they produce, the
//          status pill tone per Jira status category, priority ranking, and the prompt a new
//          thread starts with.
// Layer: Jira presentation logic
// Exports: JiraPanelSearch, parseJiraPanelSearch, mergeJiraPanelSearch, jiraSearchInputFrom,
//          resolveJiraProjectKey, countActiveJiraFilters, JIRA_STATUS_CATEGORY_OPTIONS, jiraStatusToneClassName,
//          jiraPriorityRank, buildJiraThreadPrompt, isJiraIssueKey

import type {
  JiraIssueDetail,
  JiraSearchInput,
  JiraStatusCategory,
  JiraStatusFilter,
} from "@synara/contracts";

const ISSUE_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*-\d+$/u;
const PROJECT_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/u;
const MAX_TEXT_LENGTH = 256;

export function isJiraIssueKey(value: string): boolean {
  return value.length <= 64 && ISSUE_KEY_PATTERN.test(value);
}

/**
 * The `/jira` URL. `mine` defaults to on (Orca's "Assigned to me" view); `status` is
 * `category:<new|indeterminate|done>` or `name:<status name>`.
 */
export interface JiraPanelSearch {
  mine?: boolean;
  status?: string;
  q?: string;
  issue?: string;
}

export type JiraPanelSearchPatch = {
  [K in keyof JiraPanelSearch]?: JiraPanelSearch[K] | undefined;
};

export function parseJiraPanelSearch(raw: Record<string, unknown>): JiraPanelSearch {
  const search: JiraPanelSearch = {};
  if (raw.mine === false || raw.mine === "false" || raw.mine === "0") search.mine = false;
  if (typeof raw.status === "string" && parseStatusFilter(raw.status)) search.status = raw.status;
  if (typeof raw.q === "string" && raw.q.length > 0) search.q = raw.q.slice(0, MAX_TEXT_LENGTH);
  if (typeof raw.issue === "string" && isJiraIssueKey(raw.issue)) {
    search.issue = raw.issue.toUpperCase();
  }
  return search;
}

/** Applies a patch; `undefined` drops a key so default values never clutter the URL. */
export function mergeJiraPanelSearch(
  previous: JiraPanelSearch,
  patch: JiraPanelSearchPatch,
): JiraPanelSearch {
  const next: Record<string, unknown> = { ...previous };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
  }
  if (next.mine === true) delete next.mine;
  return next as JiraPanelSearch;
}

const CATEGORY_VALUES: ReadonlySet<string> = new Set(["new", "indeterminate", "done"]);

function parseStatusFilter(value: string): JiraStatusFilter | null {
  if (value.startsWith("category:")) {
    const category = value.slice("category:".length);
    return CATEGORY_VALUES.has(category)
      ? { kind: "category", value: category as JiraStatusCategory }
      : null;
  }
  if (value.startsWith("name:")) {
    const name = value.slice("name:".length).trim();
    return name.length > 0 && name.length <= 128 ? { kind: "name", value: name } : null;
  }
  return null;
}

export function statusFilterValue(filter: JiraStatusFilter): string {
  return `${filter.kind}:${filter.value}`;
}

/**
 * The RPC input; `currentSprint` (the persisted chip) and `projectKey` (the header's persisted
 * project) are settings, not URL parameters.
 */
export function jiraSearchInputFrom(
  search: JiraPanelSearch,
  options: { readonly currentSprint?: boolean; readonly projectKey?: string | null } = {},
): JiraSearchInput {
  const status = search.status ? parseStatusFilter(search.status) : null;
  const text = search.q?.trim();
  const projectKey =
    options.projectKey && PROJECT_KEY_PATTERN.test(options.projectKey) ? options.projectKey : null;
  return {
    assignedToMe: search.mine !== false,
    ...(projectKey ? { projectKey } : {}),
    ...(status ? { status } : {}),
    ...(text ? { text } : {}),
    ...(options.currentSprint ? { currentSprint: true } : {}),
  };
}

/**
 * The stored project, or null (all projects) once the loaded list shows it is gone (deleted,
 * renamed key, another site). A list still loading, failed or empty rules nothing out.
 */
export function resolveJiraProjectKey(
  stored: string | null,
  projects: ReadonlyArray<{ readonly key: string }> | undefined,
): string | null {
  if (!stored || !PROJECT_KEY_PATTERN.test(stored)) return null;
  if (!projects || projects.length === 0) return stored;
  return projects.some((project) => project.key === stored) ? stored : null;
}

/** Filters that narrow the list beyond the default "assigned to me" view (search text aside). */
export function countActiveJiraFilters(search: JiraPanelSearch): number {
  return (search.mine === false ? 1 : 0) + (search.status ? 1 : 0);
}

export const JIRA_STATUS_CATEGORY_OPTIONS: ReadonlyArray<{
  value: Exclude<JiraStatusCategory, "unknown">;
  label: string;
}> = [
  { value: "new", label: "To do" },
  { value: "indeterminate", label: "In progress" },
  { value: "done", label: "Done" },
];

/** The same status tokens the pull request pills use: grey to do, accent in progress, green done. */
export function jiraStatusToneClassName(category: JiraStatusCategory): string {
  switch (category) {
    case "indeterminate":
      return "text-[var(--color-text-accent)]";
    case "done":
      return "text-status-success";
    default:
      return "text-status-neutral";
  }
}

const PRIORITY_RANKS: Record<string, number> = {
  highest: 5,
  blocker: 5,
  critical: 5,
  high: 4,
  major: 4,
  medium: 3,
  low: 2,
  minor: 2,
  lowest: 1,
  trivial: 1,
};

/** 1 (lowest) … 5 (highest) for Jira's default priority names; null for custom ones. */
export function jiraPriorityRank(name: string | null): number | null {
  if (!name) return null;
  return PRIORITY_RANKS[name.trim().toLowerCase()] ?? null;
}

const MAX_PROMPT_DESCRIPTION_LENGTH = 8_000;

/** The composer draft a "Start thread" opens with: key, summary, link, then the description. */
export function buildJiraThreadPrompt(issue: JiraIssueDetail): string {
  const description = issue.descriptionText.trim();
  const clipped =
    description.length > MAX_PROMPT_DESCRIPTION_LENGTH
      ? `${description.slice(0, MAX_PROMPT_DESCRIPTION_LENGTH).trimEnd()}\n\n[Description truncated. Read the rest in Jira.]`
      : description;
  const meta = [
    `Status: ${issue.statusName}`,
    issue.priorityName ? `Priority: ${issue.priorityName}` : null,
    issue.issueTypeName ? `Type: ${issue.issueTypeName}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join(" · ");
  return [
    `Jira ${issue.key}: ${issue.summary}`,
    issue.url,
    meta,
    "",
    clipped.length > 0 ? `Description:\n${clipped}` : "No description in Jira.",
  ].join("\n");
}
