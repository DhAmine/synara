// FILE: jiraClient.ts
// Purpose: Jira Cloud REST v3 access for the Jira panel: the JQL the panel's filters build,
//          Atlassian Document Format to plain text, and a small client over an injected
//          `fetch` that maps failures to typed JiraErrors. Nothing here reads or stores
//          credentials; the service hands them in per call. The token and the Authorization
//          header never appear in an error.
// Layer: Server integration (pure helpers + HTTP client)
// Exports: JiraError, normalizeJiraSiteUrl, escapeJqlString, buildJiraJql, adfToPlainText,
//          jiraIssueUrl, makeJiraClient, JiraClient, JiraCredentials, JiraFetch

import type {
  JiraIssueDetail,
  JiraIssueSummary,
  JiraProject,
  JiraSearchInput,
  JiraSearchResult,
  JiraStatusCategory,
  JiraTestConnectionResult,
  JiraTransition,
} from "@synara/contracts";
import { Effect, Schema } from "effect";

export const JiraErrorReason = Schema.Literals([
  "not-configured",
  "auth",
  "network",
  "not-found",
  "request",
]);
export type JiraErrorReason = typeof JiraErrorReason.Type;

/** A Jira call failed. `message` is safe to show: it never carries credentials. */
export class JiraError extends Schema.TaggedErrorClass<JiraError>()("JiraError", {
  reason: JiraErrorReason,
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export interface JiraCredentials {
  /** An https origin, as {@link normalizeJiraSiteUrl} returns it. */
  readonly siteUrl: string;
  readonly email: string;
  readonly apiToken: string;
}

export type JiraFetch = (input: string, init: RequestInit) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 20_000;
const SEARCH_PAGE_SIZE = 50;
const PROJECT_PAGE_SIZE = 100;
const PROJECT_PAGE_LIMIT = 5;
/** Search with no filter at all still needs a bound: Jira rejects unbounded JQL. */
export const JIRA_DEFAULT_JQL_BOUND = "updated >= -30d";

const SEARCH_FIELDS = [
  "summary",
  "status",
  "priority",
  "issuetype",
  "assignee",
  "project",
  "updated",
] as const;
const DETAIL_FIELDS = [...SEARCH_FIELDS, "reporter", "created", "description"] as const;

/** Jira's fixed status category ids, which JQL accepts on every site whatever its language. */
const STATUS_CATEGORY_IDS: Record<Exclude<JiraStatusCategory, "unknown">, number> = {
  new: 2,
  indeterminate: 4,
  done: 3,
};

// ── Pure helpers ────────────────────────────────────────────────────────────

/**
 * The site's https origin (`acme.atlassian.net` → `https://acme.atlassian.net`), or null for
 * anything that is not a plain https host. Paths, queries and credentials in the URL are
 * dropped so the token is only ever sent to the origin the user named.
 */
export function normalizeJiraSiteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname.length === 0) return null;
  return url.origin;
}

