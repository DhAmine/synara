// FILE: jiraState.ts
// Purpose: The non-secret Jira state kept in `<stateDir>/jira.json`: the site and email the
//          user saved, and which Jira issue each thread is linked to. The API token is not
//          here; it lives in the server secret store. Parsing is forgiving: a missing,
//          corrupt or partly invalid file reads as whatever entries are still valid, so the
//          server always starts.
// Layer: Server integration (pure state helpers)
// Exports: JiraState, EMPTY_JIRA_STATE, parseJiraState, serializeJiraState,
//          withJiraThreadLink, withoutJiraThreadLink

import type { JiraThreadLink, ThreadId } from "@synara/contracts";

export interface JiraState {
  readonly siteUrl: string | null;
  readonly email: string | null;
  readonly links: Readonly<Record<string, Omit<JiraThreadLink, "threadId">>>;
}

export const EMPTY_JIRA_STATE: JiraState = { siteUrl: null, email: null, links: {} };

const ISSUE_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*-\d+$/u;

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function parseJiraState(text: string | null): JiraState {
  if (text === null) return EMPTY_JIRA_STATE;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return EMPTY_JIRA_STATE;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return EMPTY_JIRA_STATE;
  const record = raw as Record<string, unknown>;
  const links: Record<string, Omit<JiraThreadLink, "threadId">> = {};
  const rawLinks = record.links;
  if (typeof rawLinks === "object" && rawLinks !== null && !Array.isArray(rawLinks)) {
    for (const [threadId, value] of Object.entries(rawLinks)) {
      if (typeof value !== "object" || value === null || threadId.trim().length === 0) continue;
      const entry = value as Record<string, unknown>;
      const issueKey = asString(entry.issueKey);
      const siteUrl = asString(entry.siteUrl);
      if (!issueKey || !ISSUE_KEY_PATTERN.test(issueKey) || !siteUrl) continue;
      links[threadId] = {
        issueKey,
        siteUrl,
        summary: typeof entry.summary === "string" ? entry.summary : "",
        linkedAt: asString(entry.linkedAt) ?? new Date(0).toISOString(),
      };
    }
  }
  return { siteUrl: asString(record.siteUrl), email: asString(record.email), links };
}

export function serializeJiraState(state: JiraState): string {
  return `${JSON.stringify({ version: 1, ...state }, null, 2)}\n`;
}

export function withJiraThreadLink(state: JiraState, link: JiraThreadLink): JiraState {
  const { threadId, ...rest } = link;
  return { ...state, links: { ...state.links, [threadId]: rest } };
}

export function withoutJiraThreadLink(state: JiraState, threadId: ThreadId): JiraState {
  if (!(threadId in state.links)) return state;
  const links = { ...state.links };
  delete links[threadId];
  return { ...state, links };
}