/** Quotes a value for a JQL string literal. */
export function escapeJqlString(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

/** JQL for the panel's filters, newest update first. */
export function buildJiraJql(input: JiraSearchInput): string {
  const clauses: string[] = [];
  if (input.assignedToMe) clauses.push("assignee = currentUser()");
  if (input.projectKey) clauses.push(`project = ${escapeJqlString(input.projectKey)}`);
  if (input.status) {
    if (input.status.kind === "category") {
      if (input.status.value !== "unknown") {
        clauses.push(`statusCategory = ${STATUS_CATEGORY_IDS[input.status.value]}`);
      }
    } else {
      clauses.push(`status = ${escapeJqlString(input.status.value)}`);
    }
  }
  const text = input.text?.trim();
  if (text) clauses.push(`text ~ ${escapeJqlString(text)}`);
  if (clauses.length === 0) clauses.push(JIRA_DEFAULT_JQL_BOUND);
  return `${clauses.join(" AND ")} ORDER BY updated DESC`;
}

export function jiraIssueUrl(siteUrl: string, issueKey: string): string {
  return `${siteUrl}/browse/${encodeURIComponent(issueKey)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asArray(value: unknown): ReadonlyArray<unknown> {
  return Array.isArray(value) ? value : [];
}

const BLOCK_NODE_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "panel",
  "rule",
  "bulletList",
  "orderedList",
  "table",
  "mediaSingle",
  "mediaGroup",
  "expand",
  "nestedExpand",
  "decisionList",
  "taskList",
]);

function adfChildren(node: Record<string, unknown>): string {
  return asArray(node.content)
    .map((child) => adfNodeText(child))
    .join("");
}

function adfBlockChildren(node: Record<string, unknown>): string {
  return asArray(node.content)
    .map((child) => adfNodeText(child).replace(/\n+$/u, ""))
    .filter((text) => text.length > 0)
    .join("\n");
}

function prefixLines(text: string, prefix: string, continuation: string): string {
  return text
    .split("\n")
    .map((line, index) => (index === 0 ? prefix : continuation) + line)
    .join("\n");
}

function adfNodeText(value: unknown): string {
  const node = asRecord(value);
  if (!node) return "";
  const attrs = asRecord(node.attrs) ?? {};
  switch (node.type) {
    case "text":
      return asString(node.text) ?? "";
    case "hardBreak":
      return "\n";
    case "mention":
      return asString(attrs.text) ?? "";
    case "emoji":
      return asString(attrs.text) ?? asString(attrs.shortName) ?? "";
    case "date": {
      const timestamp = Number(asString(attrs.timestamp));
      return Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : "";
    }
    case "status":
      return asString(attrs.text) ?? "";
    case "inlineCard":
    case "blockCard":
    case "embedCard":
      return asString(attrs.url) ?? "";
    case "rule":
      return "---\n\n";
    case "codeBlock":
      return `\`\`\`\n${adfChildren(node)}\n\`\`\`\n\n`;
    case "blockquote":
      return `${prefixLines(adfBlockChildren(node), "> ", "> ")}\n\n`;
    case "bulletList":
      return `${asArray(node.content)
        .map((item) => prefixLines(adfBlockChildren(asRecord(item) ?? {}), "- ", "  "))
        .join("\n")}\n\n`;
    case "orderedList": {
      const start = typeof attrs.order === "number" ? attrs.order : 1;
      return `${asArray(node.content)
        .map((item, index) =>
          prefixLines(adfBlockChildren(asRecord(item) ?? {}), `${start + index}. `, "   "),
        )
        .join("\n")}\n\n`;
    }
    case "taskList":
      return `${asArray(node.content)
        .map((item) => {
          const record = asRecord(item) ?? {};
          const done = asRecord(record.attrs)?.state === "DONE";
          return `${done ? "[x]" : "[ ]"} ${adfChildren(record)}`;
        })
        .join("\n")}\n\n`;
    case "table":
      return `${asArray(node.content)
        .map((row) =>
          asArray(asRecord(row)?.content)
            .map((cell) => adfBlockChildren(asRecord(cell) ?? {}).replace(/\n/gu, " "))
            .join(" | "),
        )
        .join("\n")}\n\n`;
    default: {
      const text = adfChildren(node);
      return typeof node.type === "string" && BLOCK_NODE_TYPES.has(node.type) && text.length > 0
        ? `${text}\n\n`
        : text;
    }
  }
}

/**
 * Atlassian Document Format (v3 rich text) to readable plain text: paragraphs separated by a
 * blank line, lists as `-`/`1.` items, code fenced, mentions and links as their text. A plain
 * string (v2 payloads) passes through; anything unreadable becomes "".
 */
export function adfToPlainText(document: unknown): string {
  if (typeof document === "string") return document.trim();
  return adfNodeText(document)
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function statusCategoryOf(value: unknown): JiraStatusCategory {
  const key = asString(asRecord(value)?.key);
  return key === "new" || key === "indeterminate" || key === "done" ? key : "unknown";
}

function displayName(value: unknown): string | null {
  return asString(asRecord(value)?.displayName);
}

function issueSummaryFrom(siteUrl: string, raw: unknown): JiraIssueSummary | null {
  const issue = asRecord(raw);
  const key = asString(issue?.key);
  if (!issue || !key) return null;
  const fields = asRecord(issue.fields) ?? {};
  const status = asRecord(fields.status);
  return {
    key,
    summary: asString(fields.summary) ?? "",
    statusName: asString(status?.name) ?? "Unknown",
    statusCategory: statusCategoryOf(status?.statusCategory),
    priorityName: asString(asRecord(fields.priority)?.name),
    issueTypeName: asString(asRecord(fields.issuetype)?.name),
    assigneeName: displayName(fields.assignee),
    projectKey: asString(asRecord(fields.project)?.key),
    updatedAt: asString(fields.updated),
    url: jiraIssueUrl(siteUrl, key),
  };
}

function issueDetailFrom(siteUrl: string, raw: unknown): JiraIssueDetail | null {
  const summary = issueSummaryFrom(siteUrl, raw);
  if (!summary) return null;
  const fields = asRecord(asRecord(raw)?.fields) ?? {};
  return {
    ...summary,
    reporterName: displayName(fields.reporter),
    createdAt: asString(fields.created),
    descriptionText: adfToPlainText(fields.description),
  };
}

/** Jira's own explanation of a failed request, without echoing anything we sent. */
function jiraErrorDetail(body: unknown): string | null {
  const record = asRecord(body);
  if (!record) return null;
  const messages = asArray(record.errorMessages).filter(
    (entry): entry is string => typeof entry === "string",
  );
  const fieldErrors = Object.values(asRecord(record.errors) ?? {}).filter(
    (entry): entry is string => typeof entry === "string",
  );
  const all = [...messages, ...fieldErrors].map((entry) => entry.trim()).filter(Boolean);
  return all.length > 0 ? all.join(" ").slice(0, 500) : null;
}

/** Maps an HTTP failure to the error the panel shows. */
export function jiraErrorFromResponse(status: number, body: unknown): JiraError {
  if (status === 401 || status === 403) {
    return new JiraError({
      reason: "auth",
      status,
      message:
        status === 401
          ? "Jira rejected the saved email and API token. Check them in Settings → Jira."
          : "This Jira account is not allowed to do that. Check the API token's account in Settings → Jira.",
    });
  }
  const detail = jiraErrorDetail(body);
  if (status === 404) {
    return new JiraError({
      reason: "not-found",
      status,
      message: detail ?? "Jira could not find that item.",
    });
  }
  return new JiraError({
    reason: "request",
    status,
    message: detail ? `Jira returned ${status}: ${detail}` : `Jira returned ${status}.`,
  });
}

// ── Client ──────────────────────────────────────────────────────────────────

export interface JiraClient {
  readonly myself: () => Effect.Effect<JiraTestConnectionResult, JiraError>;
  readonly listProjects: () => Effect.Effect<ReadonlyArray<JiraProject>, JiraError>;
  readonly search: (input: JiraSearchInput) => Effect.Effect<JiraSearchResult, JiraError>;
  readonly getIssue: (issueKey: string) => Effect.Effect<JiraIssueDetail, JiraError>;
  readonly listTransitions: (
    issueKey: string,
  ) => Effect.Effect<ReadonlyArray<JiraTransition>, JiraError>;
  readonly transition: (issueKey: string, transitionId: string) => Effect.Effect<void, JiraError>;
}

interface JiraResponse {
  readonly status: number;
  readonly body: unknown;
}

function issuePath(issueKey: string): string {
  return `/rest/api/3/issue/${encodeURIComponent(issueKey)}`;
}

export function makeJiraClient(
  credentials: JiraCredentials,
  options: { readonly fetch?: JiraFetch; readonly timeoutMs?: number } = {},
): JiraClient {
  const fetchImpl: JiraFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const authorization = `Basic ${Buffer.from(
    `${credentials.email}:${credentials.apiToken}`,
    "utf8",
  ).toString("base64")}`;
  const siteHost = new URL(credentials.siteUrl).host;

  /** Any status: callers decide which ones are failures (search falls back on 404/410). */
  const send = (
    path: string,
    init: { readonly method?: "GET" | "POST"; readonly body?: unknown } = {},
  ): Effect.Effect<JiraResponse, JiraError> =>
    Effect.tryPromise({
      try: async () => {
        const response = await fetchImpl(`${credentials.siteUrl}${path}`, {
          method: init.method ?? "GET",
          headers: {
            Accept: "application/json",
            Authorization: authorization,
            ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        const text = await response.text();
        let body: unknown = null;
        if (text.length > 0) {
          try {
            body = JSON.parse(text);
          } catch {
            body = null;
          }
        }
        return { status: response.status, body };
      },
      catch: (cause) =>
        new JiraError({
          reason: "network",
          message:
            cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError")
              ? `Jira at ${siteHost} did not answer in time.`
              : `Could not reach Jira at ${siteHost}. Check the site URL and your connection.`,
        }),
    });

  const request = (
    path: string,
    init: { readonly method?: "GET" | "POST"; readonly body?: unknown } = {},
  ): Effect.Effect<unknown, JiraError> =>
    send(path, init).pipe(
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response.body)
          : Effect.fail(jiraErrorFromResponse(response.status, response.body)),
      ),
    );

  const mapIssues = (raw: unknown): JiraIssueSummary[] =>
    asArray(raw).flatMap((entry) => {
      const issue = issueSummaryFrom(credentials.siteUrl, entry);
      return issue ? [issue] : [];
    });

  const search: JiraClient["search"] = (input) =>
    Effect.gen(function* () {
      const jql = buildJiraJql(input);
      const enhanced = yield* send("/rest/api/3/search/jql", {
        method: "POST",
        body: { jql, maxResults: SEARCH_PAGE_SIZE, fields: SEARCH_FIELDS },
      });
      if (enhanced.status >= 200 && enhanced.status < 300) {
        const body = asRecord(enhanced.body) ?? {};
        const issues = mapIssues(body.issues);
        const truncated =
          body.isLast === false ||
          (body.isLast === undefined && asString(body.nextPageToken) !== null);
        return { issues, truncated };
      }
      // Sites without the enhanced search endpoint: the classic one. A 400 is a JQL problem
      // to show, not a reason to retry elsewhere.
      if (enhanced.status !== 404 && enhanced.status !== 410) {
        return yield* jiraErrorFromResponse(enhanced.status, enhanced.body);
      }
      const params = new URLSearchParams({
        jql,
        maxResults: String(SEARCH_PAGE_SIZE),
        fields: SEARCH_FIELDS.join(","),
      });
      const legacy = asRecord(yield* request(`/rest/api/3/search?${params.toString()}`)) ?? {};
      const issues = mapIssues(legacy.issues);
      const total = typeof legacy.total === "number" ? legacy.total : issues.length;
      return { issues, truncated: total > issues.length };
    });

  const getIssue: JiraClient["getIssue"] = (issueKey) =>
    request(`${issuePath(issueKey)}?fields=${DETAIL_FIELDS.join(",")}`).pipe(
      Effect.flatMap((body) => {
        const detail = issueDetailFrom(credentials.siteUrl, body);
        return detail
          ? Effect.succeed(detail)
          : Effect.fail(
              new JiraError({
                reason: "request",
                message: "Jira sent an issue Synara could not read.",
              }),
            );
      }),
    );

  const listTransitions: JiraClient["listTransitions"] = (issueKey) =>
    request(`${issuePath(issueKey)}/transitions`).pipe(
      Effect.map((body) =>
        asArray(asRecord(body)?.transitions).flatMap((entry): JiraTransition[] => {
          const transition = asRecord(entry);
          const id = asString(transition?.id);
          const name = asString(transition?.name);
          if (!transition || !id || !name) return [];
          const to = asRecord(transition.to);
          return [
            {
              id,
              name,
              toStatusName: asString(to?.name) ?? name,
              toStatusCategory: statusCategoryOf(to?.statusCategory),
            },
          ];
        }),
      ),
    );

  // 204 No Content on success, so there is no body to read.
  const transition: JiraClient["transition"] = (issueKey, transitionId) =>
    request(`${issuePath(issueKey)}/transitions`, {
      method: "POST",
      body: { transition: { id: transitionId } },
    }).pipe(Effect.asVoid);

  const listProjects: JiraClient["listProjects"] = () =>
    Effect.gen(function* () {
      const projects: JiraProject[] = [];
      for (let page = 0; page < PROJECT_PAGE_LIMIT; page += 1) {
        const params = new URLSearchParams({
          startAt: String(page * PROJECT_PAGE_SIZE),
          maxResults: String(PROJECT_PAGE_SIZE),
          orderBy: "name",
        });
        const body = asRecord(yield* request(`/rest/api/3/project/search?${params.toString()}`));
        for (const entry of asArray(body?.values)) {
          const project = asRecord(entry);
          const id = asString(project?.id);
          const key = asString(project?.key);
          if (id && key) projects.push({ id, key, name: asString(project?.name) ?? key });
        }
        if (body?.isLast !== false) break;
      }
      return projects;
    });

  const myself: JiraClient["myself"] = () =>
    request("/rest/api/3/myself").pipe(
      Effect.map((body) => {
        const record = asRecord(body) ?? {};
        return {
          accountId: asString(record.accountId) ?? "",
          displayName: asString(record.displayName) ?? credentials.email,
        };
      }),
    );

  return { myself, listProjects, search, getIssue, listTransitions, transition };
}
